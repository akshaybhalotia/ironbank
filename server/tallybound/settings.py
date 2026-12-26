"""Give the settings of Django.

The server reads each of the settings that a self-hoster can change from the
environment. The README tells about each one.
"""

import os
from pathlib import Path
from urllib.parse import urlsplit

from django.core.exceptions import ImproperlyConfigured
from django.utils.csp import CSP

from . import instance_secrets

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("TALLYBOUND_DATA_DIR", BASE_DIR / "data"))

# --- public address and HTTPS ------------------------------------------------

TALLYBOUND_URL = os.environ.get("TALLYBOUND_URL", "http://localhost:3000").rstrip("/")
_url = urlsplit(TALLYBOUND_URL)
if _url.scheme not in ("http", "https") or not _url.hostname:
    raise ImproperlyConfigured(
        f"TALLYBOUND_URL must be an http or https URL, not {TALLYBOUND_URL!r}."
    )
TALLYBOUND_HOST = _url.hostname
TALLYBOUND_ORIGIN = f"{_url.scheme}://{_url.netloc}"
IS_LOCAL = TALLYBOUND_HOST in ("localhost", "127.0.0.1", "::1")

if _url.scheme == "http" and not IS_LOCAL:
    raise ImproperlyConfigured(
        "tallybound must have HTTPS. Passkeys, the offline app, push and the "
        "storage on the device operate only on HTTPS or localhost. Put "
        "tallybound behind an HTTPS reverse proxy. Then set "
        "TALLYBOUND_URL=https://... See the README, 'Serving over HTTPS'."
    )

# The loopback addresses are also permitted, for the health check of the
# container. No link uses the host of the request (links use
# ``TALLYBOUND_URL``).
ALLOWED_HOSTS = [TALLYBOUND_HOST, "127.0.0.1", "localhost"]
CSRF_TRUSTED_ORIGINS = [TALLYBOUND_ORIGIN]
if _url.scheme == "https":
    # The server is behind a reverse proxy that ends HTTPS. This is safe
    # because compose publishes the port on 127.0.0.1 only.
    SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
    SECURE_SSL_REDIRECT = True
    SECURE_REDIRECT_EXEMPT = [r"^api/v1/health$"]
    SESSION_COOKIE_SECURE = True
    CSRF_COOKIE_SECURE = True
    SECURE_HSTS_SECONDS = 60 * 60 * 24 * 365
    SECURE_HSTS_INCLUDE_SUBDOMAINS = False

# Usually tallybound runs on a subdomain of the domain of a person. It must not
# force HTTPS on the other subdomains of that person, or preload them.
SILENCED_SYSTEM_CHECKS = ["security.W005", "security.W021"]

DEBUG = False
SECRET_KEY = instance_secrets.secret_key(DATA_DIR)

# --- apps --------------------------------------------------------------------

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
    "tallybound.middleware.LeaveOutConsole",
    "tallybound.middleware.SendFiles",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "tallybound.middleware.RevokedDevice",
    "tallybound.middleware.RenewSession",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

# --- the app, built from client/ (bin/npm run build) and sent as files -------

# In a checkout, it is next to server/. In the image, it is /client/dist.
CLIENT_DIR = BASE_DIR.parent / "client" / "dist"
WHITENOISE_ROOT = CLIENT_DIR if CLIENT_DIR.is_dir() else None
WHITENOISE_INDEX_FILE = True
# A built file with a content hash in its name does not change. Thus browsers
# can keep it with no time limit.
WHITENOISE_IMMUTABLE_FILE_TEST = r"^/assets/.+-[A-Z0-9]{8}\.\w+$"
WHITENOISE_MIMETYPES = {".webmanifest": "application/manifest+json"}
# Not used (the server sends the app from ``WHITENOISE_ROOT``), but this
# value is necessary for whitenoise.
STATIC_URL = "/static/"

# --- the user guide, built from user-docs/ (docs-site/) and sent at /docs/ ---

# In a checkout, it is next to server/. In the image, it is /docs-site/dist.
DOCS_DIR = BASE_DIR.parent / "docs-site" / "dist"
# The guide runs in a sandbox: the browser gives it an origin of its own.
# Thus its scripts cannot read the keys and the data that the app keeps in
# the browser, and its requests do not send the cookie of the session.
# Because its origin is not the origin of this server, its scripts and its
# search index load only with Access-Control-Allow-Origin. The pages are
# the same for each person, thus "*" is safe.
# In a sandbox, WebKit does not match 'self' with the origin of this server.
# Thus the policy also names the origin of TALLYBOUND_URL.
_docs = f"'self' {TALLYBOUND_ORIGIN}"
DOCS_CSP = (
    f"sandbox allow-scripts; default-src {_docs}; "
    f"script-src {_docs} 'unsafe-inline' 'wasm-unsafe-eval'; "
    f"style-src {_docs} 'unsafe-inline'; img-src {_docs} data:; "
    f"connect-src {_docs}; object-src 'none'; base-uri 'none'; "
    "form-action 'none'; frame-ancestors 'none'"
)


