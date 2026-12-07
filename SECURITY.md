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
