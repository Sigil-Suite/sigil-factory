# Changelog

## 1.3.0

A release with one feature and a bug fix.

### Features

- **The Claude Code plugin can set up and look after a factory.** Beside the work item skill,
  the plugin has a setup skill, which walks a person through the first setup one step at a
  time, and an admin skill for the server's everyday tasks. Both run the admin command for
  the person, on the factory computer or over SSH. See
  [The setup and admin skills](docs/claude-plugin.md#the-setup-and-admin-skills).

### Bug Fixes

- **The dashboard shows which version of the factory is running**, and a job's page links to
  the plan it wrote or built from. Before, neither was shown anywhere.

### Known Limitations

- **The admin command on Windows, and over SSH to Windows, has not been tried** with the
  setup and admin skills.
- **A plugin from a private repo outside the factory's Azure DevOps organization is not
  fetched**, nor one from an SSH address: the factory has no credentials to give them.
- **What an agent reads through discovery is shown to everyone who can see the job**: its
  transcript on the dashboard, the Plan work item and the pull request. Give the reader
  identity only the projects those people may read.

## 1.2.0

A release with two features and a bug fix.

### Features

- **Agents can search and read other repos and work items.** With discovery turned on for a
  project or repo and a read-only reader identity stored, plan, implement and review get
  read-only tools to search code and work items across the organization and read files at a
  commit, and to read wiki pages, pipeline runs (with the end of a failed step's log, as many
  lines as a setting says), pull requests with their review comments, and work item comments. The factory makes the calls as the reader, so the agent never holds a credential.
  A plan lists the sources it used, pinned to a commit or revision; approving the plan approves
  them, implement and review get copies, and the pull request names anything read beyond
  them. Off by default. See
  [What a stage may look up elsewhere](docs/using-the-factory.md#what-a-stage-may-look-up-elsewhere).
- **A job gets the Claude Code plugins its repo turns on.** The marketplaces and plugins a
  repo's `.claude/settings.json` declares are fetched for every job, from a public repo or from
  the factory's own Azure DevOps organization, so the agent has the repo's skills, commands
  and output styles. Their hooks and MCP servers are left out. See
  [Plugins a repo turns on](docs/using-the-factory.md#plugins-a-repo-turns-on).

### Bug Fixes

- **A fix that merges its target branch in gets a warm cache that matches the merge.** It was
  given one matched to the branch before the merge, so a merge that brought in new
  dependencies failed to build offline.

### Known Limitations

- **A plugin from a private repo outside the factory's Azure DevOps organization is not
  fetched**, nor one from an SSH address: the factory has no credentials to give them.
- **What an agent reads through discovery is shown to everyone who can see the job**: its
  transcript on the dashboard, the Plan work item and the pull request. Give the reader
  identity only the projects those people may read. That includes the end of a failed
  pipeline step's log: set the log lines to 0, or leave Build (Read) off the reader's token, to
  keep logs out.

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
