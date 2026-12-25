# Instructions for AI coding agents

This file is for AI coding agents that work in this repository. Persons can read it too. Obey these instructions
together with the instructions that the person who uses the agent gives.

## The rules to obey

- **[STYLE.md](./STYLE.md)** gives the rules for all the text and the code:
  - All the text that you write follows ASD-STE100 Simplified Technical English (STE), with the exceptions in
    STYLE.md. This rule applies to all these types of text:
    - The docs, code comments and doc comments.
    - Product copy, error messages, log messages and script output.
    - Commit messages, pull request text, issue text, release notes and wiki pages.
  - The code follows the code style of STYLE.md: PEP 8 and the Django guide for Python, and the Google guide for
    TypeScript.
  - Each function that STYLE.md names has a doc comment in the form that STYLE.md gives: TSDoc for TypeScript, and
    Sphinx fields for Python.
- **[CONTRIBUTING.md](./CONTRIBUTING.md)** gives the rules for branches, commit messages, pull requests and the
  changelog.
- **[TESTING.md](./TESTING.md)** tells you which tests to run and how to run them.
- **[docs/manual/](./docs/manual/README.md)** gives the map of the code, how data moves, the rules that a change must keep ([design-rules.md](./docs/manual/design-rules.md)), and the procedure for each task.

## Before you push

1. Run the tests that apply to your change, as TESTING.md tells you.
2. Run `bin/lint` and `bin/docs --strict`. CI runs the same checks. If you changed the user guide (`user-docs/`), also
   build it: `DIR=docs-site bin/npm run build`.
3. Make sure that each new or changed text follows STYLE.md.
4. If users can see the change, add a line in the "Unreleased" section of [CHANGELOG.md](./CHANGELOG.md).

## Public repository

This repository is public. Do not write the names of persons, hostnames, private addresses, secrets or other private
data in the files, commit messages or pull requests. Use roles ("a member", "the account owner") and placeholders.
