# The admin command

Everything that can be set up in the dashboard can also be set up from a terminal on the machine the factory runs on, and a few things only there. From a checkout it is `npm run factory -- <command>`; on an installed machine it is `sudo sigil-factory <command>` (Linux and macOS) or `sigil-factory.cmd <command>` (Windows).

## Configuring from the terminal

`npm run factory -- <command>` configures the factory from a terminal on the machine it
runs on. Projects, repos, verification commands, the allowlist and limits can also be
changed in the dashboard's Settings screen; credentials there or on the Credentials screen; accounts only from the terminal. Use absolute paths for the data folder,
the work folder and the key file, and set the same variables for the service and for the
command. The work folder holds the repo clones and job workspaces; without
`SIGIL_FACTORY_WORK_DIR` it is beside the data folder, with `-work` added to its name. It
must be outside the data folder, and the key file must be outside it
([Configuration](internals.md#configuration)):

```sh
export SIGIL_FACTORY_DATA_DIR=/var/lib/sigil-factory
export SIGIL_FACTORY_WORK_DIR=/var/lib/sigil-factory-work
export SIGIL_FACTORY_MASTER_KEY_FILE=/etc/sigil-factory/master.key

npm run factory -- generate-master-key /etc/sigil-factory/master.key
npm run factory -- set-organization https://dev.azure.com/my-org
npm run factory -- set-dashboard-url https://factory.example.com   # optional: comments link to the job
npm run factory -- set-time-zone America/New_York   # optional: the zone "today" and the daily cap are counted in; UTC until set
npm run factory -- set-credential azure-devops-pat          # asks for the value, without echo; or set-service-principal, below
npm run factory -- set-credential claude-subscription-token # or claude-api-key
npm run factory -- set-credential slack-bot-token   # optional: the Slack app's bot token (xoxb-…); see docs/integrations.md
npm run factory -- set-credential slack-app-token   # optional: its app-level token (xapp-…), for the buttons on its messages
npm run factory -- allow-user someone@example.com   # or: allow-anyone on
```

Start the service once so it discovers the projects and repos, then switch on what it may
work in:

```sh
npm run factory -- status
npm run factory -- enable-project "My Project"
npm run factory -- enable-repo "My Project" "My Repo"
```

A credential is never passed on the command line; it is typed at a prompt or piped in on
standard input. The prompt shows a star for each character, and a value that is the same
text pasted several times is refused. The Azure DevOps token needs to read and write work items and read code.
`npm run factory -- help` lists every command.

### The Azure DevOps credential: a token or a service principal

The factory signs in to Azure DevOps with a personal access token, or as a service
principal (an app registered in Microsoft Entra); each install chooses one, and the token is
in use until it chooses otherwise. [Signing in as a service
principal](playbooks/setting-up.md#signing-in-as-a-service-principal) has the steps in Entra
and Azure DevOps.

```sh
# On an installed factory: a certificate and its key, piped in from their two files (in either order):
cat ~/sigil-factory-app/factory-app.key ~/sigil-factory-app/factory-app.crt | sudo sigil-factory set-service-principal <tenant-id> <client-id> certificate
# From a development checkout, run as yourself: the command can read the two files itself (nothing is pasted or printed):
npm run factory -- set-service-principal <tenant-id> <client-id> certificate --key-file ~/sigil-factory-app/factory-app.key --cert-file ~/sigil-factory-app/factory-app.crt
# A certificate pasted at the hidden prompt instead:
npm run factory -- set-service-principal <tenant-id> <client-id> certificate
# A client secret, asked for at the hidden prompt, with the day it expires for the warning:
npm run factory -- set-service-principal <tenant-id> <client-id> secret --expires 2027-06-30

npm run factory -- use-azure-devops service-principal   # or: use-azure-devops pat
npm run factory -- delete-credential azure-devops-service-principal
```

- The tenant and client IDs are arguments: they are not secret. The client secret and the
  private key never are; `set-service-principal` refuses a `--secret` option.
- On an installed factory, pipe the two files in. `sudo sigil-factory` re-runs itself as the
  factory's service account, which cannot read a key file only you can read, while `cat`
  runs as you. Given `--key-file` there, the command says so and shows the piped form;
  nothing is stored. Do not loosen the key's permissions instead.
- With `--key-file` and `--cert-file` (a development checkout, run as yourself) the command
  reads the two PEM files itself and prints neither. On Linux and macOS it refuses a key file
  that other users of the machine can read or change, and says to run `chmod 600` on it
  first. Once stored, the files can be deleted or kept: the factory keeps its own encrypted
  copy in the credential store.
- At the hidden prompt, the PEM text is read line by line, without showing it, until a
  whole certificate and a whole private key have arrived (or Ctrl+D). The two may come in
  either order. A key with a passphrase is refused: the credential store is what protects it.
- The set (tenant, client, and secret or certificate) is stored as one credential, so storing
  a new one replaces all of it. `set-credential azure-devops-service-principal` is refused
  and points to `set-service-principal`.
- `set-credential slack-bot-token` stores the Slack app's bot token, and refuses any other
  kind of Slack token (one that does not start with `xoxb-`). Which channels the app posts
  to is set on the Settings screen, as the webhooks are; the admin command has no command
  for them. See [The Slack app](integrations.md#the-slack-app).
- `set-credential slack-app-token` stores the same app's app-level token, which opens the
  connection the [buttons](integrations.md#buttons) on its messages answer over, and refuses
  any other kind of token (one that does not start with `xapp-`, the bot token among them).
  The running service is not told: it looks again within a minute, and opens the connection
  then, as it closes it within a minute of `delete-credential slack-app-token`.
- `use-azure-devops` needs no master key. It applies to the running factory from its next
  request, with no restart, and says when the credential it chose is not stored yet. A
  factory that is not running because something it needs was missing (the organization URL,
  the chosen credential) tries to start again every 30 seconds, so storing or choosing it
  with the admin command starts it within half a minute, with no restart, as the dashboard
  does at once. `set-service-principal`, and `set-credential` of the Azure DevOps credential
  the factory is set to use, say so when they store it; `/healthz` shows the factory running
  once it has started. Like
  `use-claude`, it asks for no password and leaves no audit entry: the admin command is for
  whoever administers the machine. The dashboard's switch asks for the password again and is
  audited.
- `status` says which credential Azure DevOps uses and whether it is stored, and shows the
  service principal as `tenant …, client …, client secret ending in WXYZ, expires …` or
  `… certificate <thumbprint> (CN=…), expires …`. Never a secret or a key.

### The reader credential

Discovery reads other repos, work items, wikis and pipeline runs with a second Azure DevOps
identity, the reader: a personal access token with only Code (Read), Work Items (Read), Wiki
(Read) and Build (Read), or a service principal in the Readers group of the projects it may
read. It is never used for anything else and
never given to an agent. How to make one, and what discovery then does, is in
[Setting up discovery](using-the-factory.md#setting-up-discovery).

```sh
# A token, asked for at the hidden prompt, with the day it expires for the warning:
npm run factory -- set-reader pat --expires 2027-03-01
# A service principal, with the options of set-service-principal:
npm run factory -- set-reader service-principal <tenant-id> <client-id> secret --expires 2027-06-30
npm run factory -- set-reader service-principal <tenant-id> <client-id> certificate --key-file app.key --cert-file app.crt

npm run factory -- delete-credential azure-devops-reader
```

- The reader is one credential, `azure-devops-reader`, whichever kind it is: storing a
  service principal replaces a token and the other way round. `set-credential
  azure-devops-reader` is refused and points to `set-reader`.
- Once stored, the command checks whether the reader can write and prints what it found: a
  token whose scopes let it change work items, code, pull request comments, wikis or builds,
  or a service principal with a write permission of Git repositories, area nodes or the
  project itself on any project it can see, is stored all the same, with a warning. One with
  none of these is said to have no write access found, and what is not checked is named. The check
  needs the organization URL; without one it says it could not tell. The running service
  checks it again when the Credentials screen next loads, and logs what it found.
- `status` shows it as `a personal access token ending in WXYZ, expires …` or `a service
  principal: tenant …, client …, …`. Never the token or a secret.

`status` has an `Automatic address:` line beside `Automatic review:`, saying whether a
reviewer's "Waiting for author" vote on a pull request the factory opened starts an address
job. `auto-address <on|off>` sets it for the whole factory, and
`override <project> <repo|-> auto-address <on|off|inherit>` for one project or repo. See
[Automatic address](using-the-factory.md#automatic-address).

`status` also has an `Automatic conflict fix:` line, saying whether a pull request the
factory opened that conflicts with the branch it merges into starts a fix job by itself,
which it does by default. `auto-fix-conflicts <on|off>` sets it for the whole factory, and
`override <project> <repo|-> auto-fix-conflicts <on|off|inherit>` for one project or repo.
See [Conflicts with the default branch](using-the-factory.md#conflicts-with-the-default-branch).

`pr-open-as <draft|ready>` sets whether the factory opens a pull request as a draft (the
default) or ready for review, for the whole factory, and
`override <project> <repo|-> pr-open-as <draft|ready|inherit>` for one project or repo. A
pull request that already exists is left as it is. `overrides <project> [repo]` shows it as
`prOpenAs`. See [Draft or ready for review](using-the-factory.md#draft-or-ready-for-review).

`review-post-severity <high|medium|low>` sets the lowest severity a review posts as a thread of
its own on the pull request (high by default), for the whole factory, and
`override <project> <repo|-> review-post-severity <high|medium|low|inherit>` for one project or
repo. It applies to every review: an automatic one, the review of a whole Feature, and one
asked for with `factory:review`. Findings below it are counted and listed in the review's
summary on the work item only. In a Feature run, and under `factory:auto`, a pull request goes
back for an address round while a finding at or above it is open. `overrides <project> [repo]`
shows it as `reviewPostSeverity`. See [Which findings a review posts](using-the-factory.md#which-findings-a-review-posts).

`fix-and-address-rounds <0-20>` sets how many address or fix rounds a story's pull request
is given in a Feature run's implement before the story counts as stuck (4 by default), for
the whole factory, and `override <project> <repo|-> fix-and-address-rounds <0-20|inherit>` for
one project or repo. `overrides <project> [repo]` shows it as `fixAndAddressRounds`. See
[Implement on a Feature](using-the-factory.md#implement-on-a-feature).

`stuck-retries <0-5>` sets how many times the step a story of a Feature run got stuck at is
run again before the story counts as stuck (1 by default), and `stuck-action <stop|skip>`
whether a story still stuck then stops the run (the default) or is skipped with the stories
that depend on it, for the whole factory; `override <project> <repo|-> stuck-retries
<0-5|inherit>` and `override <project> <repo|-> stuck-action <stop|skip|inherit>` for one
project or repo. `overrides <project> [repo]` shows them as `stuckRetries` and `stuckAction`.
A Feature's Plan can say otherwise. See [A stuck story](using-the-factory.md#a-stuck-story).

`safety-critical <on|off>` sets whether plans and reviews must have a Safety impact section
(off by default), for the whole factory, and
`override <project> <repo|-> safety-critical <on|off|inherit>` for one project or repo. On, a
plan or a review whose answer has no such section fails its job and nothing of it is posted,
and every review posts every finding, whatever `review-post-severity` says. `overrides <project> [repo]` shows it as
`safetyCritical`. See [Safety-critical repos](using-the-factory.md#safety-critical-repos).

`status`'s `Work folder:` line adds "(on the same disk as the data folder: ...)" when the
work folder and the data folder are on one file system. Jobs' builds then share a disk with
the factory's database, which a slow disk may not keep up with: see
[The work folder's disk](playbooks/linux.md#the-work-folders-disk).

`status` has an `Agent sandbox:` line that says whether the agent's sandbox can run on this
machine: on Linux, whether `bwrap` and `socat` are on the command's PATH (and that it cannot
under WSL1), and `rg` (ripgrep), without which the sandbox around the repo's setup and
verification commands cannot start; on macOS, that it runs; on Windows, that it does not,
and whether `allow-unsandboxed-agents` is on, which makes implement, fix, address and test,
and the repo's setup and verification commands, run unconfined there, or off, which refuses
them. An `Agent hosts:` line lists the hosts the
whole factory lets the sandboxed commands reach. `allowed-hosts <host,host,...|none>` sets
them for the whole factory, tidied to lower case and each once (a scheme, a path or a port
is refused), and `override <project> <repo|-> allowed-hosts <host,...|none|inherit>` for one
project or repo. `allow-unsandboxed-agents <on|off>` is the whole factory's alone: `override`
refuses it for a project or a repo. See
[The agent's sandbox](internals.md#the-agents-sandbox).

`set-holdout <project> <repo> <command>...` sets a repo's holdout commands, which the factory
runs after its verification commands pass and before a change is pushed, and with no command
clears them, which switches the holdout off. `set-holdout-folder <project> <repo> <folder|none>`
sets the folder on this machine that holds the suite, which no agent may read; one inside or
around the data folder or the work folder, one that holds the master key, or a relative path is
refused with the reason, and nothing is changed. `status` shows each repo's holdout commands and its folder after its verification
commands. See [Holdout suites](using-the-factory.md#holdout-suites).

`set-environment <project> <repo> <NAME=value>...` sets the environment variables every job in
a repo is given, its agent and its commands alike, and with none clears them. A name the
factory sets itself or one that would change what runs outside the sandbox is refused with the
reason, and nothing is changed. `status` names each repo's variables after its commands. See
[A repo's environment](using-the-factory.md#the-other-stages).

`set-warm-up <project> <repo> --run <command>... --key <file>... [--probe <command>] --path <path>... [--build <command>... --output <folder>...]`
sets a repo's warm-up whole: `--run` once for each command, in order, `--key` for each key
file, `--probe` at most once, and `--path` for each cache path, as `"read <path>"` or
`"copy <path> to home"` (or `to workspace`). A warm-up may also build: `--build` once for each
build command, run after the others, and `--output` for each folder of the checkout it leaves,
such as `target`, copied into the workspace of each job that changes code (see
[Build output](using-the-factory.md#build-output)); the reply says it runs the default
branch's build scripts. `set-warm-up <project> <repo> none` clears it. One
with a problem is refused with every reason, and nothing is changed. `status` shows each repo's
warm-up commands, and its build. See [Warm-ups](using-the-factory.md#warm-ups), which has examples.

`status` has a `Warm caches:` line: how much the repos' warm caches use of `warm-caches-gb`,
in how many caches of how many repos. `warm-caches-gb <1-10000>` sets
the most they may use together, for the whole factory, and `warm-cache-gb <1-1000>` (or
`override <project> <repo|-> warm-cache-gb <gb|inherit>`) the largest one of a repo's may be;
a warm-up past either fails.

`jobs-at-once <1-32>` sets how many jobs run at once, across every project and repo (2 by
default); `override - - jobs-at-once <1-32>` does the same, and `override` refuses it for a
project or a repo, since it is the machine's. A number out of the range is refused with
"jobs-at-once takes a whole number from 1 to 32. Nothing was changed." The running service
reads the new number the next time its worker looks at the queue, within 5 seconds, with no
restart; a lower number stops no job that is running. After the change, the command prints
what is recommended for the machine it runs on and the figures behind it, and a line that
starts with `WARNING:` when the number is above the recommendation or the machine is too small
even for one job:

```
Up to 8 jobs run at once from the worker's next look at the queue. A job that is running is not stopped.
Recommended for this machine: up to 6, based on starting assumptions. 4 CPUs and 8 GB available to the factory. Each job is taken to need 0.5 CPU and 1 GB, the starting assumptions until at least 10 recent jobs have been measured; 1 CPU and 1 GB are kept for the factory and the system. The disk is not counted: jobs that write large build output may need fewer at once on a slow disk.
WARNING: Jobs at once is 8, above the 6 recommended for this machine (4 CPUs and 8 GB available to the factory). Jobs may run slowly, or fail for lack of memory.
```

`status` has a `Jobs at once:` line with the number and the same recommendation, and the
warning under it when there is one. Run the command as the service's account on the machine
the service runs on (on WSL, inside the distribution), so that what it reads of the machine,
a cgroup's limits included, is what the service has. See
[Jobs at once](dashboard.md#jobs-at-once) and
[Jobs at once and the machine](internals.md#jobs-at-once-and-the-machine).

`protected-paths <pattern,...|none>` sets the paths the factory never commits a change to,
`watched-paths <pattern,...|none>` the paths a change is flagged for, and
`require-verification <on|off>` whether a repo with no verification commands is refused
changes to its code, for the whole factory; `allow-factory-auto <on|off>` whether a trigger on
an item tagged `factory:auto` runs. Each also goes through `override` for one project or repo.
A pattern is a path from the root of the repo, with `*`, `?`, `[ ]` and `**`; a comma
separates two, so a pattern cannot hold one. See
[Protected and watched paths](internals.md#protected-and-watched-paths).

`set-model <stage> <model|default>` sets the model a stage runs on for the whole factory, and
`override <project> <repo|-> model:<stage> <model|default|inherit>` for one project or repo.
Both take any model ID. When the model is not an exact version (an alias such as `sonnet`,
`claude-sonnet-4-5` or an ID ending in `-latest`), they store it and then print a line that
starts with `WARNING:` and says why. `require-exact-models <on|off>` sets whether a job is
refused when its stage would run on a model that is not an exact version, for the whole
factory, and goes through `override` for one project or repo. The `Models:` line of `status`
marks each model that is not an exact version with "(not an exact version)", and ends with
whether the whole factory requires exact versions. See [Models](using-the-factory.md#models).

`claude-models` prints the list of models Claude last gave the Claude credential jobs use:
when it was fetched and with which credential, how the last refresh ended, and each model
by its exact ID with the name Claude gives it, the newest of each family first. Before the
list has ever been fetched it says "Not fetched yet; the list built into the factory is
used:" and prints that list. `claude-models --refresh` fetches it now, as the Health screen's
Refresh does: the credential is tested with one short request first, on the cheapest model
the list offers, and the list is kept as it was when the test fails; it then ends with exit
code 1. It is refused within 10 minutes of the last refresh. `set-credential` and
`delete-credential` of a Claude credential, and `use-claude`, fetch the list again at once
with the credential jobs then use, and print one line on how that went, beginning
"Claude models:". See [The list of Claude models](internals.md#the-list-of-claude-models).

`independent-checking <on|off>` sets whether a change is checked on a different model from
the one that wrote it (off by default), for the whole factory, and
`override <project> <repo|-> independent-checking <on|off|inherit>` for one project or repo.
On, a review is refused when it would run on a model that an implement, fix, address or test
job wrote code on the pull request with, and a test job when it would run on a model that an
implement, fix or address job wrote it with; the test stage is also told to decide its tests
from the work item before it reads the code. Choose the review's and the test stage's models with `set-model` to go with it. `overrides
<project> [repo]` shows it as `independentChecking`. See
[Independent checking](using-the-factory.md#independent-checking).

`direct-message-owner <on|off>` sets whether a result to look at or a failure is also sent
to the work item's owner in a direct message from the Slack app, besides the mention in its
thread (off by default), for the whole factory, and
`override <project> <repo|-> direct-message-owner <on|off|inherit>` for one project or repo.
`overrides <project> [repo]` shows it as `directMessageOwner`. See
[One thread per work item](integrations.md#one-thread-per-work-item).

`dependency-files <pattern,...|none>` sets the dependency files, besides every
`package.json` and `package-lock.json`, that a change is listed as touching without the
factory reading them, and `refuse-new-dependencies <on|off>` whether a change that adds or
upgrades a dependency fails its job unless the work item is tagged
`factory:allow-dependencies`. Each also goes
through `override` for one project or repo. See
[Dependency changes](internals.md#dependency-changes).

### One way to change a setting at every level

The settings every level can set (each is in [settings.md](settings.md), with its name in
the admin command) are changed the same way at every level: `override <project> <repo|-> <setting> <value>` for a project or a
repo, and `override - - <setting> <value>` for the whole factory. The whole factory is the
top level, so it takes a value but not `inherit`, which is refused with "The whole factory
is the top level, so there is nothing to inherit: give plan-tasks a value." For example:

```sh
npm run factory -- override - - plan-tasks on
npm run factory -- override - - model:review claude-sonnet-5-5
npm run factory -- override "My Project" - plan-tasks inherit
```

The commands for one setting of the whole factory take and say exactly what they always
have, and make their change by the same path: the value is checked by the same parser as
the dashboard's, and stored in the same rows. A simple setting's command (a switch's
`<name> <on|off>`, a choice's `<name> <value>`, a whole number's `<name> <number>`, an
amount's `set-limit <name> <US dollars|none>`), its name in `override`, its line in the help
and what it says once done all come from its entry in the settings registry; `allow-anyone`,
`set-model`, `allow-user` and `disallow-user` are written out in `apps/server/src/cli-settings.ts`, which has no I/O
and is unit-tested there. Changes made with the admin command are not written to the audit
log, as before; the dashboard's are.

`status` has a `Guidance:` line that says whether guidance for the agent is written for
every repository and, if so, for which pieces (`all` for every stage, or a stage's name),
never the text. Projects and repos can have guidance of their own, which the line does not
list. There is no command to write guidance: it is text of several lines, so it is written
on the dashboard's Settings screen. See
[Guidance per repo](using-the-factory.md#the-other-stages).

## Rotating the master key

`rotate-master-key <new-key-file>` makes a new master key, writes it to a file that must
not exist yet, and seals everything that was sealed with the current key with the new one:
the data key of every stored credential (webhook secret and notification addresses
included) and every dashboard user's authenticator secret. The credential values themselves
are sealed with their data keys and are not touched. Do it when the key may have been seen
by someone who should not have it, or on whatever schedule your policy asks for.

```sh
npm run factory -- rotate-master-key --check                  # what it would do; changes nothing
npm run factory -- rotate-master-key /path/to/master.key.new
```

- **Stop the service first.** The service holds the current key in memory, and anything it
  stored after a rotation would be sealed with the old key. The command asks the service's
  health address (`SIGIL_FACTORY_HOST` and `SIGIL_FACTORY_PORT`, as for the service) and
  refuses if the factory answers. That is all it can detect: a service on another port, or
  one that is starting, is not seen, so stop it yourself.
- **All or nothing.** The database is changed in one transaction. Before it is committed,
  every re-sealed item is read back and must open with the new key and give exactly what
  the old key gave. If anything fails, the database is as it was and the new key file is
  removed. The new key file is written before the first row changes, so the database is
  never sealed with a key that is not on disk.
- **What the current key cannot read.** A credential or authenticator secret sealed under
  some other key cannot be rotated. By default the command lists them by name, changes
  nothing and writes no file. Enter them again first (`set-credential`, or the Credentials
  screen; for a user, `remove-user` and `add-user`), or pass `--skip-unreadable` to rotate
  the rest and leave those as they are. They stay unreadable.
- **Afterwards** the command prints what to do, with the commands for the platform it runs
  on: put the new key where the service reads it, start the service, check with `status`
  (its "Master key" line shows the fingerprint of the key in use, and no credential may be
  listed as unreadable), back up the new key, and only then destroy the old key. It prints
  fingerprints, never a key. Each platform's playbook has the whole procedure.
- **Old backups** of the database open only with the old key. Take a new backup after
  rotating. Keep the old key with an old backup you still need, or destroy both.
- **Sessions** are not affected. A session is a random token of which only a hash is
  stored; the master key has no part in it, so people who were signed in stay signed in.
- The rotation is recorded in the audit log as "Rotated the master key", by `admin-command`,
  with the two key fingerprints and the counts. Besides the [retention](#retention)
  commands and [`drain`](#draining-before-a-stop) it is the only admin command that is
  recorded there. There is no dashboard
  control for it: it needs the key files.

## Draining before a stop

A stop of the service cancels every running job within 25 seconds. Before a stop or an
upgrade you choose, drain the factory first, so that the running jobs finish:

```sh
npm run factory -- drain                                   # wait up to 30 minutes
npm run factory -- drain --deadline 60 --reason "Moving to the new server"
npm run factory -- drain --cancel                          # call it off: queued jobs start again
```

- **What a drain does.** No queued job starts; polling, webhooks and the dashboard still
  queue work, and running jobs carry on. At the deadline (`--deadline`, in minutes, 30 by
  default, from 1 to 240) the service cancels what is still running, as a stop does: each such
  job ends as cancelled with "Cancelled because the drain's deadline passed before the job
  finished.", and its work item gets a comment saying so and its tags back.
- **The factory does not stop by itself.** What follows a drain is yours: stop the service,
  upgrade it, or call the drain off. Until then no queued job starts. The next start of the
  service ends the drain, so a restart takes jobs again with nothing more to do.
- **The command waits.** It says which jobs it waits for and each one as it ends, and returns
  once none is running: with exit code 0 when every job finished, and 1 when the deadline
  passed and the service cancelled what was left. It also returns 1 if the drain is called
  off while it waits, or if jobs are still marked as running a minute after the deadline,
  which means the service is not running to cancel them. Nothing running when it starts, it
  returns 0 at once. Ctrl+C stops the wait and leaves the drain in force.
- **A second `drain`** replaces the one in force, with its own deadline and reason.
- `status` shows a drain while one is in force, with who started it, why and its deadline,
  in the factory's time zone. The dashboard shows it on every screen, and administrators can
  start and call off a drain on the Queue and health screen.
- `drain` and `drain --cancel` are recorded in the audit log under the name `admin-command`,
  with the deadline and the reason. The factory records the jobs it cancelled at a deadline,
  and the end of a drain at its next start.
- The installers drain a running service by themselves before an upgrade; see the playbook
  for your platform.

A drain waits for the jobs from the terminal:

```
$ sudo sigil-factory drain --reason "Upgrading to 1.4"
Draining: no queued job starts, and running jobs carry on. At 10:13 (UTC), 30 minutes from now, the service cancels what is still running.
Waiting for 2 jobs (Ctrl+C stops waiting; the drain stays in force):
  3f2a91c0 plan for Contoso Labs #42, running 1 minute
  8b77e1d4 plan for Contoso Labs #43, running 1 minute
Finished: 3f2a91c0 plan for Contoso Labs #42 (succeeded). 1 job still running.
Finished: 8b77e1d4 plan for Contoso Labs #43 (succeeded). No job is running.
Drained: every job finished. Stop or upgrade the factory now; until then no queued job starts. To take jobs again instead: factory drain --cancel
```

## Retention

How long records are kept is described in
[Retention](using-the-factory.md#retention). From the terminal:

```sh
npm run factory -- retention                       # the periods, and what would be removed right now
npm run factory -- set-retention transcripts 90    # remove transcripts 90 days after their job finished
npm run factory -- set-retention audit forever     # back to keeping the audit log forever
npm run factory -- purge --check                   # what applying the policy now would remove; changes nothing
npm run factory -- purge                           # apply the policy now
```

- The kinds are `transcripts` (at least 7 days), `jobs` (30), `webhooks` (7) and `audit`
  (90). A shorter period is refused and nothing is changed.
- `purge` removes for good. It is safe while the service runs, and does the same as the
  service's daily run and the dashboard's **Apply now**.
- `set-retention` and `purge` are recorded in the audit log under the name
  `admin-command`: the old and new period, and what a purge removed.
- While an audit export folder is set (next section), `purge` removes audit entries only
  up to the last one exported. `retention` and `purge --check` say how many are waiting.
- While a [retention hold](using-the-factory.md#retention-holds) is on for a repo, nothing
  of its jobs is removed. `retention` and `purge --check` say how many jobs a hold keeps
  back now, and `purge` how many it kept back. Switch a hold on or off with
  `npm run factory -- retention-hold <on|off>` for the whole factory, or
  `npm run factory -- override <project> <repo|-> retention-hold <on|off|inherit>`.

## The record of a change

The [complete record](using-the-factory.md#the-record-of-a-change) of a work item, or of a
pull request the factory opened, is the same file the dashboard gives:

```sh
npm run factory -- export-record --project "Contoso Labs" --work-item 42
npm run factory -- export-record --project "Contoso Labs" --pull-request 7 --repo "Contoso Web" --out pr-7.json
```

- Without `--out` the file is written in the current folder under its own name, which
  carries the first 12 characters of its SHA-256. An existing file is never replaced.
- It prints the file, how many jobs it holds, its size and its whole SHA-256, and records
  the export in the audit log under the name `admin-command`, with the hash and the size.
- It reads the stored credentials to check that none of their values is in the record, so
  it needs the master key (`SIGIL_FACTORY_MASTER_KEY_FILE`) whenever a credential is stored.
  A record that holds one is refused, naming the credential and not its value, and nothing
  is written. So is one that cannot be checked because a credential cannot be read.
- It reads the database, so it works while the service runs, and whether or not the
  factory itself can start. It also reads the work item's plans and the pull requests from
  Azure DevOps, with the stored Azure DevOps credential and the organization URL. Without
  the master key or the URL, or when the read fails, the file is still written and says
  under `azureDevOps` why it holds nothing from there.

## create-plan-type

Adds the Plan work item type that plans are kept in (see the playbook
[Plans as work items](playbooks/plans.md)) to an inherited process, through the Work Item
Tracking Process REST API (api-version 7.1), with the factory's own Azure DevOps
credential. Changing a process needs an organization administrator, so the credential must
be one.

```sh
# Shows what it would make, and changes nothing:
npm run factory -- create-plan-type --base Agile
# Makes it, in the process "Agile with Plans":
npm run factory -- create-plan-type --base Agile --yes
# In a process of another name, made from Scrum:
npm run factory -- create-plan-type --base Scrum --name "Contoso Labs Scrum" --yes
```

- `--base` is the system process to inherit from: Agile, Scrum, Basic or CMMI. `--name` is
  the inherited process; without it, the base with "with Plans" after it. An existing
  process of that name is used if it is inherited from the base; one made from another
  base, or a system process, is refused.
- It makes what is missing, in order: the process, the type Plan (colour `#5C2D91`), and
  its states Draft (Proposed), Approved (In Progress) and Superseded (Completed). States are
  added without an order, which Azure DevOps refuses (VS403085), so a state's category
  orders it. The states a new type starts with (New, Active, Resolved, Closed, as it has
  them) are then removed; any other state is left, and named.
- It can be run again: with everything there it says "Already there" and "Nothing to do."
- It ends by saying how to move a project onto the process: Organization settings > Boards
  > Process > the base > Projects, the project's **...** menu, **Change process**. Only the
  web UI does that.

## The reference suite

The reference suite runs the factory's stages on a few work items with known good outcomes,
through the running factory, the way a person does, and judges what comes out. A run in which
every case passed records the versions it ran with as the **validated versions**, which the
Health screen's [Validation card](dashboard.md#validation) compares the versions in force
with. Every run, with its cases, checks and jobs, is on the dashboard's
[Validation screen](dashboard.md#the-validation-screen), and the jobs the run's work items get
are marked as the suite's there and kept apart from real work. The cases and the checks are
described in [the internals](internals.md#the-reference-suite).

An administrator can also run it from that screen, in a repo the factory has switched on
([how](dashboard.md#the-validation-screen)). It is the same suite: the plan, the run, the
judging and the clean-up are what is described here. A run from the dashboard keeps its
report with the run and writes no file, does not switch a repo on, and is recorded under the
user who started it. One run goes at a time: the command refuses nothing, but the dashboard
will not start a run while another is going, from either.

```sh
# Shows the plan, and does nothing:
sudo sigil-factory reference-suite --project "Contoso Labs" --repo "Sigil Reference" --out /var/tmp/reference
# Runs it:
sudo sigil-factory reference-suite --project "Contoso Labs" --repo "Sigil Reference" --out /var/tmp/reference --yes
```

- **Give it a repo of its own.** `--repo` names a repo kept for the suite and nothing else.
  An empty repo is seeded: the fixture that ships with the factory, a small Node.js library
  with its tests, is pushed as the first commit of `main`, through the factory's own git. A
  repo that is not empty must hold this factory's fixture exactly, its `.sigil-reference`
  file naming the fixture's version; anything else is refused, with why, and nothing is
  changed. It never force-pushes. A repo seeded by an older factory with an older fixture
  is refused too: give the suite a fresh empty repo then, so that each run starts from the
  fixture of the factory that ran it. The factory's own Contoso Web is just one such repo.
- **It prepares the factory for that repo, and only that repo.** It records the repo if the
  factory does not know it yet, switches it on, and sets its setup command to `npm ci` and
  its verification command to `npm test`, the fixture's own. The change is recorded in the
  audit log as `settings.repo`, as from the dashboard. When the factory signs in as the
  service principal and the plan approval override is in force for the repo, it also switches
  that override off for the repo: the suite approves a plan with the factory's own credential,
  and the factory does not take an approval its own identity made as a person's (it would
  need a record of a press in Slack), so implement would never start. The plan says so, and
  that a person's approval of a plan is then not covered by the run; with a personal access
  token the suite approves as the token's owner, a person, and the override is left on. No
  other repo's settings and nothing of the whole factory are changed. The project must be switched on already: that is a
  decision about the whole project, so the plan says so and leaves it to you.
- **It goes the way a person does.** It creates each case's work item in the project as the
  type its process has (a User Story, a Product Backlog Item, a Requirement or an Issue; a
  Bug where the process has one) and adds the tags that start it, with the factory's own
  Azure DevOps credential. The tags count as the token's owner, who must be allowed to start
  jobs in the repo, or with the service principal as the factory itself. Where a case needs a
  Bug and the process has none, the case is reported as not covered, with why. Where plan
  approval is in force, the suite approves the plan by adding `factory:implement`.
- **It sets the fields your process requires.** An organization's process can make a field
  required, such as a custom field on Bug, and Azure DevOps refuses a work item without it.
  Give each such field with `--bug-field <field>=<value>` for the bug and
  `--requirement-field <field>=<value>` for the story, as many times as there are fields,
  naming the field by its reference name (`Custom.Team`, `Microsoft.VSTS.Common.Severity`, or
  one that ends in `#`, such as `Custom.Ticket#`): `--bug-field Custom.Team=Platform`. The value is written as given, after the suite's own
  fields; the suite's own (Title, Description, Tags, Repro Steps) cannot be given. The plan
  reads each type the cases are created as from Azure DevOps (`wit/workitemtypes/<type>`), and
  names any field it always requires with no default, other than Azure DevOps's own
  `System.` fields, that the run does not set, with the option that sets it, and any field the
  run sets that the type does not have: the run does not start until they are put right. A
  field required only by a rule, such as one that applies in some states, is not in that list;
  give it the same way if creating the work item fails.
- **It waits on the factory's database** for each case's jobs to finish, looking every 15
  seconds, at most `--timeout` minutes a case (60 without it). The factory must be running on
  this machine, and its queue must not be paused.
- **Then it judges, cleans up and reports.** It abandons the pull requests, never merging
  them, so the fixture stays as seeded, and deletes their branches. Then it closes the work
  items it created, with the plan and tasks the factory gave each: each gets a comment naming
  the run and moves to the first state of its type in the Completed category (Closed or Done,
  and Superseded for a Plan); one already closed or removed is left as it is. They stay in
  Azure DevOps, closed, as the record of the run, and out of the open backlog. `--keep` leaves
  all of it open. To keep them out of the area of real work as well, give them an area of
  their own, one that exists, with `--requirement-field System.AreaPath=<area>` and the same
  `--bug-field`. The report is written to `--out` as
  `reference-suite-<run>.md` and `reference-suite-<run>.json`, never over a file already
  there. It prints the SHA-256 of the JSON file, the report itself, and records the run in
  the database and in the audit log as `reference-suite.run`, with that hash.
- It ends with exit code 0 only when every case passed and nothing was left behind.
- Without `--yes` it prints its plan: what it will change, create and leave, each case and
  the stages it runs, the stages no case covers, and anything that stops it from running.

A run spends what the same jobs would spend run by hand: each stage once, on the model it
is set to. The fixture is small, so each job is short. Its runs against the real Azure DevOps
and Claude are recorded in [live checks](live-checks.md#whole-jobs). How to use it to validate the
factory, and keep the evidence, is in [Validating the factory](playbooks/validating.md).

## Audit log tamper evidence

Every audit entry carries a hash of the entry before it. What that proves and does not is
in [Tamper evidence](dashboard.md#tamper-evidence); in short, the chain shows a partial
change, and only the export shows a chain that was rewritten from end to end.

```sh
npm run factory -- verify-audit                          # check the chain, and against the export folder if one is set
npm run factory -- set-audit-export /mnt/audit/sigil     # export new entries to this folder once a day
npm run factory -- export-audit                          # export what is new now
npm run factory -- verify-audit --against /mnt/copy      # check against a copy of the export kept elsewhere
npm run factory -- set-audit-export off                  # stop exporting; files already written stay
```

- `verify-audit` prints one line: "All 1,240 entries check out.", or what is wrong and at
  which entry. It ends with exit code 0 when the log is intact and 1 when it is not, so a
  scheduled job can alert on it. It reads the log in pages and is safe while the service
  runs. A failure is recorded in the audit log, once.
- `--against <folder>` compares the database with the export in that folder instead of
  the one that is set. Use it with a copy of the export that was shipped off the machine:
  that is the check someone who controls this machine cannot have tampered with.
- `set-audit-export <folder>` takes a folder that already exists. Nothing is exported
  until it is set. Choose a folder on other storage than the database: another disk, a
  network share, or a folder a backup or sync agent copies elsewhere. The factory cannot
  check this, and a folder beside the database protects nothing. The service account must
  be able to write to it. There is no dashboard control for it: a path on the server is
  not something to set from a browser.
- The service exports a minute after it starts and then once a day; `export-audit` does
  the same at once. Each export writes the entries that are new since the last one as
  `audit-<first ID>-<last ID>.jsonl`, with a small `.checkpoint.json` beside it. A file is
  never overwritten or changed. If a file of the same name is already there with other
  content, the export stops and says so; it does not replace it. An export with nothing
  new writes nothing.
- An export that fails (the folder is missing or cannot be written) is logged, shown on
  the Audit and Health screens, and tried again the next day. It never stops the service
  or the audit log.
- Leave the exported files where they are, or move old `.jsonl` files to an archive and
  leave their checkpoints: the checkpoints say how far the export has got. The file
  formats are in [internals.md](internals.md#the-audit-export).
- Changing the folder starts a new export there from the oldest entry still in the
  database. `set-audit-export` and `export-audit` are recorded in the audit log under the
  name `admin-command`.

## Backups and disk space

`npm run factory -- backup <file>` copies the whole database to a new file while the
service keeps running. The copy is compact: it holds only the rows that exist, with none
of the free space the live file may carry.

Removing records, by the retention policy or otherwise, does not make the live database
file smaller. SQLite keeps the freed pages inside the file and fills them again with new
rows, so the file stops growing but does not shrink. The factory never runs `VACUUM` by
itself, because that rewrites the whole file and needs as much free disk space again while
it runs. To give the space back to the disk:

1. Stop the service.
2. Take a backup: `npm run factory -- backup <new file>`. The backup is the compact copy.
3. Either replace `factory.db` in the data folder with the backup (remove `factory.db-wal`
   and `factory.db-shm` beside it too, if they are there), or, with the `sqlite3` tool
   installed, run `sqlite3 <data folder>/factory.db "VACUUM;"`.
4. Start the service.

Cloned repos are not covered by the retention policy. The clone of a repo that is no
longer switched on stays in `repos` in the work folder; with the service stopped, a clone
can be deleted, and it is fetched again if the repo is used again. `status` shows where the
data folder and the work folder are.

## Every command

```
Usage: factory <command>

Setup
  generate-master-key <file>          Create a master key file (refuses to overwrite)
  rotate-master-key <new-key-file> [--skip-unreadable]
                                      Make a new master key in a new file and seal every stored credential and
                                      authenticator secret with it. Stop the service first. All or nothing; it ends
                                      by saying what to do next. --skip-unreadable leaves what the current key
                                      cannot read as it is instead of refusing
  rotate-master-key --check           Report what a rotation would do, and change nothing
  set-organization <url>              For example https://dev.azure.com/my-org
  set-dashboard-url <url>             Where people open the dashboard, for links in work item comments; "none" clears it
  set-time-zone <zone|utc>            The factory's time zone, an IANA name such as America/New_York. Every day the
                                      factory counts begins at midnight there: today on the Jobs screen, the daily
                                      cost cap, the Queue's spend today and the days of Analytics. UTC until it is set
  create-webhooks [url]               Have Azure DevOps notify this server when a work item changes, in every
                                      enabled project. Uses the dashboard URL unless a public https URL is given
  disable-webhooks                    Stop accepting notifications (remove the subscriptions in Azure DevOps too)
  create-plan-type --base <Agile|Scrum|Basic|CMMI> [--name <process name>] [--yes]
                                      Make an inherited process from the base with the work item type Plan, which
                                      plans are written into, and its states Draft, Approved and Superseded. Needs an
                                      organization administrator's credential. Without --yes it shows what it would
                                      make and changes nothing; what is already there is left as it is. A project is
                                      then moved onto the process in the web UI
  jobs-at-once <1-32>                 How many jobs may run at once, across every project and repo, from 1 to 32
                                      (2 by default). A lower number stops no job that is running
  warm-caches-gb <1-10000>            The most disk every repo's warm caches may use together, in GB, from 1 to
                                      10000 (8 by default). A warm-up that would pass it fails
  turn-limit-triage <1-1000>          The most turns the agent of one triage job may take, from 1 to 1000
                                      (30 by default). A job that reaches it fails
  turn-limit-refine <1-1000>          The most turns the agent of one refine job may take, from 1 to 1000
                                      (30 by default). A job that reaches it fails
  turn-limit-plan <1-1000>            The most turns the agent of one plan job may take, from 1 to 1000
                                      (60 by default). A job that reaches it fails
  turn-limit-implement <1-1000>       The most turns the agent of one implement job may take, from 1 to 1000
                                      (300 by default). A job that reaches it fails
  turn-limit-review <1-1000>          The most turns the agent of one review job may take, from 1 to 1000
                                      (60 by default). A job that reaches it fails
  turn-limit-fix <1-1000>             The most turns the agent of one fix job may take, from 1 to 1000
                                      (100 by default). A job that reaches it fails
  turn-limit-address <1-1000>         The most turns the agent of one address job may take, from 1 to 1000
                                      (100 by default). A job that reaches it fails
  turn-limit-test <1-1000>            The most turns the agent of one test job may take, from 1 to 1000
                                      (150 by default). A job that reaches it fails
  turn-limit-release-notes <1-1000>   The most turns the agent of one release notes job may take, from 1 to 1000
                                      (40 by default). A job that reaches it fails
  plan-approval-override <on|off>     Make factory:auto items wait for factory:implement after their plan too
                                      (on by default). Without factory:auto a plan always waits
  allow-factory-auto <on|off>         Whether a trigger on a work item tagged factory:auto runs, chaining the stages
                                      after it (on by default). Off, such a trigger is refused with a comment
  plan-tasks <on|off>                 Whether the plan stage creates child Tasks from a plan (off by default)
  plan-work-item-type <name>          The work item type the plan stage writes its plan into, as a child of the work
                                      item (Plan by default). Set it for a project whose process names it otherwise
  plan-fallback-to-task <on|off>      Whether a project without the plan work item type gets its plan in a child Task
                                      instead (on by default). Off, a plan job there is refused
  pr-reviewer <off|optional|required> Whether the work item's owner is added as a reviewer on the factory's
                                      pull requests (optional by default)
  pr-open-as <draft|ready>            Whether the factory opens a pull request as a draft or ready for review
                                      (draft by default). One that already exists is left as it is
  auto-review <on|off>                Whether the factory reviews a pull request by itself as soon as implement
                                      has opened or updated it (off by default)
  review-post-severity <high|medium|low>
                                      The lowest severity a review posts as a thread on the pull request, and that sends
                                      a pull request back for an address round in a Feature run (high by default)
  pipeline-wait-minutes <0-120>       How long after a review starts it waits for the pull request's pipeline run
                                      to finish, in minutes, from 0 to 120 (10 by default). 0 does not wait
  auto-address <on|off>               Whether a reviewer's "Waiting for author" vote on a pull request the factory
                                      opened starts an address job by itself (off by default)
  auto-fix-conflicts <on|off>         Whether a pull request the factory opened that conflicts with the branch it
                                      merges into starts a fix job by itself, once for each conflict (on by default)
  fix-and-address-rounds <0-20>       In a Feature run, how many address or fix rounds a story's pull request is given
                                      before the story counts as stuck, from 0 to 20 (4 by default)
  stuck-retries <0-5>                 In a Feature run, how many times the step a story got stuck at is run again
                                      before the story counts as stuck, from 0 to 5 (1 by default)
  stuck-action <stop|skip>            In a Feature run, whether a story still stuck after its retries stops the run or
                                      is skipped with the stories that depend on it (stop by default)
  safety-critical <on|off>            Whether plans and reviews must have a Safety impact section, and every review
                                      posts every finding (off by default)
  related-work-items <0-25>           How many of a work item's related work items each stage is given whole, from 0
                                      to 25 (10 by default). 0 gives each link one line only
  requirement-types <type,type,...|none>
                                      The work item types a related work item is a requirement of, by name or with *
                                      for any characters, comma separated, or "none" (*requirement* by default)
  discovery <on|off>                  Whether plan, implement and review may search and read other repos and work items
                                      with the reader credential (off by default)
  discovery-log-lines <0-150>         How many of the last lines of a failed step's log the discovery tools give, from 0
                                      to 150 (30 by default). 0 gives the steps and their errors, and no log text
  protected-paths <pattern,pattern,...|none>
                                      Path patterns the factory never commits a change to, comma separated, or
                                      "none" (none by default). A change touching one fails the job
  watched-paths <pattern,pattern,...|none>
                                      Path patterns a change is flagged for on its pull request and in its review,
                                      comma separated, or "none" (tests, pipelines, build configuration by default)
  require-verification <on|off>       Whether implement, fix, address and test are refused for a repo with no
                                      verification commands (off by default)
  dependency-files <pattern,pattern,...|none>
                                      Path patterns of dependency files besides package.json and package-lock.json,
                                      comma separated, or "none" (the common manifests and lockfiles by default)
  refuse-new-dependencies <on|off>    Whether a change that adds or upgrades a dependency fails its job, unless the
                                      work item is tagged factory:allow-dependencies (off by default)
  allowed-hosts <name,name,...|none>  The hosts the agent's sandboxed commands may reach, comma separated, or
                                      "none" for no network (the common package registries by default)
  agent-command-minutes <2-240>       How long one of the agent's shell commands may run, in minutes, from 2 to 240
                                      (30 by default). A command given no time of its own stops after 10
  command-minutes <1-240>             How long one of the repo's setup, verification or holdout commands may run,
                                      in minutes, from 1 to 240 (20 by default)
  warm-cache-gb <1-1000>              The largest one of a repo's warm caches may be, in GB, from 1 to 1000
                                      (4 by default). A warm-up whose cache is larger fails
  allow-unsandboxed-agents <on|off>   Run implement, fix, address and test without a sandbox on a machine that has
                                      none, such as native Windows (off by default). Their commands run unconfined
  retention-hold <on|off>             Hold every record of a job from the retention policy, while a change is under
                                      review or in dispute (off by default)
  require-exact-models <on|off>       Whether a job is refused when its stage would run on a model that is not an
                                      exact version, such as an alias (off by default)
  independent-checking <on|off>       Whether a review or a test job is refused when it would run on a model that
                                      wrote the change, and tests start from the requirement (off by default)
  direct-message-owner <on|off>       Whether a result or a failure is also sent to the work item's owner in a direct
                                      message from the Slack app, as well as mentioning them in its thread (off by default)
  allow-anyone <on|off>               Let a tag from anyone in the organization start a job (off by default)
  override <project> <repo|-> <setting> <value|inherit>
                                      Set something for one project (repo "-") or one repo instead of the
                                      whole factory; a repo's value beats its project's, which beats the
                                      factory's. "- -" is the whole factory itself, which takes a value but
                                      not inherit. Settings: allow-anyone, allowed-users (comma separated),
                                      jobs-at-once, warm-caches-gb, max-cost-per-job, daily-cost-cap (dollars or
                                      none), turn-limit-triage, turn-limit-refine, turn-limit-plan,
                                      turn-limit-implement, turn-limit-review, turn-limit-fix, turn-limit-address,
                                      turn-limit-test, turn-limit-release-notes, plan-approval-override,
                                      allow-factory-auto, plan-tasks, plan-work-item-type, plan-fallback-to-task,
                                      pr-reviewer, pr-open-as, auto-review, review-post-severity,
                                      pipeline-wait-minutes, auto-address, auto-fix-conflicts,
                                      fix-and-address-rounds, stuck-retries, stuck-action, safety-critical,
                                      related-work-items, requirement-types, discovery, discovery-log-lines,
                                      protected-paths, watched-paths, require-verification, dependency-files,
                                      refuse-new-dependencies, allowed-hosts, agent-command-minutes, command-minutes,
                                      warm-cache-gb, allow-unsandboxed-agents, retention-hold, require-exact-models,
                                      independent-checking, direct-message-owner, model:<stage>, notify:<event>
  overrides <project> [repo]          Show what a project or repo overrides, and what is in force there
  pause                               Hold the queue: tags are still queued, but no new job starts
  resume                              Let queued jobs start again
  drain [--deadline <minutes>] [--reason <text>]
                                      Before a stop or an upgrade: no queued job starts, running jobs carry on, and
                                      at the deadline (30 minutes; 1 to 240) the service cancels what is still
                                      running. Waits, saying which jobs it waits for, and ends with exit code 0
                                      once none is running, or 1 if the deadline cancelled any. The factory does
                                      not stop by itself; its next start ends the drain
  drain --cancel                      Call the drain off: queued jobs start again
  set-model <stage> <model|default>   The model a stage runs on, for example: set-model review claude-sonnet-5-5
                                      Stages: triage, refine, plan, implement, review, fix, address, test, release-notes
  use-claude <auto|subscription|api-key>
                                      Which Claude credential jobs use; auto prefers the subscription token. The list
                                      of Claude models is fetched again with the credential then in use
  use-azure-devops <pat|service-principal>
                                      Which credential the factory signs in to Azure DevOps with (pat by default).
                                      It applies from the next request; no restart is needed
  set-service-principal <tenant-id> <client-id> secret [--expires YYYY-MM-DD]
                                      Store the app the factory can sign in as, with a client secret read from the
                                      terminal or standard input. --expires is the day the secret runs out, for warnings
  set-service-principal <tenant-id> <client-id> certificate [--key-file <path> --cert-file <path>]
                                      The same with a certificate: its PEM private key and PEM certificate, read from
                                      the two files or pasted at the prompt. Stored encrypted; the files may then go
  set-reader pat [--expires YYYY-MM-DD]
                                      Store the reader discovery reads with: a personal access token with Code
                                      (Read), Work Items (Read), Wiki (Read) and Build (Read), read from the terminal or
                                      standard input. Its access is checked, with a warning if it can write
  set-reader service-principal <tenant-id> <client-id> secret|certificate [...]
                                      The same as a service principal, with the options of set-service-principal.
                                      It replaces a reader token; delete-credential azure-devops-reader removes it
  set-credential <name>               Store a credential; the value is read from the terminal or standard input.
                                      Storing a Claude credential fetches the list of Claude models with it
  delete-credential <name>
  claude-models [--refresh]           Show the list of models Claude offers the factory's credential and when it was
                                      fetched. --refresh fetches it now: the credential is tested with one short
                                      request first, and the list is kept as it was if the test fails. At most once
                                      every 10 minutes; a change of the Claude credential fetches it at any time
  status                              Show what is configured
  backup <file>                       Copy the database to a new file; safe while the service runs

Who may sign in to the dashboard
  add-user <username> [role]          Asks for a password and prints the authenticator-app code once.
                                      The role is admin (the default), operator or viewer
  set-role <username> <role>          Change what an account may do
  reset-password <username>
  remove-user <username>

Who may trigger the factory from Azure DevOps
  allow-user <sign-in name>
  disallow-user <sign-in name>

Where the factory may work (everything starts switched off)
  add-repo <project> <repo>           Record a repo by hand; discovery normally does this
  enable-project <project>            disable-project <project>
  enable-repo <project> <repo>        disable-repo <project> <repo>
  set-verify <project> <repo> <command>...
                                      Commands that must pass before a change to the repo is
                                      published, for example "npm ci" "npm test"; none clears them
  set-setup <project> <repo> <command>...
                                      Commands run before the agent changes code, for example
                                      "npm ci"; none clears them
  set-holdout <project> <repo> <command>...
                                      Holdout commands, run after verification passes and before a
                                      push, with SIGIL_HOLDOUT_DIR set; none clears them (the holdout is off)
  set-holdout-folder <project> <repo> <folder|none>
                                      The folder on this machine that holds the repo's holdout suite,
                                      which no agent may read
  set-environment <project> <repo> <NAME=value>...
                                      Environment variables for the repo's jobs, given to the agent and
                                      to its commands, for example "RUSTUP_HOME=/opt/rust/rustup"; none
                                      clears them. Shown on the dashboard: no place for a credential
  set-warm-up <project> <repo> --run <command>... --key <file>... [--probe <command>] --path <path>...
              [--build <command>... --output <folder>...]
                                      The repo's warm-up: commands that fill a cache its jobs only read,
                                      the files it is keyed by, a probe whose output joins the key, and
                                      the cache's paths jobs get, each "read <path>" or "copy <path> to
                                      home|workspace"; optionally build commands, run after them, and
                                      the output folders they leave, copied into the workspace of each
                                      job that changes code. "set-warm-up <project> <repo> none" clears it

A work item says which repo it is for in its description, for example "Repo: My Repo",
or, on a bug, in its Repro Steps.

Spending limits (estimated at API rates; with a subscription they measure usage, not a bill)
  set-limit job-cost <US dollars|none>    Stop a job when its estimated cost passes this
  set-limit daily-cost <US dollars|none>  Start no new job once today's jobs have cost this; today is counted in the
                                          factory's time zone (see set-time-zone)

Retention (how long records are kept; everything is kept forever until a period is set)
  retention                           Show the periods and what the policy would remove right now
  set-retention <kind> <days|forever> How long to keep one kind: transcripts (at least 7 days), jobs (30),
                                      webhooks (7) or audit (90). The service applies the policy once a day
  purge                               Apply the policy now and say what was removed. It cannot be undone:
                                      export or back up first what you still need
  purge --check                       Say what purge would remove, and change nothing

Audit log tamper evidence (every entry carries a hash of the entry before it)
  verify-audit                        Check the hash chain, and the database against the export folder if one is
                                      set. Ends with exit code 1 if anything is wrong, and says at which entry
  verify-audit --against <folder>     Check against the export in another folder, such as a copy kept elsewhere.
                                      Only this catches a chain that was rewritten from end to end
  set-audit-export <folder|off>       Where the service writes new audit entries once a day; off by default. Use
                                      a folder on other storage than the database, or one that is copied off this
                                      machine. While it is set, retention removes only exported audit entries
  export-audit                        Export what is new now, without waiting for the daily run

The record of a change (every job, what its agent was told, its transcript and the audit entries about it)
  export-record --project <project> --work-item <id> [--out <file>]
  export-record --project <project> --pull-request <id> --repo <repo> [--out <file>]
                                      Write the record of a work item, or of a pull request the factory opened, as
                                      JSON, to <file> or under its own name here, and print its SHA-256. Refused if a
                                      stored credential's value is in it. The export is recorded in the audit log

The reference suite (a few work items with known good outcomes, run through the running factory)
  reference-suite --project <project> --repo <repo> --out <folder> [--timeout <minutes>] [--requirement-field <field>=<value>]... [--bug-field <field>=<value>]... [--keep] [--yes]
                                      Run every stage that needs no person's judgement on fresh work items in the
                                      project, in a repo kept for the suite alone (an empty one is seeded with the
                                      fixture), judge the outcomes, write the report to <folder> as Markdown and JSON,
                                      and print its SHA-256. A run in which every case passed records the validated
                                      versions. Without --yes it shows its plan and stops. --keep leaves the pull
                                      requests and work items open; --timeout is how long each case may take (60 minutes);
                                      --requirement-field and --bug-field set a field the process requires on the
                                      story or the bug it creates, by its reference name, once for each field

Credential names: azure-devops-pat, azure-devops-service-principal, azure-devops-reader, claude-subscription-token, claude-api-key, slack-bot-token, slack-app-token
```
