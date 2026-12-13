# Sigil Factory

A software factory for Azure DevOps. A service watches work items for `factory:*` tags,
runs a Claude agent for each stage of the work (triage, refine, plan, implement, review, fix build,
address review comments, add tests, release notes), writes the results back as comments, branches and pull requests,
and provides a dashboard for jobs, costs, transcripts and settings.

This page is for developers working on the factory. To install and run it, start with
[docs/installing.md](docs/installing.md). 

it, install the [plugin](docs/claude-plugin.md):
`/plugin marketplace add Sigil-Suite/sigil-plugins`, then
`/plugin install sigil-factory@sigil-suite`.

Before you spend time on it:

- **It works with Azure DevOps only**: Boards, Repos and Pipelines. It does not work with
  GitHub, GitLab or Jira.
- **You need your own Claude credential**: an Anthropic API key, under your own agreement
  with Anthropic. Running agents costs money; the factory has spending limits, and they are
  off until you set them. It also accepts a Claude subscription token, but Anthropic's terms
  limit using a Claude subscription through tools like this one: read them before you use
  one, and use it only for yourself, on your own subscription.
- **It runs agents that execute commands** on the machine it is installed on, in the repos
  you switch on. Read [SECURITY.md](SECURITY.md) before you point it at anything that matters.
