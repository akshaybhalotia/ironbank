"""Settings for the client's end-to-end tests only (bin/e2e): rate limits off,
so tests can sign up many accounts."""

from .settings import *  # noqa: F403

# Rate limits count in the cache; a cache that keeps nothing never reaches a
# limit.
CACHES = {"default": {"BACKEND": "django.core.cache.backends.dummy.DummyCache"}}
