# Changelog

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
