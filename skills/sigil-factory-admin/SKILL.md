---
name: sigil-factory-admin
description: Runs common tasks with Sigil Factory's admin command (sigil-factory, or sigil-factory.cmd on Windows), on the factory computer itself or on another computer connected to it over SSH, and explains what it printed. Status and what each line means, replacing an expiring Azure DevOps, Claude or reader credential, switching projects and repos on or off, reading and changing settings for the whole factory, a project or a repo, pausing and draining before a stop or an upgrade, dashboard accounts, retention, backups and the audit log. Use when someone asks to check, configure or look after an installed factory from a terminal, or asks what a line of its status means.
---

# The Sigil Factory admin command

Sigil Factory is a software factory for Azure DevOps. On an installed factory, the admin
command configures it from a terminal on the machine it runs on: `sudo sigil-factory
<command>` on Linux and macOS, `sigil-factory.cmd <command>` on Windows. This skill picks the
command for a task, runs it, and says what it printed.

It works in two places, and says so plainly when it starts:

- **on the factory computer itself**; or
- **on another computer connected to it over SSH**, such as a laptop with a server.

## Where the facts are

The files in `reference/` are written from the factory's docs and are the only source for
what each command takes and prints. Read the one a task needs before you build a command; do
not answer from memory or from this page alone. Never invent a command or an option: if
[reference/every-command.md](reference/every-command.md) and the others do not have it, it
does not exist. Say so, and say what does.

| Read | For |
|---|---|
| [reference/every-command.md](reference/every-command.md) | Every command and its options, as `help` prints it. Read it before building any command |
| [reference/configuring.md](reference/configuring.md) | The credentials (token, service principal, reader), what each `status` line says, the settings' commands, `override` and `overrides` |
| [reference/settings.md](reference/settings.md) | Every setting: its values, its default, its command, and whether a project or a repo may set it |
| [reference/credentials.md](reference/credentials.md) | What each credential needs, renewing a service principal's secret or certificate, making the reader |
| [reference/drain-and-upgrade.md](reference/drain-and-upgrade.md) | Draining before a stop or an upgrade, and what each platform's upgrade does |
| [reference/day-to-day.md](reference/day-to-day.md) | Each platform's commands for the service: whether it runs, its log, restart, stop, health |
| [reference/accounts.md](reference/accounts.md) | Dashboard accounts and roles, and the commands for them |
| [reference/records.md](reference/records.md) | Retention and `purge`, backups and disk space, the audit log's checks and export, the record of a change |
| [reference/master-key.md](reference/master-key.md) | Rotating the master key |
| [reference/troubleshoot.md](reference/troubleshoot.md) | What a sign that something is wrong means, and what to do |

## First: where the factory is

Find out once where the factory is, and keep the answer for the whole conversation.

1. Look on this computer: `command -v sigil-factory` on Linux or macOS; on Windows,
   `Test-Path "C:\Program Files\Sigil Factory\sigil-factory.cmd"` in PowerShell. If it is
   there, say that you will work on this computer unless the person says otherwise.
2. If it is not, ask in one question for the host of the factory computer, as they would
   type it after `ssh` (a name from their SSH config, or `user@host`).
3. Find its system with `ssh -o BatchMode=yes <host> uname -s`: `Linux` or `Darwin` (macOS).
   If that fails or says neither, ask whether it is Windows. `BatchMode=yes` makes ssh fail
   at once rather than ask for a password; if it fails for that reason, ask the person to
   set up sign-in with a key (or an agent) for that host, or to run each command themselves.

Then build every command from the answer. `<command>` is the admin command and its
arguments, for example `status` or `overrides "Contoso Labs" "Contoso Web"`:

| The factory computer | You run | The person runs (a hidden prompt) |
|---|---|---|
| This one, Linux or macOS | `sudo -n sigil-factory <command>` | `sudo sigil-factory <command>` |
| Over SSH, Linux or macOS | `ssh -o BatchMode=yes <host> 'sudo -n sigil-factory <command>'` | `ssh -t <host> 'sudo sigil-factory <command>'` |
| This one, Windows (PowerShell) | `& "C:\Program Files\Sigil Factory\sigil-factory.cmd" <command>` | the same, in their own PowerShell |
| Over SSH, Windows | `ssh -o BatchMode=yes <host> '"C:\Program Files\Sigil Factory\sigil-factory.cmd" <command>'` | `ssh -t <host> '"C:\Program Files\Sigil Factory\sigil-factory.cmd" <command>'` |

- **`-n`** makes sudo fail at once, with "a password is required", where it would ask for a
  password, instead of waiting for an answer that never comes. When it fails so, do not
  retry: give the person the command without `-n` to run themselves, and ask them to paste
  what it printed.
- **Quote the remote command** whole in single quotes, as above, so that a name with spaces
  in double quotes reaches the factory computer as one argument.
