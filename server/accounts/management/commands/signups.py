"""Give the ``signups`` command, which shows or changes if sign-up is open."""

from django.conf import settings
from django.core.management.base import BaseCommand

from accounts.models import ServerSettings


class Command(BaseCommand):
    """Show or change if new persons can sign up."""

    help = (
        "Show or change if new persons can sign up: on, off or default (use "
        "TALLYBOUND_ALLOW_SIGNUPS)."
    )

    def add_arguments(self, parser):
        """Add the argument for the new state, which is optional.

        :param parser: The argument parser of the command.
        """
        parser.add_argument("state", nargs="?", choices=["on", "off", "default"])

    def handle(self, state=None, **options):
        """Set the new state if there is one, and show the state.

        :param state: ``"on"``, ``"off"``, ``"default"``, or None to only show
            the state.
        :param options: The other options of the command.
        """
        if state:
            row, _ = ServerSettings.objects.get_or_create(pk=1)
            row.allow_signups = {"on": True, "off": False, "default": None}[state]
            row.save()
        source = (
            "TALLYBOUND_ALLOW_SIGNUPS"
            if (ServerSettings.objects.first() or ServerSettings()).allow_signups
            is None
            else "this command"
        )
        self.stdout.write(
            f"Sign-up is {'open' if ServerSettings.signups_open() else 'closed'}. "
            f"The setting comes from {source}. "
            f"The default is {'on' if settings.ALLOW_SIGNUPS_DEFAULT else 'off'}."
        )
