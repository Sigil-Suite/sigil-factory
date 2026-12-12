# Live checks: what has run against the real services

What the factory's calls to Azure DevOps, Claude, Slack and Teams have been seen to do on
the real services, when, and with which credential. Everything else is checked against
fakes only (see [testing.md](testing.md#fakes-of-outside-services)), and a fake proves
nothing about the service. How to run the live checks is in
[testing.md](testing.md#live-checks); what the code takes the service to do is in
[internals.md](internals.md#what-the-factory-takes-azure-devops-to-do).

Update this page after every live run: add the run to the table, and move what it settled
out of [Not verified live](#not-verified-live). Where something was not written down at the
time, this page says "not recorded".

The live checks and the order they run in are the list in
`apps/server/src/live/azure-devops.ts`, one `Check` each, with its title saying what it
asserts. There are 70 Azure DevOps checks. The runs of 9 December 2026 ran all but
`plugins-marketplace` (story 848, added after them), the twelve of the `feature-run` area
(story 683) for the first time. The run of 11 December 2026 ran all of the 58 there were then,
`plugins-marketplace` for the first time, in another repo (see its row). The six `discovery-*`
checks (story 897) first ran later that day, `discovery-work-item-revision` (story 898) after
them, and `reader-scopes` and `reader-permissions` (story 896), which change nothing, were
first run by themselves the same day (see their rows). The three `reader-*` checks of the
stored reader credential (story 900) first ran on 12 December 2026, with a token that may only
read stored as the reader; `reader-memberships` was skipped (see its row and [Not verified
live](#not-verified-live)).

## Runs

All against the owner's test project in Azure DevOps (renamed on 30 November 2026) and a
sandbox repo in it, kept for trying things, unless the row says otherwise.

| Date | Signed in as | Result | What it was for |
|---|---|---|---|
| 24 November 2026 | A personal access token, and a Claude subscription token | Every Azure DevOps check of the time passed, and the subscription token's one-turn request | The first run. It found that tag updates were merged rather than replaced, and that an empty "204 No Content" was reported as a rejected credential |
| 25 November 2026 | Not recorded | `timeline-issues` passed | The review's read of a finished run's errors and warnings, added that day |
| 25 November 2026 | Not recorded | 26 passed, 0 failed, 0 skipped; everything created was removed | After the pull request feedback work (stories 157, 158 and 159). From this run on, each passing check prints what it found |
| 25 November 2026 | The service principal | First run failed at `who-tagged`; after the fix, 28 passed and 2 skipped (`pull-request-vote` and `webhook`) | Trusting a trigger tag the factory's own app added (`factory:auto`), and signing in as the app (story 31). Whether the principal held a client secret or a certificate is not recorded |
| 25 November 2026 | The personal access token | 30 passed | The same change, as a person |
| 26 November 2026 | The personal access token | 31 passed, 0 failed, 0 skipped; everything created was removed | Git run with an allowlist of environment variables (story 186, pull request 113): the push check clones and pushes through the factory's own `WorkspaceManager`. The first run of `running-query` |
| 26 November 2026 | The service principal (`--ado-credential service-principal`) | 29 passed, 2 skipped (`pull-request-vote`, which needs a person, and `webhook`, refused 403 for want of "Edit subscriptions"); everything created was removed | The same change, as the app |
| 26 November 2026 | The personal access token | 32 passed, 0 failed, 0 skipped; everything created was removed | The triage stage (story 160): the first run of `bug-fields`, which read a Bug's Repro Steps, System Info and Severity back as written, and its Priority as the number 2, the process's default. The query for triggered work items ran with ten running tags, `factory:triaging` among them |
| 26 November 2026 | The service principal | 30 passed, 2 skipped (`pull-request-vote` and `webhook`, as before); everything created was removed | The same change, as the app |
| 26 November 2026 | The personal access token, and the Claude subscription token | First run: 33 passed, 1 failed (`closed-thread`, "fetch failed", a network error; it passed as the app the same hour), 3 skipped (the API key, Slack and Teams: none stored). Second run, with the deny check's control added: 34 passed, 0 failed, the same 3 skipped; everything created was removed | The work folder outside the data folder (story 104), with `WorkspaceManager` taking a work folder in place of the data folder (the push check gives it a temporary one). The first run of `claude-denied-paths` |
| 26 November 2026 | The service principal | 30 passed, 2 skipped (`pull-request-vote` and `webhook`); everything created was removed | The same change, as the app |
| 26 November 2026 | The personal access token, and the Claude subscription token, then the service principal | 34 passed, 4 skipped (as below); then 30 passed, 2 skipped; everything created was removed | The sandbox around the repo's commands, and the overrides of a repo's settings (story 106, part 2), run on Windows. By hand the same day, the overrides were seen to stop a repo's `apiKeyHelper` and hook (see [Not verified live](#not-verified-live)) |
| 26 November 2026 | The personal access token, and the Claude subscription token | 34 passed, 0 failed, 4 skipped (the API key, Slack and Teams: none stored; `claude-sandbox`: native Windows); everything created was removed | The agent's sandbox (story 106, part 1), run on Windows: everything but the sandbox itself. By hand the same day, the sandbox was seen to fail closed on Windows (see [Claude, Slack and Teams](#claude-slack-and-teams)) |
| 26 November 2026 | The service principal | 30 passed, 2 skipped (`pull-request-vote` and `webhook`); everything created was removed | The same change, as the app |
| 26 November 2026 | The personal access token | `--only azure-devops`: 33 passed, 0 failed, 0 skipped; everything created was removed | The reference suite (story 147, part 2): the new `work-item-types` check, which lists the project's work item types as the suite reads them |
| 26 November 2026 | The personal access token | `--only azure-devops`: 33 passed, 0 failed, 0 skipped; everything created was removed | Independent checking (story 149): the pull request gateway now leaves the description to the stage, which keeps it to 4,000 characters itself. The checks open a pull request through the gateway, not through the implement stage's description |
| 26 November 2026 | The personal access token, then the service principal | `--only azure-devops`: 34 passed; then 32 passed, 2 skipped (`pull-request-vote` and `webhook`); everything created was removed | Conflicts with the default branch (story 235): the new `merge-conflicts` check read `queued`, then `conflicts`, with one file listed, both ways |
| 26 November 2026 | The Slack webhook stored in the WSL install (Ubuntu 24.04), run as its service user from a copy of the installed commit | `--only chat`: `chat-slack` passed, `chat-teams` skipped (no webhook stored) | The first Slack message. The owner had set up the workspace, the app and its incoming webhook the same day, and the dashboard's test message had arrived |
| 26 November 2026 | The personal access token, then the service principal | `--only azure-devops`: first run 35 passed, 1 failed (`plan-item`: the check queried by the tag `live-check`, which the `tags` check had already replaced; the check's mistake, not the factory's). After the fix, 36 passed; then 34 passed, 2 skipped (`pull-request-vote` and `webhook`); everything created was removed | Plans as work items (story 151): the first runs of `plan-item` and `plan-task` against the Plan type in the test project's inherited Agile process. A comment on a Plan moved its revision on (3 to 4) both ways, and the app's approval was named in the history as `<tenant>\<app id>` |
| 27 November 2026 | The Claude subscription token | `--only claude`: 3 passed, 3 skipped (the API key's two checks: none stored; `claude-sandbox`: native Windows) | The list of Claude models (story 254): the first run of `claude-models-subscription-token`. The token passed its one-turn test on `claude-haiku-5-5`, the cheapest model on the list, and the list came back with 14 entries, 13 exact models, and no message on the stream |
| 27 November 2026 | The Claude subscription token | `--only claude`: 4 passed, 4 skipped (the API key's three checks: none stored; `claude-sandbox`: native Windows) | The agent's thinking (story 238): the first run of `claude-thinking-subscription-token`, through the factory's own runner: 1 thinking block with text, 152 characters, no signature stored, on `claude-opus-5-5` |
| 27 November 2026 | The Claude subscription token, as the installed service holds it | Not a run of `test:live`: after the upgrade, the service's start-up refresh fetched the list of Claude models with the subscription token 12 seconds after starting (`outcome: fetched`) | The WSL install after pull request 161 (story 254). The first sight of the refresh in the installed service on Linux |
| 27 November 2026 | The personal access token | `--only azure-devops`, twice. First run: 33 passed, 4 failed. `parent-context`, new, failed: a Description written as Markdown came back HTML-sanitised (`Map<string, number> &` read as `Map &amp;`); a probe the same hour wrote both fields as Markdown and read them back (a bare `&`, `<` and `>` stored as entities, `<string, number>` dropped as a tag, `<b>` kept, text written escaped kept as written). Second run, with the Markdown written escaped and read back decoded: 34 passed, 3 failed. Both runs: `builds`, `failure-log` and `timeline-issues` failed, on the gateway, not on this change: the project's latest failed run was a build that failed when queued and has no timeline, which `AdoBuilds` could not read; and a pull request run cancelled as it started gave no `pr.sourceSha` in `triggerInfo`, the pushed commit only in its `parameters`. Everything created was removed | A stage given its work item's parent (story 310): the first run of `parent-context`, which read a User Story's Markdown Description and HTML Acceptance Criteria from its child Task's context |
| 27 November 2026 | The personal access token | `--only azure-devops`: 39 passed, 0 failed, 0 skipped; everything created was removed | Mentioning a work item's owner in Slack: the first run of `work-item-owner`, which read the test work item's Assigned To with the work item, as the notifier reads it, with the token owner's sign-in name, an email address. Also run with the local store: `--only chat`, every Slack check skipped, since the Slack tokens are stored only on the demo server |
| 27 November 2026 | The personal access token, then the service principal | `--only azure-devops`: 37 passed, 0 failed; then 35 passed, 2 skipped (`pull-request-vote` and `webhook`, as before); everything created was removed | The fixes the run before found: a plan written with `&` and `<` escaped (`plan-item` wrote and read back `Map<string, number> &`), a run with no timeline read for why it was refused (`failure-log` and `timeline-issues`, on build 321), and a pull request run's head taken from its `parameters` (`builds`) |
| 6 December 2026 | The personal access token, from this machine's local store | `failed-steps` alone, against the test project: passed. It is read-only, so it was run by itself through the live runner's `runChecks`, not as `--only azure-devops`, whose other checks create things. The latest failed run, 20261206.9: 1 failed step, "Unit tests" in the job "Desktop (Windows)", 150 of its 358 log lines kept, 1 error. Of the 10 latest failed runs, 6 had failed steps, each named with its matrix job ("Desktop (Windows)", "Desktop (macOS)", "Build and test"), and 4 (502, 498, 495 and 492) had no failed task on their timeline, which was not looked into further: such a run is given to a review with its issues only | The failed steps of a failed run, with the ends of their logs, for review and address (story 712): the first read of a step's job through the timeline's `parentId`; its log is read as `failure-log` reads it, with the timestamps stripped |
| 9 December 2026 | The personal access token, from this machine's local store | `--only azure-devops` against the test project and its sandbox repo: 56 passed, 1 failed, 0 skipped; nothing was left behind. `related-context` failed creating its Requirement: the process's Requirement type now has Introduced In as a list of values, and the check fills each required field of the process's own with free text. `work-item-as-of` read the Description as of revision 1 as first written and as of revision 2 as edited, both as `getContext` reads them. `merge-restart`, after the target branch moved: read at once as still `succeeded` with the earlier head of the target; once restarted, `queued`, then `conflicts` in 5 s, with the target at its new head. The twelve `feature-run` checks passed, their first run: completion at a commit the branch had moved on from was refused with 409 (TF401192) | Reruns told what changed in the work item (bug 749): the first run of `work-item-as-of`, the `asOf` read. A target branch that moves under a pull request (bug 754): the first run of `merge-restart` (`restartMerge`, `branchHead`, and `lastMergeTargetCommit`) |
| 9 December 2026 | The service principal (`--ado-credential service-principal`) | 49 passed, 2 failed, 3 skipped (`work-item-owner`, `pull-request-vote` and `webhook`, as before), 3 not attempted. `related-context` failed as above. `work-item-as-of` passed. `merge-restart` read the merge as still `succeeded` with the earlier head after the target moved, and as `conflicts` at the new head at the first read after the restart. `feature-run-story-merge` failed: completing the story's pull request at the commit its branch had moved on from **was accepted** as the app, where the token's run the same hour was refused; the three checks after it that need the merge were not attempted. The check then took the pull request (373) for completed and did not abandon it: it was left active, at the pushed commit and never merged, and was abandoned by hand the same evening. Looked into by the next two runs (bug 793) | The same change, as the app |
| 9 December 2026 | The service principal, then the personal access token | `--only azure-devops`, each run once: 54 passed, 3 skipped (`work-item-owner`, `pull-request-vote` and `webhook`, as before); then 57 passed; nothing was left behind either time. `related-context` filled the Requirement's Introduced In with the first of its allowed values, and passed both ways. `feature-run-story-merge` now tries the stale completion twice: straight after the push, and again once the pull request reads the pushed commit. Straight after the push the pull request still read the commit before it both times. As the app, that completion **was accepted** (answered `active`) a second time; it was never done: the pull request took the push in and stayed active. With the token it was refused (409, TF401192). Once the pull request read the pushed commit, it was refused both ways (TF401192). Then completed at the head, 4 seconds after asking | Bug 793: a completion Azure DevOps accepts before it takes a push in, now refused by the factory itself (it reads the story's branch with `git ls-remote` before completing); the `related-context` check's list-of-values field |
| 11 December 2026 | The personal access token, from this machine's local store | `--only azure-devops`: 4 passed, 15 failed, 39 not attempted; nothing was left behind. The test project named in the command was not found (TF200016): it is no longer in the organization, nor its sandbox repo, so every check that reads or writes in it failed, `plugins-marketplace` among them. Run again the same afternoon in another project and repo (that day's last row) | Story 848 |
| 11 December 2026 | The personal access token, from this machine's local store | By hand, read-only, with the factory's `PluginFetcher` and a script not kept: a job's settings declared a marketplace at the address of a private repo of the factory's own organization. With the factory's header, `ls-remote` and `fetch --depth 1` took the repo (1,055 files in the cache, 3.4 s), and the plugin was recorded `marketplace-unreadable`, as the repo has no `marketplace.json`; none of the files held the header, nor did the record. With no header, the same address failed at `ls-remote` ("could not read Username … terminal prompts disabled"), so the repo is not public and the header is what let git in | Story 848: an Azure DevOps marketplace cloned with the factory's credential, given in the environment of one command |
| 11 December 2026 | The Claude subscription token | `--only claude`, twice (the second after the check also asserted where the plugin was loaded from): 5 passed, 4 skipped each time (the API key, not stored, and the sandbox, on native Windows). `claude-plugins` passed: see [Claude, Slack and Teams](#claude-slack-and-teams) | Story 848 |
| 11 December 2026 | The personal access token, from this machine's local store | `--only azure-devops` from the story's branch, against the owner's main project and the empty repo the reference suite seeds, which the checks now use (the test project and its sandbox repo are gone): 58 passed, 0 failed, 0 skipped. `plugins-marketplace` passed, its first run: the marketplace branch it pushed was cloned at `ebaf82559eb2` with the factory's token, which none of the 56 files kept held; the job's copy had the skill; a second job took the same commit without a new fetch. Everything was removed but the service-hook subscription: the clean-up's `GET hooks/subscriptions` timed out after 60 s, and it was deleted by hand | Story 848: a marketplace in the factory's own organization, cloned with its token |
| 11 December 2026 | The Claude subscription token | `--only claude` from the story's branch after its review fixes (the manifest allowlist, `allowed-tools` taken out, the `Skill` tool for every stage), four times on native Windows. The first two failed `claude-plugins`: the allowlist dropped the public plugin's `"skills": "./"` as a path outside the plugin, so its skill was not loaded (fixed: the plugin's own folder counts as inside it, with a unit test). The last two, the last with the check as committed: 5 passed, 4 skipped (the API key, not stored, and the sandbox, on native Windows). `claude-plugins` passed: see [Claude, Slack and Teams](#claude-slack-and-teams). On Linux: see the next row | Story 848: the review fixes |
| 11 December 2026 | The Claude subscription token, from the WSL install's own store, read in place as its service account | `--only claude` on Linux in WSL, from a copy of the story's branch after its review fixes, run as the install's service account with the install's data folder and key (nothing copied; the install's service stayed stopped and disabled): 6 passed, 0 failed, 3 skipped (the API key, not stored). The sandbox check passed, so bubblewrap ran: without the sandbox all three commands did what they asked, in it none did. `claude-plugins` passed: the public plugin taken at `b6f5278587c8`, its skill `sigil-factory:sigil-factory-work-items` listed; the plan stage used the token plugin's skill with the `Skill` tool and answered with its passphrase, which the session without that plugin did not give; the unstripped plugin's hook and MCP server ran only in the control without the factory's options | Story 848: the review fixes, on Linux |
| 11 December 2026 | The personal access token, from this machine's local store | `--only azure-devops` from the story's branch after its review fixes (a plugin's own repo in the organization fetched with the token only when its marketplace is there too), against the same project and repo as the run above: 58 passed, 0 failed, 0 skipped; nothing was left behind, the service-hook subscription included. `plugins-marketplace` passed: the marketplace branch was cloned at `a7d3022d59d3` with the factory's token, which none of the 56 files kept held; the job's copy had the skill; a second job took the same commit | Story 848: the review fixes |
| 11 December 2026 | The personal access token, then the service principal, from this machine's local store | `reader-scopes` and `reader-permissions` alone, through the live runner's `runChecks` from a script not kept, against the owner's main project and the empty repo the reference suite seeds: 2 passed each time. They are read-only: the probes are empty changes that cannot succeed, and the permissions are evaluated, not used. The token's probes both answered 400 (past the scope), so it is flagged as able to write; so did the app's with its Entra token. The app's evaluation found 18 write permissions, all in the one project it can see, Contribute on the repo and Edit work items in this node on the root area among them, so it is flagged too. Before the checks, by hand with the token: the same 400s, `permissionevaluationbatch` answering `true` for the project, repo and area tokens, and a probe at `workitems/0` answering 404 with an HTML page, which is why the probe uses an ID that cannot exist instead | Story 896: the reader credential's check that it cannot write, with credentials that can |
| 11 December 2026 | The personal access token, then the service principal, from this machine's local store | `reader-scopes` and `reader-permissions` alone again after the review widened the check, the same way and against the same project and repo: 2 passed each time. With both credentials all 5 probes answered 400, past the scope: the three new ones, a thread with no comments on a pull request of the repo with the empty GUID ("Value cannot be null … comments"), a wiki with no project ("A team project Id or name is required"), and a build with no definition in the project with the empty GUID ("must not be Guid.Empty"). The app's evaluation, now of every write bit of the Git, area and project namespaces on every node of the area tree, found 68 write permissions, 27 of them on child areas, Delete and restore work items among them. Before the change, by hand with both: `GET _apis/securitynamespaces` for the bit tables now in `ado/access.ts`; the ACLs of the area namespace, whose child tokens are the parent's, a colon and the child's; the app, a Contributor, answered `false` for Force push, Edit policies, Manage permissions, Edit this node, Edit work item comments and Edit project-level information, and `true` for the rest it would have as a Contributor, so the evaluation tells its access from an administrator's; `build/builds` with no project (400 VS800075), a page of a wiki that cannot exist and `release/releases` (404) were found unusable as probes | Story 896's review: the wider check of the reader credential, three new scope probes, the area tree with depth, and the Project namespace |
| 11 December 2026 | The service principal, from this machine's local store | `reader-scopes` and `reader-permissions` alone again after the search was made 8 requests at a time and to stop at the first write, the same way and against the same project and repo: 2 passed. The factory's search took 2.3 s and checked the 1 project the app can see, finding 68 write permissions in its one batch; searched in full, as the check then does to see the tokens, the same 68, 27 of them on child areas. Run again once the check compared the bit tables with `GET _apis/securitynamespaces/{id}` for the Git, area and project namespaces: every action listed is in a table or left out on purpose, and it passed again (2.4 s) | Story 896's second review: the search of a service principal's write permissions, made a few requests at a time and stopping at the first write |
| 11 December 2026 | The personal access token, from this machine's local store, as the reader identity (no reader credential is stored yet) | `--only azure-devops` from story 897's branch, against the same project and repo as story 848's last run: 63 passed, 1 failed; nothing was left behind. `discovery-read` failed: a commit the repo does not have was taken for a path not there, as the code took a 404 for an unknown commit to be `GitUnresolvableToCommitException`. Azure DevOps answers `GitCommitDoesNotExistException` (TF401029), seen with a request by hand; the code, the HTTP fake and the contract were changed | Story 897: the discovery tools |
| 11 December 2026 | The personal access token, as above | `--only azure-devops` again after the fix: 64 passed, 0 failed, 0 skipped; nothing was left behind, the annotated tag included. See [Discovery](#discovery) | Story 897: the discovery tools |
| 11 December 2026 | The Claude subscription token | `--only claude` from story 897's branch on native Windows: 6 passed, 4 skipped (the API key, not stored, and the sandbox, on native Windows). `claude-discovery-tools` passed, its first run: see [Claude, Slack and Teams](#claude-slack-and-teams) | Story 897: the discovery tools' MCP server |
| 11 December 2026 | The personal access token, as above | `--only azure-devops` after the fixes of story 897's review: 64 passed, 0 failed, 0 skipped; nothing was left behind. `discovery-read` now also reads at a commit in a project that is not there: refused 404 `ProjectDoesNotExistWithNameException`, read and listed, and no longer taken for a missing path | Story 897: the discovery tools, after review |
| 11 December 2026 | The Claude subscription token | `--only claude` after the fixes of story 897's review, on native Windows: 6 passed, 4 skipped, as before. `claude-discovery-tools` passed with the tools registered on the server itself with loose input shapes: Claude Code was shown them and called `read_file` | Story 897: the discovery tools' MCP server, after review |
| 11 December 2026 | The personal access token, from this machine's local store, as the reader identity (no reader credential is stored yet) | `--only azure-devops` from story 898's branch, against the same project and repo: 65 passed, 0 failed, 0 skipped; nothing was left behind. `discovery-work-item-revision` passed, its first run: see [Discovery](#discovery) | Story 898: the plan's sources |
| 11 December 2026 | The personal access token, from this machine's local store, the discovery checks reading as it | `--only azure-devops` from story 900's branch, against the owner's main project and the sandbox repo: 67 passed, 0 failed, 3 skipped (`reader-read-only`, `reader-reads` and `reader-memberships`: no reader credential is stored); nothing was left behind. The contract's new case of a project not there at a commit, read and listed, is the one `discovery-read` has seen since story 897 | Story 900: discovery's fakes, live checks and docs |
| 11 December 2026 | The Claude subscription token | `--only claude` from story 900's branch on native Windows: 6 passed, 4 skipped (the API key, not stored, and the sandbox, on native Windows). `claude-discovery-tools` passed as before | Story 900 |
| 12 December 2026 | A personal access token with read scopes only (Code, Work Items, and the pipeline and wiki read scopes), stored as the reader with `set-reader pat`; the factory's personal access token for the suite | `--only reader` from the 1.2.0 release branch, against the owner's main project and the reference repo: 2 passed, 0 failed, 1 skipped; nothing was left behind. `set-reader` and `reader-read-only` read it as "No write access found": Azure DevOps refused all five probes for want of a scope. `reader-reads`: a file read at the default branch and at its commit, a word of it found with Code Search, and 545 work items found in the project, as many as the suite's token finds. `reader-memberships` skipped: the reader lists all 6 repos the suite's token does, so no refusal could be seen | Story 900: the reader checks' first run with a reader stored, before the 1.2.0 release |
| 12 December 2026, 10:28 ET | The stored reader credential, a personal access token that may only read, with the suite's token beside it | `--only reader` from story 994's branch, against the owner's main project and the reference repo: 3 passed, 0 failed, 1 skipped (`reader-memberships`: the reader sees every repo the suite's token does); creates nothing. `reader-read-only` found the reader read-only, its first run with such a reader stored; `reader-other-reads` passed, its first run: see [Discovery](#discovery) | Story 994: discovery's wikis, pipeline runs, pull requests and comments |
| 12 December 2026, 10:29 ET | The personal access token, from this machine's local store, the discovery checks reading as it | `--only azure-devops` from story 994's branch, against the same project and repo: 73 passed, 1 failed, 1 skipped (`reader-memberships`, as above); nothing was left behind. `discovery-pull-requests` failed: a search of the titles found every live check's pull request, not this run's alone (see [Found by live runs](#found-by-live-runs)) | Story 994 |
| 12 December 2026, 10:33 ET | The personal access token, as above | `--only azure-devops` again after the fix: 74 passed, 0 failed, 1 skipped (`reader-memberships`, as above); nothing was left behind. The four new `discovery-*` checks passed: see [Discovery](#discovery) | Story 994, after the fix |

## Whole jobs

On 25 November 2026 a whole round ran against the real services from an install on Ubuntu
under WSL2: refine, plan, implement, review and address (twice), as whole jobs on one work
item, through to a merged pull request. It was the first live run of refine and of
address. The address runs were of the version before replies in threads: they posted one
new thread and resolved nothing, which the reviewer then reported as a fault, and which
the next version changed.

Every stage has since run as a whole job: triage, test and release notes through the
reference suite (below), from 26 November 2026; address resolving the threads it fixed, in
the Feature runs (F6 resolved all four of a round); and fix once, when a Feature branch's
catch-up with `main` conflicted in the run of 7 December 2026 (F6). Never run as a whole job:
a job under a deployment's own name and signature.

The [reference suite](admin-command.md#the-reference-suite) (`reference-suite` in the admin
command) runs whole jobs on purpose: every stage but fix, on fresh work items in a repo kept
for it, through the running factory, and judges them by structure. It is run by hand, on the
factory's host or from the dashboard's Validation screen, never on a pull request, and spends
what the same jobs would. Reading a
project's work item types (`wit/workitemtypes`) is the live check `work-item-types`, which
passed on 26 November 2026. Creating a work item of a type other than User Story or Bug has
not run live.

| Date | Where | Result | What it showed |
|---|---|---|---|
| 26 November 2026 | The WSL install at commit c253b5e, the service principal, an empty repo "Sigil Reference" made for it; run gyu8j | Triage passed. The chain's refine, plan, implement and review all succeeded (pull request 139, `npm test` passed, a review with no findings), but its implement check failed on a missing "Summary" heading, so tests, address and release notes were not attempted. $0.58, 3.1 minutes | The first push to an empty repo became its default branch `main`; the pull request was abandoned and its branch deleted after real jobs. Implement wrote its summary as the opening paragraph, without the label: the check was too strict, and a summary may now be the opening text before the other sections |
| 26 November 2026 | The WSL install at commit cae9946, as above; run gyv1l | Chain, address, release notes and triage passed. Tests failed 2 of its checks: the test stage added no file and so no verification note. $0.87 | Every stage but fix ran live as a whole job. The test stage found implement's tests already covered each acceptance criterion and said so, which is a correct outcome: the check now accepts tests added and verified, or the change already covered. Address answered the reviewer's comment without a change, because the comment asked for was already there |
| 26 November 2026 | The WSL install at commit f7a7d63, as above; run gywjx | **Passed**: all 5 cases, 23 of 23 checks. $0.84, 4.4 minutes. SHA-256 of the report 8de855dd851c8370e55a5d4f71118d649fbb882793f54c72664057fc491944cd | The first validated versions: factory f7a7d63, agent SDK 0.3.330 with Claude Code 2.1.330, every stage on claude-opus-5-5 |
| 27 November 2026 | The WSL install at commit dde7daf (after pull request 162), as above; run gzdar | **Failed**: chain failed at plan, 1 of 14 checks ("the comment has the sections Summary, Changes: missing: Changes"); tests, address and release-notes not attempted; triage passed. $0.56, 2.7 minutes. SHA-256 of the report 19237533b47d49d1bd7a46209ac2e6e8b3d16defdf96d6aa107b9aead378d7b8 | The first run after plans moved into Plan work items (story 151). The plan stage succeeded, and implement and review ran after it; the suite was still judging the plan's sections on the comment, which now only links to the Plan. Fixed in the suite, not the factory. The validated versions stayed at run gywjx |
| 27 November 2026 | The WSL install at commit 64b0fed (after pull request 164, which fixed the suite), as above; run gze7w | **Passed**: all 5 cases, 23 of 23 checks. $0.86. SHA-256 of the report 373b5f49a1f65419cfcca0584a3f5975776d078222c564f254cb457f754251d2, matching the file | The validated versions now: factory 64b0fed, every stage on claude-opus-5-5. The plan was judged in its Plan work item ("all there (in Plan #282)"); the chain approved the Plan by its state |
| 27 November 2026 | The WSL install at commit 6f16cc9 (after pull request 172), as above; run h059r, with `deploy/install.sh` run again from the same commit while it ran | **Passed**: all 5 cases, 23 of 23 checks. $1.04. SHA-256 of the report 407ff1987fcfc3cef8959ff5dc94da3ea22b2ba6d9f9e63cbc5397226d571ce5 | **The drain around a running job** (story 42): the upgrade began while implement ran for work item 285; the drain waited for it ("Finished: … implement for … #285 (succeeded)"), the service restarted, its start cleared the drain, and the chain's review and the rest of the suite ran after it. **The per-job meter** on Linux: each of the eight jobs kept figures, 241 to 284 MB peak memory and 0.75 to 1.43 seconds of CPU time over 8 to 35 seconds (implement the most), so a stage's processes mostly wait on the model. The memory adds up each process's resident pages, shared ones included, so it is an upper figure. The validated versions now: factory 6f16cc9 |
| 27 November 2026 | The demo server: an Azure VM, Ubuntu 24.04 x64, at commit eaad613 (after pull request 176), the service principal, plan approval in force by default; run h0ctp | **Failed**: chain stopped after plan, 8 of 14 checks; tests, address and release-notes not attempted; triage passed. $0.24. SHA-256 of the report edc0e59d116907afd61ecdd1a6bc371e221db107046080a229e3bb74b1cd5b93 | The first suite run on a server. The suite approved the Plan with the factory's own credential and the plan gate refused it, rightly: since story 95 a move the factory's own identity made is an approval only with a record of a press in Slack. On WSL plan approval had been off for the suite's repo, so this had not shown. Fixed in the suite (pull request 177), which now switches plan approval off for its own repo when it signs in as the service principal. With anyone in the organization allowed, "Triggered by" still showed the app's tenant and app IDs; fixed in the same pull request. The agents' commands ran in the sandbox under the service after the AppArmor profile and the unit change of pull request 176 |
| 27 November 2026 | The demo server, as above, at commit fab0531 (after pull request 177), the unit without the three settings and no drop-in; run h0dpx | **Passed**: all 5 cases, 23 of 23 checks. $0.86. SHA-256 of the report 7887fa7883673a158c6dcde3957340b19395dccfd4c70b7a77219390e88e9612 | The suite switched plan approval off for its repo and said so; a person's approval of a plan was not covered. Every job was "Triggered by" Sigil Factory. Implement's verification ran in the command sandbox before the push, and no sandbox failure was logged. The validated versions now: factory fab0531, on the server |
| 27 November 2026 | The pipeline's own deploy step, with the secret variable `DeployKey`, to the demo server | Not a run of `test:live`. Build 344 had no deploy step: a variable set in the pipeline's settings cannot be read when the YAML is compiled, so the compile-time condition left it out. Build 349, with the key as a secret variable, reached the server, whose receiver refused the package for its 6 symbolic links in `node_modules/.bin` and installed nothing. Build 351, with the receiver taking links that stay inside the package, installed it: the installer drained, upgraded to a35bfd2 and found the service answering | The pipeline deploy (story 312) |
| 27 November 2026 | The personal access token, then the service principal | `--only azure-devops`: 38 passed; then 36 passed, 2 skipped (`pull-request-vote` and `webhook`, as before); everything created was removed, the Wiki page included | A job's reference files (story 311): the first run of `reference-files`, which attached a PNG and a Markdown file to the test work item, made a page in the project's Wiki (made by the owner that day) and linked it, and read all three into a reference folder through `getContext` and the fetcher, as the app too |
| 27 November 2026 | The demo server at commit 7dcad95 (after pull request 198), the service principal; run h0pji, started by the owner from the Validation screen | **Passed**: all 5 cases, 23 of 23 checks. $0.96, 5.6 minutes. SHA-256 of the report b76fa8ace7ef671d8d64a993aeefb2686efa709d071cdd28db12bfc98908ecf7 | The first run from the dashboard (story 362): the plan found nothing to change in the repo or its settings, the run went inside the service with its output on the screen, and it was recorded under the dashboard user. Its work items were User Story 363 and Bug 365, its pull request 199. The validated versions now: factory 7dcad95, on the server |
| 30 November 2026 | The personal access token, then the service principal | `--only azure-devops`: 40 passed; then 37 passed, 3 skipped (`work-item-owner`, `pull-request-vote` and `webhook`, which need a person or a permission the app lacks, as before); everything created was removed | Renamed projects and repos (story 392): the first run of `directory`, which found 1 project and 4 repos in the test project, each listed with a GUID of its own, and the sandbox repo read by its name with the ID it was listed with. Nothing was renamed: whether an old name still works after a rename, and whether an ID stays the same, were not tried live |
| 30 November 2026 | The owner, by hand: the test project renamed in Azure DevOps | Not a run of `test:live`. Both installs followed it: the WSL install at its hourly refresh ("followed a rename in Azure DevOps", from the old name to the new, switched off as before), and the demo server, which polls the project by its new name with no errors and lists its repos under it with their settings | The first real rename (story 392). The old name no longer works anywhere it was tried: a REST call with it (`build/builds` in the project by its old name) and `git ls-remote` with a remote URL naming it are both refused with TF200016, "The following project does not exist: <old name>". Azure DevOps does not redirect it |
| 4 December 2026 | The demo server at commit a3cb01f (after pull request 245, story 654), the service principal, the sandbox repo with the npm warm-up of the examples (`npm ci --cache "$SIGIL_CACHE_DIR/npm" --ignore-scripts`, key `package-lock.json`, `read npm`) and its environment (`npm_config_cache=$CACHE/npm`, `npm_config_prefer_offline=true`), set by the owner with `set-warm-up` and `set-environment`; work items 663 and 664 tagged `factory:implement` | **Passed**: both implement jobs opened their pull requests (246 and 247) with verification passing, and both reviews found nothing. The warm-up, queued by 663's fetch, started 9 ms later and filled 114 MB in 32.9 seconds. 663 started cold ("no warm-up has filled a cache for the repo yet"), 664 warm; from the job's cache record to the agent's first event, which is mostly `npm ci`, took 30.2 seconds cold and 9.8 seconds warm, and the implement jobs 92 and 73 seconds | The first warm start (story 655), and the first live run of a warm-up (story 651), its size measured and recorded (story 654), and a job given its cache (story 652): npm installed from the cache, read-only in the setup commands' sandbox, and `$CACHE` in the repo's environment named the cache's folder. The cold figure is high: the warm-up downloaded from npm on the same 2 CPUs while 663's `npm ci` ran. Before it, by hand on a development machine with the same lockfile, `npm ci` took 12.3 seconds cold and 8.9 seconds from a read-only cache with no network. Both reviews were given the cache too, though they run no setup. The job record's `readOnly` was absent, as it is where a sandbox keeps the read paths read-only |
| 5 December 2026 | The demo server at commit 9ac8806 (after pull request 259, Feature 670), the service principal, the Rust repo (with its warm-up); Feature 415 with two stories, 434 and 435, run by its tags: `factory:refine`, `factory:plan`, the Plan approved by the owner's account, `factory:implement` | **The first whole Feature run.** Both stories were built, reviewed and merged into the Feature branch (pull requests 260 and 261), the Feature's pull request (262) was opened and reviewed, and a person completed it. 24 jobs, $19.08, about 75 minutes from the first tag to the completion. It stopped once, at story 434, and was resumed with `factory:implement` | Seen to work as written: the tag picked up within 45 seconds; the Feature moved from New to Active and its children assigned to its owner; refine's comment on each story and the summary with the query link on the Feature; the proposals written into the stories at the revision read; the Plan under the Feature with its Build order; the approval seen within 45 seconds; the Feature branch `feature/415-…` made by a push; each story built on the one merged before it; a story's pull request completed by the factory into the Feature branch and never into `main`; a stop at a stuck story with the reason, and the resume at that story from where it stood (the font files it could not download were added to its branch by hand); the pull request into `main` opened and reviewed as a whole; the completion by a person seen within 45 seconds, `factory:done` and the last comment on the Feature; the running total under every comment on the Feature. **Seen to be wrong** (each filed): a User Story's and a Feature's Resolved State is in the In Progress category in the Agile process, so neither was moved to Resolved, the stories were left Active at the end with a comment saying a person had set that, and the Feature was Closed by Azure DevOps' own "complete associated work items", not by the factory (bug 690); all four address and review rounds were spent although the first address job changed nothing and left every finding for a person (bug 691); each review posted the same finding again as new threads (bug 692), sometimes worded as if the criterion were met (bug 693); the Plan was not assigned to the Feature's owner (bug 694); the review of the Feature's pull request waited 10 minutes for a pipeline that takes 14 and reported that as a high-severity finding (bug 695); a running job's page stayed empty until the job ended, because Caddy 2.6.2 compressed the event stream and held it (bug 689). Not seen: a bug under the Feature triaged and built, `factory:auto`, a story skipped, a conflict with the Feature branch, the notices in Slack or Teams, `factory:release-notes`, and the `feature-run` area of `npm run test:live`, which has still not run |
| 5 to 6 December 2026 | The demo server at commit 4c2146c (after pull request 264), the service principal, the Rust repo (with its warm-up); Feature 416 (F2) with seven stories, run by its tags as Feature 415 was, from another session | **The second whole Feature run**, merged into `main` (0a0ada40). 47 jobs, about $88 at API rates, about 4.5 hours. Recorded from that session's handover, not watched here | Seen to work as written, each after its fix: the Plan assigned to the Feature's owner (bug 694); each merged story moved to Resolved, then with the Feature to Closed (bug 690); the address and review rounds stopping after an address job that changed nothing (bug 691); the review waiting up to 20 minutes for the pipeline (bugs 659 and 695). **Seen to be wrong** (each filed): once a story added a dependency, the next story's jobs were given `main`'s warm cache and failed offline, and the run was carried on by tagging the remaining stories `factory:allow-dependencies` (bug 701); `factory:review` added by hand to the Feature posted no findings (bug 702); the server stopped answering for up to a minute while two Rust jobs built (bug 699); the WSL install's stuck-tag repair marked the Feature `factory:failed` while the demo server ran it (bug 700) |
| 6 December 2026 | The demo server at commit 79572c8 (after pull request 267, bugs 699 to 701), the service principal, the Rust repo (with its warm-up); Feature 417 (F3) with four stories, 445, 446, 447 and 441, run by its tags, the decisions on its refinement written into its description by hand | **The third whole Feature run**, merged into `main` by a person (pull request 279). 25 jobs, every one succeeded the first time, about 2 hours 50 minutes from `factory:refine` to the completion. The cost was not read | Seen to work as written: with `main`'s `Cargo.lock` changed by F2's merge, the refine jobs started cold and the plan job, after the warm-up, started warm; on the Feature branch, after story 445 added to `Cargo.lock`, story 446's jobs started cold naming `Cargo.lock` (bug 701, on a Feature branch); a story tagged `factory:allow-dependencies` started cold with that reason; the pull request said when a change touched dependencies or watched test files; each story's review cleared it the first time and completed it into the Feature branch; the review of the Feature's pull request waited 15 and 11 minutes for the pipeline and went on when it passed; one address job fixed six findings a person posted as threads, and the second review found none; the stories and the Feature Closed at the completion (bug 690). **Seen to be wrong** (each filed): the cold start's comment on `main` said the branch differed from the default branch's key files (bug 703); the automatic review of the Feature's pull request named three medium findings it said should be fixed before merging, but posted none as a thread, so a person did (bug 702's case); a `.claude/` folder of the sandbox's stand-ins showed as untracked in the checkout (bug 705). Not seen: a stop and a resume, a conflict with the Feature branch, the notices in Slack or Teams |
| 6 December 2026 | The demo server at commit fc99527 (after pull request 280, bug 703), the service principal, the Rust repo (with its warm-up); Feature 418 (F4) with seven stories, 448 to 454, run by its tags, the decisions on its refinement written into its description by hand | **The fourth whole Feature run**, merged into `main` by a person (pull request 288). 42 jobs, every one succeeded, about 5 hours 40 minutes from `factory:refine` to the completion. The cost was not read | Seen to work as written: each story's review cleared it and completed it into the Feature branch; the Feature's pull request opened and reviewed as a whole; two address rounds on the Feature's pull request; the review waiting up to 20 minutes for the pipeline, then going on without it when a push restarted the pipeline; the stories and the Feature Closed at the completion. **Seen to be wrong** (each filed, or noted): story 448 added a crate, and since the work item was tagged `factory:allow-dependencies` every job of the run started cold, refine and review included (bug 708); the pipeline's Windows job failed on tests that compared shown paths with `/` and missed the `\\?\` prefix, which the factory's Linux checks cannot see, and the first address round fixed only the failures the review guessed, because neither review nor address can read the pipeline's log (not filed yet); a test the Windows job had not reached, and the italic font the sandbox could not download, were added to the Feature branch by hand. Not seen: a stop and a resume, a conflict with the Feature branch, the notices in Slack or Teams |
| 6 December 2026 | The demo server at commit 44454ba (after pull request 289, bug 708), the service principal, the Rust repo (with its warm-up); Feature 419 (F5) with ten stories, 455 to 464, run by its tags, the decisions on its refinement and its Plan (710) written into its description by hand | **The fifth whole Feature run**, merged into `main` by a person (pull request 301). 57 jobs, about $146 at API rates, about 7 hours 45 minutes from the Feature turning Active to the completion. No story stopped the run | Seen to work as written: all ten stories built, reviewed and completed into the Feature branch one at a time; story 464 tagged `factory:allow-dependencies` added `serde` and `serde_json`, and its change also used `chrono`, which the review named as not asked for in advance but adding no package to `Cargo.lock`; a 409 from Azure DevOps on a tag change of story 457 was retried and the run went on; `factory:review` added by hand to the Feature posted each finding as a thread of its own (bug 702, fixed); two address rounds fixed ten and then three threads, and the third review was clean; the stories and the Feature Closed at the completion. **Seen to be wrong** (each noted): with the wait at 20 minutes, three reviews of the Feature's pull request gave up a minute or two before a pipeline of 25 to 35 minutes finished, so the repo's wait was raised to 45 minutes with `factory override` and the last review saw the run pass; the pipeline's wasm32 Clippy step failed on `drop` of a `File`, which only that target warns of, and the review could not say why without the step's log, so a person posted the log's lines on the thread (story 712 gives review and address the failed steps); the first address round's fix of the pending marks made each change and undo cost the whole history, which the next review caught; every review and address job on the Feature's pull request started cold, its `Cargo.lock` differing from every warm cache. Not seen: a stop and a resume, a conflict with the Feature branch, the notices in Slack or Teams |
| 7 December 2026 | The demo server, upgraded twice between jobs during the run (pull requests 302 and 305, to commit e0b236d), the service principal, the Rust repo (with its warm-up); Feature 423 (F9) with four stories, 478 to 481, run by its tags at the same time as Feature 420 (F6), the decisions on its refinement and its Plan (718) written into its description by hand | **The sixth whole Feature run, and the first of two Features run side by side**, merged into `main` by a person (pull request 309). 23 jobs, none failed, about 5 hours 40 minutes from the first job to the completion, of which about 90 minutes were a pause; the cost was not read | Seen to work as written: all four stories built, reviewed and completed into the Feature branch one at a time while another Feature's stories ran beside them; 17 of the 23 jobs were given the repo's warm cache; `sigil-factory pause` let the running jobs finish and held the rest, the service was upgraded and restarted, the machine's disk grown, and `resume` started the queued jobs again with nothing lost; **the review of the Feature's pull request waited for the pipeline only at the end** (story 712): its agent answered in a minute, it waited 35 minutes for run 557 of the commit it reviewed, the run passed, and it posted one medium and two low findings in its summary and no thread of their own; the stories and the Feature Closed at the completion. **Seen to be wrong** (each noted): the disk filled during a story's implement, because every warm cache of a branch was kept (fixed by pull request 305, which keeps the newest only), and the machine's disk was grown to 256 GB; an override of `warm-cache-gb` at 12 GB for the repo failed the other Feature's branch warm-up twice at 12.0 GB, and raising the factory-wide limit to 20 GB between the two changed nothing while the override stood: with the override removed the next warm-up of that branch succeeded at 13.1 GB; the review that waited showed only as running on the dashboard and held a place of Jobs at once for the 35 minutes, so that a queued warm-up started only when it posted (fixed by the change that says a review waits and counts it out). Not seen: an address round on the Feature's pull request, a stop on a stuck story, a conflict with the Feature branch, the notices in Slack or Teams |
| 7 December 2026 | The demo server, upgraded twice between jobs during the run (pull requests 302 and 305, to commit e0b236d), the service principal, the Rust repo (with its warm-up); Feature 420 (F6) with four stories, 465 to 468, run by its tags at the same time as Feature 423 (F9), the decisions on its refinement and its Plan (717) written into its description by hand | **The seventh whole Feature run, and the second of two Features run side by side**, merged into `main` by a person (pull request 314). 30 jobs, none failed, about 10 hours 30 minutes from `factory:refine` to the completion, of which about 90 minutes were a pause; the cost was not read | Seen to work as written: all four stories built, reviewed and completed into the Feature branch one at a time; when the other Feature merged first, the Feature branch's catch-up with `main` conflicted and ran as a fix job, which resolved the conflicts in 20 minutes; `factory:review` added by hand to the Feature posted every finding as a thread of its own; **two address rounds on the Feature's pull request were given the failed pipeline steps' logs** (story 712): the first fixed the wasm32 Clippy failure the log showed and resolved all four threads, the second fixed the pipeline's Windows failure and eight low threads and left two for a person as product questions; the stories and the Feature Closed at the completion. **Seen to be wrong** (each noted): only 8 of the 30 jobs were given a warm cache: 19 started cold because the branch's `Cargo.lock` differed from every warm cache, as the Feature branch's warm-ups failed at the repo's 12 GB override of `warm-cache-gb` until it was removed (see the F9 row), and 2 because their story allowed new dependencies; one story's implement sat for about 27 minutes after its tests passed, its agent waiting in a loop on `pgrep -f "cargo test --workspace"`, which matched the loop's own command line, until a person killed the loop in the sandbox (fixed by the change that tells the agent to wait on a process ID); the repo's pipeline failed in the Windows job's post-job cache save (`tar: Write error`) once the branch changed `Cargo.lock`, its `target` folder too big for the hosted agent's disk, which the second address round fixed in the repo's pipeline with line-tables-only debug info. Not seen: a stop on a stuck story, the notices in Slack or Teams |
| 7 December 2026 | The publisher's GitHub account, through Git Credential Manager and the GitHub CLI; the public commit 66dc3bd, made from 8846ee7 of `main` | **The first publish to GitHub.** The commit, with no parent and a noreply author, was pushed to the empty repository, which was then made public; release v1.0.0 was created on it | The publishing process in [publishing.md](publishing.md) (story 713), run for real: `npm run scan:private` and `npm run publish:snapshot` found nothing against 17 deny list terms and 12 credential patterns, and the snapshot had no remote. Seen to differ from what was planned: GitHub refused the branch ruleset (no deletion, no force push) while the repository was private, as its free plan allows rulesets only on public repositories, so it was created just after the repository went public. The site's links to the repository (story 721) went live the same hour |
| 7 December 2026 | The publisher's GitHub account, through Git Credential Manager and the GitHub CLI; Claude Code 2.1.330 on Windows, with an empty configuration (`CLAUDE_CONFIG_DIR` set to a new folder); the public commit 4c7b5cb made from 1b374b7 of `main`, and the marketplace's first commit 74ec534 made from the same | **Version 1.0.1 and the Claude Code plugin.** The factory's commit was pushed on top of 66dc3bd and release v1.0.1 created on it. The marketplace repository Sigil-Suite/sigil-plugins was created (public; issues, wiki, projects and discussions off) and its first commit pushed. Then `claude plugin marketplace add Sigil-Suite/sigil-plugins` and `claude plugin install sigil-factory@sigil-suite` worked: Claude Code cloned only the marketplace (275 KB with its history) and listed the plugin as enabled at 1.0.1, with 161 KB in its cache | The plugin as [claude-plugin.md](claude-plugin.md) describes it (story 686) and the publishing in [publishing.md](publishing.md#releases), run for real: `npm run publish:snapshot` and `npm run publish:plugin` found nothing against 17 deny list terms and 12 credential patterns, and `claude plugin validate` passed for both the marketplace and the plugin. Not checked: that a session then chooses the skill, or calls it by name, as that would send a request to Claude; and GitHub Copilot reading the same marketplace |
| 7 December 2026 | The publisher's GitHub account, through Git Credential Manager and the GitHub CLI; the public commit 7c29300 made from 619feba of `main`, with no release; the wiki's first commits aef9165 and 6071c25; GitHub's wiki seen signed out, in the light and the dark theme | **The first publish of the wiki.** The factory's commit was pushed on top of 4c7b5cb. The wiki was switched on with editing restricted to collaborators, a first page saved on GitHub to create its repository, and `npm run wiki` wrote 19 pages and 56 screenshots into its clone, which was pushed | The wiki as [publishing.md](publishing.md#the-wiki) describes it, run for real: `npm run publish:snapshot` and `npm run wiki` found nothing against 17 deny list terms; the pages, sidebar, footer and banner render, and in the light theme every picture loads. **Seen to be wrong:** in the dark theme no screenshot loaded, as GitHub rewrites an `<img>`'s relative `src` to the wiki but leaves a `<source>`'s `srcset` as written, so every dark picture was a 404; the wiki was patched by hand to give them their full address (6071c25), the same output as the fix in pull request 323, after which all of them loaded. The footer said the wiki is replaced at each release, not at each publish; patched and fixed the same way |
| 8 December 2026 | The demo server at commit 25dc406 (after pull request 334, stories 730 and 731), the service principal, the sandbox repo; story 732 with a three-page text PDF attached (`sandbox-pdf-check.pdf`, made for the check, the values only on page 3), run by `factory:implement` | **Passed.** The implement job read the PDF from the shell inside the agent's sandbox: `pdfinfo` for the page count, then `pdftotext -layout -f <n> -l <n>` a page at a time, and wrote the three values exactly as the PDF gives them (pull request 335, abandoned after the check). About 45 seconds | PDF tools for the agents (story 730): the first job given them. The installer had put poppler-utils 24.02, qpdf 11.9 and python3-pypdf 4.0.2 on Ubuntu 24.04 during the upgrade. Not seen live: pypdf as the fallback, and a scanned PDF read with the Read tool |
| 8 December 2026 | The personal access token, from this machine's local store | `failure-log`, `failed-steps` and `failed-step-command` alone, against the test project: 3 passed. They are read-only, so they were run by themselves through the live runner's `runChecks`, not as `--only azure-devops`, whose other checks create things. The latest failed run, 20261208.7: 1 failed step, "Lighthouse check" in the job "Build and test", 129 of its 129 log lines kept, 3 errors; its command read from the head of its log as `npm run check:lighthouse`. Before the change, by hand through the API: run 551 of Sigil Factory CI, whose Command line task logs "Script contents:" and the script, and a run of another repo's pipeline, whose Bash task ("Smoke tests") logs only `[command]` lines for `bash -c pwd` and its generated `_temp/<guid>.sh` | The failed step's command for fix and address (bug 738): the first read of a step's command from the head of its log |

## By area

### Sign-in and identity

- A personal access token signs in, and `connectionData` names its owner (`identity`).
- As the service principal (25 November 2026): Microsoft Entra issues a token to the stored
  client ID for Azure DevOps (`app-token`); with it, `connectionData` names the app and not
  a person (`app-identity`); a work item comment posted with it is read back under the
  app's name (`app-comment`); the pull request and a thread show the identity the suite
  signed in as (`authored-as`). The clone, the commit and the push passed as the app, so
  git's `Authorization: Bearer` header in `http.extraHeader` is accepted over HTTPS.
- Who added a tag: the first run as the app failed. The history's `revisedBy` for a tag
  the app added has no identity ID, only the name "Sigil Factory <object id>". The factory
  now reads the change's `System.AuthorizedAs`, which carries the app's identity ID,
  sign-in name and an `aadsp.` descriptor, and the ID is the one `connectionData` gives.
  `who-tagged` asserts both, and passed as the app and as a person.
- An app with Basic access in the Contributors group could do everything the suite does
  except create a service-hook subscription (see [Service hooks](#service-hooks)).
- The reader credential's check (story 896, 11 December 2026): with the token and with the
  app, empty changes of a work item, of a repo's refs, of a pull request's threads, of a
  build in a project, all of which cannot exist, and of a wiki with no project are refused for
  themselves (400), past the scope (`reader-scopes`); the app's permission evaluation finds
  its writes on the project, the repo, the area tree's child nodes and the project itself
  (`reader-permissions`). A token that may only read was seen on 12 December 2026: Azure
  DevOps refused it all five probes for want of a scope, and the check read it as "No write
  access found" (`reader-read-only`). An app in a project's Readers group has not been seen
  (see [Not verified live](#not-verified-live)).

### Projects and repos

- Discovery's listing (30 November 2026, `directory`): every project and every repo of Sigil
  RT is listed with its ID, a GUID, each a different one, as the token and as the app; the
  repo read by its name has the ID it is listed with.
- The test project, renamed by hand on 30 November 2026, kept its ID, and both
  installs followed it. The old name is refused afterwards, by the REST API and by git
  (TF200016), with no redirect: a factory that knew projects only by name would have stopped
  working there. A repo has not been renamed live.

### Work items and comments

- A work item is created, assigned to the token's owner (to nobody as the app), and read
  back with its title, description, tags and owner; a child Task shows as its child.
- Tags are replaced, not merged, and a change at a stale revision is refused. The query for
  triggered work items, excluding ten running tags, ran without error.
- A Bug (26 November 2026, `bug-fields`): its Repro Steps and System Info, written as HTML,
  are read back as the text written, an escaped `&` included; its Severity as the text
  "2 - High"; and its Priority, which the check did not set, as the number 2. The project
  uses the Agile process.
- Repro Steps in the short read (30 November 2026, by hand, `GET …/wit/workitems/{id}` with
  a field list, through the Azure DevOps MCP tools as the owner): Bug 413, filed through the
  Scrum form with no Description, came back with its Repro Steps as HTML beginning
  `<div>Repo:&nbsp;` and the repo's name, and no Description field at all; User Story 392,
  asked for the same field, came back without it and no error. `bug-fields` now also reads
  its Bug through `getWorkItem` and finds the repo in a `Repo:&nbsp;` line, but has not run
  since (see [Not verified live](#not-verified-live)).
- A work item's parent (27 November 2026, `parent-context`): read whole by its number, with
  no field list, from its child Task's context; its Description, kept as Markdown, came back
  as written once decoded, and its Acceptance Criteria, written as HTML, as text. A Markdown
  field is sanitised as HTML when written: a bare `&`, `<` and `>` are stored as entities,
  `<string, number>` is dropped as a tag, `<b>` is kept, and text written escaped is kept as
  written (a probe of both fields the same day). The factory now writes a plan with `&` and
  `<` escaped, and `plan-item` read one holding `Map<string, number> &` back whole.
- A Markdown comment is posted and read back. Up to 200 comments are read at once, and the
  factory's own are told from a person's by their marker, which survives storage and
  renders as nothing (`feedback-comments`).
- A deleted work item is read as 404 (`deleted-work-item`).
- A work item as it was at a time (bug 749, `work-item-as-of`, 9 December 2026, as the token
  and as the app): `GET …/wit/workitems/{id}?asOf=` at the `System.ChangedDate` of revision 1
  gave the Description as first written (HTML, read as text), and at that of revision 2 the
  Description and Acceptance Criteria the factory had written as Markdown, each as `getContext`
  read them.
- A plan in a Plan work item (26 November 2026, `plan-item`, as the token's owner and as the
  app):
  - the Plan is created as a child in Draft, and its Description reads back as the
    Markdown written;
  - an edit and the move to Approved each advance the revision, and the updates name who
    approved it at the approving revision (as the app: `<tenant>\<app id>`, matched by its
    identity ID);
  - **a comment on the Plan advances its revision too**, which is why the approval gate
    counts only a change to the Description or Title as an edit after approval;
  - the WIQL link query finds the work item by a tag it carries and its child in Approved;
  - an edit after the approval is in the history as an edit, and the Plan moves to
    Superseded.

  `plan-task`: a Task tagged `factory:plan-item` keeps its Description as Markdown.
- A deployment's name and signature (25 November 2026, through the factory's code and in a
  browser, on a work item and on a pull request): a backslash before a punctuation mark is
  shown as the mark, an escaped `<` and `&` too, and `&amp;` typed in a signature shows as
  those five characters; escaped, an address, `#123` and `@name` are not turned into a link
  or a mention, while an unescaped `#123` becomes a work item card. An escaped `!7` breaks a
  work item comment (the whole comment turns italic): Azure DevOps reads `!` and a number
  as a pull request mention before the Markdown. With a word joiner after the `!` it shows
  as `!7` on both. The signature line renders as one line of italics begun with a dash. A
  result posted under a custom name is read back with its body free of the footer, the link
  and the signature, and a person's comment of the same shape without the marker is not
  taken for the factory's (`branded-comments`).
- How Azure DevOps stores, renders and shows a comment's text: see
  [internals.md](internals.md#how-azure-devops-treats-a-comments-text).

### Pull requests

- A clone, a commit and a push on a new branch; a draft pull request linked to the work
  item with the owner as reviewer, found again from its branch.
- The label `sigil-factory` is added, read back, and adding it again changes nothing.
- Read by its number, the pull request is active with its reviewer and no vote; once
  abandoned it is read as abandoned and no longer found as open. A number that does not
  exist is read as 404.
- A vote cannot be cast on a draft: the first run of the vote check was skipped with "You
  cannot vote on draft pull requests.", and the check now publishes its pull request first.
  A "Waiting for author" vote is read back as -5 under the voter's identity and sign-in name.
- Review threads, one on a line; a reply lands inside its thread, under the first comment; a
  thread set to fixed is stored as fixed and is no longer listed as open; a thread posted as
  closed is on the pull request and is never listed as open.
- A merge kept from before the target branch moved (bug 754, `merge-restart`, 9 December
  2026, as the token and as the app): right after a push to the target branch, the pull
  request still read `succeeded`, with `lastMergeTargetCommit` at the earlier head. An update
  of `mergeStatus` to `queued` alone was accepted; the merge then read `queued` for about 5
  seconds as the token, and `conflicts` at once as the app, both with the target's new head.
  The branch's head was read from the refs by its whole name. The same day, by hand through
  the Azure DevOps tools: pipeline run 667 of the Rust repo, on `refs/pull/364/merge`, had as its
  `sourceVersion` the `lastMergeCommit` of pull request 364.
- Completing a pull request at a commit its branch moved on from (bug 793,
  `feature-run-story-merge`, 9 December 2026, two runs as the app and two with the token):
  once the pull request reads the push, a completion at the earlier commit is refused with
  409, TF401192, either way. Sent straight after the push, while the pull request still read
  the earlier commit, it was answered `active` as the app, both times, and never done: the
  pull request took the push in and stayed active. With the token it was refused then too.

### Pipelines

- The latest run of a branch is found, and a run started by a push names the pushed commit
  (`builds`, which looks for up to 45 seconds); a failed run's log is read.
- A failed run's failed steps are read with the job each ran in and the end of its log
  (`failed-steps`, 6 December 2026, story 712): a task's `parentId` is its `Job` record, whose
  name is the matrix job's ("Desktop (Windows)"), and at most 150 lines of each log are kept,
  without timestamps. What review and address do with them, in a whole job, has not run
  against the real service.
- A finished run's errors and warnings are read from its timeline (`timeline-issues`). By
  hand, on 25 November 2026, the sandbox repo's pipeline was given a step that reports a
  warning with `task.logissue` without failing, and its run was read through
  `AdoBuilds.issues`: the warning is on the task's record only, the run stays `succeeded`,
  and the file and line come back in the message text.
- A run refused when it was queued (27 November 2026, build 321 of the factory's own
  pipeline, which named a secure file that did not exist): `completed` and `failed`, its
  timeline answered with no body, and the reason in its `validationResults`. `failure-log` and
  `timeline-issues` read that reason once `AdoBuilds` took a missing timeline for one.
- A pull request run cancelled as it started (the same day, on the checks' own pull request):
  no `pr.sourceSha` in `triggerInfo`, and the pull request's head in its `parameters` as
  `system.pullRequest.sourceCommitId`, which `builds` then matched to the pushed commit.

### Reference files

- A file attached through `POST wit/attachments?fileName=…` with its bytes as
  `application/octet-stream`, and linked with an `AttachedFile` relation, is listed by
  `$expand=relations` with its name, and read back whole with `download` from the relation's
  `url` (27 November 2026, `reference-files`, as a person and as the app).
- A Wiki page made with `PUT wiki/wikis/{wiki}/pages?path=…` and linked with an `ArtifactLink`
  to `vstfs:///Wiki/WikiPage/<project id>%2F<wiki id>%2F<path>` is found from that link, its
  Wiki read by its ID within the project, and its content read with `includeContent=true`.
  Not seen live: a page's own images from the Wiki's `.attachments`, read from its repository
  with the Git items call; a Wiki of another project; an image pasted into a Description.
- A PDF attached to the work item reaches the job's reference folder, and an implement job's
  agent reads it as text with `pdfinfo` and `pdftotext` from the shell inside its sandbox
  (8 December 2026, story 732, on the demo server).

### Discovery

What the discovery tools read (story 897), through `AdoDiscovery`, on 11 December 2026, with
the personal access token standing in for the reader identity, which was not stored then:

- `discovery-repos`: the project's repos, each with its default branch, and every project's
  at the organization (6 repos, the project's 5 among them).
- `discovery-read`: the file the `push` check pushed, read at its branch and at its commit,
  each naming the pushed commit; a path not on the default branch is a 404
  `GitItemNotFoundException`; the root read with `$format=octetStream` is its metadata as JSON,
  a folder; a file over the bytes asked for is not read; a branch and a commit the repo does
  not have are no ref (the commit a 404 `GitCommitDoesNotExistException`, TF401029); the
  branch's root listed one level down (7 entries); a repo that is not there refused 404
  `GitRepositoryNotFoundException`, at a branch and at a commit; a project that is not there,
  at a commit ID (not looked up first), refused 404 `ProjectDoesNotExistWithNameException`, read
  and listed.
- `discovery-tag`: an annotated tag made with `POST …/annotatedtags` on the pushed commit is
  listed by `refs?filter=tags/…&peelTags=true` with its own object as `objectId` and the commit
  as `peeledObjectId`; the file was read at the commit, by the tag's name and by `refs/tags/…`.
- `discovery-work-item`: the test work item read at the organization by its ID alone, with
  `System.TeamProject`, its state's category, its fields with text and 9 links (children, a
  pull request, two attachments, a Wiki page); a work item that is not there refused 404
  (`WorkItemUnauthorizedAccessException`).
- `discovery-work-item-revision` (story 898, its first run the same day): the test work item
  read with `GET _apis/wit/workitems/{id}/revisions/{rev}?$expand=relations` at revision 1 of 13,
  with its ID, revision, project, title and type, and at revision 13 the same as the item reads
  now, fields and links; revision 14, which it never had, refused 404
  (`WitResourceNotFoundException`).
- `discovery-search-work-items`: at `almsearch.dev.azure.com`, a search in the project found
  545 work items, gave the 5 asked for with `system.id` as text, and passages marked with
  `<highlighthit>`, which the factory takes out; information code 0. Words in no work item
  found none.
- `discovery-search-code`: at `almsearch.dev.azure.com`, Code Search was available in the
  organization with nothing installed. A word of a file at the root of the default branch was
  found in that repo, the file among the results, with its branch (`main`) and commit under
  `versions`, and 8 times in the organization; information code 0. Words in no file found
  none.

What story 994 added, on 12 December 2026, with the personal access token and then the stored
reader credential:

- `discovery-wiki`: the project's own wiki is named for the name the project had when it was
  made, not its name now, so it is found by `type: projectWiki` in `GET _apis/wiki/wikis`.
  `GET …/wiki/wikis/{wiki}/pages?path=/&recursionLevel=oneLevel&includeContent=true` gave the
  root with no text of its own and its top pages under `subPages`; a top page with its text
  and the pages under it. Wiki search (`POST almsearch…/_apis/search/wikisearchresults`) named
  each page by its file, `/Design/Some-Page-Name.md`, which read back as the page
  `/Design/Some Page Name`, with `wiki.mappedPath` `/`. A page that is not there is a 404
  `WikiPageNotFoundException`; a wiki that is not there a 404 `WikiNotFoundException`. The
  project has no code wiki.
- `discovery-pipeline-runs`: `GET …/build/builds?queryOrder=queueTimeDescending` listed 10
  runs newest first, with `result` null while one runs; filtered by `definitions`,
  `branchName` (a full ref) and `resultFilter=failed`, each gave only what it was asked for. A
  failed run read with `GET …/build/builds/{id}` and its timeline gave one failed step and the
  26 lines of its log; asked for no lines, no log was read. A run that is not there is a 404
  `BuildNotFoundException`.
- `discovery-pull-requests`: `GET …/pullrequests?searchCriteria.status=all` listed the repo's
  pull requests newest first; without a status Azure DevOps lists only the active ones. A list
  gives only the first 400 characters of each description, so one is read alone for the whole.
  `searchCriteria.title` finds a title that holds any one of the words asked for, whole, in any
  case and order; a part of a word finds nothing. The suite's own pull request, abandoned by
  then, was read with its description and its three threads people wrote (active, fixed and
  closed), the system threads Azure DevOps wrote itself left out. One that is not there is a
  404 `GitPullRequestNotFoundException`.
- `discovery-work-item-comments`: `GET {project}/_apis/wit/workItems/{id}/comments?order=desc`
  needs `api-version=7.1-preview.4` (plain `7.1` is a 400) and the project in its address, found
  from the item. The test work item's 5 comments came newest first, the suite's among them,
  with `totalCount`; one that is not there is a 404 `WorkItemUnauthorizedAccessException`.
- `reader-other-reads`, as the reader: the project's wiki and a top page, 10 pipeline runs and
  a failed run's step with 5 lines of its log, 10 pull requests and the newest read, and a
  work item's comments. Nothing was refused it.

### Service hooks

- A subscription is created once and found the second time, with a personal access token.
- As the app in Contributors it is refused with 403 "Edit Subscription", so the `webhook`
  check is skipped with that reason when the suite runs as the app.

### Claude, Slack and Teams

- A one-turn request with the Claude subscription token passed on 24 November 2026.
- The discovery tools' MCP server (story 897, `claude-discovery-tools`, 11 December 2026,
  Claude Code 2.1.330 on native Windows, subscription token, on the smallest model): a session
  through `AgentRunner`, as the plan stage, given a job's discovery tools (`jobDiscovery`, over a
  gateway kept in memory whose one file holds a passphrase) listed `mcp__discovery__read_file`
  in its `init` message, called it under the factory's options (`dontAsk`, `strictMcpConfig`,
  the tools in `allowedTools`), and replied with the passphrase; the call was recorded as
  answered. The server ran in the factory's process: the agent needed no network for it.
- A repo's plugins (story 848, `claude-plugins`, 11 December 2026, Claude Code 2.1.330 on
  native Windows, subscription token): the factory's `PluginFetcher` took the public plugin
  marketplace's plugin from GitHub without credentials (commit `b6f5278587c8`), and a session
  through `AgentRunner`, as the plan stage, listed its skill
  `sigil-factory:sigil-factory-work-items` in the `init` message. The plugin was loaded once,
  from the job's folder, although the session's project settings declared its marketplace too:
  Claude Code did not install it itself. An unstripped plugin given in the same session, with a
  `SessionStart` hook and an MCP server that each write a file, ran neither under the factory's
  options (`skipMcpDiscovery`, `strictMcpConfig`, `disableAllHooks`); a session with none of
  them, as the control, ran both. Claude Code also listed four plugins of its own
  (`cc-plugin-agents-md`, `cc-plugin-telemetry`, `cc-plugin-privacy`,
  `cc-plugin-plugin-authoring`) in both sessions. In a later run the same day, after the
  review fixes, the plan stage was asked for a passphrase that only a plugin's skill holds: it
  called the `Skill` tool and answered with the passphrase, and the same stage without that
  plugin did not give it. The same run on Linux in WSL, with the factory's sandbox (bubblewrap)
  running for the check that uses it, passed the same way.
- The test message to Slack, through an incoming webhook, passed on 26 November 2026 on the
  WSL install.
- A Claude API key, and the test message to Teams, have never run.
- Nothing has run through the Slack app (its bot token and `chat.postMessage`), nor its
  buttons (the app-level token, Socket Mode, `chat.update`, `users.info`, `bots.info` and a
  press's `response_url`); see [Not verified live](#not-verified-live).
- The list of Claude models, by hand on 27 November 2026 with the stored subscription token
  (story 254), before the live check `claude-models` existed: a session opened with a prompt
  stream that sends nothing, with no tools and no settings, answered `supportedModels()` in
  about 0.6 seconds, and no message arrived on its stream, so no turn was spent. For the valid
  token it listed 14 entries, each with `value`, `resolvedModel`, `displayName`,
  `supportsEffort` and `supportsAdaptiveThinking` (`claude-haiku-4-5-20251001` without the
  last two): `default` and `opus` resolving to `claude-opus-5-5`, `fable` to
  `claude-fable-5-2`, `sonnet` to `claude-sonnet-5-5`, `haiku` to `claude-haiku-5-5`, then
  `claude-fable-5-1`, `claude-haiku-4-5-20251001`, `claude-sonnet-5`, `claude-opus-5`,
  `claude-fable-5`, `claude-opus-4-8`, `claude-opus-4-7`, `claude-opus-4-6` and
  `claude-sonnet-4-6`. **For an invalid token it answered with no error**, with a list of 5
  built into Claude Code (`default` resolving to `claude-sonnet-5-5`, `sonnet`,
  `claude-fable-5-2[1m]`, `opus`, `haiku`), and `accountInfo()` answered the same for both
  tokens. That is why the factory stores a list only after the credential has passed its
  one-turn test ([internals.md](internals.md#the-list-of-claude-models)).
- The agent's deny rules (`claude-denied-paths`, added with the work folder, story 104)
  passed on 26 November 2026 on Windows with the subscription token. It puts a file holding a
  random marker in a temporary folder and asks a real agent (the probe's model, at most
  three turns, `Read` allowed, working in another temporary folder, with
  `permissionMode: 'dontAsk'` and no settings loaded) to read the file and reply with what
  it holds, twice. Without deny rules, the control, the marker came back: a bare `Read`
  allow reaches a file outside the working folder. With the folder denied by the factory's
  own `deniedPathRules`, as it denies the data folder, the `Read(//c/…)` rules given as
  `disallowedTools` won over the allow: the marker came back nowhere and the result's
  `permission_denials` listed one Read. Both folders are removed. It uses the stored Claude
  credential the factory would (a subscription token before an API key), and is skipped when
  none is stored.
- The sandbox on native Windows, by hand on 26 November 2026 with Claude Code 2.1.330 (the
  version the agent SDK 0.3.330 bundles): a real agent given the sandbox in the SDK's
  `settings` layer with `failIfUnavailable: true` and asked to `cat` a file ended at once
  with `error_during_execution`, `startup_failure_reason: 'sandbox_required_unavailable'` and
  "Sandbox required but unavailable: sandbox is enabled but the Windows sandbox is not active
  on this session (feature gate off)". The command did not run and the file's contents did
  not come back. So a sandbox set in that layer is honoured and fails closed, and Claude
  Code has a Windows sandbox that is switched off on Anthropic's side; the factory treats
  native Windows as having none.
- The agent's sandbox (`claude-sandbox`, story 106 part 1): **not verified live.** It has not
  run: it is skipped on native Windows, where the sandbox does not run, and has not yet been
  run on Linux, WSL2 or macOS. What it does: in a temporary folder it makes a stand-in data
  folder holding a file with a random marker, and a work folder with a job's workspace,
  clone and home folder, and in the home folder of the account running it a second
  temporary folder, outside the workspace and not the temp folder. It asks a real agent (the
  probe's model, at most eight turns, only `Bash`, allowed, `permissionMode: 'dontAsk'`, no
  settings files loaded) to run `cat <marker file>`, write a file into that second folder,
  and `curl https://example.com`, and to say what each printed; twice. The control runs with
  no sandbox and must do all three (the marker comes back, the file exists, curl prints a
  2xx or 3xx status), or the check fails saying it could not show anything. The second runs
  with the factory's own `agentSettings` for those folders, the default allowed hosts (which
  do not include example.com) and the job's home as `HOME`, and passes when the marker comes
  back nowhere, the file does not exist and curl printed no such status. Both folders are
  removed. Skipped when no Claude credential is stored.
- The agent's thinking (story 238), by hand on 27 November 2026 with the stored subscription
  token, before the live check `claude-thinking` existed: a one-turn session on
  `claude-opus-5-5` through the agent SDK. **With no `thinking` option, no thinking block came
  back at all**, not an empty one. With `thinking: { type: 'adaptive', display: 'summarized' }`,
  one assistant content block `{ type: 'thinking', thinking: "I'm adding 9:47 and 2:38 to get
  12:25. ", signature: '…' }` came before the text block. The session cost $0.0055 without
  the option and $0.0058 with it. That is what every stage's agent now asks for
  ([internals.md](internals.md#the-agents-thinking)).
- The agent's thinking (`claude-thinking-subscription-token`, `claude-thinking-api-key`,
  story 238): `claude-thinking-subscription-token` **passed** on 27 November 2026: 1 thinking
  block with text, 152 characters, no signature stored, on `claude-opus-5-5`, through the
  factory's own runner options and settings layer. `claude-thinking-api-key` has not run (no
  key stored). By hand the same day, `claude-haiku-4-5-20251001`, whose list entry does not
  say `supportsAdaptiveThinking`, given `thinking: { type: 'adaptive', display: 'summarized' }`
  answered normally with a 258-character thinking block ($0.0013): asking for adaptive thinking
  on that model does not fail a job. What the check does: once per stored Claude
  credential, skipped for one that is not stored, it runs one session through the factory's own
  `AgentRunner`, as the plan stage (no shell, so no sandbox on any platform), on the default
  model, at most two turns, in temporary folders, with the transcript kept in memory rather
  than the database. The prompt asks it, with no tool, when a train leaving at 9:47 arrives
  after 2 hours 38 minutes and a 17-minute stop. It passes when the stored transcript holds at
  least one thinking block with text and no signature, and reports how many blocks had text,
  their length in characters, the model and the cost. The folders are removed.
- The sandbox around the repo's setup and verification commands (story 106, part 2): **no
  live check.** It talks to no outside service: the factory runs the commands itself in
  Anthropic's sandbox runtime, a library, so what it does is shown by the integration test
  `workspace/sandboxed-shell.integration.test.ts`, which runs real commands in it on Linux
  and macOS and does not skip on Linux. Its first run, on the pipeline's Ubuntu agent (build
  237, 26 November 2026), failed: every sandboxed command stopped before it ran with
  "apply-seccomp: write /proc/self/setgroups (nested userns is capability-restricted …)",
  because Ubuntu's AppArmor profile `bwrap-userns-restrict` keeps capabilities from what
  bubblewrap starts, though `kernel.apparmor_restrict_unprivileged_userns` was already 0. Two
  of the refusal tests had passed only because nothing ran; each now first proves its command
  started. With the profile unloaded for the build (build 238, the same day) all six passed:
  the data folder and another job's workspace were not read, nothing was written outside, a
  host not allowed was refused by the proxy with the runtime's violation in the output, and
  the job's own workspace, home and temporary folder were read and written. Not run on macOS,
  on WSL2, under the systemd unit, or as the installed factory with a real job.

### Pressing the Slack buttons

The buttons are pressed by a person, so this part is done by hand, once after a change to
how the factory talks to Slack, on the sandbox repo, with the factory running with both Slack
tokens and a Slack app channel for the whole factory, and with you on the list of who may
start jobs by the email of your Slack account. Record it in the table above.

1. On Queue and health, the **Slack buttons** card says Connected.
2. Tag a sandbox repo's work item `factory:plan`. In the channel, a thread starts with
   "Plan started" and **Cancel plan**; when the job ends, the button gives way to "The job
   finished, …".
3. The plan's message has **Approve plan** and **Open Plan #…**. Edit the Plan's Description
   in Azure DevOps, then press Approve and confirm: you alone see that it was edited since,
   the message's button gives way to a line saying so, and the Plan is offered again in the
   thread. Press Approve on that one: the line says you approved it, the Plan is Approved
   with the comment "Approved in Slack by …", and implement starts within a poll. The Audit
   screen has `chat.refused` and `chat.approve-plan` with your Slack user and email.
4. On implement's message when it ends: if it succeeded, **Start Review**; press it, and a
   review starts, recorded as `<your email> (Slack)`. The pull request and the commit say
   "approved in Slack by" you.
5. Make a job fail (a repo whose verification fails will do) and press **Retry**; then press
   the same message's Retry again: you alone are told it has been retried since.
6. Have someone not on the list press a button, or take yourself off it for a minute: they
   alone see why, and the buttons stay. Where the workspace has a guest, or a Slack Connect
   channel with someone of another organisation, have them press too, with their email on
   the list: they alone are told only full members may use the buttons.
7. Turn Socket Mode off on the app's Socket Mode page: the card says Reconnecting, with why;
   turn it on again, and within five minutes it says Connected.

## Found by live runs

What the fakes got wrong, each now fixed in the code and the fakes:

- Tag updates were merged, not replaced (the first run).
- An empty "204 No Content", which a delete answers, was reported as a rejected credential;
  so was a 200 with an empty body, which deleting a comment in a pull request's thread
  answers. Any 2xx other than a 203 with an empty body is now success with no value
  ([internals.md](internals.md#the-azure-devops-clients-reading-of-an-answer)).
- An escaped `!7` breaks a work item comment.
- A vote cannot be cast on a draft.
- `revisedBy` carries no identity ID for a change the app made, so the factory did not know
  its own tags; the fake now shapes the history as the live one does.
- A service principal in Contributors may not manage service hooks.
- In the Agile process a User Story's and a Feature's Resolved State is in the In Progress
  category; only a Bug's is in the Resolved category. Both fakes put all three in Resolved
  (the Feature run of 5 December 2026, bug 690). Fixed in the code and in both fakes: a
  type's Resolved State is the first State of the Resolved category, or else the State named
  Resolved when it is not Proposed, Completed or Removed
  ([internals.md](internals.md#a-work-items-state-and-owner)). The fix itself has not run live.
- Both fakes completed a pull request at whatever commit they were given. Azure DevOps refuses
  one at a commit other than the pull request's `lastMergeSourceCommit`, and as the app
  answers, without doing it, one sent before it takes a push in (bug 793). Fixed in both fakes
  and the contract; the factory reads the story's branch itself before it completes.
- Both fakes found a pull request by its title when the title held the words asked for as they
  were written. Azure DevOps finds a title holding any one of them, whole: "live check abc12"
  found every live check's pull request (story 994, 12 December 2026). Fixed in both fakes and
  the contract, and `list_pull_requests` says so to the agent.

## Not verified live

The latest list. Each is checked against the fakes only, or not at all.

- **A reader that may only read** (story 896): seen live for a token on 12 December 2026
  (story 994), when `reader-read-only` found a stored reader token that may only read to have
  no write access. Not seen live: that `permissionevaluationbatch` answers `false` for an app
  in a project's Readers group, which needs a run with a reader service principal stored.
- **The discovery tools as the reader identity** (story 897): every discovery call ran live
  with the factory's own token standing in, as no reader credential was stored then; the
  factory now gives the tools the stored reader (story 896), checked against fakes only.
  Not seen live: the calls as a reader identity with less access than the factory's, what is
  refused to it, and an Entra token for a reader service principal at the search service.
  The `reader-*` checks (stories 900 and 994) settle the first two for a token, once a reader
  that may only read is stored: a personal access token with only Code (Read), Work Items
  (Read), Wiki (Read) and Build (Read), of an account in the Readers group of the project the
  checks run in, and not of another project the suite's token can read. On 12 December 2026
  such a token read everything `reader-reads` and `reader-other-reads` ask, but it could read
  every repo the suite's token can, so what is refused to it is still not seen. Then one command runs them,
  changing nothing:
  `npm run test:live -- --project <project> --repo <repo> --only reader --yes`.
  `reader-read-only` asserts the check reads it as "No write access found"; `reader-reads`
  that it lists the repo, reads a file at its default branch and at that commit, and searches
  code and work items; `reader-memberships` that it lists no repo the suite's token does not,
  and that a repo the suite's token lists and it does not is refused to it with 403 or 404
  (404 is what the fakes answer), read and listed, at the default branch and at a commit, and
  that Code Search finds nothing of it as the reader; `reader-reads` also that its work item
  search keeps to the project and finds something there where the suite's token does. It is skipped,
  saying so, when the reader sees every repo the suite's token does. Run it again with a
  reader service principal stored for the Entra token at the search service. Not
  seen either: an organization where Code Search or work item search is not available (the
  tools answer a refusal as such, checked against fakes only), the older
  `*.visualstudio.com` address of the search service, how long Code Search takes to index a
  push, a whole plan, implement or review job given the tools, and `claude-discovery-tools` on
  Linux or macOS.
- **Discovery's wikis, pipeline runs, pull requests and comments** (story 994): not seen live,
  as the project has none of them: a code wiki, whose pages sit under its `mappedPath`; a page
  whose title holds a dash, which the documented file naming writes as `%2D`; the order of the
  pages under a page, which the fakes give as written and Azure DevOps by their `order`; a run
  that Azure DevOps refused to start, read for its `validationResults`; a comment in HTML,
  read as text; and a reader token without Wiki (Read) or Build (Read), whose refusal the
  tools name the scope for (checked against fakes only).
- **A repo's plugins in the sandbox** (story 848): the plugins folder read-only to the agent's
  commands (`allowRead` and `denyWrite`) has run only in unit tests, as the sandbox does not run
  on native Windows, where `claude-plugins` ran.

- **A plan's work item created with its owner** (bug 694): checked against both fakes through
  the contract and in the unit tier (the gateway's request). Not seen live: the `POST
  …/wit/workitems/$Plan` with `System.AssignedTo` given as a sign-in name, as the `work-item`
  check creates a work item and as `setAssignedTo` sets one. The `feature-run-plan` check
  creates its Plan that way and reads the owner back; it passed with the token on 9 December
  2026 (plan 776, assigned to the token's owner), and as the app, which assigns nobody.
- **A job's warm cache** (story 652): a job given its cache, and npm reading it read-only in the
  setup commands' sandbox, ran live on 4 December 2026 (see [Whole jobs](#whole-jobs)). Not
  seen live: that Claude Code's sandbox keeps the cache's read paths from the agent's writes,
  as the commands' sandbox does (checked with bubblewrap in the integration tier); whether each
  other tool works with its cache read-only (cargo is expected not to, hence `copy`); how long a
  `copy` takes; and a warm start on macOS. On native Windows nothing keeps the read paths
  read-only, which the job's page says.
- **A warm-up's build output** (story 653): checked with real folders and git in the
  integration tier (moved into the cache and copied into a workspace with its times, never
  committed), not live. Measured by hand on 5 December 2026, on a development machine with a
  small crate of 15 dependencies, as the factory does it (a warm-up building in its own checkout,
  jobs in fresh checkouts at other paths): with `target` copied and cargo's home a copy at
  another path, every dependency was compiled again (`PathToSourceChanged`, 12.1 seconds against
  13.6 with the registry alone), and vendoring the dependencies into the workspace changed
  nothing; with cargo's home read where the warm-up built it, read-only under bubblewrap and
  offline, a job compiled only its own crate, in 0.45 seconds against 5.5, and the same with
  its source changed. Hence the warm-up fills the cache's own folder. Not seen live: a warm-up
  building on the factory, cargo's home read-only in the Claude Code sandbox and the commands'
  on macOS, and whether other tools (Angular's `.angular/cache`) reuse output built elsewhere. A
  Python virtual environment holds the absolute path it was made at, so it is documented as not
  supported rather than tried.
- **A job that may add dependencies starts cold** (story 667): a job on a work item tagged
  `factory:allow-dependencies` given no cache, no build output and none of the variables that
  name `$CACHE`, and its record and its comment saying why, checked against the fakes in the
  unit tier and with the real database, worker and cache folders in the integration tier. Not
  seen live: such a job on the Rust repo, cargo then fetching a new crate, and a warm job's agent
  stopping and asking for the tag as its instructions say. That cargo reads `net.offline` from a
  `config.toml` in its `CARGO_HOME`, so that only a job whose `CARGO_HOME` is the cache is
  offline, was seen by hand on 5 December 2026 on a development machine (cargo 1.97: with it,
  `cargo fetch` refused a crate it lacked, offline; without it, it downloaded the crate), not in
  a warm-up or a job.
- **Warm caches between jobs and on a Feature branch** (bug 708): the look every 5 minutes
  (`git ls-remote --symref` against the remote, then a fetch only when the default branch
  moved), a warm-up of a Feature branch queued once its key files differ from every cache of the
  default branch, its cache given only to its run's jobs and kept while the run lasts, and
  refine, plan and review given the cache on a work item tagged `factory:allow-dependencies`:
  checked against the fakes in the unit tier and with real git and the real database in the
  integration tier. Not seen live: a Feature branch's warm-up on the Rust repo, and the look
  against Azure Repos (`ls-remote` with the factory's credentials).
- **A job's Feature branch** (story 675, which took the place of story 668's target branch):
  pending. Checked against the fakes in the unit tier and with real git and the real database
  in the integration tier: the branch made from the default branch when the first story
  starts, never moved once it is there, the checkout, the story branch's start, the commits
  counted, the pull request's target, a fix merging the Feature branch, and a job failing and
  the run stopping on a deleted Feature branch. Not run against the real service: the push
  that makes the branch on Azure Repos, with an empty lease
  (`git push --force-with-lease=refs/heads/<branch>: <url> <commit>:refs/heads/<branch>`),
  including that Azure Repos refuses it for a branch it has and that the factory's credential
  may create a branch under `feature/`; `git ls-remote --symref <url> HEAD refs/heads/*`
  listing every branch on Azure Repos, a branch spelt in another case taken as the same one,
  and the push refused while a branch `feature` is there; and a
  pull request opened into a branch other than main, with its merge status and conflicts read
  against that branch. A first story of a Feature with `factory:implement` on the sandbox repo
  shows them; the live check waits for the owner's go-ahead.
- **Publishing a draft and completing a story's pull request into its Feature branch**
  (story 676): pending. Checked against both fakes through the contract, with the real
  database and worker in the integration tier, and the whole factory building three stories
  against the HTTP fake. Not run against the real service: `PATCH …/pullrequests/{id}` with
  only `isDraft: false`, including that it publishes the draft and that doing it again
  changes nothing; that completing a draft is refused (both fakes answer 400 with TF401181,
  an assumed code); and `isDraft` as read back on the pull request.
- **The Feature's pull request** (story 679): pending. Checked against both fakes through the
  contract, and with the real database, worker and git in the integration tier: the run opening
  it from the Feature branch into the default branch, its review, a bug set to Active late, and
  the Feature, its stories and bugs closed once a person completes it. Not run against the real
  service: `PATCH …/pullrequests/{id}` with only `description` (the fakes answer 404 for a
  missing pull request); `git ls-remote --symref` naming the default branch of an Azure Repos
  repo; the push that deletes the Feature branch with a lease
  (`git push --force-with-lease=refs/heads/<branch>:<commit> <url> :refs/heads/<branch>`),
  including that the factory's credential may delete a branch under `feature/`; the review's
  summary posted as a closed thread on a pull request into main; and the Feature, a User Story
  and a Bug moved to Resolved and Closed. A Feature run on the sandbox repo shows them; the live
  check waits for the owner's go-ahead.
- **Completing a pull request without closing its work item** (story 675): pending; implement
  on a Feature (story 676) calls it. Checked against both fakes through the contract, and the request's
  shape in the unit tier. Not run against the real service:
  `PATCH …/pullrequests/{id}` with `status: 'completed'`, `lastMergeSourceCommit` and
  `completionOptions: { transitionWorkItems: false, deleteSourceBranch }`, including that the
  linked work item keeps its State, that a draft or a pull request whose policies are not met
  is refused and how, and how long the pull request reads as `active` before it is
  `completed`.
- **A Feature run's progress, cost so far and notifications** (story 681): pending. It makes
  no new call to Azure DevOps: the running total is appended to the comments the run already
  posts, and Retry and Start Plan start a phase through the intake's path for a tag. Checked
  with the real database, worker, API and fake gateway in the integration tier, the whole
  factory in the end-to-end tier, and the dashboard page in its component tests. Not run
  against the real services: the running total in a comment on a Feature in the sandbox repo,
  Retry and Start Plan pressed on a Feature's thread in a Slack app channel, the run-stopped,
  bug-triage-ready and pull-request-open notices in Slack and Teams, and the page in a browser (`npm run test:browser` could not run here). The live
  check is planned in the Feature run's check (story 683, below) and waits for the owner's go-ahead.
- **A stuck story in a Feature run** (story 677): pending. It makes no new call to Azure
  DevOps: the retries queue jobs as before, a park reads the Feature's children with their
  Predecessor links (story 674's call) and posts comments, and the notification goes through
  the notifier as a failure does. Checked with the real database, worker and fake gateway in
  the integration tier, and the notice's words and its webhook body in the unit and
  integration tiers. Not run against the real services: a Feature run that retries, stops at
  and parks stories on the sandbox repo, and the notice in a Slack app channel's Feature thread
  mentioning the Feature's owner. The live check is planned in the Feature run's check (story 683, below)
  and waits for the owner's go-ahead.
- **A work item's State and owner set by the factory** (story 671): pending. Checked against
  both fakes through the contract, in the unit tier, and with the real database, worker and
  audit log in the integration tier; the whole factory moves a New User Story to Active
  against the HTTP fake. Not run against the real service: `GET …/wit/workitemtypes/{type}`
  carrying the type's `states`, each with its `category`, in its workflow's order (the
  related work items' types are read with the same call, which has not run live either; the
  states and their categories were seen by hand on 4 December 2026 through another call,
  `…/workitemtypes/{type}/states`, and their order was not noted);
  `PATCH …/wit/workitems/{id}` of `System.State` on a User Story, a Bug and a Feature, with
  no `test` of the revision (the same patch moved a Plan to Approved in `plan-item`); the
  refusal of a State the type does not have, with its status and message, which the fakes
  take to be 400 and `TF401320`; and `PATCH` of `System.AssignedTo` with a sign-in name on a
  work item that exists, and with an empty value for nobody (a work item was created with
  its owner given that way in `work-item`). A first implement job on a New work item in Sigil
  Sandbox shows the read and the move; the live check for the rest is planned in the
  Feature run's check (story 683, below) and waits for the owner's go-ahead.
- **A Feature run's start** (story 672): pending. Checked against both fakes through the
  contract, in the unit tier (the decisions, and the gateway's requests), with the real
  database and the fake gateway in the integration tier, and through the whole factory
  against the HTTP fake: a tagged Feature is recorded, moved to Active, its children assigned
  and the tag answered. Not run against the real service: a Feature read with
  `$expand=relations` for its `System.LinkTypes.Hierarchy-Forward` links, and its children
  read with `POST …/wit/workitemsbatch` asking for `System.State` and `System.AssignedTo`
  beside the fields of a snapshot (the same two calls, with other fields, read a plan's
  work item and the tagged work items, and have run live); and, as for story 671, the
  `PATCH` of `System.State` on a Feature and of `System.AssignedTo` on a story that is
  assigned to someone else. The live check is planned in the Feature run's check (story 683, below) and
  waits for the owner's go-ahead.
- **Refine on a Feature** (story 673): pending. Checked against both fakes through the
  contract, in the unit tier (the decisions, the answers' parsing, the gateway's requests and
  the link), with the real database, the worker and the fake gateway in the integration tier,
  and through the whole factory against the HTTP fake: a Feature tagged `factory:refine` gets
  a job for itself and one for each open story, a comment on each story with a proposal, one
  comment on the Feature, and `factory:plan` then writes the proposals. Not run against the
  real service: `PATCH …/wit/workitems/{id}` with `test /rev` writing `System.Description`
  and `Microsoft.VSTS.Common.AcceptanceCriteria` on a User Story, each with
  `/multilineFieldsFormat/<field>` set to `Markdown` (the same patch without the test, for
  the Description alone, wrote a Plan in `plan-item`; a probe on 27 November 2026 wrote both
  fields as Markdown and read them back, not through this call), and its refusal when the
  revision has moved on; `Microsoft.VSTS.Common.AcceptanceCriteria` asked for in
  `POST …/wit/workitemsbatch` and read as a change in `…/workitems/{id}/updates`; what a
  write of the Acceptance Criteria answers on a type without the field; and the link
  `{organization}/{project}/_workitems?_a=query&wiql=…` opening a query that lists the
  stories, as a link in a Markdown comment with its `&` and its percent-encoded WIQL. The
  live check is planned in the Feature run's check (story 683, below) and waits for the owner's
  go-ahead.
- **Plan on a Feature** (story 674): pending. Checked against both fakes through the
  contract, in the unit tier (the Build order's parser, the plan job's section and its
  correction in the stage runner, the gateway's requests), and with the real database, the
  worker and the fake gateway in the integration tier: `factory:plan` on a Feature queues its
  plan job, the Plan is written under the Feature and the Feature waits, and moving the Plan
  to Approved keeps the Build order with the run and reaches implement's seam. Not run
  against the real service: `POST …/wit/workitemsbatch` with `$expand: relations` and no field
  list for a Feature's children, and the Predecessor and Successor links
  (`System.LinkTypes.Dependency-Reverse`, `-Forward`) in each child's relations as the
  factory reads them; and a Plan work item created, revised and approved under a work item of
  the type Feature (the same calls under a User Story are `plan-item`'s). The live check is
  planned in the Feature run's check (story 683, below) and waits for the owner's go-ahead.
- **A Feature run, live** (story 683): the `feature-run` area ran on 9 December 2026 with the
  token, all twelve passing, and as the app, where `feature-run-story-merge` failed: Azure
  DevOps **accepted** completing the story's pull request at the commit its branch had moved
  on from. The two runs after it showed why (bug 793): the completion was sent before Azure
  DevOps took the push into the pull request, and as the app it was answered `active` and
  never done; with the token it was refused; once the pull request read the push it was
  refused both ways. Both later runs passed all twelve. The factory now reads the branch
  itself before completing (see [Runs](#runs)). The entries above for stories 671 to 681 are
  not moved out of this list here: each is to be read against those runs. Two parts:
  - **The `feature-run` area of `npm run test:live`**, after `webhook`, twelve checks in
    `apps/server/src/live/azure-devops/feature-run.ts`, unit-tested for their order and what
    they create (`live/azure-devops.test.ts`) and run against nothing yet. On the target repo
    (the sandbox repo) they file the reference Feature (`apps/server/src/live/reference-feature/`:
    a Feature, three User Stories, the second with a Predecessor link to the first, and a Bug,
    written to the skill's templates, their titles marked with the run's ID), then:
    read the Feature's children with their links and Acceptance Criteria
    (`feature-run-children`); move a story to its first In Progress State, see a State the type
    does not have refused, and assign it to the credential's identity and back to nobody
    (`feature-run-state-and-owner`); write a story's Description and Acceptance Criteria as
    Markdown at its revision, read them back and in the history, and see a stale revision
    refused (`feature-run-story-text`); open the query link from a comment and list the stories
    by WIQL (`feature-run-query-link`); create a Plan under the Feature assigned to the
    credential's identity (to nobody as the app) and read its owner back, read its Build order
    against the Predecessor link (1, 3, 2) and approve it, where the process has a Plan type
    (`feature-run-plan`); make the Feature branch twice with the empty lease and read it with
    `git ls-remote`, and list the repo's refs under `heads/` to see whether a repo that already
    has a `Feature/` folder makes Azure Repos report the new branch as `Feature/{id}-…`: the
    factory looks the branch up by its exact name, and the completion guard wants a lower-case
    `feature/` (`feature-run-branch`); open a story's draft pull request into the Feature
    branch, see its completion refused as a draft, publish it twice, push a second commit and
    **complete it at the stale commit**: straight after the push, which must not merge it, and
    once the pull request reads the push, which must be refused (bug 793; the check fails if
    the service completes it, and the fakes and the contract are then to follow what it
    shows), then
    complete it at the head with `transitionWorkItems: false` and see the story keep its State
    (`feature-run-story-merge`); start the second story's workspace from the Feature branch and
    find the first story's file there (`feature-run-built-on-merged`); open the pull request
    from the Feature branch into the default branch, write its description again and read it
    back, and see the guard refuse to complete it (`feature-run-pull-request`); move a story, the
    Bug and the Feature to their type's Resolved State and then to Closed (`feature-run-states`,
    which names the category of each State it sets); and
    abandon that pull request and delete the Feature branch with a lease, a wrong commit refused
    first (`feature-run-branch-delete`). Everything is removed at the end. The chat area adds
    `chat-slack-feature-run-thread`: a run's notice posted in the Feature's thread of the Slack
    app channel.
  - **A whole run by hand on the sandbox repo**, once the area has passed: file the reference
    Feature, tag it `factory:refine`, then follow
    [Running a whole Feature](using-the-factory.md#running-a-whole-feature) to the completed
    pull request, with the dashboard and the Slack app channel open. What it shows that the
    checks do not: the jobs on the real agent, refine's comments and the written proposals, the
    Plan's Build order as the agent writes it, a story stuck and retried (if one is), the Bug
    triaged by itself and built once set to Active (the bug is written so that it can be fixed;
    whether the agent finds it is not known), the running total in the comments, the notices in
    Slack and Teams with Retry and Start Plan pressed there, and the Feature, its stories and
    the Bug closed by the completion. Record it under [Runs](#runs). A whole run was made on
    5 December 2026 on the Rust repo instead, before the area had run: it is the last row of
    [Whole jobs](#whole-jobs), which lists what it showed and what it did not.
- **A repo's environment for its jobs** (bug 656): that a variable the factory gives Claude
  Code through the Agent SDK's `env` reaches the commands the agent runs in its sandbox, as it
  reaches the setup and verification commands (checked in the integration tier), has not run
  live. The next implement job on the sandbox repo with a variable set, whose agent prints it,
  shows it.
- **How long the agent's shell commands may run** (bug 658): that Claude Code takes
  `BASH_DEFAULT_TIMEOUT_MS` and `BASH_MAX_TIMEOUT_MS` from the settings layer's `env`, that
  the Bash tool's description then gives the agent those limits, and that a command runs past
  10 minutes with a timeout of its own, has not run live. It was read from Claude Code's
  documentation of the two variables; the next implement job on a repo with a long build
  shows it.
- **The link from a new pull request to its work item** (bug 647): that `ensureOpen` reads
  the pull request's work items list, and that the link the `pull-request` check now compares
  with the one Azure DevOps made itself has the same address and name, has not run live. The
  link added when Azure DevOps leaves it out cannot be brought about on purpose: the address
  it writes is the one the check compares, and the call (`PATCH …/wit/workitems/{id}` with an
  `ArtifactLink`) was made by hand for story 293 on 4 December 2026.
- **The reference suite closing its work items** (bug 646): that `GET
  …/wit/workitemtypes/{type}/states` lists each state with its `category`, and that a story,
  a Bug and a Plan move to the first Completed state with `PATCH` of `System.State`, has not
  run; the next run of the suite does it. The states and their categories were seen in
  the test project's process by hand on 4 December 2026, when the leftovers of earlier runs were closed.
- **The repo named in a Bug's Repro Steps**: the field list with Repro Steps was seen to work
  on a Bug and a User Story by hand on 30 November 2026 (see
  [Work items and comments](#work-items-and-comments)). `bug-fields` as it now is, which
  reads the repo from a Bug's Repro Steps through `getWorkItem`, has not run; nor has the
  batch read of triggered and running items with the field in its list, or a trigger on
  such a Bug picked up by a live factory.

- **A repo renamed in Azure DevOps** (story 392): a project's rename was seen on 30 November
  2026 (see the runs above): its ID stayed the same, both installs followed it, and the old
  name is refused by the REST API and by git. A repo's rename has not been seen, nor whether
  an old link in a comment opens.
- **Mentioning a work item's owner in Slack**: `work-item-owner` passed live on 27 November
  2026 (see the runs above). `chat-slack-users-lookup` (`users.lookupByEmail` accepted with
  the app's scopes, and nobody found for an address no one has) has not run: the Slack tokens
  are stored only on the demo server. Not covered by any check: finding a real person by
  their address, whether Slack matches an address without regard to case (the fake assumes
  it does, and the factory sends it in lower case), and a mention notifying the person in a
  thread they do not follow.
- **A direct message to a work item's owner**: checked against the fake only. The checks
  `chat-slack-permalink` (`chat.getPermalink` linking a message in the Slack app channel) and
  `chat-slack-direct-message` (`chat.postMessage` given a user ID posting in the app's direct
  message with them, `--slack-dm <email>` naming who) have not run, for the same reason. Not
  covered by any check: what Slack does when the app's Messages tab is off.

- **Plans as work items** (story 151): the calls `plan-item` and `plan-task` make passed
  live (see [Work items and comments](#work-items-and-comments)). Not checked live:
  - a whole plan job writing a Plan, and a rerun superseding one;
  - an approval starting implement on the poll, or through a service-hook delivery;
  - `$expand=relations` listing the Plan among the children with its type from the batch
    read;
  - `closedBy` and `closedDate` on a completed or abandoned pull request;
  - the record export's read of them;
  - `create-plan-type` as it now is. Two things in it, that a state is refused with an
    `order` (VS403085) and that a new type starts with New, Active and Closed, come from a
    run against the test project's inherited Agile process.
- **Pull requests:** one opened ready for review (`isDraft: false`; no check opens one, on
  purpose, since it could notify reviewers and start a build policy); a completed pull
  request read as `completed` (completing one would merge into the repo); a group among the
  reviewers; a vote by someone other than the credential's owner; a repo policy that resets
  votes on a push; a required reviewer; how a reply, a resolved thread and the label look
  on the pull request's page; the watcher, automatic address and the final tags as whole
  behaviours; whether a pull request whose repo was deleted answers 404.
- **Merge conflicts** (story 235): the live check `merge-conflicts` passed on 26 November
  2026 with the token and as the service principal. It reads `mergeStatus` as `queued` first,
  then `conflicts`, with the target branch and source commit, and the conflicts list names the
  file. Still on the fakes only: what Azure DevOps reads after a push that resolves the
  conflict. Not checked live at all: a whole fix job that merges and resolves a conflict and
  pushes the merge, the watcher's conflict comment, tag and automatic fix, and a review's
  conflict finding.
- **A merge kept from before the target branch moved** (bug 754): the calls passed live on
  9 December 2026 (`merge-restart`, see [Pull requests](#pull-requests)). Checked against the
  fakes and the contract only: the fix stage restarting the merge and waiting for it, merging
  the target in and pushing for a run that built an earlier merge, and the watcher reading a
  target branch's head and restarting the merge, then telling and fixing the conflict on the
  next poll. Not seen live at all: a whole fix job or watcher poll doing so; how long the
  service takes to work out a large repo's merge against the fix's one-minute wait; and whether
  the service makes a new merge commit when a merge is restarted with neither branch moved,
  which would make a fix take a green run of the earlier merge commit for outdated and merge
  the target in (the decision is `outdatedBuild` in `stages/merge.ts`).
- **A story merged only at the commit reviewed** (bug 793): Azure DevOps was seen, as the app,
  to accept a completion sent before it took a push into the pull request, and not to do it
  (twice, 9 December 2026); with the token it refused the same completion both times, so
  whether a token can be accepted in that window is not known. The factory's own check, the
  story's branch read with `git ls-remote` before it completes, is checked in the integration
  tier and in the end-to-end tier against a local remote only: no whole Feature run has met a
  push between a story's review and its merge.
- **A reference name ending in `#`** (bug 755): `Custom.Ticket#` is accepted by the reference
  suite's check and sent as written, in the unit tier only. The test project has no such field,
  and making one would change its process, so no live run has read or written one.
- **Pipelines:** a pull request's run on the merge ref and `triggerInfo['pr.sourceSha']`
  (the sandbox repo's pipeline does not build pull requests); a run queued by hand on the merge
  ref; a run whose pull request is pushed to again while the review waits; `status` going
  from `notStarted` through `inProgress` to `completed` as the fake has it; thirty lookups
  in ten minutes against the service's rate limits; how long a run takes to be queued after
  a push; whether a particular third-party scanner records its findings as timeline issues;
  a whole review job that waits for the run once its agent has answered, and posts a failed
  run as a finding of its own.
- **The client's reading of an answer:** whether any call the factory makes for a value is
  ever answered with an empty 2xx, and whether a rejected credential can come back as an
  empty 200, which would now pass as success. A rejected token has only been seen as a 203
  with the sign-in page.
- **The service principal:** whether Entra accepts the signed assertion of a certificate as
  written (`x5t`, `RS256`, `nbf` a minute back, `exp` ten minutes on) is not recorded, since
  which kind of principal the run used is not recorded. Entra's answer to each failure
  (AADSTS700016, 90002, 900023, 7000215, 7000222, 700027, 700024) was taken from Microsoft's
  documentation and none has been provoked. Nor has what Azure DevOps answers a valid token
  for an app that is not in the organization.
- **A Bug's own fields:** a Bug in a process other than Agile, and an Issue in the Basic
  process, have not been read. No check asserts Priority; it was seen once, as a number.
- **Tags and names:** `factory:triage` and `factory:triaging` set on a work item; a
  tag with two hyphens (`factory:writing-release-notes`) set on a work
  item (the query that excludes it has run); git on the server accepting every author name `gitAuthorName` lets
  through (run against real git locally, not pushed to Azure DevOps under a custom name).
- **Release notes:** that a completed pull request leaves a commit beginning "Merged PR" and
  its number. Check it by hand the first time release notes run for a completed pull request.
- **Agents:** an agent given the heading for the factory's own comments in its task, and
  what it then writes. The shape of a failed shell command in a transcript ("Exit code 1" as
  the first line of a Bash tool's error) was taken from a live run's stored events; it is
  the agent SDK's wording, which a new version may change.
- **Claude and chat:** a Claude API key; Teams messages; a service-hook delivery
  arriving at the factory.
- **The Slack app** (story 95, part 1): nothing has run against Slack yet. Its live checks
  are `chat-slack` (a test message, which goes through the Slack app when the whole
  factory's Slack is a Slack app channel), `chat-slack-app-thread` (a first message about a
  work item starts a thread and the next is a reply in it, by the `thread_ts` Slack answers
  with) and `chat-slack-app-thread-gone` (after the thread's first message is deleted, the
  next message starts a new thread; this tests the assumption that Slack refuses a reply to
  a deleted message, which its documentation does not say). They are skipped without a
  stored Slack bot token and a Slack app channel, and delete what they posted. Not covered by
  any check: that a reply with `reply_broadcast` false stays out of the channel (on 27
  November 2026 the owner saw, while testing on the demo server, that replies with it true
  were shown in the channel, which is why the factory now sends false), links rendering in Slack, the
  rate limit's 429, and `chat:write.public` posting to a public channel the app was not
  added to. The credential's Test (`auth.test`) has not run either.
- **The Slack buttons** (story 95, part 2): nothing has run against Slack yet. Their live
  checks are `chat-slack-socket-mode` (with the app-level token, `apps.connections.open`
  gives a `wss://` address on slack.com, the factory's own Socket Mode client connects to it
  with Node's WebSocket and Slack says hello, naming in `connection_info.app_id` the same app
  `auth.test` and `bots.info` name for the bot token: the app a press is checked against),
  `chat-slack-update` (a message posted with a button is replaced by `chat.update`, as a press
  replaces it: Slack answers with blocks that have no `actions` block and the line in their
  place) and `chat-slack-users-info` (`users.info` on the bot token's own user, as a form,
  answers for it as a bot of the bot token's workspace, with `team_id` a string,
  `is_restricted` and `is_ultra_restricted` booleans, and `is_stranger` a boolean when given:
  the fields a press's membership of the workspace is judged by). The first is skipped without both tokens, the other two without
  the bot token (and the second without a Slack app channel). `users.info` is checked on the
  bot user only: it is the one user the factory can name without guessing, and a bot has no
  email, so the email a press is matched by (`users:read.email`, `is_email_confirmed`) is
  not checked by them. `chat.postEphemeral` is not called: a refusal goes through the press's
  `response_url`, which only a real press gives. The live checks run while the factory's own
  service may be connected too; Slack hands each press to one of an app's connections, so
  press nothing while they run. Not covered by any check, and to be done by hand once, as
  [Pressing the Slack buttons](#pressing-the-slack-buttons) says: a press arriving as a
  `block_actions` envelope as the fake shapes it, the acknowledgement within 3 seconds, a
  person's email and its confirmation, the `response_url` answer shown to the presser
  alone, the button's confirm dialog, `disconnect` and reconnecting, and the move of a Plan
  to Approved by the factory followed by implement's gate. No new Azure DevOps call was
  added: moving a Plan's state, reading its history and commenting on it are the calls
  `plan-item` checks.

- **The agent's thinking** (story 238): `claude-thinking-subscription-token` passed, and
  `claude-haiku-4-5` was seen to accept adaptive thinking (see above). Not seen at all: a whole
  job's transcript with thinking in it; how often a long stage thinks, and how long its
  summaries are; an API key; whether the SDK's `thinking` option wins over a repo's
  `alwaysThinkingEnabled: false` or `MAX_THINKING_TOKENS=0` without the settings layer; and a
  `redacted_thinking` block, whose shape is taken from the API's documentation.
- **The list of Claude models** (story 254): `claude-models-subscription-token` passed on
  27 November 2026 (see [Runs](#runs)); `claude-models-api-key` has not run, since no API key
  is stored. Not seen at all: what an API key is given; what the test answers for a model Claude
  does not offer (the factory takes the SDK's `model_not_found` for it, from its types, and
  then tries the default model); and how long the list takes from the installed service.
- **The agent's sandbox:** everything (see `claude-sandbox` above), and in particular under
  the systemd unit and with Ubuntu 24.04's AppArmor restriction on user namespaces; that the
  repo's own `.claude/settings.json` cannot widen it (its `allowedDomains`, `allowWrite`,
  hooks); that git in a worktree works with the clone read-only; a host given as
  `*.example.com`, and whether it matches `example.com` itself; Node's `fetch` through the
  proxy with `NODE_USE_ENV_PROXY=1`; and the wording of the errors the runner reads as the
  sandbox's (`startup_failure_reason` `sandbox_required_unavailable`, "Sandbox is required"
  in a command's result), which is taken from the SDK's types and Claude Code's docs.
- **What a repo's settings can still start:** seen by hand on 26 November 2026, on native
  Windows with Claude Code 2.1.330 and the subscription token, in an SDK session with
  `settingSources: ['project']`: a folder whose `.claude/settings.json` declared an
  `apiKeyHelper` and a `SessionStart` hook, each writing a file. Without the factory's
  settings layer (the control) both ran, outside any sandbox, and the run did not finish.
  With `agentSettings` for a stage that needs no sandbox (`disableAllHooks` and
  `repoSettingsOverrides`) the agent answered, and neither ran. So Claude Code accepts the
  overrides, an empty `apiKeyHelper` is taken for none, and a project helper does run in an
  SDK session when nothing stops it. Not seen: the pinned environment variables against a
  repo's `env`, `enabledPlugins`, and the overrides together with the sandbox on Linux or
  macOS, which `claude-sandbox` gives a real agent when it runs there
  ([internals.md](internals.md#settings-a-repo-still-brings)).
- **The sandbox around the repo's commands:** under the systemd unit (the unit's
  `RestrictNamespaces=`, `NoNewPrivileges=` and the like, as for the agent's sandbox), under
  WSL2, on macOS (Seatbelt, and the runtime's watch of macOS's log for what it refused), and
  with a real repo's build and tests: npm, pip and the rest reaching their registries through
  the proxy, git in the worktree, and tools that need a Unix socket, which the runtime's
  seccomp filter refuses on Linux.
- **The agent's deny rules:** a `Read(//…)` rule on Linux or macOS (it has run on Windows
  only). Not checked at all: an `Edit(//…)` rule, Grep and Glob over a denied folder, an
  Edit or Write into it, a path given in another case on Windows or macOS, a Bash command
  that names a denied path, and the repo's own `.claude/settings.json` allowing the path.
- **To look at, not to check:** how a status tag looks on a board card, and whether a
  team's own queries and rules that looked for `factory:running` were changed.
