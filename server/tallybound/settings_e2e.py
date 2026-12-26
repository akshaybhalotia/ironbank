"""Give the settings for the end-to-end tests of the client only (bin/e2e).

These settings have no rate limits. Thus the tests can make many accounts.
"""

from .settings import *  # noqa: F403

# The rate limits count in the cache. A cache that keeps no data does not get
# to a limit.
CACHES = {"default": {"BACKEND": "django.core.cache.backends.dummy.DummyCache"}}
