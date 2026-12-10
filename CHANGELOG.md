# Changelog

## 1.1.2

A release with one feature and bug fixes.

### Features

- **Each stage's turn limit is a setting** that a project or a repo can change, and an implement
  job may now take up to 300 turns by default, up from 200.

### Bug Fixes

- **A pull request whose target branch moves is seen to conflict.** The factory has Azure
  DevOps work the merge out again instead of trusting a status that may be out of date.
- **A story is merged only at the commit that was reviewed.** If its branch has moved since,
  the factory looks again before it completes the pull request.
- **A rerun says what changed in its work item** since its earlier result, instead of saying
  nothing changed.
- **The sandbox runs commands on Debian 13.** The service no longer blocks a system call the
  sandbox needs there.
- **Dependencies are upgraded past their security advisories.**
- **A job's transcript numbers its turns as the job counts them.** It counted the agent's text
  and its tool call as two turns when they came in one reply.

## 1.1.1

A bug-fix release.

### Bug Fixes

- **A review after a fix or address round checks only what the round changed.** It no longer
  reviews the whole pull request again, and says which kind of review it ran.
- **Fix and address run the failed pipeline step before they push.** They are given the
  step's command, and say on the pull request whether they ran it.
- **The Linux installer adds the system libraries a headless browser needs**, so a repo's
  browser tests can run in a job.

### Known Limitations

- Browser tests still need setup by each repo: a setup command that downloads the browser,
  and the hosts it comes from allowed. This has not yet been tried on an installed factory.
  See [Checks that need a headless browser](docs/using-the-factory.md#checks-that-need-a-headless-browser).

## 1.1.0

A release with new features and bug fixes.

### Features

- **Choose which review findings are posted.** The setting `review-post-severity` (high,
  medium or low; high by default) sets the lowest severity posted. Lower findings are listed
  in the review's summary.
- **PDF tools for the agents.** The installer adds poppler-utils, qpdf and pypdf, so agents
  can read PDFs attached to work items.
- **A wiki on GitHub**, made from the guides.

### Bug Fixes

- **The service keeps responding while large builds run.** On Linux, jobs now run at low CPU
  and disk priority, and the installer sets up the disk so the service comes first. See
  [the Linux playbook](docs/playbooks/linux.md#the-kernels-writeback-and-swap-settings).
- **Starting a job no longer copies the whole build cache byte by byte.** On XFS or btrfs
  each file is cloned at once; on ext4 it is still copied, at low priority. The job's page
  says which.
- **A job that runs out of turns says so**, and shows the turns used against the limit,
  instead of "The agent stopped unexpectedly".

### Known Limitations

- It hasn't yet been seen on a real server whether the service keeps responding while Rust
  builds run on a small server with one slow disk. Until it has, give the work folder a fast
  disk of its own; see [Disk for large builds](docs/installing.md#disk-for-large-builds).

## 1.0.1

A release with one feature and one bug fix.

### Features

- **A Claude Code plugin.** The work item skill installs from the Sigil Suite marketplace, and
  each release publishes it: see [The Claude Code plugin](docs/claude-plugin.md).

### Bug Fixes

- **The work item skill's description loads.** Claude Code now has the description it chooses
  the skill by.

### Known Limitations

- **Pull requests on GitHub are open to collaborators only.** Issues are welcome: see
  [CONTRIBUTING.md](CONTRIBUTING.md).

## 1.0.0

The first public version: a Linux service that takes Azure Boards work items from plan to pull
request with Claude agents.

### Features

- **Stages started by tags.** Triage, refine, plan, implement, review, address, fix, test and
  release notes, each a Claude agent working in its own workspace.
- **Plan approval.** A person approves the plan before any code is written.
- **Whole Features.** A Feature is planned once, built story by story on its own branch, and
  reviewed as one pull request.
- **Sandboxed agents.** Each job runs in a sandbox, with the hosts it may reach set per repo.
- **Warm starts.** Jobs start from a per-repo cache of dependencies and build output.
- **The dashboard.** Jobs, work items, settings, credentials, spending limits, health and a
  tamper-evident audit log.
- **Slack and Teams.** Slack gets notifications, a thread per work item and buttons such as
  approving a plan; Teams gets notifications.

### Known Limitations

- **Large builds can stall a small disk.** With several large builds at once, the service can
  stop answering for up to a minute: see [Disk for large builds](docs/installing.md#disk-for-large-builds).
- **Linux only.** It runs on Debian or Ubuntu, WSL2 included; the macOS and Windows installers
  are planned for Version 2.
- **No stages started from chat, and no Microsoft Entra ID sign-in.** Both are planned for
  Version 2.
