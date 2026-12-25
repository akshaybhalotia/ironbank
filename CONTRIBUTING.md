# Contributing

Thanks for contributing! :smile:
We love contributions from everyone.

By participating in this project,
you agree to abide by our [code of conduct](./CODE_OF_CONDUCT.md).

The following is a set of guidelines for contributing. These are mostly guidelines, not rules. Use your best judgment, and feel free to propose changes to this document in a pull request.

_Note: Contributions should be made via pull requests to the `main` branch of the repository._

## Table of Contents

1. [Styleguides](#styleguides)
2. [What should I know before I get started?](#what-should-i-know-before-i-get-started)
3. [How Can I contribute?](#how-can-i-contribute)
4. [Contributing Code](#contributing-code)

## Styleguides

### Comments, doc comments and copy

Follow [STYLE.md](./STYLE.md):
- Write many comments, and give the cause for the code in them.
- Give each function a doc comment: TSDoc in TypeScript, and Sphinx fields in Python.
- Write comments, copy and docs in Simplified Technical English (ASD-STE100), with the exceptions that STYLE.md gives.

`bin/docs` shows each function that does not have a full doc comment.

### Commit Messages

Use [Conventional Commits](https://www.conventionalcommits.org/) only: every commit message starts with one of these types, a colon and a short description.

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

The code should:
- have meaningful names: `snake_case` in Python, `camelCase` in TypeScript;
- have no Ruff issues, including its security rules, and no TypeScript errors (`bin/lint` checks both);
- pass the test suite, with tests for new behaviour ([TESTING.md](./TESTING.md) tells you how to run each test);
- follow Django's conventions for file names, directory names and structure;
- stay simple: prefer what Django, the standard library and the browser already provide over new dependencies. Security-critical code (crypto, passkeys) always uses a maintained library, never a hand-rolled one;
- use roles, never person names, in tests, fixtures and docs ("a member", "the account owner").

## What should I know before I get started

- **How the project works:** see the [README](./README.md), the decisions in [`prompt_enhancement.md`](./prompt_enhancement.md), the encryption and sync protocol in [`protocol.md`](./protocol.md), and the design in [`design.md`](./design.md). Screens are built from the design system it describes: run `bin/gallery` to see every component.
- **The stack:**
  - server: Django, SQLite, Celery with Valkey, Docker;
  - client: TypeScript, Lit and SQLite in WebAssembly;
  - crypto: libsodium on both sides.
- **Releases and deployment:** [RELEASING.md](./RELEASING.md) tells maintainers how to make a release, and [DEPLOYING.md](./DEPLOYING.md) tells server owners how to run one. A change to `compose.yaml`, the settings or the release workflow must update them.
- **The protocol is the contract.** A change to the wire format or the validity rules must update `protocol.md` and the shared test vectors, and pass on both the server and the client.

## How Can I Contribute

You can contribute by:

- Reporting Bugs
- Suggesting Enhancements
- Code Contribution
- Pull Requests

Security problems go through [SECURITY.md](./SECURITY.md), not public issues.

## Contributing Code

1. Checkout the latest `main` branch to make sure the feature hasn't been implemented or the bug hasn't been fixed yet.
2. Check the [issue tracker](https://github.com/akshaybhalotia/ironbank/issues) to make sure someone already hasn't requested it and/or contributed to it.
3. Fork it!
4. Create your feature branch: `git checkout -b feature/my-new-feature`
5. Set up and run the app locally (see [Run project locally](./README.md#run-project-locally)).
6. Run the tests, as [TESTING.md](./TESTING.md) tells you. For a change that touches the phone, also do the checks by hand.
7. Add your changes: `git add <paths>`
8. Commit your changes: `git commit -m 'feat: Add some feature'`
9. Push to the branch: `git push origin feature/my-new-feature`
10. Submit a pull request :sunglasses:

### Pull Requests

Make sure to document the contributions well in the pull request.
Pull requests should have:

- A concise commit message.
- A description of what was changed/added.
- An entry under "Unreleased" in [CHANGELOG.md](./CHANGELOG.md) for user-facing changes.

By contributing, you agree that your code and design assets are licensed under [AGPL-3.0-or-later](./LICENSE) and your documentation under [CC BY-NC-SA 4.0](./LICENSE-docs), as described in the [README](./README.md#license).

You can find inspiration here for a [good commit message](http://tbaggery.com/2008/04/19/a-note-about-git-commit-messages.html).

Others will give constructive feedback.
This is a time for discussion and improvements,
and making the necessary changes will be required before we can
merge the contribution.
