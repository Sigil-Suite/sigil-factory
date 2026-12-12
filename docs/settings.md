# Settings

Every setting that can differ between the whole factory, a project and a repo: what it
takes, its default, where it is changed, and what changing it records. How the levels
inherit from each other is in
[Settings for one project or one repo](using-the-factory.md#settings-for-one-project-or-one-repo).

The most specific level that sets a value wins: a repo's value is used before its
project's, a project's before the factory's, and the factory's before the built-in default.
A project or a repo that sets nothing follows the level above, including when it changes
later; `"inherit"` (in the dashboard, "Same as …") puts a setting back to that.

Each is changed the same way at every level:

- on the dashboard's Settings screen, in the row of the setting in the level's section for it (see
  [The levels of the Settings screen](dashboard.md#the-levels-of-the-settings-screen));
- through `POST /api/settings/overrides`, with no `project` for the whole factory (see
  [The scoped settings](api.md#the-scoped-settings));
- with the admin command's `override <project> <repo|-> <setting> <value>`, or `- -` for the
  whole factory, and for the whole factory also its own command (see
  [The admin command](admin-command.md#one-way-to-change-a-setting-at-every-level)).

Only an administrator may change them. A change of the whole factory made on the dashboard
is recorded in the audit log under the setting's own action; one of a project or a repo
under `settings.overrides`. Changes made with the admin command are not recorded.

## The simple settings

The switches, choices, amounts, whole numbers, lists and names are declared once, in the
registry (`packages/shared/src/settings-registry.ts`). Two of them, "Jobs at once" and
"Agents on a machine with no sandbox", are settings of the machine the factory runs on, so
only the whole factory sets them: a project or a repo cannot override them, and has the
factory's value. Their types, defaults, inheritance and
validation, how they are stored, the route's handling of them, the admin command's
commands, their row in the dashboard's editor, their tests and this list all follow from
their entry there. Adding one that can differ by level is one entry and the code that uses
its value; then run `npm run settings:docs`, which writes the list below. Its audit action
is a new name only if no existing one fits: every action the log records is listed in
`packages/shared/src/audit-actions.ts`, with its label on the dashboard's audit screen
(`apps/web/src/format.ts`), and the type check asks for both.

<!-- settings-reference:start -->
Written by `npm run settings:docs` from `packages/shared/src/settings-registry.ts`: do not edit it by hand. `npm run lint` fails when it does not match the registry.

| Setting | Key | Takes | Default | Admin command | Password asked again |
|---|---|---|---|---|---|
| [Jobs at once](#jobs-at-once) | `jobsAtOnce` | 1 to 32 | 2 | `jobs-at-once` | no |
| [Most disk all warm caches may use](#most-disk-all-warm-caches-may-use) | `warmCachesGb` | 1 to 10000 | 8 | `warm-caches-gb` | no |
| [Most one job may cost](#most-one-job-may-cost) | `maxCostPerJobUsd` | US dollars, or none | none | `max-cost-per-job` | no |
| [Most all jobs may cost per day](#most-all-jobs-may-cost-per-day) | `dailyCostCapUsd` | US dollars, or none | none | `daily-cost-cap` | no |
| [Turn limit for Triage](#turn-limit-for-triage) | `turnLimitTriage` | 1 to 1000 | 30 | `turn-limit-triage` | no |
| [Turn limit for Refine](#turn-limit-for-refine) | `turnLimitRefine` | 1 to 1000 | 30 | `turn-limit-refine` | no |
| [Turn limit for Plan](#turn-limit-for-plan) | `turnLimitPlan` | 1 to 1000 | 60 | `turn-limit-plan` | no |
| [Turn limit for Implement](#turn-limit-for-implement) | `turnLimitImplement` | 1 to 1000 | 300 | `turn-limit-implement` | no |
| [Turn limit for Review](#turn-limit-for-review) | `turnLimitReview` | 1 to 1000 | 60 | `turn-limit-review` | no |
| [Turn limit for Fix build](#turn-limit-for-fix-build) | `turnLimitFix` | 1 to 1000 | 100 | `turn-limit-fix` | no |
| [Turn limit for Address review](#turn-limit-for-address-review) | `turnLimitAddress` | 1 to 1000 | 100 | `turn-limit-address` | no |
| [Turn limit for Add tests](#turn-limit-for-add-tests) | `turnLimitTest` | 1 to 1000 | 150 | `turn-limit-test` | no |
| [Turn limit for Release notes](#turn-limit-for-release-notes) | `turnLimitReleaseNotes` | 1 to 1000 | 40 | `turn-limit-release-notes` | no |
| [Plan approval override](#plan-approval-override) | `planApproval` | on or off | on | `plan-approval-override` | yes |
| [Work items tagged factory:auto](#work-items-tagged-factoryauto) | `allowFactoryAuto` | on or off | on | `allow-factory-auto` | yes |
| [Child tasks from a plan](#child-tasks-from-a-plan) | `planTasks` | on or off | off | `plan-tasks` | yes |
| [Work item type of a plan](#work-item-type-of-a-plan) | `planWorkItemType` | a work item type's name | `Plan` | `plan-work-item-type` | no |
| [A project without that type](#a-project-without-that-type) | `planFallbackToTask` | on or off | on | `plan-fallback-to-task` | no |
| [Work item's owner as pull request reviewer](#work-items-owner-as-pull-request-reviewer) | `prReviewer` | `off`, `optional`, `required` | `optional` | `pr-reviewer` | no |
| [Draft or ready pull request](#draft-or-ready-pull-request) | `prOpenAs` | `draft`, `ready` | `draft` | `pr-open-as` | no |
| [Automatic review of a new pull request](#automatic-review-of-a-new-pull-request) | `autoReview` | on or off | off | `auto-review` | yes |
| [Reviews post findings from](#reviews-post-findings-from) | `reviewPostSeverity` | `high`, `medium`, `low` | `high` | `review-post-severity` | no |
| [Longest a review waits for the pull request's pipeline](#longest-a-review-waits-for-the-pull-requests-pipeline) | `pipelineWaitMinutes` | 0 to 120 | 10 | `pipeline-wait-minutes` | no |
| [Automatic address on a Waiting for author vote](#automatic-address-on-a-waiting-for-author-vote) | `autoAddress` | on or off | off | `auto-address` | yes |
| [Fix conflicts automatically](#fix-conflicts-automatically) | `autoFixConflicts` | on or off | on | `auto-fix-conflicts` | yes |
| [Fix and address rounds](#fix-and-address-rounds) | `fixAndAddressRounds` | 0 to 20 | 4 | `fix-and-address-rounds` | no |
| [Retries when a story gets stuck](#retries-when-a-story-gets-stuck) | `stuckRetries` | 0 to 5 | 1 | `stuck-retries` | no |
| [When a story is still stuck](#when-a-story-is-still-stuck) | `stuckAction` | `stop`, `skip` | `stop` | `stuck-action` | no |
| [Safety-critical](#safety-critical) | `safetyCritical` | on or off | off | `safety-critical` | yes |
| [Related work items read whole](#related-work-items-read-whole) | `relatedWorkItems` | 0 to 25 | 10 | `related-work-items` | no |
| [Work item types that are requirements](#work-item-types-that-are-requirements) | `requirementTypes` | work item type patterns, or none | `*requirement*` | `requirement-types` | no |
| [Discovery in other repos and work items](#discovery-in-other-repos-and-work-items) | `discovery` | on or off | off | `discovery` | yes |
| [Log lines discovery gives of a failed step](#log-lines-discovery-gives-of-a-failed-step) | `discoveryLogLines` | 0 to 150 | 30 | `discovery-log-lines` | no |
| [Paths the agent may not change](#paths-the-agent-may-not-change) | `protectedPaths` | path patterns, or none | none | `protected-paths` | yes |
| [Paths a change is flagged for](#paths-a-change-is-flagged-for) | `watchedPaths` | path patterns, or none | `**/*.test.*`, `**/*.spec.*`, `**/test/**`, `**/tests/**`, `**/__tests__/**`, `azure-pipelines.yml`, `**/azure-pipelines*.yml`, `.azure-pipelines/**`, `.github/workflows/**`, `.gitlab-ci.yml`, `**/eslint.config.*`, `**/.eslintrc*`, `**/tsconfig*.json`, `**/vite.config.*`, `**/vitest.config.*`, `**/jest.config.*`, `**/playwright.config.*`, `**/Makefile`, `**/Directory.Build.props`, `**/Directory.Build.targets`, `**/*.csproj`, `.claude/**`, `**/CLAUDE.md`, `**/package.json` | `watched-paths` | yes |
| [A repo with no verification commands](#a-repo-with-no-verification-commands) | `requireVerification` | on or off | off | `require-verification` | yes |
| [Dependency files](#dependency-files) | `dependencyFiles` | path patterns, or none | `**/requirements*.txt`, `**/pyproject.toml`, `**/poetry.lock`, `**/Pipfile`, `**/Pipfile.lock`, `**/*.csproj`, `**/packages.lock.json`, `**/Directory.Packages.props`, `**/go.mod`, `**/go.sum`, `**/Cargo.toml`, `**/Cargo.lock`, `**/pom.xml`, `**/build.gradle`, `**/build.gradle.kts`, `**/yarn.lock`, `**/pnpm-lock.yaml`, `**/Gemfile`, `**/Gemfile.lock`, `**/composer.json`, `**/composer.lock` | `dependency-files` | yes |
| [A change that adds or upgrades a dependency](#a-change-that-adds-or-upgrades-a-dependency) | `refuseNewDependencies` | on or off | off | `refuse-new-dependencies` | yes |
| [Hosts the agent's commands may reach](#hosts-the-agents-commands-may-reach) | `allowedHosts` | host names, or none | `registry.npmjs.org`, `registry.yarnpkg.com`, `pypi.org`, `files.pythonhosted.org`, `api.nuget.org`, `repo.maven.apache.org`, `repo1.maven.org`, `proxy.golang.org`, `sum.golang.org`, `crates.io`, `static.crates.io`, `index.crates.io` | `allowed-hosts` | yes |
| [Longest an agent's shell command may run](#longest-an-agents-shell-command-may-run) | `agentCommandMinutes` | 2 to 240 | 30 | `agent-command-minutes` | no |
| [Longest a setup or verification command may run](#longest-a-setup-or-verification-command-may-run) | `commandMinutes` | 1 to 240 | 20 | `command-minutes` | no |
| [Largest a repo's warm cache may be](#largest-a-repos-warm-cache-may-be) | `warmCacheGb` | 1 to 1000 | 4 | `warm-cache-gb` | no |
| [Agents on a machine with no sandbox](#agents-on-a-machine-with-no-sandbox) | `allowUnsandboxedAgents` | on or off | off | `allow-unsandboxed-agents` | yes |
| [Retention hold](#retention-hold) | `retentionHold` | on or off | off | `retention-hold` | yes |
| [Require exact model versions](#require-exact-model-versions) | `requireExactModels` | on or off | off | `require-exact-models` | yes |
| [Independent checking](#independent-checking) | `independentChecking` | on or off | off | `independent-checking` | yes |
| [Direct message to the work item's owner](#direct-message-to-the-work-items-owner) | `directMessageOwner` | on or off | off | `direct-message-owner` | no |

### Jobs at once

`jobsAtOnce`. How many jobs may run at once, across every project and repo, from 1 to 32 (2 by default). A lower number stops no job that is running. How many jobs run at the same time, across every project and repo. A change applies the next time the worker looks at the queue, without a restart: a higher number starts queued jobs straight away, and a lower one stops no job that is running, so no new one starts until there is room. Jobs at once share the Claude subscription's or the API key's usage limits, so a higher number mostly reaches those limits sooner. The recommendation is worked out from the CPUs and the memory the factory may use on this machine, a container's or the WSL VM's limits included, and from the peak memory and CPU time of recent jobs once at least 10 have them.

- **Levels:** the whole factory only; a project and a repo have the factory's.
- **Takes:** A whole number from 1 to 32.
- **Default:** 2.
- **Dashboard:** "Jobs at once", under Capacity.
- **Admin command:** `factory jobs-at-once <1-32>` for the whole factory, or `factory override - - jobs-at-once <1-32>`; a project or a repo cannot set it.
- **Password asked again:** never.
- **Audit log:** `settings.jobs-at-once` for the whole factory, with the target `jobs at once 2` or `jobs at once 1` or `jobs at once 32` and the detail `{ jobs }`.
- **Stored as:** `jobs-at-once`.

### Most disk all warm caches may use

`warmCachesGb`. The most disk every repo's warm caches may use together, in GB, from 1 to 10000 (8 by default). A warm-up that would pass it fails. The repos' warm caches together, in the work folder's `caches` folder. A warm-up whose cache would take them past this fails, saying the size it reached, and its jobs start without a cache for that key. Each repo keeps its newest cache; older ones, and the caches of repos switched off or with no warm-up, are removed once no running job uses them. The default suits the playbook's smallest machine, with 20 GB of disk.

- **Levels:** the whole factory only; a project and a repo have the factory's.
- **Takes:** A whole number from 1 to 10000.
- **Default:** 8.
- **Dashboard:** "Most disk all warm caches may use", under Capacity.
- **Admin command:** `factory warm-caches-gb <1-10000>` for the whole factory, or `factory override - - warm-caches-gb <1-10000>`; a project or a repo cannot set it.
- **Password asked again:** never.
- **Audit log:** `settings.warm-caches-gb` for the whole factory, with the target `warm caches 8 GB` or `warm caches 1 GB` or `warm caches 10000 GB` and the detail `{ gb }`.
- **Stored as:** `warm-caches-gb`.

### Most one job may cost

`maxCostPerJobUsd`. Stop a job when its estimated cost passes this.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** A number of US dollars above zero, or `null` for none (`none` in the admin command); at a project or a repo also `"inherit"`.
- **Default:** none.
- **Dashboard:** "Most one job may cost", under Spending limits.
- **Admin command:** `factory set-limit job-cost <US dollars|none>` for the whole factory; `factory override <project> <repo|-> max-cost-per-job <US dollars|none|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** never.
- **Audit log:** `settings.limits` for the whole factory, with the target `limits` and the detail `{ maxCostPerJobUsd }`, one entry with `dailyCostCapUsd` when they change together; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `max-cost-per-job-usd`.

### Most all jobs may cost per day

`dailyCostCapUsd`. Start no new job once today's jobs have cost this; today is counted in the factory's time zone (see set-time-zone).

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** A number of US dollars above zero, or `null` for none (`none` in the admin command); at a project or a repo also `"inherit"`.
- **Default:** none.
- **Dashboard:** "Most all jobs may cost per day" (with the time zone its days are counted in); at a project or a repo "Most its jobs may cost per day", under Spending limits.
- **Admin command:** `factory set-limit daily-cost <US dollars|none>` for the whole factory; `factory override <project> <repo|-> daily-cost-cap <US dollars|none|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** never.
- **Audit log:** `settings.limits` for the whole factory, with the target `limits` and the detail `{ dailyCostCapUsd }`, one entry with `maxCostPerJobUsd` when they change together; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `daily-cost-cap-usd`.

### Turn limit for Triage

`turnLimitTriage`. The most turns the agent of one triage job may take, from 1 to 1000 (30 by default). A job that reaches it fails. A turn is one reply of the agent's model, with the tools it called. A triage job that reaches the limit fails, saying how many turns it took and naming this setting. Raise it for a repo whose triage jobs need more; a lower one stops a job sooner. A job that is running keeps the limit it started with.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** A whole number from 1 to 1000; at a project or a repo also `"inherit"`.
- **Default:** 30.
- **Dashboard:** "Turn limit for Triage", under Turn limits.
- **Admin command:** `factory turn-limit-triage <1-1000>` for the whole factory; `factory override <project> <repo|-> turn-limit-triage <1-1000|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** never.
- **Audit log:** `settings.turn-limits` for the whole factory, with the target `turn limits` and the detail `{ triage }`, one entry with `turnLimitRefine`, `turnLimitPlan`, `turnLimitImplement`, `turnLimitReview`, `turnLimitFix`, `turnLimitAddress`, `turnLimitTest`, `turnLimitReleaseNotes` when they change together; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `turn-limit-triage`.

### Turn limit for Refine

`turnLimitRefine`. The most turns the agent of one refine job may take, from 1 to 1000 (30 by default). A job that reaches it fails. A turn is one reply of the agent's model, with the tools it called. A refine job that reaches the limit fails, saying how many turns it took and naming this setting. Raise it for a repo whose refine jobs need more; a lower one stops a job sooner. A job that is running keeps the limit it started with.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** A whole number from 1 to 1000; at a project or a repo also `"inherit"`.
- **Default:** 30.
- **Dashboard:** "Turn limit for Refine", under Turn limits.
- **Admin command:** `factory turn-limit-refine <1-1000>` for the whole factory; `factory override <project> <repo|-> turn-limit-refine <1-1000|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** never.
- **Audit log:** `settings.turn-limits` for the whole factory, with the target `turn limits` and the detail `{ refine }`, one entry with `turnLimitTriage`, `turnLimitPlan`, `turnLimitImplement`, `turnLimitReview`, `turnLimitFix`, `turnLimitAddress`, `turnLimitTest`, `turnLimitReleaseNotes` when they change together; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `turn-limit-refine`.

### Turn limit for Plan

`turnLimitPlan`. The most turns the agent of one plan job may take, from 1 to 1000 (60 by default). A job that reaches it fails. A turn is one reply of the agent's model, with the tools it called. A plan job that reaches the limit fails, saying how many turns it took and naming this setting. Raise it for a repo whose plan jobs need more; a lower one stops a job sooner. A job that is running keeps the limit it started with.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** A whole number from 1 to 1000; at a project or a repo also `"inherit"`.
- **Default:** 60.
- **Dashboard:** "Turn limit for Plan", under Turn limits.
- **Admin command:** `factory turn-limit-plan <1-1000>` for the whole factory; `factory override <project> <repo|-> turn-limit-plan <1-1000|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** never.
- **Audit log:** `settings.turn-limits` for the whole factory, with the target `turn limits` and the detail `{ plan }`, one entry with `turnLimitTriage`, `turnLimitRefine`, `turnLimitImplement`, `turnLimitReview`, `turnLimitFix`, `turnLimitAddress`, `turnLimitTest`, `turnLimitReleaseNotes` when they change together; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `turn-limit-plan`.

### Turn limit for Implement

`turnLimitImplement`. The most turns the agent of one implement job may take, from 1 to 1000 (300 by default). A job that reaches it fails. A turn is one reply of the agent's model, with the tools it called. A implement job that reaches the limit fails, saying how many turns it took and naming this setting. Raise it for a repo whose implement jobs need more; a lower one stops a job sooner. A job that is running keeps the limit it started with.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** A whole number from 1 to 1000; at a project or a repo also `"inherit"`.
- **Default:** 300.
- **Dashboard:** "Turn limit for Implement", under Turn limits.
- **Admin command:** `factory turn-limit-implement <1-1000>` for the whole factory; `factory override <project> <repo|-> turn-limit-implement <1-1000|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** never.
- **Audit log:** `settings.turn-limits` for the whole factory, with the target `turn limits` and the detail `{ implement }`, one entry with `turnLimitTriage`, `turnLimitRefine`, `turnLimitPlan`, `turnLimitReview`, `turnLimitFix`, `turnLimitAddress`, `turnLimitTest`, `turnLimitReleaseNotes` when they change together; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `turn-limit-implement`.

### Turn limit for Review

`turnLimitReview`. The most turns the agent of one review job may take, from 1 to 1000 (60 by default). A job that reaches it fails. A turn is one reply of the agent's model, with the tools it called. A review job that reaches the limit fails, saying how many turns it took and naming this setting. Raise it for a repo whose review jobs need more; a lower one stops a job sooner. A job that is running keeps the limit it started with.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** A whole number from 1 to 1000; at a project or a repo also `"inherit"`.
- **Default:** 60.
- **Dashboard:** "Turn limit for Review", under Turn limits.
- **Admin command:** `factory turn-limit-review <1-1000>` for the whole factory; `factory override <project> <repo|-> turn-limit-review <1-1000|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** never.
- **Audit log:** `settings.turn-limits` for the whole factory, with the target `turn limits` and the detail `{ review }`, one entry with `turnLimitTriage`, `turnLimitRefine`, `turnLimitPlan`, `turnLimitImplement`, `turnLimitFix`, `turnLimitAddress`, `turnLimitTest`, `turnLimitReleaseNotes` when they change together; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `turn-limit-review`.

### Turn limit for Fix build

`turnLimitFix`. The most turns the agent of one fix job may take, from 1 to 1000 (100 by default). A job that reaches it fails. A turn is one reply of the agent's model, with the tools it called. A fix job that reaches the limit fails, saying how many turns it took and naming this setting. Raise it for a repo whose fix jobs need more; a lower one stops a job sooner. A job that is running keeps the limit it started with.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** A whole number from 1 to 1000; at a project or a repo also `"inherit"`.
- **Default:** 100.
- **Dashboard:** "Turn limit for Fix build", under Turn limits.
- **Admin command:** `factory turn-limit-fix <1-1000>` for the whole factory; `factory override <project> <repo|-> turn-limit-fix <1-1000|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** never.
- **Audit log:** `settings.turn-limits` for the whole factory, with the target `turn limits` and the detail `{ fix }`, one entry with `turnLimitTriage`, `turnLimitRefine`, `turnLimitPlan`, `turnLimitImplement`, `turnLimitReview`, `turnLimitAddress`, `turnLimitTest`, `turnLimitReleaseNotes` when they change together; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `turn-limit-fix`.

### Turn limit for Address review

`turnLimitAddress`. The most turns the agent of one address job may take, from 1 to 1000 (100 by default). A job that reaches it fails. A turn is one reply of the agent's model, with the tools it called. A address job that reaches the limit fails, saying how many turns it took and naming this setting. Raise it for a repo whose address jobs need more; a lower one stops a job sooner. A job that is running keeps the limit it started with.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** A whole number from 1 to 1000; at a project or a repo also `"inherit"`.
- **Default:** 100.
- **Dashboard:** "Turn limit for Address review", under Turn limits.
- **Admin command:** `factory turn-limit-address <1-1000>` for the whole factory; `factory override <project> <repo|-> turn-limit-address <1-1000|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** never.
- **Audit log:** `settings.turn-limits` for the whole factory, with the target `turn limits` and the detail `{ address }`, one entry with `turnLimitTriage`, `turnLimitRefine`, `turnLimitPlan`, `turnLimitImplement`, `turnLimitReview`, `turnLimitFix`, `turnLimitTest`, `turnLimitReleaseNotes` when they change together; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `turn-limit-address`.

### Turn limit for Add tests

`turnLimitTest`. The most turns the agent of one test job may take, from 1 to 1000 (150 by default). A job that reaches it fails. A turn is one reply of the agent's model, with the tools it called. A test job that reaches the limit fails, saying how many turns it took and naming this setting. Raise it for a repo whose test jobs need more; a lower one stops a job sooner. A job that is running keeps the limit it started with.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** A whole number from 1 to 1000; at a project or a repo also `"inherit"`.
- **Default:** 150.
- **Dashboard:** "Turn limit for Add tests", under Turn limits.
- **Admin command:** `factory turn-limit-test <1-1000>` for the whole factory; `factory override <project> <repo|-> turn-limit-test <1-1000|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** never.
- **Audit log:** `settings.turn-limits` for the whole factory, with the target `turn limits` and the detail `{ test }`, one entry with `turnLimitTriage`, `turnLimitRefine`, `turnLimitPlan`, `turnLimitImplement`, `turnLimitReview`, `turnLimitFix`, `turnLimitAddress`, `turnLimitReleaseNotes` when they change together; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `turn-limit-test`.

### Turn limit for Release notes

`turnLimitReleaseNotes`. The most turns the agent of one release notes job may take, from 1 to 1000 (40 by default). A job that reaches it fails. A turn is one reply of the agent's model, with the tools it called. A release notes job that reaches the limit fails, saying how many turns it took and naming this setting. Raise it for a repo whose release notes jobs need more; a lower one stops a job sooner. A job that is running keeps the limit it started with.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** A whole number from 1 to 1000; at a project or a repo also `"inherit"`.
- **Default:** 40.
- **Dashboard:** "Turn limit for Release notes", under Turn limits.
- **Admin command:** `factory turn-limit-release-notes <1-1000>` for the whole factory; `factory override <project> <repo|-> turn-limit-release-notes <1-1000|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** never.
- **Audit log:** `settings.turn-limits` for the whole factory, with the target `turn limits` and the detail `{ release-notes }`, one entry with `turnLimitTriage`, `turnLimitRefine`, `turnLimitPlan`, `turnLimitImplement`, `turnLimitReview`, `turnLimitFix`, `turnLimitAddress`, `turnLimitTest` when they change together; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `turn-limit-release-notes`.

### Plan approval override

`planApproval`. Make factory:auto items wait for factory:implement after their plan too (on by default). Without factory:auto a plan always waits. A plan always waits for a person to add `factory:implement` before any code is written, except on a work item tagged `factory:auto`. With the override on, those wait for approval after their plan too. With it off, `factory:auto` on a Feature applies refine's changes to its stories and builds from them, from the Plan as written, with nobody looking until the pull request into the default branch.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** On or off: `true` or `false`; at a project or a repo also `"inherit"`.
- **Default:** on.
- **Dashboard:** "Plan approval override", under Plans and pull requests.
- **Admin command:** `factory plan-approval-override <on|off>` for the whole factory (also `plan-approval`); `factory override <project> <repo|-> plan-approval-override <on|off|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** when the whole factory is switched off; at a project or a repo, any change, "inherit" included.
- **Audit log:** `settings.plan-approval` for the whole factory, with the target `plan approval on` or `plan approval off` and the detail `{ required }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `plan-approval`.

### Work items tagged factory:auto

`allowFactoryAuto`. Whether a trigger on a work item tagged factory:auto runs, chaining the stages after it (on by default). Off, such a trigger is refused with a comment. Off, a trigger tag on a work item that also carries `factory:auto` is refused with a comment and nothing runs: every stage then waits for a person to ask for it. The trigger tag is taken off, as for any refused trigger, and `factory:auto` is left for a person to remove.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** On or off: `true` or `false`; at a project or a repo also `"inherit"`.
- **Default:** on.
- **Dashboard:** "Work items tagged factory:auto", under Plans and pull requests.
- **Admin command:** `factory allow-factory-auto <on|off>` for the whole factory; `factory override <project> <repo|-> allow-factory-auto <on|off|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** when the whole factory is switched on; at a project or a repo, any change, "inherit" included.
- **Audit log:** `settings.allow-factory-auto` for the whole factory, with the target `factory:auto on` or `factory:auto off` and the detail `{ allowed }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `allow-factory-auto`.

### Child tasks from a plan

`planTasks`. Whether the plan stage creates child Tasks from a plan (off by default). When a plan splits into separate pieces of work, the factory creates a child Task for each one, tagged `factory:plan-task`. Planning again does not create them twice.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** On or off: `true` or `false`; at a project or a repo also `"inherit"`.
- **Default:** off.
- **Dashboard:** "Child tasks from a plan", under Plans and pull requests.
- **Admin command:** `factory plan-tasks <on|off>` for the whole factory; `factory override <project> <repo|-> plan-tasks <on|off|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** when the whole factory is switched on; at a project or a repo, any change, "inherit" included.
- **Audit log:** `settings.plan-tasks` for the whole factory, with the target `plan tasks on` or `plan tasks off` and the detail `{ enabled }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `plan-tasks`.

### Work item type of a plan

`planWorkItemType`. The work item type the plan stage writes its plan into, as a child of the work item (Plan by default). Set it for a project whose process names it otherwise. The plan stage writes its plan into a child work item of this type, in state Draft. People edit it there, and approve it by moving it to Approved; implement then starts by itself, and builds from the revision that was approved. The type is added to the project's process by an organization administrator: see the playbook Plans as work items, or `factory create-plan-type`. A project's process decides its types, so a repo has its project's.

- **Levels:** the whole factory and a project, the more specific winning; a repo has its project's, since a project's process decides it.
- **Takes:** The name of a work item type, without the spaces around it; at a project also `"inherit"`.
- **Default:** `Plan`.
- **Dashboard:** "Work item type of a plan", under Plans and pull requests.
- **Admin command:** `factory plan-work-item-type <name>` for the whole factory; `factory override <project> - plan-work-item-type <name|inherit>` for a project, or "- -" for the whole factory; a repo cannot set it.
- **Password asked again:** never.
- **Audit log:** `settings.plan-work-item-type` for the whole factory, with the target `plan work item type Plan` or `plan work item type Implementation Plan` and the detail `{ type }`; `settings.overrides` for a project, with the level as its target and the change as its detail.
- **Stored as:** `plan-work-item-type`.

### A project without that type

`planFallbackToTask`. Whether a project without the plan work item type gets its plan in a child Task instead (on by default). Off, a plan job there is refused. On, where the project's process has no work item type of that name, the plan is written into a child Task named "Plan: <the work item's title>", and it is approved as before, by adding `factory:implement`. Off, a plan job there fails before the agent starts, saying that the type is missing.

- **Levels:** the whole factory and a project, the more specific winning; a repo has its project's, since a project's process decides it.
- **Takes:** On or off: `true` or `false`; at a project also `"inherit"`.
- **Default:** on.
- **Dashboard:** "A project without that type", under Plans and pull requests.
- **Admin command:** `factory plan-fallback-to-task <on|off>` for the whole factory; `factory override <project> - plan-fallback-to-task <on|off|inherit>` for a project, or "- -" for the whole factory; a repo cannot set it.
- **Password asked again:** never.
- **Audit log:** `settings.plan-fallback-to-task` for the whole factory, with the target `plan fallback to a Task on` or `plan fallback to a Task off` and the detail `{ fallback }`; `settings.overrides` for a project, with the level as its target and the change as its detail.
- **Stored as:** `plan-fallback-to-task`.

### Work item's owner as pull request reviewer

`prReviewer`. Whether the work item's owner is added as a reviewer on the factory's pull requests (optional by default). Required means the pull request cannot be completed without their approval. A work item with nobody assigned gets no reviewer, and the comment on it says so. A pull request into a Feature branch, which its Feature run completes itself, gets an optional reviewer where this says required.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** One of `off`, `optional`, `required`; at a project or a repo also `"inherit"`.
- **Default:** `optional`.
- **Dashboard:** "Work item's owner as pull request reviewer", under Plans and pull requests.
- **Admin command:** `factory pr-reviewer <off|optional|required>` for the whole factory; `factory override <project> <repo|-> pr-reviewer <off|optional|required|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** never.
- **Audit log:** `settings.pr-reviewer` for the whole factory, with the target `pull request reviewer off` or `pull request reviewer optional` or `pull request reviewer required` and the detail `{ mode }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `pr-reviewer`.

### Draft or ready pull request

`prOpenAs`. Whether the factory opens a pull request as a draft or ready for review (draft by default). One that already exists is left as it is. This applies when the factory creates the pull request: one that already exists is left as it is.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** One of `draft`, `ready`; at a project or a repo also `"inherit"`.
- **Default:** `draft`.
- **Dashboard:** "Draft or ready pull request", under Plans and pull requests.
- **Admin command:** `factory pr-open-as <draft|ready>` for the whole factory; `factory override <project> <repo|-> pr-open-as <draft|ready|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** never.
- **Audit log:** `settings.pr-open-as` for the whole factory, with the target `pull requests opened as drafts` or `pull requests opened ready for review` and the detail `{ mode }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `pr-open-as`.

### Automatic review of a new pull request

`autoReview`. Whether the factory reviews a pull request by itself as soon as implement has opened or updated it (off by default). An automatic review starts as soon as implement has opened or updated a pull request, and posts the findings that Reviews post findings from lets through, as any review does. Each one is a job of its own, so it counts toward the spending limits.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** On or off: `true` or `false`; at a project or a repo also `"inherit"`.
- **Default:** off.
- **Dashboard:** "Automatic review of a new pull request", under Plans and pull requests.
- **Admin command:** `factory auto-review <on|off>` for the whole factory; `factory override <project> <repo|-> auto-review <on|off|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** when the whole factory is switched on; at a project or a repo, any change, "inherit" included.
- **Audit log:** `settings.auto-review` for the whole factory, with the target `automatic review on` or `automatic review off` and the detail `{ enabled }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `auto-review`.

### Reviews post findings from

`reviewPostSeverity`. The lowest severity a review posts as a thread on the pull request, and that sends a pull request back for an address round in a Feature run (high by default). The lowest severity a review posts as a thread of its own on the pull request: an automatic review, the review of a whole Feature, and a review someone asks for with `factory:review` alike. Findings below it are held back: the review's summary on the work item counts them by severity and lists them, and posts none of them. Where Safety-critical is on, every finding is posted whatever this says. The same bar decides when a pull request goes back for an address round: in a Feature run, a story's pull request goes back while a finding at or above it is open, and so does a Feature's pull request under `factory:auto`.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** One of `high`, `medium`, `low`; at a project or a repo also `"inherit"`.
- **Default:** `high`.
- **Dashboard:** "Reviews post findings from", under Plans and pull requests.
- **Admin command:** `factory review-post-severity <high|medium|low>` for the whole factory; `factory override <project> <repo|-> review-post-severity <high|medium|low|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** never.
- **Audit log:** `settings.review-post-severity` for the whole factory, with the target `reviews post findings from high` or `reviews post findings from medium` or `reviews post findings from low` and the detail `{ from }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `review-post-severity`.

### Longest a review waits for the pull request's pipeline

`pipelineWaitMinutes`. How long after a review starts it waits for the pull request's pipeline run to finish, in minutes, from 0 to 120 (10 by default). 0 does not wait. A review's agent starts at once. Once it has answered, the factory looks up the pipeline run of the commit reviewed, and waits for a run that is queued, still going or not there yet, until this long after the review started: the time the agent took counts. A run that failed is a finding of the factory's own. A run still going when the wait ends is reported as no result yet: the review and the pull request say not to merge until the run has finished and passed, but it is not a finding against the change. Set it a little above how long the repo's pipeline usually takes. While it waits the job counts as none of the Jobs at once, so another job can start, and its page says which run it waits for. 0 does not wait once the agent has answered.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** A whole number from 0 to 120; at a project or a repo also `"inherit"`.
- **Default:** 10.
- **Dashboard:** "Longest a review waits for the pull request's pipeline", under Plans and pull requests.
- **Admin command:** `factory pipeline-wait-minutes <0-120>` for the whole factory; `factory override <project> <repo|-> pipeline-wait-minutes <0-120|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** never.
- **Audit log:** `settings.pipeline-wait-minutes` for the whole factory, with the target `pipeline wait minutes 10` or `pipeline wait minutes 0` or `pipeline wait minutes 120` and the detail `{ minutes }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `pipeline-wait-minutes`.

### Automatic address on a Waiting for author vote

`autoAddress`. Whether a reviewer's "Waiting for author" vote on a pull request the factory opened starts an address job by itself (off by default). A reviewer who votes Waiting for author on a pull request the factory opened starts the address stage, once per vote. The reviewer must be allowed to start jobs, and the pull request must have an open review comment.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** On or off: `true` or `false`; at a project or a repo also `"inherit"`.
- **Default:** off.
- **Dashboard:** "Automatic address on a Waiting for author vote", under Plans and pull requests.
- **Admin command:** `factory auto-address <on|off>` for the whole factory; `factory override <project> <repo|-> auto-address <on|off|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** when the whole factory is switched on; at a project or a repo, any change, "inherit" included.
- **Audit log:** `settings.auto-address` for the whole factory, with the target `automatic address on` or `automatic address off` and the detail `{ enabled }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `auto-address`.

### Fix conflicts automatically

`autoFixConflicts`. Whether a pull request the factory opened that conflicts with the branch it merges into starts a fix job by itself, once for each conflict (on by default). When Azure DevOps finds that a pull request the factory opened conflicts with the branch it merges into, the factory tags its work item `factory:conflict`, says so on it, and starts the fix stage by itself, once for each conflict: fix merges that branch in, has the agent resolve the conflicts, verifies the result and pushes the merge. Off, the comment asks for `factory:fix` instead. Each fix is a job of its own, so it counts toward the spending limits and the limit of fix attempts. On, a Feature run also keeps its Feature branch up to date: between two stories, a default branch that has moved on is merged into the Feature branch the same way, as a job of the Feature.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** On or off: `true` or `false`; at a project or a repo also `"inherit"`.
- **Default:** on.
- **Dashboard:** "Fix conflicts automatically", under Plans and pull requests.
- **Admin command:** `factory auto-fix-conflicts <on|off>` for the whole factory; `factory override <project> <repo|-> auto-fix-conflicts <on|off|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** when the whole factory is switched on; at a project or a repo, any change, "inherit" included.
- **Audit log:** `settings.auto-fix-conflicts` for the whole factory, with the target `automatic conflict fix on` or `automatic conflict fix off` and the detail `{ enabled }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `auto-fix-conflicts`.

### Fix and address rounds

`fixAndAddressRounds`. In a Feature run, how many address or fix rounds a story's pull request is given before the story counts as stuck, from 0 to 20 (4 by default). In a Feature run, how many times a story's pull request may go back for an address job (for findings at or above Reviews post findings from, or acceptance criteria the review found unmet) or a fix job (for a conflict with the Feature branch) before the story counts as stuck. Each round is reviewed again. 0 merges a story only when its first review clears the bar. On a Feature tagged `factory:auto`, it is also how many fix (for a failed pipeline run) and address (for findings at or above Reviews post findings from) rounds the Feature's pull request into the default branch is given before the run stops and its owner is told.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** A whole number from 0 to 20; at a project or a repo also `"inherit"`.
- **Default:** 4.
- **Dashboard:** "Fix and address rounds", under Plans and pull requests.
- **Admin command:** `factory fix-and-address-rounds <0-20>` for the whole factory; `factory override <project> <repo|-> fix-and-address-rounds <0-20|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** never.
- **Audit log:** `settings.fix-and-address-rounds` for the whole factory, with the target `fix and address rounds 4` or `fix and address rounds 0` or `fix and address rounds 20` and the detail `{ rounds }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `fix-and-address-rounds`.

### Retries when a story gets stuck

`stuckRetries`. In a Feature run, how many times the step a story got stuck at is run again before the story counts as stuck, from 0 to 5 (1 by default). In a Feature run, how many times the step a story got stuck at is run again before the story counts as stuck: a job that failed, a pull request Azure DevOps did not merge, or a plan the independent check did not approve (written again with the check's reasons). Each step of a story has its own count. Findings left after the last address round are not retried: the rounds were the retries. A Feature's Plan can say otherwise.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** A whole number from 0 to 5; at a project or a repo also `"inherit"`.
- **Default:** 1.
- **Dashboard:** "Retries when a story gets stuck", under Plans and pull requests.
- **Admin command:** `factory stuck-retries <0-5>` for the whole factory; `factory override <project> <repo|-> stuck-retries <0-5|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** never.
- **Audit log:** `settings.stuck-retries` for the whole factory, with the target `stuck retries 1` or `stuck retries 0` or `stuck retries 5` and the detail `{ retries }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `stuck-retries`.

### When a story is still stuck

`stuckAction`. In a Feature run, whether a story still stuck after its retries stops the run or is skipped with the stories that depend on it (stop by default). In a Feature run, what follows once a stuck story's retries are used. Skip parks the story, and every story after it in the Build order that a Predecessor link says depends on it, and builds the rest; the Feature waits for a person while any is parked. A Feature's Plan can say otherwise.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** One of `stop`, `skip`; at a project or a repo also `"inherit"`.
- **Default:** `stop`.
- **Dashboard:** "When a story is still stuck", under Plans and pull requests.
- **Admin command:** `factory stuck-action <stop|skip>` for the whole factory; `factory override <project> <repo|-> stuck-action <stop|skip|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** never.
- **Audit log:** `settings.stuck-action` for the whole factory, with the target `stuck story stop` or `stuck story skip` and the detail `{ action }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `stuck-action`.

### Safety-critical

`safetyCritical`. Whether plans and reviews must have a Safety impact section, and every review posts every finding (off by default). On, the plan and the review are told to write a Safety impact section: what the change could affect, the units and the coordinate and sign conventions involved, the timing, concurrency or interlock behaviour it touches and the hazards to re-examine, or that there is none and why. A plan or a review without that section fails its job, and nothing of it is posted. Every review then posts every finding, whatever Reviews post findings from says; only those at or above it send a pull request back for an address round. The section is a draft for a person to judge, not the team's risk analysis.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** On or off: `true` or `false`; at a project or a repo also `"inherit"`.
- **Default:** off.
- **Dashboard:** "Safety-critical", under Plans and pull requests.
- **Admin command:** `factory safety-critical <on|off>` for the whole factory; `factory override <project> <repo|-> safety-critical <on|off|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** when the whole factory is switched off; at a project or a repo, any change, "inherit" included.
- **Audit log:** `settings.safety-critical` for the whole factory, with the target `safety-critical on` or `safety-critical off` and the detail `{ critical }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `safety-critical`.

### Related work items read whole

`relatedWorkItems`. How many of a work item's related work items each stage is given whole, from 0 to 25 (10 by default). 0 gives each link one line only. Every stage is given the content of this many of the work item's related work items: those it links to other than its parent, which is given whole anyway, and its children. Requirements come first, then the others in the order of their links; each is cut to 4,000 characters and all of them together to 24,000. The rest stay one line each under Linked work items, as every link did before.

- **Levels:** the whole factory and a project, the more specific winning; a repo has its project's, since a project's process decides it.
- **Takes:** A whole number from 0 to 25; at a project also `"inherit"`.
- **Default:** 10.
- **Dashboard:** "Related work items read whole", under What a stage reads.
- **Admin command:** `factory related-work-items <0-25>` for the whole factory; `factory override <project> - related-work-items <0-25|inherit>` for a project, or "- -" for the whole factory; a repo cannot set it.
- **Password asked again:** never.
- **Audit log:** `settings.related-work-items` for the whole factory, with the target `related work items 10` or `related work items 0` or `related work items 25` and the detail `{ items }`; `settings.overrides` for a project, with the level as its target and the change as its detail.
- **Stored as:** `related-work-items`.

### Work item types that are requirements

`requirementTypes`. The work item types a related work item is a requirement of, by name or with * for any characters, comma separated, or "none" (*requirement* by default). A related work item whose type's name matches one of these is given to a stage as a requirement the change must satisfy, in a section of its own, and not as background. Give a type's name, or a pattern with `*` for any characters; case does not matter. The default, `*requirement*`, matches CMMI's Requirement and an inherited process's types such as Regulatory Requirement, and no type of the stock Basic, Agile or Scrum process. A project's process decides its types, so a repo has its project's.

- **Levels:** the whole factory and a project, the more specific winning; a repo has its project's, since a project's process decides it.
- **Takes:** A list of work item type patterns, each once, without the spaces around it, with a run of spaces in it as one (the dashboard and the admin command tidy what is typed), or an empty list for none (`none` in the admin command); at a project also `"inherit"`.
- **Default:** `*requirement*`.
- **Dashboard:** "Work item types that are requirements", under What a stage reads.
- **Admin command:** `factory requirement-types <type,type,...|none>` for the whole factory; `factory override <project> - requirement-types <type,type,...|none|inherit>` for a project, or "- -" for the whole factory; a repo cannot set it.
- **Password asked again:** never.
- **Audit log:** `settings.requirement-types` for the whole factory, with the target `1 requirement type` or `2 requirement types` or `no requirement types` and the detail `{ types }`; `settings.overrides` for a project, with the level as its target and the change as its detail.
- **Stored as:** `requirement-types`.

### Discovery in other repos and work items

`discovery`. Whether plan, implement and review may search and read other repos and work items with the reader credential (off by default). On, and with a reader credential stored, the plan, implement and review stages are given read-only tools that search code and work items across the organization, read a work item, list repos, and read a file or a folder at a branch, a tag or a commit. The factory makes those calls itself, as the reader identity, so the agent never has a credential, and Azure DevOps lets it read only what that identity may. Every answer is capped, marked as data and not instructions, and each call is in the job's transcript. Off, or with no reader credential, a stage reads only its own repo and what the work item links to.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** On or off: `true` or `false`; at a project or a repo also `"inherit"`.
- **Default:** off.
- **Dashboard:** "Discovery in other repos and work items", under What a stage reads.
- **Admin command:** `factory discovery <on|off>` for the whole factory; `factory override <project> <repo|-> discovery <on|off|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** when the whole factory is switched on; at a project or a repo, any change, "inherit" included.
- **Audit log:** `settings.discovery` for the whole factory, with the target `discovery on` or `discovery off` and the detail `{ enabled }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `discovery`.

### Log lines discovery gives of a failed step

`discoveryLogLines`. How many of the last lines of a failed step's log the discovery tools give, from 0 to 150 (30 by default). 0 gives the steps and their errors, and no log text. When a stage given the discovery tools reads a failed pipeline run, it is given each failed step's errors and this many of the last lines of its log, at most five steps. Pipeline logs can hold what a build printed, such as paths, versions and the output of tests, and what a stage reads is in its job's transcript, which everyone who may see the dashboard can read.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** A whole number from 0 to 150; at a project or a repo also `"inherit"`.
- **Default:** 30.
- **Dashboard:** "Log lines discovery gives of a failed step", under What a stage reads.
- **Admin command:** `factory discovery-log-lines <0-150>` for the whole factory; `factory override <project> <repo|-> discovery-log-lines <0-150|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** never.
- **Audit log:** `settings.discovery-log-lines` for the whole factory, with the target `discovery log lines 30` or `discovery log lines 0` or `discovery log lines 150` and the detail `{ lines }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `discovery-log-lines`.

### Paths the agent may not change

`protectedPaths`. Path patterns the factory never commits a change to, comma separated, or "none" (none by default). A change touching one fails the job. A change that adds, changes, deletes or renames a file one of these matches is not committed: the job fails and names the files and the patterns they matched. Give paths from the root of the repo: `docs/legal` for a folder and everything in it, `*` for any part of a name and `**` for any number of folders, as in `**/*.pem`. The agent's file tools are refused them as well, and so are its commands as far as the sandbox can name them.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** A list of path patterns, each once, without the spaces around it or a leading `./` (the dashboard and the admin command tidy what is typed), or an empty list for none (`none` in the admin command); at a project or a repo also `"inherit"`.
- **Default:** none.
- **Dashboard:** "Paths the agent may not change", under What a change may touch.
- **Admin command:** `factory protected-paths <pattern,pattern,...|none>` for the whole factory; `factory override <project> <repo|-> protected-paths <pattern,pattern,...|none|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** any change, at the whole factory and at a project or a repo, "inherit" included.
- **Audit log:** `settings.protected-paths` for the whole factory, with the target `no protected paths` or `2 protected paths` and the detail `{ patterns }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `protected-paths`.

### Paths a change is flagged for

`watchedPaths`. Path patterns a change is flagged for on its pull request and in its review, comma separated, or "none" (tests, pipelines, build configuration by default). A change that touches one of these is pushed as usual, and its pull request, the comment on its work item and the review of it say so near the top, with each file and why it is watched: a change to a test or a gate can make a check pass by weakening it. The defaults are test files, pipeline files, lint, build and test configuration, agent instructions, and `package.json` files, which are flagged only when their `scripts` change.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** A list of path patterns, each once, without the spaces around it or a leading `./` (the dashboard and the admin command tidy what is typed), or an empty list for none (`none` in the admin command); at a project or a repo also `"inherit"`.
- **Default:** `**/*.test.*`, `**/*.spec.*`, `**/test/**`, `**/tests/**`, `**/__tests__/**`, `azure-pipelines.yml`, `**/azure-pipelines*.yml`, `.azure-pipelines/**`, `.github/workflows/**`, `.gitlab-ci.yml`, `**/eslint.config.*`, `**/.eslintrc*`, `**/tsconfig*.json`, `**/vite.config.*`, `**/vitest.config.*`, `**/jest.config.*`, `**/playwright.config.*`, `**/Makefile`, `**/Directory.Build.props`, `**/Directory.Build.targets`, `**/*.csproj`, `.claude/**`, `**/CLAUDE.md`, `**/package.json`.
- **Dashboard:** "Paths a change is flagged for", under What a change may touch.
- **Admin command:** `factory watched-paths <pattern,pattern,...|none>` for the whole factory; `factory override <project> <repo|-> watched-paths <pattern,pattern,...|none|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** any change, at the whole factory and at a project or a repo, "inherit" included.
- **Audit log:** `settings.watched-paths` for the whole factory, with the target `24 watched paths` or `2 watched paths` or `no watched paths` and the detail `{ patterns }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `watched-paths`.

### A repo with no verification commands

`requireVerification`. Whether implement, fix, address and test are refused for a repo with no verification commands (off by default). On, implement, fix, address and test are refused before anything is checked out when the repo has no verification commands, so the factory pushes nothing it has not checked itself. Set the commands in the repo's Commands section.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** On or off: `true` or `false`; at a project or a repo also `"inherit"`.
- **Default:** off.
- **Dashboard:** "A repo with no verification commands", under What a change may touch.
- **Admin command:** `factory require-verification <on|off>` for the whole factory; `factory override <project> <repo|-> require-verification <on|off|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** when the whole factory is switched off; at a project or a repo, any change, "inherit" included.
- **Audit log:** `settings.require-verification` for the whole factory, with the target `verification required on` or `verification required off` and the detail `{ required }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `require-verification`.

### Dependency files

`dependencyFiles`. Path patterns of dependency files besides package.json and package-lock.json, comma separated, or "none" (the common manifests and lockfiles by default). Every `package.json` and `package-lock.json` a change touches is read, and each package it adds, removes or changes is listed near the top of its pull request, of the comment on its work item and of its review. A change to a file one of these patterns matches is listed there too, as a file to read the diff of: the factory does not read it. The defaults are the manifests and lockfiles of Python, .NET, Go, Rust, Java, Ruby and PHP, and the lockfiles of Yarn and pnpm.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** A list of path patterns, each once, without the spaces around it or a leading `./` (the dashboard and the admin command tidy what is typed), or an empty list for none (`none` in the admin command); at a project or a repo also `"inherit"`.
- **Default:** `**/requirements*.txt`, `**/pyproject.toml`, `**/poetry.lock`, `**/Pipfile`, `**/Pipfile.lock`, `**/*.csproj`, `**/packages.lock.json`, `**/Directory.Packages.props`, `**/go.mod`, `**/go.sum`, `**/Cargo.toml`, `**/Cargo.lock`, `**/pom.xml`, `**/build.gradle`, `**/build.gradle.kts`, `**/yarn.lock`, `**/pnpm-lock.yaml`, `**/Gemfile`, `**/Gemfile.lock`, `**/composer.json`, `**/composer.lock`.
- **Dashboard:** "Dependency files", under What a change may touch.
- **Admin command:** `factory dependency-files <pattern,pattern,...|none>` for the whole factory; `factory override <project> <repo|-> dependency-files <pattern,pattern,...|none|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** any change, at the whole factory and at a project or a repo, "inherit" included.
- **Audit log:** `settings.dependency-files` for the whole factory, with the target `21 dependency file patterns` or `2 dependency file patterns` or `no dependency file patterns` and the detail `{ patterns }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `dependency-files`.

### A change that adds or upgrades a dependency

`refuseNewDependencies`. Whether a change that adds or upgrades a dependency fails its job, unless the work item is tagged factory:allow-dependencies (off by default). On, a change that adds a package or upgrades one, directly or as a dependency of another, is not committed: the job fails and names the packages. A range that admits newer versions than it did counts as an upgrade, and so does a change to a dependency file the factory does not read; a package removed or downgraded does not. A work item tagged `factory:allow-dependencies` is let through.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** On or off: `true` or `false`; at a project or a repo also `"inherit"`.
- **Default:** off.
- **Dashboard:** "A change that adds or upgrades a dependency", under What a change may touch.
- **Admin command:** `factory refuse-new-dependencies <on|off>` for the whole factory; `factory override <project> <repo|-> refuse-new-dependencies <on|off|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** when the whole factory is switched off; at a project or a repo, any change, "inherit" included.
- **Audit log:** `settings.refuse-new-dependencies` for the whole factory, with the target `new dependencies refused on` or `new dependencies refused off` and the detail `{ refused }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `refuse-new-dependencies`.

### Hosts the agent's commands may reach

`allowedHosts`. The hosts the agent's sandboxed commands may reach, comma separated, or "none" for no network (the common package registries by default). The shell commands an agent runs in its sandbox, and the repo's setup and verification commands, which the factory runs in the same sandbox, reach the network through a proxy that lets through only these hosts. Give a host name such as `registry.npmjs.org`, or `*.example.com` for every host under a domain, and list `example.com` too for the domain itself. The defaults are the common package registries. Where the factory runs with no sandbox, nothing is held back.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** A list of host names, in lower case and each once (the dashboard and the admin command tidy what is typed), or an empty list for none (`none` in the admin command); at a project or a repo also `"inherit"`.
- **Default:** `registry.npmjs.org`, `registry.yarnpkg.com`, `pypi.org`, `files.pythonhosted.org`, `api.nuget.org`, `repo.maven.apache.org`, `repo1.maven.org`, `proxy.golang.org`, `sum.golang.org`, `crates.io`, `static.crates.io`, `index.crates.io`.
- **Dashboard:** "Hosts the agent's commands may reach", under Agent sandbox.
- **Admin command:** `factory allowed-hosts <name,name,...|none>` for the whole factory; `factory override <project> <repo|-> allowed-hosts <name,name,...|none|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** any change, at the whole factory and at a project or a repo, "inherit" included.
- **Audit log:** `settings.allowed-hosts` for the whole factory, with the target `12 hosts` or `2 hosts` or `no hosts` and the detail `{ hosts }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `allowed-hosts`.

### Longest an agent's shell command may run

`agentCommandMinutes`. How long one of the agent's shell commands may run, in minutes, from 2 to 240 (30 by default). A command given no time of its own stops after 10. For implement, fix, address and test, whose agents run commands of their own choosing. The agent is told both limits, so that it gives a long build a longer time or runs it in the background. Raise it for a repo whose build takes longer, such as a large Rust or C++ workspace. The repo's setup and verification commands have a limit of their own.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** A whole number from 2 to 240; at a project or a repo also `"inherit"`.
- **Default:** 30.
- **Dashboard:** "Longest an agent's shell command may run", under Agent sandbox.
- **Admin command:** `factory agent-command-minutes <2-240>` for the whole factory; `factory override <project> <repo|-> agent-command-minutes <2-240|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** never.
- **Audit log:** `settings.agent-command-minutes` for the whole factory, with the target `agent command minutes 30` or `agent command minutes 2` or `agent command minutes 240` and the detail `{ minutes }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `agent-command-minutes`.

### Longest a setup or verification command may run

`commandMinutes`. How long one of the repo's setup, verification or holdout commands may run, in minutes, from 1 to 240 (20 by default). Each of the repo's setup, verification and holdout commands, which the factory runs itself, is stopped when it runs longer than this, and the job fails saying it ran out of time. Raise it for a repo whose build or tests take longer, such as a large Rust or C++ workspace on a small machine. The agent's own commands have a limit of their own.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** A whole number from 1 to 240; at a project or a repo also `"inherit"`.
- **Default:** 20.
- **Dashboard:** "Longest a setup or verification command may run", under Agent sandbox.
- **Admin command:** `factory command-minutes <1-240>` for the whole factory; `factory override <project> <repo|-> command-minutes <1-240|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** never.
- **Audit log:** `settings.command-minutes` for the whole factory, with the target `command minutes 20` or `command minutes 1` or `command minutes 240` and the detail `{ minutes }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `command-minutes`.

### Largest a repo's warm cache may be

`warmCacheGb`. The largest one of a repo's warm caches may be, in GB, from 1 to 1000 (4 by default). A warm-up whose cache is larger fails. One cache of the repo's warm-up, as its commands leave it. A warm-up whose cache is larger fails, saying the size it reached, and its jobs start without a cache for that key. Raise it for a repo whose build fills a large cache, such as a Rust workspace's `target` folder, and raise the limit for all of them with it.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** A whole number from 1 to 1000; at a project or a repo also `"inherit"`.
- **Default:** 4.
- **Dashboard:** "Largest a repo's warm cache may be", under Agent sandbox.
- **Admin command:** `factory warm-cache-gb <1-1000>` for the whole factory; `factory override <project> <repo|-> warm-cache-gb <1-1000|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** never.
- **Audit log:** `settings.warm-cache-gb` for the whole factory, with the target `warm cache 4 GB` or `warm cache 1 GB` or `warm cache 1000 GB` and the detail `{ gb }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `warm-cache-gb`.

### Agents on a machine with no sandbox

`allowUnsandboxedAgents`. Run implement, fix, address and test without a sandbox on a machine that has none, such as native Windows (off by default). Their commands run unconfined. Only for a machine where the agent's sandbox does not run, such as native Windows. Implement, fix, address and test run shell commands of their own choosing; with this on they run them unconfined, as the service's account, with its network access and whatever it can read, and so do the repo's setup and verification commands: only the agent's file tools are kept out of the data folder. Off, those stages are refused there. On Linux, macOS and WSL2 the sandbox is always used, whatever this says.

- **Levels:** the whole factory only; a project and a repo have the factory's.
- **Takes:** On or off: `true` or `false`.
- **Default:** off.
- **Dashboard:** "Agents on a machine with no sandbox", under Agent sandbox.
- **Admin command:** `factory allow-unsandboxed-agents <on|off>` for the whole factory, or `factory override - - allow-unsandboxed-agents <on|off>`; a project or a repo cannot set it.
- **Password asked again:** when it is switched on.
- **Audit log:** `settings.unsandboxed-agents` for the whole factory, with the target `unsandboxed agents on` or `unsandboxed agents off` and the detail `{ allowed }`.
- **Stored as:** `allow-unsandboxed-agents`.

### Retention hold

`retentionHold`. Hold every record of a job from the retention policy, while a change is under review or in dispute (off by default). On, the retention policy removes nothing of a job in this scope: not its transcript, not the job's record, not the instructions its agent was given. Each run says how many jobs it kept back because of a hold. Export the change's record (on the Job or Work items screen) before switching it off again.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** On or off: `true` or `false`; at a project or a repo also `"inherit"`.
- **Default:** off.
- **Dashboard:** "Retention hold", under Records.
- **Admin command:** `factory retention-hold <on|off>` for the whole factory; `factory override <project> <repo|-> retention-hold <on|off|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** when the whole factory is switched off; at a project or a repo, any change, "inherit" included.
- **Audit log:** `settings.retention-hold` for the whole factory, with the target `retention hold on` or `retention hold off` and the detail `{ held }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `retention-hold`.

### Require exact model versions

`requireExactModels`. Whether a job is refused when its stage would run on a model that is not an exact version, such as an alias (off by default). On, a job is refused before anything is checked out when the model its stage runs on is not an exact version but an alias, such as `sonnet`, `claude-sonnet-4-5` or an ID ending in `-latest`, which can move to a new model without anyone choosing it. An ID ending in a date, such as `claude-haiku-4-5-20251001`, is exact, and so is one with no date from version 4.6 on, such as `claude-opus-5-5`. Either way, a model that is not exact is marked beside its stage.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** On or off: `true` or `false`; at a project or a repo also `"inherit"`.
- **Default:** off.
- **Dashboard:** "Require exact model versions", under Models.
- **Admin command:** `factory require-exact-models <on|off>` for the whole factory; `factory override <project> <repo|-> require-exact-models <on|off|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** when the whole factory is switched off; at a project or a repo, any change, "inherit" included.
- **Audit log:** `settings.require-exact-models` for the whole factory, with the target `exact models required on` or `exact models required off` and the detail `{ required }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `require-exact-models`.

### Independent checking

`independentChecking`. Whether a review or a test job is refused when it would run on a model that wrote the change, and tests start from the requirement (off by default). On, a review is refused before anything is checked out when it would run on a model that wrote code on the pull request, by an implement, fix, address or test job, and a test job is refused when it would run on a model that wrote the change. The test stage is also told to decide which tests the work item and its acceptance criteria call for before it reads the implementation. Compare models by their exact IDs: an alias such as `opus` is not matched to the model it stands for, so require exact model versions as well. Either way, each comment names the model that wrote the change and the one that checked it.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** On or off: `true` or `false`; at a project or a repo also `"inherit"`.
- **Default:** off.
- **Dashboard:** "Independent checking", under Models.
- **Admin command:** `factory independent-checking <on|off>` for the whole factory; `factory override <project> <repo|-> independent-checking <on|off|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** when the whole factory is switched off; at a project or a repo, any change, "inherit" included.
- **Audit log:** `settings.independent-checking` for the whole factory, with the target `independent checking on` or `independent checking off` and the detail `{ required }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `independent-checking`.

### Direct message to the work item's owner

`directMessageOwner`. Whether a result or a failure is also sent to the work item's owner in a direct message from the Slack app, as well as mentioning them in its thread (off by default). On a Slack app channel, a result to look at or a failure mentions the person the work item is assigned to in its thread. On, the factory also sends it to them in a direct message from the Slack app, with a link to the thread. The app's Messages tab must be on: see docs/integrations.md.

- **Levels:** the whole factory, a project and a repo; the most specific level that sets it wins.
- **Takes:** On or off: `true` or `false`; at a project or a repo also `"inherit"`.
- **Default:** off.
- **Dashboard:** "Direct message to the work item's owner", under Notifications.
- **Admin command:** `factory direct-message-owner <on|off>` for the whole factory; `factory override <project> <repo|-> direct-message-owner <on|off|inherit>` for a project or a repo, or "- -" for the whole factory.
- **Password asked again:** never.
- **Audit log:** `settings.direct-message-owner` for the whole factory, with the target `direct message to the owner on` or `direct message to the owner off` and the detail `{ enabled }`; `settings.overrides` for a project or a repo, with the level as its target and the change as its detail.
- **Stored as:** `direct-message-owner`.

<!-- settings-reference:end -->

## The other scoped settings

These can differ by level too, but each is more than one value, or is shown and stored in
its own way, so they are written by hand next to the registry:

- **Who may start jobs** (`allowAnyone` and `allowedUsers`): anyone in the organization, or
  a list of sign-in names. The two are shown, counted and checked together, and the
  factory's list is kept in a table of its own (`allowed_users`). Any change to the list,
  and letting anyone start jobs, asks for the password again. See
  [Who may start jobs](using-the-factory.md#who-may-start-jobs). Admin command: `allow-anyone`,
  `allow-user`, `disallow-user`, and `override … allow-anyone` or `allowed-users`.
- **The model of each stage** (`models`): a model ID, or the default model, for each stage.
  See [Models](using-the-factory.md#models). Admin command: `set-model`, and
  `override … model:<stage>`. Any model ID is taken, an alias included; one that is not an
  exact version is warned of, and a job on it is refused where
  [Require exact model versions](#require-exact-model-versions) is on.
- **Which notifications are sent** (`notifyEvents`): each event on or off; a credential's
  expiry is the factory's alone. See [Notifications](integrations.md#notifications). Admin
  command: `override … notify:<event>`.

## Settings of one level only

- **Guidance** adds up across the levels instead of replacing: see
  [The other stages](using-the-factory.md#the-other-stages) and `POST /api/settings/guidance`.
- **A repo's setup, verification and holdout commands, its holdout folder, its environment
  and its warm-up** belong to the repo (see [Holdout suites](using-the-factory.md#holdout-suites)
  for the holdout, [A repo's environment for its jobs](internals.md#a-repos-environment-for-its-jobs)
  for the environment and [Warm-ups](using-the-factory.md#warm-ups) for the warm-up): see
  [The levels of the Settings screen](dashboard.md#the-levels-of-the-settings-screen).
- **The branch a job works from** is not a setting. A job on a story or a bug of a Feature
  that is being built works from the Feature's branch, which the Feature's run names and
  makes; every other job works from the repo's default branch. See
  [The Feature branch](using-the-factory.md#the-feature-branch).
- **The factory's time zone** and **branding** belong to the whole factory: see
  [Time zone](dashboard.md#time-zone) and [Branding](using-the-factory.md#branding).
- **Retention** belongs to the whole factory: see [Retention](using-the-factory.md#retention).
