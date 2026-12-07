# Validating the factory

How to show that the factory works, with the versions you run, on a known task, and how to
keep that as evidence. This page is for whoever is responsible for the factory as a tool:
in a regulated team, the person who validates tools for their intended use. The command
itself is described in [the admin command](../admin-command.md#the-reference-suite), and
the cases in [the internals](../internals.md#the-reference-suite).

## What a validation run shows, and what it does not

A run of the **reference suite** creates a few small work items with known good outcomes,
lets the running factory work them through its stages the way a person would start them,
and checks what comes out. When every case passes, the factory records the versions it
ran with: the factory's own version and commit, the agent SDK and the Claude Code it
bundles, each stage's prompt version, and the model each stage ran on. These are its
**validated versions**. The Health screen's Validation card then says whether the versions
in force are still the ones validated, and names each difference.

It shows that each stage works end to end, against your Azure DevOps and your Claude
account, with those versions. It does not show that the factory is fit for your intended
use. Your own risk analysis, your own intended-use cases, and the review of every change by
a person stay yours. Treat a passing run as one piece of the evidence your quality system
asks for.

The checks are structural: a stage succeeded, a pull request was opened, verification
passed before anything was pushed, the change touched the expected files, the comment (for
implement, the agent's report, whose summary alone is on the work item) has the sections its
stage always writes. What an agent writes is never compared word for
word, because two good answers are rarely the same.

## Before the first run

1. **A repo of its own.** Create an empty repo in a project the factory serves, for the
   suite and nothing else. Leave out the README and `.gitignore`, so that it is empty. The
   suite pushes its own small Node.js library there on its first run, and never touches a
   repo that holds anything else: it refuses, and changes nothing.
2. **The project switched on.** The suite switches its own repo on and sets that repo's
   commands, but leaves the project to you.
3. **Who starts the jobs.** The suite adds the trigger tags with the factory's own Azure
   DevOps credential. With a personal access token, the token's owner must be allowed to
   start jobs in the repo. With the service principal, the tags count as the factory
   itself.
4. **Somewhere to keep reports.** Choose a folder that lasts and is backed up, such as
   `/var/lib/sigil-factory-reports`, owned by the service user:

   ```sh
   sudo install -d -m 0755 -o sigil-factory -g sigil-factory /var/lib/sigil-factory-reports
   ```

## Running it

Run it on the factory's host, while the factory runs and its queue is not paused. Run it
with `sudo` as yourself, so that the report and the audit log name you.

```sh
# First, the plan: what it will change, create and leave, and anything in the way. Nothing is done.
sudo sigil-factory reference-suite --project "My project" --repo "Sigil Reference" --out /var/lib/sigil-factory-reports
# Then the run:
sudo sigil-factory reference-suite --project "My project" --repo "Sigil Reference" --out /var/lib/sigil-factory-reports --yes
```

A run takes a few minutes: each stage runs once, on a small library. It spends what the same
jobs would spend run by hand, on the models they are set to: around a dollar at API rates
on Claude Opus. It abandons its pull requests, deletes their branches and closes its work
items, which stay in the project, closed and tagged `reference-suite`, as the record of the
run (`--keep` leaves all of it open, to look at).

The command ends with exit code 0 only when every case passed and nothing was left behind.

### From the dashboard

An administrator can run the same suite from the **Validation** screen instead: choose the
repo under **Run the suite**, press **Show the plan**, and **Start the run** once the plan
has nothing in the way, giving your password again. The screen shows what the run says as
it goes, and **Cancel the run** stops it and cleans up. Only repos the factory has switched
on are offered, so switch the suite's repo on in Settings first; the dashboard does not
switch it on for you, as the command does. The report is kept with the run, under your name,
and no file is written: download its JSON file from the run's page to keep it with your
evidence. Its SHA-256 is the one the run recorded. One run goes at a time.

![The Validation screen: running the reference suite, and its runs](../images/validation.png)

## Reading the report

The run writes `reference-suite-<run>.md` and `reference-suite-<run>.json` and prints the
SHA-256 of the JSON file. The Markdown file is the same report, for reading:

- **Versions.** The factory version and commit, the agent SDK and Claude Code versions, and
  a table of each stage with the model it reported and its prompt version.
- **Totals.** Cases passed, failed, not attempted and not covered; checks passed and
  failed; cost and time.
- **Each case**, and within it each stage: the job, its time, cost, model and prompt
  version, and every check with its result and what it found.
- **Not covered.** Stages no case can run, and why. Fix is one: it starts from a failed
  pipeline run, and the suite could only cause one by pushing a broken change itself.
- **Differences from the last run.** What changed since: versions, results, cost.

## The history of runs

Every run is kept in the factory, for good, and the dashboard shows them on the
**Validation** screen: open **All runs** on the Health screen's Validation card, or
`#/validation`. Anyone signed in may read it, a viewer too.

- **The list** has every run, newest first: when it finished, how long it took, who ran it,
  the project and repo, whether it passed, its cases, its cost, its versions and the start of
  its report's SHA-256 (with **Copy** for the whole value). The run that holds the validated
  versions is marked **Validated**. A run still going is shown above the list, with its jobs
  so far.
- **A run's page** has its cases and their checks, each failed check with what it found,
  and links to each case's work item, jobs and pull request. **Download the report** saves
  the JSON file again, with the same bytes and so the same SHA-256 as the file the run wrote (or, for a run from the dashboard, would have written);
  the page says so plainly if it ever does not.
- **The audit log** has one `reference-suite.run` entry per run, which links to the run's
  page.

The suite's jobs are marked **Reference suite** wherever jobs are shown, and the Jobs list
leaves them out unless you switch on **Show reference suite jobs**. Their spend is counted
apart from real work on the Jobs screen and in Analytics, and still counts towards the daily
cost cap. The retention policy never removes the jobs and transcripts of the run that holds
the validated versions; older runs keep their report and hash, and their jobs follow the
normal periods. See [The reference suite's jobs](../dashboard.md#the-reference-suites-jobs).

## Keeping the evidence

- File the Markdown report with your validation records, and keep the JSON file beside it.
  The JSON file is the record; its SHA-256 is printed by the run, written in the audit log
  as `reference-suite.run`, and named on the Validation card and the Validation screen. To
  show later that a kept file is the one the run wrote:

  ```sh
  sha256sum reference-suite-<run>.json
  ```

- The run's work items stay in the project with each stage's comment, and each job's
  [record](../admin-command.md) can be exported with `export-record`.
- Switch on **Require exact model versions** (`require-exact-models on`) wherever you rely
  on a validation. With it on, a job never starts on a model alias, so a model cannot change
  under you without someone choosing it.

## When to run it again

- When the Validation card says **Versions differ**. That happens after an upgrade of the
  factory (a new commit, new prompts, a new agent SDK) and when someone chooses another
  model for a stage. The card names each difference.
- On whatever schedule your quality system sets, even when nothing changed.
- After a failed run, once its cause is dealt with.

A run that does not pass is recorded too, but leaves the validated versions as they were.

## When a run fails

The report names each failed check and what it found. Look at the case's work item and
its comments, and at the job's transcript on the dashboard.

- **The factory did something wrong:** a stage failed, verification did not pass, the
  change missed the expected files. Treat it as a defect in the factory, and do not rely on
  the versions it ran with until it is understood.
- **The environment got in the way:** a time limit reached, a credential expired, the queue
  paused, a network error. Fix that, and run again.
- **The check was wrong.** On its first runs against real agents (26 November 2026, recorded
  in [live checks](../live-checks.md#whole-jobs)), two checks were too strict: implement
  wrote its summary as its opening paragraph, without a heading, and the test stage rightly
  added no tests because implement had already tested every acceptance criterion. Both were
  correct outcomes, and the checks were changed to accept them. If you meet one like that,
  report it, with the report and the work item.

Keep a failed run's report with the passing one that followed it: together they show what
was found and how it was dealt with.

## Your own cases

The cases ship with the factory, written against its own small library; you cannot add
your own yet. They show that each stage works, not that the factory suits your code. For
that, keep records of the factory's work on your real repos, reviewed by people as every
change is.
