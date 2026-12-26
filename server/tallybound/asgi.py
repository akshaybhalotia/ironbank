"""Make the ASGI application of Django, which uvicorn runs (serve.py)."""

import os

from django.core.asgi import get_asgi_application

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "tallybound.settings")
application = get_asgi_application()
