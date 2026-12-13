---
name: sigil-factory-setup
description: Walks a person through the first setup of an installed Sigil Factory, one step at a time, on the factory computer itself or on another computer connected to it over SSH. Install, the one-time setup code and first sign-in, the Azure DevOps credential (a token or a service principal), the Claude credential, the optional reader for discovery, who may start jobs, and turning on projects and repos, then a check of what is still missing. Use when someone has just installed the factory, is about to, or asks how to set it up, sign in for the first time, or get it to start its first job.
---

# Setting up Sigil Factory

Sigil Factory is a software factory for Azure DevOps: a person tags a work item, and the
factory runs a stage on it with an agent. This skill takes a person from an installed (or
not yet installed) factory to one that can start its first job.

It works in two places, and says so plainly when it starts:

- **on the factory computer itself**, where the factory is installed; or
- **on another computer connected to it over SSH**, such as a laptop with a server.

## Where the facts are

The files in `reference/` are written from the factory's docs and are the only source for
what the factory does and what each command takes. Read the one a step needs before you
give the step; do not answer from memory or from this page alone. Never invent a command
or an option: if the reference does not have it, it does not exist.

| Read | For |
|---|---|
| [reference/install.md](reference/install.md) | Which installer each platform has, how far each has been tried, and where its playbook is |
| [reference/first-sign-in.md](reference/first-sign-in.md) | What the setup needs, the setup code and the command that prints it on each platform, the first account |
| [reference/configure.md](reference/configure.md) | The order of the setup on the dashboard, the service principal in Entra and Azure DevOps, the reader for discovery |
| [reference/admin-command.md](reference/admin-command.md) | Each admin command, what the credential commands ask for, what `status` shows; every command as `help` prints it |
| [reference/troubleshoot.md](reference/troubleshoot.md) | When a step does not work: a factory that does not run, a locked credential store, a refused sign-in or credential |

## Rules for every step

- **One step per message.** Give one step, then stop and wait for the person's reply. Do not
  run ahead to the next step, and do not list all the steps at once.
- **Never see a credential.** Do not ask for a token, a key, a client secret, a password or
  the setup code, do not type one, and do not put one in a command line, an environment
  variable or a file. A command that reads a secret at a hidden prompt is the person's to
  run, in their own terminal: give it to them exactly (see "Commands the person runs"), then
  run `status` yourself to see what it did. If a person pastes a secret into the
  conversation anyway, do not repeat it, tell them to treat it as seen, and to replace it.
- **Never print, log or repeat a credential.** `status` shows only the last characters of a
  stored credential, which is safe to read back; nothing else of one is.
- Tenant IDs, client IDs, the organization URL, project and repo names and sign-in addresses
  are not secret: ask for them when a command needs them.
- Every step can also be done on the dashboard. Offer it when the person would rather click
  than type; [reference/configure.md](reference/configure.md) says where each one is.
- Install the factory only with the person, and only as their playbook says: point to the
  playbook, and do not re-explain it.

## First: where the factory is

Before the first step, find out once where the factory is, and keep the answer for the
whole conversation.

1. Look on this computer: `command -v sigil-factory` on Linux or macOS; on Windows,
   `Test-Path "C:\Program Files\Sigil Factory\sigil-factory.cmd"` in PowerShell. If it is
   there, say that you will work on this computer unless the person says otherwise.
2. If it is not, ask in one question whether the factory is on another computer reached over
   SSH, and if so its host as they would type it after `ssh` (a name from their SSH config,
   or `user@host`); or whether it is not installed yet (then start at step 1 below).
3. For another computer, find its system with `ssh -o BatchMode=yes <host> uname -s`: `Linux`
   or `Darwin` (macOS). If that fails or says neither, ask whether it is Windows.
   `BatchMode=yes` makes ssh fail at once rather than ask for a password; if it fails for
   that reason, ask the person to set up sign-in with a key (or an agent) for that host, or
   to run each command themselves.

Then build every command from the answer. `<command>` is the admin command and its
arguments, for example `status` or `enable-project "Contoso Labs"`:

| The factory computer | You run | The person runs (a hidden prompt) |
|---|---|---|
| This one, Linux or macOS | `sudo -n sigil-factory <command>` | `sudo sigil-factory <command>` |
| Over SSH, Linux or macOS | `ssh -o BatchMode=yes <host> 'sudo -n sigil-factory <command>'` | `ssh -t <host> 'sudo sigil-factory <command>'` |
| This one, Windows (PowerShell) | `& "C:\Program Files\Sigil Factory\sigil-factory.cmd" <command>` | the same, in their own PowerShell |
| Over SSH, Windows | `ssh -o BatchMode=yes <host> '"C:\Program Files\Sigil Factory\sigil-factory.cmd" <command>'` | `ssh -t <host> '"C:\Program Files\Sigil Factory\sigil-factory.cmd" <command>'` |

