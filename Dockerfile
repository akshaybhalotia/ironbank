# uv installs the server's packages from server/uv.lock. Only the build stages have it.
FROM dhi.io/uv:0.13.13 AS uv

# Build stage: Docker's hardened Python image, with uv, used for installing and for tests.
FROM dhi.io/python:3.15-dev AS build
COPY --from=uv /usr/local/bin/uv /usr/local/bin/uv
# The image's own Python, into /venv; compiled up front, as the runtime image never writes bytecode.
ENV UV_PROJECT_ENVIRONMENT=/venv VIRTUAL_ENV=/venv UV_PYTHON_DOWNLOADS=never UV_COMPILE_BYTECODE=1 UV_NO_CACHE=1
WORKDIR /app
COPY server/pyproject.toml server/uv.lock ./
RUN uv sync --locked --no-dev \
 && mkdir -p /data /backup
COPY server/ /app/
ENV PATH=/venv/bin:$PATH PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1

# Checks (lint, types, audit): the build stage plus dev tools. Used by bin/lint and CI, never shipped.
FROM build AS dev
RUN uv sync --locked

# The app (client/): built with Docker's hardened Node image; only the built files reach the runtime image.
FROM dhi.io/node:26-dev AS client
WORKDIR /client
COPY client/package.json client/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY client/ ./
RUN npm run build

# Litestream (continuous SQLite replication), copied from its official image.
FROM litestream/litestream:0.5.20 AS litestream

# What this build is, for /api/v1/status: the release passes these in (.github/workflows/release.yml); a local build
# says "dev". A stage of its own, so a new commit rebuilds only this file.
FROM dhi.io/python:3.15-dev AS buildinfo
ARG IRONBANK_VERSION=dev IRONBANK_COMMIT IRONBANK_BUILT IRONBANK_IMAGE IRONBANK_REPO
RUN python3 -c 'import json, os; json.dump({k: os.environ.get("IRONBANK_" + k.upper()) or None for k in ("version", "commit", "built", "image", "repo")}, open("/build.json", "w"))'

# Runtime: the minimal hardened image (no shell, no package manager), as a non-root user.
FROM dhi.io/python:3.15 AS runtime
COPY --from=litestream /usr/local/bin/litestream /usr/local/bin/litestream
COPY --from=build /venv /venv
COPY --from=build /app /app
COPY --from=client /client/dist /client/dist
COPY --from=build --chown=65532:65532 /data /data
COPY --from=build --chown=65532:65532 /backup /backup
COPY --from=buildinfo /build.json /app/build.json
WORKDIR /app
ENV PATH=/venv/bin:$PATH PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 IRONBANK_DATA_DIR=/data
USER 65532
EXPOSE 8000
CMD ["python3", "-m", "ironbank.serve"]
# Last, so a new commit changes only the labels.
ARG IRONBANK_VERSION=dev IRONBANK_COMMIT IRONBANK_BUILT IRONBANK_REPO
LABEL org.opencontainers.image.version=$IRONBANK_VERSION org.opencontainers.image.revision=$IRONBANK_COMMIT \
      org.opencontainers.image.created=$IRONBANK_BUILT org.opencontainers.image.source=https://github.com/$IRONBANK_REPO
