"""Alerts for what the server can see: fixed text, no names (protocol.md, Push notifications)."""

from celery import shared_task
from django.db import transaction

from . import send


@shared_task
def alert(kind: str, user_ids: list[str], except_device: str | None = None):
    for user_id in user_ids:
        send.to_user(user_id, {"t": kind}, except_device=except_device)


def after_commit(kind: str, user_ids, except_device=None) -> None:
    """Send once the transaction commits, so a change that's rolled back alerts nobody. `except_device`: the device
    that made it, which knows already."""
    ids = sorted({str(u) for u in user_ids})
    device = str(except_device) if except_device else None
    if ids:
        transaction.on_commit(lambda: alert.delay(kind, ids, device))