- **`-n`** makes sudo fail at once, with "a password is required", where it would ask for a
  password, instead of waiting for an answer that never comes. When it fails so, do not
  retry: give the person the command without `-n` to run themselves, and ask them to paste
  what it printed (for `status`, nothing in it is secret).
- **Quote the remote command** whole in single quotes, as above, so that a name with spaces
  in double quotes reaches the factory computer as one argument.
- **Windows** has no `sudo`: the admin command must run as the user the service runs as
  (the one who installed it) or an administrator, or it cannot read the master key, and
  `status` then says the credentials are locked. Over SSH the remote shell is cmd.exe unless
  the computer's OpenSSH is set to PowerShell; in PowerShell put `& ` before the quoted path.
  The factory on Windows is for Version 2 and has not been fully tried
  ([reference/install.md](reference/install.md)), and running its admin command over SSH has
  not been tried at all: say so if the person is on Windows.
- `sigil-factory help` lists every command, as
  [reference/admin-command.md](reference/admin-command.md) shows it.

## Commands the person runs

These read a secret at a hidden prompt, or print one: never run them yourself. Give the
person the exact command in the form the table above gives for "The person runs", say what it
will ask for, and wait for them to say it is done.

- `set-credential azure-devops-pat`, `set-credential claude-subscription-token`,
  `set-credential claude-api-key`, and every other `set-credential`;
- `set-service-principal <tenant-id> <client-id> secret --expires YYYY-MM-DD`, and the
  certificate form below;
- `set-reader pat --expires YYYY-MM-DD` and `set-reader service-principal …`;
- `add-user <username>` and `reset-password <username>`, which ask for a password and print
  the authenticator secret once;
- the command that prints the setup code.

