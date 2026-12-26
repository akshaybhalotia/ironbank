"""Give the ``reset_signin`` command, which makes a sign-in reset link."""

import secrets
from datetime import timedelta

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone

from accounts.models import SigninReset, User


class Command(BaseCommand):
    """Make a sign-in reset link for a user and show it."""

    help = (
        "Show a link that a user can use one time to set a new password. "
        "Their data stays locked until they use a device or their recovery code."
    )

    def add_arguments(self, parser):
        """Add the username argument.

        :param parser: The argument parser of the command.
        """
        parser.add_argument("username")

    def handle(self, username, **options):
        """Make a reset link for 24 hours and show it.

        :param username: The username, in uppercase or lowercase.
        :param options: The other options of the command.
        :raises CommandError: If no user has this username.
        """
        user = User.objects.filter(username=username.lower()).first()
        if not user:
            raise CommandError(f"There is no user with the username {username!r}.")
        token = secrets.token_urlsafe(32)
        SigninReset.objects.create(
            user=user,
            token_hash=SigninReset.digest(token),
            expires_at=timezone.now() + timedelta(hours=24),
        )
        # The token is in the ``#fragment``. Thus, the logs of the server and
        # of a proxy do not get the token.
        self.stdout.write(f"{settings.TALLYBOUND_URL}/reset-signin#{token}")
        self.stderr.write(
            "The link operates one time, in the next 24 hours. "
            "Give it only to that user."
        )
