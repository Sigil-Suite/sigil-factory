# Contributing

Thank you for looking. Sigil Factory is maintained in spare time by one person, so allow a few
days for an answer.

## Where things go

The repository's home is Azure DevOps, where its pipeline and backlog are. The GitHub
repository, [github.com/Sigil-Suite/sigil-factory](https://github.com/Sigil-Suite/sigil-factory),
is a one-way mirror of `main`: nothing is merged on GitHub.

- **Issues:** open them on GitHub. They are triaged by hand; what is to be done becomes a
  work item in the maintainer's backlog, and the issue says which and is closed when a public
  commit settles it.
- **Pull requests:** not accepted. The code is maintained in Azure DevOps, and on GitHub only
  the repository's collaborators can open a pull request. To change the factory for yourself, fork it: the
  [Apache License 2.0](LICENSE) allows that. To suggest a change, open an issue.
- **Security problems:** not in an issue. See [SECURITY.md](SECURITY.md).

How the mirror is made and kept up to date is in [docs/publishing.md](docs/publishing.md).

## Building and testing a fork

The first steps, on Linux and WSL2, are in the [README](README.md#get-started), with what
does and does not work on macOS and native Windows.

The rules for a change are in [CLAUDE.md](CLAUDE.md), which people and coding agents
follow alike; [docs/testing.md](docs/testing.md) explains the testing rules at length. In
short: run `npm run lint`, `npm run build`, `npm run typecheck` and `npm test` before you
send a change, add tests for what you change, start a new file with the copyright and licence
lines (`npm run headers` writes them), and update the page in `docs/` that describes it.

## Conduct

Everyone taking part in the project's issues is asked to follow the
[code of conduct](CODE_OF_CONDUCT.md).

## Licence

The project is licensed under the [Apache License 2.0](LICENSE). A fork keeps its licence and
`NOTICE`, and says what it changed.
