# Dashboard API

The HTTP API the dashboard uses. Everything under `/api` needs a signed-in user with the right role (see [dashboard.md](dashboard.md)), except the three reads of the deployment's [branding](#branding), which the sign-in page shows.

## How a route is put together

A handler in `apps/server/src/api` does four things: validate, check what the request needs
(a running factory, the password again), call the repository or the factory, and build the
answer. The first and last are functions with no I/O:

- `api/validation.ts` takes a query or a body and returns the parsed input or the message
  to answer with (always a 400).
- `api/views.ts` builds each response from stored rows.

Both are unit-tested, including every rejected input. The tests that go through the HTTP
app prove sign-in, roles, the password prompt and that each route is wired to its handler.

## Routes

`apps/server/src/api`, one file per area put together by `routes.ts` (see [internals.md](internals.md#the-dashboards-api)), all behind sign-in except `GET /api/branding`, `GET /api/branding/logo` and `GET /api/branding/dark-logo`. The response shapes are in
`packages/shared/src/api.ts` and shared with the web app. Each handler, and each view it
answers with, is typed as its shape, so an answer that drifts from it fails the type check.

| Route | What it gives |
|---|---|
| `GET /api/overview` | Running and queued counts, and `waiting`, how many of the running jobs wait for their pull request's pipeline run and so take none of the Jobs at once; today's outcomes and estimated spend, real work's only, and `referenceSuiteSpendTodayUsd`, what the [reference suite's jobs](dashboard.md#the-reference-suites-jobs) that finished today cost; `timeZone`, the zone today is in (the [factory's time zone](dashboard.md#time-zone), or `UTC`), and `timeZoneSet`, false while none is set; `concurrency`, how many jobs may run at once, the [Jobs at once](dashboard.md#jobs-at-once) setting as the worker reads it |
| `GET /api/version` | The version and the commit of the running factory, `{ version, commit }`, as its install package (`sigil-factory-package.json`) says, the same `factoryVersionFrom` reads for the record export; `version` alone from `package.json` in a checkout (`commit` null), and both null where nothing says. Open to every signed-in user; the dashboard shows it under the top bar |
| `GET /api/jobs` | Jobs, newest first; filter by `status`, `stage`, `project`, `repo`, `q` (work item ID or title); `limit`, `offset`. The [reference suite's jobs](dashboard.md#the-reference-suites-jobs) are left out unless `suite=shown`. Each job has `referenceRunId`, the run of the suite it is part of, or null, and `waiting`: for a running review that [waits for its pull request's pipeline run](dashboard.md#a-review-that-waits-for-its-pipeline-run), `{ for: 'pipeline', since, until, run }` (when the wait began, when it ends at the latest, and the run's number, null while no run of the commit reviewed has started), otherwise null |
| `GET /api/jobs/:id` | One job with its turn limit (`maxTurns`: the one kept with the settings it started with, or for a job still queued the one in force for its repo; a job kept from before the limits were settings has its stage's built-in limit), cost cap and links into Azure DevOps, and `transcriptRemovedAt`: when its transcript was removed under the retention policy, or null; `rerun`: for a rerun with feedback, how many comments the agent was given and the previous job of that stage while it is kept, otherwise null; and `told`, what the agent was told: `{ kept: true, instructions, task }`, each `{ sha256, text }` exactly as given (`instructions` null when there were none), or `{ kept: false, why }` for a job whose agent has not started or never did, or from before the factory kept them; and `safetyCritical`, whether the settings kept with the job had its repo [safety-critical](using-the-factory.md#safety-critical-repos) (false when none were kept); `reviewPostSeverity`, the lowest severity of finding a review of the job posts by the settings kept with it ([Reviews post findings from](using-the-factory.md#which-findings-a-review-posts): `high`, `medium` or `low`; `high` when none were kept); `peakMemoryMb` and `cpuSeconds`, what the job's own processes were measured to use, null where nothing was measured (off Linux, and for older jobs); `holdoutOutputKept`, whether the factory keeps the output of the repo's [holdout suite](using-the-factory.md#holdout-suites), which failed the job's change (the output itself is not in it). `plan`: the plan's work item the job wrote (`role: 'wrote'`, with the approved plan it replaced as `superseded` when it wrote a new one) or built from (`role: 'built'`, with the revision), each with its `id`, `type`, `rev`, `state` and `url` (null while the organization is not known), or null for a job with neither. Open to every signed-in user, as the job is |
| `GET /api/jobs/:id/holdout` | The whole output of the job's holdout suite, `{ output }`, for a job whose change failed it. Operators and administrators only, even to read: a viewer is refused with 403. A 404 for a job that keeps none, or once it was removed with the transcript under the retention policy |
| `GET /api/jobs/:id/events` | The transcript; `after=<seq>` for only what is new |
| `GET /api/jobs/:id/stream` | The same, live, as server-sent events, until the job finishes. Sent with `content-encoding: identity`, so that a proxy in front does not compress it and hold it back |
| `POST /api/jobs/:id/cancel` | Stops a running job, or cancels a queued one and releases the work item |
| `POST /api/jobs/:id/retry` | Queues a failed or cancelled job's stage again |
| `GET /api/work-items` and `/api/work-items/:project/:id` | The 100 most recently active work items with their latest job, and `total`, how many there are in all (a work item the list leaves out, because its latest job is for a stage this version does not know, is not counted); one item with every job run for it |
| `POST /api/work-items/start-many` | Start triage, refine or plan for up to 50 work items (`project`, `workItemIds`, `stage`) |
| `POST /api/records/export` | The [complete record](using-the-factory.md#the-record-of-a-change) of a work item (`project`, `workItemId`) or of a pull request the factory opened (`project`, `repo`, `pullRequestId`), as one JSON file whose format is in [internals.md](internals.md#the-record-of-a-change). Operators and administrators; a viewer is refused. Answers with `fileName` (which carries the first 12 characters of the hash), `sha256` (of the file's bytes: `content` as UTF-8), `bytes` and `content`, and sends the hash in the header `x-sigil-record-sha256` too. The export is recorded in the audit log as `export.record`, with who, the subject, the file name, the hash and the size, before the answer goes. A 404 when the factory has no jobs for the work item or did not open the pull request; a 409, with nothing recorded, when a stored credential's value is in the record (it names the credential, never the value) or a stored credential cannot be read to check for it |
| `POST /api/settings/overrides` | Change the [scoped settings](#the-scoped-settings) of one level: the whole factory with no `project`, a project with `project`, or a repo with `project` and `repo`; `overrides` holds the change. Administrators only. Once it is stored the worker looks at the queue at once, so a higher Jobs at once or daily cap starts a queued job straight away. Answers with the settings |
| `POST /api/settings/repos` | Change one repo (`project`, `repo`): `enabled`, `verifyCommands`, `setupCommands`, `holdoutCommands` (lists of commands; an empty list clears them, and empty holdout commands switch its [holdout suite](using-the-factory.md#holdout-suites) off), `holdoutFolder` (an absolute path, or null or empty for none), `jobEnvironment` (a list of `NAME=value` lines, stored tidied; an empty list clears them; see [A repo's environment](internals.md#a-repos-environment-for-its-jobs)), `warmUp` (`{ commands, keyFiles, probe, paths }`: lists of lines, `probe` a command or null, and a cache path `read <path>` or `copy <path> to home` or `to workspace`; no commands clears it; see [A repo's warm-up](internals.md#a-repos-warm-up)) and `guidance`. A holdout folder the agent could not be kept out of on this machine, a variable the factory refuses or a warm-up with a problem is refused with 400 and the reasons. Administrators only; switching a repo on, its guidance, and any change to its holdout, its environment or its warm-up ask for the password again. Answers with the settings |
| `POST /api/settings/repos/remove` | Remove a repo Azure DevOps no longer lists (`project`, `repo`), with what is set for it alone: its row, overrides, Slack app channel and webhook addresses; its job history stays. A repo Azure DevOps still lists, or one with a queued or running job, is refused with 409 and the reason; an unknown repo answers 404. Each repo in `GET /api/settings` carries `missingSince`, when discovery first found it missing, null while Azure DevOps lists it. Administrators only. Answers with the settings |
| `POST /api/settings/guidance` | The [guidance](using-the-factory.md#the-other-stages) for every repository (`guidance`), or for one project (`project`, `guidance`). `guidance` holds text under `all` for every stage or under a stage's name, each at most 8,000 characters; an empty piece is dropped and `{}` clears the level. A repo's own guidance goes through `POST /api/settings/repos`. Administrators only; like a repo's guidance it asks for the password again. An unknown project answers 404. Answers with the settings, which carry `guidance` for the factory and on each project and repo. The audit log records the level and which pieces were written, never the text |
| `POST /api/work-items/start` | Start a stage for a work item (`project`, `workItemId`, `stage`: `triage`, `refine`, `plan`, `implement`, `review`, `fix`, `address`, `test` or `release-notes`) |
| `POST /api/queue/pause` | Hold or release the queue (`paused`: true or false) |
| `POST /api/drain` | Start a [drain before a stop](dashboard.md#draining-before-a-stop): no queued job starts, and at the deadline (`deadlineMinutes`, 1 to 240, 30 when left out) what is still running is cancelled. `reason` is optional text of at most 200 characters. It replaces a drain already in force. Administrators only. Answers with `drain` (`startedAt`, `deadline`, `by`, `reason`); recorded as `drain.start` |
| `POST /api/drain/cancel` | Call off the drain in force: queued jobs start at once. Administrators only. Answers `{ "drain": null }`, or 409 when there is none; recorded as `drain.cancel` |
| `GET /api/health` | Workers (`workers`: how many are busy, a job that waits for its pipeline run not among them, and `concurrency`, the Jobs at once in force), what the machine offers and how many jobs at once it is good for (`capacity`; see [Jobs at once and the machine](internals.md#jobs-at-once-and-the-machine)), poller, discovery, whether the queue is paused (`paused`) and the drain in force (`drain`, or null; also in `GET /api/overview`), which credentials are stored (never their values), today's spend and the zone today is in (`spendTodayUsd`, `timeZone`), queue, recent failures, the audit log's last check and export (`audit`, as `/api/audit/integrity`), and the Socket Mode connection the Slack app's button presses arrive over (`slack`: `state`, `not-set-up`, `connecting`, `connected` or `reconnecting`; `missing`, what it needs that is not stored; `since`; and `lastError`, why it last dropped) |
| `GET /api/validation` | The Health screen's [Validation card](dashboard.md#validation): `validated`, the last run of the [reference suite](admin-command.md#the-reference-suite) in which every case passed (`id`, `finishedAt`, `ranBy`, `project`, `repo`, `passed`, `reportSha256`), or null when none has; `lastRun`, the last run, passed or not, in the same shape; `differences`, each way the versions in force differ from the validated ones, in words (the factory's commit or version, the agent SDK, Claude Code, each stage's prompt version, and each stage's model at the factory, a project or a repo); `notCovered`, the stages the validated run did not cover, each with its `reason`; and `inexactModels`, each model in force that is not an exact version, in words. Open to every signed-in user. Runs nothing |
| `GET /api/validation/runs` | The [Validation screen](dashboard.md#the-validation-screen): `runs`, every run of the reference suite, newest first, each as above with `startedAt`, `validated` (the run that holds the validated versions), `versions` and `totals` (`cases`, `checks`, `costUsd`; null for a report this version cannot read); and `running`, the runs that have created work items but recorded no report, each with `startedAt`, `workItems`, its `jobs` so far and their `costUsd`. Open to every signed-in user |
| `GET /api/validation/runs/:id` | One run: `run` as listed, `report` (its cases with their stages, checks, work item, pull request and jobs; what was not covered; the changes since the run before; what was left behind; null for a report this version cannot read), `reportMatches`, whether the download has the SHA-256 the run recorded, and `jobs`, the run's jobs the factory still has. 404 for a run it does not know |
| `GET /api/validation/runs/:id/report` | The run's report as its JSON file held it, as the download `reference-suite-<id>.json`, with its SHA-256 in `x-sigil-report-sha256`. 404 for a run it does not know |
| `GET /api/validation/current` | The run of the reference suite [started from the dashboard](dashboard.md#the-validation-screen): `run`, null when none has been since the service started, or `project`, `repo`, `startedBy`, `startedAt`, `finishedAt`, `state` (`running`, `cancelling` or `finished`), `cancelledBy`, `exitCode` (0 when every case passed and nothing was left behind), `runId` and `lines`, what it has said, the latest 2,000. Open to every signed-in user |
| `POST /api/validation/plan` | The suite's plan for `project` and `repo`, with `timeoutMinutes` (1 to 1440, 60 when left out) and `fields`, the fields to set on each kind of work item it creates (`{ requirement?: [{ field, value }], bug?: [...] }`, a field by its reference name, at most 20 of a kind, none of the suite's own), changing nothing: `text`, as the admin command prints it; `problems`, what stops it, which includes a repo that is switched off; and `blocked`, why no run can start now, such as a run going, or null; with `timeoutMinutes` and `fields` as they were taken. 400 for what cannot be asked, 409 when the suite cannot be set up (no organization URL, no master key). Administrators only |
| `POST /api/validation/start` | Starts a run in `project` and `repo` (`timeoutMinutes` and `fields` as above; `keep`, true to leave the pull requests open), answering with the run as `GET /api/validation/current` does once it has started. Asks for the password again. 409 while a run is going, here or from the admin command, or while the plan has problems, with what they are. Administrators only; recorded as `reference-suite.start` |
| `POST /api/validation/cancel` | Cancels the run from the dashboard: the case under way stops and its queued and running jobs are cancelled, and the run cleans up. Answers with the run; 409 when none is going. Administrators only; recorded as `reference-suite.cancel` |
| `GET /api/claude-models` | The Health screen's [Claude models card](dashboard.md#claude-models): `fetchedAt` and `credentialKind` (`subscription-token` or `api-key`) of the stored list, null before the first fetch; `models`, its exact IDs with their names, newest first within a family (the built-in list before the first fetch); `lastRefresh`, how the last refresh ended (`at`, `outcome`: `fetched`, `refused`, `failed` or `no-credential`, `message`, `credentialKind`), or null; `nextRefreshAt`, when Refresh may next ask, or null when it may now; `defaultModel`; `notOffered`, the warnings of each stage's model not on the list, and `newer`, the notes of each with a newer model of its family on it, in words. Open to every signed-in user |
| `POST /api/claude-models/refresh` | Tests the Claude credential jobs use with one short turn, then fetches the list with it and stores it; a credential that does not pass keeps the stored list (see [The list of Claude models](internals.md#the-list-of-claude-models)). Answers with the card as it then is, the outcome in `lastRefresh`. 409 within 10 minutes of the last refresh, saying when to try again. Needs an operator; recorded in the audit log as `claude-models.refresh` with the outcome and how many models |
| `GET /api/settings` and `POST /api/settings/...` | Projects and repos, each with `formerNames`, the names it had before a rename in Azure DevOps; verification commands; refresh from Azure DevOps, and `refreshNotes`, the renames the last refresh could not follow yet; and under `factory` the whole factory's values of every [scoped setting](settings.md), keyed as in `overrides`; `timeZone`, the factory's time zone, null while none is set, and `serverTimeZone`, the zone of the server's own clock; `defaultModel`, and `modelSuggestions`, the models the model boxes suggest (`id` and `name`, null where Claude gives none): those Claude last listed, or the built-in list before the first fetch; `capacity`, as in `/api/health`, for the row of Jobs at once |
| `POST /api/settings/time-zone` | Set the [factory's time zone](dashboard.md#time-zone) (`timeZone`: an IANA name such as `America/New_York`, or `UTC`), which every day the factory counts is in. Administrators only; no password prompt. A name is stored with the case of its IANA name (`america/new_york` as `America/New_York`), an alias under the zone's own name (`US/Eastern` as `America/New_York`); one the server does not know is a 400 that says so. Recorded in the audit log as `settings.time-zone`, with the zone before (null while none was set) and after, when it changed. Answers with the settings |
| `GET /api/analytics?days=14` | Cost and outcomes by day, stage, project and model, of real work: the reference suite's jobs are counted apart, in `referenceSuite` (`jobs`, `costUsd`) and each day's `referenceSuiteCostUsd`. `days` is 14 unless given, and is held between 1 and 90; the dashboard offers 7, 14 and 30. The days are those of the factory's time zone, named in `timeZone`; a job is counted in the day it finished in |
| `GET /api/notifications`, `POST /api/notifications/channels/:name` (and `/test`) | Notification channels (never their addresses), and the projects and repos with channels of their own (`scopes`); for Slack, `slackChannel` is the Slack app channel's ID where a level posts through the Slack app, and `slackBotToken` says whether the bot token is stored. The channel routes take `project` and optional `repo` for a project's or repo's own channel, and `url` (a webhook address, or null to remove the level's channel) or, for Slack, `channelId` (a Slack app channel, which replaces the level's Slack webhook). Recorded as `notifications.set-channel` with `detail.connection` (`webhook` or `slack-app`, and the `channelId`) or `notifications.remove-channel`. Which events are sent is a scoped setting, `notifyEvents`, which `GET /api/settings` gives under `factory` and in each level's `overrides` |
| `GET /api/retention` | The [retention policy](using-the-factory.md#retention): the period for each kind in days (null keeps it forever), the minimum for each, notes on how the periods work together, and when the policy last ran, what that removed and how many jobs retention holds kept back from it (`lastRun`: `at`, `removed`, `heldByHolds`) |
| `GET /api/retention/preview` | What applying the policy now would remove, counted per kind (`wouldRemove`), how many audit entries are past their period but wait for the audit export (`auditHeldBack`), and how many jobs are past a period but kept because a [retention hold](using-the-factory.md#retention-holds) is on for their repo (`heldByHolds`). Changes nothing |
| `POST /api/retention` | Set one period (`kind`: `transcripts`, `jobs`, `webhooks` or `audit`; `days`: a whole number at or above the kind's minimum, or null to keep forever). Administrators only; needs the password confirmed; answers with the policy |
| `POST /api/retention/apply` | Apply the policy now. Administrators only; needs the password confirmed; answers with what was removed (`removed`) and the policy (`retention`). Removal is permanent |
| `GET /api/branding` | **Public: no session needed.** The deployment's [branding](#branding) and nothing else: `name`, `accent` (`#RRGGBB`), `logo` (the logo's address with its version) and `darkLogo` (the address of the logo for dark mode with its own version), each null while it is the Sigil Factory default; a null `darkLogo` means the logo is shown in the dark theme too |
| `GET /api/branding/logo` | **Public: no session needed.** The logo's bytes; 404 when there is none. See [Branding](#branding) for its headers |
| `GET /api/branding/dark-logo` | **Public: no session needed.** The bytes of the logo for dark mode, with the same headers; 404 when there is none |
| `POST /api/settings/branding` | Set the name, the accent colour and the comment signature (`name`, `accent`, `signature`; each text, or null or empty for the default). `name` and `accent` must be given; `signature` may be left out, which leaves it as it is. Administrators only; no password prompt. A name is trimmed, 1 to 60 characters, one line with no control characters; a colour is six hex digits; a signature is trimmed, at most 200 characters, one line with no control characters. Answers with the settings, whose `branding` holds the three public values and `signature` |
| `POST /api/settings/branding/logo` | Store a logo in place of any there was (`image`: the file as base64). Administrators only. PNG, JPEG or WebP of at most 256 KB, told by the image's own first bytes; anything else is a 400 that says why. Answers with the settings |
| `POST /api/settings/branding/dark-logo` | Store the logo for dark mode in place of any there was, as the logo is stored and by the same rules; a refusal names the logo for dark mode. Administrators only. Answers with the settings |
| `POST /api/settings/branding/logo/remove`, `POST /api/settings/branding/dark-logo/remove` | Delete that one logo and nothing else. Administrators only; no body. 404 when there is none to remove. Answers with the settings |
| `POST /api/settings/branding/reset` | Put the name, the colour and both logos back to the defaults, remove the signature and delete the stored images. Administrators only. Answers with the settings |
| `GET /api/audit` | The audit log, newest first; `q`, `who` (`people` or `factory`), `from`, `to` (days, `YYYY-MM-DD`, of the factory's time zone), `limit`, `offset` |
| `GET /api/audit/integrity` | [Tamper evidence](dashboard.md#tamper-evidence) as last stored: the last check of the hash chain (`verification`: `ok`, how many `entries` it covered, `firstId`, `lastId`, where the log starts (`start`), the first `problem` with its kind and entry, and the export it was compared `against`) and the export (`export`: the `folder`, the `lastExport`, `lastRunAt` and the last `failure`). Checks nothing |
| `GET /api/audit/verify` | Checks the chain now, and the database against the export folder when one is set, then answers as `/api/audit/integrity` does. Open to every signed-in user, like the log itself. It reads the log in pages; a problem is logged as an error and recorded in the audit log once. There is no route that sets the export folder: that is the admin command's `set-audit-export` |
| `GET /api/audit/export`, `GET /api/jobs/export`, `GET /api/jobs/:id/export` | The filtered audit log, job records created in a range of days of the factory's time zone (`from`, `to`; `format=csv` or `json`), and one job with its transcript. The job records as CSV have one column for each field of the JSON export but `notBefore`, `referenceRunId` and `waiting`, `peakMemoryMb` and `cpuSeconds` included (after `durationMs`, empty where nothing was measured) |
| `POST /api/auth/confirm` | Give the password again (`password`); unlocks sensitive changes for five minutes |
| `GET /api/credentials` | Which credentials are stored, their last characters, change and expiry dates; never a value. `azureDevOpsChoice` (`pat` or `service-principal`) and `azureDevOpsInUse` (the chosen credential's name, or null when it is not stored: there is no falling back to the other) say how the factory signs in to Azure DevOps; `servicePrincipal` is what may be shown of the stored service principal (`tenantId`, `clientId`, `method`: `secret` or `certificate`, and a certificate's `thumbprint` and `subject`), or null |
| `POST /api/credentials/:name` | Store or replace one (`value`, `password`, optional `expiresOn`; the Slack app's two tokens take none). Storing or deleting a Slack token, and setting or removing a Slack app channel, makes the service look at once at whether its connection for button presses is wanted |
| `POST /api/credentials/azure-devops-service-principal` | Store or replace the service principal as a whole: `tenantId` (a GUID or a verified domain), `clientId` (a GUID), `method`, and with `secret` a `secret` and optional `secretExpiresOn` (`YYYY-MM-DD`), with `certificate` a `certificate` holding the PEM certificate and its unencrypted RSA private key; and `password`. A 400 says what is wrong without quoting any of it. The audit entry (`credential.store`) carries the IDs, the method, the thumbprint and the expiry, never the secret or the key |
| `POST /api/credentials/claude-choice` | Which Claude credential jobs use (`use`: `auto`, `subscription` or `api-key`) |
| `POST /api/credentials/azure-devops-choice` | Which credential the factory signs in to Azure DevOps with (`use`: `pat` or `service-principal`). Needs the password confirmed; audited as `credential.azure-devops-choice`; applies from the next request, and starts a factory that was waiting for the chosen credential |
| `POST /api/credentials/:name/delete` | Delete one (`password`) |
| `POST /api/credentials/:name/test` | Check the stored value against Azure DevOps, Anthropic or Slack (the bot token with `auth.test`; the app-level token by asking for a Socket Mode address with `apps.connections.open`, which is not connected to). For the service principal: ask Microsoft Entra for a token (a fresh one, not the factory's cached token) and list the projects with it; a failure says in words which part is wrong, with Entra's AADSTS code |

## The scoped settings

The settings every level can set are listed in [settings.md](settings.md): the simple ones
(switches, choices and amounts) as their registry describes them, and who may start jobs
(`allowAnyone`, `allowedUsers`), `models` and `notifyEvents`. The levels are the whole
factory, a project and a repo, and one route changes each of them,
`POST /api/settings/overrides`. The request reads and refuses the same at every level;
`apps/server/src/api/scoped-settings.ts` decides which level it is for, whether it asks for
the password, and what the audit log is told, following the registry for the simple
settings.

| Level | Body |
|---|---|
| The whole factory | `{ "overrides": { "planTasks": true, "models": { "review": null } } }`: no `project` and no `repo` |
| A project | `{ "project": "Contoso Labs", "overrides": { "prOpenAs": "inherit" } }` |
| A repo | `{ "project": "Contoso Labs", "repo": "Contoso Web", "overrides": { "maxCostPerJobUsd": null } }` |

Each key of `overrides` is a value: what each simple setting takes is in
[settings.md](settings.md); a model ID or null for the default model for a stage, true or
false for an event, and a list of sign-in names for `allowedUsers` (trimmed, lower case,
sorted, at most 500 of at most 200 characters). Keys left out are not touched.

- **`"inherit"`** removes what a project or a repo sets, so it follows the level above
  again. The whole factory is the top level and has nothing above it: `"inherit"` there is
  refused with 400, "The whole factory is the top level, so there is nothing to inherit:
  give planTasks a value.", and nothing changes. What the factory has when nobody has set
  anything is the built-in default (`builtInDefaults()` in `packages/shared/src/scopes.ts`).
- **The whole factory's alone.** `allowUnsandboxedAgents` is a setting of the machine the
  factory runs on: given with a `project` it is refused with 400, "allowUnsandboxedAgents is a
  setting of the machine the factory runs on, so only the whole factory sets it: leave out
  the project and the repo."
- **A list.** `allowedHosts` is a list of host names, each optionally starting with `*.`,
  with no scheme, path or port; it is tidied to lower case, each once, at most 200. A wrong
  entry is refused with 400 naming it.
- **A mistake.** A `repo` with no `project`, or a `project` or `repo` that is named but
  empty, is refused with 400; it is not read as the whole factory. An unknown project or
  repo answers 404. A value that is wrong answers 400 with what the key takes.
- **The password again.** At the whole factory a change asks for it when it widens what
  the factory does: `allowAnyone: true`, any `allowedUsers`, and a switch set to the
  position its registry entry says widens (the column "Password asked again" in
  [settings.md](settings.md)), and any change of `allowedHosts`. At a project or a repo, any
  change to one of those keys, either way, `"inherit"` included.
- **The audit log.** A change to a project or a repo is one entry, `settings.overrides`,
  with the level as its target and the change as its detail. A change to the whole factory
  is one entry for each setting it changes, under the action name and with the target and
  detail that setting has always been recorded with, so that old and new entries read the
  same. A simple setting's are in [settings.md](settings.md); the others':

| Key | Action | Target | Detail |
|---|---|---|---|
| `allowAnyone` | `settings.allow-anyone` | `anyone may start jobs on` or `off` | `{ allowed }` |
| `allowedUsers` | `settings.allow-user`, `settings.disallow-user` | each person the new list adds or removes; nothing for a list that is the same | none |
| `models` | `settings.model` (one per stage) | the stage | `{ model }`, `default` for null |
| `notifyEvents` | `notifications.event` (one per event) | the event | `{ enabled }` |

`GET /api/settings` gives the factory's values as they are in force under `factory`, which
are the built-in defaults with what the factory sets applied, and each project's and repo's
`overrides`: only what that level sets.

The routes each setting of the whole factory used to have (`POST /api/settings/allow-anyone`,
`/allowed-users`, `/limits`, `/plan-approval`, `/pr-reviewer`, `/pr-open-as`, `/plan-tasks`,
`/auto-review`, `/auto-address`, `/models` and `POST /api/notifications/events`) were kept
for a while as aliases of `POST /api/settings/overrides` and are now removed: they answer
404.

## Branding

A deployment's own name, logo, logo for dark mode and accent colour, and the signature under
the comments it posts in Azure DevOps (see [Branding](using-the-factory.md#branding)).
The routes are in `apps/server/src/api/branding.ts`.

**What is public.** `GET /api/branding`, `GET /api/branding/logo` and
`GET /api/branding/dark-logo` are answered without a session, because the sign-in and
first-run pages show the branding. They are the only routes under `/api` that are, apart
from sign-in itself; `isPublicRead` in `packages/shared/src/roles.ts` lists them by their
whole path, for GET and HEAD only, and `auth/http.ts` asks it. The first gives exactly
`{ name, accent, logo, darkLogo }`; the other two give the images. None says anything else
about the factory. The addresses of the two logos are written once, in `LOGO_ROUTES` in
`packages/shared/src/branding.ts`, which the server, the role rule and the dashboard read. The signature is not public: it
is in `branding.signature` of `GET /api/settings` only, for someone who is signed in, in
any role.

**What is for administrators.** The POST routes, like every settings change. None asks
for the password again. Each is written to the audit log: `settings.branding` with the
name, the colour and the signature that changed, old to new ("from none to …" for a first
signature); `settings.branding-logo` with whether the logo was added, replaced or removed,
and for an image its kind and its size; `settings.branding-dark-logo` the same for the logo
for dark mode; `settings.branding-reset` with what was put back and whether each logo was
removed (`logo`, `darkLogo`). The image itself is never recorded. A removal that finds no
logo answers 404 and records nothing.

**The request body** of `POST /api/settings/branding`:

```json
{ "name": "Acme Forge", "accent": "#0B8043", "signature": "Questions to the platform team" }
```

Each is text, or null (or empty) for the default. A request without `signature` changes
the name and the colour and leaves the signature alone, so a client written before there
was a signature cannot clear one. The signature is stored as typed, markup and all; it is
made plain text where it is written into a comment (see
[internals.md](internals.md#the-deployments-name-and-signature-in-what-the-factory-writes)).

**The logos.** Each upload is JSON with the file as base64, which fits the server's 1 MB
limit on a request body for an image of 256 KB. The limit is checked on the decoded
bytes. What kind of image it is comes from its first bytes (the PNG, JPEG and WebP
signatures) and never from a file name or a declared type, which the request does not
even carry; SVG is not accepted, because an SVG can hold script. The logo for dark mode is
held to exactly the same rules (`checkLogo` in the shared package, given the theme, so that
a refusal says which logo it is about). The images are stored in the database, in the
`branding_logo` table: row 1 is the logo, as it was when it was the only one, and row 2 the
logo for dark mode, so adding it needed no migration. Each is served with:

- `Content-Type` fixed by the kind found when it was stored: `image/png`, `image/jpeg` or
  `image/webp`;
- `X-Content-Type-Options: nosniff`, so a browser does not guess another;
- `Content-Security-Policy: default-src 'none'`, so that opened as a page it can load and
  run nothing;
- `Cache-Control: public, max-age=31536000, immutable` when it is asked for by its current
  version, and `no-cache` otherwise. The address in `logo` carries the version
  (`/api/branding/logo?v=…`, the start of the SHA-256 of the bytes), and the one in
  `darkLogo` its own (`/api/branding/dark-logo?v=…`), so a new logo has a new address and no
  cache serves the old one. The same image stored as both has the same version at two
  addresses.

The dashboard's own Content-Security-Policy did not need to change: the logos and the tab's
icons are images from the server itself (`img-src 'self'`), the preview of a logo not yet
saved is a `data:` address, which that policy already allows, and the accent colours are
set as CSS variables through the page's script, not as inline styles.
