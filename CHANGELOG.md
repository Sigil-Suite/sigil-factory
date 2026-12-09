# Changelog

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

- **A Claude Code plugin.** The work item skill installs from a marketplace, a small
  repository of its own: `claude plugin marketplace add Sigil-Suite/sigil-plugins`, then
  `claude plugin install sigil-factory@sigil-suite`. The plugin carries the factory's version,
  and each release publishes it. See [docs/claude-plugin.md](docs/claude-plugin.md).
- **The skill's description loads.** Its front matter was not valid YAML, so Claude Code
  loaded the skill with no description to choose it by. `npm run lint` now fails on front
  matter that YAML would misread.
- **Pull requests on GitHub** are open to the repository's collaborators only, as
  [CONTRIBUTING.md](CONTRIBUTING.md) says. Issues are welcome.

## 1.0.0

The first public version. Sigil Factory runs as a Linux service (Debian or Ubuntu, WSL2
included), installed with `deploy/install.sh`, and works against Azure DevOps with an
Anthropic API key.

- **Stages:** triage, refine, plan, implement, review, address, fix, test and release notes,
  started by tags on Azure Boards work items, each a Claude agent working in its own workspace.
- **Plan approval:** a person approves the plan before any code is written.
- **Whole Features:** a Feature is planned once, built story by story onto its own branch,
  and reviewed as one pull request.
- **Sandboxed agents:** each job's agent and commands run in a sandbox, with the hosts it may
  reach set per repo.
- **Warm starts:** jobs start from a per-repo cache of dependencies and build output.
- **The dashboard:** jobs, work items, settings, credentials, spending limits, health, and an
  audit log, a tamper-evident record of who did what.
- **Slack:** notifications, a thread per work item, and buttons on the factory's messages,
  such as approving a plan. Teams gets notifications.

**Known limit:** with repos that build large output, such as Rust, several jobs at once can
saturate a small disk, and the service can then stop answering for up to a minute before it
recovers. Give the work folder a fast disk of its own, and lower Jobs at once until the disk
keeps up: see [Disk for large builds](docs/installing.md#disk-for-large-builds).

What has been checked against the real services, and what has not, is in
[docs/live-checks.md](docs/live-checks.md). The macOS and Windows installers, starting a stage
from chat, and sign-in with Microsoft Entra ID are planned for Version 2.
