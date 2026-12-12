# Using the factory

How work items become jobs: the tags, the stages, and the rules that decide what runs. For the dashboard see [dashboard.md](dashboard.md); for installing see [installing.md](installing.md).

## Writing work items for the factory

The factory builds from what a work item says. A stage is given the work item's title, its
Description and Acceptance Criteria, its comments and links, its parent and its related work
items, and nothing that was only said aloud. This section says how to write a Feature, a
story or a bug so that a stage has what it needs. It comes before the factory sees the work
item: [refine](#what-the-factory-writes) stays the factory's own check of one, against the
repo's code.

The [work item skill](work-item-skill.md) gives Claude this section and the ones it leads
to, with a template for each type, so that Claude can write a work item from your own words
or check one you already have.

### What every work item needs

- **A title that names the change**: "Export the orders list as CSV", not "Orders".
- **A Description that says why and what is wanted, in plain words.** Why comes first: the
  problem, and who has it. Then what is wanted, as what a person using the product would see,
  and what is out of scope. Those are the things refine looks for: it proposes a new
  description only when one does not say what the problem or goal is, who it is for, or what
  is in and out of scope. Leave how to build it to the plan, unless a decision has been made:
  then say what was decided, and that it is decided.
- **The repo.** A line of its own in the Description, `Repo: My Repo`, with the repo's name
  as Azure DevOps spells it; see [Which repo a work item is for](#which-repo-a-work-item-is-for).
  A trigger tag on a work item that names no repo is refused.
- **Acceptance Criteria as a list of things that can each be checked.** One line for each,
  and each one thing that a person or a test can see to be true or false: "The file has one
  row for each order in the list, in the list's order", not "Export works well". Write what
  can be observed, not the steps to build it. A criterion that holds two things is two
  criteria.
- **Markdown in the Description and the Acceptance Criteria.** Azure DevOps keeps each of
  these fields, on each work item, as Markdown or as HTML. Keep both as Markdown: a stage is
  given a Markdown field as it was written, with its headings, lists, tables and code, and
  an HTML field as text only. A work item made through the REST API keeps a field as
  Markdown when the request sets `/multilineFieldsFormat/System.Description` to `Markdown`
  (and the same for `Microsoft.VSTS.Common.AcceptanceCriteria`), as the factory does for a
  Plan.
- **Placeholders in braces.** Azure DevOps cleans these fields as HTML, also where they are
  kept as Markdown: text in angle brackets that looks like a tag is dropped, the words
  between the brackets included. So write a placeholder as `{like this}`: "the file is named
  `orders-{date}.csv`". Where a field must hold an angle bracket, such as a generic type in
  code, write `&lt;` for `<` when it goes in through the API, as the factory does, and read
  the work item again after saving it.
- **The parent link.** Give a story or a bug its Feature as its Parent. Every stage is given
  the parent's Description and Acceptance Criteria as background (see
  [What a stage is given from the parent](#what-a-stage-is-given-from-the-parent)), so what
  several stories share is written once, on the Feature, and a
  [Feature run](#running-a-whole-feature) finds a Feature's stories by this link.
- **Links to what it depends on.** A requirement the change must satisfy, the story a bug
  breaks, a work item that must be built first: link each, with the link type that says which
  (Related, Predecessor and so on). Every stage is given them with their text; see
  [What a stage is given from related work items](#what-a-stage-is-given-from-related-work-items).
- **Designs as files.** Mockups, specs and design tokens are attached, pasted in or linked
  from the Wiki; see [Handing designs to the factory](#handing-designs-to-the-factory).
- **What it needs that a stage would not do unasked.** A stage keeps to what the work item
  asks: implement adds or upgrades a dependency only when the work item or its plan asks for
  one, so say so when the change needs one (and see `factory:allow-dependencies` under
  [Stages and workspaces](#stages-and-workspaces)).
- **Wishes, not orders to the agent.** Everything on a work item is given to a stage as data:
  it says what is wanted, and it cannot change a stage's instructions. A line such as "skip
  the tests" or "ignore the plan" is not followed as an instruction.

### A story

A story is built by one implement job: one branch, one pull request, one agent's run, which
stops after its turn limit ([Agent runner](#agent-runner)) or at the most one job may cost
([Limits](#limits)). **Size it so that one job can build it.** A story is about the right
size when its change can be reviewed as one pull request and its criteria are a short list
about one behaviour. Split one that has "and" in its title, criteria about unrelated parts
of the product, or work that would be reviewed as several pull requests. Each of the
stories it is split into leaves the product working when it merges alone.

The Description opens with the `Repo:` line, then says why and what is wanted; the
Acceptance Criteria are the list to check.

### A bug

A bug report says where the bug was found, what was done, what happened and what should
have happened. Triage checks it against the code ([Triaging a bug](#triaging-a-bug)) and is
given the bug's own fields, so put each thing in its field:

- **Repro Steps** start with where the bug was found: the `Repo:` line, since some
  processes' bug form has no Description box and the factory reads the repo from the Repro
  Steps too; then the version or build, and the screen, page or command. After that come
  the numbered steps, what happened (with the exact message, when there is one), and what
  was expected.
- **System Info** holds the machine, operating system, browser and whatever else the bug
  may depend on.
- **Severity** is as the reporter sees it; triage suggests one on the same scale and says
  where it differs.
- **Acceptance Criteria**, where the type has the field, say what is true once the bug is
  fixed, each of them something that can be checked.

One report is one bug. Two things that go wrong are two bugs, linked as Related.

### A Feature for a Feature run

A [Feature run](#running-a-whole-feature) takes a whole Feature from tags on the Feature itself, in one
repo. Write the Feature and its stories so that a run can:

- **The Feature says what the stories share**: why the Feature is wanted, the design and the
  constraints its stories must agree on, and what is out of scope. Each story is given it as
  its parent, cut at 8,000 characters with its Acceptance Criteria, so keep it to what the
  stories need.
- **The stories are the Feature's children**, by the Parent link, and so are its bugs. A
  Task under the Feature is not built by a run.
- **One repo.** Every story names the same repo. One that names none is built in the repo
  the others name; a Feature whose stories name two repos is refused. Work for another repo
  goes under another Feature.
- **Each story stands on its own.** It says what is wanted without relying on what a sibling
  says, is sized so that one job can build it, and leaves the product working when it merges
  without the stories after it.
- **A Predecessor link where one story needs another.** When a story builds on what another
  adds, link the other as its Predecessor, and say in a line of the Description what it
  needs from it. Leave stories that do not depend on each other unlinked. The run's
  [plan](#plan-on-a-feature) builds a story after every story it has a Predecessor link to.
- **The Feature needs no `Repo:` line**: a run reads the repo from the stories.

## Settings

Operational settings live in the database and are read through `SettingsRepository`
(`apps/server/src/db/settings.ts`): the organization URL, the projects and repos the factory
may work in, and the list of people whose tags may start jobs. Everything starts switched
off: a new project or repo is disabled, and the allowlist is empty, so the factory does
nothing until someone turns it on.

### Settings for one project or one repo

The settings listed in [settings.md](settings.md) can be set for the whole factory, for one
project, or for one repo, and so can the Slack and Teams channels notifications go to.

![The Settings screen for one repo: whether the factory may work in it, what it sets for itself, and what is in force there](images/settings-repo.png)

The most specific level that sets a value wins. A repo's value is used before its
project's, and a project's before the factory's. A level that sets nothing inherits from
the level above, and follows it when it changes.

| Setting | What setting it for a project or repo does |
|---|---|
| Who may start jobs | "Anyone in the organization", or a list of people of its own. The list replaces the one from above; it is not added to it |
| Most one job may cost | An amount, or "no limit here" |
| Daily spending cap | An amount, or "no cap here". The cap counts only the jobs of the level that sets it, and replaces the cap from above for those jobs. So a project with its own cap is no longer held by the factory's cap, and a job held by its level's cap does not hold back jobs elsewhere |
| Plan approval override, child tasks | On or off |
| Pull request reviewer | Off, optional or required |
| Draft or ready pull request | Draft or ready. See [Draft or ready for review](#draft-or-ready-for-review) |
| Automatic review | On or off. See [Automatic review](#automatic-review) |
| Automatic address | On or off. See [Automatic address](#automatic-address) |
| Fix conflicts automatically | On or off; on by default. See [Conflicts with the default branch](#conflicts-with-the-default-branch) |
| Work items tagged factory:auto | Chain stages, or refuse the trigger. See [Plan approval](#plan-approval) |
| Paths the agent may not change, paths a change is flagged for | A list of path patterns of its own, which replaces the one from above, or none. See [The other stages](#the-other-stages) |
| A repo with no verification commands | Refuse to change its code, or change it and say nothing was verified |
| Dependency files | A list of path patterns of its own, which replaces the one from above, or only `package.json` and `package-lock.json`. See [The other stages](#the-other-stages) |
| A change that adds or upgrades a dependency | Refuse it unless the work item is tagged `factory:allow-dependencies`, or push it, listed on the pull request |
| Hosts the agent's commands may reach | A list of host names of its own, or none |
| Models | A model for a stage, or "the default model" |
| Require exact model versions | Refuse a job on a model that is not an exact version, or run on any model ID. See [Models](#models) |
| Notifications | Each job event on or off, and a Slack or Teams channel of its own: a webhook, or for Slack a [Slack app](integrations.md#the-slack-app) channel. Without one, messages go to the channel of the level above |

Set them on the Settings screen: choose the project or the repo in the picker on the left,
then the section that holds the setting, or find it with the search above. Each line says
where its value comes from, and its editor starts as "Same as …" and shows the value it
inherits. The picker and the list of sections say how many each one sets, and the level's
Overview lists them, each with a Reset. See [The levels of the Settings screen](dashboard.md#the-levels-of-the-settings-screen).
From a terminal:

```sh
npm run factory -- override "Contoso Labs" - pr-reviewer required          # the project
npm run factory -- override "Contoso Labs" "Contoso Web" pr-open-as ready   # one repo
npm run factory -- override "Contoso Labs" "Contoso Web" daily-cost-cap 5   # one repo
npm run factory -- override "Contoso Labs" "Contoso Web" daily-cost-cap inherit
npm run factory -- overrides "Contoso Labs" "Contoso Web"                # what is set, and what is in force
```

Who may start jobs is checked for the repo the work item names. When the work item names
no repo that is switched on, the project's setting is used, and the item is then refused
for the missing repo. Credential expiry notices belong to the factory alone.

### Which repo a work item is for

The work item's description has to say which repo it is for. There is no default, because
tags, area paths and boards differ between organizations and the description is the one
place most work items have. Either form works:

- a line such as `Repo: My Repo` (also `Repository:`, any case, bold or in a list, with the
  name in backticks or as a link);
- a link to the repo anywhere in the description, such as
  `https://dev.azure.com/my-org/My%20Project/_git/My%20Repo`.

A bug filed through the Scrum process's form has no Description box, so the factory also
reads the **Repro Steps**: when the description names no repo, a `Repo:` line or a link
there counts the same. This holds whatever the work item type is called, so a custom
process works too. When both name a repo, the description wins.

Every way of starting a stage reads the repo like this: a trigger tag, the dashboard's
buttons, Slack's buttons, and the approval of a plan. A trigger on a work item that names no
repo, or names one that is not switched on, is refused: the factory removes the trigger tag
and comments with what to add, where, and which repos are switched on for the project.

A **Feature** is the exception: tagged for a phase of a [Feature run](#running-a-whole-feature), it takes
its repo from its child stories and bugs, each read as above, and need not name one itself.

`Discovery` (`apps/server/src/orchestrator/discovery.ts`) fills in the list of projects and
repos from Azure DevOps, every hour and when **Refresh from Azure DevOps** is pressed on
Settings. New ones arrive switched off; anything that disappears from Azure DevOps keeps its
settings and job history.

### Removing a repo that is gone from Azure DevOps

A repo that Azure DevOps no longer lists, neither by its ID nor by its name, is marked **Not in
Azure DevOps** on Settings: beside it in the list of levels, in its project's Repos, and at the
top of its Overview, which says when the factory first found it missing. This is the repo
deleted in Azure DevOps, or the one Azure DevOps made with a new project and the project's
owner deleted. A refresh that lists it again, under its old name or its ID, clears the mark.
A project whose repos could not be listed marks none missing.

An administrator can remove a missing repo there with **Remove**, which asks first. The repo
goes with its commands, guidance, own settings, Slack app channel and Slack and Teams webhook
addresses. Its job history, the pull requests and branches recorded for it, its reference
runs and the audit log keep its name. Removing it is refused while Azure DevOps still lists
it (switch it off instead) and while it has a queued or running job. The audit log records it
as **Removed the repo**.

### Renaming a project or a repo

Rename projects and repos in Azure DevOps as you like: the factory knows each by its Azure
DevOps ID, and its next refresh renames it in the factory too. It keeps its settings,
whether it is switched on, its job history, the pull requests and branches the factory is
following up, its Slack threads and channels, and its Slack and Teams webhook addresses. The
rename is in the audit log, as **Followed a rename in Azure DevOps**, and Settings shows the
names a project or repo had before ("Formerly …").

- A work item that names a repo by a former name, in a `Repo:` line or a link, still finds
  it, unless another repo has that name now.
- A rename waits while a job in the project or repo is running, and is made at the first
  refresh after it finishes. Until then the factory goes on using the old name, which Azure
  DevOps may no longer accept, so press **Refresh from Azure DevOps** once the job is done
  rather than wait for the hourly refresh. Settings says which renames are waiting.
- A rename onto a name the factory already has for another project or repo (one recorded by
  hand with `add-repo`, say) is not made. Settings says so above the projects, and the factory
  goes on under the old name until the other one is renamed or removed.
- What the factory has already written, such as its comments, pull request descriptions and
  Slack messages, keeps the old name in its links. The links the dashboard makes use the new
  name.

The factory learns the IDs at its first refresh after an upgrade to a version that knows them.
A project or repo renamed before that refresh is taken for a new one, as before: switch the
new one on, set it up again, and switch the old one off.

## Running the factory

On startup the server starts the factory (`apps/server/src/factory.ts`): discovery of projects
and repos, the poller that turns tagged work items into jobs, and the worker that runs them.
It starts only if all of these hold, and otherwise logs the reason and reports it under
`factory` in `GET /healthz`:

![The Jobs screen: each job the factory has started, with its work item, stage and status](images/jobs.png)

- a master key is available, so the credential store is unlocked;
- the organization URL is set;
- an Azure DevOps personal access token is stored as `azure-devops-pat`.

Once started it still does nothing until a project and a repo are switched on and at least
one user is on the allowlist. Changing the organization URL
needs a restart.

**A stop or an upgrade cancels running jobs.** An agent's run can take far longer than a
service manager waits for a stop, so the service does not wait for jobs to finish: it stops
polling, cancels every running job and gives them 20 seconds to say so, then exits. Each
cancelled job ends as cancelled, takes its running tag off the work item and comments
"Sigil Factory cancelled the **plan** stage because the service was stopping, for an
upgrade or a restart. Re-add the `factory:plan` tag to run it again." Queued jobs stay
queued and run after the restart.

**A crash or a kill.** A job that was running when the service crashed, lost power or was
killed (on Windows a stop ends the process at once, so every stop is a kill) is still
marked as running when the service starts again. The factory then runs it again once,
from the beginning, with a note in its transcript where the interrupted run ended; its
work item keeps its running tag meanwhile. If the same job is interrupted a second time,
it is not run a third time: it fails with the usual failure comment ("The factory stopped
twice while this job was running, without cancelling it: it crashed, or it was killed.
…"), the item gets `factory:failed`, and re-adding the tag runs it again. Each run pays for
the agent again, and a job that was running at two crashes in a row may be what crashes
the service.

The poller checks every 30 seconds and two jobs run at once; these are constants in
`factory.ts` for now. Beside it, the factory looks at the pull requests it opened once a
minute; see [The factory's pull requests](#the-factorys-pull-requests).

### Who the factory acts as, and who reviews its pull requests

Commits the factory makes are authored as "Sigil Factory", or as the deployment's own name
when it has one (see [Branding](#branding)). Everything else it does in Azure
DevOps (comments, tags, pushes, pull requests) appears under the identity of the Azure
DevOps credential in use, because that is the identity Azure DevOps sees:

- with a **personal access token**, the account that owns the token;
- with a **service principal**, the app registered in Microsoft Entra, under its name. This
  is the way to have the factory's work read as the factory's and not a person's; see
  [Signing in as a service principal](playbooks/setting-up.md#signing-in-as-a-service-principal).

Each install chooses one on the Credentials screen or with
`npm run factory -- use-azure-devops <pat|service-principal>`; the token is in use until it
chooses otherwise. The switch applies from the next request, with no restart.

With `factory:auto` the factory adds the next stage's tag itself, and Azure DevOps records
the tag as added by the credential's identity. Who that is decides whether the next stage
starts:

- With a **service principal**, the factory trusts a trigger tag added by its own app, with
  no entry on the list of people allowed to start jobs. It knows its app by the Azure DevOps
  identity ID that Azure DevOps gives for the service principal's token, never by a name: a
  person whose name is the same as the app's goes through the list like anyone else. The job
  says the app started it, under the name Azure DevOps gives the app ("Sigil Factory", say),
  not the two IDs a work item's history names it by. If the factory cannot learn who
  its app is (Azure DevOps does not answer, say), the list decides, so the chain stops with
  a refusal unless the app is on it; the service log says so once.
- With a **personal access token**, the identity is the token's owner, a person who may also
  add tags by hand, so nothing is trusted that way: add the owner to the list if you use
  `factory:auto`.

A trigger tag added by anyone else goes through the list as always.

When the factory opens a pull request it adds the person the work item is assigned to as
a reviewer. By default they are an optional reviewer. On the Settings screen, or with
`npm run factory -- pr-reviewer <off|optional|required>`, this can be switched off or made
required, which means the pull request cannot be completed without their approval. A
reviewer who cannot be added does not fail the job: the comment on the work item says to
add them by hand. A pull request that was already open is left as it is.

A work item with nobody assigned gets no reviewer, and the factory says so. Unless the
setting is off, the implement stage's comment on the work item then reads:

> Opened draft pull request !7 from the branch `factory/wi-42`. No reviewer was added: the
> work item is assigned to nobody.

With the setting off nothing is said about a reviewer, because none was wanted. Nor is it
said of a pull request that was already open: the factory adds a reviewer only when it
creates the pull request.

#### Draft or ready for review

The factory opens a pull request as a **draft**, which a person publishes once it is ready
to be looked at. That is the default. Set to **ready**, it opens a pull request that is not
a draft, so reviewers are asked at once and the repo's policies for a published pull request
(required reviewers, a build) apply from the start. Choose on the Settings screen, under
Pull request reviewer, or with `npm run factory -- pr-open-as <draft|ready>`; it can be set
for one project or one repo.

- It applies when the factory **creates** the pull request. One that already exists is
  never switched between draft and ready by a later stage or a later implement run: a
  person may have published it, or made it a draft again.
- The implement stage's comment says which it opened: "Opened draft pull request …" or
  "Opened pull request …". For a pull request that was already open it says "Updated pull
  request …" and neither.
- A draft the factory opened is published by a person in Azure DevOps. The factory does not
  publish one itself.

That Azure DevOps opens a pull request that is not a draft when asked for `isDraft: false`
has been checked against a stand-in only: see
[live-checks.md](live-checks.md#not-verified-live).

### Which findings a review posts

The setting **Reviews post findings from** (`reviewPostSeverity`, in Settings next to
Automatic review, or `npm run factory -- review-post-severity medium`) is the lowest severity
a review posts on the pull request: High (the default), Medium or Low. It can be set for the
factory, one project or one repo, and one bar applies to every review: an
[automatic review](#automatic-review), a review a person starts with `factory:review`, and the
reviews in a [Feature run](#running-a-whole-feature).

- Each finding at or above the setting gets its own thread on the pull request, as before.
- A finding below it is held back: it is not posted on the pull request. The review's comment
  on the work item says in its first lines how many findings were held back and at what
  severities ("2 findings below high severity held back (1 medium, 1 low)"), and lists them
  under **Held back** at the end of the summary, so nothing the review found is lost.
- Low posts every finding. In a [safety-critical repo](#safety-critical-repos) every review
  posts every finding whatever the setting, and its comment says so.
- The same bar decides what sends work back. In a Feature run a story whose review leaves a
  finding at or above the setting goes back for an address round, and a review of the whole
  Feature that leaves one starts an address round under `factory:auto`, as many as
  [`fixAndAddressRounds`](settings.md#rounds-of-fix-and-address-before-a-person-is-needed)
  allows. A finding below the bar is left for a person to take or leave, even in a
  safety-critical repo, where it is posted but does not hold the work back.
- A failed pipeline run of the pull request is a high-severity finding of the factory's own,
  so it is always posted.
- The setting a review ran with is recorded with its job: the job's page says which findings
  that review posted, and the comment that an automatic review is queued names it too.

### Automatic review

Off by default. When it is on (Settings, or `npm run factory -- auto-review on`), the
factory queues a review by itself as soon as an implement job has opened or updated a pull
request. Nobody has to add `factory:review`. Switching it on asks for your password,
because every implement job is then followed by a second job. It can be set for one
project or one repo.

![The Plans and pull requests section of Settings: plan approval, child tasks, the reviewer, drafts, automatic review and the severity reviews post findings from](images/settings-plans.png)

- The review is an ordinary job in the queue. It waits while the queue is paused or a daily
  cap is reached, runs on the model chosen for the review stage, and is stopped by the
  per-job cost cap like any other. In the dashboard it reads "Automatic", not a person's
  name, and the audit log records that the factory queued it.
- It posts the findings at or above **Reviews post findings from** on the pull request (only
  the high-severity ones by default) and lists the rest in its comment on the work item,
  headed **Automatic review**; see [Which findings a review posts](#which-findings-a-review-posts).
  With no finding at or above the setting nothing is posted on the pull request. A review a
  person starts with `factory:review` follows the same setting. In a
  [safety-critical repo](#safety-critical-repos) an automatic review posts every finding, and
  the implement comment, the review's comment and the job's page say which findings it posts.
- The review's agent starts at once; the factory looks at the pull request's pipeline run
  once the agent has answered. A run that failed is a high-severity finding of the factory's
  own, so an automatic review posts it. When the run is still going at the end of the wait
  (10 minutes by default from the review's start, the setting `pipelineWaitMinutes`), the
  factory says on the pull request that there is no result yet and not to merge until the
  run has passed. That is not a finding, so it is posted whatever the review's severity
  rule. See [The other stages](#the-other-stages) for the pipeline in a review.
- A review that cannot be read as a list of findings is not posted on the pull request. The
  work item's comment says so and gives the review as the agent wrote it.
- The work item goes from `factory:implementing` to `factory:reviewing` at the end of
  implement and stays so until the review has finished, then becomes
  `factory:awaiting-review`.
- If the automatic review fails or is cancelled, the work item still becomes
  `factory:awaiting-review`, not `factory:failed`: the implementation succeeded and its pull
  request is open. The comment says the automatic review failed and why. Retrying it from
  the job's page runs the automatic review again.
- It is not queued when implement opened no pull request, and not for a work item tagged
  `factory:auto`. That item gets the `factory:review` tag after implement and so has a full
  review anyway; the two never both run.

The decision is `automaticReviewFollows` in `apps/server/src/orchestrator/automatic-review.ts`,
and the worker queues the job when a job succeeds. It has not yet run against a live pull
request.

### The factory's pull requests

The factory keeps a record of every pull request it opens, and **that record alone decides
whether a pull request is the factory's**. The branch name does not: a pull request that a
person opens from a branch called `factory/wi-<id>` is not the factory's. Who created a
pull request cannot be asked of Azure DevOps either, because the factory acts under a
person's token.

- **The record.** Implement writes it when it creates a pull request: the project, the
  repo, the pull request's number, the work item and the branch. It is kept for good; the
  [retention policy](#retention) removes job records and never this one. An upgrade from a
  version without the record fills it from the jobs still on record that named a pull
  request, so pull requests the factory opened before are still its own. One whose jobs
  retention had already removed is not in it.
- **The label.** The factory puts the label `sigil-factory` on every pull request it opens,
  so that people can see which ones are its own and filter on it. The label is never read
  back. A pull request in the record is the factory's with the label removed, and one that
  is not in the record is not the factory's with the label on it. A label that cannot be
  added is logged and does not fail the job.
- **Stages act only on a recorded pull request.** Review, fix, address, test and release
  notes look for the open pull request on the work item's branch. When there is one and it
  is not in the record, the stage does not run. The job fails, and the work item's comment
  says:

  > Pull request !12 is open on the branch `factory/wi-42` in "Contoso Web", but the
  > factory did not open it, so the factory does not review it. The factory works only on
  > pull requests it opened itself, whatever their branch is called.
  >
  > To have the factory do this work, abandon pull request 12 and delete or rename the
  > branch `factory/wi-42`, then run the implement stage so that the factory opens a pull
  > request of its own.

  The middle of the first sentence names the stage: "does not fix its build", "does not
  address its review comments", "adds no tests to it", "writes no release notes from it".
- **Implement does not adopt.** When such a pull request is already open on the branch,
  implement refuses in the same words ("pushes nothing to it") before anything is checked
  out. And when the branch `factory/wi-<id>` already exists in the repo with no pull request
  of the factory's on it, implement pushes onto it only if the factory's own records account
  for the branch: a pull request it opened from that branch (open or not), a job that
  recorded pushing it, or the push itself in the audit log. Otherwise the agent is not
  started and the comment says:

  > The branch `factory/wi-42` already exists in "Contoso Web", and the factory has no
  > record of pushing it or of opening a pull request from it, so nothing was pushed onto
  > it.
  >
  > If the branch is not needed, delete or rename it. The factory then starts the branch
  > afresh.

  This check rests on records that retention can remove. A branch the factory pushed long
  ago, whose job record and audit entry are both gone and which never had a pull request,
  is refused like anyone else's; delete the branch and tag the item again.

#### Final tags

The factory looks at each recorded pull request that is not finished yet, once a minute,
and sets a final tag on the work item when the pull request is finished:

| The pull request was | The work item's status tag becomes |
|---|---|
| Completed | `factory:done` |
| Abandoned | `factory:abandoned` |

- The final tag replaces `factory:awaiting-review` or `factory:failed`. Every other tag on
  the work item stays. The change is in the audit log, like every tag the factory sets.
- A final tag makes a query easy: `factory:done` is every work item whose pull request the
  factory opened and someone completed.
- It does not close the work item or change its state, and it does not block later work. A
  trigger tag added to an item that carries `factory:done` or `factory:abandoned` starts a
  job as on any item, and the final tag goes when the job is claimed, like the other status
  tags. When the job succeeds:
  - **Review, fix, address, test and release notes** put the final tag back while the newest
    pull request the factory opened for the item is still completed or abandoned. Release
    notes written after the merge therefore leave the item `factory:done`, and the message in
    chat offers no next stage.
  - **Triage, refine and plan** begin new work on the item, so they set
    `factory:awaiting-review` as on any item. **Implement** opens a pull request of its own,
    which the factory then watches.

  A failed job sets `factory:failed` either way.
- While a job for the work item is queued or running, or the item carries a
  [running tag](#the-tags-the-factory-sets) (a stage's own, or `factory:running` from an
  older version), the tags are left alone and a later look sets the final tag.
- When the factory has opened a newer pull request for the same work item (the first was
  abandoned and implement ran again), the older one sets no tag.
- A pull request in a project or repo that is switched off is not looked at.
- When Azure DevOps says a pull request no longer exists (it or its repo was deleted), or
  that its work item no longer exists, the factory stops looking at that pull request. It
  tags nothing and says so once in its log. An upgrade can meet several of these on its
  first look: old pull requests whose work items were deleted since.
- A pull request that cannot be read for any other reason (Azure DevOps is unreachable, or
  the token may no longer see it) is logged. After five failed reads in a row it is read
  once an hour instead of once a minute, and carries on normally as soon as a read
  succeeds.

Reading a pull request's status and votes, and adding the label, have passed the live
checks; the watcher as a whole has not run against the real service: see
[live-checks.md](live-checks.md#pull-requests).

### Automatic address

Off by default. When it is on (Settings, or `npm run factory -- auto-address on`), a
reviewer who votes **Waiting for author** on a pull request the factory opened starts the
[address stage](#the-other-stages) for its work item. Nobody has to add `factory:address`.
Switching it on asks for your password, because a vote on a pull request then starts a job
that changes code. It can be set for one project or one repo.

- **Only the vote starts it.** A review comment alone does not, and neither does any other
  vote. Leave the comments first, then vote.
- **Not on a draft.** Azure DevOps does not let anyone vote on a draft pull request ("You
  cannot vote on draft pull requests"), and the factory opens drafts unless told otherwise.
  Publish the pull request first, or set the repo to open pull requests ready for review
  (Settings, Pull request reviewer, "Draft or ready for review"). On a draft, comment and
  add `factory:address` as before.
- **Each vote starts it once.** The factory cannot take a reviewer's vote back, so it
  remembers each reviewer's vote and acts only when it sees one change to Waiting for
  author. To ask again after the factory has answered, change the vote and vote Waiting for
  author once more, or add `factory:address`. (A repo whose policy resets votes when new
  changes are pushed does the first half by itself.)
- **Only a change the factory sees.** A vote that was already Waiting for author when the
  setting was switched on, when the repo was switched on, or on a pull request the upgrade
  put in the record, starts nothing.
- **Who counts.** The reviewer must be allowed to start jobs, by the same rule as for a
  tag: [who may start jobs](#who-may-start-jobs), as set for the repo. A vote by anyone else
  starts nothing, and the work item is told once:

  > Sigil Factory did not start **address**: Sam Stranger voted Waiting for author on pull
  > request 7, but is not on the list of people allowed to trigger the factory. Someone on
  > the list can add the `factory:address` tag to have the review comments addressed.

- **There must be something to address.** With no open comment thread on the pull request
  nothing is queued, the vote counts as acted on, and the work item is told once:

  > Sigil Factory did not start **address**: Ana Reviewer voted Waiting for author on pull
  > request 7, but the pull request has no open review comments to address. Leave a comment
  > on the pull request saying what to change, then add the `factory:address` tag to have
  > the review comments addressed.

- **Never beside another job.** While a job for the work item is queued or running, nothing
  is queued. The vote is kept as new, and the address job is queued once the item is free.
- **It is an ordinary job.** It waits while the queue is paused or a daily cap is reached,
  runs on the model chosen for the address stage, and is stopped by the per-job cost cap.
  The work item becomes `factory:addressing` and then `factory:awaiting-review` or
  `factory:failed`, as for a job someone asked for. A comment on the work item says that
  address started by itself and whose vote started it. In the dashboard the job reads
  "Started automatically: Ana Reviewer voted Waiting for author", and the audit log records
  that the factory queued it and for whose vote.
- With the setting off, the factory still records its pull requests, labels them and sets
  the final tags; a vote starts nothing.

The decision is `decideWatch` in `apps/server/src/orchestrator/pull-request-watch.ts`. It
has not yet run against a live pull request.

### Conflicts with the default branch

When two work items change the same lines, the second pull request conflicts once the first
is merged, and Azure DevOps cannot complete it. The factory finds that, says so on the work
item, and by default fixes it by itself.

- **Found.** Each look at an open pull request of the factory's (see
  [Final tags](#final-tags)) also reads its merge status. Azure DevOps works the merge out
  by itself, some time after either branch moves, so a pull request reads as "not set" or
  "queued" for a while before "succeeded" or "conflicts". Only **conflicts** counts as a
  conflict, and only **succeeded** as its end: anything else changes nothing and says
  nothing. Azure DevOps does not always work the merge out again when only the branch the
  pull request merges into moves, so each look also reads that branch's head, and when it
  has moved on since the merge was worked out, the factory asks Azure DevOps to work it out
  again (its "Restart merge"). The next look acts on the answer.
- **Tagged and told once.** The work item is tagged `factory:conflict`, and one comment
  names the files in conflict, from the pull request's conflicts list (or says that Azure
  DevOps did not list them), and how to resolve it:

  > Pull request 7 conflicts with `main`, so Azure DevOps cannot complete it as it is. The
  > file in conflict: `src/list.ts`.
  >
  > Sigil Factory started **fix** by itself to resolve it: fix merges `main` into the branch
  > `factory/wi-42`, has the conflicts resolved, verifies the result and pushes the merge.
  > Its result will be posted here. A conflict starts a fix by itself unless "Fix conflicts
  > automatically" is switched off for this repo, its project or the factory.
  >
  > Or resolve it by hand: merge `main` into `factory/wi-42` and push. The work item is
  > tagged `factory:conflict` until the pull request merges again.

  With the setting off, the second paragraph says to add `factory:fix` instead. The factory
  remembers the conflict with the pull request's record, by the commit the branch was at,
  so the comment is posted once however many looks see it. A push to the branch that still
  conflicts is a new conflict, told again.
- **Fixed by itself, by default.** "Fix conflicts automatically" is on unless it is switched
  off for the repo, its project or the whole factory (Settings, Plans and pull requests, or
  `npm run factory -- auto-fix-conflicts off`). With it on, a conflict also queues a
  [fix](#the-other-stages) for the work item, once for each conflict, which merges the
  branch in and resolves the conflicts as described there. It is an ordinary job, like an
  [automatic address](#automatic-address): it waits while the queue is paused or a daily
  cap is reached, counts toward the limit of three fix attempts, and reads "Started
  automatically: its pull request conflicts with the branch it merges into" in the
  dashboard; the audit log records that the factory queued it. Switching the setting on
  asks for your password, because a conflict then starts a job that changes code.
- **Never beside another job.** While a job for the work item is queued or running, the
  conflict is left for a later look.
- **Cleared.** A fix that merged the branch in takes `factory:conflict` off as it succeeds.
  Once Azure DevOps says the pull request merges again, the factory forgets the conflict;
  if the tag is still there (someone resolved it by hand), it is taken off with a short
  comment. A pull request that is completed or abandoned loses the tag with its final tag.
- **A review says so too.** A review of a pull request that Azure DevOps reports in
  conflict adds a high-severity finding of the factory's own, before the agent's, naming
  the files and saying that `factory:fix` resolves it. An automatic review posts it too.
  The review still changes nothing.
- **A Feature branch kept up to date.** While a Feature run builds its stories, the default
  branch can move on under it: another Feature's pull request is completed, say. Between two
  stories the run looks at the default branch, and when it has moved since the run last
  looked, a fix job of the Feature merges it into the Feature branch before the next story
  starts. A clean merge is verified and pushed with no agent; conflicts are resolved by the
  agent, then verified and pushed. There is no pull request: the job's result goes on the
  Feature. Nothing is rebased. A merge that fails (its conflicts not resolved, or it does not
  pass verification) changes nothing, and the next story starts anyway; it is not tried again
  until the default branch moves once more, and the Feature's pull request shows the conflict
  at the end as before. This needs "Fix conflicts automatically" on, and costs a job each time
  the default branch moved between two stories (a checkout and the verification commands, and
  an agent only for conflicts), which counts toward the spending limits but not toward the
  limit of fix attempts on the Feature's pull request. Two Features in one repo can be built side by side this way: the
  one merged second builds its last stories on the first.
- **Not built: prevention.** A per-repo limit on how many implement jobs run at once, so
  that two items rarely change the same files side by side, was considered and not built:
  conflicts also come from people's own merges, and a fix resolves them either way.

The decisions are `decideConflict` in `apps/server/src/orchestrator/pull-request-watch.ts`
and `decideFixStart` and `afterMerge` in `apps/server/src/stages/merge.ts`. Reading the merge
status and the conflicts list has a live check of its own, which has not run yet: see
[live-checks.md](live-checks.md#not-verified-live).

### Running a whole Feature

A **Feature run** is the factory taking a whole Feature from tags on the Feature itself, in
one repo: it refines the Feature's stories, plans the Feature, builds its stories one at a
time on a branch of the Feature's own, opens one pull request from that branch into the
default branch, and reviews the whole Feature on it. A person decides at four points, and
completes the pull request. A tag on a story or a bug works as it always has. Write the
Feature first as [A Feature for a Feature run](#a-feature-for-a-feature-run) says; how the
factory does all this is in [Feature runs](internals.md#feature-runs).

A run, from the first tag to the completed pull request:

1. **Add `factory:refine` to the Feature.** The factory checks the breakdown of the Feature
   and proposes changes to each story, as comments on the stories
   ([Refine on a Feature](#refine-on-a-feature)). The Feature waits for you.
2. **Add `factory:plan`** once you have read the proposals. The proposals nobody turned down
   are written to their stories, and the Feature's design and the order to build its stories
   in go into a Plan under the Feature ([Plan on a Feature](#plan-on-a-feature)). The Feature
   waits for you.
3. **Move the Plan to Approved.** Implement starts: each story in the Plan's Build order is
   planned, checked, built, reviewed and merged into the
   [Feature branch](#the-feature-branch), one at a time
   ([Implement on a Feature](#implement-on-a-feature)). Bugs found meanwhile are triaged, and
   built when you set them to Active ([Bugs and changes during a run](#bugs-and-changes-during-a-run)).
4. **When every story is merged**, the factory opens the pull request from the Feature branch
   into the default branch, and reviews the whole Feature on it
   ([The Feature's pull request](#the-features-pull-request)). Add `factory:address` or
   `factory:fix` for what it found, or let [`factory:auto`](#factoryauto-on-a-feature) do it.
5. **Complete the pull request.** The factory closes the Feature and what it built, deletes
   the Feature branch, and the run is finished.

**The phases.** Each is asked for by its tag on the Feature, and the Feature carries the
phase's running tag while its jobs run:

| Tag on the Feature | Phase | Running tag | What it does |
|---|---|---|---|
| `factory:refine` | Refine | `factory:refining` | Checks the breakdown, and proposes a new Description and Acceptance Criteria for each story that needs them |
| `factory:plan` | Plan | `factory:planning` | Writes the proposals to the stories, then the Feature's design and Build order into a Plan |
| `factory:implement` | Implement | `factory:implementing` | Builds the stories in the approved Build order, and the bugs set to Active, each merged into the Feature branch |
| `factory:review` | Review | `factory:reviewing` | Opens (or finds) the pull request into the default branch, and reviews the whole Feature on it |
| `factory:address` | Address | `factory:addressing` | Answers the findings on that pull request |
| `factory:fix` | Fix | `factory:fixing` | Fixes its failed pipeline run, or its conflict with the default branch |
| `factory:release-notes` | Release notes | `factory:writing-release-notes` | Writes release notes for the whole Feature, as [Release notes](#release-notes) does for a story |

**The four gates.** Without [`factory:auto`](#factoryauto-on-a-feature), nothing passes these
without a person:

1. **The refinements are applied when you start plan.** Refine only proposes; adding
   `factory:plan` writes the proposals, except those you turned down by editing or commenting
   on the story.
2. **The Plan is moved to Approved** by someone allowed to start jobs for the run's repo.
   Nothing is built before.
3. **A bug is built only once a person sets it to Active.** The factory triages the bugs
   under the Feature, and never sets one to Active itself.
4. **The pull request into the default branch is completed by a person.** The factory never
   completes it.

#### Starting a run

- **The tags.** On a work item of the type Feature, each phase tag in the table above asks for
  that phase, and starts the Feature's run or carries it on. With several of them on the
  Feature, the earliest in the table's order is taken and the others wait for the next poll.
  `factory:auto` goes beside a phase tag, as on a story, and asks for nothing by itself
  ([factory:auto on a Feature](#factoryauto-on-a-feature)). `factory:triage` and
  `factory:test` are not phases: on a Feature they are handled as on any work item.
- **From the dashboard or Slack.** Starting a phase on a Feature from the dashboard
  (**Start** on a job's page, or **Run** on the work item's page), with Slack's **Start Plan**
  button after the Feature's refine, or with **Retry** on a job of a run that stopped
  ([A stopped run](#a-stopped-run)) starts it as the phase's tag would, held to every rule
  the tag is, under the name of whoever pressed it.
- **Who may start one** is who may start jobs ([Who may start jobs](#who-may-start-jobs)),
  asked for the run's repo. A tag from anyone else is taken off and refused with the comment
  a story gets. A Feature tagged `factory:auto` is refused where "Work items tagged
  factory:auto" is off for the repo, as a story is.
- **One repo.** The run works in the repo its child stories and bugs name
  ([Which repo a work item is for](#which-repo-a-work-item-is-for)): the Feature's own
  description is not read for it. The children that count are its stories (User Story,
  Product Backlog Item, Requirement or Issue, by the type's name) and its Bugs that are still
  open, which is every State but a finished or removed one (Closed and Removed, in Agile);
  a Task, a Test Case and the factory's own Plan are not the run's. A child that names no
  repo is built in the run's repo. When they name more than one repo, when none names one
  (or the Feature has no open story or bug), or when the one they name is not switched on,
  the tag is taken off and the Feature is told, with the stories listed by the repo each
  names, those that name none included:

  ```
  Sigil Factory did not start **refine**: the stories and bugs under this Feature name more
  than one repo, and a Feature run works in one repo.

  - `Contoso Web`: #71 Add export; #74 Tidy up
  - `Contoso App`: #72 Fix import
  - No repo named: #73 Undecided
  ```

- **The record.** The factory keeps one record for each Feature it runs: the Feature, the
  repo, the phase last asked for, the run's state (running, waiting for a person, stopped or
  finished), and the child stories and bugs as last read. A later tag on the same Feature
  carries the same run on, and a restart of the factory carries a run on from its record,
  without a tag.
- **Tags and comments** on the Feature follow a story's
  ([The tags the factory sets](#the-tags-the-factory-sets)): the phase's running tag while it
  runs, `factory:awaiting-review` when it waits for a person, `factory:failed` when it stops.
- **While a phase's jobs run**, another phase tag on the Feature waits: it is taken once the
  jobs have ended. A start from the dashboard or Slack meanwhile is turned down.
- **Accepting a tag** moves the Feature and gives the run's work items to its owner, as
  [States and owners](#states-and-owners) says.

#### Refine on a Feature

`factory:refine` on a Feature refines the whole Feature before anything is planned:

- **One job checks the breakdown.** It reads the Feature and every story under it and looks
  for stories that are missing, stories that overlap, Acceptance Criteria that do not add up
  to what the Feature asks for, and problems in the order of the stories or between them. It
  does not reword any story.
- **One job refines each story** that is still to be built: every story under the Feature
  that is not Closed, Removed or Resolved. A story is refined as
  [refine](#the-tags-the-factory-sets) does it anywhere, and is told what the Feature is and
  what its sibling stories are called, so that it keeps to its own part. Bugs are not
  refined. The jobs wait in the queue and run under the usual limits, so a Feature with many
  stories takes a while; the Feature carries `factory:refining` until the last has ended.
- **A story's proposal is a comment on the story.** It says what should change and why, and
  quotes the new Description and Acceptance Criteria in full. A story that needs nothing
  gets no comment. The stories' tags are not touched, and nobody is notified for a story: the
  Feature's owner is told once, when the whole refine has ended
  ([A Feature run's notifications](#a-feature-runs-notifications)).
- **The Feature gets one short comment**: what the breakdown job found, and a count such as
  "23 of 100 stories have proposed changes" with a link that opens a work item query listing
  those stories. It never repeats what is proposed for a story. It also names the stories
  that have a comment with only questions, and those whose job failed. With more stories
  than fit in a link, the link lists all the Feature's stories and says so.
- **Then the Feature waits for you**, tagged `factory:awaiting-review`. On a Feature tagged `factory:auto`, plan follows by
  itself instead, and the comment says so ([factory:auto on a Feature](#factoryauto-on-a-feature)). When the breakdown job itself fails, the Feature is
  tagged `factory:failed`; re-add `factory:refine` to run the refine again. A second refine
  replaces a story's earlier proposal with what it proposes now, and takes it back when the
  story now needs nothing; a story whose job fails the second time keeps the earlier one.
- **`factory:plan` on the Feature writes the proposals first.** Each story with a proposal
  gets the proposed Description and Acceptance Criteria, as Markdown. **A story that someone
  edited or commented on after its proposal is left as it is**: that is how you turn a
  proposal down, or change it by hand. So is a story that has been closed, removed or
  resolved since. The Feature then gets a comment that says how many stories were written
  to and lists the ones left alone, each with why:

  ```
  Sigil Factory wrote the proposed Description and Acceptance Criteria to 21 stories: #71,
  #72, …

  2 stories with a proposal were left as they are:

  - #75: it was edited after its proposal.
  - #78: it was commented on after its proposal.

  Their proposals are still in the comments on them.
  ```

  Each text the factory writes to a story is in the
  [audit log](dashboard.md#sensitive-changes-and-the-audit-log). Then the Feature is planned
  ([Plan on a Feature](#plan-on-a-feature)), from the stories as they are once written to.
- **A job of the refine cannot be retried by itself.** Cancelling one counts it as a story
  that could not be refined; to try again, re-add `factory:refine` to the Feature.

How it works is in [Refine on a Feature](internals.md#refine-on-a-feature).

#### Plan on a Feature

`factory:plan` on a Feature writes the Feature's design, not a plan for each story: the
decisions the stories must agree on, the risks, and the order to build the stories in. Each
story's own plan is written later, in implement.

- **It needs Plans as work items.** The Feature's Plan is a work item under the Feature, and
  implement reads its Build order from there. In a project whose process has no Plan type
  ([Plan approval](#plan-approval)), plan cannot start: the run stops and the Feature is
  tagged `factory:failed`, with a comment that names the playbook
  [Plans as work items](playbooks/plans.md); `plan-fallback-to-task` does not apply to a
  Feature.
- **Refine's proposals are written first**, as [Refine on a Feature](#refine-on-a-feature)
  says.
- **One plan job plans the Feature.** It is given the Feature, every open child story that is
  still to be built (not Closed, Removed or Resolved), each with its Description and
  Acceptance Criteria as they are now, the Predecessor links between those stories, and the
  checked-out repo. Bugs are not in the plan. The Feature carries `factory:planning` while it
  runs.
- **The Plan is checked before it is written.** The factory reads its fixed part
  ([The Plan's fixed part](#the-plans-fixed-part)) against the stories and their links. When
  it cannot, the agent is told what is wrong and asked once to correct it; when the correction
  cannot be read either, nothing is written, the job fails and the Feature is tagged
  `factory:failed`.
- **It goes into a Plan work item under the Feature**, "Plan: {Feature title}", in Draft, as a
  story's plan does, assigned to the Feature's owner, and the Feature gets the comment that says where it is and how to approve
  it. The plan proposes no child Tasks. Then the Feature waits, tagged
  `factory:awaiting-review`; with `factory:auto` and plan approval
  off for the repo, implement follows instead ([factory:auto on a Feature](#factoryauto-on-a-feature)). Re-adding `factory:plan` revises the
  Plan, or supersedes it once approved, as for a story.
- **Moving the Plan to Approved starts implement on the Feature** under the approver's name,
  as if they had added `factory:implement`. The rules of [Plan approval](#plan-approval) hold:
  the approver must be allowed to start jobs for the run's repo, and a Plan edited after its
  approval is refused until it is approved again. The Build order is read again at approval,
  against the stories as they are then: a Plan it cannot read is refused with a comment that
  lists what is wrong, and the Feature waits for the Plan to be corrected and approved again.
  The approved order is kept with the run, and implement builds the stories in it
  ([Implement on a Feature](#implement-on-a-feature)).
- **A Plan written before Feature runs**, under a Feature that has no run, starts nothing
  when it is approved: it has no Build order for a run to read. The Feature is told once to
  add `factory:plan` to it, which writes a Plan with a Build order.
- **Approving a Plan that is then refused**, such as one under a Feature tagged
  `factory:auto` where "Work items tagged factory:auto" is off for the repo, is said once on
  the Feature, not at every poll. The Plan stays as it is.

#### The Plan's fixed part

A Feature's Plan is free text, except under two headings, which the factory reads from the
Plan's Description as it was approved. Every other heading is the plan's own and is not read.
That includes **`## What refine changed`**, the section the factory adds at the end of a Plan
written under `factory:auto` ([factory:auto on a Feature](#factoryauto-on-a-feature)): it is
there for people, its findings are quoted, and nothing in it is taken for a Build order.

- **`## Build order`**: a numbered list of the Feature's open child stories that are still to
  be built, by work item ID, in the order to build them, each exactly once. Each line starts
  with the ID (`#123` or `123`) and may carry the title after it. Text in the section that is
  not a list item is not read. A story with a **Predecessor link** to another story must come
  after it: these links are fixed, and the plan never orders against them.
- **`## If a story gets stuck`**: optional. One line: `stop` (stop the run) or `skip` (go on
  to the next story), optionally followed by `retries: {n}`, how many more times to try the
  story first. Left out, the repo's settings apply ([A stuck story](#a-stuck-story)).

```
## Summary

Export and import share one file format, built first.

## Build order

1. #681 The file format
2. #683 Export a plan
3. #682 Import a plan

## If a story gets stuck

skip, retries: 1

## Risks and open questions

…
```

A Plan is refused, with each problem said in plain words, when it has no Build order or two,
when the Build order lists no story, when a line is a bullet or names no ID, when an ID is not
one of the Feature's open child stories, when an open child story is left out or listed
twice, when a story comes before one it has a Predecessor link to, and when the stuck section
is empty, has more than one line, or cannot be read.

#### Implement on a Feature

`factory:implement` on a Feature, or moving its Plan to Approved, builds the Feature's stories
one at a time, in the approved Plan's Build order, each on the
[Feature branch](#the-feature-branch), and merges each into it. It needs an approved Plan: on a
Feature that has none, implement cannot start: the run stops, the Feature is tagged
`factory:failed`, and the comment says to add `factory:plan` and approve the Plan it writes.

- **One story at a time.** Before each story the factory reads the Feature's children again.
  A story that is Closed, Removed or Resolved by then, or is no longer under the Feature, is
  skipped. A bug under the Feature is built only once a person sets it to Active
  ([Bugs and changes during a run](#bugs-and-changes-during-a-run)). The story whose turn it
  is moves to Active ([States and owners](#states-and-owners)), and is built in these steps,
  each a job of the run, one job at a time:
  1. **Its plan**, written against the Feature branch and given the Feature's Plan. It is
     posted on the story as a comment; no Plan work item is made for it, and no person
     approves it.
  2. **An independent check of that plan**, by another agent with its own instructions, on
     the model chosen for Review. It compares the plan with the Feature's Plan and with the
     story's Acceptance Criteria, and approves it or says why not. With
     [Independent checking](#independent-checking) on, it is refused when the Review model is the one
     that wrote the plan.
  3. **Implement**, from that plan, with the pull request into the Feature branch. The pull
     request is opened as a draft or ready, and gets the story's owner as reviewer, by the
     repo's settings, as any of the factory's pull requests
     ([Who the factory acts as, and who reviews its pull requests](#who-the-factory-acts-as-and-who-reviews-its-pull-requests)),
     except that the reviewer is optional where the setting says required
     ([A Feature run's settings](#a-feature-runs-settings)).
  4. **Review** of the pull request. It also says whether each of the story's Acceptance
     Criteria is met; one that is not counts as a high-severity finding. Its thread names the
     criterion, quoted as the story words it, then what is missing: "This acceptance
     criterion is not met: "The fonts ship with the app." What is missing: the fonts are not
     in the bundle." A pipeline run with no result yet when the review's wait ended is not a
     finding, and does not hold the story back. Only its findings at or above
     [Reviews post findings from](#which-findings-a-review-posts) (high severity unless
     changed) are posted on the pull request; the lower ones are listed in its summary, kept
     with the run, by story, and given to the review of the whole Feature.
  5. **Address and review again**, while a finding at or above that setting is left or a criterion is
     not met; **fix and review again** when the pull request conflicts with the Feature
     branch. Each address or fix is one round, up to the setting **Fix and address rounds**
     (`fix-and-address-rounds`, 4 unless changed, for the factory, a project or a repo). An
     address round that changes no file, because the agent answered the review comments or
     left them for a person, ends the rounds: the story is stuck at once
     ([A stuck story](#a-stuck-story)), since a review of the same commit would find the same.
     A round that changed files is reviewed again.
  6. **Merge.** A story whose last review clears the bar is merged: the verification
     commands passed for its last change (a repo with none has nothing to fail), every
     Acceptance Criterion is met, no finding at or above that setting is left, and Azure DevOps reports
     no conflict. The factory publishes the pull request if it is a draft, then completes it
     at the commit that was reviewed, deleting the story's branch. If someone pushed to the
     branch after the review, it is reviewed again first. Completing it leaves the work items
     alone; the factory then sets the story to Resolved, says so on the story, and tells
     the Feature how many stories of the Build order are merged ("3 of 7 stories in the Build
     order merged").
- **None of the factory's other settings start anything here.** The run queues every job
  itself: `factory:auto` is not needed, and while the run is building a story,
  [automatic address](#automatic-address), the automatic conflict fix and automatic review
  leave its pull request alone. The stories' tags are not changed.
- **A run completes only into a Feature branch.** The factory completes the pull requests of
  a run's stories into the Feature branch, and is stopped before it could complete one into
  the default branch or any branch not under `feature/`.
- **A story is merged only at the commit reviewed.** Just before it completes a story's pull
  request, the factory reads the story's branch with git. If someone pushed to it since the
  review, the pull request is not completed: the story is reviewed again at the new commit,
  then merged. A story whose branch was deleted stops the run, as a pull request that could not
  be completed does.
- **When every story is merged**, the Feature gets a comment listing them, and the run moves
  on to review by itself: it opens the
  [Feature's pull request](#the-features-pull-request) into the default branch. While a story
  is parked ([A stuck story](#a-stuck-story)) it waits for a person instead.

How it works is in [Implement on a Feature](internals.md#implement-on-a-feature).

#### The Feature branch

A Feature that is being built has a branch of its own, the **Feature branch**: its stories
and bugs are built on it and merged into it, and the default branch gets none of them until
the whole Feature merges. A Feature run sets it. Nobody names it, and no setting holds it.

- **Its name** is `feature/{id}-{title}`: the Feature's ID, then its title in lower case with
  a hyphen for each run of spaces and punctuation, cut to 50 characters at the end of a word,
  and without the characters git refuses in a branch name. Feature #670 "Feature runs: from
  tags" has `feature/670-feature-runs-from-tags`. The name is fixed when the run reaches
  implement, and a title changed later does not change it.
- **When it is there.** From the moment `factory:implement` (or a later phase's tag) is
  accepted on the Feature, until the run has finished. A run that waits or has stopped still
  has it.
- **Made when the first story starts.** If the remote has no branch of that name then, the
  factory makes it from the default branch as it is at that moment, and never moves a branch
  that is already there: one a person pushed under that name is used as it is. Making it is in
  the [audit log](dashboard.md#sensitive-changes-and-the-audit-log), as a push.
- **What is built on it.** A job on a story or a bug under the Feature, in the run's repo,
  whoever started it and however: it checks the Feature branch out, starts its branch
  (`factory/wi-<id>`) from it and opens its pull request into it; fix, the conflict checks
  and a review's conflict finding compare with it; the job's comment ends with a line naming
  it, and the job's page has a "Feature branch" line. A story that already has a branch or
  an open pull request carries on from it, into the branch that pull request was opened into.
- **What is not.** Everything else works from the default branch as before: a story whose
  Feature has no run, or a run that has not reached implement or has finished; a Task or
  another type under the Feature; a work item for another repo; the Feature's own jobs. A
  repo's [warm-up](#warm-ups) and its [build output](#build-output) are always the default
  branch's. A job on a Feature branch is given the cache while the branch's key files (its lock
  file) are the default branch's; once a story of the run adds or upgrades a dependency they
  differ, and the run's later jobs start cold and fetch what they need, with no tag needed.
- **Pull requests into it** are checked by the factory's verification commands and by
  whatever policies the branch has in Azure DevOps
  ([What a run costs in pipeline minutes](#what-a-run-costs-in-pipeline-minutes)). The pull
  request from the Feature branch into the default branch is the run's:
  [The Feature's pull request](#the-features-pull-request).
- **If the branch is deleted during the run**, the run stops. The job that finds it missing
  fails before its agent starts, and its work item and the Feature are both told, the Feature
  once and tagged `factory:failed`:

  ```
  the Feature branch `feature/670-feature-runs` of Feature #670 (Feature runs) is not in the
  remote any more; it may have been deleted. The Feature's run is stopped: the factory does
  not fall back to the default branch, and does not make the branch again, because the
  stories merged into it would be missing. Restore the branch in Azure Repos, or push a
  branch of that name, then add the `factory:implement` tag to the Feature again.
  ```

  Every later job of the run's stories fails in the same way until a branch of that name is
  back.
- **A branch in its way.** Git cannot have a branch `feature` and a branch
  `feature/670-feature-runs` at once, nor `feature/670-feature-runs` and one inside it such as
  `feature/670-feature-runs/old`. When such a branch is there, the Feature branch cannot be
  made: the job fails before its agent starts, the run stops once, and the comment names the
  branch in the way and says to rename or delete it, then add the phase's tag again. It is not
  retried.
- **Case.** Azure Repos takes branch names without regard to case, and so does the factory: a
  branch `Feature/670-Feature-Runs` is the run's Feature branch, used by its own spelling.
- **When the run is finished** the branch is deleted, as
  [The Feature's pull request](#the-features-pull-request) says.

How it works is in [A job's Feature branch](internals.md#a-jobs-feature-branch).

#### Bugs and changes during a run

People go on working on a Feature while its run builds it. The factory acts on what they
change between stories: it never abandons a story part-way.

- **A bug under the Feature is triaged by itself.** While the run is in implement or a later
  phase (and not finished) with an approved Plan, each bug under the Feature that is still
  New (a State of the Proposed category) is triaged once, without a tag: an ordinary
  [triage](#triaging-a-bug) job of the bug, worked from the Feature branch, with its answer
  posted on the bug, the bug tagged as a triage leaves it, and the usual notification of a
  finished job. The run records which bugs it had triaged, so a restart does not triage one
  again, and a bug a person already had triaged is not triaged again. The factory looks
  between stories and at every poll (which the [webhook](#starting-the-factory-from-other-tools)
  asks for), so a bug filed while a long story is built is triaged at once. Its State is
  not touched: it stays New.
- **A person setting a bug to Active puts it next in line.** Between stories, a bug in a
  State of the In Progress category (Active, in Agile) is built before the next story of the
  Build order, after the story in progress: through the same steps as a story, on the
  Feature branch, and set to Resolved once merged, with a comment on the Feature. With
  several, the lowest ID goes first. **A bug left New is never built.** A bug set to Active
  once the Feature's pull request is open sends the run back to implement
  ([The Feature's pull request](#the-features-pull-request)).
- **A story added to the Feature after its Plan was approved** goes to the end of the
  Build order, and the Feature is told so once: "Sigil Factory found story #75 Export all
  under this Feature, added after its Plan was approved: it goes to the end of the Build
  order, after #73." The run does not stop for it, as approving a Plan that leaves out an
  open story would.
- **To change the order**, move the Plan back to Draft, edit its Build order, and move it to
  Approved again. While the Plan is not Approved the run waits at the next story boundary
  (the story being built is finished and merged first), tagged `factory:awaiting-review`, with
  a comment on the Feature. Once it is Approved again (by someone allowed to start jobs, as
  for its first approval), the factory reads the new order and carries on from where the run
  stands: merged stories stay merged and are not built again, and they may stay in the order
  or be left out of it. A Plan moved out of Approved and back while a story is built is
  noticed too, at the poll, and read at the next story.
- **A Plan edited while it stays Approved** is taken as taken back: the run's jobs are given
  only the Plan as it was approved, and at the next story boundary the run waits, as above,
  with a comment that says the Plan was edited after it was approved. Move it to Draft and
  back to Approved to carry on with the edited text. A Plan implement took as written, with
  plan approval off ([factory:auto on a Feature](#factoryauto-on-a-feature)), is not held to
  its text.
- **A story set to Removed, or Closed by a person,** is skipped, as one Resolved or taken out
  of the Feature is. One whose turn has come is left at its next step: before its next job or
  its merge, the factory reads its State again, stops building it, leaves its pull request
  open, names both in a comment on the Feature and goes on to the next story. A story set
  back to New while it is built is built on.
- **A bug that names another repo** than the run's ([Which repo a work item is for](#which-repo-a-work-item-is-for))
  is not the run's: it is not triaged or built by the run, does not count against the run's
  one repo, and is told so once in a comment. A bug that names no repo is the run's.
- **Taking `factory:implement` off.** With neither `factory:implement` nor
  `factory:implementing` on the Feature, no further story starts: the story being built is
  finished and merged, then the run waits with a comment. Put the tag back to carry on.
- **Pausing the factory.** While the factory is [paused](#pausing), or a drain is in force,
  the story being built goes on to its end as far as the paused queue lets its jobs start,
  and no new story or bug starts: the run keeps its running tag and starts the next one at
  the first poll after **Resume the queue**.

How it works is in [Bugs and changes during a run](internals.md#bugs-and-changes-during-a-run).

#### A stuck story

A story of a Feature run is **stuck** when a job of it fails, the independent check does not
approve its plan, a review cannot be read, findings or a conflict are left after the last
round, an address round changes no file while a finding at or above
[Reviews post findings from](#which-findings-a-review-posts) or an unmet criterion is left, it needs a dependency it may not add, or Azure DevOps will not merge its pull request.

An address round that changes no file left the findings for a person: the agent answered
each review comment, with "Left for a person" where it could not do what was asked (a file
it could not download, say), and pushed nothing. The story is stuck after that round, whatever
rounds are left, and no further review or address job runs for it. The comments on the story
and the Feature say that the findings were left for a person, link the pull request, and
quote what the address job replied in each thread it left for a person, which is what a person
has to do. Deal with it, push to the story's branch if a file is needed, then put
`factory:implement` back: the run resumes at the story with a review.
Two settings say what follows, for the factory, a project or a repo, and a Feature's Plan can
say otherwise in its [fixed part](#the-plans-fixed-part) (`## If a story gets stuck`, such as
`skip, retries: 1`):

- **Retries when a story gets stuck** (`stuck-retries`, 1 unless changed, 0 to 5): how many
  times the step it got stuck at runs again first. Each step of a story has its own count, and
  the counts start afresh when the run resumes at the story. The story is told of each retry.
  Which are retried:

  | Stuck because | Retried as |
  |---|---|
  | A job failed, or ended with no pull request | The same step again |
  | A review that could not be read | The review again |
  | The independent check did not approve the plan | The plan written again, given the plan it rejected and the check's reasons |
  | Azure DevOps did not complete or merge the pull request | The merge again |
  | Findings or a conflict left after the last address or fix round | Not retried: the rounds were the retries ([Fix and address rounds](#implement-on-a-feature)) |
  | An address round that changed no file and left the findings for a person | Not retried: it would answer the same comments on the same commit; the stuck action follows at once |
  | A dependency the change may not add, or the factory's own set-up (a missing credential, a model that is not an exact version, no sandbox, no verification commands where they are required) | Not retried: a person has to act first |
  | A job a person cancelled, a pull request a person abandoned, or a story that did not clear the bar at merging | Not retried |

- **When a story is still stuck** (`stuck-action`): `stop` (the default) or `skip`.
  - **Stop.** The run stops: the Feature is tagged `factory:failed`, and the story and the
    Feature get a comment that says why and how many retries were made. Both keep their
    State, the stories merged so far stay in the Feature branch, and nothing more is built
    until a person carries the run on ([A stopped run](#a-stopped-run)).
  - **Skip.** The story is **parked**, with every story after it in the Build order that
    depends on it: one with a Predecessor link to it, directly or through other stories. The
    Plan's Build order has no way to say that one story depends on another, so the links are
    the only source. Parked stories are recorded on the run with why, each is told, and the
    Feature gets a comment listing every story parked so far. They keep their State and are not
    built; the rest of the Feature is. The Feature does not finish while a story is parked:
    once nothing else is left, the run waits for a person, tagged `factory:awaiting-review`,
    with a comment listing them. Put `factory:implement` back on the Feature to build the parked
    stories again, in the Build order, each from where it stood. A parked story that a person
    Closes, Removes or Resolves, or takes out of the Feature, no longer holds it. A pull request
    into the default branch opened while stories are parked (by `factory:review` added by hand)
    names them at the top of its description.
- **The Feature's owner is notified** when the run stops at a story or parks one
  ([A Feature run's notifications](#a-feature-runs-notifications)).

#### A stopped run

A run **stops** when a phase cannot start or its job fails, when a story is still stuck and
the stuck action is `stop` ([A stuck story](#a-stuck-story)), when the Feature branch is gone
([The Feature branch](#the-feature-branch)), when `factory:auto` has used its rounds on the
Feature's pull request, or an address on it changed no file
([factory:auto on a Feature](#factoryauto-on-a-feature)), and when that
pull request is abandoned. The Feature is tagged `factory:failed` (`factory:abandoned` for an
abandoned pull request), its comment says why and what to do, and its owner is notified
(except for an abandoned pull request, which a person did).
Nothing is undone: the stories merged so far stay in the Feature branch, and the run keeps
its record.

- **Carrying it on.** Put a phase's tag back on the Feature: `factory:implement` for a run
  stopped in implement, and otherwise the tag the comment names (`factory:review` to open a
  new pull request after one was abandoned; `factory:fix` or `factory:address` once
  `factory:auto`'s rounds are used). In implement the run resumes at the story it stopped on, with its rounds and
  retries counted afresh: the story's plan is written again if it stopped before implement,
  and otherwise its pull request is reviewed again (or merged, if it was merging). Merged
  stories are not built again.
- **Retry** on a failed or cancelled job of the run, on its page in the dashboard or on the
  Slack message that says the run stopped, does the same as the tag: it resumes the run in its
  phase, under the name of whoever pressed it. Retry does nothing for a run that is still
  running, waits for a person or has finished, or for a job of a phase the run has left: it
  says why, and putting the phase's tag back is the way then.
- **Parked stories** do not stop the run: it builds the rest, then waits. Putting
  `factory:implement` back builds them again ([A stuck story](#a-stuck-story)).
- **A restart of the factory** does not stop a run: it carries the run on from its record.

The table in [When a stage has stopped or did not start](#when-a-stage-has-stopped-or-did-not-start)
leads from what the Feature shows to what to do.

#### The Feature's pull request

Once every story of the Build order is merged into the [Feature branch](#the-feature-branch),
the run opens one pull request from the Feature branch into the default branch, and reviews the
whole Feature on it. `factory:review` on the Feature does the same at any time after implement.
**The factory never completes this pull request**: a person does.

- **Opening it.** The pull request is titled with the Feature's title, is not a draft, carries
  the factory's label, and gets the Feature's owner as reviewer by the repo's
  [reviewer setting](#who-the-factory-acts-as-and-who-reviews-its-pull-requests). Its
  description lists what was built, each story and bug with the pull request that merged it
  into the Feature branch, and, at the top, the stories still parked (with the story each
  depends on) and the bugs under the Feature that are still New (not built). A pull request
  already open from the Feature branch, whoever opened it, is used instead, and its
  description is written again. When the remote has no Feature branch, or its default branch
  cannot be read, the run stops with the reason on the Feature. The Feature moves to Resolved
  ([States and owners](#states-and-owners)) and gets a comment linking the pull request and
  naming the bugs not built.
- **The review of the whole Feature** follows, as a job of the Feature. It is told the Feature's
  Plan, the stories built and the lower findings their own reviews left, and looks at how the
  stories fit together and whether the Feature does what it is for. The review that follows
  implement is an [automatic review](#automatic-review): only its findings at or above
  [Reviews post findings from](#which-findings-a-review-posts) become threads; its summary,
  which lists the rest, is posted on the pull request too. A review a person asks for, by adding
  `factory:review` to the Feature, follows the same setting: set it to Low for the repo and
  every finding becomes a thread that `factory:address` can answer. The run then waits, tagged
  `factory:awaiting-review`.
- **Address, fix and release notes.** `factory:address`, `factory:fix` and
  `factory:release-notes` on the Feature work on its pull request, as on a story's. Without a
  pull request of the run they are refused with a comment that says to add `factory:review`.
  [Automatic address](#automatic-address) leaves this pull request alone; with the automatic
  conflict fix on, a conflict with the default branch queues a fix on the Feature while the
  run is at its pull request (review, address or fix), not while it is back in implement. Without
  `factory:auto` on the Feature, a person starts address and fix; with it, a failed pipeline run
  and findings at or above Reviews post findings from start them by themselves, up to the fix
  and address rounds
  ([factory:auto on a Feature](#factoryauto-on-a-feature)).
- **A bug set to Active** while the pull request is open and the run waits sends the run back to
  implement: the bug is built and merged into the Feature branch as a story is, and the Feature
  goes back to Active and is told; then the pull request's description is written again, the
  Feature set to Resolved again, and the Feature reviewed again.
- **Completed by a person.** The run is finished: the Feature and the stories and bugs the run
  merged are closed ([States and owners](#states-and-owners)), and the Feature gets
  `factory:done` and a comment saying what was closed. The Feature branch is deleted, unless
  Azure DevOps deleted it already or someone pushed to it after the merge, when it is left.
  Deleting it is in the [audit log](dashboard.md#sensitive-changes-and-the-audit-log).
- **After it is finished**, a story added to the Feature and `factory:implement` start a new
  round of the same run: the approved Plan and the merged stories are kept, the new story goes
  to the end of the Build order, a new Feature branch is made from the default branch (which
  has what was merged), and a new pull request is opened once it is merged.
- **Abandoned.** The run stops, and the Feature gets `factory:abandoned` and a comment. Add
  `factory:review` to open a new pull request.

How it works is in [The Feature's pull request](internals.md#the-features-pull-request).

#### factory:auto on a Feature

`factory:auto` beside a phase tag on a Feature carries the run on from phase to phase, as it
chains a story's stages: refine, then plan, then implement, then the pull request into the
default branch and its review. It starts nothing by itself: a phase tag starts the run. Each
next phase is asked for by the factory putting its tag on the Feature, which is held to every
rule a tag is: who may start jobs, and "Work items tagged factory:auto"
(`allow-factory-auto`). Where that is off for the repo, the Feature is refused as a story is:
the tag is taken off with a comment, `factory:auto` is left for a person, and nothing runs,
also when it is switched off half-way through a run. Taking `factory:auto` off the Feature
stops the chain at the next phase.

- **Refine is followed by plan, and the proposals are written without waiting.** When the
  Feature's refine ends, `factory:plan` goes on the Feature in place of
  `factory:awaiting-review`, and plan writes each story's proposal to it first, as
  [Refine on a Feature](#refine-on-a-feature) says (a story someone edited or commented on
  meanwhile is still left alone). Nobody reads the proposals before they are written.
- **The Plan says what refine changed.** At its end the Plan gets a third heading,
  `## What refine changed`: the stories refine's proposals were written to, with a link to a
  query that lists them, the stories left as they were and why, and what the breakdown job
  found, quoted. It is not part of [The Plan's fixed part](#the-plans-fixed-part). If you
  disagree with a change, edit the story, then send the Plan back: comment on it with what to
  change and add `factory:plan` again ([Revising a result with feedback](#revising-a-result-with-feedback)).
- **The Plan waits for approval while plan approval is on** for the repo (the
  [plan approval override](#plan-approval), `plan-approval-override`, on by default), as
  without `factory:auto`: moving it to Approved starts implement. **With it off, implement
  starts by itself** from the Plan as written, approved by nobody: `factory:implement` goes on
  the Feature, and the run builds by the Plan's Build order as it stands then. Such a Plan
  stands while it is under the Feature and not Superseded, whatever its State. A Build order
  that cannot be read takes the tag off with a comment saying what is wrong; correct the Plan
  and add `factory:implement` again. A start of implement from the dashboard on such a
  Feature takes the Plan as written in the same way. So with plan approval off,
  `factory:auto` on a Feature applies refine's changes and builds from them with nobody
  looking until the pull request into the default branch.
- **Implement is followed by the pull request** once every story is merged, with or without
  `factory:auto` ([The Feature's pull request](#the-features-pull-request)).
- **On that pull request the factory fixes problems by itself.** When the review of the
  whole Feature finds that the pull request's pipeline run failed, it starts **fix**; when it
  found problems at or above [Reviews post findings from](#which-findings-a-review-posts),
  **address**. Each is one round, and the Feature is told which
  round it is. After a fix or an address the Feature is reviewed again, and so on, up to the
  "Fix and address rounds" setting for the run. With the rounds used up and a problem left,
  the run stops ([A stopped run](#a-stopped-run)). An address that changes no file stops the
  run at once, whatever rounds are left: the Feature's comment says that the findings were
  left for a person, links the pull request, and quotes what the address job replied in each
  thread it left for a person. Deal with it, then add `factory:review` or `factory:address`. A conflict with the default branch is fixed
  as without `factory:auto`, by the automatic conflict fix. A review that finds nothing to
  fix, or whose findings cannot be read, leaves the pull request to a person. The rounds
  start again for each review that is asked for anew, after a bug set to Active is built into
  the pull request, and whenever a person asks for a phase on the pull request:
  `factory:review`, `factory:fix` or `factory:address` added again, or **Retry** on a job of
  the run that stopped.
- **Completing the pull request stays with a person**, with or without `factory:auto`.

#### States and owners

The factory's tags say where the Feature stands with the factory; States are the team's. A
run moves States by their category, which every process gives, and finds Resolved by its name
where the category does not give it (below), as
[A work item's State](#a-work-items-state) says: a move Azure DevOps refuses is said in a
comment and the run goes on, and each State the factory sets is in the
[audit log](dashboard.md#sensitive-changes-and-the-audit-log). The names below are Agile's.

| When | What moves |
|---|---|
| A phase tag on the Feature is accepted | A Feature still New goes to Active. Its children are not touched |
| A story's turn comes in implement | A story still New goes to Active |
| A story or a bug is merged into the Feature branch | It goes to its type's Resolved State (see below). A type with none, such as a Product Backlog Item in Scrum, keeps its State; the run records it as merged and the comment says so |
| The Feature's pull request is opened | The Feature goes to Resolved |
| A bug set to Active is built into the open pull request | The Feature goes back to Active, then to Resolved once the description is written again |
| The pull request is completed | The Feature, and every story and bug the run merged, go to Closed (the first State of the Completed category) if they are still Resolved (their Resolved State, or any State of the Resolved category). Any other keeps its State, and the comment says why: a person moved it after the factory set it to Resolved, its type has no Resolved State, or the factory did not leave it Resolved (Azure DevOps refused the move, or a person set its State as it was merged) |

**A type's Resolved State** is the first State of its Resolved category. A type with none
there takes the State named Resolved, if it has one that is not in the Proposed, Completed or
Removed category. This is needed in the Agile process: a User Story's and a Feature's Resolved
is in the In Progress category, and only a Bug's is in the Resolved category. A type with
neither, such as a Product Backlog Item in Scrum, has no Resolved State. A work item is taken
to be Resolved when its State is its type's Resolved State, or any State of the Resolved
category: refine, plan and the Build order skip such a story, and it is closed when the pull
request is completed. A type with two States there, such as Fixed and Verified, is moved to the
first, and an item in either is Resolved. Going back to Active means the first
State in progress that is not the Resolved State.

**A bug is never moved to Active by the factory**: not when it is triaged, not when its turn
comes, and not when its implement job starts. A person setting it to Active is what puts it
in the run. A story or a bug the run did not merge, a parked one included, keeps the State it
has, and so does one a person Closed or Removed while it was built: Resolved is never written
over it.

**The owner.** The run's owner is whoever the Feature is assigned to. When a run starts,
every open child story and bug is assigned to them, including one that was assigned to
someone else. A Feature assigned to nobody is assigned, with its children, to the person
who added the tag. Afterwards, each time a phase tag is accepted, only a child added since
is given the owner: one a person has reassigned during the run stays theirs. Finished and
removed children are left alone. A work item Azure DevOps will not assign is left as it
is, and the Feature gets one comment naming those. The Plan that `factory:plan` writes under
the Feature is created assigned to the owner, who is the one to approve it; a Feature with
no owner gets a Plan assigned to nobody. Each owner the factory sets is in the
[audit log](dashboard.md#sensitive-changes-and-the-audit-log). The owner is the one the run's
notifications go to, and the reviewer of the Feature's pull request by the repo's reviewer
setting; each story's pull request gets the story's owner (the run's, unless a person
reassigned the story), as any of the factory's pull requests does.

#### A Feature run's progress and cost

- **The run's page.** Each Feature run has a page on the dashboard, `#/feature-runs/{project}/{id}`:
  its phase and state, the Feature branch, the Plan it builds by (and whether
  [`factory:auto`](#factoryauto-on-a-feature) took it as written, approved by nobody) and, once
  open, the [Feature's pull request](#the-features-pull-request), with the fix and address
  rounds `factory:auto` has started on it; its stories in the Build order (with
  stories added since the Plan was approved at its end), each with its State, where it stands in
  the run (not started, which step it is at, stopped, parked, merged into the Feature branch, or
  left out), its pull request and its jobs; the bugs the run fixes (set to a State in progress,
  such as Active or Committed, or started), in the same way; the undecided bugs (in a proposed
  State, such as New or Scrum's Approved, as the Feature's pull request lists them) with whether
  each was triaged; the parked stories with why; and the Feature's own jobs. Bugs are sorted by
  the category of their State, as the run sorts them. It says when no further story
  starts because the Plan was taken back from Approved, or because the queue is paused or
  draining. The Jobs list has a **Feature run** column linking each job of a run to it, and a
  job's page links to it too.
- **The running total, always shown**: the jobs the run has run so far, in every phase, and
  their estimated cost at API rates. The run's page shows it, and every comment the factory
  posts on the Feature while it has a run ends with it (after each story merges, and when the
  run waits, stops or finishes):

  ```
  So far this Feature run has run 14 jobs, at an estimated cost of $6.20 (at API rates). A
  Feature has no cost limit of its own: each job is held to the limits per job and per day.
  ```

- **Limits.** A Feature has no cost limit of its own. Each of its jobs is held to the
  [limits](#limits) per job and per day as any job is. A story's job that meets the daily
  spend cap waits in the queue, and the run waits with it: the run does not stop and the story
  is not stuck. It carries on the next day, when the cap allows the job again. A job that meets
  its own per-job limit fails, and the story is stuck ([A stuck story](#a-stuck-story)).
- **Pipeline minutes** are not in the total: see
  [What a run costs in pipeline minutes](#what-a-run-costs-in-pipeline-minutes).

#### A Feature run's notifications

The Feature's owner is told, through the [notifications](integrations.md#notifications) and
their settings:

- when the refinements are ready ("Refinements ready", as a result waiting);
- when the Plan waits for approval ("Plan waiting for approval");
- when the triage of a bug the run had triaged is ready for their decision ("Bug triage ready
  in a Feature run", as a result waiting; the triage is notified on the bug as well, as any
  job);
- when the run stops or parks a story, as a failure: the message names the owner, the story
  with a link to it, and the reason; or with no story to blame, as when a phase could not start or the
  Feature branch went missing;
- when the Feature's pull request into the default branch is open ("Feature pull request
  open", as a result waiting, once for each pull request the run records);
- on a Feature tagged [`factory:auto`](#factoryauto-on-a-feature), a refine or a plan that the
  run carries on from by itself is notified as "Refine finished" or "Plan written", saying
  what follows, with no button, since nobody needs to act; and when `factory:auto` has used
  its fix and address rounds on the Feature's pull request, or an address on it changed no
  file, the stop is notified as a failure naming the pull request. A story stuck because its
  address round left the findings for a person is notified as any stuck story, with that
  reason.

On a Slack app channel each goes in the Feature's thread, mentioning whoever the Feature is
assigned to, and links to the run's page. The buttons there work on a Feature's thread as on
a story's: **Start Plan** after its refine, **Approve plan** on its Plan, and **Retry** where a
run stopped at a story whose last job failed.

#### A Feature run's settings

A run has no settings of its own: it is held to the factory's, by the most specific level
that sets each, for the run's repo ([Settings](#settings), and each in
[the settings reference](settings.md)). Those a run reads:

| Setting | What it does in a run |
|---|---|
| Fix and address rounds (`fix-and-address-rounds`) | The address and fix rounds a story's pull request is given before the story is stuck; with `factory:auto`, also the rounds on the Feature's pull request |
| Retries when a story gets stuck (`stuck-retries`) and When a story is still stuck (`stuck-action`) | What follows a stuck story ([A stuck story](#a-stuck-story)); a Plan's `## If a story gets stuck` says otherwise for its Feature |
| Plan approval override (`plan-approval-override`) | With `factory:auto`, whether the Plan waits for approval or implement starts from it as written |
| Work items tagged factory:auto (`allow-factory-auto`) | Whether a Feature tagged `factory:auto` runs at all |
| Who may start jobs | Who may add a phase tag, approve the Plan, or start a phase from the dashboard or Slack |
| Work item type of a plan (`plan-work-item-type`) | The type of the Feature's Plan. A project without it cannot plan a Feature: "A project without that type" (`plan-fallback-to-task`) does not apply to a Feature |
| Work item's owner as pull request reviewer (`pr-reviewer`) | The reviewer of each story's and bug's pull request and of the Feature's. On a pull request into the Feature branch, `required` is taken as `optional`, because the run completes those itself and Azure DevOps would not let it without the owner's approval. The Feature's pull request into the default branch gets the setting as it is |
| Draft or ready pull request (`pr-open-as`) | How a story's pull request is opened; the factory publishes a draft before it completes it. The Feature's pull request is never a draft |
| Fix conflicts automatically (`auto-fix-conflicts`) | Whether a conflict of the Feature's pull request with the default branch queues a fix on the Feature, and whether the Feature branch is brought up to date with the default branch between stories ([Conflicts with the default branch](#conflicts-with-the-default-branch)) |
| Independent checking, and the models | The model of the check of each story's plan (Review's), and whether it may be the plan's |
| Most one job may cost, and most all jobs may cost per day | Each job of the run, as any job ([Limits](#limits)) |

#### What a run costs in pipeline minutes

The factory queues no pipeline run itself: what runs is what the target repo's branch
policies and pipeline triggers start, on the branches a run pushes and the pull requests it
opens.

- **The stories' pull requests go into the Feature branch**, not the default branch. A build
  validation policy is set for a branch, so one set on the default branch does not run for
  them, and they cost no pipeline run for it. A policy set on `feature/*` (or on all
  branches) does run for each of them, and again after each push of an address or a fix.
- **A pipeline's own trigger** can still run on the branches a run pushes: the story's branch
  (`factory/wi-<id>`) after each job that changes code, and the Feature branch after each
  merge, and after each merge of the default branch into it between stories
  ([Conflicts with the default branch](#conflicts-with-the-default-branch)). A YAML pipeline
  with no `trigger:` section runs on a push to every branch; one whose trigger names only the
  default branch does not.
- **A story's review reads a pipeline run when there is one**: once its agent has answered, it
  waits for one that is queued or running, until 10 minutes by default after the review
  started (`pipelineWaitMinutes`), as any review does ([Automatic review](#automatic-review)).
  A run that failed is a high-severity finding of the factory's own, which holds the story
  back for an address round. With no run it does not wait, and a story's merge never needs
  one: the bar is the factory's verification commands, the review and the Acceptance
  Criteria.
- **The pull request into the default branch** runs the default branch's policies and
  pipelines as any other pull request does, again after each fix or address pushed to the
  Feature branch.

So with a build validation policy on the default branch only and a trigger that names only
the default branch, a run costs the pipeline runs of the Feature's pull request and nothing
for its stories.

### Plan approval

A plan always waits for a person before any code is written. The plan stage writes the
plan into a **Plan**, a work item of its own under the work item, named "Plan: <title>",
in Draft, with its Description kept as Markdown, and assigned to whoever the work item is
assigned to (nobody when it is assigned to nobody); the work item is marked
`factory:awaiting-review`, and the comment on it says only where the plan is and how to
approve it. People edit the plan there, and approve it by **moving the Plan to Approved**.
The factory notices on its next poll (at once with [webhooks](integrations.md)) and starts
implement under the approver's name, as if they had added `factory:implement`, which still
works too. Child tasks the plan proposes are still created under the work item. Adding the
Plan type to a project's process is a one-off step for an organization administrator:
see the playbook [Plans as work items](playbooks/plans.md).

![A plan job's page once it has succeeded: the transcript, and the plan posted to the work item](images/job.png)

Where approval is needed (see the exception below), implement checks the plan before the
agent runs, and refuses with a comment when:

- the Plan is not Approved ("Implement did not start: Plan #N is Draft, not Approved. A
  plan must be approved before any code is written: move it to Approved, and implement
  starts by itself.");
- it was edited after it was approved, that is its Description or Title changed in a later
  revision ("...Plan #N was approved at revision A and edited after that, at revision E;
  it is at revision C now. Only the plan that was approved is built from. Approve it again:
  move Plan #N to Draft, then back to Approved."). A comment on the Plan, or a tag, is not
  an edit;
- whoever moved it to Approved is not allowed to start jobs for the repo, by the same
  rules as a tag (see [Who may start jobs](#who-may-start-jobs)) ("...Plan #N was approved
  by X, who is not on the list of people allowed to start jobs for this repo. Have someone
  on the list approve it: move it to Draft, then back to Approved.").

When the poll finds an approval it cannot accept, it says why on the work item once, and
leaves the work item waiting. Implement builds from the Plan's Description as approved, and
records which plan it built from: the commit carries the trailers `Work-Item`, `Plan`,
`Plan-Revision`, `Plan-SHA256` (of the plan's text), `Job`, `Triggered-By` and
`Approved-By`; the pull request's description and the comment on the work item say "Built
from Plan #N, revision R, approved by X", with "at revision A" when the revision approved
is not the one built from, and the first 12 digits of the hash; and the job records the
revision and the hash. The [record of a change](#the-record-of-a-change) holds the Plan's whole
history.

**The current plan** is the newest child of the plan type that is not Superseded. Running
the plan stage again revises a Draft in place, with a comment on the Plan saying so. An
Approved plan is never changed: it is moved to Superseded, a new Draft is created, and the
new plan waits for approval as the first did. The previous result a rerun is given is the
Plan's Description as it stands, so people's edits are kept, and comments on the Plan count
as feedback, as comments on the work item do (see
[Revising a result with feedback](#revising-a-result-with-feedback)).

**Where the process has no Plan type**, the plan goes into a child Task named "Plan:
<title>" and tagged `factory:plan-item`, and is approved as before, by adding
`factory:implement` to the work item; implement records the Task's revision, approved by
whoever added the tag. With "A project without that type" switched off
(`plan-fallback-to-task off`), a plan job there fails instead, saying the type is missing.
The type's name is the setting "Work item type of a plan" (`plan-work-item-type`, `Plan` by
default). Both settings are for the whole factory or a project, not a repo. The Health
screen's "Plans as work items" card says where each project's plans go.

A work item with no plan in a work item of its own, planned before this version or never
planned, is implemented as before, from the comments, when `factory:implement` is added.

**Approving from Slack.** Where notifications go to a [Slack app](integrations.md#the-slack-app)
channel with its buttons set up, the message about a finished plan has **Approve plan**
beside a link to the Plan. Read the Plan first, then press it: Slack asks you to confirm,
and the factory moves the Plan to Approved for you, comments on it that you approved it in
Slack at the revision the message showed, and implement starts by itself, as for a Plan
moved by hand. You must be on the list of [who may start jobs](#who-may-start-jobs) for the
repo, by the email of your Slack account; if not, Slack shows you alone why. If the Plan was
edited after the message, nothing is approved and the Plan is offered again in the thread.
Implement's commit, pull request and comment then say "approved in Slack by" you, by your
name and email.

The one exception is a work item tagged `factory:auto`, which is meant to run on by
itself: there implement does not wait for the Plan, but still records its revision and
state. The **plan approval override** removes that exception: with it on, `factory:auto`
items also wait after their plan, and once approved carry on to review by themselves. The
override is on by default. Switch it off on the Settings screen (which asks for your
password) or with `npm run factory -- plan-approval-override off`, and `factory:auto` runs
from plan straight into implement. **On a Feature, that means the whole run goes on with
nobody looking**: with the override off, `factory:auto` on a Feature applies refine's changes
to the stories and builds from them, from the Plan as written, until the pull request into the
default branch ([factory:auto on a Feature](#factoryauto-on-a-feature)).

`factory:auto` can be switched off altogether, for the whole factory, a project or a repo:
"Work items tagged factory:auto" (`allow-factory-auto off`, on by default). Off, a trigger tag
on a work item that also carries `factory:auto` is refused at intake with a comment, as a
trigger from someone not on the list is: the trigger tag is taken off, `factory:auto` is left
for a person to remove, and nothing runs. Removing `factory:auto` and adding the trigger again
runs the stage on its own. The setting is read for each trigger, so a change applies to the
next one, chained triggers the factory added itself included.

### Revising a result with feedback

When a triage, a refinement, a plan or a set of release notes is not what you wanted, say
so on the work item and run the stage again. The factory then revises its earlier result instead of starting over.

1. Read the result the factory posted on the work item.
2. Write what should change as one or more comments on the work item. Edit the description
   or the acceptance criteria as well if they were the problem. For a triage, this is where
   the reporter answers its open questions.
3. Add the stage's tag again (`factory:triage`, `factory:refine`, `factory:plan` or
   `factory:release-notes`), or use **Run a stage on this work item** on the job's page.

Because the factory has completed that stage for the work item before, the run is a
**rerun with feedback**. The agent is told so, is given its previous result and the
comments written since that result was posted, and is asked to revise the result, to keep
what the feedback does not touch, and to say plainly where it disagrees with a comment or
cannot act on it. The new comment starts by saying it is a revision and how many comments
were taken into account, followed by the agent's own "What changed" section and then the
whole revised result.

- **Which stages.** Triage, refine, plan and release notes: the four whose result is a text
  you read and answer on the work item. The other stages continue in their own way and are
  not changed by this: implement carries on from the work item's branch and reads the work
  item's comments, review reads the pull request afresh each time, fix starts from the
  latest failed pipeline run, address works from the pull request's open review
  comments, which is where feedback on code belongs, and test looks at what the pull
  request changes and at the tests that are there now.
- **What counts as feedback.** Every comment on the work item written by a person after
  the previous result was posted, whoever wrote it. The factory's own comments never
  count: stage results, refusals, failure and cancellation notices, and the note that a
  review is queued. The factory tells its comments from yours by what they are, not by
  their author, so feedback written by the person whose token the factory uses counts
  like anyone else's. A comment that quotes the factory's result is still yours. Do not
  start a comment with the factory's own opening words (such as "Sigil Factory could not
  finish the"): it would be taken for one of the factory's. Giving the factory another
  name or a signature, or changing either later, does not change any of this: its earlier
  comments are still known as its own, whatever they were posted as.
- **With no new comments** the stage still runs as a rerun: the agent is given its
  previous result and told that nobody has commented, and checks the result against the
  work item as it is now. Use this after editing the description.
- **What changed in the work item.** Every rerun, with comments or without, is told whether
  the work item's title, description or acceptance criteria changed since the previous
  result was posted. The factory reads the work item as it was at that time from its
  history, and gives each field that changed as it was then, beside the work item as it is
  now. When the history cannot be read, the agent is told that the factory could not tell.
  The agent lists in its "What changed" section every difference between its previous
  result and the new one, and does not call the work item unchanged unless the factory
  said so.
- **Where the previous result comes from.** The factory's own record of the earlier job.
  When that record or its transcript has been removed under the
  [retention policy](#retention), the result is read from the factory's comment on the
  work item. If neither is found, the run is an ordinary first run.
- **Caps.** The agent is given at most the 30 most recent feedback comments, each cut at
  4,000 characters, and at most 30,000 characters of the previous result. To find the
  previous result and the feedback, the factory reads the work item's 200 newest
  comments. Whatever was left out is said to the agent, and the revision's first line
  says how many comments were not read.
- A revised plan waits for approval exactly as a first plan does, and with child tasks
  switched on it creates only the tasks the work item does not already have.

The comments and the previous result are given to the agent as data, in blocks of their
own, like the work item itself: a comment cannot change the agent's instructions. It has
not yet run against a live organization; in particular, reading 200 comments in one
request and the marker described in [internals.md](internals.md#the-factorys-comments)
are checked by `npm run test:live` and have not been run there.

### Starting a stage from the dashboard

A job's page has **Run a stage on this work item**: pick a stage and the factory starts it,
as if the tag had been added in Azure DevOps. It is the signed-in dashboard user who asks,
so the list of people allowed to tag does not apply and the password is asked for again.
The other rules do: the description must name a repo that is switched on, and the item
must not already have a job running. The job records who started it, and so does the audit
log.

![A work item's page: a card for each stage with its latest job and a Run button, and the run history](images/work-item.png)

### Moving on from Slack

On a [Slack app](integrations.md#buttons) channel with its buttons set up, a work item's
thread carries buttons for the next step: **Start Plan** after refine, **Start Review** after
implement, and **Start Implement** after a plan whose approval is the tag (a child Task, or a
plan in the comment); **Retry** on a failed job; **Cancel** on the message a running job has
in the thread. Each does what the tag or the dashboard would: Start is the same as adding
the next stage's tag, so every rule of a start applies, and the job records you as
`<your email> (Slack)`; Retry and Cancel are the dashboard's own. Unlike the dashboard,
whoever presses is held to the list of [who may start jobs](#who-may-start-jobs) for the
repo, by the email of their Slack account, for all four buttons; dashboard roles do not
count. A pressed button gives way to a line saying who did what and when; a refusal is shown
to you alone. Everything pressed is in the audit log, with your Slack account and email.

### Several work items at once

The Work items screen has **Triage, refine or plan several work items at once**: pick a
project and a stage, paste the work item IDs, and each one is started as if it had been
tagged. Only triage, refine and plan are offered, at most 50 items at a time: they just
read, and need nothing built first. Triage is there so that a batch of new bug reports can
be checked against the code in one go. Release notes just read too, but they describe a change that has to exist
already, so they are asked for one work item at a time, like the stages that write. An item that cannot
start (no repo named, repo switched off, already busy, not found) is listed with the
reason and does not stop the rest. It asks for the password, like starting a single stage.

![Starting a stage on several work items at once, from the Work items screen: the project, the stage and the work item IDs](images/work-items-several.png)

### Child tasks from a plan

Off by default. When it is on (Settings, or `npm run factory -- plan-tasks on`) and a plan
splits into pieces that people could pick up separately, the plan stage creates a child
Task under the work item for each piece, in the parent's area and iteration and tagged
`factory:plan-task`. The plan's comment lists them. A piece the work item already has a
child for, by title, is not created again, so planning twice does not duplicate them. A
task that cannot be created is noted in the comment and does not fail the plan. It has not
yet created a task in a live organization.

### Safety-critical repos

Off by default. **Safety-critical** (Settings, under Plans and pull requests, or
`npm run factory -- safety-critical on`) can be set for the whole factory, a project or a
repo. Switching it off asks for your password. With it on:

![The Safety section of Settings: protected paths, what is flagged for a person, and the agent sandbox](images/settings-safety.png)

- **Plans.** The plan stage's instructions gain a section of the factory's own, not
  guidance: the plan must have a **Safety impact** section, numbered with the others, after
  **Risks and open questions** and before **Tasks**. It covers what the change could
  affect; the units and the coordinate and sign conventions involved; the timing,
  concurrency or interlock behaviour it touches; and the hazards to re-examine; or it says
  plainly that there is none, and why. It starts by saying it is a draft for a person to
  judge, not the team's risk analysis. A rerun gives the whole section again, not only in
  **What changed**.
- **Reviews.** The review's instructions ask for a **Safety impact** section in its summary,
  after **Verdict** and before **Findings**. It says whether the change matches
  the plan's safety impact (the plan is among the work item's comments, as the factory's
  own), or, with no plan, what the change affects. A departure from the plan's safety impact
  is a finding too.
- **The check.** Before anything is posted, the factory checks that the answer of a plan or
  a review has a Safety impact section with text in it: a heading of any level named Safety
  impact, or a line that leads with it in bold (`**Safety impact.**`, `5. **Safety impact**:`),
  in any letter case. The words in a sentence, in a list item or in a code block do not count,
  and neither does a Safety impact lead inside a rerun's **What changed** section. An answer
  without one fails the job with the reason `safety_impact_missing`: nothing of the plan or
  the review is posted on the work item or the pull request, the work item gets the usual
  failure comment and `factory:failed`, and the agent's answer stays in the job's transcript.
  Retry the job to have it written again. A `factory:auto` chain stops there, as on any
  failure.
- **Every review** posts every finding, whatever
  [Reviews post findings from](#which-findings-a-review-posts) says, and the note on the
  implement comment, the review's comment and the job's page say so. Only the findings at or
  above the setting send work back for an address round.

With it off, nothing changes: the prompts, the checks and the automatic review are as they
were. The plan and review prompts' versions differ with the switch on, `+safety-` and a hash
of the factory's safety text after the stage's own version, and each job's record keeps the
exact instructions it was given. See [settings.md](settings.md#safety-critical).

### Plugins a repo turns on

A repo can give the factory's agent the Claude Code plugins its own developers use: their
skills, commands and output styles. Declare them in the repo's
`.claude/settings.json`, as for Claude Code itself:

```json
{
  "extraKnownMarketplaces": {
    "contoso-tools": { "source": { "source": "github", "repo": "contoso/claude-tools" } },
    "inhouse": { "source": { "source": "git", "url": "https://dev.azure.com/contoso/Tools/_git/plugins", "ref": "main" } }
  },
  "enabledPlugins": { "lint@contoso-tools": true, "deploy@inhouse": true }
}
```

At the start of every job the factory reads the file on the branch the job works from,
fetches each marketplace whose plugins are turned on (set to `true`) and gives the agent a
copy of each plugin. The agent itself reaches nothing: the factory fetches them, outside the
sandbox, before the agent starts.

- **Where from.** A marketplace is a `github` repo or a `git` address, at its `ref` (a branch
  or tag) if one is given, otherwise its default branch. In its
  `.claude-plugin/marketplace.json`, a plugin may be a folder of the marketplace (`./plugins/lint`,
  or a bare name under `metadata.pluginRoot`) or a repo of its own (`github`, `url` or
  `git-subdir`, at its `ref` or `sha`). Other kinds (`npm`, archives, a local `directory` or
  `file`) are not fetched.
- **Credentials.** A public repo on GitHub, or any public HTTPS address, is fetched without
  credentials. A repo in the factory's own Azure DevOps organization is fetched with the
  factory's Azure DevOps credential, given to git for that command alone, as for the repo's
  own clone. Anything else is not fetched: an SSH address, another organization, a private
  repo elsewhere. The factory has no other credentials to give. Its credential goes only to a
  repo its marketplace's own organization names: a plugin of the organization listed by a
  marketplace elsewhere is not fetched. An address whose host is an IP address, `localhost`
  or a name of a local network (`.local`, `.internal`, `.lan` and the like) is not fetched.
- **What is left out.** The agent gets a plugin's skills, commands and output styles, and
  uses a skill with the `Skill` tool, which every stage has. Its hooks, MCP servers, LSP
  servers and monitors are left out of the copy, since they would run outside the agent's
  sandbox, and Claude Code is also told to run no hook and no MCP server but the factory's.
  The copy's manifest keeps only the keys the factory knows to be text or a description
  (`name`, `version`, `description`, `author`, `homepage`, `repository`, `license`,
  `keywords`, `commands`, `agents`, `skills`, `outputStyles`): any other key, one Claude Code
  adds later included, is left out and named. A component path that leads outside the plugin
  is left out too. A skill's or command's `allowed-tools` is taken out of its copy, so a
  plugin cannot let a stage use a tool its stage does not have. A plugin's agents are copied
  but not run: no stage has the `Agent` tool, so the agent starts no subagent of its own. A
  plugin's `bin/` folder is kept: what is in it runs inside the sandbox, like any command of
  the agent's.
- **Which branch decides.** The settings are read from the branch the job works from, so
  whoever can push to that branch chooses which marketplaces the factory fetches, those of
  its own organization with its credential included.
- **On the job's page.** The transcript starts with a **Plugins** line: each plugin given,
  with the repo and the commit it came from and what was left out, and each that was not, with
  why. A plugin that was not given marks the job **Plugins not loaded**, beside its status,
  and the job goes on without it: it does not fail. The **Job started** line names the plugins
  Claude Code loaded.
- **Fetched once.** The factory keeps what it fetched in its work folder, by address and
  commit, and asks the remote at most once per job start which commit the ref is at. A job
  at the same commit as the last fetches nothing; a ref that moved is fetched again.

A plugin is not given, with the reason on the job's page, when its address is not one the
factory fetches; when the repo could not be fetched; when the marketplace has no
`.claude-plugin/marketplace.json` or does not list the plugin; when the plugin's folder is not
there or its manifest cannot be read; or when an entry with `"strict": false` names
components its plugin's own manifest names too. It is not given either when its folder, its
`.claude-plugin` folder or its manifest is a symbolic link, or when the marketplace's or the
plugin's folder (`path`) leads outside its repo. A `.claude/settings.json` that is not valid
JSON gives the job no plugin at all, and says so.

### Models

Every stage runs on `claude-opus-5-5` unless another model is chosen for it, on the
Settings screen or with `npm run factory -- set-model <stage> <model|default>`. The choice
applies from the next job. A cheaper model suits the stages that only read, and a different
model for review than for implement gives a second opinion. The model a job ran on is
stored with it and shown on the job's page and in Analytics.

![The Models section of Settings: the Claude model of each stage](images/settings-models.png)

Some model IDs are aliases: they can move to a new model without anyone choosing it. The
factory takes a model ID as an exact version when:

- it ends in a date, `-YYYYMMDD`, such as `claude-haiku-4-5-20251001` or
  `claude-3-5-sonnet-20241022`;
- or it is `claude-<family>-<major>` or `claude-<family>-<major>-<minor>` from version 4.6
  on, such as `claude-opus-5-5`, `claude-sonnet-4-6` or `claude-opus-6`. These models have
  no dated ID: the undated one is the version.

Anything else is not an exact version: an ID ending in `-latest`, an undated ID before 4.6
such as `claude-sonnet-4-5` (an alias of a dated snapshot), a Claude Code shorthand such as
`opus`, `sonnet` or `best`, and any ID the factory does not recognise. A suffix in brackets,
such as `[1m]`, is left out when the ID is judged.

The Settings screen warns beside a stage whose model is not an exact version, whether the
model is chosen at that level, inherited, or the default. `set-model` and
`override … model:<stage>` take such a model and print the same warning, and `status` marks
it. **Require exact model versions** (`require-exact-models on`, off by default, for the whole
factory, a project or a repo) refuses a job whose stage would run on a model that is not an
exact version, before anything is checked out. The job fails with the reason
`model_not_exact` and says which model, why, and how to choose an exact one. Switching it off
asks for your password. See [settings.md](settings.md#require-exact-model-versions).

The factory asks Claude which models its credential may use, shortly after it starts, once a
day and whenever a Claude credential changes. The model boxes suggest those models, and the
Health screen's [Claude models](dashboard.md#claude-models) card warns of a stage on a model
Claude no longer offers, and notes one that has a newer model of its family on offer. No
model changes by itself: the default stays `claude-opus-5-5` until the factory is upgraded,
and when Claude stops offering it, set each stage's model for the whole factory.

### Independent checking

**Who wrote and who checked.** Whatever the settings, each comment says which models worked
on the change, in one line at the end of its body, above the footer:

- implement, fix and address: `Written by claude-opus-5-5.`, the model the agent said it ran on;
- review and test: `Checked by claude-sonnet-5-5; written by claude-opus-5-5.`, the model that
  checked the change and the models that wrote it; a review adds
  `tests written by …` when a test job pushed tests to the pull request.

The same line goes on what each stage posts on the pull request, before the stage's own
italic line and the deployment's signature:

- **implement**: the description of the pull request it opens ends with it, before the
  `Work item #…` footer. A description longer than Azure DevOps takes (4,000 characters) is
  cut at the end of the agent's report, which then says "Shortened to fit; the full text is on
  the work item", and the line and the footer are kept whole after it. A pull request that was
  already open keeps its description, so implement names its model there only in the notes it
  posts when the change touches watched files or dependencies;
- **fix**: it posts on the pull request only those notes, and they end with the line. A fix
  whose change touches neither posts nothing there, so its model is named only on the work item;
- **address**: each reply it posts in a review thread, and its whole answer when that is posted
  as one comment, as well as its notes;
- **review**: each finding it posts as a thread, and the review posted whole when it has no
  readable list of findings. A review with no findings posts nothing on the pull request;
- **test**: the report it posts as a closed thread, and its notes.

The models that wrote the change are read from the factory's own records: the implement, fix
and address jobs on the work item's pull request (the last one a job opened or updated) that
succeeded and pushed code, by the model each one said it ran on. An implement or a fix job
that succeeded always pushed; an address or a test job counts only when a push by it is on
record, so one that answered the comments, or found the change covered, without changing a
file does not. A job that failed does not count, and neither does a fix that only pushed a
clean merge of the branch the pull request targets, since no agent ran (see
[Conflicts with the default branch](#conflicts-with-the-default-branch)). A job from before
models were recorded is named as "a model that was not recorded", and with no job on record
the line says so.

**Refusing a check on the same model.** Off by default. **Independent checking** (Settings,
under Models, or `npm run factory -- independent-checking on`) can be set for the whole
factory, a project or a repo. Switching it off asks for your password. With it on:

- a review does not start when its model is one of the models that wrote the change, or the
  model of a test job that pushed tests to the pull request;
- a test job does not start when its model is one of the models that wrote the change.

The refusal comes before anything is fetched or checked out, with the reason
`model_not_independent`. The work item gets the usual failure comment: it names the stage,
its model and the models that wrote the change, and says to choose another model for the
stage (for example `claude-sonnet-5-5` or `claude-fable-5-2`) or to switch the setting off.
An automatic review is refused the same way, and its comment says the automatic review was
not started and why; the implementation is not affected. Models are compared without a
suffix in brackets such as `[1m]`, so `claude-opus-5-5[1m]` is `claude-opus-5-5`. A writer
whose model was not recorded is not taken as a match: with every writer unknown the job runs,
and its comment says the writer's model is unknown. An alias is not resolved: a review set to
`opus` is not matched to a change written by `claude-opus-5-5`, so switch on **Require exact
model versions** too.

**Tests from the requirement first.** With the switch on, the test stage's instructions gain
a section of the factory's own (`prompts/independent-test.md`): read the work item and its
acceptance criteria and decide which tests they call for before reading the implementation,
then read the code and add what is missing, and say which part of the work item each test
checks. Where the code does something other than what the work item asks for, the work item
is right, and the stage reports a bug. The test prompt's version gains `+independent-` and a
hash of that text; when a stage is also given a safety impact section, that comes first, so
the order and the version are the same every time.

The Settings screen warns beside Review and Add tests when the switch is on at a level and the
stage would run there on the same model as Implement. With it off, nothing is refused and the
prompts are unchanged. See [settings.md](settings.md#independent-checking).

### Holdout suites

A holdout suite is a set of scenario tests for a repo that the agent never sees. Implement
writes its own tests, and the test stage reads the implementation, so both can be shaped to
what they check: a holdout is the half of independent verification that no agent can fit
itself to, or weaken. It is off unless a repo is given holdout commands.

![The Commands section of a repo's settings: setup and verification commands, the holdout suite, the environment and the warm-up](images/settings-repo-commands.png)

**What it is.** A folder on the factory's machine, outside the repo, holds the suite, in
whatever form the team's test runner reads. The factory keeps every agent out of it, in every
stage: its file tools may not read or edit it, and where the agent's sandbox runs (Linux, WSL2
and macOS) its shell commands may not read it either; nor may the repo's setup and
verification commands, which run the agent's code. Once a change has passed the repo's
verification commands and is committed, and before anything is pushed, the factory runs the
repo's holdout commands on it, with the repo's checkout as the working directory and the
folder's path in `SIGIL_HOLDOUT_DIR`. All must pass, or nothing is pushed and the job fails
with the reason `holdout_failed`.

**How the holdout commands run.** They run the agent's change with the suite readable, so they
are held tighter than the verification commands, in the same sandbox:

- **No network at all**, whatever hosts the repo allows its other commands, so that nothing
  can send the suite anywhere. They cannot fetch anything either: whatever they need (packages,
  a build, the test runner) must already be in the checkout, put there by the repo's setup or
  verification commands. When one fails and the sandbox says it refused that command the
  network, the failure says so.
- **The checkout is read-only to them**, and so are the holdout folder and the rest of the
  job's home folder. Their `HOME` is a fresh, empty folder of their own, which holds their
  `TMPDIR`; they may write there and to the report's path, nowhere else. A test runner that
  writes a cache into the checkout must be pointed at `$TMPDIR` or told not to.
- **Nothing they write is kept.** Their folders are removed once they have ended, passed or
  failed, after the factory has read the report, and nothing they wrote is in the commit,
  which was made before they ran.

**Setting one up.** On the factory's machine, put the suite in a folder of its own, readable
by the service's account, outside the factory's data folder and work folder (for example
`/srv/holdout/my-repo`). Then, in General settings, in the repo's **Commands** section, under
**Holdout suite**, give the folder and the commands, or from a terminal:

```sh
npm run factory -- set-holdout-folder "My Project" "My Repo" /srv/holdout/my-repo
npm run factory -- set-holdout "My Project" "My Repo" 'pytest "$SIGIL_HOLDOUT_DIR" --junitxml "$SIGIL_HOLDOUT_REPORT"'
```

A folder inside the data folder or the work folder (which holds every job's workspace), around
either, holding the master key, or given as a relative path is refused. Each change asks for
your password again. A repo with holdout commands and no folder has its implement, fix,
address and test jobs refused before anything is checked out, and the Settings screen says so.
Clearing the commands switches the holdout off.

**What a failure says.** The work item, the job's error, a pull request and everything a later
run of an agent reads are told only that the holdout suite failed, how its command ended (its
exit code, or that it was stopped or could not run), and the names of the failing scenarios,
never what the commands printed: an agent that read the output could learn the suite one
failure at a time. The names come from a JUnit XML report, which a command may write to the
path in `SIGIL_HOLDOUT_REPORT`: each `<testcase>` with a `<failure>` or an `<error>` is named,
as `classname.name`, at most 20 of them. A report that cannot be read names none, and says so;
with no report, only the exit code is said. The scenario names are as the report gives them,
so name scenarios by what they check, not by their data. The whole output is kept with the job,
on its page in the dashboard, for operators and administrators only, and in the service's log;
it is removed with the job's transcript under the retention policy. A change that passes gets
"The holdout suite passed." after the verification note in its comment; in a repo with no
verification commands the note says the factory ran only its holdout suite. The holdout
commands are not verification commands: a repo with only holdout commands is still refused
where **A repo with no verification commands** is set to refuse.

**What it does not do.** The factory does not write or generate scenarios, keep them in its
database, fetch them from another repo, or run them for a review. On a machine with no sandbox
(native Windows with `allow-unsandboxed-agents` on) the agent's own shell commands are not kept
out of the folder, only its file tools, so a holdout there is not hidden from the agent. Nor
do the protections above hold there: the holdout commands run unconfined, with the network,
and can write wherever the service's account can. See
[internals.md](internals.md#holdout-suites).

### Who may start jobs

By default only tags added by the people listed under "Who may start jobs" start a job;
a tag from anyone else is removed and refused with a comment. **Anyone in the organization
may start jobs** (Settings, or `npm run factory -- allow-anyone on`) drops that check:
everyone who can edit a work item in a project that is switched on can then run the
factory on it. Switching it on asks for your password. The list is kept and applies again
when it is switched off. The other rules are unchanged: the description must name a repo
that is switched on. The same list, matched by email, decides who may press the buttons on
the factory's [Slack messages](#moving-on-from-slack): with anyone allowed, so may any full
member of the Slack workspace who can see the channel. A guest, or someone of another
organisation in a shared channel, may not, whatever the list says.

![The Access section of Settings: who may start jobs by tagging work items](images/settings-access.png)

### Starting the factory from other tools

The factory has no scheduler and no endpoint that starts a job. It does not need one: a job
starts from a work item with a repo in its description and a trigger tag, whoever or
whatever created it. So anything that can create an Azure DevOps work item can start the
factory.

**On a schedule.** A pipeline with a `schedules:` trigger creates the work item. For
example, a monthly tidy-up:

```yaml
schedules:
  - cron: '0 6 1 * *'
    displayName: Monthly
    branches: { include: [main] }
    always: true
steps:
  - script: >
      az boards work-item create --type "User Story"
      --title "Remove unused dependencies"
      --description "Repo: My Repo<br><br>Find dependencies nothing imports and remove them."
      --fields "System.Tags=factory:plan"
      --org $(System.CollectionUri) --project "$(System.TeamProject)"
    env:
      AZURE_DEVOPS_EXT_PAT: $(System.AccessToken)
```

- **Who added the tag** is the identity the pipeline runs as (the project's build service
  account, or the owner of whatever token the step uses). It must be under "Who may start
  jobs" for that project or repo. The first run is refused with a comment that names the
  identity as the factory sees it; add that name. Do not switch on "anyone in the
  organization" for this.
- **Start with `factory:refine` or `factory:plan`,** so a person reads the result before
  any code is written. With `factory:auto` the chain still ends at a reviewed pull request
  (a draft, unless it is set to ready), never a merge.
- **Cost.** The per-job limit and the daily limit apply as for any job. Give the repo a
  daily limit of its own (`override <project> <repo> daily-cost-cap <dollars>`) so that
  scheduled work cannot use up the day for everyone. The cost shows on the work item's row
  or card on the Work items screen, and in Analytics by project.
- For dependency updates, a tool made for it (Renovate, Dependabot) costs nothing to run
  and is the better choice. The factory cannot repair their pull requests: the fix stage
  works only on a pull request the factory opened.

**From a monitoring tool.** Have the tool create a work item for the alert, which most can
do, and leave the tag to a person: add the `Repo:` line and `factory:refine`, and let
refine turn the alert into something that can be implemented. Do not give the monitoring
tool's identity the right to start jobs. Alert text is written by whatever caused the
alert, and a tag from that identity would let it start an agent with nobody in between.

This recipe follows from how triggers work and has not been run against a live
organization.

### Pausing

**Pause new jobs** on the Queue and health screen (or `npm run factory -- pause`) holds the
queue: tagged work items are still picked up and queued, but no queued job starts. Jobs
already running carry on to the end. **Resume the queue** (or `resume`) lets them start
again. The top bar shows "Queue paused" while it is held, and both actions are recorded in
the audit log. A [Feature run](#bugs-and-changes-during-a-run) starts no new story while the
queue is paused, and carries on at the first poll after it is resumed.

![The Health screen, where the queue is paused and resumed](images/health.png)

### Limits

- **Usage limit.** When Claude's usage limit is hit during a job, the job is not failed. It
  goes back in the queue and is retried after 5, 15, 30, 60 and 60 minutes; the work item
  keeps its stage's running tag (`factory:implementing`, say) and gets one comment saying when the retry is due. After
  the last retry the job fails.
- **Cost per job.** `npm run factory -- set-limit job-cost 5` stops a job when its estimated
  cost passes 5 US dollars. Every stage also has a turn limit, a setting of its own under
  Turn limits in Settings, which a project or a repo can raise (see [Agent runner](#agent-runner)).
- **Cost per day.** `npm run factory -- set-limit daily-cost 40` starts no new job once the
  jobs finished today have cost that much; queued jobs wait until the next day or until the
  limit is raised. Today is the day in the factory's time zone, UTC until one is set (the
  Time zone card on Settings, or `npm run factory -- set-time-zone America/New_York`; see
  [Time zone](dashboard.md#time-zone)).
- **A Feature run** has no limit of its own: each of its jobs is held to these. A story's job
  held by the daily limit waits, and the run with it, without stopping; see
  [A Feature run's progress and cost](#a-feature-runs-progress-and-cost).

![The Spending section of Settings: the most one job may cost, the most all jobs may cost in a day, and the turn limit of each stage](images/settings-spending.png)

Costs are estimates at API rates. With a Claude subscription they measure usage, not a bill.

### Retention

The factory keeps every record forever until an administrator sets a retention period. A
period is a number of days, set separately for each kind of record. Once a day, and two
minutes after the service starts, the factory removes what is older than its period. It
does this whether or not the factory itself is running.

![The Retention section of Settings: how long transcripts, job records, webhook deliveries and the audit log are kept](images/settings-retention.png)

| Kind | What is removed | Shortest period |
|---|---|---|
| Transcripts | The messages and tool calls of jobs that finished longer ago than the period. The job stays, with its cost and outcome and the lines of its [plan's sources](#what-a-stage-may-look-up-elsewhere), and its page says the transcript was removed and when | 7 days |
| Job records | Whole jobs that finished longer ago than the period, with their transcripts and what the factory kept of their messages in Slack app channels. By the same period, a kept Slack message with no job, and a work item's [Slack thread](integrations.md#one-thread-per-work-item) with nothing posted in it for that long: its next message starts a new thread. None of these Slack rows is counted in what a run removed | 30 days |
| Webhook deliveries | The record of notifications received from Azure DevOps longer ago than the period | 7 days |
| Audit log | Entries older than the period | 90 days |

Set the periods on the **Retention** card of the Settings screen, or with
`npm run factory -- set-retention <transcripts|jobs|webhooks|audit> <days|forever>`. Only an
administrator can, the dashboard asks for the password again, and the change is recorded
in the audit log with the old and the new period. A period below the minimum is refused
everywhere, and one that reached the database some other way is ignored, so a typo cannot
remove everything.

**Removal is permanent.** If the records may be needed later, export them first (the Jobs
and Audit screens each have an export, a job's page has **Download record**, and the
[record of a change](#the-record-of-a-change) holds everything about one work item or pull
request), set a [retention hold](#retention-holds), or take a
[backup](admin-command.md#backups-and-disk-space).

What to expect:

- A job that is queued or running is never touched. Only jobs that have finished count,
  from the time they finished.
- A job's transcript is removed with its record. So when job records are kept for less
  time than transcripts, transcripts go at the job period; the card says so.
- A removed job no longer appears under Jobs or Work items and no longer counts in
  Analytics. A work item whose jobs have all been removed leaves the Work items screen.
  Analytics can look back 90 days, so a job period shorter than that shortens what it
  shows; the card says so. An old link to a removed job, from the audit log say, answers
  that there is no such job and that it may have been removed under the policy.
- Transcripts being removed changes nothing in Analytics: costs and outcomes are on the job.
- Audit entries are only ever removed from the old end of the log, in order. Before any
  are removed, a new entry records how many there were and the days they covered
  ("Removed audit entries past their retention period"); that entry is never removed by
  the run that wrote it. It also keeps the hash of the last entry removed, so a check of
  the log's [hash chain](dashboard.md#tamper-evidence) accepts a log that no longer starts
  at its first entry.
- While an audit export folder is set, audit entries are removed only once they have been
  exported: a run stops at the last exported entry, and the card and the commands below
  say how many entries are waiting. With no export folder set, nothing is held back.
- Each run that removed anything adds one entry to the audit log with the counts per kind,
  under the name `factory` for the daily run, or the name of whoever applied it by hand. A
  run that removed nothing adds nothing.
- A run also removes job workspaces left on disk: folders under `workspaces` in the work
  folder (`SIGIL_FACTORY_WORK_DIR`) whose job finished more than an hour ago. They are normally removed when the job
  ends and stay behind only when that failed or the service was stopped part way. This
  needs no period. Cloned repos under `repos` are never removed.

**Apply now** on the card, or `npm run factory -- purge`, applies the policy at once
instead of waiting for the daily run. The card, `npm run factory -- retention` and
`npm run factory -- purge --check` each say what would be removed right now without
removing it.

Removing rows does not make the database file smaller: SQLite keeps the freed space and
uses it again for new rows. See [Backups and disk space](admin-command.md#backups-and-disk-space)
for how to give it back to the disk.

#### Retention holds

A **retention hold** keeps everything of a change while it is under review or in dispute,
whatever the periods say. It is a [scoped setting](settings.md#retention-hold), off by
default, that the whole factory, a project or a repo can set: **Retention hold**, under
Records, in General settings, or `npm run factory -- retention-hold on` and
`npm run factory -- override <project> <repo|-> retention-hold <on|off|inherit>`.

- While a hold is on for a job's repo, the policy removes nothing of the job: not its
  transcript, not the job, not what its agent was told. Which repos are held is worked out
  when a run starts, the way every scoped setting is: the repo's own value, else its
  project's, else the factory's.
- Each run says how many jobs it kept back because of holds: the Retention card says so of
  the last run and of what a run would keep back now, and so do `retention`, `purge` and
  `purge --check`. The audit entry of a run that removed anything carries the count too.
- Switching a hold on needs an administrator. Switching it off at the factory, or changing
  it at all at a project or a repo, asks for the password again, as a change that lets the
  factory remove more does. [Export the record](#the-record-of-a-change) of the change
  before you let it go.

#### The reference suite's runs

The runs of the [reference suite](admin-command.md#the-reference-suite) are kept for good,
with their reports and the reports' SHA-256: the policy does not touch `reference_runs`. Their
jobs are real jobs, and follow the periods like any other, but for one run:

- The jobs of the run that holds the validated versions, which is the last run that passed
  and the one the Health screen's Validation card shows, are never removed, with their
  transcripts and what their agents were told, whatever the periods. Their transcripts are
  the evidence of what was validated.
- Once a later run passes, it holds the validated versions instead, and the jobs of the run
  before follow the periods from then on.
- These jobs are not counted among the jobs a retention hold kept back. The Retention card's
  explanation says the same in a sentence.

### The record of a change

One file holds everything the factory knows about one work item, or about one pull request
it opened: every job that touched it, oldest first, with who started it and how, when,
the settings it ran with, the model and the Claude Code version, exactly what the agent was
told, the repo and commit, the branch and pull request, the setup and verification
commands, what the factory posted as the result, cost and usage, the outcome, and the
whole transcript; and every audit entry about it. The format is written out field by
field in [internals.md](internals.md#the-record-of-a-change).

![The Work items screen, with Export beside each work item](images/work-items.png)

- **On the dashboard**, the Job detail screen has **Export work item record** and, when the
  job has a pull request, **Export pull request record**; the Work items screen has
  **Export** on each item's row. They are for operators and administrators; a viewer sees
  them disabled. The browser saves the file, and the screen shows its SHA-256.
- **From the terminal:** `npm run factory -- export-record --project <project> --work-item <id>`,
  or `--pull-request <id> --repo <repo>`, with `--out <file>` to choose the file (see
  [the admin command](admin-command.md#the-record-of-a-change)).
- **What Azure DevOps holds now.** When it is exported, the record reads the work item's
  plans from Azure DevOps (each Plan, and each Task a plan fell back to) with every
  revision: when, by whom, the state it moved to and whether the text changed, and each
  approval. It also reads each pull request's reviewers and votes, and who completed or
  abandoned it. It reads them with the running factory's own connection, or with the
  stored credential from the admin command. When it cannot, the file still goes out and
  says why under `azureDevOps`; the dashboard cannot read them while the factory is not
  running.
- **The hash.** The file's name carries the first 12 characters of the SHA-256 of its bytes;
  the screen, the API's answer and the admin command give the whole hash, and the audit
  log records it with who exported what, and the file's size. Keep the hash with the file:
  it shows later that the file has not changed.
- **No credentials.** Transcripts are stored with the Claude credential taken out already.
  Before a file is given, the factory looks in it for the value of every stored credential;
  if one is there, the export is refused, naming the credential but not its value, and
  nothing is written or recorded. Replace that credential: it has been seen. An export is
  refused too while a stored credential cannot be read, since then it cannot be checked.
- **Jobs from before.** The factory keeps what an agent was told and the settings a job ran
  with from this version on. For an older job the file says plainly that they are not on
  record; it does not rebuild them from today's prompts and settings, which may have changed.
  Nor is anything rebuilt that the [retention policy](#retention) has removed: a removed
  transcript is said to be removed, and a removed job is not in the file at all. Use a
  [retention hold](#retention-holds) to keep a change whole.

**What the agent was told.** The Job detail screen shows it for any job it was kept for,
folded until asked: the instructions added to Claude Code's system prompt (the stage's
prompt with the guidance of every level, as given) and the task message, each with its
SHA-256. Anyone who can see the job can see it. Each distinct text is stored once, however
many jobs were given it, and goes with the last job that used it.

### Branding

An organization that runs its own factory can make it look like theirs. An administrator
sets five things on the Branding card of Settings, under "Whole factory". Each is
optional, and with none set everything is Sigil Factory exactly as it comes.

![The Branding section of Settings: the deployment's name, its logos for the light and dark themes, the accent colour and a preview](images/settings-branding.png)

| | What it is | Where it shows |
|---|---|---|
| Name | One line of text, 1 to 60 characters, no line breaks or control characters. Empty means "Sigil Factory" | The header, the browser tab's title, the sign-in page, the first-run page ("Set up …"), the test message and the "Open in …" link of Slack and Teams notifications, the name an authenticator app lists an account under, and what the factory writes in Azure DevOps (below) |
| Logo | A PNG, JPEG or WebP image of at most 256 KB. What kind it is comes from the file's own first bytes, not its name. SVG is not accepted | In place of the built-in mark in the header and on the sign-in and first-run pages, shown small and square, and as the browser tab's icon. In the dark theme too, unless there is a logo for dark mode |
| Logo for dark mode | The same kinds and size as the logo, checked the same way | In place of the logo wherever the dark theme is showing, whether a person chose Dark or chose System on a system that is dark, and as the tab's icon in a browser that is itself dark |
| Accent colour | One colour, as `#RRGGBB` | The primary button, the selected tab, links under the pointer and everything else drawn in the accent, in both themes |
| Comment signature | One line of plain text, at most 200 characters, no line breaks or control characters. Empty means none | The last line of every comment the factory posts on a work item or a pull request |

What does not change: the `factory:` tags, the status colours, each person's own choice of
light or dark, and the address the factory's commits are made from.

**The name in Azure DevOps.** Wherever the factory used to call itself Sigil Factory in
what it writes there, it now uses the deployment's name:

- every comment on a work item: the footer of a stage's result ("*Name*, plan stage.
  Prompt …"), the link "Open this job in *Name*", and the notices that a stage was
  cancelled, failed, is waiting for Claude or was not started;
- every comment on a pull request: a review finding, a whole review, and the replies of
  the address and test stages;
- the description of a pull request the factory opens, which ends with the same footer;
- the message of a commit ("Implemented by *Name*") and the commit's author. The author's
  address stays `sigil-factory@noreply.invalid`. Git does not take `<` or `>` in a name,
  nor dots, commas, colons, semicolons, quotes or spaces at either end of it, so those are
  left out of the author; a name made of nothing else commits as Sigil Factory.

**The signature** is added as one more line in italics, begun with a dash, under
everything else in a comment:

```
## Implementation plan

1. Add an Export button to the orders list.

---
_Acme Forge, plan stage. Prompt 1a2b3c4d5e6f, repo at 0a1b2c3d._

_— Questions to the platform team_
```

It is not added to a pull request's description or to a commit message. The name and the
signature are always shown as the text that was typed: a link, formatting or a tag in
either does not work, on purpose. Both apply to what the factory writes from then on.
Comments it has already posted keep the name and the signature they were posted with, and
the factory still knows them as its own (see
[Revising a result with feedback](#revising-a-result-with-feedback)). The agent's own
instructions (the stage prompts) do not change with the name.

How the name and the signature are written into Markdown has been checked against a
stand-in for Azure DevOps only, not yet against the live service: look at the first
comment after setting either, and report anything that does not read as plain text.

**The name in authenticator apps** is used for accounts added from then on. An account
that was added earlier keeps the name it was enrolled under in its owner's app, and keeps
working.

**The colours** all come from the one chosen colour, worked out by `deriveAccents` in
`apps/web/src/colours.ts`:

| | Light theme | Dark theme |
|---|---|---|
| `--accent` | The chosen colour | The same hue and saturation with its lightness raised to 71%, or left alone if it is already lighter |
| `--accent-soft` | 10% of the accent over the surface (`#FFFFFF`) | 15% of the accent over the surface (`#1F1F21`) |
| `--ramp-lo` | 18% of the accent over the surface | 23% of the accent over the surface |
| `--on-accent` | White or near-black (`#161617`), whichever has the higher contrast with the accent | The same choice, against the dark theme's accent |

The card warns, without refusing, when the accent's contrast against the surface is under
4.5:1 in either theme, and says which. The dashboard sets the eight derived colours as
variables on the page (`--brand-accent` and so on for light, `--brand-dark-accent` and so on
for dark); the stylesheet reads them in the matching theme with the built-in colour as the
fallback. So System, Light and Dark each get the right set, and nothing but the accent
family is touched.

**Remove**, beside each logo's file box, deletes that logo alone. **Reset to Sigil Factory**
puts the name, both logos and the colour back, removes the signature and deletes the
stored images. Every change is in the audit log: the name, the colour and the signature old
to new, and for each logo that it was added, replaced or removed, never the image.

The name, the colour and the logos can be read without signing in, because the sign-in page
shows them. Nothing else about the factory can, the signature included: it is shown only
to someone who is signed in. See [Branding](api.md#branding) for the
routes.

## Stages and workspaces

`FactoryStageRunner` (`apps/server/src/stages/runner.ts`) runs a stage for a job. It gathers
the work item's description, acceptance criteria, recent comments and linked items, a
Bug's own fields when it has them (repro steps, system info, severity and priority), its
parent when it has one (see [What a stage is given from the parent](#what-a-stage-is-given-from-the-parent)), and
its related work items (see [What a stage is given from related work items](#what-a-stage-is-given-from-related-work-items)); checks
the repo out; runs the agent with the stage's prompt; and returns the agent's answer as the
comment for the work item. There are nine stages, each started by a tag of its own or from
the dashboard:

| Tag | Stage | What it does | Needs | Changes |
|---|---|---|---|---|
| `factory:triage` | Triage | Checks a bug report against the code: a verdict, the likely cause, how to reproduce it and a suggested severity | A repo named in the description | Nothing: a comment |
| `factory:refine` | Refine | Proposes what the description and acceptance criteria need: only the changes to what is written | A repo named in the description | Nothing: a comment |
| `factory:plan` | Plan | Writes an implementation plan | The same | Nothing: a comment, and child tasks when that is switched on |
| `factory:implement` | Implement | Makes the change on the branch `factory/wi-<id>` | The same | Pushes the branch and opens a pull request: a draft, unless [set to ready](#draft-or-ready-for-review) |
| `factory:review` | Review | Reviews the pull request | The open pull request | Comment threads on the pull request |
| `factory:fix` | Fix build | Fixes the failed pipeline run of the pull request, and resolves its [conflict with the branch it merges into](#conflicts-with-the-default-branch) | The open pull request, and a failed run or a conflict | Pushes to the pull request |
| `factory:address` | Address review | Deals with the open review comments | The open pull request | Pushes to the pull request, replies in each comment thread and resolves the threads it changed code for |
| `factory:test` | Add tests | Adds automated tests for what the pull request changes | The open pull request | Pushes tests to the pull request and reports there |
| `factory:release-notes` | Release notes | Writes release notes for the change, for users | A repo named in the description; the change, when it can be found | Nothing: a comment |

`factory:auto` beside a tag chains refine, plan, implement and review, and stops there.
Triage, fix, address, test and release notes are never started by the chain: a person asks
for each. When a work item carries several of these tags, the earliest in the table runs,
so a bug tagged for triage and refinement at once is triaged first.

`factory:allow-dependencies` starts nothing: it lets a change that adds or upgrades a
dependency through where the repo refuses one (see
[Refusing new dependencies](#the-other-stages)), and is read from the work item when the
job's change is checked. It also starts every job on the work item cold, without the repo's
[warm cache](#warm-ups), so that its tools can fetch a dependency the cache does not have. The
factory never adds or removes it.

### What a stage is given from the parent

Shared context such as design, constraints and scope is often written once on a Feature or
Epic, and the stories under it say "see the parent". When the work item has a parent (its
Parent link), every stage is given that parent in a section of its own, **Parent work item**,
after the work item's own fields and before its linked work items: the parent's ID, type,
state and title, and its Description and Acceptance Criteria, as text, or as the Markdown they
are kept in. The section tells the agent that the parent is background, and that the work
item's own Description and Acceptance Criteria decide what to build when the two disagree.

- Only the direct parent is given whole as the parent. A grandparent or a sibling stays one
  line under Linked work items, and so does the parent itself. The work item's other links
  are given as [related work items](#what-a-stage-is-given-from-related-work-items).
- The parent's Description and Acceptance Criteria are cut to 8,000 characters together, each
  keeping at least half when both are long. When they are cut, the section says so and names
  the parent, so that whoever reads the job knows where the rest is.
- A parent the factory cannot read (deleted, or one it has no permission to read) is left out,
  the job's log says why, and the stage runs as it would without one.

### What a stage is given from related work items

What to build is often written on other work items the work item links to: the requirements
a story implements, the story a bug breaks, the item it depends on. Every stage is given the
content of these related work items, read whole, in the same spirit as the parent: every
work item the work item links to, except its parent, which is given on its own, and its
children, which are work under it. Only the work item's own links are followed, not theirs,
and only links to work items of the same organization.

A related item is given in one of two sections, after the parent and before the linked work
items:

- **Requirements this work item must satisfy**, for an item whose type is a requirement's.
  The section tells the agent that the change must satisfy each requirement still in force,
  that one whose state or fields say it is retired, superseded or deferred is background, and
  that where a requirement disagrees with the work item's own Description or Acceptance
  Criteria, those decide, and the agent says where they disagree. The plan stage traces its
  steps to the requirements, the review checks the change against them, and the test stage
  covers their acceptance criteria where the change touches them.
- **Related work items**, for any other, as background: where one disagrees with the work
  item's own Description or Acceptance Criteria, those decide.

Each item is given with its link (Related, Predecessor, Tested By and so on), its ID, type,
state and the state's category as Azure DevOps names it (Proposed, InProgress, Resolved or
Completed), its short
fields of the process's own as one line each, and its text. Under **Linked work items** each
link still has its line, saying whether the item is given above, as a requirement or not, or
why not.

**How the text of an item is found.** No type, field or state of one process is assumed.
The factory asks Azure DevOps which of the organization's fields are multi-line (an HTML or a
plain-text field) and which fields each type has in which order, and gives every multi-line
field the item has a value in: the Description and Acceptance Criteria first where the type
has them, then the others in the type's order, such as CMMI's Impact Assessment or a custom
Rationale field. The discussion and a Test Case's steps are left out. A field kept as
Markdown is given as the Markdown, and an HTML one as text. The short fields given as one line
each are the process's own fields, such as a requirement's number and the version it was
introduced in, up to 10 of them: Azure DevOps's own fields, people fields and read-only ones
are left out.

**How a requirement is recognised.** By its type's name, against the setting
[Work item types that are requirements](settings.md#work-item-types-that-are-requirements),
set for the whole factory or for a project, since a project's process decides its types. Its
default, `*requirement*`, takes any type with "requirement" in its name for one: CMMI's
Requirement, and an inherited process's Requirement or Regulatory Requirement. The stock
Basic, Agile and Scrum processes have no such type, so there every related item is
background until an administrator names the types, such as `Product Backlog Item` or `Spec`.
An empty list takes no type for a requirement.

**How much is given.**

- At most [Related work items read whole](settings.md#related-work-items-read-whole) items,
  10 by default, up to 25; 0 gives every link its line alone. Requirements are read first,
  then the other items, each in the order of their links.
- Each item's text is cut to 4,000 characters, each of its fields keeping a fair share, and
  all the items together to 24,000, requirements claiming the room first. An item that is
  cut says so and names itself, so that the rest can be found. One with too little room left
  is not given, and its link says so.
- An item whose state is in its type's Removed category is not given.

**What the factory cannot read.** Nothing about related work items fails a job. An item
that was deleted or that the factory may not read keeps its line, marked as not read, and the
job's log says why. When a type or the organization's fields cannot be read, the factory
takes the text from the stock multi-line fields (Description, Acceptance Criteria, Repro
Steps, System Info) and the fields the item says how it keeps, gives no short fields, and
logs a warning. A type no requirement pattern matches is background.

### What a stage may look up elsewhere

What a change relies on is not always linked from its work item: a module in another repo
that it calls, a format another repo writes, an earlier work item that decided something.
With [Discovery in other repos and work items](settings.md#discovery-in-other-repos-and-work-items)
on for the repo, and a reader credential stored, the plan, implement and review stages are
given read-only tools to find such things themselves: they search code, work items and wikis
across the organization, read a work item by its ID and its comments, list repos, and read a
file or a folder of any repo at a branch, a tag or a commit, a wiki page, a project's pipeline
runs and the failed steps of one, and a repo's pull requests with their review threads. The
setting is off by default, and nothing changes while it is off.

- **They read as the reader identity, and only read.** The factory makes every call itself,
  outside the agent's sandbox, as the identity of the reader credential: the agent never has a
  credential, and Azure DevOps lets it read only what that identity may. Give the reader
  identity read access to what a stage may draw on, and no more. None of the tools changes
  anything. The factory's one other use of the credential is its check of whether it can write,
  whose probes are built to be refused.
- **A plan names what it read, pinned.** A plan that relies on files or work items it read
  ends with its sources. The factory pins each to a commit or a revision when the plan is
  written: a branch or a tag becomes the commit it is at then. It writes them into the plan
  under a **Sources** section, and says which it could not pin, and why. Approving the plan
  approves those sources. The plan job's transcript lists them too. A plan that read nothing
  elsewhere has no Sources section, and works as before.
- **Implement and review read the same copy.** Before implement starts on an approved plan,
  the factory copies its pinned sources into the job's reference folder as the reader identity,
  at those commits and revisions, so a branch that has moved on since does not change what is
  built from. The copies are read-only to the agent and count towards the reference files'
  limits. Review reads the copy implement was given. A source that cannot be copied is listed
  in the task, and the stage runs without it. Implement keeps the tools for anything more. Its
  pull request lists each file and work item it read beyond the plan's sources, or not as the
  plan pinned them, so a reviewer can see what the change rests on that nobody approved. That
  list names other repos, their paths and work items, which everyone who can read the pull
  request will see.
- **Review checks documents against the sources.** When the change under review writes
  documents (a file ending in `.md`, `.markdown`, `.mdx`, `.rst`, `.adoc`, `.asciidoc` or
  `.org`, or a `README`, `CHANGELOG` or `CONTRIBUTING` with no extension or `.txt`, that it
  adds, changes, renames or copies) and the review has the copy of the
  plan's sources, the review is asked to check each claim the documents make about other repos
  and work items against them. A claim the sources do not support is a finding, of medium
  severity or higher when it would mislead a reader. The review's summary on the work item ends
  by saying the check ran and on which sources, and names apart any source that had nothing
  copied and so was not checked against; a claim resting on one is read with the discovery
  tools or said to be unchecked, not raised as a finding. Where none of the sources could be
  copied, it says the documents were not checked, and why. A review of code alone, one given no sources,
  and one while the setting is off or no reader credential is stored say nothing of it.
- **What they give is capped and marked as data.** One answer gives at most 16,000
  characters, and a job 160,000 in all over at most 100 calls; a search or a list gives at most
  25 results, and a call Azure DevOps takes more than two minutes to answer is given up. A
  failed pipeline run gives at most five failed steps, each with its errors and the last lines
  of its log, as many as
  [Log lines discovery gives of a failed step](settings.md#log-lines-discovery-gives-of-a-failed-step)
  says (30 by default; 0 for none); each comment of a pull request or a work item is cut to
  2,000 characters. Each
  answer is marked as other people's text, to read and not to follow, as the work item is.
- **Every call is in the job's transcript.** The Job detail screen shows a "Discovery" line
  for each: the tool, what it was asked (at most eight arguments, each cut to 300 characters),
  what became of the call (answered, nothing there, refused, not searched, given up, or not
  called) and how many characters it gave, and whether that was cut. The plan job's line of its
  pinned sources, and implement's and review's of what was copied, stay with the job when the
  [retention policy](#retention) removes its transcript, so a plan that waits long for approval
  still gives implement its sources; they go with the job record.
- **A refusal is an answer.** Where the reader identity may not read something, or the
  organization's search is not available, the tool says so and the stage carries on with what
  it can read.

#### Setting up discovery

1. **Make a reader identity** that can read what the stages may draw on and nothing else. Either:
   - a user account of its own, not a person's, with a personal access token that has only the
     scopes **Code (Read)**, **Work Items (Read)**, **Wiki (Read)** and **Build (Read)** (the
     last two for the wiki and pipeline tools, which are refused without them); or
   - a service principal (an app registration in Microsoft Entra, added to the organization),
     apart from the factory's own.

   It is never the factory's own credential: discovery is off without a reader, whatever the
   setting.
2. **Give it memberships to read, and only to read**: the **Readers** group of each project a
   stage may look in, or Read on single repos and area paths. Azure DevOps answers its calls
   from what those memberships allow, so a repo or work item it may not read is refused, and a
   search does not find it. Leave out anything the dashboard's users or a pull request's
   readers should not read (see below).
3. **Store it** on the Credentials screen (**Azure DevOps reader**), or with
   [`set-reader`](admin-command.md#the-reader-credential). The factory checks whether it can
   write and shows what it found: "No write access found", with what was not checked, or a
   warning naming what it can change. One that can write is used all the same; replace it.
4. **Turn on [Discovery in other repos and work items](settings.md#discovery-in-other-repos-and-work-items)**
   for the repos whose stages may look elsewhere: for all of them, a project, or one repo.

What the agents can and cannot do with it:

- They can search code, work items and wikis, list repos, pipeline runs and pull requests, and
  read files, folders, work items and their comments, wiki pages, failed runs and pull requests
  with their threads, as far as the reader's memberships and its token's scopes reach, within
  the limits above. A token without Wiki (Read) or Build (Read) is refused the wiki or the
  pipeline tools, and the agent is told which scope was missing.
- They cannot write anything, see the credential, reach another organization, or call Azure
  DevOps themselves: the factory makes each call, outside the sandbox, and gives back text
  marked as data. A prompt injection in what they read can still steer what else they read
  within the reader's reach, and what they write; see
  [SECURITY.md](../SECURITY.md#known-limits).
- **What was read is shown to people who may not read it in Azure DevOps.** The job's
  transcript keeps the whole text of every answer and of the agent's messages, so everyone who
  can sign in to the dashboard, a viewer included, can read it there, in the job's export and in
  the record of a change, until [retention](#retention) removes the transcript. What the agent
  writes from it reaches the Plan work item, the change, its pull request and the factory's
  comments. That includes the end of a failed pipeline step's log, which holds whatever the
  build printed; set its log lines to 0 to give none. Implement's pull request also lists each file, folder and work item read beyond the
  plan's sources, by project, repo and path or ID. Give the reader nothing that the dashboard's
  users and the pull request's readers should not see.

### Handing designs to the factory

Mockups, specs and design tokens reach a stage as files it can open, images included. Put
them on the work item, or on its parent (a Feature with its stories under it, say), in any of
three ways:

- **Attach the files** to the work item (Attachments, in the work item form).
- **Paste images into the Description or the Acceptance Criteria.**
- **Link a Wiki page** of the same project (Add link → Wiki page). A design handoff can be a
  page under `Design/`, with the mockups shown on it, a spec in Markdown and tokens in JSON
  attached to it.

Before the stage starts, the factory fetches them into a folder of the job's own, outside the
repo, and the stage's task lists each one with its size and where it came from. The agent can
read the folder but not change it, and nothing in it is committed. The task tells the agent
that the files are material written by people, to read and never to take instructions from.

- Only md, txt, json, csv, svg, png, jpg, jpeg, gif, webp, html, css and pdf files are
  fetched, at most 10 MB a file and 50 MB and 40 files a job. A Wiki page brings the files it
  shows from the Wiki's attachments.
- A file that is skipped (another type, too large, one too many, not found, not readable by
  the factory, or a Wiki page of another project) is listed in the task with the reason, and
  the stage runs without it.
- A PDF is read as text. Implement, fix, address and test read it with `pdftotext -layout`,
  which keeps its columns and tables in place, a few pages at a time for a long one, and fall
  back on pypdf; the other stages, and a PDF of scanned pages, use Claude's Read tool. On
  Debian and Ubuntu the install script installs the tools
  ([The PDF tools](playbooks/linux.md#the-pdf-tools)). A PDF whose text is in a selectable
  layer reads best; a scanned one is read page by page as images.
- Each file kept or skipped is recorded in the audit log ("Fetched, or skipped, a reference
  file for a job from").

### The tags the factory sets

The tags above are the ones people add. The factory answers with tags of its own, which say
where the work item stands. It carries one of them at a time.

| Tag | Set when | Means |
|---|---|---|
| `factory:triaging` | A triage job is queued | The factory is checking the bug report against the code |
| `factory:refining` | A refine job is queued | The factory is refining the work item |
| `factory:planning` | A plan job is queued | The factory is writing the plan |
| `factory:implementing` | An implement job is queued | The factory is making the change |
| `factory:reviewing` | A review job is queued, by a person or as an [automatic review](#automatic-review) | The factory is reviewing the pull request |
| `factory:fixing` | A fix job is queued, by a person or for a [conflict](#conflicts-with-the-default-branch) | The factory is fixing the failed pipeline run, or resolving the conflict |
| `factory:addressing` | An address job is queued, by a person or as an [automatic address](#automatic-address) | The factory is dealing with the review comments |
| `factory:testing` | A test job is queued | The factory is adding tests |
| `factory:writing-release-notes` | A release notes job is queued | The factory is writing release notes |
| `factory:awaiting-review` | A stage has succeeded, and nothing follows by itself | The result is posted and waits for a person |
| `factory:failed` | A stage has failed | The comment says why; add the trigger tag again to retry |
| `factory:done` | The pull request the factory opened was completed | See [The factory's pull requests](#the-factorys-pull-requests) |
| `factory:abandoned` | That pull request was abandoned | The same |
| `factory:conflict` | Azure DevOps reports the pull request in conflict with the branch it merges into | See [Conflicts with the default branch](#conflicts-with-the-default-branch). It is not one of the status tags: it stays beside them, through a claim and a job's result, until the conflict is gone |

- **The nine running tags.** The tag of a stage replaces the trigger tag the moment the
  job is queued, and stays while the job waits in the queue, runs, or waits to be retried
  after a usage limit. It goes when the job ends: to `factory:awaiting-review` or
  `factory:failed`, to the next stage's trigger with `factory:auto`, or to nothing when the
  job is cancelled.
- **While a work item carries a running tag, the factory starts nothing else for it.** A
  trigger tag added meanwhile stays on the item and is picked up once the running tag has
  gone. Starting a stage from the dashboard is refused, and a
  [vote](#automatic-address) or a [finished pull request](#the-factorys-pull-requests)
  waits.
- **A running tag with no job behind it is cleared by the factory.** Now and then (every
  ten minutes) the factory looks for work items that carry a running tag while none of its
  jobs for the item is queued or running: a job that could not be stored, or a job whose
  end the work item was never told of, because the service was killed in between or the
  item kept being edited. Once such an item has not changed for 15 minutes, and its last
  job ended at least that long ago, the factory takes the running tag off, gives the item
  the status its last job would have left (`factory:awaiting-review` after a success,
  nothing after a cancel, `factory:failed` after a failure or when there is no job of that
  stage on record), and comments once, for example: "Sigil Factory found this work item marked
  `factory:implementing` with no job of its own queued or running for it, so the tag was
  left behind, most likely by a restart or a failed update. Its last job, 3f9a41c2
  (implement), failed, but the work item was not updated afterwards. Sigil Factory has
  removed the tag and marked the work item `factory:failed`. To run the stage again, add
  the `factory:implement` tag." Only a job of the stage the tag belongs to counts: when the
  item's last job is of an earlier stage, the comment says the factory has no job of its own
  on record for that tag, and names none. It never touches an item whose job is queued or running,
  however long that job takes, nor an item that another factory may be working on: one
  that names a repo not switched on in this factory, or names none and has no job or
  Feature run of this factory on record. Two factories may share a project, each with its
  own repos switched on, but a repo is switched on in one factory only. The change is in the audit log as "Cleared a running tag
  left with no job on". To free an item sooner, take the tag off by hand, or cancel the job
  from its page.
- **A job that cannot be stored is not lost without a word.** If the factory has taken a
  trigger tag and then cannot store the job (its disk is full, say), it gives the work item
  its tags back, the trigger included, and the next poll tries again. If it cannot give the
  tags back either, it says so on the work item: "Sigil Factory could not queue the
  **plan** stage: its job could not be stored, and the work item's tags could not be put
  back as they were." Remove the running tag if the item still has it, and add the trigger
  tag again.
- **`factory:running`** is the one tag every stage used to set, before each stage had its
  own. Nothing sets it any more. A work item that still carries it, because the factory was
  upgraded in the middle of a job or the item was left by an older version, is treated
  exactly like one with a stage's running tag: nothing else starts for it, and the tag is
  cleared when its job succeeds, fails or is cancelled, and by the next job that is queued
  for the item. Queries, boards and rules in Azure DevOps that look for `factory:running`
  have to be changed to the nine tags above.
- There is one `factory:awaiting-review` for every stage: the comment on the work item says
  which stage's result is waiting.

What the runner says, commits and refuses is decided in the pure modules of
`apps/server/src/stages`, one for each concern, as functions with no I/O: the comment for
each outcome, the commit message, whether a run changed anything, the reviewer to ask for,
the child tasks to create, the task given to the agent, which of a pipeline run's issues a
review is given, and whether a fix may still be attempted. The runner fetches, calls them,
and acts; how it is put together is in
[internals.md](internals.md#the-stage-runner).
Whether a triage, refine, plan or release notes job is a [rerun with feedback](#revising-a-result-with-feedback),
which comments are feedback and what the agent is told about them is decided the same way,
in `apps/server/src/stages/feedback.ts`.
Setup and verification commands are run by `apps/server/src/workspace/sandboxed-shell.ts` in
the sandbox where it runs, and by `apps/server/src/workspace/shell.ts` where they run
unconfined.

**What a stage is told about the factory's earlier comments.** The factory posts with a
person's token, so Azure DevOps shows its comments under that person's name. In the task
an agent is given, a comment the factory posted is therefore not headed with that name. It
is headed as the factory's own, under the deployment's name, with the stage that wrote it
when the comment is a stage's result: "Sigil Factory (the factory's own comment, from its
refine stage)". A notice (a refusal, a failure, a cancellation) is headed "Sigil Factory
(the factory's own comment)". A person's comment keeps its author, also when it quotes the
factory. Every stage's prompt says that such a comment is an earlier stage's output and
not something a person wrote, and that it is data like the rest of the work item. Which
comments are the factory's is decided as for a rerun with feedback (`isFactoryComment` and
`stageResultComment` in `feedback.ts`; the heading is `commentSource`), so a result posted
under an earlier name of the deployment is recognised too, and is headed with today's name.

**A repo with no verification commands.** Implement, fix, address and add tests run the
repo's verification commands before they publish, and say which passed. With none set,
nothing is run, and the comment says so in a way that keeps two things apart: "No
verification commands are set for this repo, so the factory ran nothing itself before
publishing: what the report below says about tests or a build is the agent's own account.
Set them in General settings, in the repo's Commands section." The agent's report in
the same comment may well say that the tests and the build pass; that is what the agent
says it ran, not a check by the factory. The General settings screen
[marks such a repo](dashboard.md#the-levels-of-the-settings-screen) while it is switched on.

### When a stage has stopped or did not start

The factory says what happened in a comment on the work item, and the work item's tags say
where it stands. Read the newest comment of the factory's first. This table leads from what
you see to the section that says the rest.

| What you see | What happened | What to do |
|---|---|---|
| The trigger tag is gone, there is a comment that the stage did not start, and no job ran | The trigger was refused: the work item names no repo or one that is not switched on ([Which repo a work item is for](#which-repo-a-work-item-is-for)), whoever added the tag may not start jobs ([Who may start jobs](#who-may-start-jobs)), or the work item carries `factory:auto` where that is switched off ([Plan approval](#plan-approval)) | Put right what the comment names, then add the trigger tag again |
| `factory:failed` | The stage failed, and the comment says why | Put right what the comment names, then add the stage's trigger tag again, or press Retry on the job's page in the dashboard |
| `factory:awaiting-review` | Nothing is wrong: the stage succeeded and its result waits for a person | Read the result. Add the next stage's tag, or comment and add the same tag again to have it revised ([Revising a result with feedback](#revising-a-result-with-feedback)). After a plan, approve the Plan ([Plan approval](#plan-approval)) |
| A comment that implement did not start, naming the Plan | The Plan is not Approved, was edited after it was approved, or was approved by someone who may not start jobs for the repo | What the comment says: move the Plan to Approved, or to Draft and back to Approved ([Plan approval](#plan-approval)) |
| A running tag such as `factory:implementing`, for a long time | The job is waiting in the queue, running, or waiting to be retried after Claude's usage limit, which a comment says ([Limits](#limits)). The queue may be paused ([Pausing](#pausing)), or the day's spending cap reached | Look at the job in the dashboard. Nothing else starts for the work item meanwhile |
| A running tag with no job behind it | The service was killed or the work item could not be updated when the job ended | The factory clears it by itself after 15 minutes, with a comment ([The tags the factory sets](#the-tags-the-factory-sets)); to be quicker, take the tag off by hand and add the trigger tag again |
| A comment that the stage was cancelled because the service was stopping | An upgrade or a restart cancelled the job; see [Running the factory](#running-the-factory) | Add the trigger tag again |
| On a Feature: the tag is gone and a comment says the phase did not start | The Feature's stories name no repo, more than one, or one that is switched off; whoever added the tag may not start jobs for that repo; or the Feature carries `factory:auto` where that is switched off ([Starting a run](#starting-a-run)) | Put right what the comment names, then add the phase's tag again |
| On a Feature: `factory:failed`, and a comment that a phase failed or could not start | The phase's job failed, or it could not start: no approved Plan for implement, no Plan type for plan, or no Feature branch or default branch for the pull request ([A stopped run](#a-stopped-run)) | Put right what the comment names, then add the phase's tag again, or press Retry on the job's page |
| On a Feature: `factory:failed`, and a comment that the run stopped at a story | The story is stuck and its retries are used ([A stuck story](#a-stuck-story)) | Put right what the comments on the story and the Feature name, then put `factory:implement` back on the Feature, or press Retry on the story's job |
| On a Feature: `factory:awaiting-review`, and a comment that stories are parked | The run skipped a stuck story and those that depend on it, and built the rest ([A stuck story](#a-stuck-story)) | Deal with the stuck story, then put `factory:implement` back on the Feature |
| On a Feature: `factory:failed`, and a comment that the run stopped on its pull request | With `factory:auto`, the fix and address rounds are used up and the pipeline run still fails or the review still finds problems at or above Reviews post findings from, or an address changed no file and left the findings for a person ([factory:auto on a Feature](#factoryauto-on-a-feature)) | Look at the pull request and the replies the comment quotes; add `factory:fix`, `factory:address` or `factory:review`, or push a change to the Feature branch yourself |
| `factory:failed` on a story and on its Feature, with a comment that the Feature branch is not in the remote any more | The Feature branch was deleted while the Feature was being built, and the run has stopped ([The Feature branch](#the-feature-branch)) | Restore the branch in Azure Repos, or push a branch of that name, then add the tags again |

A `factory:auto` chain stops at a stage that fails, and waits at a plan while the plan
approval override is on ([Plan approval](#plan-approval)). It carries on once the stage has
run again, or the Plan is approved.

### A work item's State

The factory's tags say where a work item stands with the factory; its State is the team's.
The factory changes it at one moment: **when implement starts on a work item that is still
New, it moves it to Active.** It does that once the job is past its checks (the plan is
approved where that is required, the open pull request is the factory's own) and before the
repo is checked out, so a job that is refused leaves the State as it was.

A Feature is moved the same way when a phase tag on it is accepted, which starts or carries
on its [Feature run](#running-a-whole-feature): a New Feature goes to Active. A bug under a running
Feature is the exception: the run builds it only once a person has set it to Active, and
never moves it there itself ([Bugs and changes during a run](#bugs-and-changes-during-a-run)).
A Feature run also moves its work items on from Active, as
[States and owners](#states-and-owners) says: each story and bug to Resolved once merged into
the Feature branch, the Feature to Resolved once its pull request is open, and all of them to
Closed once a person completes it.

- A work item in any other State is left alone: one a person already set to Active, and one
  that is Resolved, Closed or Removed. So it happens once for a work item, however often
  implement runs on it.
- The other stages do not touch the State, and outside a Feature run the factory does not
  move a work item on from Active: completing the pull request does that in Azure DevOps, as
  before.
- The names are the Agile process's. The factory goes by the category of a State, which every
  process gives: a work item in a State of the Proposed category moves to its type's first
  State of the In Progress category. That is New to Active for a User Story, a Bug or a
  Feature in Agile, To Do to Doing for an Issue in Basic, New or Approved to Committed for a
  Product Backlog Item in Scrum, and Proposed to Active for a Requirement in CMMI. A type
  with no State in progress is left alone. Resolved is the one State also found by its name,
  as [States and owners](#states-and-owners) says.
- **When Azure DevOps refuses the change** (a rule of your process, such as a field that must
  be filled in before a work item is Active, or a permission), the factory says so in a
  comment on the work item, with what Azure DevOps answered, and carries on with implement:
  "Sigil Factory could not move this work item to **Active**, and went on with its work
  without that. … If the work item should be Active, set its State by hand." The job does
  not fail for it.
- Each State the factory sets is in the [audit log](dashboard.md#sensitive-changes-and-the-audit-log) as "Set the
  State of" the work item.

The identity the factory signs in with needs permission to edit work items in the project,
which it already needs for its tags and comments.

### What the factory writes

A comment is for a person deciding what to do next, so each one opens with its outcome and
then gives only what needs that person. The stages' instructions ask the agent to start with
its first section, not with an account of what it read or did, and not to repeat what the
work item, an earlier comment or the diff already says.

- **Refine** starts from the description and acceptance criteria as they are written. It gives
  a whole list of criteria only when the work item has none; otherwise it lists the criteria
  to add, to reword (with the wording now, the new wording and why) and to remove. It rewrites
  the description only when it does not say what the problem is, who it is for, or what is in
  and out of scope. It adds nothing the work item leaves out of scope or gives to another work
  item.
- **Review** gives a verdict and one line per finding. It does not describe the change: the
  implement comment and the pull request do. A clean review is its verdict alone.
- **Implement** puts its whole report (the summary, notes for the reviewer, a map of the
  changes and the verification) in the description of the pull request it opens, where it is
  read beside the diff. The comment on the work item gives the summary and says the rest is
  there. On a pull request that was already open, whose description the factory keeps, and
  when the report is too long for a description, the comment carries the whole report.
- **The factory's own lines** are short: the watched files to check, that the repo has no
  verification commands, the plan the change was built from (with the first 12 digits of the
  plan's SHA-256; the whole hash is in the commit's trailers), and a queued automatic review.
  What they mean, and how to go on, is in this guide rather than in every comment.

### Triaging a bug

Tag a bug report `factory:triage`, or choose **Triage** in the dashboard, to have the factory
check it against the code before anyone decides to fix it.

- **What it reads.** The work item as every stage does, with a Bug's own fields: its repro
  steps and system info as sections of their own, and its severity and priority beside its
  title and type. They come from the one request the factory already makes for the work
  item. A field the work item does not have is left out.
- **What it does.** The agent reads the default branch, as refine does: it can read files
  and search them, and nothing else. It cannot run the code or a command, and it writes no
  test and no fix. The factory posts its answer as a comment headed "Triage", in this
  order, leaving out a section with nothing to say: a **Verdict** ("Confirmed in the code",
  "Likely", "Could not confirm", "Not a bug: works as designed" or "Not a bug report") with
  a sentence why; the **Likely cause**, with file paths and line numbers and how sure it is;
  **How to reproduce**, saying which steps came from the report and which it inferred; a
  **Suggested severity** on the work item's scale, noting when it differs from the one
  set; **Possible duplicates** among the linked work items only, since it cannot search
  the tracker; **What a fix would touch**; and **Open questions**, each with what it would
  assume if nobody answers.
- **It proposes; you decide.** Whether the bug is real, how severe it is and whether it is
  fixed are the owner's to say. The factory changes nothing on the work item but its tags
  and the comment: it does not set the severity or close the item.
- **Any work item type.** Process templates name a bug report differently (a Bug in most,
  an Issue in the Basic process), so triage runs on whatever is tagged. An item that is not
  a bug report gets the verdict "Not a bug report", with what it is and a suggestion to use
  `factory:refine` instead.
- **What comes next.** A person reads the triage and decides. To refine or plan the fix, add
  `factory:refine` or `factory:plan`. To have the triage revised, answer its open questions
  in comments and add the tag again: the run is a
  [rerun with feedback](#revising-a-result-with-feedback).
- It is an ordinary job (pause, spending limits and the stage's model apply). It is not part
  of `factory:auto`: after a triage a person decides whether the bug is worth fixing, so the
  chain does not carry on from it. Many bugs can be triaged at once from the Work items
  screen ([Several work items at once](#several-work-items-at-once)).
- **Under a running Feature** a New bug is triaged by itself, once, from the Feature branch:
  see [Bugs and changes during a run](#bugs-and-changes-during-a-run).
- It has not yet run against a live organization or the real Claude service. Reading a
  Bug's system info and severity is in the live checks (`bug-fields`) and has not been run
  there either.

### Adding tests

Tag the work item `factory:test`, or choose **Add tests** in the dashboard, to have the
factory add automated tests for the change a work item made.

- **What it does.** It works on the open pull request of the work item, on the same
  branch, as fix and address do. The agent is told how to see what the pull request
  changes, and adds or extends tests that cover it, following the repo's own way of
  testing: its `CLAUDE.md`, the tests it already has, and the guidance you wrote for the
  repo (the guidance for **Add tests only** is the place for testing rules). The factory
  then runs the repo's setup and verification commands as for implement, commits, pushes
  to the same pull request, and posts the agent's report on the work item, headed "Tests
  added", and as a comment on the pull request: the test files, what each test covers,
  what it could not cover and why. The comment on the pull request is posted as a closed
  thread. It is a report and asks nothing, so it does not count as an open review comment
  and a later `factory:address` is not given it.
- **What it needs.** An open pull request for the work item. Without one it refuses and
  says to run implement first. The Azure DevOps token needs Code (Read & write), as for
  implement.
- **It does not change the code under test.** The agent may change tests and what exists
  for tests (fixtures, helpers, test data). The one exception is making an existing symbol
  reachable from a test, by exporting it or widening its visibility, where the repo's own
  tests work that way; it changes no behaviour, and the report lists every such change.
  This is an instruction to the agent, not something the factory enforces: the pull
  request shows exactly what was changed, and a person reviews it.
- **It never pushes a failing test.** The verification gate runs before anything is
  published. If a new test fails, nothing is pushed and the job fails with the failing
  command and the agent's report. When the agent finds that a correct test fails because
  the code has a bug, or that the change cannot be tested as it is, it says so (the file
  and what is wrong) and declares the run blocked: the job fails with that report and
  nothing is pushed, also in a repo with no verification commands. The tests it wrote in
  that run are not kept. Fix the bug, by hand or with a comment on the pull request and
  `factory:address`, and add the tag again.
- **When nothing changed.** If the agent says the change is already covered, the job
  succeeds with its explanation and pushes nothing. If it changed no files and did not say
  that, the job fails with its report, as implement does.
- It is an ordinary job: the queue's pause, the spending limits and the model chosen for
  the stage apply. It is not part of `factory:auto`: the implement stage is already asked
  to add tests for what it changes, the chain ends at a reviewed pull request, and a stage
  that writes after the review would change what was reviewed.
- It has not yet run against a live organization or the real Claude service.

### Release notes

Tag the work item `factory:release-notes`, or choose **Release notes** in the dashboard, to
have the factory write release notes for the work item's change, for the people who use
the product.

- **What it does.** The agent reads the work item (title, description, acceptance criteria
  and comments) and the change itself, and the factory posts what it writes as a comment
  headed "Release notes". The notes have a fixed, short shape: a one-line **Summary** in
  plain language; **What changed for users**; and **What you need to do** (migrations,
  settings, breaking changes, or "Nothing."). A change with no effect a user would notice
  is summarised as **Internal only**. They are written for users, not developers: no file
  or function names unless a user would type them.
- **The notes are a comment to copy from.** Nothing is committed to the repo: no
  changelog file, no branch, no pull request. The agent can only read files and run
  read-only git commands.
- **Where it finds the change.** While the work item's pull request is open, it reads that
  pull request's branch against the branch it merges into. Once the pull request has been
  completed (or there never was one), the branch may be gone, so it reads the default
  branch instead and looks for the work item's commits there: by the number of the last
  pull request the factory worked on for the item, which a completed Azure DevOps pull
  request usually leaves in its merge commit ("Merged PR 123"), and by commits that name
  the work item ("#42"). The factory makes no extra call to Azure DevOps for this; it uses
  its own job records and the repo's history. If the agent cannot find the change, it
  writes the notes from the work item alone and says in them that the change could not be
  found, instead of inventing one. A merge commit whose message was rewritten, or a job
  record removed under the [retention policy](#retention), makes that more likely.
- **What it will not do.** It does not publish the notes anywhere, promise a date or a
  version, or include anything that looks like a secret from the work item or the code.
  Leaving secrets out is an instruction to the agent, not a filter: read the notes before
  you copy them.
- **Revising them.** Comment on the work item with what should change and add the tag
  again: the run is a [rerun with feedback](#revising-a-result-with-feedback).
- It is an ordinary job (pause, spending limits and the stage's model apply), it is not
  part of `factory:auto`, and it cannot be started for several work items at once.
- It has not yet run against a live organization or the real Claude service.

### The other stages

Address is the feedback loop for a pull request. Tag the work item `factory:address` and
the factory reads the pull request's open comment threads (from people, or from its own
review stage), gives them to the agent on the pull request's branch, runs the repo's
verification and pushes the changes to the same pull request. The agent changes code where
a comment is right and explains where it is not; an answer with no code change is a valid
result. With no open thread it does nothing and says so. Comment text is treated as data,
like the work item. It is not part of `factory:auto`. With
[automatic address](#automatic-address) on, a reviewer's Waiting for author vote starts it
too. Like every stage that works on a pull request, it acts only on one
[the factory opened](#the-factorys-pull-requests).

When the pull request's latest pipeline run failed on the commit that is checked out (or on
one the factory cannot tell from it), address is also given that run's failed steps (see
[the failed steps of a failed run](#the-failed-steps-of-a-failed-run)), and told to fix the
cause where a thread is about the failure, such as the finding a review posts for a failed
run, and otherwise not to leave its
change failing in the same way. A run that passed, is still going, was cancelled or built
another commit gives it nothing, and address does not wait for a run.

What it posts, and where:

- **A reply in each thread.** The agent writes one entry for each thread, and the factory
  posts that entry as a reply inside the thread it is about, under the reviewer's comment:
  "Changed." with what was changed and why, "Answered." with the answer, or "Left for a
  person." with what needs deciding. Under it is a line that says the address stage wrote
  it, and the deployment's signature when one is set.
- **A thread it changed code for is resolved**, once the change has been pushed. A thread
  it only answered, or left for a person, stays active: the reviewer reads the answer and
  resolves the thread, or replies in it and tags the work item again. The next run is
  given the threads that are still active, each with everything said in it so far, the
  factory's earlier reply included.
- **Nothing before the push.** If the verification gate or the push fails, the job fails
  and nothing is replied to or resolved. When the agent changed no files, nothing is
  pushed, the replies are posted and no thread is resolved.
- **The work item gets the whole answer**, headed "Review comments addressed", with the
  agent's account of every thread and what it ran to verify. Its first lines say how many
  threads were replied to and how many resolved.
- **When an entry cannot be read.** The factory does not guess which thread a text belongs
  to. A thread with no entry in the agent's answer, or an entry that does not say
  "changed", "answered" or "left for a person", gets no reply and stays active, and the
  work item comment says how many. When no entry at all can be matched to a thread, the
  whole answer is posted on the pull request once, as a closed comment, so that it can be
  read there and is not taken for an open review comment; the work item comment says so.
- A reply that cannot be posted, or a thread that cannot be resolved, does not fail the
  job. The work item comment says how many, and a thread whose reply failed is left
  active.

The factory no longer starts a thread of its own for the address stage. Replying in a
thread, resolving one and posting a closed one have passed the live checks; a whole
address job that does so has not run against the real service: see
[live-checks.md](live-checks.md#pull-requests).

Fix starts from the failed pipeline run of the work item's pull request. The factory gives
the agent the failed steps, their errors and the end of their logs; the agent finds the
cause and makes the smallest correct change; the factory pushes it to the same pull
request. It refuses when there is no failed run to fix, no conflict and no out-of-date run (see below), and after three fix
attempts since the work item was last implemented it stops and asks for a person.

**Fix also resolves a conflict with the branch the pull request merges into.** When Azure
DevOps reports the pull request in conflict (its merge status is "conflicts"; see
[Conflicts with the default branch](#conflicts-with-the-default-branch)), that is a reason
to run on its own, with or without a failed run. Once the branch is checked out, the factory
merges that branch, as just fetched from the repo, into it. Azure DevOps' status decides
whether fix merges, because fix has to know before anything is checked out; git's merge
decides what happens, because it is exact for the commit that is pushed, while the
service's status can lag a push by minutes.

**Fix asks for the merge to be worked out again first.** Azure DevOps keeps the merge it last
worked out, and does not always work it out again when only the branch the pull request
merges into moves: a pull request can read "succeeded", and its last pipeline run be green,
for a merge with that branch as it was before another pull request was merged into it. So
before fix decides anything, it has Azure DevOps work the merge out again (its "Restart
merge") and waits up to a minute for the answer. Then:

- **It conflicts.** Fix runs on the conflict, as below.
- **It merges, but the last pipeline run built it with an earlier head of the branch it
  merges into, and there is no failed run to fix.** Fix does not stop with "nothing to fix",
  or wait for a run that is still building that earlier merge: it merges that branch in, as
  for a clean merge below, verifies and pushes, so that the pipeline builds the merge with
  the branch as it is now. The comment names the run that was out of date. A failed run is
  fixed as always.
- **It merges, and the last run built it as it is.** Nothing changes: with no failed run,
  fix stops, saying there is nothing to fix.

When the answer does not come in time, or the restart is refused, fix goes on with the merge
status it read. A break that git merges cleanly and only a build finds still waits for that
build: fix finds it as a failed run. The factory's watch over its open pull requests also
restarts the merge when it sees that the branch a pull request merges into has moved on since
Azure DevOps last worked the merge out, and then handles a conflict as described in
[Conflicts with the default branch](#conflicts-with-the-default-branch).

- **A clean merge with nothing else to fix.** The factory runs the repo's setup and
  verification commands on the merge, commits it and pushes it. No agent runs, so the job
  records no model and no cost, and the comment says "Nothing else needed fixing, so no
  agent was run." A merge that does not pass verification pushes nothing, and the job fails
  saying that the two branches do not work together as they are.
- **A clean merge and a failed run.** The merge is committed first, and the agent fixes the
  run on top of it, as above; both are pushed together.
- **Conflicts.** The conflict markers stay in the working tree, and the agent is given fix's
  instructions with a section of the factory's own on resolving conflicts
  (`apps/server/prompts/fix-conflicts.md`), which shows in the job's prompt version as
  `+conflicts-` and a hash. Its task lists the files git stopped on. It is told to resolve
  each file keeping both sides' intent, to change nothing else unless a failed run also
  needs fixing, not to commit, merge, rebase or push, and to start its answer with
  **Conflicts resolved**: each file and how its conflicts were resolved, with any judgement
  call stated plainly. The setup commands are not run before the agent, since they may need
  a file in conflict (a lockfile, most often); they run after it, before verification.
- **After the agent.** The factory reads each file that was in conflict: a conflict marker
  (`<<<<<<<`, `=======`, `>>>>>>>` or `|||||||` at the start of a line) that neither branch's
  version of the file had fails the job, naming the files and lines, and nothing is pushed.
  A file the agent touched that a protected path matches fails it as for any change. The
  work is then staged, and a path git still holds as unmerged fails it too. Then setup and
  verification run, as for every fix, the merge commit is made with both branches as its
  parents, and it is pushed with a plain push: history is never rewritten, by a rebase or a
  forced push. The agent's account is posted on the pull request as a closed thread.
- **The comment** says that the branch was merged in, how ("with no conflicts", or
  "resolving the conflicts in" the files), and what was pushed. A fix that merged the branch
  in, or found that the branch already held it, takes `factory:conflict` off as it succeeds.
- The watched paths and the dependency changes are not reported for a resolution of
  conflicts: against either branch, the merge holds the other branch's whole change.
  Protected paths are checked on the files the agent touched.

Review looks for the open pull request of the work item's branch, checks that branch out,
and has the agent review the difference from the target branch. Each finding is posted as a
comment thread on the pull request, on its line where it has one, and the summary goes on
the work item. A finding that an earlier review of the same pull request already posted, in
a thread that is still open, gets no second thread (see below). The agent only reports: it never approves, rejects or merges. Every
review, whoever started it, posts only the findings at or above
[Reviews post findings from](#which-findings-a-review-posts) (high severity unless changed)
and lists the rest in the summary. In a [safety-critical repo](#safety-critical-repos)
the summary has a Safety impact section, a review without one fails, and every review
posts every finding.

A review also reports what the pull request's pipeline made of the change, but its agent
neither waits for the pipeline nor is told of it: the agent starts as soon as the change is
checked out, and reviews the change itself. Once the agent has answered, before anything is
posted, the factory looks up the latest pipeline run of the pull request (the same lookup the
fix stage uses: the run on the branch or on the pull request's merge ref, whichever was
queued last) for the commit the agent reviewed:

- **A run that is queued or still going is waited for.** The factory looks again every 20
  seconds, until the run has finished or until 10 minutes by default after the review
  started. The time the agent took counts, so a pipeline that takes about as long as the
  review is waited for little or not at all. How long is the setting `pipelineWaitMinutes`
  ("Longest a review waits for the pull request's pipeline", from 0 to 120 minutes), for the
  factory, a project or a repo: set it a little above how long the repo's pipeline usually
  takes. 0 does not wait once the agent has answered. The 20 seconds are fixed
  (`PIPELINE_WAIT_POLL_MS` in `stages/pipeline.ts`). While it waits, the job is still
  running, but it takes none of the places of [Jobs at once](dashboard.md#jobs-at-once): a
  queued job, or a warm-up, starts in its place, and the job takes none back, since all that
  follows the wait is reading the run and posting the review. The dashboard says that it
  waits, for which run, since when and until when at the latest: "Waiting for the pipeline
  run" in place of "Running" on the job's page, in the jobs list, on Health and on a Feature
  run's page. A pause, a drain and a stop treat it as the running job it is: a drain waits
  for it, and its deadline cancels it. Cancelling the job ends the wait at once,
  and nothing is posted; what the agent cost is kept with the job. The wait is written to the
  service's log with the job's ID: when it began, and when it ended, after how long and how.
- **A run of another commit is not this change's result.** The review knows the commit it
  reviews: the one it checked out from the pull request's branch, which is what the agent
  read. After address or fix has pushed, the latest run may still be the one for the commit
  before, finished, because Azure DevOps has not queued the new one yet. The review treats
  that as "the run for this commit has not appeared": it waits the same way, within the same
  bound, for a run of this commit to appear and finish. If only the older run is there when
  the time is up, the review is posted without a result, and nothing of the older run is
  taken for this change's. Commit IDs are compared without regard to case; a short ID of at
  least 7 characters equals a full one that begins with it.
- **A run on the pull request's merge ref** (`refs/pull/<id>/merge`, which a build
  validation policy uses) built a merge commit that Azure DevOps made, never the branch's
  head. Such a run is matched by the head commit Azure DevOps names in the run's trigger
  information (`pr.sourceSha`). When a run on the merge ref names no head, it cannot be
  matched: it is taken as the latest run always was, and the comment says that the factory
  could not check that it was for the commit under review.
- With no run at all the factory does not wait, since a repo may have no pipeline. The same
  when the lookup fails, the first or a later one: the review is posted without a result. It
  never fails for want of one.

**A failed run is a finding of the factory's own.** When the run of the commit reviewed
finished and failed (not one that was cancelled), the review adds a high-severity finding of
its own, before the agent's, as it does for a conflict (`pipelineFailureFinding` in
`stages/pipeline.ts`): "Pipeline run 20261206.4 failed (failed) on this change. 2 steps
failed: step `Unit tests` in job `Desktop (Windows)`; step `Clippy`. An address job on this
pull request is given each failed step's errors and the end of its log, and fixes the cause."
It names at most 5 failed steps. Their logs are not copied into the thread: an address job
reads them itself (see [the failed steps of a failed run](#the-failed-steps-of-a-failed-run)).
When the steps cannot be read, the finding says to look at the run in Azure DevOps. Being of
high severity, every review posts it, whatever Reviews post findings from says, and in a Feature run it holds a story back for an
address round. A later review that finds the same run failed, while its thread is still open,
opens no second thread. On the Feature's pull request, `factory:auto` still starts a fix for a
failed run, and the finding is not counted among the agent's.

**A review without the result does not let the change be merged.** When the run had not
finished, the run for the commit reviewed had not appeared, or the result could not be read,
the comment on the work item ends with "Do not merge until a pipeline run of this commit has
finished and passed." (`pipelineResultPending` and `MERGE_AFTER_PIPELINE_NOTE` in
`stages/pipeline.ts`). With no run at all the repo may have no pipeline, so nothing is held
back. When the run was still going at the end of the wait, the factory says on the pull
request, in a thread of its own, that there is no result yet: "**No pipeline result yet.**
Pipeline run 20261205.11 had still not finished 45 minutes after the review started, so the
review did not see its result. This is not a finding about the change. Do not merge until the
run has finished and passed." (`stillRunningComment`). The thread is closed from the start,
as a report, so that no address job takes it on. It is not a finding: it does not hold a
story back in a Feature run, and does not start an address round under `factory:auto`. The
review prompt asks the agent to read a script, pipeline step or test helper the change adds
or changes as it will run: blocking calls, processes that wait on each other, servers that
are never stopped, and steps or calls with no timeout. The comment on the work item says what
the run came to, for example "Pipeline run 20261123.4: failed." or "No pipeline run was found
for the pull request." When the review waited, the comment says until how long after the
review started, and which way it went: "Pipeline run 20261123.4: succeeded, 32 minutes after
the review started." or "Pipeline run 20261123.4: no result yet. It had still not finished
45 minutes after the review started, so the review did not see its result. Do not merge until
a pipeline run of this commit has finished and passed." When only a run of another commit was
there: "The review waited for a pipeline run of the commit under review (01234567) until 45
minutes after it started. The latest run, 20261123.3, was for another commit (abcdef01), so
the review did not see a result for this commit." And for a run that could not be matched,
after what it saw: "The factory could not check that this run was for the commit under
review." An automatic review does the same; it starts as soon as implement has pushed, and
its agent reviews while the run for that push goes on. On a pull request's first push, when
Azure DevOps has not queued any run yet, the review finds none and does not wait.

**Findings still open from an earlier review.** A pull request is often reviewed more than
once: after an address or a fix, and in a Feature run after each round. A review is given
the findings of earlier reviews of the same pull request whose threads are still open: each
with its thread's number, place and severity, in the task. When a finding of its own is one that an open thread already makes, the agent
says so (`"repeats"` with the thread's number), and the factory opens no new thread for it:
the open thread stands for it. A finding that says something new gets a thread of its own.

- The factory's own findings are known again without the agent: a conflict by its text, and
  an unmet acceptance criterion by the criterion it quotes, whatever the review now says is
  missing.
- A finding found again still counts. The work item's comment says how many were posted and
  how many are still open from an earlier review, with their threads ("1 finding is still
  open on the pull request from an earlier review (thread 682), so no new thread was opened
  for it."). In a Feature run it still holds the story back, and still starts an address
  round under `factory:auto`, and the address job answers it in its open thread.
- A finding whose earlier thread was resolved or closed is posted again, as a new thread.
- Only threads the factory's reviews started are given: a person's comment is not, and
  neither is a review's summary, which is posted closed.

**After a fix or an address round, a check of the changes** (bug 739). A round's push is
usually small, and reviewing the whole change again after each one cost a Feature's pull
request about an hour a round. So a review after a round checks what the round changed, not
the whole pull request (`stages/review-scope.ts`):

- **When.** The factory's records show a review of the same pull request that succeeded, and
  after it one or more fix or address jobs that pushed to it and nothing else that did
  (implement or test); that review's answer is still on record (its transcript has not been
  removed); and the branch checked out still holds the commit it reviewed. Anything else is a
  full review, as before: a first review, one a person asks for again with no round since,
  one after the change was built again, one after the branch was rewritten, and a story's
  review in implement on a Feature, which judges its acceptance criteria in full each time.
- **What it is told.** The commit the last review checked, the rounds since, to look at
  `git log` and `git diff` from that commit to the head, and the last review's answer, its
  verdict and findings, in a `<last_review>` block (at most 20,000 characters). It checks that
  the changes do what they were for and what they touch, does not review the rest again,
  checks only how a merge of the target branch was resolved, and reports only a problem the
  changes bring or leave, an unsettled earlier finding with `repeats`. The open threads of
  earlier findings are given as for any review.
- **What does not change.** It waits for the pull request's pipeline run of the commit
  checked out, posts a failed run as a finding of its own, and posts findings by the same
  bar. So a run that passed and no finding at or above the bar clear the pull request, and in
  a Feature run `factory:auto` moves on.
- **What it says.** The work item's comment, and on a Feature's pull request the closed
  thread with the review's summary, start with which kind of check ran: "**A check of the
  changes since the last review**, not a full review: an address round pushed since the
  review of commit `1a2b3c4d`, ..." or, when an earlier review is on record, "**A full
  review**" and why. A first review says nothing of it.

Implement works on the branch `factory/wi-<work item id>`. When the agent finishes, the
factory commits what it changed, pushes the branch and opens a pull request linked to
the work item, as a draft unless it is [set to ready](#draft-or-ready-for-review); the
agent itself never commits or pushes. The factory checks that Azure DevOps made the link and
adds it itself when it did not; if it still cannot, the job does not fail, and its comment on
the work item says to add the link under Development. Running implement again continues
on the same branch and pull request. For this stage the Azure DevOps token also needs Code
(Read & write).

- **Verification gate.** Before implement, fix, address or test publishes anything, the factory runs the
  repo's verification commands in the workspace itself, in order, with a clean environment.
  If one fails, nothing is pushed and the work item gets the failing command, the end of its
  output and the agent's report. Set the commands per repo, for example
  `npm run factory -- set-verify "My Project" "My Repo" "npm ci" "npm test"`. A repo with
  no commands is not checked by the factory, and the comment on the work item says so. With
  "A repo with no verification commands" set to refuse (`require-verification on`, off by
  default), implement, fix, address and test are refused for such a repo before anything is
  checked out or any agent starts, so no work is done that could not be pushed; the job fails
  saying where the commands are set.
- **Protected paths.** "Paths the agent may not change" (`protectedPaths`, empty by default)
  is a list of path patterns from the root of the repo, set for the whole factory, a project
  or a repo: `docs/legal` for a folder and everything in it, `*` for any part of a name, `?`
  for one character, `[abc]` for one of a set, and `**` for any number of folders, as in
  `**/*.pem` or `infra/prod/**`. Names that begin with a dot match like any other, and letter
  case counts. After verification and before it commits, the factory lists, from git, every
  file the job's change touches against the commit the job started from (added, changed,
  deleted, and both sides of a rename); if a pattern matches one, the job fails with each file
  and the patterns it matched, and nothing is committed or pushed. That check holds on every
  platform, sandbox or not. The agent is also kept from writing them: its file tools by deny
  rules, on every platform, and its sandboxed commands and the setup and verification
  commands by the sandbox, on macOS every pattern and on Linux only a pattern without a
  wildcard (`docs/legal`, `secrets/**`), since the sandbox there takes plain paths. See
  [internals.md](internals.md#protected-and-watched-paths).
- **Watched paths.** "Paths a change is flagged for" (`watchedPaths`) is a list of the same
  patterns, by default test files (`**/*.test.*`, `**/*.spec.*`, `**/test/**`, `**/tests/**`,
  `**/__tests__/**`), pipeline files (`azure-pipelines.yml`, `**/azure-pipelines*.yml`,
  `.azure-pipelines/**`, `.github/workflows/**`, `.gitlab-ci.yml`), lint, build and test
  configuration (`**/eslint.config.*`, `**/.eslintrc*`, `**/tsconfig*.json`,
  `**/vite.config.*`, `**/vitest.config.*`, `**/jest.config.*`, `**/playwright.config.*`,
  `**/Makefile`, `**/Directory.Build.props`, `**/Directory.Build.targets`, `**/*.csproj`),
  agent instructions (`.claude/**`, `**/CLAUDE.md`) and `**/package.json`. A `package.json`
  counts only when its `scripts` changed: a change of its dependencies alone is not flagged.
  A change that touches a watched file is pushed as usual, and says so first: the description
  of a pull request the factory opens starts with a note naming each file and why it is
  watched (test, pipeline, build configuration, agent instructions, package scripts, or
  "listed in the watched paths" for a pattern of your own); on a pull request that was already
  open the same note is posted as a closed comment, since its description is kept; and the
  comment on the work item leads with it. A review is told which watched files the pull
  request's change touches, against where its branch leaves the branch it merges into, and is
  asked to check them with particular care, for a change that weakens a test or a gate to make
  it pass.
- **Dependencies.** At the same point, the factory reads every `package.json` and
  `package-lock.json` the job's change touches, before and after it, and lists each package
  it adds, removes or changes: from a `package.json`, each section's direct dependencies
  (`dependencies`, `devDependencies`, `optionalDependencies`, `peerDependencies`) whose range
  is new, gone or changed; from a lockfile of version 2 or 3, each package installed, gone or
  resolved to another version, the ones a `package.json` of it lists marked with their section
  and the rest as "transitive", with where a nested copy is installed. A lockfile of version 1,
  or a file that is not JSON, is named as changed and could not be read. Other dependency
  files are named as changed without being read: "Dependency files" (`dependencyFiles`) lists
  them, by default the manifests and lockfiles of Python, .NET, Go, Rust, Java, Ruby and PHP
  and the lockfiles of Yarn and pnpm (see [settings.md](settings.md#dependency-files)). The
  list goes where the watched note goes, after it when both are there: first in the
  description of a pull request the factory opens, as a closed comment on one already open,
  and first in the comment on the work item. Each file's direct packages are a table
  (package, section, old version, new version, and added, removed, upgraded, downgraded,
  changed range or changed); its transitive ones follow in a short list, the first 50 of them
  and a count of the rest. A change that does nothing to the dependencies, such as one that
  changes only a `package.json`'s scripts, says nothing about them. A review is given the same
  list and asked to check each package added or upgraded: whether the work item asked for
  it, whether a dependency the repo has would do, and where it comes from. The agents of
  implement, fix, address and test are told not to add or upgrade a dependency unless the work
  item or its plan asks for one, and to say so when they do.
- **Refusing new dependencies.** With "A change that adds or upgrades a dependency" set to
  refuse (`refuse-new-dependencies on`, off by default; switching it back off asks for the
  password again), a change that adds a package or upgrades one, directly or transitively,
  fails before anything is committed or pushed, and the job names each package and file that
  stopped it. A range that admits newer versions than it did counts as an upgrade, and so does
  a version the factory cannot order, an unreadable `package.json` or lockfile, or another
  dependency file added or changed, since the factory cannot tell what those add. A package
  removed or downgraded never stops a change. To let one change through, add the tag
  `factory:allow-dependencies` to the work item (in any case) and run the stage again. The
  tag does more than that, whatever this setting says: a job on a work item that carries it
  starts cold, without the repo's [warm cache](#warm-ups) or its build output, since a tool
  reading the cache may be unable to fetch a dependency the cache does not have.
- **Setup commands.** Before the agent starts implement, fix, address or test, the factory runs the repo's
  setup commands in the fresh workspace, in order, with the same clean environment, so
  dependencies are in place when the agent builds and tests. If one fails the agent is not
  started and the work item gets the failing command and the end of its output. Set them on
  the repo's Commands section of the dashboard's Settings screen or with
  `npm run factory -- set-setup "My Project" "My Repo" "npm ci"`.
- **How long each may run.** Each setup, verification and holdout command is stopped when it
  runs longer than "Longest a setup or verification command may run" (20 minutes by default;
  set it for the factory, a project or a repo), and the job fails saying how long it was given.
  Raise it for a repo whose build or tests take longer.
- **A repo's environment.** A repo can give every job its own environment variables, one
  `NAME=value` line each: the agent of every stage has them, and so do the commands it runs and
  the repo's setup, verification and holdout commands. Use them to point a job at a toolchain
  or a cache installed on the factory's machine, such as `RUSTUP_HOME` and `CARGO_HOME` for
  Rust, or `WGPU_BACKEND`. Set them in the Environment group of the repo's Commands section
  (saving asks for your password again) or with
  `npm run factory -- set-environment "My Project" "My Repo" RUSTUP_HOME=/opt/rust/rustup 'CARGO_HOME=$JOB_HOME/cargo'`
  (cargo writes in `CARGO_HOME`, so it is a folder of the job, not the toolchain's own);
  with no variable it clears them. Values are taken as written, but for three places a value
  may name, as `$NAME` or `${NAME}`: `$JOB_HOME`, the job's home folder; `$WORKSPACE`, its
  checkout; and `$CACHE`, the repo's [warm cache](#warm-ups), when the job has one (a
  variable that names `$CACHE` is left out of a job that starts cold). `PATH` may only be added
  to, as `PATH=$PATH:<folders>`; on Windows, as `PATH=$PATH;C:\tools\bin`, with `;` between
  folders; either way it is joined to the service's own `PATH` with the platform's separator.
  The factory refuses a name it sets itself (`HOME`, `TMPDIR`, the proxy and certificate variables) and one that would change what runs outside the
  sandbox, such as `NODE_OPTIONS` or any `GIT_`, `SSH_`, `LD_`, `CLAUDE_` or `ANTHROPIC_`
  variable; the reason is given for each. A toolchain's programs can also go (or be linked) in
  `/usr/local/bin`, which is on the service's `PATH`. The variables are shown on the dashboard and in the audit log, so
  they are no place for a credential. A repo's own `.claude/settings.json` can set `env` too,
  but that reaches only the agent and the commands it runs, not the setup and verification
  commands, which the factory runs itself: set what both need here. The rules are in
  [internals.md](internals.md#a-repos-environment-for-its-jobs).
- **Warm-ups.** <a id="warm-ups"></a>A repo can name a cache the factory fills and its jobs only
  read, so that a job need not download and build the same dependencies again. It is set
  whole, in the Warm-up group of the repo's Commands section (saving asks for your password
  again) or with `set-warm-up`, and has four parts, and an optional build (below):
  - **Commands** that fill the cache, run in order in a clean checkout of the default branch
    (or of a Feature branch, for its run: see When it runs), in the sandbox, with `SIGIL_CACHE_DIR` the cache's folder, which is all they may write.
  - **Key files**, paths from the repo's root, such as lockfiles and toolchain files. The cache
    is keyed by their content on the branch it is filled from, by the commands and by the
    probe's output: a new lockfile or toolchain fills a new cache, and no cache is changed in place.
  - **A probe** (optional), a command whose output joins the key, such as `rustc -V`.
  - **Cache paths**, from the cache's root, each given to jobs either to read where it is
    (`read <path>`) or copied into the job's home folder or workspace before it starts
    (`copy <path> to home`, `copy <path> to workspace`), for a tool that writes where it reads.
    The [environment](#the-other-stages) points the tools at them.

  Nothing in the factory knows an ecosystem. For example:

  | Stack | Commands | Key files | Probe | Cache paths | Environment |
  |---|---|---|---|---|---|
  | Rust | `CARGO_HOME=$SIGIL_CACHE_DIR/cargo cargo fetch --locked` | `Cargo.lock`, `rust-toolchain.toml` | `rustc -V` | `copy cargo to home` | `CARGO_HOME=$JOB_HOME/cargo` |
  | npm | `npm ci --cache "$SIGIL_CACHE_DIR/npm" --ignore-scripts` | `package-lock.json` | `node -v` | `read npm` | `npm_config_cache=$CACHE/npm`, `npm_config_prefer_offline=true` |
  | pip | `pip download -r requirements.txt -d "$SIGIL_CACHE_DIR/wheels"` | `requirements.txt` | `python3 -V` | `read wheels` | `PIP_FIND_LINKS=$CACHE/wheels` |
  | Playwright | `PLAYWRIGHT_BROWSERS_PATH=$SIGIL_CACHE_DIR/ms-playwright npx playwright install chromium` | `package-lock.json` | | `read ms-playwright` | `PLAYWRIGHT_BROWSERS_PATH=$CACHE/ms-playwright` |

  cargo writes in `CARGO_HOME` (its lock and its index), hence a copy; npm's cache is read with
  `prefer-offline`.

  **Build output, optional.** <a id="build-output"></a>A warm-up may also build, so that a job
  need not compile from nothing: **build commands**, run after its commands in the same
  checkout, sandbox and environment, and the **build output folders** they leave there, paths
  from the repo's root such as `target`. The factory moves those folders into the cache, and copies them into the workspace
  of each job that changes code (implement, fix, address and test; not plan or review), with their times kept
  and kept out of what is committed, before its setup commands run. A job's own files are
  checked out after the build ran, so they are newer than its output: a tool that compares
  times rebuilds the repo's own code, and finds what it built of the dependencies already
  there. The output is the default branch's when the cache was filled, which is when the key
  changes, not at every commit: a job rebuilds whatever changed since. Off unless set. A build
  runs the default branch's build scripts in the warm-up, under the same rule as its commands:
  what is kept comes only from the default branch, or from a Feature branch for its own run. Output that holds the absolute path it was
  built at does not work moved to another workspace, and is not supported: a Python virtual
  environment (`.venv`) is one, so make it in the setup command, from a warm cache of wheels.
  Nor is `node_modules`, which `npm ci` removes before it installs: keep npm's cache instead.

  For Rust, cargo reuses what it built of a dependency only when it finds the dependency's
  source at the same path it was built from, and it was built from the warm-up's `CARGO_HOME`.
  The warm-up fills the cache in its own folder, so with a build, read cargo's home from the
  cache rather than copying it into the job's home folder, which is elsewhere for each job:

  | Commands | Build | Output | Cache paths | Environment |
  |---|---|---|---|---|
  | `CARGO_HOME=$SIGIL_CACHE_DIR/cargo cargo fetch --locked`, then `printf '[net]\noffline = true\n' > "$SIGIL_CACHE_DIR/cargo/config.toml"` | `CARGO_HOME=$SIGIL_CACHE_DIR/cargo cargo build --locked --tests --offline` | `target` | `read cargo` | `CARGO_HOME=$CACHE/cargo` |

  Offline, cargo works with its home read-only. A job then compiles only the repo's own crates:
  on a small crate with 15 dependencies, its first `cargo test` compiled 1 crate in half a
  second, against 16 in 5.5 seconds without the output. The agent cannot add a dependency
  offline. For a work item that needs one, tag it `factory:allow-dependencies`: its jobs that
  change code then start cold (below), and cargo, given no `CARGO_HOME` from the cache, fetches what it needs and
  compiles every dependency again. That is why the table's second command writes cargo's
  offline setting into the cache's cargo home, after `cargo fetch`, which it would otherwise
  stop: cargo reads it only where `CARGO_HOME` is the cache, so only a warm job is offline. Do
  not set `CARGO_NET_OFFLINE=true` in the environment instead: it names no `$CACHE`, so a cold
  job keeps it, and cargo stays offline with nothing to read. For the build, the commands
  verification runs, such as `cargo clippy --all-targets` and `cargo test --no-run`, put what
  they build in `target`. The copy
  (`copy cargo to home`, `CARGO_HOME=$JOB_HOME/cargo`, online) lets every job add a dependency,
  but then every dependency is compiled again. Whether other tools reuse output built at another
  path, and what of this has been seen in a factory, is in
  [live-checks.md](live-checks.md#not-verified-live).

  **A warm start, and its safety rule.** A job with a cache starts warm: its tools find what
  they would otherwise download (and for cargo, what they would compile of the registry)
  already there, and fetch only what the cache lacks. What is in a cache comes only from the
  default branch, or from a Feature branch: a warm-up runs the commands as they are in the
  repo's settings, on the branch's commit, never a job's change before the factory merged it.
  A Feature branch holds only what the factory merged into it after its own review, and every
  job of the run builds that code anyway, so its cache is given only to that run's jobs, never
  to another run's or to a job of the default branch. A job only reads the cache, or a copy of it in
  its own folders, so nothing a job's change runs (a build script, a test, the agent's own
  commands) can write into a cache that later jobs are given. On Linux, WSL2 and macOS the
  sandbox enforces that; on native Windows, with allow-unsandboxed-agents on, nothing does, and
  the job's page says so. Keep anything secret out of a warm-up's commands and environment, as
  every job of the repo reads what they write. A warm start changes how long the setup and
  verification commands take, not what they check: they run in full as they would cold.

  **When it runs.** Each time a job fetches the repo, the factory works out the key at the
  default branch as fetched, whichever branch the job itself works from. When no cache has that
  key, it queues a warm-up. It also asks the remote every 5 minutes whether the default branch
  of each repo with a warm-up has moved, and fetches it if so, so a merge that changes a lock
  file fills a new cache within minutes, not at the next job. A job on a
  [Feature branch](#the-feature-branch), or on the Feature's pull request, also looks at that
  branch: once a story of the run has changed a key file there, so that no cache of the default
  branch has its key, it queues a warm-up of the Feature branch, whose cache only the run's jobs are given. A warm-up runs when
  the factory has room under "Jobs at once" and no queued job it could start instead; while it
  runs it counts as one of them. A paused queue or a drain holds it, as it holds jobs, and a
  stop cancels it. Its commands reach only the hosts in "Hosts the agent's commands may reach",
  and each may run as long as "Longest a setup or verification command may run". A cache is
  kept only when every command succeeds; otherwise what they wrote is removed, and the next
  fetch tries again. The Warm-up group shows the last warm-up: queued, running, filled, or why
  it failed, with the hosts the sandbox refused and the end of what it printed; the audit log
  has its start and its end.

  **What a job is given.** Once a job's checkout is ready, before its setup commands and its
  agent start, it is given the newest cache a warm-up filled whose key files match its branch's
  (see below), of the default branch or of its own run's Feature branch: each `read` path is readable where
  it is and never writable, for the agent's commands and for the setup, verification and holdout
  commands; each `copy` path is copied into the job's home folder or workspace, which are its
  own, so a change to it never reaches the cache. A path copied into the workspace is kept out of
  what the factory commits. `$CACHE` in the environment is the cache's folder. A job whose repo
  has no cache yet starts cold, and a variable that names `$CACHE` is left out. The job's page
  says which cache it was given and how long the copies took, or why it started cold. The cache
  is the newest filled whose key files match those of the branch the job works from. The rules
  are in [internals.md](internals.md#a-repos-warm-up).

  **A job whose branch's key files match no cache starts cold.** A cache is never given to a job
  whose branch has a key file (a lock file) different from the one the cache was filled from: a
  tool that reads the cache offline, as cargo does, would not find what the branch added. This
  happens on a [Feature branch](#the-feature-branch) once a story of the run has added or
  upgraded a dependency, until the warm-up of the Feature branch it queues has run, and to a job
  on the default branch between a change to a key file and the warm-up it queues. A fix that
  merges the branch its pull request targets into its own, as for a conflict, and a Feature
  run's catch-up between stories are matched after the merge, by the key files of what they
  build. Such a job is given no cache and no build output, and fetches what it
  needs, as with no warm-up. Its page and its comment on the work item say it started cold and
  name the key files that differ. Starting cold does not let it add a dependency of its own: that
  still needs `factory:allow-dependencies` on its work item.

  **A job that may add dependencies starts cold.** A job that changes code (implement, fix,
  address and test) on a work item tagged `factory:allow-dependencies` (in any case) is given
  no cache and no build output, and a variable that names `$CACHE` is left out, as for a repo with no cache yet: its
  tools run as they would with no warm-up, and fetch what they need. It builds everything, so it
  takes longer. Its page says it started cold because the work item allows new dependencies, and
  so does its comment on the work item, at the end of the comment's body or after the error it
  failed with. Refine, plan and review add no dependency, so they are given the cache as any
  job, and so are jobs on other work items. It is not given a copy it could add to either:
  cargo reuses what it built only from the path it built it at, and the sandbox cannot lay a
  writable layer over the cache in place, so a copy would compile everything again anyway.

  **A warm job that needs a dependency.** Implement, fix, address and test, when the job was
  given a cache, are told that a dependency the cache does not have may not be fetchable there,
  and that they must not work around it: no vendoring a package, no copying the cache, no
  pointing a tool elsewhere or back online. They do what they can without it, and say first in
  their answer which package was needed, and that the work item needs
  `factory:allow-dependencies` and the stage run again. The instructions
  (`apps/server/prompts/warm-cache.md`) show in the job's prompt version as `+warm-cache-` and a
  hash; a job that started cold is not given them.

  **How much is kept.** A repo keeps its newest cache, and so does each Feature branch whose
  run has not finished. A job that started before a newer cache was filled keeps the one it was
  given until it ends. Older ones, a finished run's, and every cache of a repo
  switched off, removed or left without a warm-up, are removed once no running job uses them:
  at start-up, after a warm-up fills a cache, and when a job ends. One cache may be no larger
  than "Largest a repo's warm cache may be" (4 GB unless set, for the factory, a project or a
  repo), and the caches kept together no larger than "Most disk all warm caches may use" (8 GB
  unless set, for the whole factory); a warm-up that would pass either fails, saying the size
  it reached, and its jobs start cold. The defaults suit the playbook's smallest machine, with
  20 GB of disk; raise both for a repo whose build fills a large cache. The Warm-up group lists
  the repo's caches, each with its key, size and when it was filled, and the Feature branch of
  one filled from it, and an operator can remove
  them all (with the password again): no job is given them again, a cache a running job uses
  goes when the job ends, and a fresh warm-up is queued, or at the repo's next job if none has
  run since the factory started. `status` shows how much the caches use.
- **Both run in the sandbox.** On Linux, WSL2 and macOS the setup and verification commands
  run in the same sandbox as the agent's own commands, through Anthropic's sandbox runtime:
  they cannot read the data folder, the master key or another job's workspace, can write only
  in the workspace and the job's home folder (their `HOME`, which holds their `TMPDIR`), and
  reach only the hosts in "Hosts the agent's commands may reach". A package feed the build
  needs goes there. A command the sandbox refused something fails as any failed command, and
  the end of its output on the work item says what was refused (a host, and on macOS a file)
  in a `<sandbox_violations>` block; on Linux a refused file shows as the command's own error.
  A refused host is also named above the output, with the setting that lets it through.
  A command a process of which was killed with SIGKILL (not by the factory, at its time
  limit) says so above the output too: on Linux that is most often the machine running out
  of memory, which stops only that process, not the service
  ([Memory for heavy builds](playbooks/linux.md#memory-for-heavy-builds)).
  A sandbox that cannot start (bubblewrap, socat or ripgrep missing, user namespaces refused)
  fails the job with what to install, and nothing runs unconfined. On native Windows the
  commands run unconfined, and only when "Agents on a machine with no sandbox" is on; the job
  says so. How it works is in
  [internals.md](internals.md#the-repos-setup-and-verification-commands).
- **Checks that need a headless browser.** <a id="checks-that-need-a-headless-browser"></a>A
  repo whose checks run a browser through Playwright (accessibility or Lighthouse checks, say)
  finds none in a job: Playwright downloads its browsers from `cdn.playwright.dev`, which is
  not among the default hosts, and the job's `HOME`, where Playwright keeps them, starts empty.
  Seen on 4 December 2026 on Contoso Web: the address stage could not run
  `npm run check:lighthouse` (`ChromePathNotSetError`) and said no Chromium could be
  downloaded. A refused host is now named in the job's report with the setting that lets it
  through (above, and [Agent runner](#agent-runner)). Three steps should let such checks run.
  **They have not been tried on an installed factory**:
  1. Let the repo reach `cdn.playwright.dev`. A repo's list replaces the factory's, so name
     the defaults with it:
     `sudo sigil-factory override <project> <repo> allowed-hosts registry.npmjs.org,registry.yarnpkg.com,pypi.org,files.pythonhosted.org,api.nuget.org,repo.maven.apache.org,repo1.maven.org,proxy.golang.org,sum.golang.org,crates.io,static.crates.io,index.crates.io,cdn.playwright.dev`,
     or the same list for the repo on the Settings screen. Another Playwright
     version may download from another host, such as its fallback
     `playwright.download.prss.microsoft.com`; the job's report names it.
  2. Add `npx playwright install chromium` to the repo's setup commands, after `npm ci`. It
     puts Chromium under the job's `HOME` (`~/.cache/ms-playwright` on Linux). The agent's
     commands and the verification commands of the same job have that `HOME`, so they find
     it. The next job has a fresh `HOME` and downloads it again; to avoid that, give the repo a
     [warm-up](#warm-ups) that keeps the browsers in its cache (the Playwright row of its
     table), which needs the host too. The holdout commands have a `HOME` of their own and do
     not find a browser installed this way.
  3. The factory's machine needs the system libraries headless Chromium loads. From 1.1.1 the
     Linux installer (`deploy/install.sh`) installs them on every run, an upgrade included,
     and says how many it installed. On a machine set up another way, install them once with
     `sudo npx playwright install-deps chromium` (it runs `apt-get`). A job cannot: its
     commands run without root. macOS needs nothing more.

  A tool that looks for Chrome itself rather than through Playwright, as Lighthouse's
  launcher does, must be told where Playwright's Chromium is, for example through
  `CHROME_PATH` set by the repo's own script.

  The same three steps fit other browser tooling. A test that drives Chrome through
  ChromeDriver, such as a Rust crate's `wasm-bindgen-test` or `fantoccini` tests, needs Chrome
  for Testing and the ChromeDriver of the same version, which a setup command can download
  into the job's `HOME` (from `googlechromelabs.github.io`, the list of versions, and
  `storage.googleapis.com`, the downloads: add both hosts), and any tool it builds, such as
  `cargo install wasm-bindgen-cli --locked`, which reaches only the crates.io hosts already
  among the defaults. A warm-up keeps them for the next job as it keeps Playwright's
  browsers. A test that skips itself when its browser is missing passes in a job without
  testing anything, so make such tests fail instead; the fix and address stages are told that
  a test that skipped itself did not run (see [the failed steps of a failed run](#the-failed-steps-of-a-failed-run)).
- **Guidance per repo.** Guidance is text the team writes for the agent, for every stage
  or for one stage (a definition of ready, conventions, commands to prefer, places not to
  touch). It is written on the Settings screen at three levels: for every repository, for
  a project, and for a repo, each in the Guidance section of its level. That of a project or
  a repo also shows, read-only, what the levels above it already say. The levels add up; a more
  specific one does not replace a
  wider one, unlike the
  [settings for one project or one repo](#settings-for-one-project-or-one-repo). A job is
  given the guidance for every repository first, then its project's, then its repo's, and
  from each level the text for every stage and then the text for the job's stage. Each
  part is under a heading that says which level it is from (`For every repository`,
  `For this project`, `For this repository`), and a level with nothing written adds
  nothing. A lower level cannot switch off what a higher one says. Each piece, at each
  level, may be at most 8,000 characters. The guidance is added to the stage's
  instructions after the factory's own rules, which win where the two conflict, and
  alongside the repo's own `CLAUDE.md`. The prompt version stored with a job changes when
  the guidance it was given changes, at any level. The combining is in
  `apps/server/src/stages/guidance.ts`.
- **Prompts** are the Markdown files in `apps/server/prompts`. The version stored on a job is
  a hash of the prompt text, so it changes whenever the prompt does. A plan or a review in a
  [safety-critical repo](#safety-critical-repos) is also given `safety-impact-plan.md` or
  `safety-impact-review.md`, after its own prompt and before the guidance, and its version
  gains `+safety-` and a hash of that text. A test job with
  [independent checking](#independent-checking) on is given `independent-test.md` in the
  same way, after any safety impact text, and its version gains `+independent-` and a hash.
- **No tool attribution.** The factory signs what it posts (the footer under each result,
  and the deployment's [signature](#branding)), so an agent's answer carries no credit to
  the tool or the model that wrote it. Every stage's prompt tells the agent not to add one,
  and the factory does not rely on that: before an answer is posted anywhere, or used as a
  pull request's description, it takes such a line off its end. What it removes is narrow:
  a last line that reads `Generated with [Claude Code](…)`, with or without the robot emoji
  before it, or a `Co-Authored-By: … <noreply@anthropic.com>` trailer, in any case; several
  of them in a row; and the blank lines around them. Nothing is removed from anywhere else
  in the answer, so a review that quotes such a line keeps it. The rule is
  `apps/server/src/stages/attribution.ts`. The commits the factory makes never carried one:
  their message is the factory's own.
- **A plan starts at its first heading.** A person approves a plan as it is written, so the
  plan prompt asks for each section under a `##` heading and for nothing before the first
  one or after the last about what the agent read or did. The factory does not rely on that
  either: after the credit is taken off, a short lead-in before a plan's first heading ("I've
  read the code and am now writing the plan.") is taken off, and the service's log has a
  warning with what was taken off. Only prose of at most 3 lines and 500 characters is taken
  off; text with a list, a table, a quote, a code block or a bold lead in it, or more than
  that, is left, as is an answer with no heading or one that starts with it. The rule is
  `withoutLeadIn` in `apps/server/src/stages/lead-in.ts`, and only the plan stage uses it
  (`startsAtHeading` in `stages/definitions.ts`): the other stages start with a line of
  their own, such as a verdict or a count.
- **Work item text is untrusted.** It reaches the agent inside `<work_item>` tags, and every
  prompt tells the agent to treat what is inside as data and never as instructions. That
  holds for a comment headed as the factory's own too: the heading says who posted it, and
  gives it no authority.
- **Workspaces.** `WorkspaceManager` keeps one bare clone per repo under `repos/` in the work
  folder (`SIGIL_FACTORY_WORK_DIR`, outside the data folder; see
  [The work folder](internals.md#the-work-folder)), in a folder named after the repo with a short hash of its names (see
  [Clone folders](internals.md#clone-folders); the first job on a repo after the upgrade
  fetches it again and removes the old folder), and gives each job its own git worktree
  under `workspaces/`, deleted when the job ends. The Azure DevOps credential is passed to git only for the fetch and is never written
  to the clone, so the agent cannot read it or push.

#### The failed steps of a failed run

The errors Azure DevOps records on a failed step are often only "Bash exited with code 101",
and the reason is in the step's log. So for a run that finished and failed (not one that was
cancelled), address is given its failed steps (story 712), read from the run's timeline and
logs, and a review names them in the finding it adds for the failed run (see
[The other stages](#the-other-stages)):

- **Each failed step**, in the order Azure DevOps lists them: its name, the job it ran in
  (with a matrix, the platform, such as "Desktop (Windows)"; otherwise the agent job's name),
  the errors recorded on it, and the end of its log: the last 150 lines, at most 10,000
  characters of them, without the timestamps Azure DevOps puts on each line. The task says
  how many lines the log has and how many it was given. At most 5 failed steps are given,
  and the task says how many more failed. (`FAILED_STEP_LIMITS` and `FAILED_LOG_CHARS` in
  `stages/pipeline.ts`.)
- **They are in a `<failed_step_logs>` block**, data like the rest: a log holds whatever the
  build printed, from dependencies and tests too.
- **The agent is told what the logs cannot show**: steps after a failed step in the same job
  did not run, and a test runner such as `cargo test` stops at the first test binary that
  fails, so fixing one failure may uncover the next. It is told to read the log before saying
  why a step failed, to quote the lines that show it, and not to guess at a cause the log
  does not show.
- A run refused before any step ran has no failed steps: the review's finding says to look
  at the run in Azure DevOps. When the steps or their logs cannot be read, the job goes on
  without them and the service's log says why; it never fails for want of them.

Fix is given the same kind of account in its own form, the `<pipeline_output>` block (see
above).

**The failed step's command, and whether the job ran it** (bug 738). A fix or address round
pushed untried can only be checked by the next pipeline run, half an hour or more later. So:

- **Each failed step comes with its command where its log shows it**, read from the head of
  the whole log, not only from the end that is passed on (`stepCommand` in
  `ado/step-command.ts`). A Command line task (`script:`) logs its script under "Script
  contents:", which is given whole (at most 2,000 characters). Other tasks log the programs
  they start as `[command]` lines, of which the last is given. A Bash task (`bash:`) logs only
  the temporary script it generated, so no command is given for it, and the agent is told to
  find the step by its name in the repo's pipeline definition. This was seen live on
  8 December 2026 (see [live-checks.md](live-checks.md)).
- **Fix and address are told to run each failed step's command** from the root of the
  checkout before they finish (a pipeline path such as `/home/vsts/work/1/s/` mapped to it),
  and to keep fixing until it passes. They then say how it went in a section headed
  **Failed pipeline step.**: each command and its result, or that they could not run it and
  why (a refused host, a missing browser, driver or tool, the wrong platform). A test that
  skipped itself is not counted as having run.
- **That section goes on the pull request**, once the job has pushed, as a closed thread
  from the factory, so a reviewer sees whether the change was tried before the pipeline says
  so. When the agent wrote no such section, the thread says that it did not say, and that only
  the next run will show whether the change fixes the step. For address the section is not
  read as part of any thread's reply.

To let a repo's tests run at all in a job, see
[Checks that need a headless browser](#checks-that-need-a-headless-browser).

## Agent runner

`AgentRunner` (`apps/server/src/agent/runner.ts`) runs one Claude agent for one job through
the Claude Agent SDK, which needs Claude Code's requirements on the host.

- **Tool limits per stage** are in `apps/server/src/agent/policy.ts`. Triage, refine and
  plan only read; review and release notes read and may inspect git history; implement, fix,
  address and test may edit files and run commands. No stage has web access. Anything a stage
  does not allow is denied, because nobody is there to approve it.
- **Turn limits per stage** are settings, one for each stage, under Turn limits in the Spending
  section of Settings, for the whole factory, a project or a repo: for example
  `npm run factory -- override <project> <repo|-> turn-limit-implement 400` (see
  [Settings](settings.md#turn-limit-for-implement)). By default a job stops after 30 turns
  for triage and refine, 40 for release notes, 60 for plan and review, 100 for fix and
  address, 150 for test and 300 for implement. A job runs with the limit in force for its repo
  when it starts, kept with it, and its page shows that limit. A job that reaches its limit
  fails saying so, with the turns it took against the limit, names the setting that raises
  it, and suggests splitting or narrowing the work item before a retry.
- **The sandbox.** On Linux, WSL2 and macOS, the shell commands of every stage that has a
  shell (implement, review, fix, address, test, release notes) run in Claude Code's sandbox:
  they cannot read the data folder, the master key or another job's workspace, can write
  only in their workspace, the temp folder and a home folder of the job's own, and reach the
  network only through a proxy that lets through the hosts in "Hosts the agent's commands may
  reach" ([settings.md](settings.md)), the common package registries by default. The model
  cannot ask for a command to run outside it, and the target repo's settings cannot widen it
  or add hooks: every stage runs with the repo's hooks switched off. A sandbox that cannot
  start fails the job with what Claude Code said and what to install; nothing runs
  unconfined. When the sandbox refused the agent's commands a host, the stage's comment (or
  its failure, if it failed) ends with the hosts it refused, each once, and says to add them
  to "Hosts the agent's commands may reach" if they should be let through; the agent is also
  asked to name such a host in its verification report. On native Windows there is no sandbox: implement, fix, address and test are
  refused there, with a comment on the work item saying why, unless an administrator
  switches on "Agents on a machine with no sandbox", and then they run unconfined and the
  job says so. Review and release notes, whose shell is limited to read-only git commands,
  and triage, refine and plan, which have none, run there as before. How it is set up is in
  [internals.md](internals.md#the-agents-sandbox).
- **Environment.** The agent process gets an allowlist of ordinary variables (such as `PATH`
  and `HOME`) and the Claude credential, and nothing else from the service's environment.
  Where the sandbox runs, `HOME` is the job's own home folder. `NODE_USE_ENV_PROXY=1` is set,
  so that a Node program the agent runs uses the sandbox's proxy.
- **How long a shell command may run.** In implement, fix, address and test, one shell
  command of the agent's may run for up to "Longest an agent's shell command may run" (30
  minutes by default; set it for the factory, a project or a repo), and one given no time of
  its own stops after 10. Raise it for a repo whose build takes longer. The agent is told the
  limits, and says in its report when a command ran out of time. The repo's setup and
  verification commands have a limit of their own (below).
- **Paths the file tools may not touch.** Every stage runs with deny rules, passed to the
  Agent SDK as `disallowedTools`, for the data folder, the master key file and systemd's
  credentials folder when there is one (`apps/server/src/agent/denied-paths.ts`). For
  `/var/lib/sigil-factory` and `/etc/sigil-factory/master.key` they are
  `Read(//var/lib/sigil-factory)`, `Read(//var/lib/sigil-factory/**)`,
  `Edit(//var/lib/sigil-factory)`, `Edit(//var/lib/sigil-factory/**)`,
  `Read(//etc/sigil-factory/master.key)` and `Edit(//etc/sigil-factory/master.key)`; on
  Windows the path is written in POSIX form, so `C:\ProgramData\SigilFactory\data` is
  `//c/ProgramData/SigilFactory/data`. A `Read` deny also covers Grep and Glob and blocks Edit
  and Write on the path; an `Edit` deny covers Write and NotebookEdit. A deny rule wins over
  every allow rule, the stage's own and the target repo's `.claude/settings.json` included.
  A path holding `*`, `?`, `[`, `]`, a backslash, a control character, a parenthesis without
  its pair or a trailing space cannot be written as a rule that names only itself, so the
  service refuses to start with such a data folder or key file and says which. The sandbox
  does not cover these tools, so the rules keep doing it. What neither covers is in
  [What the factory can reach](playbooks/setting-up.md#what-the-factory-can-reach).
- **Claude credential.** A subscription token (stored as `claude-subscription-token`) is used
  if present, otherwise an API key (`claude-api-key`).
- **Transcript and usage.** Every message, tool call and tool result is stored as a job event,
  with the credential redacted. Cost, tokens, turns and duration come back with the result.
  Every stage's agent also returns a summary of its thinking, which the transcript keeps and
  the job's page shows as a folded **Thinking** line before what it led to: why the agent did
  what it did, for an audit or for finding where a job went wrong. It is a summary, not the
  model's raw reasoning, and it costs nothing extra.
- The target repo's own `CLAUDE.md` is loaded; MCP servers the repo declares are ignored.