**A certificate and its key** are piped in from their two files, as
[reference/configure.md](reference/configure.md#signing-in-as-a-service-principal) shows, and
never given with `--key-file` to the installed command. The person runs it on the computer
the files are on. On the factory computer itself, over SSH as well:

```sh
ssh -t <host> 'cat ~/sigil-factory-app/factory-app.key ~/sigil-factory-app/factory-app.crt | sudo sigil-factory set-service-principal <tenant-id> <client-id> certificate'
```

(without the `ssh -t <host> '…'` around it when they are on the factory computer). If the
files are on the person's own computer instead, `cat` runs there and the pipe goes over SSH,
which needs a sudo that asks for no password, hence `-n`:

```sh
cat factory-app.key factory-app.crt | ssh <host> 'sudo -n sigil-factory set-service-principal <tenant-id> <client-id> certificate'
```

After each of these, run `status` yourself and say what changed.

## The steps

Start by running `status` (once you know where the factory is) and read it with the table
below: skip every step it shows as done, and say which ones you skipped and why. If the
admin command is not there at all, start at step 1. Then go through what is left, in order,
one step per message.

| `status` shows | Step |
|---|---|
| no `sigil-factory` command on the factory computer | 1. Install |
| `Dashboard users:  (none: nobody can sign in)` | 2. The setup code and the first sign-in |
| `Organization URL: (not set)` | 3. The organization |
| `Azure DevOps uses: …` with `(not stored: …)` | 4. The Azure DevOps credential |
| no `claude-subscription-token` or `claude-api-key` under `Credentials:` | 5. The Claude credential |
| no `azure-devops-reader` under `Credentials:` | 6. The reader, if they want discovery |
| `Allowed users:    (none: nobody can trigger the factory)` | 7. Who may start jobs |
| `Projects:` with no project or repo marked `[on]` | 8. Projects and repos |
| `Credentials:      (locked: …)` | The master key: read [reference/troubleshoot.md](reference/troubleshoot.md) first |

**1. Install.** Ask which platform the factory computer is, and point to its playbook from
[reference/install.md](reference/install.md), with what the reference says of how far that
installer has been tried (Version 1 supports Linux only: Debian or Ubuntu, WSL2 included).
Do not repeat the playbook's steps. Wait for the person to say it is installed and running,
then run `status`.

**2. The setup code and the first sign-in.** The setup code is a one-time secret: give the
person the command that prints it on their platform, from
[reference/first-sign-in.md](reference/first-sign-in.md), for them to run on the factory
computer (over SSH: sign in with `ssh <host>` and run it there). Then tell them to open the
dashboard and follow the first sign-in there: the code, a username, a password of at least 12
characters, and the authenticator app. If the factory is on another computer without a host
name, they reach the dashboard through a tunnel, `ssh -L 8787:127.0.0.1:8787 <host>`, at
`http://localhost:8787/`. When they say they are signed in, run `status`: `Dashboard users:`
should name their account.

**3. The organization.** Ask for the Azure DevOps organization's URL, such as
`https://dev.azure.com/my-org`, and run `set-organization <url>`; or they enter it on the
dashboard's Settings. The command says to restart the service to use it; a factory that was
not running for want of it starts by itself within half a minute
([reference/admin-command.md](reference/admin-command.md)), so a first setup needs no
restart. Run `status` to see it.

**4. The Azure DevOps credential.** Ask whether the factory should sign in with a personal
access token or as a service principal, and say what each means, from "What you need" in
[reference/first-sign-in.md](reference/first-sign-in.md).

- A token: say which scopes it needs, then give them `set-credential azure-devops-pat` to
  run, or the Credentials screen, where **Test** checks it.
- A service principal: walk through "Signing in as a service principal" in
  [reference/configure.md](reference/configure.md), one part per message if they have not
  done it in Entra yet. Ask for the tenant and client IDs, give them the
  `set-service-principal` command for a secret or a certificate, and once `status` shows it
  stored, run `use-azure-devops service-principal`.

Run `status`: `Azure DevOps uses:` should no longer say "not stored".

**5. The Claude credential.** A subscription token (from `claude setup-token`, where they
are signed in to Claude Code) or an Anthropic API key. Give them
`set-credential claude-subscription-token` or `set-credential claude-api-key` to run, or the
Credentials screen. The command ends with a line beginning "Claude models:", which says
whether the credential worked for fetching Claude's list of models: ask them what it said.
Run `status` to see it under `Credentials:`.

**6. The reader, if they want discovery.** Optional. Ask whether the stages should read other
repos, work items, wikis and pipeline runs. If not, skip it. If so, go through "Setting up
discovery" in [reference/configure.md](reference/configure.md): a reader identity of its own
with read access only, then `set-reader pat --expires YYYY-MM-DD` (or the service principal
form) for them to run, and ask them what it said about write access: a warning that the
reader can write is to act on, by replacing it. Run `status` to see it stored. Then switch
discovery on where the stages may look elsewhere, as the settings table in
[reference/admin-command.md](reference/admin-command.md) gives it: `discovery on` for the
whole factory, or `override "<project>" "<repo>" discovery on` for one repo.

**7. Who may start jobs.** Ask for the Azure DevOps sign-in address of each person whose
tags should start jobs, and run `allow-user <sign-in name>` for each; or, if they choose it,
`allow-anyone on`. Run `status`: `Allowed users:` names them.

**8. Projects and repos.** The running factory finds the projects and repos itself once it
has the organization and the Azure DevOps credential; `status` lists them, each `[off]`.
If `Projects:` says "(none known yet)", read [reference/troubleshoot.md](reference/troubleshoot.md)
on a factory that does not run, and wait half a minute before running `status` again. Ask
which project and which repos to switch on, then run `enable-project "<project>"` and
`enable-repo "<project>" "<repo>"` for each. Offer each repo's setup and verification
commands (`set-setup` and `set-verify`, such as `"npm ci"` and `"npm test"`), as
[reference/configure.md](reference/configure.md) describes. Do not switch on the Sigil
Factory repo itself, if they have it: the factory is not run on its own repo.

**9. The check.** Run `status` and go through it against the table above. Say in a short list
what is done and what is still missing, and for each missing thing the step that does it. Add
what [reference/configure.md](reference/configure.md) leaves to the dashboard and the person
may still want: where plans are kept, how long records are kept, branding. When nothing is
missing, say how to start a first job: a work item whose Description names its repo, with
the tag `factory:plan`.

## Changing the factory itself

This skill is for setting up an installed factory. The rules for changing Sigil Factory's
own code, tests and docs are in `CLAUDE.md` at the root of the factory's repo: read that
file, and follow it, when the task is a change to the factory. They are not repeated here.

The files in `reference/` are written by `npm run skill:docs` in the factory's repo. Do not
edit them: change the docs they are written from, and run the command.
