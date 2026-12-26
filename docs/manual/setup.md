# Prepare a computer

This page tells how to prepare a computer for work on tallybound. It also tells how to remove the files, containers and images after the work. All builds and tests run in Docker containers. Thus, you install only Docker, git and some small tools on the computer.

- [The first set-up](#the-first-set-up)
- [The images that the scripts build](#the-images-that-the-scripts-build)
- [Limits on CPU and memory](#limits-on-cpu-and-memory)
- [A builder for bin/reproduce](#a-builder-for-binreproduce)
- [Tests on a phone](#tests-on-a-phone)
- [Clean-up](#clean-up)
- [Disk space](#disk-space)

## The first set-up

**Goal:** prepare a computer that can build tallybound and run all its tests.

**Before you start:**
- Docker with Compose v2. On macOS, use Docker Desktop. `docker compose version` must show a version 2.
- git.
- For maintainers: the GitHub CLI (`gh`). Maintainers use it for releases, for CI runs and for `gh attestation verify` ([README.md, "What the server runs"](../../README.md#what-the-server-runs)).
- A Docker Hub account, and an access token for that account. The builds use the hardened images of Docker from `dhi.io`, and that registry must have a sign-in.
- Free disk space for the images (see [Disk space](#disk-space)).

**Steps:**
1. On macOS, open Docker Desktop and sign in with your Docker Hub account. If you do not, Docker does not save the credential.
2. Sign in to the registry of the hardened images. Give your Docker Hub username, and the access token as the password:
   ```sh
   docker login dhi.io
   ```
3. If you are not a maintainer, fork the repository and clone your fork:
   ```sh
   gh repo fork akshaybhalotia/ironbank --clone
   ```
   If you do not use `gh`, fork on GitHub. Then use `git clone` with the address of your fork.
4. If you are a maintainer, clone the repository:
   ```sh
   git clone https://github.com/akshaybhalotia/ironbank.git
   ```
5. Go to the root of the checkout: `cd ironbank` (the name of the repository).
6. Install the packages of the app into `client/node_modules`: `bin/npm ci`.
7. Run the server tests. The first run builds the image `tallybound-build`: `bin/test`.
8. Run the unit tests of the app: `bin/npm test`.
9. Run the lint and the type checks. The first run builds the image `tallybound-dev`: `bin/lint`.
10. Run the check of the doc comments: `bin/docs --strict`.
11. If you use VS Code, open the checkout. Then install the extensions that `.vscode/extensions.json` recommends.

**Result:**
- `bin/test` shows `OK` on its last lines, and its exit status is 0.
- `bin/npm test` shows `fail 0`. The engine tests do not run, and they show the message `needs a server: run bin/e2e`. This is correct.
- `bin/lint` and `bin/docs --strict` stop with exit status 0. `bin/docs` shows `0 without a doc comment` for Python and for TypeScript.
- `docker images` shows `tallybound-build` and `tallybound-dev`.
- The editor formats each file when you save it ([STYLE.md, "Editors"](../../STYLE.md#editors)).

**If it fails:**
- **Docker cannot get an image from `dhi.io`:** do step 2 again. On macOS, sign in to Docker Desktop first. Make sure that the token is not expired.
- **`bin/npm ci` fails in a git worktree:** `bin/npm` mounts only the checkout into the container. Thus, a `client/node_modules` that is a link to a folder that is not in the checkout does not work. Remove the link, then run `bin/npm ci` again.
- **A container stops with exit status 137:** Docker stopped it, because it used all its memory. Give Docker Desktop more memory, or increase the limit in `RUN_ENV` ([Limits on CPU and memory](#limits-on-cpu-and-memory)).
- **`docker compose` is not a command, or shows version 1:** install Docker Compose v2. The scripts and `compose.yaml` use v2.
- **A test fails on a clean checkout of `main`:** read [Tests and failures](tests.md#read-a-failure). Then compare with the last CI run of `main`.

## The images that the scripts build

| Image | Made by | From |
| --- | --- | --- |
| `tallybound-build` | `bin/run` (when `TARGET` is not set), `bin/test`, `bin/docs`, `bin/e2e`, `bin/device` | The stage `build` of the `Dockerfile` |
| `tallybound-dev` | `TARGET=dev bin/run`, `bin/lint` | The stage `dev`: the stage `build` and the tools of the checks |
| `ghcr.io/akshaybhalotia/ironbank:latest`, built on this computer | `docker compose up -d --build` | The stage `runtime`: the image of a release |
| `dhi.io/node:26-dev` | `bin/npm`, and the scripts that use it | A pull from `dhi.io` |
| `dhi.io/valkey` | `bin/test`, and the stack of `compose.yaml` | A pull from `dhi.io`, at the digest in `compose.yaml` |
| `mcr.microsoft.com/playwright:v<version>-noble` | `bin/e2e`, `bin/device browser` | A pull from the registry of Microsoft. The version is the version of `@playwright/test` in `client/package.json` |

- **`bin/run` builds its image each time that it starts.** Docker uses its cache. Thus, after a small change, the build is fast.
- **The containers use the files of the checkout,** not the copy in the image. `bin/run` and `bin/npm` mount the checkout at `/repo`. `bin/run` works in `/repo/server`, and `bin/npm` works in `/repo/client`. With `DIR=docs-site`, `bin/npm` works in `/repo/docs-site`, for the user guide.
- **`bin/run` sets `TALLYBOUND_DATA_DIR=/tmp/data` in the container.** Thus, each `bin/run` starts with an empty database, and the container removes it when it stops.

## Limits on CPU and memory

`bin/run` and `bin/npm` add the value of `RUN_ENV` to their `docker run` command. Thus, you can give a limit on CPU and memory to each container:

```sh
RUN_ENV="--cpus=2 --memory=2g" bin/test
RUN_ENV="--cpus=2 --memory=2g" bin/npm test
```

`RUN_ENV` can hold other options of `docker run` too, for example `-it` or `-e NAME=value`. The scripts divide the value at each space. Thus, a value of an option cannot contain a space.

| Script | Does it use `RUN_ENV`? |
| --- | --- |
| `bin/run`, `bin/npm` | Yes |
| `bin/test` | Yes, for the container of the tests. The script adds its network options before your value. The Valkey container always has `--cpus=1 --memory=256m` |
| `bin/lint` | Yes, for each step but one. The step `manage.py check --deploy` sets a different `RUN_ENV`. Thus, that step has no limit |
| `bin/docs` | Yes |
| `bin/gallery` | No. The script replaces `RUN_ENV` with the option that publishes port 8001 |
| `bin/e2e`, `bin/device` | Only for their `bin/npm` steps, for example the build of the app and of the user guide. The server, the engine tests and Playwright run in `docker run` commands that do not read `RUN_ENV`. The test of the first sync always has `--cpus=0.25` |
| `bin/reproduce` | No. It uses `docker buildx build` |

## A builder for bin/reproduce

**Goal:** make a buildx builder that can write OCI images. `bin/reproduce` cannot work without such a builder. Do this procedure only if you use `bin/reproduce`.

**Before you start:** the first set-up is complete.

**Steps:**
1. Write down the name of the builder that you use at this time. It has a `*` in the list: `docker buildx ls`.
2. Make a new builder and use it: `docker buildx create --use`.
3. Run the script: `bin/reproduce`.
4. If you want the earlier builder again, select it: `docker buildx use <name>`.

**Result:** `docker buildx ls` shows the new builder with a `*`. `bin/reproduce` shows two lines, `manifest sha256:…` and `config sha256:…`.

**If it fails:**
- **The script shows "The script could not read the digests of the image":** the builder did not write an OCI archive. Make sure that the builder with the `*` is the builder of step 2.
- **The script tells you that it builds only the commit:** you have changes that you did not commit. The script builds only the committed files, as the release workflow does. Commit the changes, or accept that the build does not include them.

[README.md, "What the server runs"](../../README.md#what-the-server-runs) tells how to compare a build with a release. [Dependencies and images](dependencies.md#reproducible-builds) tells how to keep the image reproducible.

## Tests on a phone

The tests on a real iPhone are optional. They must have a Mac, a USB cable, two tools on the Mac and a set-up of the phone. Do the set-up one time, as [client/device/README.md](../../client/device/README.md) tells. [TESTING.md, "Tests on a real iPhone"](../../TESTING.md#tests-on-a-real-iphone) gives the commands.

## Clean-up

**Goal:** remove the containers, networks, folders, images and worktrees that your work made.

**Before you start:**
- Commit and push the work that you want to keep.
- Make sure that no test script runs.

**Steps:**
1. If the full stack runs, stop it: `docker compose down`.
2. If you do not want the local data of the stack, stop it with `-v`. This deletes the volume `tallybound_data`: `docker compose down -v`.
3. Find the containers that have a name that starts with `tallybound-`: `docker ps -a --filter name=tallybound-`.
4. Remove each container that a test script left, with its name: `docker rm -f <name>`.
5. Find the networks that `bin/test` made: `docker network ls --filter name=tallybound-test-`.
6. Remove each of these networks: `docker network rm <name>`.
7. Remove the folders that the builds and the tests made:
   ```sh
   rm -rf client/node_modules client/dist e2e-results client/device/pw/out
   rm -rf docs-site/node_modules docs-site/dist docs-site/.astro docs-site/src/content/docs docs-site/public/favicon.png docs-site/src/assets/logo.svg
   ```
8. If you do not keep the local backup copy of the stack, remove the folder `backups` at the root of the checkout.
9. Remove the images that the scripts built:
   ```sh
   docker image rm tallybound-build tallybound-dev ghcr.io/akshaybhalotia/ironbank:latest
   ```
10. To get more space, remove the images that the scripts pulled. The next test run pulls them again. Find them with `docker images`.
11. Remove the build cache of Docker: `docker builder prune`.
12. If you made a builder for `bin/reproduce`, remove it: `docker buildx rm <name>`.
13. List the git worktrees: `git worktree list`.
14. Remove each worktree that you do not use: `git worktree remove <path>`.
15. Remove the records of the worktrees that have no folder: `git worktree prune`.
16. If you used `bin/device`, stop the proxy of Web Inspector on the Mac: `pkill ios_webkit_debug_proxy`.

These are the containers and networks that the scripts make:

| Script | Name | When the script removes it |
| --- | --- | --- |
| `bin/test` | The container `tallybound-test-<process ID>-valkey` and the network `tallybound-test-<process ID>` | At the end, also after a failure or a stop |
| `bin/e2e` | The container `tallybound-e2e-<process ID>` | At the end, also after a failure |
| `bin/device` | The containers `tallybound-device-server` and `tallybound-device-proxy` | At the start of the next run. They stay after the run |
| `docker compose` | The containers `tallybound-web-1`, `tallybound-worker-1` and `tallybound-redis-1`, the network `tallybound_default` and the volume `tallybound_data` | `docker compose down` removes the containers and the network. Only `-v` removes the volume |

`bin/device` also keeps its certificates in `~/Library/Application Support/tallybound-device-tests`, or in the folder that `TALLYBOUND_DEVICE_CERTS` gives. Remove that folder only if you do not test on the phone again. With a new folder, the phone must trust a new certificate.

**Result:**
- `docker ps -a --filter name=tallybound-` shows only its header line.
- `docker images` does not show `tallybound-build` or `tallybound-dev`.
- `git worktree list` shows only the worktrees that you use.

**If it fails:**
- **`docker image rm` tells that a container uses the image:** remove that container first (steps 3 and 4). Then do step 9 again.
- **`docker network rm` tells that the network has active endpoints:** a container is on the network. Remove the container first.
- **`rm` cannot remove a file in `backups`:** on Linux, the files can have user 65532 as their owner. Remove them with `sudo`.
- **`git worktree remove` refuses:** the worktree has changes or files that git does not know. Examine them. Commit the changes that you want to keep, then remove the worktree with `--force`.
- **After the clean-up, a test fails immediately:** run `bin/npm ci` again. Step 7 removed the packages of the app. Also run `DIR=docs-site bin/npm ci` for the user guide.

## Disk space

`docker system df` shows the space that the images, the containers, the volumes and the build cache use. These are the large items:

| Item | Approximate size |
| --- | --- |
| The Playwright image (`bin/e2e`) | 2.5 GB |
| `tallybound-build`, `tallybound-dev`, `dhi.io/node:26-dev` | 300 MB to 400 MB each |
| `client/node_modules` | 230 MB |
| `docs-site/node_modules` (the build of the user guide) | 210 MB |
| The build cache of Docker | It increases with each change to the `Dockerfile` and to the packages |

- **To make space,** do steps 9 to 11 of [Clean-up](#clean-up).
- **Docker Desktop** keeps all images in one disk file, with a maximum size in its settings. If the disk is full, builds stop with an error about space. Remove images and the build cache, or increase the size.
