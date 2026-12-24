from django.conf import settings
from django.core.management.base import BaseCommand

from accounts.models import ServerSettings


class Command(BaseCommand):
    help = (
        "Show or change whether new people can sign up: on, off, or default "
        "(follow IRONBANK_ALLOW_SIGNUPS)."
    )

    def add_arguments(self, parser):
        parser.add_argument("state", nargs="?", choices=["on", "off", "default"])

    def handle(self, state=None, **options):
        if state:
            row, _ = ServerSettings.objects.get_or_create(pk=1)
            row.allow_signups = {"on": True, "off": False, "default": None}[state]
            row.save()
        source = (
            "IRONBANK_ALLOW_SIGNUPS"
            if (ServerSettings.objects.first() or ServerSettings()).allow_signups
            is None
            else "set here"
        )
        self.stdout.write(
            f"Sign-up is {'open' if ServerSettings.signups_open() else 'closed'} "
            f"({source}; default {'on' if settings.ALLOW_SIGNUPS_DEFAULT else 'off'})."
        )