- It is early (see [Status](#status)), and is offered as it is, with no warranty.

## Requirements

- Linux (Debian or Ubuntu; WSL2 included) for the steps below. See
  [Developing on macOS and Windows](#developing-on-macos-and-windows) for the others.
- Node.js 24 or later, and npm 10 or later
- git
- `bubblewrap`, `socat` and `ripgrep`, which the agent's sandbox needs and which `npm test`
  uses: `sudo apt-get install bubblewrap socat ripgrep`

## Get started

```sh
git clone https://github.com/Sigil-Suite/sigil-factory.git sigil-factory
cd sigil-factory
npm ci
npm run lint
npm run build
npm run typecheck
npm test
```

Build before `npm test`: one integration test makes the install package from the built
checkout. The browser tests are apart (`npm run test:browser`, after `npm run build`); they
need Chromium once per machine, `npx playwright install --with-deps chromium` on Linux.

Create a master key and tell the server where it and its data live. Use a folder outside
the repo, or `data/`, which git ignores. The repo clones and job workspaces go in a work
folder beside it, `data-work/`, which git ignores too:

```sh
export SIGIL_FACTORY_DATA_DIR="$PWD/data"
export SIGIL_FACTORY_MASTER_KEY_FILE="$HOME/.sigil-factory/master.key"
mkdir -p "$HOME/.sigil-factory"
npm run factory -- generate-master-key "$SIGIL_FACTORY_MASTER_KEY_FILE"
```

Run the server and the dashboard in two terminals:

```sh
npm run dev:server
npm run dev:web
```

- The server listens on `http://127.0.0.1:8787` and restarts when its code changes.
- The development dashboard is at `http://localhost:5173` and passes `/api` on to the
  server.
- With no account yet, the server prints a one-time setup code (look for `setupCode` in its
  output). Enter it in the dashboard to create the first account.

The agents of implement, fix, address and test, and the repo's setup and verification
commands, run in a sandbox. See [The agent's sandbox](docs/internals.md#the-agents-sandbox).

After `npm run build`, `node apps/server/dist/index.js` serves the built dashboard itself
at `http://127.0.0.1:8787/`, which is how it runs when installed.

### Developing on macOS and Windows

The factory itself is supported on Linux only in Version 1; the macOS and Windows installers
in `deploy/` are for Version 2 and not supported yet. For working on the code:

- **Native Windows:** lint, build, the type-check, `npm test` and the browser tests run.
  The sandbox does not, so its integration test and three cases that need POSIX permissions
  or symbolic links are skipped, each saying why, and a local factory refuses implement, fix,
  address and test until you run `npm run factory -- allow-unsandboxed-agents on`, after which
  their commands run unconfined as you. ShellCheck is usually not installed, so
  `npm run lint:shell` checks nothing there. Under a full `npm test`, one case of
  `factory.e2e.test.ts` can time out; it passes alone. Two cases need git 2.46 or later.
- **macOS:** not tried. The sandbox there is Seatbelt rather than bubblewrap, and two test
  cases need git 2.46 or later.
- **WSL2** is Linux for all of this, and the simplest way to work from a Windows machine.

## Scripts

| Command | What it does |
|---|---|
| `npm run build` | Type-checks and builds the shared package, the server and the dashboard |
| `npm run typecheck` | Type-checks everything, the test files and the browser tests included, without building the dashboard bundle. The build and Vitest do not check the server's test files; this does |
| `npm run lint` | Runs ESLint over the repository, and checks that `THIRD-PARTY-NOTICES.md` matches `package-lock.json` |
| `npm run lint:shell` | Runs ShellCheck on the shell scripts, or says it was not run when ShellCheck is not installed |
| `npm test` | Runs every test once, except the browser tests |
| `npm run test:unit`, `npm run test:integration`, `npm run test:e2e` | Run one tier of tests; see [docs/testing.md](docs/testing.md). `test:e2e` includes the browser tests |
| `npm run test:browser` | Runs the browser tests in Chromium against the built factory. Run `npm run build` first, and `npx playwright install chromium` once |
| `npm run test:smoke` | Runs only the browser tests tagged `@smoke`, the ones a pull request is gated on |
| `npm run test:all` | Runs every test, the browser tests included |
| `npm run test:live -- --project <project> --repo <repo>` | Shows what the live checks against the real Azure DevOps, Claude, Slack and Teams would do; add `--yes` to run them. See [docs/testing.md](docs/testing.md#live-checks) |
| `npm run dev:server`, `npm run dev:web` | Run the server and the dashboard for development |
| `npm run test:coverage` | Runs every tier with coverage and prints what each covers by folder; reports are written to `coverage/`. `npm run coverage:docs` then writes that table into [docs/testing.md](docs/testing.md#figures) |
| `npm run settings:docs` | Writes the list of settings in [docs/settings.md](docs/settings.md) from the settings registry; `npm run lint` fails when it is out of date |
| `npm run skill:docs` | Writes the reference files of the [plugin's skills](docs/claude-plugin.md) in `skills/` from the docs; `npm run lint` fails when they are out of date |
| `npm run docs:screenshots` | After `npm run build`, takes the dashboard's screenshots in `docs/images`, light and dark, with a fake Azure DevOps; see [docs/publishing.md](docs/publishing.md#screenshots) |
| `npm run wiki -- --out <folder> --deny <deny list>` | Makes the GitHub wiki from `docs/`; `npm run lint` fails when a guide links to something missing or a screenshot is shown nowhere. See [docs/publishing.md](docs/publishing.md#the-wiki) |
| `npm run package -- --out <folder>` | After `npm run build`, makes the install package the installers copy; see [docs/installing.md](docs/installing.md#the-package) |
| `npm run factory -- <command>` | The admin command; `help` lists every command |
| `npm run db:generate` | Generates a migration after `apps/server/src/db/schema.ts` changes |
| `npm run notices` | Writes `THIRD-PARTY-NOTICES.md` again after a dependency changes |

## Layout

| Path | Contents |
|---|---|
| `packages/shared` | Types and constants shared by server and dashboard |
| `apps/server` | The factory service: orchestrator, stages, agent runner, Azure DevOps client, API |
| `apps/server/prompts` | One Markdown prompt per stage |
| `apps/server/drizzle` | Generated SQL migrations, applied automatically at start-up |
| `tools/migrations` | The tool that writes a migration, for developers only; an installed factory does not have it |
| `apps/web` | The dashboard (React and Vite) |
| `deploy` | Install scripts and service definitions for Linux, macOS and Windows |
| `e2e` | The browser tests (Playwright) and the harness that starts the factory for them |
| `skills` | A Claude skill for writing work items for the factory and explaining its tags, and the Claude Code plugin that carries it; an installed factory does not have it |
| `docs` | Everything else; see below |

Tests sit next to the code they test: `*.test.ts` for unit tests, `*.integration.test.ts`
and `*.e2e.test.ts` for the other tiers. The browser tests are apart, in `e2e/*.spec.ts`.

## Making a change

1. Branch from `main`.
2. Make the change with tests, following [docs/testing.md](docs/testing.md). Run `npm run lint`,
   `npm run build`, `npm run typecheck` and `npm test`.
3. After changing `apps/server/src/db/schema.ts`, run `npm run db:generate` and commit the
   migration it writes. After adding, removing or upgrading a dependency, run
   `npm run notices` and commit the file it writes.
4. Update the page in `docs/` that describes what you changed.
5. Open a pull request into `main`. The pipeline in `azure-pipelines.yml` runs in Azure
   DevOps, the repository's home: lint, build, the type-check and the tests, and the pull
   request cannot be completed until it passes.

## Issues and pull requests

GitHub has a one-way mirror of `main`. Open issues there: each is triaged by hand into the
backlog in Azure DevOps, where the code is maintained. Pull requests are not accepted on
GitHub; to change the factory for yourself, fork it under its licence. See
[CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md) for a security problem, and
[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Documentation

| Page | What is in it |
|---|---|
| [docs/installing.md](docs/installing.md) | The ways to install, and which playbook to follow |
| [docs/playbooks/linux.md](docs/playbooks/linux.md) | Linux and WSL2: install, run, upgrade, back up, remove |
| [docs/playbooks/macos.md](docs/playbooks/macos.md) | macOS: the same |
| [docs/playbooks/windows.md](docs/playbooks/windows.md) | Windows: the same |
| [docs/playbooks/setting-up.md](docs/playbooks/setting-up.md) | First sign-in, configuring, troubleshooting; the same on every platform |
| [docs/playbooks/validating.md](docs/playbooks/validating.md) | Validating the factory with the reference suite, and keeping the evidence |
| [docs/playbooks/plans.md](docs/playbooks/plans.md) | Plans as work items: adding the Plan type to a process, approving a plan, the Task fallback |
| [docs/using-the-factory.md](docs/using-the-factory.md) | Tags, stages, plan approval, limits and the other rules for what runs |
| [docs/work-item-skill.md](docs/work-item-skill.md) | The Claude skill that writes and checks work items for the factory and explains its tags: installing it, using it, keeping it in step with the docs |
| [docs/claude-plugin.md](docs/claude-plugin.md) | The Claude Code plugin that carries the skills (work items, setting up an installed factory, its admin command), and its marketplace: installing and updating it, where it is, publishing it at a release |
| [docs/settings.md](docs/settings.md) | Every setting a project or repo can set differently: what it takes, where it is changed, what it records |
| [docs/dashboard.md](docs/dashboard.md) | The screens, users and roles, sensitive changes, the audit log |
| [docs/integrations.md](docs/integrations.md) | Slack and Teams notifications, Azure DevOps webhooks |
| [docs/admin-command.md](docs/admin-command.md) | Configuring from a terminal, and every command |
| [docs/testing.md](docs/testing.md) | How the tests are organised and what a change must add; the short form is in [CLAUDE.md](CLAUDE.md) |
| [docs/api.md](docs/api.md) | The dashboard's HTTP API |
| [docs/internals.md](docs/internals.md) | Code layout in detail, start-up configuration, credentials, database, logging, CI |
| [docs/live-checks.md](docs/live-checks.md) | What the live checks against the real services have verified, and when |
| [docs/publishing.md](docs/publishing.md) | The GitHub mirror: how its commits are made and scanned for private names, the wiki made from these pages and its screenshots, and what happens to issues and pull requests there |

## Status

Early development. **Version 1** is the factory as a Linux service (Debian or Ubuntu, WSL2
included), installed with `deploy/install.sh`, working against Azure DevOps with an Anthropic
API key. The macOS and Windows installers are for Version 2.

What has run against the real services is recorded in [docs/live-checks.md](docs/live-checks.md).
In short:

- Every stage has run as a whole job against a live Azure DevOps organization and the real
  Claude service: all but fix through the [reference suite](docs/playbooks/validating.md),
  and refine to review and address in seven whole Feature runs, one of which ran a fix job.
- The factory's calls to Azure DevOps pass the live checks, as a person and as a service
  principal, except the twelve checks of Feature runs, which have not run.
- The Linux installer has run on Ubuntu 24.04, under WSL2 and on a server, where the pipeline
  deploys each build of `main`. The macOS installer has not run on a Mac, and the Windows
  installer has not registered its scheduled task.
- Not checked live: a Claude API key, Teams, the Slack app and its buttons (a Slack
  webhook's message has been sent), the agent's sandbox by its own check, and the rest of
  [Not verified live](docs/live-checks.md#not-verified-live).

## Licence

Copyright 2026 Michael Liang. Licensed under the [Apache License 2.0](LICENSE): you may use,
change and share it, for any purpose, provided you keep the licence and the notices.

- [NOTICE](NOTICE) is the copyright notice to keep with any copy.
- [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) lists the packages an installed factory
  runs with and their licences.
- The Claude Agent SDK, which runs the agents, is not open source. Anthropic provides it
  under its own terms, and this licence gives no rights to it.
- What the factory writes into your repos (code, comments, pull requests) is yours. This
  project claims nothing over it.
