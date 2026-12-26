# The developer manual of tallybound

This manual is for the persons who build, test, keep, extend and examine tallybound. Each page gives the procedures for one task or for a group of tasks. You can do each procedure with the repository, Docker and a browser. Other help is not necessary.

The manual does not repeat the other docs. When a different doc gives the details, the manual gives a link to its section. The other docs are:
- [README.md](../../README.md): the project, the settings, the backups and the checks of a release.
- [CONTRIBUTING.md](../../CONTRIBUTING.md): branches, commit messages and pull requests.
- [STYLE.md](../../STYLE.md): the code style, the comments, the doc comments and the rules for all text.
- [TESTING.md](../../TESTING.md): each type of test, and the commands that run it.
- [DEPLOYING.md](../../DEPLOYING.md): how a server owner runs a release.
- [RELEASING.md](../../RELEASING.md): how a maintainer makes a release.
- [SECURITY.md](../../SECURITY.md): how to report a vulnerability.
- [protocol.md](../../protocol.md): the encryption and sync protocol. It is the contract between the server and the devices.
- [design.md](../../design.md): the design system of the app.
- [build.md](../../build.md): the decisions that we made during the build.

## How to use this manual

- **To know the project,** first read the three pages about the structure: [The map of the code](code-map.md), [How data moves](data-flow.md) and [The rules that a change must keep](design-rules.md).
- **To do a task,** find the task in [The tasks](#the-tasks). Then go to its page.
- **Each procedure** has the same parts: the goal, what you must have first, the steps, how to know that the procedure worked, and what to do if it fails.
- **Commands start at the root of the checkout,** unless the step tells you a different folder.
- **Placeholders** are in angle brackets, for example `<version>`. Replace each one with your value.

## The pages

| Page | What it holds |
| --- | --- |
| [The map of the code](code-map.md) | Each folder and the important modules, and what each one holds |
| [How data moves](data-flow.md) | From a device, through the engine and the server, to the other devices, and push notifications |
| [The rules that a change must keep](design-rules.md) | The design rules, with links to protocol.md and SECURITY.md |
| [Prepare a computer](setup.md) | The first set-up, and the clean-up after work |
| [The daily loop](daily-loop.md) | Edit, run and test, and the checks for each change |
| [Tests and failures](tests.md) | Each layer of tests, one test at a time, and how to read a failure |
| [Find the cause of a problem](debugging.md) | The server, the screens, the engine, sync, push, the service worker and the user guide |
| [Examine a pull request](code-review.md) | What to examine in a pull request, with checklists |
| [Dependencies and images](dependencies.md) | Add or change a package, a base image or a GitHub Action |
| [Changes to data and formats](data-changes.md) | Migrations, the schemas on the device, the content rules, the wire format and the vectors |
| [Add a new part](extending.md) | A screen, a record type, an API endpoint, a rule, a notification, a setting and other parts |
| [Operate a server](operations.md) | Run a server, backups, restores and problems on the server |
| [Leaks, vulnerabilities and attacks](security-response.md) | A leaked secret, a vulnerability report, a lost device, an attacked server and a bad release |
| [Releases](releases.md) | The work before and after a release |
| [Examine the crypto, the protocol and a release](auditing.md) | The crypto, the protocol, the trust boundaries, a release image and the dependencies |
| [Work on the docs](docs-work.md) | The doc comments, the text checks, the user guide and its site on GitHub Pages, and which doc to change for each change |

## The tasks

This list gives each task that a developer or a maintainer must know how to do, and the page that tells how to do it.

### Know the project

| Task | Page |
| --- | --- |
| Find which folder and module holds a part of the app or the server | [The map of the code](code-map.md) |
| Follow a change from the screen to the server and to the other devices | [How data moves](data-flow.md) |
| Know which rules a change must not break | [The rules that a change must keep](design-rules.md) |

### Build and test

| Task | Page |
| --- | --- |
| Prepare a new computer for tallybound | [Prepare a computer](setup.md#the-first-set-up) |
| Remove the worktrees, the packages and the Docker images after work | [Prepare a computer](setup.md#clean-up) |
| Make a change and test it in a short loop | [The daily loop](daily-loop.md) |
| Find the tests and checks for a change | [The daily loop](daily-loop.md#the-checks-for-each-change) |
| Run the full stack from the checkout | [The daily loop](daily-loop.md#run-the-full-stack) |
| See the components in the gallery | [The daily loop](daily-loop.md#see-the-components) |
| Run each layer of tests, or one test | [Tests and failures](tests.md) |
| Read a failure in each layer of tests and in each CI job | [Tests and failures](tests.md#read-a-failure) |
| Write a new test in the correct layer | [Tests and failures](tests.md#write-a-test) |

### Find the cause of a problem

| Task | Page |
| --- | --- |
| Find a problem in the server: its log, a request, the database and the Celery jobs | [Find the cause of a problem](debugging.md#the-server) |
| Find a problem in the screens of the app | [Find the cause of a problem](debugging.md#the-screens) |
| Find a problem in the engine and the database worker | [Find the cause of a problem](debugging.md#the-engine-and-the-worker) |
| Find a problem in sync: a workspace that stopped, a change that did not count, a server fault | [Find the cause of a problem](debugging.md#sync) |
| Find a problem in push notifications and reminders | [Find the cause of a problem](debugging.md#push-and-reminders) |
| Find a problem in the service worker and the check of updates | [Find the cause of a problem](debugging.md#the-service-worker) |
| Find a problem in the user guide at `/docs/` | [Find the cause of a problem](debugging.md#a-page-of-the-guide-that-does-not-work) |

### Keep the code up to date

| Task | Page |
| --- | --- |
| Examine a pull request | [Examine a pull request](code-review.md) |
| Merge a Dependabot pull request | [Dependencies and images](dependencies.md#dependabot) |
| Add or change a Python package | [Dependencies and images](dependencies.md#python-packages) |
| Add or change an npm package | [Dependencies and images](dependencies.md#npm-packages) |
| Change a base image or a service image and its digest | [Dependencies and images](dependencies.md#images) |
| Change the version of Playwright and its image | [Dependencies and images](dependencies.md#playwright) |
| Change the version of Astro or Starlight, the packages of the user guide | [Dependencies and images](dependencies.md#the-packages-of-the-user-guide) |
| Change a GitHub Action | [Dependencies and images](dependencies.md#github-actions) |
| Keep the image reproducible | [Dependencies and images](dependencies.md#reproducible-builds) |
| Change a server model, with a Django migration | [Changes to data and formats](data-changes.md#server-models) |
| Change the schema of a database on the device | [Changes to data and formats](data-changes.md#the-databases-on-the-device) |
| Change the content rules, with a new rules version | [Changes to data and formats](data-changes.md#the-content-rules) |
| Change the control rules and the rule vectors | [Changes to data and formats](data-changes.md#the-control-rules) |
| Change the wire format or a format that only devices read | [Changes to data and formats](data-changes.md#the-wire-format) |
| Change the tables of the console and the exports | [Changes to data and formats](data-changes.md#the-console-schema) |

### Extend

| Task | Page |
| --- | --- |
| Add a screen | [Add a new part](extending.md#a-screen) |
| Add a record type (for example a type of entry) | [Add a new part](extending.md#a-record-type) |
| Add an API endpoint | [Add a new part](extending.md#an-api-endpoint) |
| Add a content rule or a control rule | [Add a new part](extending.md#a-rule) |
| Add a notification | [Add a new part](extending.md#a-notification) |
| Add a background job | [Add a new part](extending.md#a-background-job) |
| Add a management command | [Add a new part](extending.md#a-management-command) |
| Add a setting for server owners | [Add a new part](extending.md#a-setting) |
| Add a component, a color, an icon or an illustration | [Add a new part](extending.md#a-component) |
| Add a check on a real phone | [Add a new part](extending.md#a-check-on-a-phone) |

### Operate

| Task | Page |
| --- | --- |
| Run a server, and check its health | [Operate a server](operations.md#run-a-server) |
| Make sure that the backups work | [Operate a server](operations.md#backups) |
| Restore a server from its backup | [Operate a server](operations.md#restore) |
| Correct a lost secrets folder, a full disk or a bad release | [Operate a server](operations.md#problems-on-the-server) |
| Help a person who lost a password, a device or all devices | [Operate a server](operations.md#help-a-person) |

### Leaks, vulnerabilities and attacks

| Task | Page |
| --- | --- |
| Correct the effects of a leaked secret | [Leaks, vulnerabilities and attacks](security-response.md#a-leaked-secret) |
| Do the work for a vulnerability report | [Leaks, vulnerabilities and attacks](security-response.md#a-vulnerability-report) |
| Do the work for an advisory about a dependency | [Leaks, vulnerabilities and attacks](security-response.md#an-advisory-for-a-dependency) |
| Do the work for a lost or stolen device | [Leaks, vulnerabilities and attacks](security-response.md#a-lost-device) |
| Do the work for a server that a person attacked | [Leaks, vulnerabilities and attacks](security-response.md#an-attacked-server) |
| Do the work for a bad release | [Leaks, vulnerabilities and attacks](security-response.md#a-bad-release) |

### Release

| Task | Page |
| --- | --- |
| Prepare a release | [Releases](releases.md#before-a-release) |
| Make the release | [Releases](releases.md#make-the-release) |
| Check a release after the workflow | [Releases](releases.md#after-a-release) |

### Examine the crypto, the protocol and a release

| Task | Page |
| --- | --- |
| Examine the crypto | [Examine the crypto, the protocol and a release](auditing.md#the-crypto) |
| Examine the protocol and the rules | [Examine the crypto, the protocol and a release](auditing.md#the-protocol) |
| Examine the trust boundaries | [Examine the crypto, the protocol and a release](auditing.md#the-trust-boundaries) |
| Examine a release image | [Examine the crypto, the protocol and a release](auditing.md#a-release-image) |
| Examine the dependencies | [Examine the crypto, the protocol and a release](auditing.md#the-dependencies) |

### Work on the docs

| Task | Page |
| --- | --- |
| Write doc comments, and correct the problems that the check finds | [Work on the docs](docs-work.md#doc-comments) |
| Check the text of the docs | [Work on the docs](docs-work.md#the-text-of-the-docs) |
| Change or add a page of the user guide, and see it | [Work on the docs](docs-work.md#change-a-page-of-the-user-guide) |
| Build the site of GitHub Pages on your computer | [Work on the docs](docs-work.md#build-the-site-of-github-pages-on-your-computer) |
| Find the docs to change for each change to the code | [Work on the docs](docs-work.md#which-docs-to-change) |
| Record a decision in build.md and a change in CHANGELOG.md | [Work on the docs](docs-work.md#the-build-record-and-the-changelog) |
| Change this manual | [Work on the docs](docs-work.md#this-manual) |
