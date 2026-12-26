# Each base image has a fixed digest. Thus, the same commit builds the same image (README, "Checking a release's image").
# Dependabot makes pull requests for updates each week.
# uv installs the packages of the server from server/uv.lock. Only the build stages have uv.
FROM dhi.io/uv:0.14.0@sha256:ac8ec0160e8234da6125484ed231ba082dc1c8f7d53fe275fa27a3df7edc225f AS uv

# Build stage: the hardened Python image of Docker, with uv. This stage installs the packages and runs the tests.
FROM dhi.io/python:3.15-dev@sha256:83d89f3d6cb217f2d5183c8a759cc7d28248a7433379ff9be9b4891394cc53bf AS build
COPY --from=uv /usr/local/bin/uv /usr/local/bin/uv
# Install into /venv with the Python of the image. Compile the bytecode now, because the runtime image never writes it.
ENV UV_PROJECT_ENVIRONMENT=/venv VIRTUAL_ENV=/venv UV_PYTHON_DOWNLOADS=never UV_COMPILE_BYTECODE=1 UV_NO_CACHE=1
WORKDIR /app
COPY server/pyproject.toml server/uv.lock ./
# Compile in one process, in the sequence of the paths. Thus, each .pyc is the same in each build.
# SOURCE_DATE_EPOCH makes each .pyc use a hash check.
RUN UV_COMPILE_BYTECODE=0 uv sync --locked --no-dev \
 && SOURCE_DATE_EPOCH=0 PYTHONHASHSEED=0 /venv/bin/python -m compileall -q /venv/lib >/dev/null \
 && mkdir -p /data /backup
COPY server/ /app/
ENV PATH=/venv/bin:$PATH PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1

# Checks (lint, types, audit): the build stage and the dev tools. bin/lint and CI use this stage. No release contains it.
FROM build AS dev
RUN uv sync --locked

# The app (client/): the hardened Node image of Docker builds it. Only the built files go into the runtime image.
FROM dhi.io/node:26-dev@sha256:35170de8ad8e3c0871c51b3375c08f4b9bdeae18c7c146ab79bbdd983ccb8d8d AS client
WORKDIR /client
COPY client/package.json client/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY client/ ./
# The URL of the list of release hashes, for the update check of the app. A fork sets its own URL, or "off" to stop the check.
ARG TALLYBOUND_RELEASE_LIST
RUN npm run build

# The user guide (user-docs/): Starlight builds it into static pages, with a search index (docs-site/). The server
# sends it at /docs/. The pages name the version, and link to the guides of all versions on GitHub Pages.
# .github/workflows/pages.yml builds this stage for each version, with a different base path.
FROM dhi.io/node:26-dev@sha256:35170de8ad8e3c0871c51b3375c08f4b9bdeae18c7c146ab79bbdd983ccb8d8d AS docs
WORKDIR /docs-site
COPY docs-site/package.json docs-site/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY docs-site/ ./
COPY user-docs/ /user-docs/
ARG TALLYBOUND_VERSION=dev TALLYBOUND_REPO DOCS_BASE=/docs DOCS_SITE DOCS_VERSIONS
# In the app, the line at the top links to GitHub Pages of the repository (TALLYBOUND_REPO), with the guides of all versions.
RUN owner="${TALLYBOUND_REPO%%/*}" name="${TALLYBOUND_REPO#*/}" \
 && home="" && if [ -n "$TALLYBOUND_REPO" ] && [ -z "$DOCS_VERSIONS" ]; then home="https://$owner.github.io/$name/"; fi \
 && DOCS_BASE="$DOCS_BASE" DOCS_SITE="$DOCS_SITE" PUBLIC_DOCS_VERSION="$TALLYBOUND_VERSION" PUBLIC_DOCS_VERSIONS="$DOCS_VERSIONS" \
    PUBLIC_DOCS_HOME="$home" npm run build

# Only the built pages, for `docker build --target docs-out --output <folder>` (.github/workflows/pages.yml).
FROM scratch AS docs-out
COPY --from=docs /docs-site/dist /

# Litestream (it copies SQLite to a replica all the time), from its official image.
FROM litestream/litestream:0.5.21@sha256:6b1f965e3f8d6bc6b8b6664f956526b340e10b5f7ae04dc2b51c9cbce097d1a1 AS litestream

# The data about this build, for /api/v1/status. The release workflow gives these values (.github/workflows/release.yml).
# A local build shows "dev". This file has its own stage. Thus, a new commit builds only this file again.
FROM dhi.io/python:3.15-dev@sha256:83d89f3d6cb217f2d5183c8a759cc7d28248a7433379ff9be9b4891394cc53bf AS buildinfo
ARG TALLYBOUND_VERSION=dev TALLYBOUND_COMMIT TALLYBOUND_BUILT TALLYBOUND_IMAGE TALLYBOUND_REPO
RUN python3 -c 'import json, os; json.dump({k: os.environ.get("TALLYBOUND_" + k.upper()) or None for k in ("version", "commit", "built", "image", "repo")}, open("/build.json", "w"))'

# Runtime: the minimal hardened image (no shell, no package manager). The app runs as a user that is not root.
FROM dhi.io/python:3.15@sha256:393c812988d0d42812baba8228df37c2b71527039eabe41487e5b6bee83bd624 AS runtime
COPY --from=litestream /usr/local/bin/litestream /usr/local/bin/litestream
COPY --from=build /venv /venv
COPY --from=build /app /app
COPY --from=client /client/dist /client/dist
COPY --from=docs /docs-site/dist /docs-site/dist
COPY --from=build --chown=65532:65532 /data /data
COPY --from=build --chown=65532:65532 /backup /backup
COPY --from=buildinfo /build.json /app/build.json
WORKDIR /app
ENV PATH=/venv/bin:$PATH PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 TALLYBOUND_DATA_DIR=/data
USER 65532
EXPOSE 8000
CMD ["python3", "-m", "tallybound.serve"]
# The labels are last. Thus, a new commit changes only the labels.
ARG TALLYBOUND_VERSION=dev TALLYBOUND_COMMIT TALLYBOUND_BUILT TALLYBOUND_REPO
LABEL org.opencontainers.image.version=$TALLYBOUND_VERSION org.opencontainers.image.revision=$TALLYBOUND_COMMIT \
      org.opencontainers.image.created=$TALLYBOUND_BUILT org.opencontainers.image.source=https://github.com/$TALLYBOUND_REPO
