import secrets
from datetime import timedelta

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone

from accounts.models import SigninReset, User


class Command(BaseCommand):
    help = (
        "Print a one-time link that lets a user set a new password. "
        "Their data stays locked until they use a device or their recovery code."
    )

    def add_arguments(self, parser):
        parser.add_argument("username")

    def handle(self, username, **options):
        user = User.objects.filter(username=username.lower()).first()
        if not user:
            raise CommandError(f"No user called {username!r}.")
        token = secrets.token_urlsafe(32)
        SigninReset.objects.create(
            user=user,
            token_hash=SigninReset.digest(token),
            expires_at=timezone.now() + timedelta(hours=24),
        )
        # The token is in the #fragment, so it never reaches server or proxy
        # logs.
        self.stdout.write(f"{settings.IRONBANK_URL}/reset-signin#{token}")
        self.stderr.write("Works once, within 24 hours. Pass it on privately.")
