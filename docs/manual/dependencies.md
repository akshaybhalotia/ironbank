# Dependencies and images

This page tells how to add or change a dependency of Tallybound. A dependency is a Python package, an npm package, a base image, a service image or a GitHub Action. It also tells how to keep the image reproducible, and what to do when the `reproducible` job of CI fails.

- [Dependabot](#dependabot)
- [Python packages](#python-packages)
- [npm packages](#npm-packages)
- [Images](#images)
- [Playwright](#playwright)
- [GitHub Actions](#github-actions)
- [Reproducible builds](#reproducible-builds)
- [Where each version is written](#where-each-version-is-written)

All the commands run in containers. You do not install a package manager on the host. Before the first command, sign in to the registry of Docker's hardened images (`docker login dhi.io`), as [README.md, "Run project locally"](../../README.md#run-project-locally) tells.

## Dependabot

`.github/dependabot.yml` tells Dependabot to open pull requests one time each week. A person examines and merges each pull request. No tool merges them.

| Ecosystem | Folder | What it changes | Group |
| --- | --- | --- | --- |
| `uv` | `/server` | `server/pyproject.toml` and `server/uv.lock` | `python`: all packages in one pull request |
| `npm` | `/client` | `client/package.json` and `client/package-lock.json` | `npm`: all packages in one pull request |
| `npm` | `/docs-site` | `docs-site/package.json` and `docs-site/package-lock.json` (the build of the user guide) | All packages in one pull request |
| `docker` | `/` | The `FROM` lines of `Dockerfile` (tag and digest) | `images`: all images in one pull request |
| `docker-compose` | `/` | The Valkey image in `compose.yaml` | No group: one pull request for each image |
| `github-actions` | `/` | The `uses:` lines in `.github/workflows/` | `actions`: all actions in one pull request |

Dependabot gets the hardened images with the secrets `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN`, as CI does.

Dependabot does not change these items. Change them by hand ([Where each version is written](#where-each-version-is-written)):
- The Node image in `bin/npm`, `bin/e2e` and `bin/device`. These lines have a tag, but no digest.
- The gitleaks image in `ci.yml` and `security.yml`. A `docker run` line starts it, not a `uses:` line.
- The other files that must agree with a new major version of Python or Node ([A new major version of Python or Node](#a-new-major-version-of-python-or-node)).

### Merge a Dependabot pull request

**Goal:** merge the weekly changes of Dependabot only when they are safe.

**Before you start:** you have write access to the repository and the GitHub CLI (`gh`).

**Steps:**
1. Open the pull request and read the release notes that Dependabot includes for each package.
2. If a package has a new major version, read its notes about changes that are not compatible.
3. Make sure that all the CI jobs pass: `gh pr checks <number>`.
4. If the pull request changes `Dockerfile`, make sure that the two `dhi.io/python:3.15-dev` lines have the same digest, and that the two `dhi.io/node:26-dev` lines have the same digest.
5. If the pull request changes the Node image, change `bin/npm`, `bin/e2e` and `bin/device` in the same pull request if the tag changed.
6. If the pull request changes `@playwright/test`, read [Playwright](#playwright).
7. If the pull request changes `docs-site/`, read [The packages of the user guide](#the-packages-of-the-user-guide).
8. If the pull request changes a tool of `bin/lint` (Ruff, ty, Oxlint, oxfmt, TypeScript), get the branch and run `bin/lint`.
9. If a user can see the change, add a line to the "Unreleased" section of `CHANGELOG.md`. An example is a new Litestream version.
10. Merge the pull request on GitHub.

**Result:** the pull request is merged and CI on `main` passes.

**If it fails:**
- **A CI job fails:** get the branch in a worktree ([Examine a pull request, "Get a pull request on your computer"](code-review.md#get-a-pull-request-on-your-computer)). Correct the code in the same branch, or close the pull request and tell Dependabot to ignore that version (`@dependabot ignore this version` in a comment).
- **The `lint` job fails with a new rule of Ruff or Oxlint:** correct the code. Do not turn off the rule ([STYLE.md, "Code style"](../../STYLE.md#code-style)).
- **The `reproducible` job fails:** read [Reproducible builds](#reproducible-builds).
- **Dependabot cannot get a `dhi.io` image:** make sure that the two Docker Hub secrets are correct and that the token is current.

## Python packages

`server/pyproject.toml` gives the names of the packages of the server. `server/uv.lock` pins each package, with its hashes. uv comes from the image `dhi.io/uv` in the first stage of `Dockerfile`. Only the build stages have uv.

There are two groups:
- **The packages of the server** (`dependencies`) go into the runtime image.
- **The packages of the checks** (the `dev` group: Ruff, ty, django-stubs) go only into the `dev` stage of `Dockerfile`. `bin/lint` uses that stage (`TARGET=dev`). The runtime image never contains them (`uv sync --locked --no-dev`).

### Add a Python package

**Goal:** add a package to the server, pinned in the lock.

**Before you start:**
- Read [CONTRIBUTING.md, "Code Styleguide"](../../CONTRIBUTING.md#code-styleguide). Use Django, the standard library or a package that the server has, if one of them can do the work.
- For code that is critical for security, use a library that its authors keep up to date.

**Steps:**
1. Add the package to the server: `bin/run uv add <package>`.
2. For a package that only the checks use, add it to the `dev` group: `bin/run uv add --dev <package>`.
3. In `server/pyproject.toml`, remove the version range that uv wrote. The file gives only names, and the lock pins the versions.
4. Add a short comment after the name, as the other lines have. The comment tells why the server has the package.
5. Make the lock agree with the file again: `bin/run uv lock`.
6. Run the audit and the other checks: `bin/lint`.
7. Run the server tests: `bin/test`.
8. Commit `server/pyproject.toml` and `server/uv.lock` together.

**Result:** `bin/lint` and `bin/test` pass. The diff of `server/uv.lock` shows the new package and the packages that it uses.

**If it fails:**
- **`uv audit` finds an advisory:** select a version without the advisory, or select a different package.
- **The build stops at `uv sync --locked`:** `server/uv.lock` does not agree with `server/pyproject.toml`. Run `bin/run uv lock` again and commit the two files.
- **uv cannot find a version for Python 3.15:** the package does not support the Python of the image. Select a different package.

### Change the version of a Python package

**Goal:** move one package to a newer version without a Dependabot pull request, for example for an advisory.

**Before you start:** you know the package and the version that has the correction.

**Steps:**
1. Change only that package in the lock: `bin/run uv lock --upgrade-package <package>`.
2. Look at the diff of `server/uv.lock`. Make sure that only that package and the packages that it uses changed.
3. Run `bin/lint` and `bin/test`.

**Result:** the lock has the new version, and the checks and tests pass.

**If it fails:** if uv cannot select the new version, a different package limits it. Read the error of uv, then change the two packages together.

## npm packages

`client/package.json` gives each package of the app at one fixed version (no `^` or `~`). `client/package-lock.json` pins the full tree. `bin/npm` runs npm in the hardened Node image. It does not run install scripts (`npm_config_ignore_scripts=true`).

**Linux binaries:** TypeScript 7, Oxlint, `oxlint-tsgolint`, oxfmt and esbuild have binaries for each platform. `bin/npm` installs the Linux binaries into `client/node_modules`. Thus, run these tools only through `bin/npm`. If you run npm on the host in `client/`, `client/node_modules` gets binaries for the host, and the containers cannot use them. In this condition, run `bin/npm ci` again.

### Add an npm package

**Goal:** add a package to the app at one fixed version.

**Before you start:**
- Make sure that the browser or a package of the app cannot do the work.
- Make sure that the package works without its install scripts.

**Steps:**
1. For a package that the app loads, run `bin/npm install --save-exact <package>@<version>`.
2. For a package that only the tests or the build use, run `bin/npm install --save-exact --save-dev <package>@<version>`.
3. Make sure that `client/package.json` shows the version with no `^` or `~`.
4. Run the audit and the type check: `bin/lint`.
5. Run the unit tests: `bin/npm test`.
6. If the app loads the package, run the browser tests in one browser: `bin/e2e --project=chromium`.
7. Commit `client/package.json` and `client/package-lock.json` together.

**Result:** `bin/lint` and `bin/npm test` pass. `npm audit` in `bin/lint` finds no advisory.

**If it fails:**
- **The package must have its install script:** select a different package. The builds never run install scripts (`Dockerfile` uses `npm ci --ignore-scripts`).
- **`npm audit` finds an advisory:** select a version without the advisory.
- **The browser tests find a CSP violation:** the package adds inline styles, inline scripts or `data:` URLs. Read [design.md, "Where the design system lives"](../../design.md#where-the-design-system-lives). Select a different package.
- **A large package makes the first load slow:** load it only on the screen that uses it, as `client/src/ui/lazy.ts` does for zxcvbn-ts and uqr.

### Change the version of an npm package

**Goal:** move one package to a new version.

**Before you start:** you know the version that you want.

**Steps:**
1. Install the version: `bin/npm install --save-exact <package>@<version>`. Add `--save-dev` for a package in `devDependencies`.
2. If the package is `typescript`, `oxlint`, `oxlint-tsgolint` or `oxfmt`, run `bin/lint` and correct each new problem.
3. If the package is `@playwright/test`, also read [Playwright](#playwright).
4. If the package is `lucide-static`, open the gallery and look at each icon ([Add a new part, "A component"](extending.md#a-component)).
5. Run `bin/npm test` and `bin/lint`.

**Result:** the new version is in the two files, and the checks pass.

**If it fails:** read the release notes of the package. A new major version of TypeScript or Oxlint can add errors. Correct the code. Do not turn off a rule.

### The packages of the user guide

`docs-site/package.json` gives the two packages of the build of the user guide at one fixed version: `astro` and `@astrojs/starlight`. Starlight includes Pagefind, which makes the search index. `docs-site/package-lock.json` pins the full tree. These packages run only in the `docs` stage of `Dockerfile` and in `bin/e2e`. The image has only the built pages, not the packages. To run npm for the guide, put `DIR=docs-site` before `bin/npm`.

**Goal:** move Astro or Starlight to a new version.

**Before you start:** read the release notes of Starlight and of Astro. A version of Starlight works only with some versions of Astro (its `peerDependencies`).

**Steps:**
1. Install the versions: `DIR=docs-site bin/npm install --save-exact astro@<version> @astrojs/starlight@<version>`.
2. Make sure that `docs-site/package.json` shows the versions with no `^` or `~`.
3. Run the audit: `DIR=docs-site bin/npm audit --audit-level=low`.
4. Build the guide: `DIR=docs-site bin/npm run build`.
5. If the build shows a new warning, read it. A new version can change the name of a component or of a setting in `docs-site/astro.config.mjs`.
6. If Starlight changed `ThemeProvider` or `Banner`, compare them with the files in `docs-site/src/components/`, which replace them.
7. Run the browser test of the guide: `bin/e2e docs.spec.ts`.
8. Build the image two times, as the `reproducible` job does ([When the reproducible job fails](#when-the-reproducible-job-fails)).
9. Commit `docs-site/package.json` and `docs-site/package-lock.json` together.

**Result:** the build has no error, the browser test passes in the 3 browsers, and the two builds of the image are the same.

**If it fails:**
- **The browser test finds a CSP violation or a script error in the guide:** the new version uses a feature that the sandbox stops, for example `localStorage` or a request to a different site. Read [Find the cause of a problem, "The user guide"](debugging.md#the-user-guide).
- **The two builds of the image are different only in `/docs-site/dist/`:** the new version writes a time or a random value into the pages. Find the file with `compare_images.py`. Then select a different version.

## Images

Each `FROM` line of `Dockerfile` names its image with a tag and a digest (`<image>:<tag>@sha256:<digest>`). The Valkey image in `compose.yaml` also has a digest. The digest makes the build reproducible: the same commit always gets the same base image.

### Change a base image or a service image

**Goal:** move an image to a new tag or a new digest.

**Before you start:**
- You signed in to `dhi.io` (`docker login dhi.io`).
- `docker buildx` is available. Docker Desktop includes it.

**Steps:**
1. Find the digest of the index of the new tag: `docker buildx imagetools inspect <image>:<tag>`.
2. Copy the `Digest:` line at the top of the output. It is the digest of the index for all platforms. Do not copy the digest of one platform.
3. Find each line that names the image ([Where each version is written](#where-each-version-is-written)).
4. In each line, change the tag and the digest together.
5. If the image is `dhi.io/python:3.15-dev`, change its two lines in `Dockerfile` to the same digest.
6. If the image is Valkey, keep the form of the line: `bin/test` reads it with a regular expression (`image: dhi.io/valkey...`).
7. Run `bin/test`, `bin/lint` and `bin/npm test`.
8. If the image is in the runtime image (Python, Litestream), start the stack: `docker compose up -d --build`. Open `http://localhost:3000/api/v1/health`.
9. If users or server owners can see the change, add a line to `CHANGELOG.md`.

**Result:** the build uses the new image, the tests pass, and the `boot` and `reproducible` jobs of CI pass.

**If it fails:**
- **`imagetools inspect` gives `unauthorized`:** sign in to `dhi.io` again.
- **The build cannot find the digest:** you copied the digest of one platform, or a digest of a different tag. Do step 1 again.
- **`bin/test` stops with "compose.yaml does not have a dhi.io/valkey image":** the Valkey line does not have the form that `bin/test` reads. Write it as `image: dhi.io/valkey:<tag>@sha256:<digest>`.
- **The `boot` job fails after a Litestream change:** read the log of the job. The job looks for the text `"replicating to"` in the log of the web container. Read the release notes of Litestream for a change to its config or its log.

### A new major version of Python or Node

**Goal:** move the server to a new Python, or the app to a new Node, in all places.

**Before you start:** read [build.md, "Python 3.15 and Node 26"](../../build.md#python-315-and-node-26), the record of the last move. Dependabot changes only `Dockerfile`.

**Steps:**
1. For Python, change the tag and the digest of the two `dhi.io/python:<version>-dev` lines and the `dhi.io/python:<version>` line in `Dockerfile`.
2. For Python, change `requires-python` and `target-version` in `server/pyproject.toml`.
3. For Python, make the lock again: `bin/run uv lock`.
4. For Node, change the `dhi.io/node:<version>-dev` line in `Dockerfile`.
5. For Node, change the image tag in `bin/npm`, `bin/e2e` and `bin/device`.
6. For Node, change `engines.node` in `client/package.json` and the version of `@types/node`.
7. Run `bin/lint`, `bin/test` and `bin/npm test`.
8. Write the decision in `build.md` and a line in `CHANGELOG.md`.

**Result:** the build, the checks and the tests use the same version of Python or Node.

**If it fails:**
- **Django does not support the new Python:** wait for a Django release that supports it.
- **The type check finds new errors with `@types/node`:** correct the code.

## Playwright

The browsers in the Playwright image must have the same version as the npm package `@playwright/test`. Thus, `bin/e2e` and `bin/device` read the version from `client/package.json` and use the image `mcr.microsoft.com/playwright:v<version>-noble`. No other file names the version.

### Change the version of Playwright

**Goal:** move the browser tests to a new version of Playwright.

**Before you start:** you have about 2 GB of free disk space for the new image.

**Steps:**
1. Change the version: `bin/npm install --save-exact --save-dev @playwright/test@<version>`.
2. Run the browser tests: `bin/e2e`. The first run downloads the new image.
3. If you have a phone for the tests, run `bin/device browser` ([TESTING.md, "Tests on a real iPhone"](../../TESTING.md#tests-on-a-real-iphone)).
4. Remove the image of the earlier version: `docker image rm mcr.microsoft.com/playwright:v<previous-version>-noble`.

**Result:** the `e2e` job passes in the 3 browsers.

**If it fails:**
- **`bin/e2e` cannot find the image:** Microsoft did not publish an image for this version at this time. Wait, or select the previous version.
- **A test fails only in one browser:** read the trace in `e2e-results/` ([Tests and failures](tests.md#read-a-failure)). A new browser version can change the time or the order of events.

## GitHub Actions

The workflows name each action by its major tag, for example `actions/checkout@v7`. Dependabot opens one pull request for all actions when a new major tag comes. A minor version comes with no change to the workflows.

### Change an action

**Goal:** move an action to a new major tag.

**Before you start:** read the release notes of the action for inputs that changed.

**Steps:**
1. Change the tag in each workflow that uses the action: `grep -rn '<action>@' .github/workflows`.
2. Compare the inputs in the workflow with the inputs of the new version.
3. Push the branch, and make sure that CI passes.
4. If the action is in `release.yml` only, compare its inputs very carefully. The release workflow runs only on a tag. Thus, CI does not run it on a pull request ([RELEASING.md, "Before the first release"](../../RELEASING.md#before-the-first-release)).

**Result:** the jobs that use the action pass.

**If it fails:** if an input is not correct, change it as the release notes of the action tell. If a release job fails after a tag, read [RELEASING.md, "If a step fails"](../../RELEASING.md#if-a-step-fails).

### Change the version of gitleaks

**Goal:** move the secret scan to a new gitleaks version.

**Before you start:** find the new tag on the releases page of gitleaks.

**Steps:**
1. Change `ghcr.io/gitleaks/gitleaks:v<version>` in `.github/workflows/ci.yml` (the `secrets` job).
2. Make the same change in `.github/workflows/security.yml` (the `secrets` job).
3. Push the branch, and make sure that the `secrets` job passes.

**Result:** the two workflows use the same version.

**If it fails:** if the new version finds a secret that the earlier version did not find, read [Leaks, vulnerabilities and attacks, "A leaked secret"](security-response.md#a-leaked-secret). If it is not a secret, add its path to an `[[allowlists]]` entry in `.gitleaks.toml`. Give the entry a `description` that tells why it is not a secret.

## Reproducible builds

The same commit builds the same image. A person can build a release again and compare its digests with the published image ([README.md, "What the server runs"](../../README.md#what-the-server-runs), and [build.md, "PR 2: reproducible images (as built)"](../../build.md#pr-2-reproducible-images-as-built)).

### What keeps the image reproducible

| Item | Where | What it does |
| --- | --- | --- |
| A digest on each base image | `Dockerfile` | Each build gets the same base layers |
| `SOURCE_DATE_EPOCH` | `bin/reproduce` and `release.yml` | The time of the commit replaces the time of the clock |
| `rewrite-timestamp=true` | The output of `bin/reproduce` and `release.yml` | BuildKit sets the time of each file in each layer to `SOURCE_DATE_EPOCH` |
| One process compiles the bytecode | The `build` stage of `Dockerfile` | `uv sync` with `UV_COMPILE_BYTECODE=0`, then `python -m compileall` with `SOURCE_DATE_EPOCH=0` and `PYTHONHASHSEED=0`. Each `.pyc` has a hash, not a time, and the same bytes in each build |
| The `buildinfo` stage | `Dockerfile` | Only this small stage gets the version, the commit and the time. Thus a new commit changes only `/app/build.json` |
| The labels at the end | The last lines of `Dockerfile` | A new commit changes only the labels, not the layers before them |
| `npm ci` from the lock | The `client` and `docs` stages of `Dockerfile` | The app and the user guide have the same packages in each build |
| The guide has no time in it | The `docs` stage of `Dockerfile` | Starlight does not show the time of the last change, and the build has no sitemap in the image. Pagefind gives each file of the index a name from its content |
| Only committed files | `bin/reproduce` (`git archive` of `server`, `client`, `docs-site`, `user-docs`, `Dockerfile` and `.dockerignore`) | Files that you did not commit do not go into the image |
| No provenance or SBOM from BuildKit | `--provenance=false --sbom=false` | These items put the image in an index of its own. The release attests the image with signed attestations |

### What breaks it

- A `FROM` line or a `COPY --from` image without a digest.
- A step that writes the time of the clock, a random value or a host name into a file.
- A step that gets a file from the network without a pin, for example `curl` of a URL that always gives the most recent file.
- A tool that writes files in a different order in each run, for example parallel work that writes one file.
- A build argument that changes in each build and goes into a stage before `buildinfo`.
- A `LABEL` or an `ARG` that changes, before the end of `Dockerfile`.

### When the reproducible job fails

**Goal:** find which file is different between two builds of the same commit, and correct the step that makes it.

**Before you start:**
- A builder that writes OCI images: `docker buildx create --use`. The default builder of Docker Desktop cannot do this.
- Approximately 2 GB of free disk space for two image archives.

**Steps:**
1. Open the log of the `reproducible` job in CI.
2. Compare the two lines `first:` and `again:`. If the `config` digests are the same, only the compression is different.
3. Read the output of `compare_images.py` below these lines (see the table below).
4. To do the same check on your computer, commit your change first. `bin/reproduce` builds only the commit.
5. Build one time: `TALLYBOUND_REPRODUCE_DIR=$PWD/.repro/first bin/reproduce`.
6. Build again with no cache: `TALLYBOUND_REPRODUCE_DIR=$PWD/.repro/again bin/reproduce --no-cache`.
7. Compare the two archives: `bin/run python3 ../.github/scripts/compare_images.py ../.repro/first/image.tar ../.repro/again/image.tar`.
8. Find the stage of `Dockerfile` that writes the files that are different. Correct that step.
9. Remove the archives: `rm -rf .repro`.

**Result:** the two builds print the same `manifest` and `config` digests, and the `reproducible` job passes.

The output of `.github/scripts/compare_images.py`:

| Line | What it tells |
| --- | --- |
| `config <key>: <first> != <again>` | A field of the image config is different, for example `created`, `config` (the environment or the labels) or `history`. Look at the `ARG`, `ENV` and `LABEL` lines |
| `<n> layers != <m>` | The two builds have a different number of layers. A step ran in one build and not in the other |
| `layer <i>: <n> files are different (mode, uid, gid, mtime, link, sha256)` | Layer `i` has files that are different. The layers start at 0: first the layers of the base image, then one layer for each `COPY` line of the `runtime` stage. The script shows a maximum of 40 files |
| `<path>: (...) != (...)` | The 6 values of one file. A different `mtime` points to a timestamp that BuildKit did not rewrite. A different `sha256` points to content that changes, for example a `.pyc` or a file with a time in it |
| `(a zstd layer: this script cannot show its files)` | The layer uses zstd compression. The script cannot read it. Build with the default gzip compression |

**If it fails:**
- **The digests are different only in CI:** a base image without a digest can get a new version between the two builds. Make sure that each `FROM` line has a digest.
- **Only some `.pyc` files are different:** a step compiles bytecode in parallel. Compile in one process, as the `build` stage does.
- **`bin/reproduce` stops with "The script could not read the digests of the image":** the builder does not write OCI archives. Run `docker buildx create --use`.

## Where each version is written

Some images and versions are in more than one file. When you change one, change all its lines.

| Item | Files | Notes |
| --- | --- | --- |
| `dhi.io/uv` | `Dockerfile` (stage `uv`) | Dependabot `docker` |
| `dhi.io/python:3.15-dev` | `Dockerfile`, two times (stages `build` and `buildinfo`) | The two lines must have the same digest |
| `dhi.io/python:3.15` | `Dockerfile` (stage `runtime`) | The runtime image, with no shell |
| `dhi.io/node:26-dev` | `Dockerfile` (stages `client` and `docs`, with a digest), `bin/npm`, `bin/e2e`, `bin/device` (with no digest) | Dependabot changes only `Dockerfile`. The two lines in `Dockerfile` must have the same digest |
| `astro`, `@astrojs/starlight` | `docs-site/package.json` and `docs-site/package-lock.json` | [The packages of the user guide](#the-packages-of-the-user-guide) |
| `litestream/litestream` | `Dockerfile` (stage `litestream`) | Server owners see the change: write it in `CHANGELOG.md` |
| `dhi.io/valkey` | `compose.yaml` | `bin/test` reads this line to start Valkey for the tests |
| `mcr.microsoft.com/playwright` | `bin/e2e`, `bin/device` | The tag comes from `@playwright/test` in `client/package.json` |
| `ghcr.io/gitleaks/gitleaks` | `.github/workflows/ci.yml`, `.github/workflows/security.yml` | Dependabot does not change it |
| The Python version | `Dockerfile`, `requires-python` and `target-version` in `server/pyproject.toml` | [A new major version of Python or Node](#a-new-major-version-of-python-or-node) |
| The Node version | `Dockerfile`, `bin/npm`, `bin/e2e`, `bin/device`, `engines` and `@types/node` in `client/package.json` | [A new major version of Python or Node](#a-new-major-version-of-python-or-node) |

The lines without a digest in `bin/npm`, `bin/e2e` and `bin/device` do not go into the release image. Thus, they do not change the result of `bin/reproduce`. But the tests can get a different Node build from one week to the next.
