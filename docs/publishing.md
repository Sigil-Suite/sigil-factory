# Publishing to GitHub

Where the repository lives, how its public copy on GitHub is made and kept up to date, and
what happens to an issue or a pull request opened there. For contributors, the short form is
in [CONTRIBUTING.md](../CONTRIBUTING.md).

## Where things live

- **Azure DevOps is the home.** The repository, its full history, the backlog (Azure Boards)
  and the pipeline (`azure-pipelines.yml`) are there, and every change reaches `main` through
  a pull request there that the pipeline has passed.
- **GitHub has a one-way mirror of `main`,** at
  [github.com/Sigil-Suite/sigil-factory](https://github.com/Sigil-Suite/sigil-factory).
  Nothing is merged on GitHub, and nothing flows back from it on its own.
- **The public history starts from one commit** of the tree as it was when it was first
  published. The history before it stays in Azure DevOps only: it was written before the
  repository was meant to be public, and only the tree has been cleaned of private names.
  Each later public commit brings the tree up to a later commit of `main`.
- **The GitHub wiki is made from `docs/`,** at
  [github.com/Sigil-Suite/sigil-factory/wiki](https://github.com/Sigil-Suite/sigil-factory/wiki),
  and replaced at each publish. The guides stay the only copy; see [The wiki](#the-wiki).

## What must not be published

The published tree holds no private host, organization or project name, no personal address
and no credential. Test fixtures and examples use made-up names: the project Contoso Labs,
the repos Contoso Web and Contoso App, the organization `example`, and people such as Ana and
Ben. The name Sigil Factory and the copyright lines naming its author stay.

`scripts/private-scan.mjs` checks a tree for both kinds of thing:

- **A deny list** of private names, kept outside the repository, because it names them itself.
  It is never committed. Keep it at `~/.sigil-factory/deny-list.txt`, beside the master key of
  a development machine, and give its path with `--deny <file>` or the environment variable
  `SIGIL_FACTORY_DENY_LIST`. One term a line, matched as plain text whatever its case; a line
  starting with `re:` is a regular expression; a line starting with `#` is a comment. List
  the private project and repo names in every spelling (with a space, `_`, `-`, `%20`), the
  organization, hosts and addresses, personal email addresses (or a pattern for the common
  mail providers) and IDs read from the live organization (tenant, app, project).
- **Credentials by their real shape**, built into the script: Anthropic keys and tokens,
  Slack tokens and webhook addresses, Teams workflow signatures and webhook addresses, Azure
  DevOps personal access tokens, Microsoft Entra client secrets, GitHub tokens, AWS keys,
  private keys and signed tokens. A value that also says it is made up (it contains `test`,
  `example`, `fake` or `0123456789`, as the repo's test values do) is not reported.

```sh
export SIGIL_FACTORY_DENY_LIST="$HOME/.sigil-factory/deny-list.txt"
npm run scan:private                 # the files git tracks in this checkout
npm run scan:private -- <folder>     # another checkout, or any folder
```

It prints the file and line of each find, and for a deny list term the list's line number
rather than the term; it never prints what a credential pattern matched. It exits 1 when it
finds something and 2 when it cannot run, without a deny list for instance. Run it before
publishing, and after a change that adds names to fixtures or docs.

The pipeline runs it on every build, pull requests included, so a private name fails the pull
request that adds it rather than the next release. It reads the deny list from the secure file
`sigil-factory-deny-list.txt` in the project's pipeline library (Pipelines › Library › Secure
files), which the pipeline must be allowed to use. When the list changes, upload it there again:
a build without it fails.

## Making a public commit

`scripts/public-snapshot.mjs` makes the commit and scans it. It never pushes and never adds
a remote; pushing is done by hand, and only on the owner's go-ahead.

```sh
export SIGIL_FACTORY_DENY_LIST="$HOME/.sigil-factory/deny-list.txt"
git fetch origin && git switch main && git pull --ff-only

# The first public commit: one commit, with no parent.
npm run publish:snapshot -- --author "Name <id+user@users.noreply.github.com>"

# A later one, on top of what GitHub holds.
git clone https://github.com/Sigil-Suite/sigil-factory.git ../sigil-factory-public     # once; git -C ../sigil-factory-public pull later
npm run publish:snapshot -- --onto ../sigil-factory-public --author "Name <id+user@users.noreply.github.com>"
```

What it does:

1. Writes the tree of `main` (or `--ref <commit>`) into a new folder under the system's
   temporary folder (or `--out <folder>`), through an index of its own, so the checkout is
   not touched. Only what git tracks is in it, with the line endings and executable bits git
   stores, and the script checks that the tree it made is the commit's tree, object for
   object.
2. With `--onto`, clones the given public checkout first and makes the commit on top of its
   `HEAD`. The message lists the subjects of the commits since the one the last public commit
   was made from, which its `Source-Commit:` line names, and adds a `Co-authored-by:` line for
   each other author among them. Tools
   get no line: the factory's service identity, which has no mail address, and AI assistants
   (an `@anthropic.com` address or a name starting "Claude"). An
   author whose address the deny list matches gets no line; the script names them, and they
   are credited by hand if they are not the publisher under another name. The clone's
   `origin`, the folder it was made from, is removed, so the result has no remote at all.
3. Scans the tree, the commit message and the author against the deny list and the
   credential patterns. On a find it stops and leaves the folder uncommitted: take the find
   out of `main` through a pull request and make the commit again.
4. Commits, with the author given (or this checkout's git user), and prints the folder, the
   commit and the command to push it.

Give `--author` an address that may be public, such as a GitHub noreply address: the
script refuses an author the deny list matches, which a personal address in it does.

Then read the commit (`git -C <folder> show --stat`), and with the owner's go-ahead push it:

```sh
git -C <folder> push https://github.com/Sigil-Suite/sigil-factory.git main
```

The first push goes to an empty repository. A later one is a fast-forward of GitHub's `main`;
if GitHub's `main` has moved since the clone was pulled, pull it and make the commit again.

### Keeping the mirror up to date

Each publish is the same by hand: after changes have merged into `main` in Azure DevOps, make
the next commit with `--onto` and push it. One public commit may carry many merges. The
pipeline does not publish: it holds no GitHub credential, and a push to the public repository
is a person's decision.

### Releases

A version is published when the commit that carries it is. Before the merge in Azure DevOps,
the version is raised in every workspace's `package.json` and in `package-lock.json` (`npm
version <x.y.z> --workspaces --include-workspace-root --no-git-tag-version`), and in the
plugin's manifest, `skills/.claude-plugin/plugin.json` (see [The Claude Code
plugin](claude-plugin.md); `npm run lint` fails until the two agree), and `CHANGELOG.md` gets
the version's entry. After the public commit is pushed, the release is made on GitHub: a tag
`v<x.y.z>` on that commit, and a release of the same name whose notes are the changelog's
entry, with its links made absolute.

```sh
gh release create v<x.y.z> -R Sigil-Suite/sigil-factory --target main --title "Sigil Factory <x.y.z>" --notes-file <the entry>
```

Then the plugin is published to its marketplace repository, with the release's version:
`npm run publish:plugin`, as [Publishing it](claude-plugin.md#publishing-it) says.

## The wiki

The wiki shows the guides for people who install and run the factory, with a sidebar, a home
page and the dashboard's screenshots. It is made from `docs/` and never edited on GitHub, so
it says what the published commit says. `apps/server/src/wiki/wiki.ts` decides what goes in
it, and `scripts/wiki.mjs` writes it:

- **A page for each guide** in `WIKI_GROUPS`, titled for readers ("Linux and WSL2" for
  `docs/playbooks/linux.md`), without the guide's own first heading, and opened by a list of
  its sections when it has more than two. The guides for developers (`DEVELOPER_GUIDES`:
  testing, internals and this page) stay in the repository. A guide the README's table of
  documentation lists must be in one of the two lists, or `npm run lint` fails.
- **Links that work in the wiki.** A link to a guide that is a page becomes a link to the
  page, keeping its anchor; a link to anything else in the repository becomes a link to it on
  GitHub's `main`.
- **`Home`, `_Sidebar` and `_Footer`.** The home page and the sidebar list the pages in their
  groups, the home page with what the README's table says of each; the footer names the
  commit the wiki was made from.
- **The screenshots, in the reader's theme.** Each picture of the dashboard in `docs/images`
  has a twin for the dark theme (`jobs.png` and `jobs-dark.png`). A guide links only the
  light one; in the wiki it becomes a `<picture>` that GitHub shows in the reader's light or
  dark theme. The dark one is given by its full address in the wiki, because GitHub does not
  rewrite a `<source>`'s address the way it does an `<img>`'s.
- **The Sigil branding, in pictures.** GitHub gives a wiki no styles of its own: its fonts,
  colours and theme are GitHub's. So the brand is carried by pictures in `docs/wiki`: a banner
  over the home page and the factory's icon over the sidebar, on the factory's purple, which
  reads in either theme. A docs site in the Sigil theme is for later.

`npm run lint` runs `tsx scripts/wiki.mjs --check`, which fails when a guide links to a file
that is not in the repository, a screenshot is shown by no guide, or a guide is placed in
neither list.

### Screenshots

`npm run docs:screenshots` takes them, after `npm run build`, with the browser tests'
harness (`e2e/harness/server.ts`): the built factory with a fake Azure DevOps and a scripted
agent, so every name in them is made up. The script is `e2e/screenshots/dashboard.shots.ts`
and its configuration `playwright.screenshots.config.ts`; it is not a test, and the pipeline
does not run it. It goes through first-run setup, tags three work items so that one job has
succeeded, one has failed and one is running, and saves each screen at 1280 by 800 in both
themes. `e2e/screenshots/brand.shots.ts` draws the wiki's banner and icon into `docs/wiki`
from the dashboard's icon (`apps/web/public/favicon.svg`). Run it again after a change to a
screen a guide shows, look at what changed, and
commit `docs/images`. If the browser tests' ports are taken, set `E2E_PORT` and
`E2E_CONTROL_PORT`.

### Publishing the wiki

The wiki is published with the public commit it was made from. GitHub's wiki is a git
repository of its own, created by the first page saved on GitHub (the repository's
Settings, Features, Wikis on, with "Restrict editing to collaborators only"). Then:

```sh
git clone https://github.com/Sigil-Suite/sigil-factory.wiki.git <folder>
npm run wiki -- --out <folder> --deny <deny list>
git -C <folder> diff --cached --stat
```

`npm run wiki` replaces everything in the clone but `.git` with the wiki made from this
checkout, stages it, and scans the pages with the deny list first, writing nothing when the
scan finds anything. Make it from the commit that was published, read what changed, commit
it with the public author, and with the owner's go-ahead push it:

```sh
git -C <folder> commit --author "<name> <<public address>>" -m "Sigil Factory wiki, from <commit> of main"
git -C <folder> push
```

## The repository's settings

Set on GitHub by hand, and written here so that they can be checked:

- **Features:** Issues on; Projects, Discussions and Sponsorships off. Wikis off until the
  [wiki](#the-wiki) is first published, then on with "Restrict editing to collaborators only".
  Pull requests can be opened by collaborators only.
- **Actions:** disabled. The pipeline in Azure DevOps builds and tests the code; nothing runs
  on GitHub.
- **Rules:** a branch ruleset, "Protect main", on the default branch: it cannot be deleted or
  force-pushed. GitHub's free plan offers rulesets only on a public repository, so it was made
  just after the repository went public.
- **Security:** private vulnerability reporting, which [SECURITY.md](../SECURITY.md) points to,
  secret scanning with push protection, and Dependabot alerts. Dependabot's own pull requests
  are off: a dependency is changed in Azure DevOps.
- **About:** the description, `https://www.sigil-suite.com` as the website, and the topics. The
  social preview is the factory's icon.

## Issues

Issues are opened on GitHub. They are triaged there by hand: a question is answered on the
issue, and anything to be done becomes a work item in Azure Boards, whose number is written
on the issue. The issue is closed with a link to the public commit that settles it, or with
the reason it will not be done.

A security problem is not an issue: [SECURITY.md](../SECURITY.md) says how to report it.

## Pull requests

Pull requests are not accepted on GitHub: the code is maintained in Azure DevOps, and the
mirror only publishes it. The repository lets only its collaborators open one, and
[CONTRIBUTING.md](../CONTRIBUTING.md) and the repository's pull request template say so; one
opened anyway is closed with a link to CONTRIBUTING.md. Anyone
who wants to change the factory forks it under its licence, and a change worth having
upstream is suggested in an issue and made in Azure DevOps.
