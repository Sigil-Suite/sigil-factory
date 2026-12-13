# Working in this repository

Instructions for anyone changing Sigil Factory, person or agent. The longer explanation
of the testing rules, with examples, is in [docs/testing.md](docs/testing.md); the two
must say the same thing, so change them together.

These rules are about the factory's own code. The stage prompts in `apps/server/prompts`
govern the factory's work in other repos, which follow their own `CLAUDE.md`.

## Before you finish a change

Run all four, and fix what they report:

```sh
npm run lint
npm run build
npm run typecheck
npm test
```

- `npm run typecheck` is the only one that checks the types of the test files: Vitest runs
  them unchecked, and the build leaves them out. A fake must implement its interface and a
  fixture must have the real shape; do not silence an error with `any` or `@ts-ignore`.

- After changing `apps/server/src/db/schema.ts`, run `npm run db:generate` and commit the
  migration it writes.
- After changing `packages/shared/src/settings-registry.ts`, run `npm run settings:docs` and
  commit `docs/settings.md`. `npm run lint` fails when it does not match the registry.
- After changing a section of `docs/` that one of the plugin's skills is written from (see
  [docs/work-item-skill.md](docs/work-item-skill.md) and [The setup and admin
  skills](docs/claude-plugin.md#the-setup-and-admin-skills)), run `npm run skill:docs` and
  commit the `reference` folders it changes under `skills/`. `npm run lint` fails when one
  does not match the docs. A new skill folder under `skills/` must be added to
  `PLUGIN_SKILLS` in `apps/server/src/skill/skill-reference.ts`, or `npm run lint` fails.
- After changing a dashboard screen that a guide shows (see `docs/images`), run `npm run build`
  and `npm run docs:screenshots`, look at what changed, and commit `docs/images`. A guide links
  to a screenshot by its light picture; `npm run lint` fails when a link leads nowhere or a
  screenshot is shown by no guide.
- After adding, removing or upgrading a dependency, run `npm run notices` and commit
  `THIRD-PARTY-NOTICES.md`. `npm run lint` fails when it does not match `package-lock.json`.
- A new dependency that an installed factory runs with must be under a permissive licence
  (MIT, ISC, BSD, Apache-2.0 or the like). Anything else shows in the first table of
  `THIRD-PARTY-NOTICES.md`: say so in the pull request and do not add it without the
  owner's say-so.
- Every source file and script starts with `Copyright 2026 Michael Liang` and
  `SPDX-License-Identifier: Apache-2.0` as two comment lines, after a `#!` line or a
  `// @coverage pure` or `// @vitest-environment` mark. `npm run headers` adds them to a new
  file, and `npm run lint` fails a file without them.
- After changing a shell script, run `npm run lint:shell`; where ShellCheck is not installed
  it says it checked nothing, and the pipeline runs it.
- A file the installed factory reads at run time must be in the install package: add it to
  `INCLUDED` in `scripts/package.mjs`, which is the only list of what the installers copy.
- Update the page in `docs/` that describes what you changed, and the README if a
  developer's first steps changed.
- There is no Prettier configuration. Do not run a formatter over files; match the code
  around your change.

## Testing rules

### The three tiers

| Tier | Tests | May touch | File name |
|---|---|---|---|
| Unit | One function or class | Nothing outside the process: no database, file system, network, git or shell | `*.test.ts` |
| Integration | One module with something real and local | SQLite with migrations, the Fastify app, git on a temporary repo, a shell command | `*.integration.test.ts` |
| End to end | The whole factory or the whole dashboard, driven from outside | Everything local, including a real browser | `*.e2e.test.ts`, and `e2e/*.spec.ts` for the browser tests |

Live checks against real Azure DevOps, Claude, Slack and Teams sit outside the tiers. They
are run by hand or on a schedule, never on a pull request.

Tests sit next to the code they test, except the browser tests, which are in `e2e/`.

### The pyramid

Aim for mostly unit tests, a smaller set of integration tests, and a few end-to-end tests
(about 70%, 25% and 5% of cases). The shares are a direction, not a quota.

- New logic gets unit tests first.
- Add an integration test only for wiring a unit test cannot prove: SQL and migrations,
  sign-in and sessions, a route reaching its handler, git and shell behaviour.
- End-to-end tests are few and each covers a whole user path.
- Do not delete an integration test that proves real wiring. Remove one only when a unit
  test has made it redundant, and say which in the pull request.

### Making logic unit-testable

- Keep decisions in pure functions: values in, a value out, no I/O. A module of them starts
  with the line `// @coverage pure` (see Coverage).
- Keep database, HTTP, git and shell calls at the edges, in thin code that calls the pure
  functions.
- A handler or runner should read as: validate, fetch, decide (pure), act, build the
  answer (pure).
- Pass in what varies (the clock, `fetch`, the query function) so a test can replace it.

### Dashboard screens

- A screen in `apps/web/src/screens` has component tests beside it in `*.test.tsx`, in the
  unit tier. Start the file with `// @vitest-environment jsdom` and use `fakeApi`, `setupUser`
  and the view builders (`jobView`, `settingsView` and the rest) from `apps/web/src/testing.tsx`.
- Find elements by role and accessible name or by label, never by test id or class name,
  by position, or by pressing Enter in a box. Give a new control a name of its own that
  says what it acts on (an `aria-label` where the visible text is short: "Save the model
  for Review"), and name a card (`aria-label` on its `<section>`) so a test can scope to it.
- A control that sends a change is offered by role: make it with `useAction` from
  `apps/web/src/ui.tsx` (`action.to(path)`, then its `gate()` or `offer()` and its `post()`),
  so the path it is gated by is the path it posts to. It is disabled with the server's reason
  as its `title` when the server would refuse the request, and a refusal is shown in its card. The rule is `packages/shared/src/roles.ts`,
  which the server gates requests with; do not write a second one. Leave out only a form
  that shows nothing and would only collect what a refused request carries.
- Cover the loading, empty, error and populated states, and for each control that changes
  something: the request it sends, what is shown when the server refuses, and what a
  viewer and an operator are shown (`renderAs(role, <Screen />)` from `testing.tsx`).
- No snapshot tests.

### Browser tests

- The browser tests in `e2e/*.spec.ts` drive Chromium against the built factory, which
  `e2e/harness/server.ts` starts with a fake Azure DevOps and a scripted agent. They cover
  whole user paths and stay few: a few dozen cases at most. What one screen shows or sends
  belongs in its component test.
- Find elements by role and accessible name or by label, as in component tests. Never
  sleep: wait on what the page shows, or on what the fake Azure DevOps holds. Hold the
  agent with a `wait` step in its script, not with a delay.
- The tests reach the fake world only through the harness's control API. Never add a
  test-only route, flag or backdoor to the server or the dashboard.
- Nothing is retried. If a test fails because the product is wrong, keep the test as
  `test.fixme` with a comment, and report the bug.

### Commands

| Command | Runs |
|---|---|
| `npm test` | The three tiers in Vitest: everything except the browser tests |
| `npm run test:unit` | The unit tier |
| `npm run test:integration` | The integration tier |
| `npm run test:e2e` | The end-to-end tier: its Vitest tests, then the browser tests |
| `npm run test:browser` | The browser tests only |
| `npm run test:smoke` | The browser tests tagged `@smoke`, which gate a pull request |
| `npm run test:all` | Everything, the browser tests included |
| `npm run test:coverage` | Every Vitest tier with coverage, one report per tier and one for all, then the table of figures |
| `npm run test:coverage:unit` | The unit tier with coverage, held to the pure modules' 95% |
| `npm run coverage:docs` | Writes the figures of the last `npm run test:coverage` into docs/testing.md |
| `npm run test:live -- …` | The live checks against the real services, run by hand only |

The browser tests run against what `npm run build` last built, and need Chromium once per
machine: `npx playwright install chromium`. So does one integration test, which makes the
install package from the built checkout: run `npm run build` before `npm test`. On Linux
one integration test runs real commands in the sandbox and fails without bubblewrap, socat
and ripgrep (`sudo apt-get install bubblewrap socat ripgrep`); on native Windows it is
skipped. On native Windows these are skipped too, each saying why: two admin-command cases
about a key file's permissions and one holdout-files case about a symbolic link (Windows has
neither POSIX permissions nor, without Developer Mode, symbolic links). Two cases about a
branch spelt in another case need git 2.46 or later on Windows and macOS. Under a full
`npm test` on Windows, one case of `factory.e2e.test.ts` (a Feature from refine to review) can
time out; it passes alone. Run
`npm run test:browser` after a change to a screen, to sign-in, or to a path the browser
tests cover.

The pipeline runs on Node.js 24, the oldest the factory supports. It type-checks once
(`npm run typecheck`, after the build), then runs the three Vitest tiers at the same time in
one step (`scripts/coverage.mjs`), each in its own process with its output printed whole and
a failing tier named, and the browser tests after that step. A pull request's build runs only the browser tests tagged
`@smoke`; the build on `main` after a merge runs all of them. So run `npm run test:browser`
yourself before a pull request that touches a path the browser tests cover: the gate will
not catch a break outside the smoke set.

`npm run lint` fails a unit test file that imports the file system or `os`, the network
(`http`, `https`, `net`), a child process, the database (`@libsql/client`, `db/client.js`,
`db/testing.js`), the HTTP app (`app.js`), the factory (`factory.js`) or git
(`workspace/git.js`, `workspace/workspaces.js`). If a test needs one of those, it is an
integration test: rename the file. A pure module gets the same rule. Do not work around it.

### Coverage

- There are two gates, in `coverage-thresholds.ts`, and the build fails naming the file or
  folder and the figure when one is missed:
  - every pure module is held to 95% of lines and branches in the unit tier: the shared
    package, and each file whose first line is `// @coverage pure`;
  - every folder is held with all tiers together to its floor, set two points under what it
    measured, rounded down.
- Put new pure logic in a module with the `// @coverage pure` line. That line is the only
  place a pure module is declared.
- A change must not take a pure module below 95% or a folder below its floor. Do not lower a
  floor without saying why in the pull request. Floors are not raised as coverage rises, so
  a change that raises coverage does not edit the file.
- There is no unit-tier figure for a folder. Do not restructure code to raise one.
- `npm run test:coverage` measures each tier and all tiers together, applies both gates and
  prints the figures by folder. The table of figures in docs/testing.md is written by
  `npm run coverage:docs`; do not edit its numbers by hand.

### Fakes of outside services

The fakes of Azure DevOps, Claude, Slack and Teams encode assumptions about those
services. A wrong assumption passes every test and fails live.

- A change to a call the factory makes to one of those services is not verified until
  `npm run test:live` has passed with it. It uses real credentials and creates real things,
  so do not run it without the user's say-so; show its plan (no `--yes`) and ask.
- Anything new about how the factory talks to one of those services needs a live check
  before it is called verified.
- The two fakes of Azure DevOps, the gateways kept in memory (`orchestrator/fakes.ts`) and
  the HTTP fake (`e2e/harness/fake-azure-devops.ts`), are held to one contract,
  `orchestrator/gateways.contract.ts`. When a live check shows the service behaves otherwise,
  change both fakes and add the case to the contract.
- Say in the pull request what was checked live and what was only checked against a fake.
- What the factory takes Azure DevOps to do is written once, in `docs/internals.md`; what has
  been seen live, and when, in `docs/live-checks.md`. Record each live run there.

## Conventions a newcomer could not guess

- Tests sit next to their source, not in a separate folder. The browser tests in `e2e/` are
  the one exception.
- The README holds only what a developer needs to get started. Everything else is in
  `docs/`, and each change updates the page it affects.
- Commits and pull requests carry no Claude attribution lines: no "Generated with Claude
  Code", no `Co-Authored-By` trailer.
- Never print, log or commit a credential. Credentials go in through the admin command's
  prompt or the Credentials screen.
- Never name a private project, repo, organization, host or person in code, tests or docs,
  live-check records included: the repo is published. Use the made-up names in
  [docs/publishing.md](docs/publishing.md#what-must-not-be-published), or say "the Rust repo"
  or "the sandbox repo". The pipeline scans every build against a deny list kept outside the
  repo, and fails the build on a find.
- The factory is not run on this repository. Keep the Sigil Factory repo switched off in
  the factory's settings and try it on a sandbox repo of your own.
- Work goes in through a pull request into `main`; the pipeline in `azure-pipelines.yml`
  must pass before it can be completed.

## Other instruction files

Skill files and other agent instruction files in this repo point here instead of repeating
these rules.

- `skills/sigil-factory-work-items` is a skill for writing work items for the factory and
  explaining its tags, not for changing the factory: its `SKILL.md` points here for that.
- `.claude/settings.json` enables plugins from the owner's Claude Code marketplace
  ([mliang1604/liangify](https://github.com/mliang1604/liangify)): `core`, `typescript`,
  `node-service` and `playwright`. Where one of their skills disagrees with this file, this
  file wins.