def docs_headers(headers, path: str, url: str) -> None:
    """Add the headers of the guide to each file of the guide.

    Whitenoise calls this function for each file that it sends.

    :param headers: The headers of the response, which the function changes.
    :param path: The path of the file on the disk.
    :param url: The URL path of the file.
    """
    if url == "/docs" or url.startswith("/docs/"):
        headers["Content-Security-Policy"] = DOCS_CSP
        headers["Access-Control-Allow-Origin"] = "*"


WHITENOISE_ADD_HEADERS_FUNCTION = docs_headers


# The list of releases, which the app uses to find new releases
# (README, "Checking the app's updates"). The build of the app gives its
# address. It is the only location, other than this server, that the page
# connects to.
def release_list_origin(path: Path) -> str | None:
    """Read the origin of the release list from the file that the build of the
    app writes.

    :param path: The file (``release-list.txt``).
    :returns: The origin, if the file has an HTTPS address. If not, None.
    """
    url = urlsplit(path.read_text().strip()) if path.is_file() else None
    return (
        f"{url.scheme}://{url.netloc}"
        if url and url.scheme == "https" and url.netloc
        else None
    )


RELEASE_LIST_ORIGIN = release_list_origin(CLIENT_DIR / "release-list.txt")

# All other items come from this server. 'wasm-unsafe-eval' is necessary for
# WebAssembly (libsodium, SQLite). eval is not necessary.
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

ROOT_URLCONF = "tallybound.urls"
ASGI_APPLICATION = "tallybound.asgi.application"
AUTH_USER_MODEL = "accounts.User"
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

# --- database: one SQLite file, which web and worker write ------------------

DATA_DIR.mkdir(parents=True, exist_ok=True)
DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": DATA_DIR / "tallybound.sqlite3",
        "OPTIONS": {
            # A process that writes gets the lock at the start. Thus two
            # processes cannot get a deadlock when each one changes a read
            # lock to a write lock.
            "transaction_mode": "IMMEDIATE",
            "timeout": 10,
            "init_command": (
                "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; "
                "PRAGMA busy_timeout=10000;"
            ),
        },
        # Use a file, not memory. Thus the tests use SQLite as an installation
        # does, and other processes can open the database.
        "TEST": {"NAME": str(DATA_DIR / "test.sqlite3")},
    }
}

# --- sign-in -----------------------------------------------------------------

# The server keeps a hash of the sign-in half of the stretched password
# (protocol.md). It does not keep the password.
PASSWORD_HASHERS = ["django.contrib.auth.hashers.Argon2PasswordHasher"]
SESSION_COOKIE_AGE = 60 * 60 * 24 * 183  # approximately 6 months without use
SESSION_COOKIE_SAMESITE = "Lax"
SESSION_COOKIE_HTTPONLY = True
REAUTH_WINDOW_SECONDS = 5 * 60  # for sensitive actions (protocol.md, D6)
# The server does not accept changes with a lower content-rules version
# (protocol.md, Rules versions). A release increases this value in the code
# when it changes the content rules. It is not one of the settings.
# ``MAX_RULES_VERSION`` is the maximum version that this release knows
# (content.ts).
MIN_RULES_VERSION = 1
MAX_RULES_VERSION = 27
ALLOW_SIGNUPS_DEFAULT = (
    os.environ.get("TALLYBOUND_ALLOW_SIGNUPS", "false").lower() == "true"
)
# If off, the address opens the sign-in screen.
LANDING_PAGE = os.environ.get("TALLYBOUND_LANDING_PAGE", "true").lower() == "true"
# If off, there is no SQL console, and the server does not send its files.
SQL_CONSOLE = os.environ.get("TALLYBOUND_SQL_CONSOLE", "false").lower() == "true"

# --- queue, cache and background jobs ----------------------------------------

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
# For tests and bare runs, run the tasks in the process that starts them.
CELERY_TASK_ALWAYS_EAGER = not REDIS_URL
WEB_CONCURRENCY = int(os.environ.get("WEB_CONCURRENCY", "2"))
# The server uses the X-Forwarded-For header only from these proxies. The rate
# limits for each address use this header. The loopback addresses and the
# default networks of Docker include the set-up of the README. In that set-up,
# the proxy gets to the container through the gateway of Docker. A home
# network is not included.
TRUSTED_PROXIES = os.environ.get(
    "TALLYBOUND_TRUSTED_PROXIES", "127.0.0.1,::1,172.16.0.0/12"
)

# --- other settings ----------------------------------------------------------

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
