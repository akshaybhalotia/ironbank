#!/usr/bin/env python3
"""Run the command-line tool of Django for the server, for example
``manage.py migrate``."""

import os
import sys

if __name__ == "__main__":
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "tallybound.settings")
    from django.core.management import execute_from_command_line

    execute_from_command_line(sys.argv)
