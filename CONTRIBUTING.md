# Contributing

Thank you for your contribution! :smile:
We are happy to get contributions from all persons.

When you take part in this project,
you agree to obey our [code of conduct](./CODE_OF_CONDUCT.md).

This file gives guidelines for contributions. Most of them are guidelines, not rules. Use your best judgment. If you think that a change to this file is necessary, you can send it in a pull request.

_Note: Send each contribution as a pull request to the `main` branch of the repository._

## Table of Contents

1. [Styleguides](#styleguides)
2. [What should I know before I get started?](#what-should-i-know-before-i-get-started)
3. [How Can I contribute?](#how-can-i-contribute)
4. [Contributing Code](#contributing-code)

## Styleguides

### Comments, doc comments and copy

Obey [STYLE.md](./STYLE.md):
- Write many comments, and give the cause for the code in them.
- Give each function a doc comment: TSDoc in TypeScript, and Sphinx fields in Python.
- Write comments, copy and docs in Simplified Technical English (ASD-STE100), with the exceptions that STYLE.md gives.

`bin/docs` shows each function that does not have a full doc comment. It also shows each semicolon, contraction and British spelling in the docs.

### All text: Simplified Technical English

All the text that you write for this repository follows ASD-STE100 Simplified Technical English (STE), as [STYLE.md](./STYLE.md) tells you. This rule applies to the docs, comments, copy, error and log messages, script output, commit messages, pull requests, issues, release notes and wiki pages. STYLE.md gives the exceptions.

### Commit Messages

Use [Conventional Commits](https://www.conventionalcommits.org/) only. Each commit message starts with one of these types, a colon and a short description.

```bash
feat: Description # if a new feature is added
fix: Description # if a bug is fixed
refactor: Description # if code is refactored
docs: Description # if documentation is added
chore: Description # if tooling, CI or dependencies change
lint: Description # if a lint issue is fixed
```

### Issues

```bash
update: Description # if an update is required for a feature
bug: Description # if there is a bug in a particular feature
suggestion: Description # if you want to suggest a better way to implement a feature
```

### Code Styleguide

The code must obey these rules:
- Names have a clear meaning: `snake_case` in Python, `camelCase` in TypeScript.
- Ruff finds no problems, and that includes its security rules. TypeScript finds no errors. (`bin/lint` does the two checks.)
- All the tests pass, and there are tests for new behavior. ([TESTING.md](./TESTING.md) tells you how to run each test.)
- The names of files and folders, and the structure, obey the conventions of Django.
- The code is simple. Use the functions that Django, the standard library and the browser give before you add a new dependency. Code that is critical for security (crypto, passkeys) always uses a library that its authors keep up to date. It never uses code that we wrote ourselves for this purpose.
- Tests, fixtures and docs use roles, not the names of persons ("a member", "the account owner").

## What should I know before I get started

- **The developer manual:** [docs/manual/](./docs/manual/README.md) gives the map of the code, how data moves, the rules that a change must keep, and the procedure for each task.
- **How the project works:** read the [README](./README.md), the decisions in [`prompt_enhancement.md`](./prompt_enhancement.md), the encryption and sync protocol in [`protocol.md`](./protocol.md), and the design in [`design.md`](./design.md). The screens use the design system that `design.md` gives. To see each component, run `bin/gallery`.
- **The stack:**
  - Server: Django, SQLite, Celery with Valkey, Docker.
  - Client: TypeScript, Lit and SQLite in WebAssembly.
  - Crypto: libsodium on the two sides.
- **Releases and deployment:** [RELEASING.md](./RELEASING.md) tells maintainers how to make a release. [DEPLOYING.md](./DEPLOYING.md) tells server owners how to run a release. If you change `compose.yaml`, the settings or the release workflow, change these two files too.
- **The protocol is the contract.** If you change the wire format or the validity rules, change `protocol.md` and the shared test vectors too. The change must pass the tests on the server and on the client.

## How Can I Contribute

You can contribute with:

- Reports of bugs
- Suggestions for enhancements
- Code
- Pull requests.

For a security problem, use [SECURITY.md](./SECURITY.md). Do not open a public issue.

## Contributing Code

1. Get the most recent `main` branch. Make sure that the feature is not in it, or that the bug is not corrected in it.
2. Look at the [issue tracker](https://github.com/akshaybhalotia/tallybound/issues). Make sure that no other person asked for the same change or made it.
3. Fork the repository!
4. Make a branch for your feature: `git checkout -b feature/my-new-feature`
5. Install and run the app on your computer (see [Run project locally](./README.md#run-project-locally)).
6. Run the tests, as [TESTING.md](./TESTING.md) tells you. If your change has an effect on the phone, also do the checks by hand.
7. Add your changes: `git add <paths>`
8. Commit your changes: `git commit -m 'feat: Add some feature'`
9. Push to the branch: `git push origin feature/my-new-feature`
10. Open a pull request :sunglasses:

### Pull Requests

In the pull request, give clear and full information about your contribution.
A pull request must have:

- A short and clear commit message.
- Text that tells which items you changed or added. Write this text in STE, as [STYLE.md](./STYLE.md) tells you.
- An entry in the "Unreleased" section of [CHANGELOG.md](./CHANGELOG.md), if users can see the change.

The pull request template has a list of these checks.

When you contribute, you agree to these licenses: [AGPL-3.0-or-later](./LICENSE) for your code and design assets, and [CC BY-NC-SA 4.0](./LICENSE-docs) for your documentation. The [README](./README.md#license) gives more information.

For an example of a [good commit message](http://tbaggery.com/2008/04/19/a-note-about-git-commit-messages.html), read this page.

Other persons will tell you their opinion of your change, to help you.
At this time, we discuss the change and make it better.
Before we can merge the contribution,
you must make the changes that are necessary.
