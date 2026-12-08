# Changelog

## 1.1.0

- **The service keeps answering while large builds run** (the known limit of 1.0.0). On
  Linux a job's processes start at CPU niceness 10 and the idle I/O class, in a cgroup of
  their own whose memory and disk writes give way to the service's (the unit now has
  `Delegate=yes`, and no longer `ProtectControlGroups=yes`). `deploy/install.sh` gives each
  disk under the data and work folders an I/O scheduler that honours those classes, by a udev
  rule, and sets the kernel to write a build's output in small steps and to keep the
  service's memory out of swap. The database commits without waiting for the disk each time,
  which under WAL can lose the last moments of work to a power cut but never corrupts it. See
  [the Linux playbook](docs/playbooks/linux.md#the-kernels-writeback-and-swap-settings).
- **A job's warm cache is cloned where the disk can.** The copy of a repo's cache and build
  output into a job's workspace runs as a job's processes do, at low priority, instead of
  inside the service, and on XFS (made with `reflink=1`) or btrfs each file is a clone, made
  at once. On ext4 every byte is still copied. The job's page says which, and how long it
  took; [Disk for large builds](docs/installing.md#disk-for-large-builds) says how to give
  the work folder a file system that clones.
- **A job that reaches its turn limit says so.** It failed as "The agent stopped
  unexpectedly"; it now says it reached the limit, with the turns it took against the stage's
  limit, and asks for the work item to be split or narrowed before a retry.
- **Reviews post findings from a severity you choose.** The setting Reviews post findings
  from (`review-post-severity`: high, medium or low, high by default) applies to every
  review, for the factory, a project or a repo. The findings below it are listed in the
  review's summary. A safety-critical repo still posts every finding.
- **PDF tools for the agents.** The installer adds poppler-utils, qpdf and pypdf, and the
  agents read a PDF attached to a work item a page at a time. poppler-utils is under the
  GPL, installed from the distribution as a separate program and run as a command, as
  [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) says.
- **A wiki on GitHub**, generated from the guides, with light and dark screenshots.

**Known limit:** whether the service now keeps answering while one or two Rust jobs build on
a small server with one slow disk has not yet been seen on a server. Until it has, the advice
in [Disk for large builds](docs/installing.md#disk-for-large-builds) stands: a fast disk of
its own for the work folder, with a file system that clones, and fewer jobs at once until the
disk keeps up.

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