- **Windows** has no `sudo`: the admin command must run as the user the service runs as (the
  one who installed it) or an administrator, or it cannot read the master key, and `status`
  then says the credentials are locked. Over SSH the remote shell is cmd.exe unless the
  computer's OpenSSH is set to PowerShell; in PowerShell put `& ` before the quoted path. The
  factory on Windows is for Version 2 and has not been fully tried, and running its admin
  command over SSH has not been tried at all: say so if the person is on Windows.
- The service's own commands (restart, its log) are not the admin command: take them from
  [reference/day-to-day.md](reference/day-to-day.md), and run them in the same way, local or
  over SSH, with `sudo -n` where the playbook has `sudo`.

## Rules for every task

- **Say what you will run before you run it**, in a sentence, then run it and explain what it
  printed: what each line means for the person, and what to do next if anything. Quote a
  line only as the command printed it.
- **Ask first, and wait for a clear yes**, before anything that deletes, replaces or drains:
  `delete-credential`, storing a credential where one is already stored, `remove-user`,
  `purge`, a shorter `set-retention`, `drain` and `drain --cancel`, `pause`,
  `disable-project` and `disable-repo`, `disable-webhooks`, `rotate-master-key`, a command
  given `none` that clears a list, and restarting or stopping the service. Say what it will
  do, from the reference (`purge` cannot be undone; a stop cancels running jobs), and what
  it leaves.
- **Read before you change.** Run `status`, or `overrides <project> [repo]` for one project or
  repo, first, so that you change what is there and can say what was there before.
- **Never see a credential.** Do not ask for a token, a key, a client secret or a password,
  do not type one, and do not put one in a command line, an environment variable or a file.
  A command that reads a secret at a hidden prompt, or prints one, is the person's to run, in
  their own terminal: give it to them exactly, in the form the table above gives for "The
  person runs", say what it will ask for, and wait for them to say it is done. Then run
  `status` yourself to see the result. If a person pastes a secret into the conversation
  anyway, do not repeat it, and tell them to treat it as seen and replace it.
- **Never print, log or repeat a credential.** `status` shows only the last characters of a
  stored credential, a service principal's IDs and its certificate's thumbprint, none of
  which is secret; nothing else of one is ever shown.
- This skill does not run the factory on the Sigil Factory repo itself: do not switch that
  repo on.

### Commands the person runs

- `set-credential <name>`, for every credential;
- `set-service-principal <tenant-id> <client-id> secret --expires YYYY-MM-DD`, and
  `set-service-principal <tenant-id> <client-id> certificate` with the certificate and key
  piped in;
- `set-reader pat --expires YYYY-MM-DD` and `set-reader service-principal …`;
- `add-user <username> [role]` and `reset-password <username>`, which ask for a password
  and print the authenticator secret once.

**A certificate and its key** are piped in from their two files, never given with
`--key-file` to the installed command ([reference/configuring.md](reference/configuring.md)).
The person runs it on the computer the files are on; on the factory computer, over SSH:

```sh
ssh -t <host> 'cat factory-app.key factory-app.crt | sudo sigil-factory set-service-principal <tenant-id> <client-id> certificate'
```

If the files are on the person's own computer, `cat` runs there and the pipe goes over SSH,
which needs a sudo that asks for no password:

```sh
cat factory-app.key factory-app.crt | ssh <host> 'sudo -n sigil-factory set-service-principal <tenant-id> <client-id> certificate'
```

## Tasks

### Status, and what it means

Run `status`. Explain it line by line only where a line needs it, from
[reference/configuring.md](reference/configuring.md), and lead with what needs doing:

- `Queue:` running, `paused` or `draining`; a drain line under it says who started it, why,
  and its deadline.
- `Jobs at once:` with the recommendation for the machine, and a `WARNING:` line when the
  number is above it.
- `Azure DevOps uses:` the credential the factory signs in with; "(not stored: …)" means the
  factory cannot reach Azure DevOps.
- `Credentials:` each stored credential, with its ending or, for a service principal or the
  reader, its IDs and when it expires; "unreadable with this master key" means it must be
  stored again. `Credentials:      (locked: …)` means the command could not read the master
  key: see [reference/troubleshoot.md](reference/troubleshoot.md).
- `Agent sandbox:`, `Agent hosts:`, `Work folder:` and `Warm caches:` say what the machine
  can run and how much disk the caches use.
- `Dashboard users:`, `Allowed users:`, and `Projects:` with each project and repo `[on]`
  or `[off]` and the repo's commands.

For the service itself (is it running, its log), use
[reference/day-to-day.md](reference/day-to-day.md).

### Replacing a credential that expires

1. Run `status` and find the credential and its expiry. A token's own expiry is in Azure
   DevOps, not in `status`: ask when it runs out if the person does not know.
