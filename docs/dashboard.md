# The dashboard

The screens, who can sign in, what each role may do, and how sensitive changes and the audit log work.

## Dashboard

`apps/web`, a React app the server serves from `apps/web/dist`
(`apps/server/src/dashboard.ts`). Sign in with a dashboard account.

The top bar (the name, the screens, the factory's state, the theme and who is signed in)
stays in view however far a page scrolls. So do the picker of levels and the list of
sections on the Settings screen, under it.

Under the top bar, on every screen, a line says which release of the factory is running and
the short form of the commit it was built from, such as "Sigil Factory 1.2.0 · bb8b425"; a
checkout that has no install package shows the version alone. It is shown to everyone who is
signed in, viewers too, and not on the sign-in page. It reads `GET /api/version`, the same
version and commit the [record of a change](using-the-factory.md#the-record-of-a-change) names.

![The Jobs screen: today's counts and spend, the filters, and the jobs with their work items, stages and statuses](images/jobs.png)

| Screen | What it shows |
|---|---|
| Jobs | Today's counts and estimated spend, today being the day in the [factory's time zone](#time-zone); every job with its project and repo, filtered by status, stage, project, repo or search. A review the factory started by itself is marked "(automatic)". A review that [waits for its pull request's pipeline run](#a-review-that-waits-for-its-pipeline-run) reads "Waiting for the pipeline run" in place of "Running", and the Running card counts it under its worker slots, not in them: "1 more waits for its pipeline run". Each job names its work item by its type and number, such as "User Story #240 Add export" or "Bug #241" (see below). The [reference suite's jobs](#the-reference-suites-jobs) are left out unless **Show reference suite jobs** is on, and today's figures are real work's, with the suite's spend on a line of its own. A job of a [Feature run](using-the-factory.md#running-a-whole-feature) names its Feature in the **Feature run** column, linked to the run's page |
| Feature run | Reached from a job of the run, at `#/feature-runs/{project}/{id}`: the run's phase and state, the jobs it has run and their estimated cost so far, the Feature branch, the approved Plan (or the Plan [`factory:auto`](using-the-factory.md#factoryauto-on-a-feature) took as written, approved by nobody) and the Feature's pull request into the default branch once open, with the fix and address rounds `factory:auto` has started on it, the stories in the Build order with each one's State in Azure DevOps, where it stands in the run, its pull request and its jobs, the bugs the run fixes likewise, the undecided bugs with whether each was triaged, the parked stories with why, the Feature's own jobs, and whether a Plan taken back or a paused queue holds the next story. It changes nothing; see [A Feature run's progress and cost](using-the-factory.md#a-feature-runs-progress-and-cost) |
| Job | Its work item by type and number, such as "User Story #240", linked to Azure DevOps, and a **Reference suite** label linking to its run for a job of the [reference suite](#the-reference-suites-jobs); the transcript as it happens, with where the agent's commands ran (in the sandbox, with the hosts they could reach, or "Ran without a sandbox", which is marked beside the job's status too), turns against the turn limit the job runs with (for a queued job, the one in force for its repo) and cost against its limit, the peak memory and CPU time its own processes used ("Not measured" off Linux and for older jobs; see [Jobs at once](#jobs-at-once)), tokens, and the **Outputs** card: the branch, the pull request, and the work item, which reads "Comment posted" once the job has succeeded and links to the work item. For a plan job the card also has **Plan**, the plan's work item the job wrote or revised (such as "Plan #1053 (Draft)", with its state when written), linked to it, and **Superseded** when the job wrote a new plan and moved the approved one to Superseded; for an implement job, **Built from**, the plan and the revision it built from (such as "Plan #1053, revision 3, approved"), linked. A plan job whose plan is kept only in the work item's comment says **Plan**: "In the work item's comment", and a job with neither shows no such row; a job from before the factory kept the plan shows none either. For a job of a Feature run, a link to the run's page; Cancel and Retry (for a job of a Feature run that stopped, Retry resumes the run). While a review [waits for its pull request's pipeline run](#a-review-that-waits-for-its-pipeline-run), its status reads "Waiting for the pipeline run" and a line under the heading says which run, since when and until when at the latest. A failed or cancelled job has **Why it failed** (or **Why it stopped**): the opening of its message, up to its first blank line or code block, always shown, and the rest, most often the failed command's output, behind **Show the rest**, wrapped, in a box of its own height that scrolls. Who started it, or "Started automatically after implement" for an automatic review, with what it posts (only high-severity findings, those of medium severity or higher, or every finding, as [Reviews post findings from](using-the-factory.md#which-findings-a-review-posts) was set when it ran, or every finding when its repo was [safety-critical](using-the-factory.md#safety-critical-repos)); a review a person started says the same after their name, or "Started automatically: Ana Reviewer voted Waiting for author" for an [automatic address](using-the-factory.md#automatic-address), or "Started automatically: its pull request conflicts with the branch it merges into" for a [fix the factory started for a conflict](using-the-factory.md#conflicts-with-the-default-branch). For a [rerun with feedback](using-the-factory.md#revising-a-result-with-feedback), the Run panel has a **Rerun** line: how many comments the agent was given, and a link to the previous job of that stage while its record is kept. In the transcript, a shell command that ran and returned something other than 0 (a search that found nothing, a formatter's check that found a file to format) is a finished tool call with a plain note beside it, "exit code 1", and its output as for any call; only a call that could not be carried out (a command that was blocked, denied or timed out, an edit whose text was not found) is marked **Failed**. What the agent wrote, its answers and the summaries of its thinking, is shown as Markdown: headings, lists, bold and italic text, code, tables and links, with none of their marks. Nothing it wrote becomes markup: HTML in a message is shown as the text it is, and only `http` and `https` addresses become links, which open in a new tab. The factory's own lines (the sandbox, the start and end of a run, an error) are plain text. For a job whose stage had the [discovery tools](using-the-factory.md#what-a-stage-may-look-up-elsewhere), a plan's transcript lists the sources it pinned and those it could not, with why (**Sources pinned**, or **Sources not all pinned**), and an implement's or a review's lists the copies of them it was given and those it was not (**The plan's sources**, or **Sources not all copied**). Each of the agent's answers is headed with the turn it came in, counted as the job's turns are: one reply of the agent is one turn, though its text and each tool call it makes arrive as messages of their own, and the reply ends when the calls' results come back. Each summary of the agent's thinking is a **Thinking** line, folded like a tool's input and output until **Show** is pressed (and opened by **Expand all**), with its length in words; it sits just before the answer or tool call it led to, in the order they came, and is shown in muted italics, set off by a rule, in either theme. Thinking with no text (a job from before the factory asked for the summaries, or a model that shows none) shows no line at all. While the transcript has a Thinking line, **About: Thinking** beside its heading says what one is. **Holdout suite output**, for a job whose change failed its repo's [holdout suite](using-the-factory.md#holdout-suites): what the holdout commands printed, folded and read from the server only once **Show** is pressed, for operators and administrators; a viewer is told only they can read it. The job's error above it says only that the suite failed, its exit code and the failing scenarios. **What the agent was told**, folded until shown: the instructions and the task exactly as given, each with its SHA-256, or why the job has none. **Export work item record** and, with a pull request, **Export pull request record** save the [record of the change](using-the-factory.md#the-record-of-a-change) and show its SHA-256 |
| Work items | Every work item the factory has worked on, as a list or as a [board](#the-board-of-work-items) with a column for each stage; open one for its nine stages, each with its latest job and a Run button, and the full run history. The list words a status as the board does: a postponed job reads "Waiting to retry", and a review the factory started by itself is marked "Automatic". Each row's **Export** saves the [record of the work item](using-the-factory.md#the-record-of-a-change) |
| Analytics | Jobs, success rate and estimated spend over the last 7, 14 or 30 days (the three periods the screen offers, 14 to begin with), by day, stage, model and project; quality figures: rework rate, code jobs that passed, build fixes, cost per pull request. Every figure is real work's: the [reference suite's jobs](#the-reference-suites-jobs) are counted apart, as a line under the estimated spend ("Reference suite: $3.20, 6 jobs"), a series of their own on top of each day's bar, and a column of the table of days, each shown only in a period the suite ran in. The API behind it, `GET /api/analytics?days=`, accepts any whole number of days from 1 to 90. While the figures for a newly chosen period are on their way, the old ones stay on screen, dimmed, under a line that says whose they are. The days are those of the [factory's time zone](#time-zone), which the screen names, and the export holds the jobs created from the first of them |
| Health (Queue and health) | Whether the factory, poller and credential store are working; how many jobs run against how many may (**Factory**; a review that [waits for its pipeline run](#a-review-that-waits-for-its-pipeline-run) is not one of them, and its row of the queue says "Waiting 12m, with no worker slot"), and how many at once the machine is good for (**Capacity**, see [Jobs at once](#jobs-at-once)); which credentials are stored; today's spend against the daily cap, today being the day in the [factory's time zone](#time-zone); whether the versions in force are the ones the factory was [validated](#validation) with, and every run of the reference suite on the [Validation screen](#the-validation-screen); the [models Claude offers](#claude-models), and each stage's model it does not; where each project's [plans](#plans-as-work-items) go; whether the [Slack buttons](#slack-buttons) can be answered; the queue, with its pause and the [drain before a stop](#draining-before-a-stop); recent failures |
| Settings | Three columns: a picker of levels (the whole factory, each project, each repo), the sections of the chosen level, and the chosen section, with a search of the level's settings above them; see [The levels of the Settings screen](#the-levels-of-the-settings-screen). Turn projects and repos on or off, edit setup and verification commands, a repo's holdout suite, the environment its jobs run with and its warm-up, guidance for the agent (the three levels add up, see [Guidance per repo](using-the-factory.md#the-other-stages)), who may start jobs, spending limits, the pull request reviewer, whether a pull request is opened as a draft or ready for review, automatic review, and whether a repo is [safety-critical](using-the-factory.md#safety-critical-repos), the zone the factory counts its days in ([Time zone](#time-zone)), how long records are kept ([Retention](using-the-factory.md#retention)), the deployment's own name, logos and accent colour ([Branding](#branding)), refresh from Azure DevOps |
| Audit | Who did what through the dashboard, newest first. The entry of a run of the reference suite (`reference-suite.run`) links to the run on the [Validation screen](#the-validation-screen) |
| Users | Under Settings, for administrators: add people, set their role, reset a password, remove them |
| Credentials | Store, replace, test and delete the Azure DevOps token, the Azure DevOps service principal, the Azure DevOps reader that discovery reads with, the Claude subscription token, the Claude API key, and the Slack bot token and app-level token; expiry dates; which Azure DevOps credential the factory signs in with and which Claude credential jobs use |

![A job's page: its status, work item and repo, the transcript, and the run's stage, model, turns and cost](images/job.png)

![The Work items screen as a list: each work item's latest stage and status, its jobs and their cost, and Export](images/work-items.png)

![The Analytics screen: jobs, success rate and estimated spend over the chosen period, by day, stage, model and project, with the quality figures](images/analytics.png)

A work item is named by its type and its number wherever the dashboard shows one: on the
Jobs and Queue screens, a job's page, the Work items list and board, a work item's page and
the results of starting several at once ("User Story #240", "Bug #241", "Task #7"). The type
is the one the work item had when its job was queued. A job queued before the factory kept
types names it "Work item #240". Chat notifications name it the same way.

On the Credentials screen a value is write-only: it is typed into a masked field and never
sent back, and only its last four characters, the date it changed and an optional expiry
date are shown. Storing or deleting one asks for your password again, and wrong passwords
count towards the sign-in lockout. The screen also chooses which Claude credential jobs use: the subscription, the API key,
or whichever is stored (the subscription token first). With an explicit choice a job never
falls back to the other credential, because that would change who pays; if the chosen one
is missing the job fails and says so. The same choice is `npm run factory -- use-claude
<auto|subscription|api-key>`. A replaced value is used from the next request on, and
storing the first Azure DevOps token starts the factory without a restart. Test asks Azure
DevOps, Anthropic or Slack (`auth.test`, which names the bot user and the workspace) with
the stored value. The Slack bot token must be a bot token, `xoxb-…`; another kind of Slack
token is refused, and it is offered no expiry date, since it does not expire. The Slack
app-level token must be one, `xapp-…`, is offered no expiry date either, and is tested by
asking Slack for a Socket Mode address (`apps.connections.open`), which is not connected
to. Storing or deleting either Slack token opens or closes the connection the
[Slack buttons](#slack-buttons) answer over at once. See [the Slack
app](integrations.md#the-slack-app). A subscription token has no free check, so Test
runs the agent for one short turn with it (the cheapest model on the [list of Claude
models](#claude-models), no tools, a one-word answer), which uses one small request from the
subscription. Storing, replacing or deleting a Claude credential, or changing which one jobs
use, fetches the list of Claude models again at once. A credential is flagged in its last 14 days and once expired.

**Azure DevOps: a token or a service principal.** The card "The factory signs in to Azure
DevOps with" chooses between the personal access token (the default) and the service
principal. Azure DevOps shows everything the factory does under the name of whoever the
credential belongs to, so the factory never falls back from one to the other: if the chosen
one is not stored, the card says so in red and the factory cannot reach Azure DevOps. The
switch asks for the password again, is in the audit log as `credential.azure-devops-choice`,
and applies from the next request with no restart; the card of the credential in use is
marked **In use**. The same switch is `npm run factory -- use-azure-devops
<pat|service-principal>`.

The **Azure DevOps service principal** card holds the app the factory can sign in as
([setting it up](playbooks/setting-up.md#signing-in-as-a-service-principal)): its directory
(tenant) ID, its application (client) ID, and either a client secret or a certificate. They
are stored and replaced as one. The tenant and client IDs are not secret and are shown in
full, and a replacement starts from them; of a client secret only its last four characters
are shown, and of a certificate its SHA-1 thumbprint (as the Entra admin center shows it),
its subject and its end date. The secret field is masked. The certificate is pasted as PEM
text, the certificate and its private key together with their BEGIN and END lines; a key
protected by a passphrase is refused, since the credential store is what protects it. The
key is never shown again. A client secret's expiry cannot be read from the secret, so the
card takes the day it expires (optional) for the warning; a certificate's comes from the
certificate. **Test** asks Microsoft Entra for a token and lists the projects with it, and a
failure says which part is wrong.

The **Azure DevOps reader** card holds the second identity discovery reads other repos, work
items, wikis and pipeline runs with: a personal access token with only Code (Read), Work Items
(Read), Wiki (Read) and Build (Read), or a service principal in the Readers group of the projects it may read, stored and replaced as
one, either kind replacing the other. It shows its kind, whom Azure DevOps says it belongs to,
and the token's last four characters and expiry, or the service principal as its card above
does, with the same warning before it expires. Once it is stored, and when the service starts,
the factory checks whether it can write: a token by whether its scopes let it change work
items, code, pull request comments, wikis or builds, a service principal by whether it has a
write permission of Git repositories, area nodes or the project itself on any project it can
see (the rest is not checked; see [the internals](internals.md#the-reader-credential)). The
pill says **No write access found**, **Can write**, **Checking access** or **Access not known**;
one that can write is flagged in red, saying what it may do, and the same warning goes to the
service's log. It is used all the same. **Test** checks it again. The reader is never given
to an agent. The same is `npm run factory -- set-reader` (see [the admin
command](admin-command.md#the-reader-credential)).

### Draining before a stop

A drain lets the running jobs finish before a stop or an upgrade: no queued job starts,
polling and webhooks still queue work, and at its deadline the factory cancels what is still
running, as a stop does. The factory does not stop by itself; its next start ends the drain.
The admin command's [`drain`](admin-command.md#draining-before-a-stop) and the installers
start one too.

- **On every screen**, while a drain is in force, a line under the top bar says how many
  jobs are finishing and the deadline, in the factory's time zone: "Draining: 2 jobs
  finishing before a stop (deadline 05:12)". Its **About: The drain** button says who
  started it, when and why. Once no job is running it says "Drained: no job is running, and
  none starts before a stop", and once the deadline has passed, that what is still running
  is being cancelled. The top bar's status reads **Draining**, linked to the Queue and health
  screen.
- **On the Queue and health screen**, in the Queue card beside **Pause new jobs**, an
  administrator starts a drain with **Drain before a stop**, a deadline in minutes (30 to
  begin with, 1 to 240) and an optional reason, and ends one with **Call off the drain**,
  after which queued jobs start at once. While a drain is in force, each queued job's last
  column reads "Held for the drain, queued …". Operators and viewers see both buttons
  disabled with the reason, and not the boxes.
- Starting and calling off a drain are in the audit log, as "Started a drain before a stop"
  and "Called off the drain" by whoever did it, with the deadline and the reason; so are the
  jobs the factory cancelled at a deadline, and its ending of a drain when it starts.

### Plans as work items

The Health screen's **Plans as work items** card says, for each project that is switched
on, where its plans go and why: **In a Plan** (or the type the project's settings name) when
its process has the type, **In a Task** when it has not and plans fall back to a child Task,
approved by the tag, **Refused** when it has not and the fallback is off, and **Not known**
when its work item types could not be read, with Azure DevOps's reason. The factory checks
each project when it starts, and again when the screen is opened, at most every ten
minutes, or at once when a project has been switched on or off since the last check; the
card says how long ago. It has nothing to press: the type is set under Plans
and pull requests in General settings, and added to a process as the playbook
[Plans as work items](playbooks/plans.md) says. Before the first check it says "Not
checked yet", and with no project switched on, "No project is switched on."

### Slack buttons

The Health screen's **Slack buttons** card says whether the buttons on the factory's Slack
messages can be answered: **Connected** (since when), **Connecting**, **Reconnecting** with
why it last dropped, such as "the connection closed (1006)", or **Not set up**, naming what
is missing (the Slack app-level token, the bot token, a Slack app channel). What it is, a
connection the factory opens to Slack itself (Socket Mode), so that it needs no public
address, is behind its info button. It has nothing to press: the tokens are on the Credentials screen,
the channels under Notifications. See [Buttons](integrations.md#buttons).

### Validation

The Health screen's **Validation** card says whether the factory runs on what it was last
validated with. Validation is a run of the [reference suite](admin-command.md#the-reference-suite)
in which every case passed; the suite runs from the [Validation screen](#the-validation-screen)
or from the admin command on the factory's host, and the card has nothing to press. How to
run it and keep its report as evidence is in [Validating the factory](playbooks/validating.md).

- **Never validated**, while no run has passed. A run that did not pass is named under it,
  with when and by whom.
- Otherwise, when the factory was last validated, by whom, in which project and repo, and
  the SHA-256 of the run's report, as the run printed it. **Versions match** when
  everything in force is what that run validated; **Versions differ** names each
  difference: the factory's commit (its version, in a checkout, where there is no commit),
  the agent SDK, Claude Code, each stage's prompt version, and each stage's model at the
  level that chose it, for example "review runs on claude-sonnet-5-5 in Contoso Labs but was
  validated on claude-opus-5-5". A later run that did not pass is named, and leaves the
  validation as it was.
- The stages the validated run did not cover, with why: fix, which starts from a failed
  pipeline run, and a case the project's process could not run (a bug triage, where there is
  no Bug type).
- Every model in force that is not an exact version, validated or not, with why, as the
  [Settings screen](#the-levels-of-the-settings-screen) marks it.

It reads `GET /api/validation`, once a minute while it is shown. **All runs**, beside its
heading, opens the Validation screen.

### The Validation screen

`#/validation`, reached from the Validation card's **All runs** and kept with the Health
screen in the top bar. Anyone signed in may read it, viewers too. An administrator can run the
suite from it; everyone else sees **Show the plan** and **Cancel the run** held back, with why.

![The Validation screen: running the reference suite, and its runs](images/validation.png)

- **Run the suite**, while no run from the dashboard is going. **Repo for the suite** offers
  the repos the factory has switched on, in projects switched on; a repo kept off, such as
  the factory's own, is never offered, and the server refuses it too. **Minutes each case
  may take** is 60 to begin with, from 1 to 1440. **Fields for each story** and **Fields for
  each bug** set the fields your organization's process requires on the work items the suite
  creates, one a line as `Custom.Team=Platform`: the admin command's `--requirement-field` and
  `--bug-field` ([how](admin-command.md#the-reference-suite)). The plan names any field a type
  requires that is not given. **Show the plan** shows what the suite would
  do in that repo, as the admin command shows it without `--yes`: what it finds, what it
  would change and create, and what it may spend, with what is in the way in red: the
  plan's own problems (the factory is not running, the project has no story type, …), or a
  run already going here or from the admin command. **Start the run** starts it once the plan
  has nothing in the way, with the time limit and the fields the plan was made with: changing
  either drops the plan, to be shown again. It asks for your password again, since a run spends money on
  Claude and changes the repo. **Leave the pull requests open** is the command's `--keep`, which leaves the work items open
  too.
  One run goes at a time, for the whole factory.
- **Run from the dashboard**, while one goes: where, who started it and when, and everything
  it has said so far, as the admin command prints it, the latest 2,000 lines, read every 5
  seconds. **Cancel the run** stops the case under way and cancels its queued and running
  jobs, marks the cases after it **Not attempted**, and cleans up as any run does; it shows
  **Cancelling** until that is done. Once the run has ended the card stays, as **Last run
  from the dashboard**, with **Passed**, **Did not pass** or **Cancelled** and a link to the
  run's record, until the service restarts. A run from the dashboard keeps its report with
  the run: no file is written. It is recorded under the user who started it, as are the
  changes it makes to the repo's settings, and its start and cancel are in the audit log
  (`reference-suite.start`, `reference-suite.cancel`). When the service stops under a run,
  the run is cancelled and cleans up as far as there is time.

- **Every run**, newest first, from `reference_runs`: when it finished and how long it took,
  who ran it, the project and repo, **Passed** or **Failed** (and **Validated** for the run
  that holds the validated versions, the last that passed), the cases ("4 passed, 1 failed"),
  the estimated cost, the versions in short ("Factory 0.2.0 (f7a7d63), SDK 0.3.330, Claude
  Code 2.1.330", in full behind an Info button: the whole commit and each stage's model and
  prompt), and the start of the report's SHA-256, whose whole value **Copy** puts on the
  clipboard.
- **A run still going** is shown above them, "Running since …", from when it created its
  first work item until it records its report, with its jobs so far and what they cost. A run
  that stopped before it wrote its report (the admin command was stopped, or the service
  stopped under a run from the dashboard) stays there, and is shown as **Stopped** once none
  of its jobs is queued or running and nothing has happened in it for 20 minutes. Another run
  can start then, and not before.
- With no run at all it says so, and that the suite runs from here or with the admin command
  `reference-suite` ([Validating the factory](playbooks/validating.md)).

**A run's page**, `#/validation/<run id>`, opened from its row, shows it from its stored
report: the result, who ran it, when and for how long, its versions in full and the whole
SHA-256; then each case with **Passed**, **Failed**, **Not attempted** or **Not covered**, why
it did not pass, its work item (linked to the work item's page), its pull request (linked to
Azure DevOps) and its jobs (linked to their pages); each stage of a case with its result, its
job (or "(removed)" once the retention policy has removed it) and every check, each failed
one with its reason; then what no case covered, what changed since the run before, and what
the run left behind. **Download the report** saves the report as its JSON file held it,
`reference-suite-<run id>.json`. The file is rebuilt from the copy `reference_runs` keeps,
which gives back the same bytes, so it has the SHA-256 the run recorded; the server checks
each time, and if the bytes ever did not match the page would say so in red. A stored report
this version cannot read is said to be one, and can still be downloaded.

It reads `GET /api/validation/runs` (every 30 seconds while shown), `GET
/api/validation/runs/<id>` and `GET /api/validation/runs/<id>/report`, which is the file with
its SHA-256 in the `x-sigil-report-sha256` header. The run from the dashboard reads `GET
/api/validation/current` and sends `POST /api/validation/plan`, `POST /api/validation/start`
and `POST /api/validation/cancel`.

### The reference suite's jobs

The reference suite's jobs are real jobs, which the factory starts from the work items the
suite creates and tags. Each carries the run it is part of ([how a job gets its
run](internals.md#the-reference-suites-runs-and-jobs)), and the dashboard keeps them apart
from real work:

- **A Reference suite label**, linking to the run on the [Validation screen](#the-validation-screen),
  beside the job on the Jobs list, a job's page, the Queue, the Work items list, the board and
  a work item's page. The Board, Queue and Work items screens show the label but filter
  nothing out.
- **The Jobs list leaves them out** unless **Show reference suite jobs**, a switch in its
  filter bar, is on. The switch is kept in the address, `#/jobs?suite=shown`, so a link to the
  list with it on opens it on; the list's other filters are not kept in the address. The list
  is filtered on the server (`GET /api/jobs?suite=shown`).
- **Spend apart.** The Jobs screen's "today" cards count real work only, with "Reference
  suite: $0.84" under the estimated spend on a day the suite spent anything, and Analytics
  counts the suite apart (above). The **daily cost cap counts both**: the suite's jobs cost
  real money, and the Health screen's spend against the cap is everything.
- **Retention** keeps the jobs and transcripts of the run that holds the validated versions
  ([Retention](using-the-factory.md#retention)).

A job created before the factory kept runs on jobs carries none and stays an ordinary job.

### Claude models

The Health screen's **Claude models** card shows the list of models Claude last gave the
Claude credential jobs use, and what it says of the stages' models. What the card is for is
behind its info button; the card shows:

- **Not fetched yet**, with "Not fetched yet; the list built into the factory is used.",
  before the first fetch. Otherwise how many models the list holds, and "Fetched Today 11:00
  with the Claude subscription token." (or the Claude API key).
- How the last refresh ended, when it did not fetch the list. A refusal of the credential,
  or a list that could not be read, is a warning, named "The last refresh failed", such as
  "Last refresh Today 11:58: The Claude subscription token did not pass its test, so the
  list of models was kept as it was. Claude refused the subscription token. …". A refresh
  with no Claude credential to ask with is a plain line: "… No Claude credential has been
  stored yet, so the list of models was not fetched."
- **Models Claude does not offer**, warnings: each stage's model, at the level that chose
  it, that is not on the list, with what to choose instead, such as "Fix build runs on
  claude-sonnet-4-5 in Contoso Labs, which is not among the models Claude offers. Choose
  claude-sonnet-5-5 instead." The default model, when it is not on the list, is one warning
  naming the stages on it: "The default model, claude-opus-5-5, is not among the models
  Claude offers. Plan and Review run on it. It does not change by itself: set each stage's
  model for the whole factory, such as claude-opus-6."
- **Newer models on offer**, notes, not warnings: "Review runs on claude-opus-4-8 for the
  whole factory; claude-opus-5-5 is a newer Opus model on offer." A later dated snapshot of
  the same version does not count. Nothing is changed by itself: a model changes only when
  someone chooses it.
- The models on the list, folded until shown, each by its exact ID with its name.

**Refresh** asks Claude now: an operator's, disabled with the reason for a viewer. It tests
the credential with one short request first, and keeps the list as it was if the test fails.
Within 10 minutes of the last refresh it is refused, and the card says when to try again: "…
Try again in 6 minutes." The list is also fetched shortly after the service starts, once a
day, and whenever a Claude credential changes (see
[The list of Claude models](internals.md#the-list-of-claude-models)). The card reads
`GET /api/claude-models`, once a minute while it is shown.

### The board of work items

**List** and **Board** at the top of the Work items screen switch between two views of the
same work items. The board has a column for each of the nine stages, in order (Triage, Refine, Plan, Implement,
Review, Fix build, Address review, Add tests, Release notes), and a work
item is a card in the column of its latest job's stage. A card shows the work item's number
and title (a link to its page), its project and repo, the status of its latest job, how
many jobs it has had, their estimated cost and when it was last active; a review the
factory started by itself is marked "Automatic", and a postponed job reads "Waiting to
retry". Each column is headed with how many cards it holds, and an empty one says "No work
items". Nine columns are wider than most screens: the board scrolls sideways in its own
box, and the page does not.

![The Work items board: a column for each stage, with each work item a card in the column of its latest job](images/work-items-board.png)

- **Order in a column.** What needs a person comes first: failed, then succeeded (its
  result is waiting to be read). Then running, queued and cancelled. Within each, the most
  recently active is on top.
- **Filters.** Project, repo, and **Needs a person**, which keeps only the failed and the
  succeeded. The projects and repos offered are those the work items shown are in.
- **The address.** `#/work-items/board` is the board and `#/work-items/list` the list, so
  either can be shared. `#/work-items` alone opens the view chosen last time in that
  browser, and the list the first time.
- **The limit.** The screen loads the 100 most recently active work items, and the filters
  work on those. When the factory has worked on more, both views say so: "Only the 100
  most recently active of 240 work items are shown."

Cards cannot be dragged: moving one would mean starting a stage, which asks for the password, so that is done with Run on the work item's page, which the card links to.

### The levels of the Settings screen

Settings and guidance are written at three levels: the whole factory, a project, and a
repo. The General settings screen has three columns:

- **The picker of levels**, a tree: the whole factory first, and each project with its repos
  under it. Beside a project or a repo it says "off" when it is switched off, or else how
  many things it sets for itself, when it sets any: its own settings, its pieces of guidance
  and, for a repo, its lists of commands ("5 set").
- **The sections of the chosen level**, in this order: Overview, Access (who may start jobs),
  Guidance, Repos (a project only), Commands (a repo only), Models, Plans and pull requests,
  Safety (what a change may touch, the agent's sandbox, and the records kept, with the
  retention hold), Capacity (the whole factory only: [Jobs at once](#jobs-at-once)), Spending
  and Notifications (which events are sent, and where they go).
  The whole factory adds, below a line, Organization, Time zone, Retention and Branding. For
  a project or a repo, a section it sets anything in says how many ("1 set").
- **The chosen section.** With no section chosen, the level's Overview.

Below about 1100 pixels wide the sections are a wrapping row of tabs above the section, and
below about 760 the picker sits above them.

**The address.** Each level and each section has its own:
`#/settings/factory/<section>`, `#/settings/project/<project>/<section>` and
`#/settings/repo/<project>/<repo>/<section>`, each name URL-encoded
(`#/settings/repo/Contoso%20Labs/Sigil%20Docs/plans`). Without a section it is the level's
Overview. A setting's row can be named after its section, and the address opens it
(`…/plans/prOpenAs`): the search's results link that way. So a section can be linked to, a
reload stays on it, and the browser's back and forward buttons move between sections and
levels. The addresses from before sections, `#/settings`, `#/settings/<project>` and
`#/settings/<project>/<repo>`, still work. An address that names a project or a repo the
factory does not know shows the whole factory, and one that names a section the level does
not have shows its Overview, each with a line saying what was not found.

**One line per setting.** In Access, Models, Plans and pull requests, Safety, Capacity, Spending and
Notifications each setting is one line: its name, with an [info button](#explanations) for
what it does (its help from the settings registry); its value in words; where the value
comes from, "Default" (built in), "Factory", the project's name, or "Set here" in the accent
colour; and **Change**. Change opens the row's editor under the line and reads "Changing"
while it is open; only one row is open at a time, and **Close** or Change again closes it.
The editor is the row's choices as before: on a project or a repo it starts at "Same as …",
which shows what it inherits; the whole factory is the top level, with nothing above it, so
its editors offer only values. A choice is saved as soon as it is made; an amount, a number, a model
ID, a name and a list wait for their Save. Every change goes to `POST /api/settings/overrides`,
for the factory with no project. The rows are drawn from the settings registry, a setting's
section from its group, so a new entry shows a row with no change to the screen. A viewer or
an operator sees every value and where it comes from, and each Change disabled with the
reason on it; an address that opens a row does not open it for them.

| Section | What it holds |
|---|---|
| Overview, whole factory | The organization and **Refresh from Azure DevOps**, with any rename in Azure DevOps the last refresh could not follow yet (see [Renaming a project or a repo](using-the-factory.md#renaming-a-project-or-a-repo)); a table of every project (watched, repos switched on, guidance, own settings) |
| Overview, project or repo | For a repo Azure DevOps no longer lists, **Not in Azure DevOps** first, with when the factory found it missing and **Remove**, which asks before it removes the repo and goes to its project (see [Removing a repo that is gone from Azure DevOps](using-the-factory.md#removing-a-repo-that-is-gone-from-azure-devops)). The switch that makes the factory watch the project or work in the repo, under the names it had before it was renamed in Azure DevOps ("Formerly …"); **What this project (repo) sets for itself**, a line for each own setting with its value, what the level above would give ("Open pull requests ready for review (Contoso Labs: Open pull requests as drafts)"), a link to its section and **Reset**, which sends what choosing "Same as …" sends, and for guidance and commands a line with **Change**, which leads to their section; "Everything is the same as …" when it sets nothing. **In force here**: who may start jobs, the models, the daily cap and where it comes from, and how many events are sent. **Warnings**: a repo with no verification commands (for a project, each of its repos), a stage on a model that is not an exact version, and a checking stage on Implement's model under independent checking |
| Access | "Whose tags start a job" |
| Guidance | The guidance of the level; for a project or a repo, what the levels above say, read-only, above it |
| Repos | A project's table of repos (whether the factory may work there, setup commands, verification commands, guidance, own settings) |
| Commands | A repo's setup and verification commands, and its **Holdout suite**: its holdout commands and its holdout folder, each edited on its own (see [Holdout suites](using-the-factory.md#holdout-suites)), with what a holdout is behind **About: Holdout suite**. A repo with holdout commands and no folder is warned of there: its implement, fix, address and test jobs are refused until one is set. Its **Environment**: the variables every job in the repo is given, one `NAME=value` per line, with what they are for behind **About: Environment**; a variable the factory refuses is shown with the reason, and saving asks for the password again (see [A repo's environment](using-the-factory.md#the-other-stages)). Its **Warm-up**: its commands, key files, probe and cache paths, and its build commands and their output folders when it builds (see [Build output](using-the-factory.md#build-output)), edited and saved together, with what one is behind **About: Warm-up**; saving asks for the password again (see [Warm-ups](using-the-factory.md#warm-ups)). Below it, the **last warm-up**: queued, running, filled the cache or failed, when, at which key and commit, of which Feature branch for one filled from a Feature branch, and for one that failed, why, the hosts the sandbox refused and what it printed last. Then the repo's **caches**, newest first, each with its key, size and when it was filled, and for a Feature branch's, the branch whose run's jobs are given it, the newest of the default branch marked as the one new jobs are given, and **Remove the caches**, asked twice, for operators and administrators, with the password again: no job is given them again, a cache a running job uses goes when the job ends, and a fresh warm-up is looked for (see [Warm-ups](using-the-factory.md#warm-ups)). Operators and viewers see them all, and the edit buttons held back; a viewer sees the remove button held back too |
| Models | A line for each stage's model, then "Require exact model versions" and "Independent checking" |
| Plans and pull requests, Safety, Spending | The settings of those groups of the registry; Safety heads each of its three groups, and Spending its two: the spending limits, and the turn limit of each stage |
| Capacity | The whole factory only: "Jobs at once", with the recommendation for the machine under it; see [Jobs at once](#jobs-at-once) |
| Notifications | A line for each event, a credential's expiry among them for the whole factory, which only the factory sends; **Direct message to the work item's owner**, whether a result or a failure is also sent to the person it mentions in Slack ([One thread per work item](integrations.md#one-thread-per-work-item)); then **Where they are sent**: the factory's Slack and Teams channels, or a project's or a repo's own. Slack's is a webhook or a Slack app channel, chosen in its form; a Slack app channel is shown by its ID, and a warning says when no Slack bot token is stored to post to it with |
| Organization, Time zone, Retention, Branding | The whole factory's cards of those names |

- **A repo with no verification commands.** A repo that is switched on and has no
  verification commands is marked under Verification commands in its Commands section, in
  its Overview's warnings, in its project's table of repos and in its project's warnings:
  "No verification commands: the factory publishes without checking the result itself." A
  repo that is off is not marked. See
  [what the factory then says on the work item](using-the-factory.md#stages-and-workspaces).
- **The tables only show.** Nothing is edited in them. A project's or a repo's name in a
  table leads to its Overview, where it is changed.
- **Guidance from the levels above.** Guidance adds up, so above the guidance editor of a
  project or a repo the section shows, read-only, what the levels above already say: the text
  for every repository, and for a repo its project's too, piece by piece. Each is headed
  with where it comes from, as a link to the Guidance section of the level it is edited at.
- **Drafts.** Text typed and not saved is forgotten when another section or level is
  chosen. After a save the guidance editor stays open and says "Saved."
- **Who may start jobs, for the whole factory.** "Whose tags start a job" is **Only the
  people listed** or **Anyone in the organization**, saved as soon as it is chosen. The
  list of sign-in addresses is under it, one per line, saved with **Save list**; it is
  kept while anyone may, and applies again when only the people listed may. A project's or
  a repo's list replaces the factory's for it.
- **Models.** A model ID box suggests, as the browser offers a list under a box, the models
  Claude last listed for the factory's credential, by exact ID with the name Claude gives
  each ("claude-opus-5-5 Opus 5.5"), the newest of each family first; before the list has
  been fetched, the list built into the factory. Any other model ID can still be typed. The
  server sends them with the settings (`modelSuggestions`). Under the line of a stage whose model is not an exact version (an alias such as
  `sonnet`, `claude-sonnet-4-5` or an ID ending in `-latest`), a warning says so and why,
  whether the row is open or not. It is shown whether or not exact versions are required,
  and for a model the level inherits or the default model as much as for one it sets. The
  warning is of the model saved, not of one typed and not yet saved. See
  [Models](using-the-factory.md#models). While "Independent checking" is in force at a level,
  set there or inherited, Review and Add tests are each warned of when the model they run on
  there is the same as Implement's (a suffix in brackets such as `[1m]` left out): "Add tests
  runs on claude-sonnet-5-5 here, the same model as Implement. Independent checking is on, so
  a job of this stage is refused when that model wrote the change. Choose another model for
  it, such as claude-fable-5-2." With the switch off nothing is warned of. See
  [Independent checking](using-the-factory.md#independent-checking).
- **Finding a setting.** The box above the columns, "Find a setting: cost, model, sandbox,
  reviewer…", searches the chosen level's settings by name, and their help. While it holds
  text the section gives way to what it found: "2 settings at Contoso Labs match "cost"", each
  with the match marked, its value and where it comes from (or "help mentions …" when only
  its help does), and a link to its section that opens its row; and the sections whose name
  holds it. **Clear**, choosing a result, or choosing another section or level gives the
  section back.

### Jobs at once

How many jobs run at the same time, across every project and repo, is the setting **Jobs at
once** (`jobsAtOnce`), in the whole factory's Capacity section: a whole number from 1 to 32,
2 by default. Only the whole factory sets it, since it is about the machine the factory runs
on. Its row's editor is a box for the number with **Save**; a number out of range is refused
under the box before anything is sent. The worker reads the setting each time it looks at
the queue, and a change from the dashboard has it look at once, so a higher number starts
queued jobs straight away, without a restart. A lower number stops no job that is running:
no new one starts until fewer than the new number are running. The admin command's change
is read at the worker's next look, within its 5 seconds. The Queue screen's **Factory** card,
"1 of 2 worker slots busy", and the Jobs screen's Running card follow the number in force.
A review that [waits for its pull request's pipeline run](#a-review-that-waits-for-its-pipeline-run)
is none of the jobs at once, so both count it out.
Jobs at once share the Claude subscription's or the API key's usage limits, so a higher
number mostly reaches those limits sooner; its [info button](#explanations) says so.

![The Capacity section of Settings: jobs at once, and the most disk the warm caches may use](images/settings-capacity.png)

**The recommendation.** Under the row: "Recommended for this machine: up to 14, based on
starting assumptions", or "based on 37 recent jobs". Behind the row's info button, after its
help, are the figures it comes from: "8 CPUs and 16 GB available to the factory", a cgroup's
limits where they are lower than the host's ("24 CPUs on the host, limited to 4 CPUs"), what
each job is taken to need, what is kept for the factory and the system, and that the disk is
not counted. When the number
is above the recommendation, or the machine has too little even for one job, a warning under
the row says so, whether the row is open or not, and to every role. The Queue screen's
**Capacity** card shows the same: "Up to 14 jobs at once", what the machine has, the figures
behind its info button, and the warning, with **Change Jobs at once**, a link to the row, for
an administrator, and "An administrator can change Jobs at once in General settings." for a
viewer or an operator. How the server works it out is in
[internals](internals.md#jobs-at-once-and-the-machine).

### A review that waits for its pipeline run

A review whose agent has finished [waits for the pull request's pipeline run](using-the-factory.md#the-other-stages)
of the commit it reviewed before it posts. While it waits, the job is still running, and the
dashboard says what it is doing, as the server reports it (`waiting` in the job's view),
not as the transcript suggests:

- **The job's page.** Its status reads "Waiting for the pipeline run", and a line under the
  heading says for what, since when and until when at the latest: "Waiting for the pull
  request's pipeline run 20261206.4 to finish, before the review is posted. Waiting since
  Today 14:05, until Today 14:20 at the latest.", or, when no run of that commit has started yet,
  "Waiting for a pipeline run of the commit it reviewed to start on the pull request, …".
  Its [info button](#explanations) says why the review waits, that the job takes no worker
  slot meanwhile, which setting bounds the wait, and that **Cancel job** ends it at once with
  nothing posted.
- **The Jobs screen.** The job's status reads "Waiting for the pipeline run". The Running
  card counts the jobs that hold a worker slot, and the waiting ones on a line under it: "1
  more waits for its pipeline run".
- **Health.** The job stays in the queue's list, as "Waiting for the pipeline run", with
  "Waiting 12m, with no worker slot" in its last column. **Factory** counts the busy worker
  slots without it.
- **A Feature run's page.** The job's link reads "Waiting for the pipeline run".

The Work items screen and its board show the stage as running. The line and the wording go
when the wait ends, however it ends: the run finished, the longest wait was reached, the job
was cancelled or failed, or the service stopped.

### Explanations

What a card, a section or a setting is for is kept behind a round **i** button beside its
heading or name, so that the screens show values and controls first. The button is named
"About: <what it explains>", such as "About: Transcripts" or "About: Draft or ready pull
request". Hovering over it or giving it the focus shows the text in a small popover beside
it; a click or a tap keeps it open, and a second click, Escape or a click elsewhere closes
it. While it is shown the popover is the button's description, so a screen reader reads it
with the button. It stays inside the window's width. It is `Info` in `apps/web/src/ui.tsx`,
and `Titled` puts one beside a heading.

What has to be read to act stays on the page: current values ("Kept forever."), warnings,
refusals and errors, empty states, and what a change will do ("Removal is permanent…"). A
hint needed only while typing, such as "At least 7 days. Leave it empty to keep them
forever.", shows under its box while the box has the focus or holds text that is not saved.

The page
is served with a content security policy that allows only its own scripts and the font
host its stylesheet names. The theme follows the operating system unless Light or Dark is
chosen, and the choice is remembered in the browser. The colours of both themes are written
once, in the palette of `apps/web/src/colours.ts`: the build makes the stylesheet's colour
variables from it (a plugin in `apps/web/vite.config.ts`), and the Branding card's preview and
contrast check read the same palette. The layout and text helpers (`stack`, `between`, `full`,
`separator`, `alert` and the rest) are classes at the end of `apps/web/src/sf.css`, so screens
name what they mean instead of writing styles inline. The addresses of the screens and the
places of the top bar are one table, `apps/web/src/routes.ts`.

### Sensitive changes and the audit log

Changes that widen what the factory may do ask for your password again: switching a
project or repo on, changing who may start jobs, setting the organization URL, switching
the plan approval override off, switching child tasks on, switching automatic review on
(it makes the factory spend more), switching automatic address on (a vote on a pull
request then starts a job that changes code), switching automatic conflict fixing back on
(a conflict then starts a job that changes code), storing or deleting a credential, and
choosing the Claude credential or the Azure DevOps credential. For a
project or a repo, any change to those seven settings asks, either way. These are the same
whichever way the change is made. So does saving guidance, at any of its three levels, because it changes what
agents are told. So do the two changes that remove records for good: setting a retention period
and applying the retention policy. The dashboard opens a prompt, and the answer holds for that
session for five minutes. Wrong passwords count towards the sign-in lockout. Switching
things off, commands and limits do not ask, except a switch whose off widens what the factory
does, such as "Require exact model versions", "Independent checking" or "Safety-critical": switching it off for the whole factory asks, and
so does any change to it at a project or a repo. The column "Password asked again" in
[settings.md](settings.md) says which.

Saving guidance needs an administrator and the password. The audit log records a change to it with the
level (every repository, the project, or the repo) and which pieces were written, such as
`all, plan`, and never the text.

The factory's own actions in Azure DevOps are recorded too, under the name `factory`:
every change of tags, every comment on a work item, every branch pushed, every pull request
opened and every comment posted on one. They are recorded at the three places the factory
writes through, so nothing it changes there can bypass the log. A review the factory queues
by itself ([automatic review](using-the-factory.md#automatic-review)) is recorded the same
way, as "Queued an automatic review of" the work item. So are the label the factory puts on
a pull request it opens ("Labelled pull request"), an address job it queues after a reviewer's
vote ("Queued an address job after a vote, for" the work item, with whose vote it was), and
the final tag it sets when a pull request is completed or abandoned, which is one more
"Set the factory tags on". A work item's State that the factory sets is recorded as "Set the
State of" the work item, with the State, and an owner it sets as "Set the owner of" it
([A work item's State](using-the-factory.md#a-work-items-state)). A
[Feature branch](using-the-factory.md#the-feature-branch) the factory makes is one more
"Pushed a branch to", with the branch it was made from, and a pull request it completes is recorded as
"Completed pull request". The Audit screen filters by
text, by people or the factory, and by day, and exports what it shows as CSV. A job's page
has **Download record** (the job, its provenance and its whole transcript, as JSON), and
Analytics exports the period's job records as CSV, each job's peak memory and CPU time
included (empty where they were not measured). Cells that a spreadsheet would run as a
formula are made inert, and every export is itself recorded. Transcripts cannot be searched
yet.

Every action taken through the dashboard is recorded with the user and the time: sign-ins
and refused sign-ins, password confirmations, cancel and retry, every settings change, and
credentials stored or deleted (never their values). The Audit screen lists them. One thing
done outside the dashboard is recorded too: a rotation of the master key with the
[admin command](admin-command.md#rotating-the-master-key), under the name `admin-command`,
with the fingerprints of the old and new keys. So are a retention period set and the
policy applied with the admin command. Nothing else the admin command does is. The code
has no way to change an entry, and removes entries in one place only: the
[retention policy](using-the-factory.md#retention), when an administrator has set a period
for the audit log (at least 90 days). It removes them from the old end of the log, in
order, and first records how many it is removing and the days they covered. Someone with
access to the database file could still change or remove entries; the next section says
what would show it.

![The Audit screen: tamper evidence and its check, the search, and the entries, newest first](images/audit.png)

### Tamper evidence

Every audit entry carries a hash of its own content and of the entry before it, so the log
is a chain: changing, removing, inserting or reordering an entry breaks it at that point.
The factory checks the whole chain a minute after it starts and then once a day. The Audit
screen has a card that shows the result in one line, with **Check now** for any signed-in
user: "All 1,240 entries check out", or what is wrong and at which entry. A failed check is
also shown on the Health screen, as an alert at the top and on the Audit log card, is
written to the service log as an error, and is recorded in the audit log once.

What the chain proves, and what it does not:

- **It shows a casual or partial change.** An entry edited in the database, a row deleted
  from the middle, a row added by hand: the check names the first entry that does not fit.
- **It does not show a full rewrite.** The hashes are not secret. Someone who can write to
  the database can change an entry and then work out every hash after it again, and the
  chain checks out. The same person can remove the newest entries, or add an entry that
  looks like the factory's own. The chain alone cannot tell.
- **The export is what shows a full rewrite.** With an audit export folder set, the service
  writes the new entries to that folder once a day, with their hashes, and never changes a
  file it has written. Each check then also compares the database with everything in the
  folder: an entry that was exported and now has a different hash, or is gone without the
  retention policy having removed it, fails the check. This only protects the log if the
  folder is somewhere a person who can write to the database cannot also write: another
  disk, a network share, or a folder that a backup or sync agent copies off the machine.
  The factory cannot check that. Entries written since the last export are not covered
  until the next one.
- **Entries from before this existed were sealed after the fact.** On the first start of a
  version with the chain, the entries already there are chained in order, and one entry
  ("Started the hash chain of the audit log") records how many. Nothing vouches for what
  they said before that moment.

When the [retention policy](using-the-factory.md#retention) removes the oldest entries, the
entry that records the removal keeps the hash of the last one removed. The check accepts a
log that starts there and says so: "The log starts at entry 341; 340 earlier entries were
removed under the retention policy on 24 Nov 2026." Entries missing from the start with no
such record, or missing from the middle, fail the check. While an export folder is set,
the policy removes audit entries only once they have been exported; the Retention card
says how many are waiting.

The export folder is a path on the server, so it is set with the
[admin command](admin-command.md#audit-log-tamper-evidence) and not from the dashboard. The
card on the Audit screen shows where the log is exported, when it last was, and why the
last export failed if it did. A failed export never stops the service or the audit log.
Setting the folder, each export that wrote something, and a failed check are themselves
audit entries.

The Retention card on Settings sets how long transcripts, job records, webhook deliveries
and the audit log are kept, shows what each period would remove right now and when the
policy last ran, and has **Apply now**. It says when audit entries are waiting for the
[audit export](#tamper-evidence) before they can be removed. Setting a period and applying the policy both ask
for the password again and need an administrator. A job whose transcript has been removed
says so on its page, with the date, in place of the transcript.

### Time zone

Every day the factory counts is a day in one zone, the factory's time zone: the Jobs
screen's **Succeeded today**, **Failed today** and **Estimated spend today**, the
[daily cost cap](using-the-factory.md#limits), the Queue's **Spend today**, the days of
Analytics, and the days given to the jobs export and the Audit screen's filter. It is an
IANA name such as `America/New_York`. Until an administrator sets one the factory counts in
UTC, as it always did, so an upgrade changes nothing. Times of day (a job's start, an audit
entry) are still shown in each person's own zone.

The Time zone card on Settings, the whole factory's Time zone section, sets it. Administrators change
it; viewers and operators see the card with every control disabled and the reason on them.

- **The factory's time zone** is a box with a list of every zone the browser knows, UTC
  first; type part of a name to search it. **Save** (named "Save the factory's time zone")
  sends what is typed. A name that is not a zone is refused at once with the reason, before
  anything is sent; the server makes the same check. A name is stored with the case of its
  IANA name, so `america/new_york` is stored as `America/New_York`, and a name `Intl` knows
  by another under that one (`US/Eastern` as `America/New_York`). Node and Chrome still know
  a few zones by an older name (`Asia/Calcutta` for `Asia/Kolkata`, `Europe/Kiev` for
  `Europe/Kyiv`); the factory keeps and lists the current IANA name for those
  (`CURRENT_NAMES` in `packages/shared/src/time-zone.ts`).
- **Use my time zone (…)** sets the zone of the browser in use, in one click. It is
  disabled once that is the factory's zone.
- The card says which zone is in force ("Not set, so days are counted in UTC." while none is
  set), and the zone the server's own clock is set to, as a hint.
- Each change is written to the audit log as `settings.time-zone`, with the zone before
  (none, while it was not set) and after.

Where the factory's zone is not the viewer's own, the screens say which zone a day is in:
under the Jobs screen's cards and on the Queue's Spend today card, "Days in
America/New_York, the factory's time zone."; Analytics names the zone in its first line
always, and the viewer's too when it is another. While no zone is set, an administrator
whose browser is not in UTC sees instead, under the Jobs cards, "Today is counted in UTC,
not in your time zone (…)", with a link to Settings to set it; an operator or a viewer sees
only "Days in UTC". The daily cap's line in the Spending section names the zone too ("Most all
jobs may cost per day (America/New_York)").

How a day is found is in [internals.md](internals.md#the-factorys-days).

### Branding

The Branding card on Settings, the whole factory's Branding section, gives the deployment a name, a
logo, a logo for dark mode and an accent colour of its own, and a signature under the
comments the factory posts in Azure DevOps (what each is and where it shows:
[Branding](using-the-factory.md#branding)). Administrators change it; viewers and operators
see the card and its preview with every control disabled.

- **Factory name**, **Accent colour** (a colour control, and **Accent colour as hex** beside
  it for typing the six digits), **Logo file**, **Logo file for dark mode** and **Comment
  signature**. Each logo has a **Remove** button beside its file box ("Remove the logo",
  "Remove the logo for dark mode"), disabled while there is none. The name is also
  what the factory calls itself in Azure DevOps: in its comments, its pull request
  descriptions and its commits. The signature is one line of plain text of at most 200
  characters, added as the last line of every comment the factory posts on a work item or
  a pull request; a link or formatting typed into it is shown as typed.
- **Preview** shows the draft before anything is saved: the header's logo and name, a
  primary button and something selected, once on a light surface and once on a dark one.
  Each sample shows the logo its theme would: the light one the logo, the dark one the logo
  for dark mode, or the logo where there is none, so both can be seen before saving.
  The draft's colours are set on the two samples only, and a chosen logo is shown from the
  file itself, so nothing changes for anyone, the person typing included, until **Save**.
  Under the two samples is a **sample comment** as the factory would post it: two lines of
  a plan, the footer with the draft name, and the draft signature as its last line, or no
  such line while the box is empty.
- A colour whose contrast against the background is under 4.5:1 in the light or the dark
  theme gets a warning that says which theme and the ratio. It can still be saved.
- The contrast warning is about the accent colour only; nothing measures a logo, so look at
  each logo on its sample.
- A file that is not a PNG, JPEG or WebP image by its own first bytes, or is over 256 KB,
  is refused at once with the reason, which names the logo it was chosen for, before
  anything is sent. The server makes the same check.
- **Save** sends the logo first and then the logo for dark mode, each if one was chosen,
  and then the name, the colour and the signature if any of them changed. A refusal stops
  it there. The header, the tab's title and icon and the colours change at once, with no
  reload; the next comment the factory posts carries the new name and signature.
- **Remove** deletes that logo at once, without **Save** and without asking: it is one
  image, and can be chosen and saved again. Without the logo for dark mode the logo is shown
  in both themes; without the logo the built-in mark is shown where the logo would be.
- **Reset to Sigil Factory** asks first, in the card, and says that the signature is
  removed, that the stored logos are deleted and that it cannot be undone. It is disabled
  while nothing is set.

The card reads the settings (`GET /api/settings`), not the public branding, because the
signature is given only to someone who is signed in.

Light or dark is still each person's own choice, with System, Light and Dark in the header.
The status colours (succeeded, waiting, failed, idle) never change.

**Which logo is shown.** The header, the sign-in page and the first-run page show the logo
for dark mode wherever the dark theme is showing, and the logo otherwise: Dark chosen, or
System on a system that is dark, and it changes as soon as either does (`shownTheme` and
`useSystemDark` in `apps/web/src/ui.tsx`, the same rule the stylesheet's colours follow).
The browser tab's icon cannot follow the theme chosen on the page, since it is drawn on the
browser's own tab strip: with a logo for dark mode the page gives two icons, one with
`media="(prefers-color-scheme: dark)"` and one with `media="(prefers-color-scheme: light)"`,
and the browser takes the one for its own light or dark. Without one, a single icon as
before.

## Dashboard accounts

Everything under `/api` needs a signed-in user, except the deployment's name, colour and logos, which the sign-in page shows (`GET /api/branding`, `GET /api/branding/logo` and `GET /api/branding/dark-logo`); outside `/api` only `GET /healthz` is open. Signing in takes
a username, a password and a current six-digit code from an authenticator app.

**First run.** While no account exists, the server writes a one-time setup code to its log
at start-up and the dashboard opens on a setup screen. Entering the code there creates the
first account and shows a QR code for an authenticator app once (with the secret to type as a fallback). The code is kept only as a hash in
memory, stops working as soon as an account exists, and is replaced after five wrong
guesses. After signing in, the Jobs screen shows a checklist of what the factory still
needs: the organization URL (Settings), the Azure DevOps credential in use (a token or the
service principal) and a Claude credential (Credentials), who may start jobs, and a project and repo switched on (Settings). The
factory starts by itself once it has what it needs.

Accounts can also be managed from the terminal:

```sh
npm run factory -- add-user ana          # asks for a password, prints a QR code and the secret once
npm run factory -- reset-password ana
npm run factory -- remove-user ana
```

- Passwords are stored as scrypt hashes and must be at least 12 characters.
- Authenticator secrets are sealed with the master key, so sign-in needs the master key too.
- A code is accepted once. Five wrong sign-ins in a row lock the account for 15 minutes.
- A session lasts 12 hours and lives in an `HttpOnly`, `SameSite=Strict` cookie, marked
  `Secure` behind the HTTPS proxy. Only a hash of the session token is stored.
- A request that changes anything must carry the dashboard's own header, so another site
  cannot make it through a signed-in browser.

## Users and roles

More than one person can have a dashboard account. Each account has a role, and each role
includes the ones before it:

| Role | May |
|---|---|
| Viewer | See every screen except Users. Change nothing |
| Operator | Also start, cancel and retry jobs, start stages for work items, export the record of a change, pause the queue, refresh from Azure DevOps, refresh the list of Claude models and run credential tests |
| Administrator | Also change settings, credentials, notifications and accounts, and start or call off a [drain before a stop](#draining-before-a-stop) |

![The Users tab of Settings: each account with its role, Reset password, and the form to add a user](images/users.png)

The server enforces the role on every request, so the dashboard is never what stops
someone. A route that nobody has classified needs an administrator. Refused requests are
recorded in the audit log.

The server judges a request's path every way it can be read: as sent, with its
percent-escapes decoded, and as the pattern of the route that answers it. The strictest
answer wins. The router decodes before it matches, so until 26 November 2026 a viewer could
read the account list at `/api/%75sers`, which reaches the route for `/api/users` while the
check saw a path it did not know.

The dashboard shows each person what they may use, by the same rule the server applies
(`requiredRole` in `packages/shared/src/roles.ts`, which both import):

- **A control you may not use is shown, disabled.** It keeps its place, and its tooltip and
  its description for a screen reader are the words the server would have refused with:
  "Your account can only view. Ask an administrator to do this, or to make you an
  operator." or "Only an administrator can do this." So a viewer sees Pause new jobs, Run,
  Retry, Cancel job and Apply now, and why they are not theirs to press, instead of
  learning it from a refusal. An editor on Settings can still be read: its box shows what is
  set but cannot be typed into, with the same reason as its Save (the guidance, the list of
  people who may start jobs, the retention periods, the branding). A repo's commands are
  shown as text, and their Edit button, which leads only to a change, is disabled. On the
  Users screen, which only an administrator is shown, every control is offered by the same
  rule too.
- **A disabled control looks it.** Buttons, segmented controls, fields, lists, text boxes and
  switches that are disabled, by role or while a request is under way, are drawn in muted
  colours on a flat background, show a not-allowed cursor and do not change on hover. A
  selected one still shows that it is selected, so a viewer can read every setting. The
  colours are the `--off-bg`, `--off-ink` and `--off-line` tokens of the palette in
  `apps/web/src/colours.ts`, set for the light theme and for both ways of choosing the dark one.
- **Keyboard focus is shown.** The control the keyboard is on has an outline in the accent
  colour (`:focus-visible`, so a mouse click draws none); inside a segmented control it is
  drawn within the button.
- **A form that only collects what a refused request would carry is left out.** That is
  "Triage, refine or plan several work items at once" on Work items, for a viewer.
- **Reading is for everyone.** Check now on the Audit screen, the exports and Download
  record only read, so every signed-in user has them. The record of a change is the
  exception: it holds every transcript of a work item or pull request at once, so its
  exports are an operator's, and a viewer sees them disabled.
- The Settings and Credentials screens also say at the top, to anyone who is not an
  administrator, that they can see what is set there but not change it.

**How a screen sends a change.** Each card that changes something keeps its own request in
flight and its own refusal, with `useAction` from `apps/web/src/ui.tsx`. A control is made
with `action.to(path)`, which gives both the props that gate it by the rule above (through
`useGate`) and the request it posts, so the path a control is gated by is the path it posts
to. A refusal is shown in the card whose control was refused, not at the top of the page.
Cards that change one thing between them, such as the settings of one level or the accounts
on the Users screen, sit in an `ActionScope`: while a request of one of them is in flight,
all of them hold their controls, so one change is made at a time. A few controls do not go
through `useAction`, each for a reason: sign-in and first-run setup (nobody is signed in, so
there is no role to gate by), the password prompt (it answers a request already gated), Sign
out (open to every role), and Check now on the Audit screen, which only reads.

**How a screen reads.** What the dashboard reads is kept by path while a screen shows it
(`useResource` in `apps/web/src/resource.ts`): every card that reads one path shares one
request and one copy, so a change one card saves (the settings, which the Branding and Time
zone cards answer with too) is what every other card shows. A path is polled at the
shortest interval anything showing it asks for: the Jobs screen and the top bar's pill share
one poll of `/api/overview`. Nothing is polled while the browser tab is hidden, and what is
polled is read again as soon as the tab is shown. The search boxes of the Jobs and Audit
screens ask the server once the typing stops, not at every key.

Administrators manage accounts on the Users tab (under Settings): add a user with a role
and a first password, change a role, reset a password (which signs that person out
everywhere) and remove a user. Remove asks first, in the row, and says that it cannot be
undone. Adding a user shows a QR code for their authenticator app
once; give it to them, and tell them the password separately. Every change asks for the
administrator's password again. The last administrator cannot be removed or demoted, and
nobody can remove their own account. Accounts that existed before roles are administrators.

Dashboard accounts are separate from "Who may start jobs", which is about people tagging
work items in Azure DevOps.
