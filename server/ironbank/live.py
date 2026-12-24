"""Live updates over Server-Sent Events: "workspace X now ends at seq N". Never
content.

Appends publish through Valkey on a channel per member, so every web process
(and the worker's releases) reaches the open devices of the workspace's
members, and nobody else's. Without REDIS_URL (tests, a bare `manage.py` run)
the stream polls the database instead.
"""

import asyncio
import json
import logging
import time

from asgiref.sync import sync_to_async
from django.conf import settings
from django.db import transaction

log = logging.getLogger(__name__)
CHANNEL = "ironbank:user:{}"
HEARTBEAT_SECONDS = 25
_publisher = None  # per process: one connection pool for every publish
_subscriber = None  # per process: one pool that every stream's subscription draws from


def publish_after_commit(workspace_id, last_seq: int, user_ids):
    message = json.dumps({"w": str(workspace_id), "s": last_seq})

    def send():
        global _publisher
        if not settings.REDIS_URL:
            return
        import redis

        try:
            _publisher = _publisher or redis.Redis.from_url(settings.REDIS_URL)
            with _publisher.pipeline(transaction=False) as p:
                for user_id in user_ids:
                    p.publish(CHANNEL.format(user_id), message)
                p.execute()
        except redis.RedisError:
            log.warning(
                "couldn't publish a live update; "
                "devices will catch up on their next sync"
            )

    transaction.on_commit(send)


def event(workspace_id, last_seq: int) -> bytes:
    data = json.dumps({"workspace_id": str(workspace_id), "last_seq": last_seq})
    return f"event: seq\ndata: {data}\n\n".encode()


async def stream(user_id, still_allowed):
    """Yield SSE frames for the user's workspaces until the client goes away,
    or `still_allowed()` (checked about every heartbeat) says the session or
    the device has ended."""
    from workspaces.models import Membership

    @sync_to_async
    def current():
        return dict(
            Membership.objects.filter(user_id=user_id, active=True).values_list(
                "workspace_id", "workspace__last_seq"
            )
        )

    if not settings.REDIS_URL:
        seen = await current()
        for ws, seq in seen.items():
            yield event(ws, seq)
        while True:
            await asyncio.sleep(2)
            if not await still_allowed():
                return
            now = await current()
            for ws, seq in now.items():
                if seen.get(ws) != seq:
                    yield event(ws, seq)
            seen = now

    global _subscriber
    import redis.asyncio as aioredis

    _subscriber = _subscriber or aioredis.Redis.from_url(settings.REDIS_URL)
    pubsub = _subscriber.pubsub()
    try:
        # Subscribed before the opening frames are read, so an append in
        # between still arrives.
        await pubsub.subscribe(CHANNEL.format(user_id))
        for ws, seq in (await current()).items():
            yield event(ws, seq)
        checked = time.monotonic()
        while True:
            msg = await pubsub.get_message(
                ignore_subscribe_messages=True, timeout=HEARTBEAT_SECONDS
            )
            if time.monotonic() - checked >= HEARTBEAT_SECONDS:
                if not await still_allowed():
                    return
                checked = time.monotonic()
            if msg is None:
                yield b": keep-alive\n\n"
                continue
            data = json.loads(msg["data"])
            yield event(data["w"], data["s"])
    finally:
        await pubsub.aclose()
