# The Claude Code plugin

The factory's Claude skills come to Claude Code as a plugin, `sigil-factory`, listed in a
marketplace, `sigil-suite`. The marketplace is a small GitHub repository of its own,
[Sigil-Suite/sigil-plugins](https://github.com/Sigil-Suite/sigil-plugins), so that adding it
does not download the whole factory. Today the plugin holds one skill, the
[work item skill](work-item-skill.md).

## Installing it

In Claude Code, add the marketplace once, then install the plugin from it:

```sh
claude plugin marketplace add Sigil-Suite/sigil-plugins
claude plugin install sigil-factory@sigil-suite
```

or, inside a session, `/plugin marketplace add Sigil-Suite/sigil-plugins` and
`/plugin install sigil-factory@sigil-suite`. Start a new session afterwards.

Claude picks the skill up when a question is about a work item for the factory, as
[Using it](work-item-skill.md#using-it) describes. To call it by name, type
`/sigil-factory:sigil-factory-work-items`: a plugin's skills are named after the plugin.

The plugin installs for you alone (user scope) unless you pass `--scope project`, which
records it in the project's `.claude/settings.json` so that everyone working in that repo is
offered it.

## Updating it

The plugin carries the factory's version. Claude Code takes a new version of the plugin when
the marketplace has one:

```sh
claude plugin marketplace update sigil-suite
claude plugin update sigil-factory@sigil-suite
```

Each [release](publishing.md#releases) of the factory publishes the plugin with the
release's version, so the plugin you have is the one that release's docs describe.

## Where it is

In the factory's repo, the plugin is the `skills` folder:

| File | What it is |
|---|---|
| `skills/.claude-plugin/plugin.json` | The plugin: its name, version and description, and `"skills": "./"`, as each folder beside it is a skill |
| `skills/.claude-plugin/icon.png` | The factory's icon, for a listing that shows one |
| `skills/sigil-factory-work-items` | The skill |

The marketplace repository holds a copy of that folder as `plugins/sigil-factory`, the
factory's `LICENSE` and `NOTICE`, a README, and `.claude-plugin/marketplace.json`, which lists
the plugin from `./plugins/sigil-factory`. The marketplace's files are written from code
(`marketplaceFiles` in `apps/server/src/skill/plugin-check.ts`), not kept by hand, and nothing
is changed in that repository except by the publishing below. Adding the marketplace clones
it, and installing the plugin copies its folder into Claude Code's plugin cache: about
160 KB.

## Publishing it

At each release, after the factory's public commit is pushed (see
[publishing.md](publishing.md#releases)), `npm run publish:plugin` makes the marketplace's
commit from `main`. Like the factory's public commit, it is made in a folder of its own and
scanned for private names and credentials, and it is never pushed by the script: a person
reads it and pushes it by hand, with the owner's go-ahead.

```sh
git clone https://github.com/Sigil-Suite/sigil-plugins.git ../sigil-plugins
export SIGIL_FACTORY_DENY_LIST=~/.sigil-factory/deny-list.txt
npm run publish:plugin -- --onto ../sigil-plugins --author "Name <id+user@users.noreply.github.com>"
claude plugin validate <the folder it made>
git -C <the folder it made> push https://github.com/Sigil-Suite/sigil-plugins.git main
```

The commit's message names the plugin's version and the factory's commit it was made from
(`Source-Commit:`). When the marketplace already has the plugin as `main` has it, nothing is
made. The marketplace repository has no tags or releases of its own: the factory's release
is the release.

## GitHub Copilot

The marketplace is named for Sigil Suite rather than for Claude, as GitHub Copilot is
expected to read it too: Copilot's skills take the same `SKILL.md` format, and the Copilot
CLI reads a marketplace's manifest from `.claude-plugin/`. **This has not been tried**, so no
Copilot steps are given here.

## Without Claude Code

On claude.ai, a skill is uploaded as a zip file, not installed from a marketplace: see
[Installing it](work-item-skill.md#installing-it). In Claude Code you can also copy the
skill's folder instead of installing the plugin; the skill is then called
`/sigil-factory-work-items`, with no plugin name before it, and is not updated with a
release.

## Keeping it right

`npm run lint` checks the plugin's manifest (`checkPluginManifest` in
`apps/server/src/skill/plugin-check.ts`, run by `scripts/skill-reference.mjs --check`):

- the plugin is named `sigil-factory` and its version is the one in the root `package.json`,
  so a release that raises one and not the other fails;
- it has a description, which the marketplace lists it with;
- its skills are the folders beside its manifest (`"skills": "./"`).

`npm run publish:plugin` holds the commit it publishes from to the same rules. The rest of
the format is Claude Code's to check: `claude plugin validate ./skills` for the plugin in the
factory's repo, and `claude plugin validate .` in the folder `publish:plugin` made for the
marketplace.
