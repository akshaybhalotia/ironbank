# Build stage: Docker's hardened Python image with pip, used for installing and for tests.
FROM dhi.io/python:3.14-dev AS build
WORKDIR /app
COPY server/requirements.txt .
RUN python3 -m venv /venv \
 && /venv/bin/pip install --no-cache-dir --disable-pip-version-check -r requirements.txt \
 && mkdir -p /data /backup
COPY server/ /app/
ENV PATH=/venv/bin:$PATH PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1

# Checks (lint, audit): the build stage plus dev tools. Used by bin/lint and CI, never shipped.
FROM build AS dev
COPY server/requirements-dev.txt /tmp/
RUN /venv/bin/pip install --no-cache-dir --disable-pip-version-check -r /tmp/requirements-dev.txt

# Litestream (continuous SQLite replication), copied from its official image.
FROM litestream/litestream:0.5.19 AS litestream

# Runtime: the minimal hardened image (no shell, no package manager), as a non-root user.
FROM dhi.io/python:3.14 AS runtime
COPY --from=litestream /usr/local/bin/litestream /usr/local/bin/litestream
COPY --from=build /venv /venv
COPY --from=build /app /app
COPY --from=build --chown=65532:65532 /data /data
COPY --from=build --chown=65532:65532 /backup /backup
WORKDIR /app
ENV PATH=/venv/bin:$PATH PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 IRONBANK_DATA_DIR=/data
USER 65532
EXPOSE 8000
CMD ["python3", "-m", "ironbank.serve"]
