# The Claude Code plugin

The factory's Claude skills come to Claude Code as a plugin, `sigil-factory`, listed in a
marketplace, `sigil-suite`. The marketplace is a small GitHub repository of its own,
[Sigil-Suite/sigil-plugins](https://github.com/Sigil-Suite/sigil-plugins), so that adding it
does not download the whole factory. The plugin holds three skills:

| Skill | Claude uses it when | By name |
|---|---|---|
| The [work item skill](work-item-skill.md), `sigil-factory-work-items` | someone writes, breaks down or checks a work item for the factory, or asks what a tag does, how an approval works or why a stage stopped | `/sigil-factory:sigil-factory-work-items` |
| The [setup skill](#the-setup-and-admin-skills), `sigil-factory-setup` | someone has just installed the factory, or is about to, and sets it up: the first sign-in, the credentials, the projects and repos | `/sigil-factory:sigil-factory-setup` |
| The [admin skill](#the-setup-and-admin-skills), `sigil-factory-admin` | someone looks after an installed factory from a terminal: its status, a credential that expires, projects and repos, settings, a drain before an upgrade, accounts, records | `/sigil-factory:sigil-factory-admin` |

## Installing it

In Claude Code, add the marketplace once, then install the plugin from it:

```sh
claude plugin marketplace add Sigil-Suite/sigil-plugins
claude plugin install sigil-factory@sigil-suite
```

or, inside a session, `/plugin marketplace add Sigil-Suite/sigil-plugins` and
`/plugin install sigil-factory@sigil-suite`. Start a new session afterwards.

Claude picks a skill up by what the question is about, as the table above says and
[Using it](work-item-skill.md#using-it) describes for the work item skill. To call one by
name, type its name from the table: a plugin's skills are named after the plugin.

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
| `skills/sigil-factory-work-items` | The work item skill |
| `skills/sigil-factory-setup` | The setup skill |
| `skills/sigil-factory-admin` | The admin skill |

Each skill is a `SKILL.md`, written by hand, and a `reference/` folder written from the docs
by `npm run skill:docs`, as [Keeping it in step with the docs](work-item-skill.md#keeping-it-in-step-with-the-docs)
describes; the work item skill also has its templates.

The marketplace repository holds a copy of that folder as `plugins/sigil-factory`, the
factory's `LICENSE` and `NOTICE`, a README, and `.claude-plugin/marketplace.json`, which lists
the plugin from `./plugins/sigil-factory`. The marketplace's files are written from code
(`marketplaceFiles` in `apps/server/src/skill/plugin-check.ts`), not kept by hand, and nothing
is changed in that repository except by the publishing below. Adding the marketplace clones
it, and installing the plugin copies its folder into Claude Code's plugin cache: about
400 KB with the three skills.

## The setup and admin skills

Both run the factory's [admin command](admin-command.md) for a person, and both work in two
places: on the factory computer itself, or on another computer connected to it over SSH. A
skill finds out once which it is (it looks for `sigil-factory` on the computer it runs on,
and otherwise asks for the SSH host), keeps the answer for the conversation, and builds
every command from it: `sudo -n sigil-factory <command>` on the factory computer,
`ssh <host> 'sudo -n sigil-factory <command>'` from another, and `sigil-factory.cmd` by its
full path when the factory computer is Windows, where there is no `sudo`. The `-n` makes a
sudo that would ask for a password fail at once, rather than wait; the skill then gives the
person the command to run themselves. The admin command on Windows, and over SSH to
Windows, has not been tried.

- **The setup skill** walks a person through the first setup, one step a message, waiting for
  their reply each time. It runs `status` first and skips what is done. The steps: install
  (it points to the [playbook](installing.md) for the platform), the setup code and the first
  sign-in, the organization, the Azure DevOps credential (a token or a service principal),
  the Claude credential, the reader for discovery if wanted, who may start jobs, the projects
  and repos, and a last `status` that says what is still missing.
- **The admin skill** picks the command for a task, runs it and explains what it printed:
  `status` and what its lines mean, a credential that expires, the reader, projects and repos
  on or off, settings for the whole factory, a project or a repo, `pause` and `drain`,
  accounts, retention, backups and the audit log, the master key. It asks for a yes before
  anything that deletes, replaces or drains.

**Credentials.** Neither skill sees, asks for or types a credential, or puts one in a command
line. A command that reads a secret at a hidden prompt, or prints one (`set-credential`,
`set-service-principal`, `set-reader`, `add-user`, `reset-password`, the command that prints
the setup code), is given to the person to run in their own terminal, with `ssh -t <host>`
in front when the factory is on another computer, and the skill then runs `status` to see
the result. A certificate and its key are piped in from their files, run by the person too.

**What they are written from.** Their `reference/` files are sections of these pages:

| Skill | File | Sections |
|---|---|---|
| Setup | `install.md` | [Installing](installing.md): the start of Options, and After installing |
| Setup | `first-sign-in.md` | [Setting up](playbooks/setting-up.md): What you need, First sign-in; the First sign-in of each playbook; [Dashboard accounts](dashboard.md#dashboard-accounts) |
| Setup | `configure.md` | [Setting up](playbooks/setting-up.md): Configure, Signing in as a service principal; [Setting up discovery](using-the-factory.md#setting-up-discovery) |
| Setup | `admin-command.md` | [The admin command](admin-command.md): Configuring from the terminal, Every command; the start of [The simple settings](settings.md#the-simple-settings) |
| Setup | `troubleshoot.md` | [Setting up](playbooks/setting-up.md): Troubleshoot |
| Admin | `configuring.md`, `every-command.md` | [The admin command](admin-command.md): Configuring from the terminal; Every command |
| Admin | `settings.md` | The start of [The simple settings](settings.md#the-simple-settings) |
| Admin | `credentials.md` | [Setting up](playbooks/setting-up.md): What you need, Signing in as a service principal; [Setting up discovery](using-the-factory.md#setting-up-discovery) |
| Admin | `drain-and-upgrade.md` | [Draining before a stop](admin-command.md#draining-before-a-stop); the Upgrade of each playbook |
| Admin | `day-to-day.md` | The Day to day of each playbook |
| Admin | `master-key.md` | [Rotating the master key](admin-command.md#rotating-the-master-key) |
| Admin | `records.md` | [The admin command](admin-command.md): Retention, Backups and disk space, Audit log tamper evidence, The record of a change |
| Admin | `accounts.md` | [The dashboard](dashboard.md): Dashboard accounts, Users and roles |
| Admin | `troubleshoot.md` | [Setting up](playbooks/setting-up.md): Troubleshoot |

The lists are `SETUP_REFERENCE` and `ADMIN_REFERENCE` in `apps/server/src/skill/skill-reference.ts`.
After changing one of these sections, run `npm run skill:docs` and commit the files it writes.

**Not tried.** The skills were checked by `npm run lint` and `claude plugin validate`, not
yet in a session against an installed factory, locally or over SSH.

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
