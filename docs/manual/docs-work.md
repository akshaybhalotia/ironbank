# Work on the docs

This page tells how to write doc comments and how to examine the text of the docs. It tells how to change the user guide and its site on GitHub Pages. It also tells which docs to change for each change to the code, and how to keep build.md, CHANGELOG.md and this manual correct. [STYLE.md](../../STYLE.md) gives the rules for all the text. This page gives the procedures around them.

- [Doc comments](#doc-comments)
- [The text of the docs](#the-text-of-the-docs)
- [The user guide](#the-user-guide)
- [The user guide on GitHub Pages](#the-user-guide-on-github-pages)
- [Which docs to change](#which-docs-to-change)
- [The build record and the changelog](#the-build-record-and-the-changelog)
- [This manual](#this-manual)

## Doc comments

**Goal:** give each function a full doc comment, so that `bin/docs --strict` stops with exit status 0, as in CI.

**Before you start:** `bin/npm ci` one time ([TESTING.md, "Doc comments"](../../TESTING.md#doc-comments-and-the-text-of-the-docs)). Read [STYLE.md, "Doc comments"](../../STYLE.md#doc-comments).

`bin/docs` runs [`server/tools/check_docs.py`](../../server/tools/check_docs.py) on `server/` and `.github/scripts/`, and [`client/tools/check_docs.ts`](../../client/tools/check_docs.ts) on `client/`. It takes two options:
- `--list`: show each problem as `<path>:<line> <name>: <item>`, where `<item>` is the item that is not there.
- `--strict`: stop with exit status 1 if there are problems.

**Steps:**
1. Write the doc comment when you write the function, in the form of [STYLE.md, "TypeScript: TSDoc"](../../STYLE.md#typescript-tsdoc) or ["Python: Sphinx fields"](../../STYLE.md#python-sphinx-fields).
2. Show the problems: `bin/docs --list`.
3. For each line, open the file at that line, and add the item that the line names. The table below tells what to add.
4. Run the check as CI does: `bin/docs --strict --list`.
5. Read the words of each new doc comment again. The check does not examine the words ([STYLE.md, "The doc comments"](../../STYLE.md#the-doc-comments)).

| The item in the line | What to add |
| --- | --- |
| `doc comment` | A doc comment with a summary line that starts with a verb |
| `:param <name>:` or `@param <name>` | One field or tag for that parameter |
| `:returns:` or `@returns` | The field or tag for the value. The check finds a value from the return type, or from the body if there is no type |
| `:raises <Name>:` or `@throws` | One field for each exception that the function raises by name, or the tag for the throw |

**Result:** the last lines show `Python: <n> functions, 0 without a doc comment, 0 with missing fields.` and `TypeScript: <n> functions, 0 without a doc comment, 0 with missing tags.`. The exit status is 0.

**If it fails:**
- **The check names a function that is boilerplate:** read [STYLE.md, "Which functions must have a doc comment"](../../STYLE.md#which-functions-must-have-a-doc-comment). If the function is boilerplate in that list and the check names it, the check has a bug. Correct the check and its tests (`server/tallybound/tests/test_check_docs.py`, `client/test/check_docs.test.ts`).
- **The check asks for `:returns:` for a function that gives no value:** add the return type `None` (Python) or `void` (TypeScript).
- **`bin/docs` stops before the TypeScript part:** the Python part failed with an error. Read the error, and run `bin/run python3 tools/check_docs.py --list` alone.

## The text of the docs

**Goal:** make sure that new text and changed text follow ASD-STE100, as STYLE.md tells.

**Before you start:** read [STYLE.md, "Simplified Technical English"](../../STYLE.md#simplified-technical-english), with [its rules](../../STYLE.md#the-rules), [the exceptions](../../STYLE.md#where-ste-does-not-apply) and [the technical nouns and technical verbs](../../STYLE.md#technical-nouns-and-technical-verbs).

`bin/docs` also runs the text check, [`server/tools/check_text.py`](../../server/tools/check_text.py), on each Markdown file and each MDX file that git tracks. It finds semicolons, contractions and British spellings, and it reports the sentences with more than 25 words ([STYLE.md, "The text check"](../../STYLE.md#the-text-check)). It does not examine the words.

**Steps:**
1. Write each instruction as one sentence in the imperative, with a maximum of 20 words. Put a condition first.
2. Write each descriptive sentence with a maximum of 25 words, and each paragraph with a maximum of 6 sentences.
3. If you add a Markdown file, tell git about it: `git add <file>`. The text check examines only the files that git tracks.
4. Run the checks with the list of long sentences: `bin/docs --list`.
5. Correct each problem in the report. Each line gives `<file>:<line>:<column>: <rule>: <text>`.
6. Make each long sentence in your change short, or divide it into a list.
7. Use the names in [STYLE.md, "Technical nouns and technical verbs"](../../STYLE.md#technical-nouns-and-technical-verbs). Use one name for one item.
8. If you change product copy, obey [STYLE.md, "Product copy"](../../STYLE.md#product-copy).
9. Tell a person who has the STE standard to examine the words. The standard is not in the repository, because ASD does not let other persons copy it.

**Result:** the last line of the report starts with `Text:` and shows 0 problems. `bin/docs --strict` stops with exit status 0. The person who has the standard has no comments about the words.

**If it fails:**
- **A problem is in a heading:** change the heading. Then change each link to its anchor ([This manual](#this-manual), step 4). The check has no list of exceptions.
- **A problem is in text that STE does not apply to,** for example product copy or a name: put the text in quotes or in inline code. The check does not examine quoted text or code.
- **The check does not find your new file:** you did not tell git about the file (step 3).
- **A problem is in an MDX file of the user guide:** the check does not examine the frontmatter, the MDX comments, the `import` and `export` lines, and a string in an expression, for example `<summary>{"..."}</summary>`. A problem in other text is a real problem.
- `init_prompt.md`, `tool_spec/`, `CODE_OF_CONDUCT.md` and the license texts do not change, and the check does not examine them.

## The user guide

The user guide is for the persons who use the app. Its pages are in `user-docs/`, one MDX page for each feature. Starlight builds them into static pages with a search index (`docs-site/`). The server of each copy of Tallybound sends the guide of its own version at `/docs/`. In the app, the About part of Settings has the row "User guide", with the link "How to use tallybound".

### Change a page of the user guide

**Goal:** change or add a page, so that the guide agrees with the app.

**Before you start:** `DIR=docs-site bin/npm ci` one time. `DIR=docs-site` makes `bin/npm` run in `docs-site/`, not in `client/`.

**Steps:**
1. Open the page in `user-docs/`. For a new page, make the file `user-docs/<group>/<name>.mdx`, with the frontmatter `title` and `description`.
2. For a new page, add `<group>/<name>` to its group in `user-docs/sidebar.json`. The build stops if a page is not in `sidebar.json`, or if `sidebar.json` names a page that is not there.
3. Write a link to a different page from the root of the guide, for example `[Accounts](/books/accounts)`. The build adds the base path and the slash at the end.
4. Use these forms for the parts of a page:
   - A note: a line `:::note`, the text, then a line `:::`. A warning uses `:::caution`.
   - A question: `<details>`, then `<summary>{"<the question>"}</summary>`, a blank line, the answer, a blank line, and `</details>`. The question is a string, thus quotes in it must have a backslash.
   - Numbered steps with a title: `<Steps>` around a numbered list. Add `import { Steps } from '@astrojs/starlight/components';` after the frontmatter.
5. Build the guide: `DIR=docs-site bin/npm run build`.
6. See the built guide: `DIR=docs-site RUN_ENV="-p 4321:4321" bin/npm exec -- astro preview --host`. Then open `http://localhost:4321/docs/`.
7. Do the steps in [The text of the docs](#the-text-of-the-docs). `bin/docs` examines the MDX pages.
8. Run the browser test of the guide: `bin/e2e docs.spec.ts`. It tests the guide with the real headers of the server ([Tests and failures](tests.md)).

**Result:** the build shows `<n> pages, base /docs/` and stops with no error. The page is in the side bar, and its links open the correct pages. `bin/docs --strict` stops with exit status 0.

**If it fails:**
- **The build shows `<page>.mdx is not in sidebar.json`:** do step 2.
- **The build shows an MDX error:** a `{`, `}` or `<` in the text starts an expression or a tag. Put the text in inline code, or write the character as an entity, for example `&lt;`.
- **A link opens the "not found" page:** the link does not start at the root of the guide, or the page is not there. Write it as in step 3.
- **`astro preview` does not have the sandbox of the server:** `astro preview` sends the pages with no headers. To see the guide as the server sends it, run the full stack ([The daily loop, "Run the full stack"](daily-loop.md#run-the-full-stack)) and open `/docs/`.

### How the guide is built and sent

- **The build:** `npm run build` in `docs-site/` runs `pages.ts`, then `astro build`, with the telemetry of Astro off. `pages.ts` copies the pages into `docs-site/src/content/docs/`, which git does not track. The output is in `docs-site/dist/`.
- **The values of the build** come from the environment. `docs-site/astro.config.mjs` lists them: `DOCS_BASE`, `DOCS_SITE`, `PUBLIC_DOCS_VERSION`, `PUBLIC_DOCS_VERSIONS` and `PUBLIC_DOCS_HOME`.
- **The image:** the `docs` stage of the `Dockerfile` builds the guide. The `runtime` stage copies `docs-site/dist/` to `/docs-site/dist/`. The `docs-out` stage holds only the built pages, for `docker build --target docs-out --output <folder>`.
- **The version line:** in the image, it names the version (`TALLYBOUND_VERSION`). If `TALLYBOUND_REPO` is set, it also links to `https://<owner>.github.io/<repo>/`, the guides of all versions. A local build shows "a build of Tallybound that is not a release".
- **The server:** `SendFiles` (`server/tallybound/middleware.py`) sends the files from `DOCS_DIR`. `docs_headers` (`server/tallybound/settings.py`) adds the `Content-Security-Policy` `DOCS_CSP` and `Access-Control-Allow-Origin: *`. A path in `/docs/` that the guide does not have gets the "not found" page of the guide (`docs_missing`).
- **The sandbox:** `DOCS_CSP` starts with `sandbox allow-scripts`. Thus the browser gives the guide an origin of its own. Scripts of the guide cannot read the keys and the data of the app, and its requests do not send the session cookie. Do not add `allow-same-origin`.
- **The service worker** of the app does not answer for `/docs/` (`client/src/sw.ts`). Thus the browser gets the guide, not the page of the app.

## The user guide on GitHub Pages

GitHub Pages has the site of the repository: `https://<owner>.github.io/<repo>/`. The workflow `.github/workflows/pages.yml` builds it and publishes it. The site has these parts:
- **A folder for each release tag** (`vX.Y.Z/`). Each tag builds from its own commit, with the `docs-out` stage of its own `Dockerfile`. Thus the guide of a release does not change. If the `Dockerfile` of a tag has no `docs-out` stage, the site does not have that tag.
- **The folder `next/`**, from `main`. Its version line shows "next (not released)".
- **`versions.json`:** the list of the folders, for the version menu at the top of each page. The menu keeps the same page when you select a different version.
- **The root page** goes to the newest release, or to `next/` if there is no release. `404.html` is the "not found" page of `next/`.
- **The list of releases:** `releases.json` and `releases/<version>.json`, from the `gh-pages` branch ([Releases](releases.md#after-a-release)). If that branch is not there, `releases.json` has no releases.

The workflow runs on these events:
- **A push to `main`:** it builds the site and publishes it.
- **The end of the release workflow** (`workflow_run`): the release adds the new release to the `gh-pages` branch. Then this workflow publishes the site again, with the new list and the folder of the new tag.
- **A pull request that changes the guide, its build or the workflow:** it builds the site, but does not publish it.
- A fork does not publish the site.

The source of GitHub Pages is "GitHub Actions". The `gh-pages` branch only holds the list of releases. GitHub Pages does not send that branch.

### Build the site of GitHub Pages on your computer

**Goal:** see the site as the workflow builds it, before you change `build_pages.py`, `pages.yml` or the version menu.

**Before you start:** the tags of the repository (`git fetch --tags`), and Docker with a sign-in to `dhi.io`.

**Steps:**
1. Build the site into a folder that git does not track: `python3 -I .github/scripts/build_pages.py --repo akshaybhalotia/tallybound --out <site> --cache <cache>`.
2. Read the last lines. They give the versions, the target of the root page and the number of releases in the list.
3. Look at `<site>/versions.json` and `<site>/index.html`.
4. To see the pages, serve the folder at the path of the repository. For example, make the folder `<root>/tallybound/`, copy `<site>` into it, and run `python3 -m http.server -d <root> 8001`. Then open `http://localhost:8001/tallybound/`.

**Result:** the site has a folder for each tag with a `docs-out` stage, and `next/`. The version menu lists them.

**If it fails:**
- **A tag is not on the site:** the output shows that its `Dockerfile` has no `docs-out` stage. This is correct for a tag before the guide.
- **A built tag is old:** the cache keeps each tag by its commit. Remove the folder of that tag from `<cache>`, or use a new cache folder.
- **The workflow run failed in the `deploy` job:** GitHub Pages is not on, or its source is not "GitHub Actions". See [Releases, "After a release"](releases.md#after-a-release).

## Which docs to change

When you change an item in the first column, change the docs in the second column in the same pull request.

| You change | Change these docs |
| --- | --- |
| `compose.yaml`, a setting in `server/tallybound/settings.py` that a server owner sets, or `.github/workflows/release.yml` | [README, "Settings"](../../README.md#settings), [DEPLOYING.md](../../DEPLOYING.md) and [RELEASING.md](../../RELEASING.md) ([CONTRIBUTING.md](../../CONTRIBUTING.md#what-should-i-know-before-i-get-started)) |
| A management command | [README, "Server admin commands"](../../README.md#server-admin-commands) and [Operate a server](operations.md) |
| The backup, the restore or `server/tallybound/serve.py` | [README, "Backups"](../../README.md#backups), [DEPLOYING.md](../../DEPLOYING.md) and [Operate a server](operations.md) |
| The wire format, the control rules or the encryption | [protocol.md](../../protocol.md), and the vectors in `spec/vectors/` ([Changes to data and formats, "The wire format"](data-changes.md#the-wire-format)) |
| The content rules | `RULES_VERSION` and the rules version in protocol.md ([Changes to data and formats, "The content rules"](data-changes.md#the-content-rules)) |
| The threat model, or what the server can see | [protocol.md](../../protocol.md#threat-model) and [SECURITY.md](../../SECURITY.md) |
| A screen, a component, a color, an icon or an illustration | [design.md](../../design.md), and the gallery |
| Product copy | The browser tests that find the text ([STYLE.md, "Product copy"](../../STYLE.md#product-copy)) |
| A decision during the build, or a change to the plan | [build.md](../../build.md) ([The build record and the changelog](#the-build-record-and-the-changelog)) |
| An item that users can see | The "Unreleased" section of [CHANGELOG.md](../../CHANGELOG.md), and the pages of the user guide in `user-docs/` ([The user guide](#the-user-guide)) |
| `docs-site/`, the `docs` stages of the `Dockerfile`, `build_pages.py` or `pages.yml` | [The user guide](#the-user-guide) and [The user guide on GitHub Pages](#the-user-guide-on-github-pages) |
| A test layer, a test command or a CI job | [TESTING.md](../../TESTING.md) and [Tests and failures](tests.md) |
| The arguments of a script in `bin/` | The comment at the top of the script, [TESTING.md](../../TESTING.md), and each page of this manual that names the script |
| The rules for text or code | [STYLE.md](../../STYLE.md), and `AGENTS.md` if the change applies to AI coding agents |
| The steps of a release | [RELEASING.md](../../RELEASING.md) and [Releases](releases.md) |

To find each page of the manual that names an item, run `git grep -n '<item>' -- docs/manual`.

## The build record and the changelog

### Record a decision in build.md

**Goal:** record a decision, a default or a change to the plan, so that a person can find the cause at a subsequent time.

**Before you start:** the decision, and the person who made it.

[build.md](../../build.md) has one `##` section for each step of the build, for each examination of the code, and for each large change. In each section, these `###` parts can occur:
- **Decisions:** the decisions of the owner.
- **Defaults chosen while building:** the choices of the builder that the owner did not make.
- **Changes to the plan:** the items that are different from `prompt_enhancement.md`, `protocol.md` or `design.md`.
- **As built,** or **PR <n>: <topic> (as built):** what the pull request made.
- **Verified:** what the builder tested, and how.
- **Left for later** and **To check while building:** the open items.

**Steps:**
1. Find the section of the step or of the change. If there is none, add a `##` section at the end of the file.
2. Add the decision as one item in the correct part, with an identifier if other text names it.
3. If the decision changes the protocol, also change `protocol.md` ([build.md](../../build.md), top of the file).
4. In the code, put the identifier next to the cause ([STYLE.md, "Comments"](../../STYLE.md#comments)).

**Result:** the item is in build.md, and the comment in the code names it.

**If it fails:** if build.md and an earlier file are different, the entry in build.md is correct. Change the earlier file, or write the difference in "Changes to the plan".

### Add a line to the changelog

**Goal:** tell users about a change that they can see.

**Before you start:** a change that users can see.

[CHANGELOG.md](../../CHANGELOG.md) starts with the line `- Unreleased`. Each change is one item below it, indented by two spaces: `  - **<a short summary>:** <the change, in STE>`. A sub-list is indented by four spaces.

**Steps:**
1. Add one item below `- Unreleased`, at the top of its list.
2. Write the summary from the view of a user, for example what the user can do now.
3. If a server owner must do a step, write the step in the item, and give the setting or the command.
4. Write the item in STE.

**Result:** the "Unreleased" section has the item. At the release, the maintainer changes `- Unreleased` to the version and the date ([RELEASING.md, "Make a release"](../../RELEASING.md#make-a-release)).

**If it fails:** if users cannot see the change (for example a test or a refactor), do not add an item.

## This manual

**Goal:** keep this manual correct when the code changes.

**Before you start:** the change to the code, and its pull request.

The manual is in `docs/manual/`. [README.md](README.md) is the contents page. It holds the list of the pages and the list of the tasks, with a link to the section of each task. Each page has these parts:
- A title (`#`), one short paragraph about the page, and a list of its sections if it has more than 3.
- Procedures (`##` or `###`), each with **Goal**, **Before you start**, **Steps**, **Result** and **If it fails**.
- Reference sections (tables, maps and checklists), which do not have these parts.

**Steps:**
1. Find each page that names the item that you change: `git grep -n '<item>' -- docs/manual`.
2. Change the commands, the paths, the names and the results on those pages, in the same pull request.
3. If you add a task, add a row to the list of the tasks in [README.md](README.md), with a link to its section.
4. If you change a heading, change each link to its anchor: `git grep -n '<page>.md#<anchor>' -- docs '*.md'`.
5. Give a link to a different doc. Do not copy its text.
6. Examine each command and each name in the code before you write it. Do not give line numbers.
7. Do the steps in [The text of the docs](#the-text-of-the-docs).

**Result:** each command on the changed pages runs on the current code, and each link opens the correct section.

**If it fails:** if a link does not open its section, the anchor is not correct. GitHub makes an anchor from a heading: lowercase letters, a hyphen for each space, and no punctuation.
