"""Django settings. Every setting a self-hoster can change is read from the
environment and documented in the README."""

import os
from pathlib import Path
from urllib.parse import urlsplit

from django.core.exceptions import ImproperlyConfigured
from django.utils.csp import CSP

from . import instance_secrets

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("IRONBANK_DATA_DIR", BASE_DIR / "data"))

# --- public address and HTTPS
#     -------------------------------------------------

IRONBANK_URL = os.environ.get("IRONBANK_URL", "http://localhost:3000").rstrip("/")
_url = urlsplit(IRONBANK_URL)
if _url.scheme not in ("http", "https") or not _url.hostname:
    raise ImproperlyConfigured(
        f"IRONBANK_URL must be an http(s) address, got {IRONBANK_URL!r}."
    )
IRONBANK_HOST = _url.hostname
IRONBANK_ORIGIN = f"{_url.scheme}://{_url.netloc}"
IS_LOCAL = IRONBANK_HOST in ("localhost", "127.0.0.1", "::1")

if _url.scheme == "http" and not IS_LOCAL:
    raise ImproperlyConfigured(
        "ironbank needs HTTPS: passkeys, the offline app, push and on-device "
        "storage only work on HTTPS (or localhost). Put it behind an HTTPS "
        "reverse proxy and set IRONBANK_URL=https://... "
        "See the README, 'Serving over HTTPS'."
    )

# Loopback too, for the container health check. Nothing builds links from the
# request host (links use IRONBANK_URL).
ALLOWED_HOSTS = [IRONBANK_HOST, "127.0.0.1", "localhost"]
CSRF_TRUSTED_ORIGINS = [IRONBANK_ORIGIN]
if _url.scheme == "https":
    # Behind a reverse proxy that terminates HTTPS. Safe because compose
    # publishes the port on 127.0.0.1 only.
    SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
    SECURE_SSL_REDIRECT = True
    SECURE_REDIRECT_EXEMPT = [r"^api/v1/health$"]
    SESSION_COOKIE_SECURE = True
    CSRF_COOKIE_SECURE = True
    SECURE_HSTS_SECONDS = 60 * 60 * 24 * 365
    SECURE_HSTS_INCLUDE_SUBDOMAINS = False

# ironbank usually runs on a subdomain of someone's own domain: it mustn't
# force HTTPS on (or preload) their other subdomains.
SILENCED_SYSTEM_CHECKS = ["security.W005", "security.W021"]

DEBUG = False
SECRET_KEY = instance_secrets.secret_key(DATA_DIR)

# --- apps
#     -----------------------------------------------------------------------

INSTALLED_APPS = [
    "django.contrib.contenttypes",
    "django.contrib.auth",
    "django.contrib.sessions",
    "accounts",
    "workspaces",
    "push",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "django.middleware.csp.ContentSecurityPolicyMiddleware",
    "ironbank.middleware.LeaveOutConsole",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "ironbank.middleware.RevokedDevice",
    "ironbank.middleware.RenewSession",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

# --- the app: built from client/ (bin/npm run build) and served as files
#     --------

# Next to server/ in a checkout; /client/dist in the image.
CLIENT_DIR = BASE_DIR.parent / "client" / "dist"
WHITENOISE_ROOT = CLIENT_DIR if CLIENT_DIR.is_dir() else None
WHITENOISE_INDEX_FILE = True
# Built files with a content hash in their name never change, so browsers may
# keep them for good.
WHITENOISE_IMMUTABLE_FILE_TEST = r"^/assets/.+-[A-Z0-9]{8}\.\w+$"
WHITENOISE_MIMETYPES = {".webmanifest": "application/manifest+json"}
# unused (the app is served from WHITENOISE_ROOT), but whitenoise needs it set
STATIC_URL = "/static/"


# The list of published releases the app checks updates against, whose address
# the app's build names (README, "Checking the app's updates"): the one place
# the page connects to besides this server.
def release_list_origin(path: Path) -> str | None:
    url = urlsplit(path.read_text().strip()) if path.is_file() else None
    return (
        f"{url.scheme}://{url.netloc}"
        if url and url.scheme == "https" and url.netloc
        else None
    )


RELEASE_LIST_ORIGIN = release_list_origin(CLIENT_DIR / "release-list.txt")

# Everything else comes from this server. WebAssembly (libsodium, SQLite) needs
# 'wasm-unsafe-eval'; nothing needs eval.
SECURE_CSP = {
    "default-src": [CSP.SELF],
    "script-src": [CSP.SELF, CSP.WASM_UNSAFE_EVAL],
    "worker-src": [CSP.SELF],
    "connect-src": [CSP.SELF, *([RELEASE_LIST_ORIGIN] if RELEASE_LIST_ORIGIN else [])],
    "object-src": [CSP.NONE],
    "base-uri": [CSP.NONE],
    "form-action": [CSP.SELF],
    "frame-ancestors": [CSP.NONE],
}

ROOT_URLCONF = "ironbank.urls"
ASGI_APPLICATION = "ironbank.asgi.application"
AUTH_USER_MODEL = "accounts.User"
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

# --- database: one SQLite file; web and worker both write to it
#     -----------------

DATA_DIR.mkdir(parents=True, exist_ok=True)
DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": DATA_DIR / "ironbank.sqlite3",
        "OPTIONS": {
            # Writers take the lock up front, so two processes never deadlock
            # upgrading a read lock.
            "transaction_mode": "IMMEDIATE",
            "timeout": 10,
            "init_command": (
                "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; "
                "PRAGMA busy_timeout=10000;"
            ),
        },
        # A file, not memory, so tests run on the same SQLite behaviour as
        # production (and other processes can open it).
        "TEST": {"NAME": str(DATA_DIR / "test.sqlite3")},
    }
}

