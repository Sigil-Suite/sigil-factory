# Testing

How the factory's own tests are organised, how to run them, and what a change is expected
to add. The rules themselves are in [CLAUDE.md](../CLAUDE.md), so that an agent working in
this repo follows them too; this page explains them. Change the two together.

What has run against the real Azure DevOps, Claude, Slack and Teams is in
[live-checks.md](live-checks.md). How the factory verifies its work in other repos is in
[using-the-factory.md](using-the-factory.md).

## The three tiers

| Tier | Tests | May touch | File name |
|---|---|---|---|
| Unit | One function or class | Nothing outside the process: no database, file system, network, git or shell | `*.test.ts` |
| Integration | One module with something real and local | SQLite with migrations, the Fastify app, git on a temporary repo, a shell command | `*.integration.test.ts` |
| End to end | The whole factory or the whole dashboard, driven from outside | Everything local, including a real browser | `*.e2e.test.ts`, and `e2e/*.spec.ts` for the browser tests |

Tests sit next to the code they test. The browser tests are the exception: they test the
whole product, so they have a folder of their own, `e2e/`. Each tier is a Vitest project in
`vitest.config.ts`, chosen by file name.

**Live checks** sit outside the tiers. They use the real services with real credentials,
create real things and cost money, so they are run by hand, never by the pipeline.

## The pyramid

Aim for mostly unit tests, fewer integration tests and a few end-to-end tests: about 70%,
25% and 5% of cases. The shares are a direction, not a quota; `npm test` prints each tier's
count.

- New logic gets unit tests first.
- Add an integration test only for wiring a unit test cannot prove: SQL and migrations,
  sign-in and sessions, a route reaching its handler, git and shell behaviour.
- End-to-end tests are few, and each covers a whole user path.
- An integration test that proves real wiring stays. Remove one only when a unit test has
  made it redundant, and say which in the pull request.

## Making logic unit-testable

Keep decisions in pure functions, and database, HTTP, git and shell calls at the edges. A
handler or runner reads as: validate, fetch, decide, act, build the answer, where "decide"
and "build the answer" are pure. For example, a route that changes a setting does not check
its input inline: a function takes the request body and returns the parsed input or the
message to answer with, and has a unit test for every rejected input. The handler calls it,
the repository, and another pure function for the response, and one integration test proves
the route is wired up. `api/validation.ts` and `api/views.ts` beside the routes in `api/`,
and the pure modules of `stages/` (`refusals.ts`, `task.ts`, `publish.ts` and the rest)
beside `stages/runner.ts`, are built this way.

