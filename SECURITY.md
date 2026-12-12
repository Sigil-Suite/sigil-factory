# Security

Sigil Factory holds credentials for Azure DevOps and Claude, and runs agents that execute
commands. A weakness in it matters.

## Reporting a vulnerability

Do not open a public issue for a security problem.

Report it privately through the repository's **Security** tab on GitHub ("Report a
vulnerability"), or by email to hello@sigil-suite.com. Say what you found, how to reproduce
it, and which version or commit you were running. You will get an answer as soon as the maintainer has read it; this is a
project maintained in spare time, so allow a few days.

## What to expect

- A fix is made on `main`. There are no maintained older versions.
- The report is credited in the change unless you ask otherwise.

## Known limits

These are documented, not secrets, and are not vulnerabilities to report:

- The agents run as the same operating-system account as the service, so an agent that
  is talked into it can read what that account can read, including the factory's database
  and master key. See "What the service and its agents can reach" in
  [docs/playbooks/linux.md](docs/playbooks/linux.md).
- A work item, a pull request comment and a repository's files are text other people
  wrote. The stage prompts treat them as data, not instructions, but no prompt makes that
  certain. Switch the factory on only for repos and people you trust with a shell on the
  machine it runs on.
- A repository's `.claude/settings.json` can turn on Claude Code plugins, and the factory
  fetches them, outside the agent's sandbox, from the addresses that file names: any public
  HTTPS host, without credentials, and the factory's own Azure DevOps organization, with its
  credential. Their hooks, MCP servers, LSP servers and monitors are left out, but their
  skills and commands are text the agent follows, like the repository's own files. The file
  is read from the branch the job works from, so anyone who can push to that branch decides
  which marketplaces of the organization the factory's token fetches, and what text the agent
  is given from them. See "A repo's plugins" in
  [docs/internals.md](docs/internals.md#a-repos-plugins).
- With discovery on, the plan, implement and review agents read other repos and work items
  through the factory, as the reader identity. They never hold its credential. The factory
  makes only read calls with it, apart from the check of whether it can write, whose probes are
  built to be refused. Its reach is still the reader's memberships: a prompt injection in a work
  item, a file or anything the tools return can have the agent read whatever else the reader
  may read, within the job's limits. Give the reader only the projects and repos a stage may
  draw on, with read access and nothing more. The factory checks a stored reader for write
  access, and uses one that can write all the same, with a warning. See "Setting up discovery"
  in [docs/using-the-factory.md](docs/using-the-factory.md#setting-up-discovery).
- What the reader read reaches people who may not read it in Azure DevOps. Widest of all, the
  job's transcript on the dashboard keeps the whole text of every answer the tools gave and of
  the agent's messages, so anyone who can sign in to the dashboard, a viewer included, can read
  it, as they can in the job's export and the record of a change, until the retention policy
  removes the transcript. The agent can also put what it read into the Plan work item, the
  change, its pull request or a comment, where everyone who can read those sees it.
- That includes pipeline logs. A stage that reads a failed pipeline run is given the last lines
  of each failed step's log (30 by default), and they go into the transcript with the rest. A
  log holds whatever the build printed: paths, versions, test output, and anything a script
  echoed that Azure DevOps did not mask as a secret. Set
  [Log lines discovery gives of a failed step](docs/settings.md#log-lines-discovery-gives-of-a-failed-step)
  (`discoveryLogLines`) to 0 to give the steps and their errors with no log text, or leave
  Build (Read) off the reader's token to give no pipeline runs at all.
- Implement's pull request lists each file, folder and work item the agent read with the
  discovery tools beyond the plan's sources, by project, repo and path or ID. Whoever can read
  the pull request sees those names, even where they may not read those repos and work items
  themselves. See "The plan's sources" in
  [docs/internals.md](docs/internals.md#the-plans-sources).