# --- sign-in
#     --------------------------------------------------------------------

# The server stores a hash of the sign-in half of the stretched password
# (protocol.md), never the password.
PASSWORD_HASHERS = ["django.contrib.auth.hashers.Argon2PasswordHasher"]
SESSION_COOKIE_AGE = 60 * 60 * 24 * 183  # about 6 months of disuse
SESSION_COOKIE_SAMESITE = "Lax"
SESSION_COOKIE_HTTPONLY = True
REAUTH_WINDOW_SECONDS = 5 * 60  # sensitive actions (protocol.md, D6)
# Changes written under an older content-rules version are refused
# (protocol.md, Rules versions). Raised in code when a release changes the
# content rules; not a setting. MAX is the newest this release knows
# (content.ts).
MIN_RULES_VERSION = 1
MAX_RULES_VERSION = 27
ALLOW_SIGNUPS_DEFAULT = (
    os.environ.get("IRONBANK_ALLOW_SIGNUPS", "false").lower() == "true"
)
# off: the address opens on sign-in
LANDING_PAGE = os.environ.get("IRONBANK_LANDING_PAGE", "true").lower() == "true"
# off: no SQL console, nor its files
SQL_CONSOLE = os.environ.get("IRONBANK_SQL_CONSOLE", "false").lower() == "true"

# --- queue, cache, background work
#     ----------------------------------------------

REDIS_URL = os.environ.get("REDIS_URL", "")
if REDIS_URL:
    CACHES = {
        "default": {
            "BACKEND": "django.core.cache.backends.redis.RedisCache",
            "LOCATION": REDIS_URL,
        }
    }
else:
    CACHES = {"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}}

CELERY_BROKER_URL = REDIS_URL or "memory://"
CELERY_WORKER_CONCURRENCY = int(os.environ.get("CELERY_WORKER_CONCURRENCY", "2"))
CELERY_BEAT_SCHEDULE_FILENAME = str(DATA_DIR / "celerybeat-schedule")
CELERY_BEAT_SCHEDULE = {
    "release-queued-changes": {
        "task": "workspaces.tasks.release_due",
        "schedule": 10.0,
    },
    "send-due-reminders": {"task": "push.tasks.send_due_reminders", "schedule": 15.0},
    "prune": {"task": "accounts.tasks.prune", "schedule": 24 * 3600.0},
}
CELERY_TASK_ALWAYS_EAGER = not REDIS_URL  # tests and bare runs: run tasks inline
WEB_CONCURRENCY = int(os.environ.get("WEB_CONCURRENCY", "2"))
# Proxies whose X-Forwarded-For is believed; per-address rate limits rest on
# it. Loopback and Docker's default networks cover the README's setup, where
# the proxy reaches the container through Docker's gateway; a home network
# isn't.
TRUSTED_PROXIES = os.environ.get(
    "IRONBANK_TRUSTED_PROXIES", "127.0.0.1,::1,172.16.0.0/12"
)

# --- misc
#     -----------------------------------------------------------------------

LANGUAGE_CODE = "en"
TIME_ZONE = os.environ.get("DJANGO_TIME_ZONE", "UTC")
USE_TZ = True
DATA_UPLOAD_MAX_MEMORY_SIZE = 5 * 1024 * 1024

LOG_LEVEL = os.environ.get("DJANGO_LOG_LEVEL", "INFO").upper()
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "handlers": {"console": {"class": "logging.StreamHandler"}},
    "root": {"handlers": ["console"], "level": LOG_LEVEL},
}