A module that is pure logic says so on its first line, `// @coverage pure`. That holds it to
95% in the unit tier (see [Coverage](#coverage)), and lint then refuses it an import of the
file system, the network, a shell, the database, the app or git. The shared package is pure
as a whole and needs no mark.

Pass in what varies, so a test can replace it: the clock (`now`), `fetch`, the agent's query
function, the git runner, the cost a password is hashed at (integration tests that sign in
pass `TEST_PASSWORD_COST` from `auth/testing.ts`). The default is always what the factory
uses, and nothing reads another from the environment or a request.

**Tests over a table.** The simple settings are declared once, in the settings registry
(`packages/shared/src/settings-registry.ts`), and each tier runs one suite over every entry
of it: the unit tier its declaration and default (`settings-registry.test.ts`), its
inheritance (`db/job-settings.test.ts`) and storage (`db/stored-settings.test.ts`), its
validation, password rule and audit entry (`api/scoped-settings.test.ts`) and its admin
commands (`cli-settings.test.ts`); the
integration tier the route at every level, with roles, the password and the audit log
(`api/simple-settings.integration.test.ts`); the component tests its row in the editor at
every level (`screens/Overrides.registry.test.tsx`). A new entry is covered by all of them
with no new test file. `db/simple-settings.integration.test.ts` writes rows with the keys an
install has stored, written out by hand, so a storage name changed in the registry fails.

**Counting reads.** `recordingDatabase(file)` in `db/testing.ts` opens a second handle on
a test database that records the SQL of every statement it runs. Hand it to what is under
test and count what it read: `factory.e2e.test.ts` holds the settings reads of one job to
a fixed number this way.

Wait on what happens, never for a fixed time: on a promise the test resolves when the thing
has happened, on what a stream has sent, on the worker's own `pump()`, or with fake timers.
Real git is slow to start, on Windows most of all, so a test file that needs a repo makes it
once (`beforeAll`) and each test copies the folder.

## Component tests for the dashboard

Every screen in `apps/web/src/screens` has a `*.test.tsx` beside it, in the unit tier: the
screen is rendered in jsdom against a faked API, and nothing leaves the process.
`apps/web/src/screens/SignIn.test.tsx` is the shortest worked example.

- The first line of the file is `// @vitest-environment jsdom`.
- `apps/web/src/testing.tsx` has the helpers: `fakeApi({ 'GET /api/jobs': {...} })` replaces
  `fetch` with a table of routes and records every request; `refuse(403, 'message')` is a
  refusal; `deferred()` holds a screen in its loading state; `renderAs(role, <Screen />)`
  renders it as a role, in UTC unless the test gives a zone (`{ timeZone: 'America/New_York' }`).
- Type with `setupUser()`, which does not wait a turn of the timer between keys. Build
  fixtures with the builders there (`jobView`, `settingsView` and the rest), giving only what
  the test is about.
- Find elements by role and accessible name, or by label, as a screen reader would:
  `screen.getByRole('button', { name: 'Pause new jobs' })`. Never by test id, class name or
  position, and never submit by pressing Enter in a box. Every control that sends a change
  has a name of its own that says what it acts on ("Save the model for Review"); cards are
  regions named for their heading, so a test scopes with `within(screen.getByRole('region',
  { name: 'Models' }))`.
- A control that sends a change is made with `useAction` from `ui.tsx` (`action.to(path)`),
  so it is gated by the path it posts to: it asks the shared rule
  (`packages/shared/src/roles.ts`) and is disabled with the reason as its `title`, and a
  refusal is shown in its card. Each screen with such controls has a "by role" group: what a viewer and an
  operator are shown, and that the roles that may use it can.
- Test the loading, empty, error and populated states, and for each control that changes
  something: the request it sends and what is shown when the server refuses. After a change,
  wait for the whole end state in one `waitFor`.
- A screen with many tests may split them into `<Screen>.<group>.test.tsx` files, with what
  they share in `<Screen>.testing.tsx`, which is left out of coverage.
- No snapshot tests.

## Browser tests

Playwright drives Chromium against the built factory: the real server serving the built
dashboard, with a real database and real sign-in. Only what reaches outside is replaced:
Azure DevOps is an in-process fake, and the agent plays a script. They are `e2e/*.spec.ts`,
configured in `playwright.config.ts`, and cover whole paths: first-run setup, a tagged work
item becoming a job with a live transcript, starting, cancelling and retrying a stage,
settings and credentials, what a viewer may not do, the board, and branding. They stay at a
few dozen cases at most; what one screen shows or sends belongs in its component test.

Run `npx playwright install chromium` once, then `npm run build` and `npm run test:browser`;
`npx playwright test jobs -g "is cancelled" --headed` runs one case where you can watch it.
When a test fails, `e2e/results/tests/<test>/` holds a screenshot and a trace
(`npx playwright show-trace <trace.zip>`), and `e2e/results/server.log` the server's log.

- **The harness** (`e2e/harness/server.ts`) starts the server on `http://127.0.0.1:8791` with
  a temporary database, made-up credentials and short polling intervals. Its **control
  API**, on port 8792 (client: `e2e/support/control.ts`), is how a test plays the outside
  world: adds and tags a work item, reads what the factory wrote back, scripts the agent.
  The server has no test-only route or flag, and must not gain one. `E2E_PORT` and
  `E2E_CONTROL_PORT` move the two.
- `first-run.spec.ts` runs first and goes through setup on the screen; every other test asks
  the fixture `signIn` for an account of its own. One worker, one server; the page may reach
  only `127.0.0.1`.
- Never sleep: wait on what the page shows (`await expect(...).toBeVisible()`) or on what
  the fake Azure DevOps holds (`await expect.poll(tagsOf(id))`), and hold the agent with a
  `wait` step in its script. Give a control's whole name: Playwright matches by substring.
- Nothing is retried. If a test fails because the product is wrong, keep it as `test.fixme`
  with a comment saying what is wrong, and report the bug.

**Smoke tests.** The browser tests tagged `@smoke` (`test('…', { tag: '@smoke' }, …)`) are
the paths that must never break: the first account signs in, a tagged work item's result is
posted, a change that needs the password asks for it, a viewer is refused. A pull request's
build runs only these; the build on `main` after a merge runs every browser test, so a
break outside the smoke set is found there. Run `npm run test:browser` yourself before a
pull request that touches a screen, sign-in or a path above.

## Commands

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

The browser tests need `npm run build` and Chromium. So does one integration test:
`deploy.integration.test.ts` makes the install package from the built checkout
(`scripts/package.mjs`) and checks what is in it, so run `npm run build` before `npm test`,
as the order in CLAUDE.md has it. On Linux another needs the sandbox installed:
`workspace/sandboxed-shell.integration.test.ts` runs real commands in the sandbox the
factory runs a repo's setup and verification commands in, and fails, rather than skips,
without bubblewrap, socat and ripgrep (`sudo apt-get install bubblewrap socat ripgrep`; on
Ubuntu 24.04 also AppArmor's restriction on user namespaces lifted, as the pipeline does).
It is skipped on native Windows, which has no sandbox.

On native Windows `npm test` passes but for these, each skipped there with its reason in its
name or its condition:

- the sandbox's integration tests above, as there is no sandbox;
- two cases of `cli.integration.test.ts` about a key file the admin command cannot read or
  that others can read: Windows has no POSIX file permissions;
- one case of `workspace/holdout-files.integration.test.ts` about a link left at a report's
  path: Windows makes a symbolic link only with Developer Mode or as an administrator.

Two integration cases about a Feature branch the remote spells in another case
(`workspace/workspaces.integration.test.ts`, `stages/feature-branch.integration.test.ts`)
move their test remote's refs to the reftable format on Windows and macOS, whose file systems
do not tell names apart by case: that needs git 2.46 or later (`git refs migrate`). A unit test
of the warm-ups that runs them as on Linux names its folders as POSIX paths, as the code does
for the platform it is told (`pathsFor`), whatever machine runs it. Under a full `npm test` on
Windows, the case of `factory.e2e.test.ts` that takes a Feature from refine to review can time
out waiting for its stories to be built (its waits are 15 seconds); it passes on its own
(bug 706). To run one file or one case: `npx vitest run
apps/server/src/orchestrator/transitions.test.ts`, `npx vitest run -t "refuses a viewer"`.

**Lint.** `npm run lint` fails a unit test file that imports the file system or `os`, the
network (`http`, `https`, `net`), a child process, the database (`@libsql/client`,
`db/client.js`, `db/testing.js`), the HTTP app (`app.js`), the factory (`factory.js`) or git
(`workspace/git.js`, `workspace/workspaces.js`), saying to rename it; a pure module gets the
same rule. Both are in `eslint.config.js`. It also fails when `THIRD-PARTY-NOTICES.md` does
not match `package-lock.json`, or the list in `docs/settings.md` does not match the settings
registry (`npm run settings:docs` writes it), or the reference files of the
[work item skill](work-item-skill.md) do not match the docs they are written from
(`npm run skill:docs` writes them) or its hand-written files break a rule they are held to,
and when a source file or script the repo tracks
lacks its copyright and licence lines (`npm run headers` adds them; `scripts/headers.mjs`).
`npm run lint:shell` runs ShellCheck on the shell
scripts, and says plainly that it did not when ShellCheck is not installed (most Windows
machines); the pipeline always runs it.

**Types.** `npm run typecheck` is the only command that checks the test files' types (Vitest
runs them unchecked, and the build leaves them out of `dist`): the server and shared package
by their build, their tests and `*.contract.ts` by `tsconfig.test.json`, the dashboard with
its tests, and the browser tests. A fake implements its interface and a fixture has the real
shape; never `any` or `@ts-ignore`.

**The pipeline** (`azure-pipelines.yml`, on Node.js 24) runs lint, ShellCheck, the build, the
type-check, then the three Vitest tiers side by side with coverage (`node scripts/coverage.mjs
--junit <folder>`, as `npm run test:coverage` does), then the browser tests, and last makes
and publishes the install package. Each tier is its own run on the Tests tab; a failed build
keeps `e2e/results` as the artifact `browser-test-results`.

## Coverage

Coverage is measured with Vitest's V8 provider for each tier and for all tiers together
(`coverage/all` is the three merged, not a fourth run). Every source file counts, whether
or not a test loads it; test files, test helpers, the live checks' own checks, generated
migrations and the dashboard's entry file are left out. The browser tests are not measured.
Open `coverage/<tier>/index.html` for the full report; the pipeline publishes the all-tiers
report on the build's Code Coverage tab.

Two gates, in `coverage-thresholds.ts`, and nothing else:

- **Pure modules, in the unit tier: 95% of lines and of branches.** A pure module is a file in
  the shared package, or one whose first line is `// @coverage pure`
  (`scripts/pure-modules.mjs` finds them). Each marked file is held on its own, the shared
  package as one. A new pure module is declared by its mark and in no other place.
- **Every folder, with all tiers together: its floor.** Each folder's lines and branches were
  set two points under what it measured, rounded down, so that a change which is well tested
  is not failed by a fraction of a point. A floor is not raised as coverage rises, so a change
  needs no edit to the file unless it lowers one, and then the pull request says why.

There is no unit-tier figure for a folder. Code that talks to a database, git or the
network is covered by the integration tier, and a unit figure for it only counts what unit
tests happen to load, so do not restructure code to raise one. When a gate is missed, the
step fails and names the file or folder and the figure:

```
ERROR: Coverage for lines (94.12%) does not meet "apps/server/src/stages/tasks.ts" threshold (95%)
```

`npm run test:coverage` applies both gates and `npm run test:coverage:unit` the first, through
`COVERAGE_THRESHOLDS` (`unit` or `all`); a coverage run of one other tier alone is held to
nothing.

### Figures

Lines and branches covered by folder, per tier and for all together. `npm run test:coverage`
prints the same table; `npm run coverage:docs` writes it here.

<!-- coverage-table:start -->
Measured on 2026-12-05, at commit 1048c44. Each cell is lines / branches covered, in per cent; "Lines" is the folder's size. Written by `npm run coverage:docs`: do not edit it by hand.

| Folder | Lines | Unit | Integration | End to end | All tiers |
|---|---:|---:|---:|---:|---:|
| `ado` | 961 | 99.2 / 94.8 | 64.0 / 45.7 | 60.1 / 41.6 | 99.3 / 94.8 |
| `agent` | 660 | 58.8 / 61.6 | 91.2 / 76.5 | 31.5 / 17.3 | 97.4 / 95.2 |
| `api` | 1408 | 34.1 / 56.4 | 95.8 / 87.5 | 14.3 / 2.2 | 98.1 / 95.5 |
| `audit` | 483 | 43.1 / 62.6 | 94.8 / 91.6 | 16.8 / 10.5 | 98.6 / 97.9 |
| `auth` | 302 | 43.0 / 25.2 | 97.4 / 91.1 | 10.9 / 1.5 | 99.0 / 93.1 |
| `credentials` | 378 | 70.1 / 74.7 | 90.7 / 83.4 | 26.5 / 19.5 | 99.2 / 99.2 |
| `db` | 872 | 21.1 / 21.6 | 97.5 / 93.8 | 59.5 / 46.5 | 98.1 / 95.2 |
| `drain` | 122 | 49.2 / 68.4 | 97.5 / 87.4 | 27.9 / 9.5 | 98.4 / 94.7 |
| `host` | 129 | 61.2 / 64.2 | 97.7 / 87.4 | 78.3 / 51.6 | 99.2 / 95.8 |
| `live` | 176 | 100.0 / 99.3 | 27.8 / 25.0 | 0.0 / 0.0 | 100.0 / 99.3 |
| `notify` | 701 | 77.5 / 79.1 | 62.6 / 60.4 | 19.1 / 12.5 | 98.1 / 96.7 |
| `orchestrator` | 3258 | 42.7 / 48.2 | 90.4 / 82.5 | 55.7 / 41.3 | 94.6 / 92.3 |
| `records` | 270 | 65.6 / 81.8 | 90.4 / 76.9 | 10.0 / 0.0 | 100.0 / 98.4 |
| `reference` | 954 | 53.8 / 65.4 | 79.6 / 67.4 | 6.6 / 0.8 | 95.8 / 93.2 |
| `retention` | 327 | 31.5 / 50.6 | 98.2 / 92.4 | 10.4 / 2.0 | 99.1 / 96.4 |
| `server (top level)` | 1085 | 26.8 / 37.9 | 64.1 / 71.6 | 16.9 / 5.3 | 84.5 / 85.2 |
| `shared` | 851 | 100.0 / 99.9 | 74.3 / 58.7 | 34.4 / 12.1 | 100.0 / 99.9 |
| `skill` | 214 | 100.0 / 100.0 | 11.7 / 2.6 | 0.0 / 0.0 | 100.0 / 100.0 |
| `stages` | 2407 | 95.3 / 94.9 | 64.9 / 50.4 | 49.9 / 36.1 | 99.7 / 98.4 |
| `warm-up` | 340 | 92.9 / 93.9 | 82.1 / 61.2 | 30.0 / 14.8 | 98.5 / 98.0 |
| `web` | 2542 | 98.7 / 97.1 | 0.0 / 0.0 | 0.0 / 0.0 | 98.7 / 97.1 |
| `workspace` | 533 | 36.6 / 55.6 | 91.0 / 77.1 | 46.7 / 43.1 | 97.7 / 95.1 |
| **All folders** | 18973 | 64.9 / 73.2 | 69.5 / 57.5 | 31.4 / 19.6 | 97.1 / 95.5 |
<!-- coverage-table:end -->

## Fakes of outside services

Every test that involves Azure DevOps, Claude, Slack or Teams runs against a fake, and a
fake encodes an assumption about the service: a wrong one passes every test and fails live.
So a change to a call the factory makes to one of them is not verified until
`npm run test:live` has passed with it, and a pull request says what was checked live and
what only against a fake. What the factory takes Azure DevOps to do is written down once, in
[internals.md](internals.md#what-the-factory-takes-azure-devops-to-do).

Azure DevOps has two fakes: the gateways kept in memory (`orchestrator/fakes.ts`), for unit
and integration tests, and the HTTP fake (`e2e/harness/fake-azure-devops.ts`), which answers
the real client and gateways in the end-to-end and browser tests. Both are held to one
contract, `orchestrator/gateways.contract.ts`, which runs the same scenarios against
whatever it is given: in `orchestrator/fakes.test.ts` against the gateways in memory, and in
`ado/gateways.integration.test.ts` against the real gateways over the HTTP fake, once with a
personal access token and once as the service principal. When a live check shows the
service behaves otherwise, change both fakes and add the case to the contract. What has
been seen live, and when, is recorded in [live-checks.md](live-checks.md).

The factory runs against any Azure DevOps process, so what it reads of a process's types and
fields is tested against several: `ado/process-shapes.ts` holds what `wit/fields` and
`wit/workitemtypes/{type}` answer for the stock Basic, Agile, Scrum and CMMI processes and for
two inherited ones with custom types, fields and states (Sigil's Requirement, and a Spec and
a Regulatory Requirement). The gateway's unit tests, both fakes and the contract read from it,
so a new process shape is added there once.

## Live checks

`npm run test:live` runs the factory's own calls against the real Azure DevOps, Claude,
Slack and Teams, through the classes the factory uses, with the credentials in the local
credential store. It is never part of a pipeline run. It uses real credentials and creates
real things, so run it only with the owner's say-so, and use a repo kept for trying things.

```sh
export SIGIL_FACTORY_DATA_DIR="$PWD/data"
export SIGIL_FACTORY_MASTER_KEY_FILE="$HOME/.sigil-factory/master.key"

npm run test:live -- --project "Contoso Labs" --repo "Contoso Web"          # shows the plan, does nothing
npm run test:live -- --project "Contoso Labs" --repo "Contoso Web" --yes    # runs it
npm run test:live -- --only claude --yes                                  # one part: azure-devops, reader, claude or chat
npm run test:live -- --project "Contoso Labs" --repo "Contoso Web" --only reader --yes   # the stored reader's checks alone
npm run test:live -- --project "Contoso Labs" --repo "Contoso Web" --ado-credential service-principal --yes
npm run test:live -- --only chat --slack-dm someone@example.com --yes    # with a Slack direct message to them
```

- Without `--yes` it prints what it will check, create and spend, and stops. Spend: one
  one-turn request per stored Claude credential, and one more each before its list of
  models is read (the list itself spends no turn); two requests of at most three turns, one
  that checks the agent's deny rules and one without them as its control; and on Linux or
  macOS two of at most eight turns, one that checks the agent's sandbox and one without it
  as its control; all on the smallest model. And one session of at most two turns per
  stored Claude credential, through the factory's own agent runner on the default model, that
  checks the agent's thinking summaries come back and are kept (`claude-thinking-*`): about
  $0.006 each at API rates.
- It signs in to Azure DevOps with the credential the factory is set to use, unless
  `--ado-credential` names the other, and every check runs as that identity: run it once
  with each to verify both. As the app the vote check is skipped, since a vote stands for a
  person. The discovery checks read as that identity too; the reader's checks (`reader-*`,
  skipped when no reader credential is stored) read as the stored reader, as the factory signs
  it in, and compare what it sees with what the suite's identity does. `--only reader` runs
  them alone; they change nothing.
- `--slack-dm` names, by their email address in Slack, the person the direct message check
  writes to; the message is deleted at the end. Without it that check is skipped.
- A check that cannot run here is skipped and says why; one whose prerequisite failed is
  not attempted. Each passing check prints what it found.
- It removes what it created, whatever failed in between, and fails listing under "LEFT
  BEHIND" anything it could not. It leaves a test message in each chat channel, and its push
  may start the repo's pipeline. The Slack app's thread checks post a few messages to the
  whole factory's Slack app channel (or the first level's) and delete them again; they keep
  their threads in memory, never in the factory's database.

Run it before a release and after any change to how the factory talks to these services,
then record the run in [live-checks.md](live-checks.md).

The checks are in `apps/server/src/live`: the Azure DevOps checks by area in `azure-devops/`,
sharing what they find through a typed context, `azure-devops.ts` listing them in the order
they run, `services.ts` for Claude and chat, and `runner.ts` for order, skips, clean-up and
the report. To add one, write a `Check` in its area's file and put it in the list, with what
it `creates` and the checks it `needs`, and register each clean-up with `context.cleanup`
straight after creating something. The runner refuses a plan in which a check `needs` one
that is missing or runs later.

The `feature-run` area (`azure-devops/feature-run.ts`) files a reference Feature on the target
repo: a Feature, three User Stories and a Bug, kept as Markdown in
`apps/server/src/live/reference-feature/` and written to the work item skill's templates (an
integration test holds them to the templates). `live/reference-feature.ts` reads them and
points their `Repo:` lines at the repo given; each title gets the run's ID. The area makes
the calls a Feature run makes, as [internals.md](internals.md#every-call-a-feature-run-makes-to-azure-devops)
lists them, pushes to a Feature branch and completes a story's pull request into it, so its
pushes may start the repo's pipeline too. [live-checks.md](live-checks.md#not-verified-live)
says what it is to show, and how a whole run is tried by hand on the same Feature.
