# Work on the docs

This page tells how to write doc comments and how to examine the text of the docs. It also tells which docs to change for each change to the code, and how to keep build.md, CHANGELOG.md and this manual correct. [STYLE.md](../../STYLE.md) gives the rules for all the text. This page gives the procedures around them.

- [Doc comments](#doc-comments)
- [The text of the docs](#the-text-of-the-docs)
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
- **The check names a function that is boilerplate:** read [STYLE.md, "Which functions must have a doc comment"](../../STYLE.md#which-functions-must-have-a-doc-comment). If the function is boilerplate in that list and the check names it, the check has a bug. Correct the check and its tests (`server/ironbank/tests/test_check_docs.py`, `client/test/check_docs.test.ts`).
- **The check asks for `:returns:` for a function that gives no value:** add the return type `None` (Python) or `void` (TypeScript).
- **`bin/docs` stops before the TypeScript part:** the Python part failed with an error. Read the error, and run `bin/run python3 tools/check_docs.py --list` alone.

## The text of the docs

**Goal:** make sure that new text and changed text follow ASD-STE100, as STYLE.md tells.

**Before you start:** read [STYLE.md, "Simplified Technical English"](../../STYLE.md#simplified-technical-english), with [its rules](../../STYLE.md#the-rules), [the exceptions](../../STYLE.md#where-ste-does-not-apply) and [the technical nouns and technical verbs](../../STYLE.md#technical-nouns-and-technical-verbs).

`bin/docs` also runs the text check, [`server/tools/check_text.py`](../../server/tools/check_text.py), on each Markdown file that git tracks. It finds semicolons, contractions and British spellings, and it reports the sentences with more than 25 words ([STYLE.md, "The text check"](../../STYLE.md#the-text-check)). It does not examine the words.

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
- `init_prompt.md`, `tool_spec/`, `CODE_OF_CONDUCT.md` and the license texts do not change, and the check does not examine them.

## Which docs to change

When you change an item in the first column, change the docs in the second column in the same pull request.

| You change | Change these docs |
| --- | --- |
| `compose.yaml`, a setting in `server/ironbank/settings.py` that a server owner sets, or `.github/workflows/release.yml` | [README, "Settings"](../../README.md#settings), [DEPLOYING.md](../../DEPLOYING.md) and [RELEASING.md](../../RELEASING.md) ([CONTRIBUTING.md](../../CONTRIBUTING.md#what-should-i-know-before-i-get-started)) |
| A management command | [README, "Server admin commands"](../../README.md#server-admin-commands) and [Operate a server](operations.md) |
| The backup, the restore or `server/ironbank/serve.py` | [README, "Backups"](../../README.md#backups), [DEPLOYING.md](../../DEPLOYING.md) and [Operate a server](operations.md) |
| The wire format, the control rules or the encryption | [protocol.md](../../protocol.md), and the vectors in `spec/vectors/` ([Changes to data and formats, "The wire format"](data-changes.md#the-wire-format)) |
| The content rules | `RULES_VERSION` and the rules version in protocol.md ([Changes to data and formats, "The content rules"](data-changes.md#the-content-rules)) |
| The threat model, or what the server can see | [protocol.md](../../protocol.md#threat-model) and [SECURITY.md](../../SECURITY.md) |
| A screen, a component, a color, an icon or an illustration | [design.md](../../design.md), and the gallery |
| Product copy | The browser tests that find the text ([STYLE.md, "Product copy"](../../STYLE.md#product-copy)) |
| A decision during the build, or a change to the plan | [build.md](../../build.md) ([The build record and the changelog](#the-build-record-and-the-changelog)) |
| An item that users can see | The "Unreleased" section of [CHANGELOG.md](../../CHANGELOG.md) |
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
