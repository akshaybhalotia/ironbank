"""Live updates over Server-Sent Events: "workspace X now ends at seq N". Never content.

Appends publish through Valkey, so every web process (and the worker's releases) reaches every open device.
Without REDIS_URL (tests, a bare `manage.py` run) the stream polls the database instead.
"""

import asyncio
import json
import logging

from asgiref.sync import sync_to_async
from django.conf import settings
from django.db import transaction

log = logging.getLogger(__name__)
CHANNEL = "ironbank:seq"
HEARTBEAT_SECONDS = 25


def publish_after_commit(workspace_id, last_seq: int):
    def send():
        if not settings.REDIS_URL:
            return
        import redis

        try:
            redis.Redis.from_url(settings.REDIS_URL).publish(CHANNEL, json.dumps({"w": str(workspace_id), "s": last_seq}))
        except redis.RedisError:
            log.warning("couldn't publish a live update; devices will catch up on their next sync")

    transaction.on_commit(send)


def event(workspace_id, last_seq: int) -> bytes:
    return f"event: seq\ndata: {json.dumps({'workspace_id': str(workspace_id), 'last_seq': last_seq})}\n\n".encode()


async def stream(user_id):
    """Yield SSE frames for the user's workspaces until the client goes away."""
    from workspaces.models import Membership

    @sync_to_async
    def current():
        return dict(Membership.objects.filter(user_id=user_id, active=True).values_list("workspace_id", "workspace__last_seq"))

    seen = await current()
    for ws, seq in seen.items():
        yield event(ws, seq)

    if settings.REDIS_URL:
        import redis.asyncio as aioredis

        client = aioredis.Redis.from_url(settings.REDIS_URL)
        pubsub = client.pubsub()
        await pubsub.subscribe(CHANNEL)
        try:
            while True:
                msg = await pubsub.get_message(ignore_subscribe_messages=True, timeout=HEARTBEAT_SECONDS)
                if msg is None:
                    yield b": keep-alive\n\n"
                    continue
                data = json.loads(msg["data"])
                if data["w"] not in {str(w) for w in seen}:
                    seen = await current()  # maybe the user just joined it
                    if data["w"] not in {str(w) for w in seen}:
                        continue
                yield event(data["w"], data["s"])
        finally:
            await pubsub.aclose()
            await client.aclose()
    else:
        while True:
            await asyncio.sleep(2)
            now = await current()
            for ws, seq in now.items():
                if seen.get(ws) != seq:
                    yield event(ws, seq)
            seen = now