2. Say what the new one needs, from [reference/credentials.md](reference/credentials.md):
   the token's scopes, or for a service principal the renewal there (a new secret or
   certificate added in Entra beside the old one, stored in the factory, the old one removed
   once the factory works with the new one).
3. Ask before replacing it, then give the person the command to run: `set-credential
   azure-devops-pat`, `set-credential claude-subscription-token` or `claude-api-key`,
   `set-service-principal …`, or `set-reader …`. Storing it replaces the one stored.
4. Run `status` and check the new ending, thumbprint or expiry. For a Claude credential, ask
   what the line beginning "Claude models:" said.

### The reader for discovery

The reader is the second Azure DevOps identity discovery reads with, read-only. Go through
"Setting up discovery" in [reference/credentials.md](reference/credentials.md); give the
person `set-reader pat --expires YYYY-MM-DD` or `set-reader service-principal …` to run, and
ask what it said about write access: a reader that can write is a warning to act on.
`delete-credential azure-devops-reader` removes it, after a yes. Discovery itself is the
`discovery` setting: see "Settings" below.

### Projects and repos on or off

Run `status` to see each project and repo and whether it is `[on]`. Then `enable-project
"<project>"` or `disable-project "<project>"`, and `enable-repo "<project>" "<repo>"` or
`disable-repo "<project>" "<repo>"` (a yes first for switching off: the factory then refuses
its tags). A repo's commands are `set-setup`, `set-verify`, `set-holdout`,
`set-holdout-folder`, `set-environment` and `set-warm-up`, as
[reference/every-command.md](reference/every-command.md) gives them. Run `status` again to
show the change.

### Settings

- **Read:** `status` for the whole factory's main settings, and `overrides "<project>"` or
  `overrides "<project>" "<repo>"` for what a project or a repo overrides and what is in force
  there.
- **Change:** find the setting and its command in [reference/settings.md](reference/settings.md).
  For the whole factory it is its own command (`auto-review on`) or `override - - <setting>
  <value>`; for one project `override "<project>" - <setting> <value>`; for one repo
  `override "<project>" "<repo>" <setting> <value>`; `inherit` puts a project or a repo back
  to the level above. Models are `set-model <stage> <model|default>`, limits `set-limit`.
- Say what the command printed back, which says what is now in force. Guidance is written on
  the dashboard only; there is no command for it.

### Pausing, and draining before a stop or an upgrade

Read [reference/drain-and-upgrade.md](reference/drain-and-upgrade.md) first.

- `pause` holds the queue (tags are still queued, no new job starts) and `resume` lets it go
  again. Running jobs carry on.
- `drain --deadline <minutes> --reason "<why>"`, after a yes: no queued job starts, running
  jobs carry on, and at the deadline the service cancels what is still running. **It waits**
  until no job runs, which can be the whole deadline: run it in the background, or with a
  time limit as long as the deadline, or give it to the person to run. Stopping the wait (a
  time limit, Ctrl+C, a dropped SSH connection) leaves the drain in force; `status` shows
  `Queue:` as draining. Exit code 0 means every job finished, 1 that the deadline cancelled
  some or the drain was called off. Say what it printed.
- The factory does not stop by itself after a drain: what follows is the person's (a stop,
  an upgrade, or `drain --cancel` to take jobs again). The next start of the service ends the
  drain.
- An upgrade is the playbook's, run by the person: the installer drains by itself first (up
  to 30 minutes, `--drain-minutes` to change it), so a separate drain is only for a stop, or
  to start draining earlier. Give them the upgrade commands for their platform from the
  reference; do not run the installer yourself.

### Accounts

From [reference/accounts.md](reference/accounts.md): `add-user <username> [role]` and
`reset-password <username>` are the person's to run (they ask for a password and print the
authenticator secret). `set-role <username> <role>` you may run; `remove-user <username>`
after a yes. Who may start jobs from Azure DevOps is `allow-user` and `disallow-user`, or
`allow-anyone on|off`.

### Records, backups and the audit log

From [reference/records.md](reference/records.md): `retention` shows the periods and what
would go; `purge --check` says what `purge` would remove. `purge` removes for good: a yes
first, and offer a `backup <file>` before it. `verify-audit` checks the audit log's chain;
`export-record` writes the record of a work item or a pull request.

### The master key

Rotating it needs the service stopped and the key files: read
[reference/master-key.md](reference/master-key.md), run `rotate-master-key --check` first and
say what it reports, and leave the rotation itself, with its steps after, to the person
unless they ask you to run it and say yes.

## Changing the factory itself

This skill is for running an installed factory. The rules for changing Sigil Factory's own
code, tests and docs are in `CLAUDE.md` at the root of the factory's repo: read that file,
and follow it, when the task is a change to the factory. They are not repeated here.

The files in `reference/` are written by `npm run skill:docs` in the factory's repo. Do not
edit them: change the docs they are written from, and run the command.
