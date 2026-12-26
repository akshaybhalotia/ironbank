# Style guide

This guide is for the code and for all the text in Tallybound.

**All the text that we write for this repository and its GitHub project follows ASD-STE100 Simplified Technical English (STE), Issue 9.** This rule applies to new text and to changed text. It applies to these types of text:
- **The docs:** all the Markdown files, for example README.md, build.md, CHANGELOG.md and this file. Also the pages of the user guide, in `user-docs/` (MDX files).
- **Code comments and doc comments,** in Python, TypeScript, shell scripts and the workflow files.
- **Product copy,** which is all the text that the app shows.
- **Error messages and log messages,** from the server, the app and the scripts.
- **Script output,** for example the text that the scripts in `bin/` and the management commands show.
- **Commit messages, pull request text and issue text,** which includes the titles and the comments.
- **Release notes and wiki pages.**

There are some exceptions, which [Where STE does not apply](#where-ste-does-not-apply) gives. This file gives the rules in different words. The STE standard is not in this repository, because ASD does not let other persons copy it. To get a copy from ASD, go to [asd-ste100.org](https://www.asd-ste100.org).

## Table of Contents

- [Code style](#code-style)
  - [Python: PEP 8 and the Django guide](#python-pep-8-and-the-django-guide)
  - [TypeScript: the Google guide](#typescript-the-google-guide)
  - [Data that the compiler cannot see](#data-that-the-compiler-cannot-see)
  - [Editors](#editors)
- [Comments](#comments)
- [Doc comments](#doc-comments)
  - [Which functions must have a doc comment](#which-functions-must-have-a-doc-comment)
  - [TypeScript: TSDoc](#typescript-tsdoc)
  - [Python: Sphinx fields](#python-sphinx-fields)
- [Simplified Technical English](#simplified-technical-english)
  - [The rules](#the-rules)
  - [Where STE does not apply](#where-ste-does-not-apply)
  - [Technical nouns and technical verbs](#technical-nouns-and-technical-verbs)
- [Product copy](#product-copy)
- [The checks: bin/docs](#the-checks-bindocs)

## Code style

The code follows 3 style guides, with no exceptions:
- [PEP 8](https://peps.python.org/pep-0008/) and the [Django coding style](https://docs.djangoproject.com/en/dev/internals/contributing/writing-code/coding-style/), for Python.
- [The Google TypeScript style guide](https://google.github.io/styleguide/tsguide.html), for TypeScript.

`bin/lint` examines the code with the tools below, and CI runs `bin/lint`. If a tool finds a problem, correct the code. Do not turn off the rule.

### Python: PEP 8 and the Django guide

- **The tool:** Ruff, with the settings in `server/pyproject.toml`. `ruff check` finds the problems and `ruff format` formats the code.
- **The rule groups:** E, W, F, I, B, UP, S, SIM, C4, PIE, RET, PERF, DTZ, DJ, RUF, ERA, BLE and PTH. The comments in `server/pyproject.toml` tell what each group examines.
- **The length of a line:** a maximum of 88 characters in code, and 79 in comments and docstrings. These are the limits of the Django guide. PEP 8 lets other style guides replace the limits of PEP 8 (79 and 72).
- **The sequence in a model:** the fields, the managers, `Meta`, `__str__` and the other special methods, `save`, `get_absolute_url`, and then the other methods.
- **`__str__` in a model** shows only IDs, numbers and status. It does not show names, usernames, endpoints, tokens or sealed data.

### TypeScript: the Google guide

- **The tools:**
  - Oxlint, with the settings in `client/.oxlintrc.json`. Its rules use the types (`options.typeAware`, with `oxlint-tsgolint`).
  - oxfmt, with the settings in `client/.oxfmtrc.json`. These are the settings of gts, the TypeScript tool of Google. Strings start and end with the symbol '. A line has a maximum of 80 characters. Other settings tell where to put spaces, commas and parentheses.
  - `client/tools/check_names.ts`, for two rules that Oxlint does not have: the case of names, and no private fields (`#name`).
- **oxfmt does not change the text in a Lit template** (`html```), because a change in its spaces can show on the screen.
- **Names:**
  - Types are UpperCamelCase.
  - Functions, methods and parameters are lowerCamelCase.
  - Variables are lowerCamelCase or CONSTANT_CASE. A variable that holds a class is UpperCamelCase.
  - A name does not start or end with an underscore (_). A parameter that the code does not use also has a name that tells what it is.
- **Files:** the names of files use snake_case, for example `check_names.ts`.
- **Exports:** use named exports only. Playwright reads its settings from the default export of `playwright.config.ts`. That file is the only exception, and a comment in it tells this.
- **Types:** do not use `any`. Use `unknown` for a value that has no known type.

### Data that the compiler cannot see

Some data comes from outside the code: rows from SQLite, CBOR from the log, JSON from the server, messages from other tabs and events from the page. TypeScript cannot know the types of this data.

- **Read this data with the checked readers** in `client/src/check.ts`: `readers.str`, `readers.num`, `readers.bool`, `readers.bytes`, `readers.rec`, `readers.listOf`, `readers.opt`, `readers.nullable` and `readers.elementOf`.
- **Each reader gives the value with its type.** If the value has a different type, the reader throws `Malformed`, with the name of the value.
- **Do not use a type assertion** (`x as T`) to make a value narrower. The Google guide prefers a check at runtime, and Oxlint finds the assertions (`no-unsafe-type-assertion`).
- **If a value can be missing,** use `readers.opt` (for undefined) or `readers.nullable` (for null).

### Editors

- **`.vscode/extensions.json`** recommends the extensions for VS Code: Ruff (`charliermarsh.ruff`), Oxc (`oxc.oxc-vscode`) and Python (`ms-python.python`).
- **`.vscode/settings.json`** formats each file when you save it. It also shows lines at the limits of the length of a line.
- **`.editorconfig`** gives the line endings, the indents and the limits to other text editors.

## Comments

**Write many comments.** Each function has a doc comment ([Doc comments](#doc-comments)). If the code does not show clearly the cause for a part of the code, that part has a comment.

- **Give the cause for the code.** Do not write the code again in words.
  - Bad: `// set i to 0`
  - Good: `// Start again from the oldest change, because a snapshot can be older than the log.`
- **Keep the decision identifier next to the cause.** For example, "(7a)" is the decision 7a in build.md. The comment must be clear without the identifier.
- **Write full sentences.** Each sentence has one topic, a verb, and the applicable articles ("a", "the").
- **Write short comments.** Write a long comment as a list of short sentences.
- **When you change the code, change its comment.** A comment that is not correct causes more problems than no comment.

## Doc comments

### Which functions must have a doc comment

These functions must have a doc comment:
- function declarations, methods, constructors and accessors.
- a function that has a name: a `const`, a class field, or a member of an object that a `const` holds.
- test helpers, which are the functions that tests use.

This code is boilerplate. It does not have a doc comment:
- migrations, and other code that a tool writes.
- Django's `Meta` classes, `__str__` and `__repr__`, and the app config (`apps.py`).
- settings constants. They are not functions. If the cause for a constant is not clear, write a comment for it.
- callbacks that have no name, for example the event handlers in templates.
- test cases, and the set-up and tear-down methods of the test framework. The name of a test tells the function of the test.

Each file starts with a comment that tells which items the file holds. Each class has a doc comment.

### TypeScript: TSDoc

```ts
/**
 * Find the hash of a service worker in the list of releases.
 *
 * The list comes from the release workflow (README, "Checking the app's updates").
 *
 * @param list - The list, as JSON: { releases: [{ version, sw_sha256, … }] }.
 * @param hash - The SHA-256 of the service worker script, as hex.
 * @returns "release" and its version if the list has the hash, or "not-release" if not.
 * @throws TypeError if the list is not JSON.
 */
```

- **The first line** is one sentence that starts with a verb, for example "Find", "Calculate" or "Keep".
- **The subsequent lines** give more information, if it is necessary. Put an empty line before them.
- **`@param name - …`:** write one tag for each parameter. For a destructured parameter, use a name for the object, for example `@param options - …`.
- **`@returns`:** write this tag if the function gives a value. A function of the type `void` or `Promise<void>` does not have this tag.
- **`@throws`:** write this tag if the function throws an error.
- **Do not write types in the tags.** TypeScript shows them.

### Python: Sphinx fields

```python
def client_sha256(root: Path) -> str | None:
    """Calculate one hash for all the app files that the server sends.

    For each file, in the sequence of the paths, the hash includes the path, a zero byte and the SHA-256 of the file.

    :param root: The folder that holds the built app (client/dist).
    :returns: The SHA-256 as hex, or None if the folder is not there.
    :raises PermissionError: If the server cannot read a file.
    """
```

- **The first line** is one sentence that starts with a verb.
- **The subsequent lines** give more information, if it is necessary. Put an empty line before them.
- **`:param name:`:** write one field for each parameter, but not for `self` or `cls`. For `*args` and `**kwargs`, write `:param args:` and `:param kwargs:`.
- **`:returns:`:** write this field if the function gives a value. A generator can have `:yields:` as an alternative.
- **`:raises Name:`:** write one field for each exception that the function raises by name. A `raise` without a name raises the same exception again, and does not have a field.
- **Do not write types in the fields.** The annotations show them.

## Simplified Technical English

### The rules

These are the rules of STE Issue 9 that we use. Each rule has its number in the standard.
- **Words (rules 1.1 to 1.4):** use only the approved words of the STE dictionary. Use each word as its part of speech, with its approved meaning, and in its approved forms. You can also use [technical nouns and technical verbs](#technical-nouns-and-technical-verbs).
- **Technical nouns (rules 1.5 to 1.11):** use one technical noun for one item. Do not use a technical noun as a verb.
- **Technical verbs (rules 1.12 and 1.13):** do not use a technical verb as a noun.
- **Spelling (rule 1.14):** use American spelling, for example "color" and "canceled".
- **Multi-word nouns (rules 2.1 and 2.2):** a multi-word noun has a maximum of 3 words. Write "the date of the statement for the card", not "the card statement date".
- **Verbs (rules 3.1 to 3.4):** use the infinitive, the imperative, and the simple present, past and future tenses. Use the past participle only as an adjective. Do not put auxiliary verbs together to make a long verb, such as "has been written".
- **The "-ing" form (rule 3.5):** use it only in a technical noun.
- **Voice (rule 3.6):** use the active voice. In descriptive text, you can use the passive voice only if you do not know who does the step, or if that is not important.
- **Steps (rule 3.7):** use a verb, not a noun, to tell about a step.
- **Sentences (rules 4.1 to 4.5):**
  - Write short and clear sentences.
  - Do not remove words to decrease the length of a sentence.
  - Put text that has many parts in a vertical list.
  - Use connecting words between sentences.
  - Use articles ("the", "a", "an") or "this" and "these".
- **Contractions (rule 4.2):** do not use contractions. **This rule has an exception in tallybound:** friendly copy can have contractions (see below). Instructions and error messages do not have contractions.
- **Instructions (rules 5.1 to 5.5):**
  - An instruction has a maximum of 20 words.
  - Write one instruction in each sentence, and use the imperative.
  - If there is a condition, put it first: "If the list is not available, do the check again."
  - A note gives information, not an instruction.
- **Descriptive text (rules 6.1 to 6.6):**
  - A sentence in descriptive text has a maximum of 25 words.
  - Each paragraph has one topic and a maximum of 6 sentences.
- **Warnings (rules 7.1 to 7.3):** start a warning with a clear command or condition. Then tell about the risk. For example: "Export your data first. When you sign out, Tallybound removes the copy on this device."
- **Punctuation (rules 8.1 to 8.7):**
  - Do not use the semicolon.
  - For the word count, a colon in a vertical list is the same as a period.
  - Text in parentheses counts as one word.
- **Style (rules 9.1 to 9.4):** do not use phrasal verbs. Always use the same words for the same item.

### Where STE does not apply

Some text cannot follow STE. Other text cannot do its work if it follows STE.
- **Labels, buttons, tabs, headings and menu items** are short. They use approved words, but the rules for sentences do not apply. Examples: "Reload", "Not now", "Budget heads".
- **Quoted text in comments (category 10):** the copy of the app, error codes, SQL and code.
- **Friendly copy:** empty states, celebrations, the names of stickers ("Came in under", "On track") and the headline of the landing page.
  - This copy is "playful" (the word of the owner). Keep it playful. Do not change it to STE.
  - This copy can have contractions.
- **Text that Tallybound did not write:** licenses, the names of libraries and services, and number formats such as "₹1,500.00".
- **`init_prompt.md`:** the first prompt of the project. It stays as the owner wrote it.
- **`CODE_OF_CONDUCT.md`:** it keeps the standard words of the Contributor Covenant.
- **Names and fixed forms:** the type at the start of a commit message (for example `feat:`), and the names of files, settings, commands and items in the code.
- **Test names:** the name of a test must be clear, but it can have more than 25 words.

### Technical nouns and technical verbs

STE lets you use the technical nouns and technical verbs of your subject field (rules 1.5 and 1.12). These are the technical nouns and technical verbs that Tallybound uses. Use each one with the same meaning in all the text.

One word has two meanings that are almost the same. An **entry** is a record in the Log of a workspace. A spend, a refund or a transfer is an entry, and an invite or a change of role is also an entry (a control entry).

- **Money:** amount, money, budget head, group, entry, spend, refund, transfer, income, correction, EMI, loan, card, statement, statement day, due day, account, currency, main currency, target, budget, share (the part of an amount that one member gives).
- **Persons:** workspace, household, personal workspace, member, earner, spender, viewer, role, invite, owner.
- **Plans:** month, the month's day, draft, live, what-if, the next 12 months.
- **Records:** the Log, tag, pivot, saved view, history, reminder, notification, sticker.
- **Data:** offline, online, export, import, backup, snapshot, SQL console, command palette.
- **Safety:** password, passkey, recovery code, app lock.
- **Releases:** release, service worker, hash, image, provenance, workflow, version, script.
- **Server:** user, username, secret, push subscription, request, response, session, cookie, CSRF token, header, endpoint, middleware, proxy, database, transaction, query, cache, queue, scheduler, stream, frame, process, environment variable, deployment, replica, URL, IP address, port, web worker.
- **Keys and signatures:** key, public key, private key, identity key, exchange key, signing key, master key, workspace key, subkey, signature, certificate, challenge, credential, authenticator, relying party, nonce, salt, MAC, ciphertext, envelope, sealed box, commitment, epoch, seq, byte, hex, canonical CBOR, pairing, join request, test vector, sign-in, sign-up, sign-out.
- **Software (category 19):** app, code, repository, client, screen, module, package, parser, overload, docstring, exit status, set-up, tear-down, browser, framework, event handler, settings, config, body, expression, declaration, license, format, number format, error message, comment, doc comment, function, method, constructor, accessor, class, field, parameter, callback, handler, template, constant, type, annotation, exception, generator, file, folder, path, link, server, job, check, test, test case, test helper, boilerplate, migration, tag, tool, library, service, label, button, tab, menu, error code, PR, CI, pull request, commit message, issue, project, wiki, wiki page, release notes, shell script, management command, log message, script output, Markdown, title.
- **Documentation (category 15):** text, copy, product copy, friendly copy, doc, docs, guide, style guide, standard, dictionary, rule, word, sentence, paragraph, verb, noun, adjective, article, contraction, multi-word noun, part of speech, phrasal verb, punctuation, colon, semicolon, period, parentheses, empty state, celebration, headline, landing page, heading, table of contents, decision, identifier, summary, list, line, topic, prose, pattern, possessive, British spelling, table, cell, column, anchor, link target, code block, inline code, HTML tag, HTML comment.
- **Grammar and STE (category 15):** technical noun, technical verb, subject field, infinitive, imperative, tense, simple present tense, simple past tense, simple future tense, past participle, auxiliary verb, active voice, passive voice, descriptive text, instruction, note, warning, meaning, form, spelling, connecting word, quoted text, word count.
- **Names (category 11):** Tallybound, ASD, ASD-STE100, Simplified Technical English, Issue 9, American English, Python, TypeScript, Django, TSDoc, Sphinx, GitHub, README.md, build.md, CHANGELOG.md, STYLE.md, AGENTS.md, CONTRIBUTING.md, TESTING.md.
- **Technical verbs (computer processes):** sync, export, import, restore, reconcile, sign in, sign out, run, build, parse, generate, commit, push, merge, report, reload, throw, raise, destructure, sign, seal, encrypt, decrypt, encode, decode, append, revoke, rotate, publish, stretch, pay, owe, save, delete, undo, tick, approve, upload, download, refuse, pick (select an item on the screen), edit (change an item that you saved before), skip (do not record one due payment or reminder), share (let other members see an item), join (become a member of a workspace).
- **Other words in product copy:** like (a preposition, with the meaning "for example": "Type the rate as a number, like 9.00").

## Product copy

- **Copy that the owner approved:** before you change it, show the words before the change and the words after the change together. Then get the approval of the owner.
- **Tests find text.** The browser tests find buttons, links and messages by their text, and a part of a name is sufficient to find it. When you change the copy, change the tests in the same PR. Do not give a new link a name that contains the name of a different link.
- **Keep friendly copy "playful"** ([Where STE does not apply](#where-ste-does-not-apply)).
- **Use the same name for the same item** in all the text ([Technical nouns and technical verbs](#technical-nouns-and-technical-verbs)).

## The checks: bin/docs

`bin/docs` examines the doc comments and the text of the docs:
- `server/tools/check_docs.py` examines the Python code in `server/` and `.github/scripts/`.
- `client/tools/check_docs.ts` examines the TypeScript code in `client/`.
- `server/tools/check_text.py` examines the Markdown files and the MDX files that git tracks ([The text check](#the-text-check)).

```sh
bin/docs            # the totals, and each problem in the text of the docs
bin/docs --list     # also each function that does not have a full doc comment, and each long sentence
bin/docs --strict   # stop with exit status 1 if there is a problem
```

### The doc comments

- **The check finds these problems.** A function that must have a doc comment does not have one. Or, the doc comment does not have one of these items:
  - a summary line.
  - a tag or field for each parameter.
  - `@returns` or `:returns:`, if the function gives a value.
  - `@throws` or `:raises:`, if the function throws.
- **The check reads only the code.** A function gives a value if its type tells this. If there is no type, the check looks at the body. A `return` with a value, a `yield`, and an arrow function with an expression as its body give a value.
- **The check does not examine words or the comments of files and classes.** Persons examine these. A person who has the STE standard can examine the words with it. The text check finds some general patterns ([The text check](#the-text-check)).
- **In CI,** the `docs` job uses `--strict`: a function without its doc comment, or a doc comment without its tags, stops the build. The job also shows the totals.

### The text check

The text check does not have the STE dictionary. Thus, it does not examine the words. It finds only some general patterns in the prose of the docs.
- **These patterns are problems:**
  - a semicolon, also in a table or a heading.
  - a contraction, for example "don't" or "it's". A possessive, for example "the app's updates", is not a contraction.
  - a British spelling, for example "colour", "behaviour", "organise", "centre" or "cancelled". The list is in `check_text.py`. Use the American spelling.
- **This pattern is only a report:** a sentence with more than 25 words. Each cell of a table is one sentence. For the word count, a colon is the same as a period, and text in parentheses is one word. A person examines each long sentence.
- **The check does not examine these parts of a file:**
  - code blocks and inline code.
  - link targets, URLs and HTML tags.
  - HTML comments.
  - in an MDX file: the frontmatter, the MDX comments (`{/* … */}`) and the component tags, for example `<Note>`.
  - quoted text ("…" and “…”). Quoted text can be product copy, and friendly copy can have contractions.
- **The check does not examine these files:** `init_prompt.md`, `tool_spec/`, `CODE_OF_CONDUCT.md` and the licenses ([Where STE does not apply](#where-ste-does-not-apply)).
- **The report:** each problem has the file, the line, the column, the rule and the text. With `--list`, the report also gives each long sentence and its number of words. The last line gives the totals.
- **In CI,** the `docs` job uses `--strict`: a problem stops the build. The summary of the run shows the number of long sentences.
- **If a heading has a problem,** change the heading. Then change each link to its anchor. The check has no list of exceptions.
