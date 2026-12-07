# Setting up and troubleshooting

What to do once the factory is installed, and what to check when something does not work.
This page is the same for every platform. The commands that differ (where the log is, how
to restart) are in the playbook for yours: [Linux and WSL2](linux.md), [macOS](macos.md),
[Windows](windows.md).

## What you need

- An Azure DevOps organization, and a way for the factory to sign in to it. Either a
  personal access token that can read and write work items, read and write code, and read
  builds (for webhooks it also needs to manage service hooks), or a service principal: an
  app registered in Microsoft Entra and added to the organization, set up as
  [Signing in as a service principal](#signing-in-as-a-service-principal) describes. With a
  token, Azure DevOps shows everything the factory does under the token owner's name; with
  a service principal, under the app's.
- A Claude credential: a subscription token (run `claude setup-token` where you are signed
  in to Claude Code; it prints a token starting with `sk-ant-oat01-`) or an Anthropic API
  key.
- An authenticator app on your phone, for signing in to the dashboard.

## First sign-in

1. Get the one-time setup code. The factory writes it to its log when it starts with no
   account. Your platform's playbook has the command that prints it.
2. Open the dashboard (`http://localhost:8787/` unless you changed the port). With no
   account yet it shows a setup screen. Enter the code, choose a username and a password of
   at least 12 characters.

   ![The setup screen, with the setup code, a username and a password filled in](../images/first-run-setup.png)

3. Scan the QR code it shows with your authenticator app. It is shown once. If you cannot
   scan it, open "Cannot scan it?" and type the key in by hand.
4. Sign in with your username, your password and the six-digit code from the app.

   ![The sign-in screen: username, password and the six-digit code](../images/sign-in.png)

The first account is an administrator. The setup code stops working as soon as an account
exists, and is replaced after five wrong guesses (the new one is in the log).

## Configure

The Jobs screen shows a checklist of what the factory still needs. Each step links to the
screen where it is done, and nothing needs a restart.

1. **Organization.** Settings: enter the organization URL, for example
   `https://dev.azure.com/my-org`.
2. **Azure DevOps credential.** Credentials: store the personal access token, or the
   service principal, then select **Test**. The personal access token is in use until you
   choose the service principal under "The factory signs in to Azure DevOps with".
3. **Claude credential.** Credentials: store the subscription token or the API key, then
   select **Test**. For a subscription token the test uses one small request.
4. **Who may start jobs.** Settings, the whole factory: under Who may start jobs, list the
   Azure DevOps sign-in address of each person whose tags should start jobs, one per line,
   and select **Save list**; or choose "Anyone in the organization".
5. **Projects and repos.** Settings: select **Refresh from Azure DevOps**. Then choose each
   project the factory should watch in the picker on the left and switch it on, and the
   same for each repo it may work in.

![The Credentials screen: which credential the factory signs in to Azure DevOps with, which Claude credential jobs use, and a card for each credential with Test, Replace and Delete](../images/credentials.png)

![The Settings screen: the levels on the left (the whole factory, each project, each repo), the sections of the chosen level, and the chosen section](../images/settings.png)

Then, for each repo you switched on, in the repo's sections:

- **Setup commands**, under Commands, install its dependencies before the agent changes code, for example
  `npm ci`.
- **Verification commands** must pass before anything is pushed, for example `npm test`.
- **Guidance** is optional text for the agent about the repo. What holds for every repo of
  a project, or for every repository, is written once at that level and added before the
  repo's own; the repo's Guidance section shows it above the repo's own.

And for the factory as a whole, under "Whole factory" on Settings: spending limits, the plan approval override,
the pull request reviewer, models, guidance for every repository, and notifications.

**Where plans are kept.** The factory writes each implementation plan into a Plan work item
under the work item, and a person approves it by moving it to Approved. Azure DevOps has no
such type until you add one to the project's process, once per organization. Until you do,
plans go into a child Task and are approved by the tag. The Health screen's "Plans as work
items" card says which happens in each project. See [Plans as work items](plans.md).

**How long records are kept.** Out of the box the factory keeps every transcript, job
record and audit entry forever, and transcripts are what makes the database grow. Decide
early how long you need them and set the periods on the Retention card of Settings. Removal
is permanent, so export or back up first what you must keep. See
[Retention](../using-the-factory.md#retention).

**Making it look like yours.** The factory is called Sigil Factory until you give it your
organization's name, logo and accent colour on the Branding card of Settings. If you want a
name of your own, set it before you add people: an authenticator app lists each account
under the name the factory had when the account was added. See
[Branding](../using-the-factory.md#branding).

To start a job, give a work item a description that names its repo (`Repo: my-repo`, or a
link to the repo; on a bug, the Repro Steps will do) and add the tag `factory:plan`. [Using the factory](../using-the-factory.md)
explains the tags and stages.

Everything here can also be done from a terminal; see
[the admin command](../admin-command.md).

## Signing in as a service principal

The factory can sign in to Azure DevOps as an app of your own instead of with a person's
personal access token, so that its work items, comments, pushes and pull requests show the
app's name. Nothing about a tenant or an app is built into the factory: you enter the
tenant ID, the client ID and the secret or certificate on each install, and can change them
at any time. These are the steps on the Microsoft side, done once.

1. **Register the app.** In the Microsoft Entra admin center, under App registrations,
   select New registration. Give it a name people will recognise in Azure DevOps (it is the
   name shown on everything the factory does), choose "Accounts in this organizational
   directory only" (single tenant), and register it. No redirect URI and no API permissions
   are needed: the factory asks for a token for Azure DevOps only. From the app's Overview,
   note the **Application (client) ID** and the **Directory (tenant) ID**.
2. **Give it a certificate or a secret**, under Certificates & secrets.
   - A **certificate** is preferred: it is never sent anywhere, and the factory reads its
     end date by itself. Make an RSA key and a self-signed certificate on the machine the
     factory runs on, without a passphrase, for example
     `openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj "/CN=sigil-factory" -keyout factory-app.key -out factory-app.crt`,
     and keep the key file readable by you alone (`chmod 600 factory-app.key`). Upload
     `factory-app.crt` (the certificate only, never the key) under Certificates.
   - A **client secret** is simpler. Under Client secrets, select New client secret and copy
     its **Value** at once; the admin center shows it only then. The secret's ID is not the
     secret. Note the day it expires: the factory cannot read that from the secret.
3. **Add the app to the organization.** In Azure DevOps, Organization settings, Users, select
   Add users, find the app by its name, and give it the **Basic** access level. Without
   this, Entra gives the factory a token that Azure DevOps refuses.
4. **Add it to each project the factory works in**, in the project's **Contributors** group
   (Project settings, Permissions). That lets it read and write work items, push branches
   and open pull requests, as a personal access token's owner would. It does not let it
   manage service hooks: for webhooks, also give the app "Edit subscriptions" for service
   hooks. Without webhooks the factory polls, which is enough.
5. **Keep it out of repos it must never change.** For such a repo, under Project settings,
   Repositories, the repo, Security, find the app and set **Contribute** to **Deny**. The
   Sigil Factory repo itself is one of them.
6. **Check the directory.** Under Organization settings, Microsoft Entra, the organization
   must be connected to the directory the app is registered in. If it is connected to
   another one, the app cannot be added in step 3.

Then store it in the factory, on the Credentials screen (Azure DevOps service principal,
**Store a service principal**) or with the admin command:

```sh
# On an installed factory (Linux or macOS), with the certificate and its key piped in from their two files:
cat ~/sigil-factory-app/factory-app.key ~/sigil-factory-app/factory-app.crt | sudo sigil-factory set-service-principal <tenant-id> <client-id> certificate
# From a development checkout, run as yourself, the command can read the two files itself:
npm run factory -- set-service-principal <tenant-id> <client-id> certificate --key-file ~/sigil-factory-app/factory-app.key --cert-file ~/sigil-factory-app/factory-app.crt
# Or with the client secret, which the command asks for without showing it:
npm run factory -- set-service-principal <tenant-id> <client-id> secret --expires 2027-06-30
```

On an installed factory the files are piped in because `sudo sigil-factory` runs as the
factory's service account, which cannot read a key that only you can read; `cat` runs as
you. Keep the key `chmod 600` rather than opening it to the service account.

The factory keeps its own encrypted copy, so the key and certificate files can be deleted
afterwards, or kept to store again elsewhere. Select **Test**: it asks Entra for a token and
lists the projects with it. Then choose it, under "The factory signs in to Azure DevOps
with" or with `npm run factory -- use-azure-devops service-principal`. It applies from the
next request, with no restart, and switching back to the token is the same in reverse.

The factory warns, like for a token, two weeks before the certificate ends or before the
day given for the secret. To renew, make a new certificate or secret, add it in the Entra
admin center beside the old one, store it in the factory, and remove the old one from the
app once **Test** passes.

## Before a release: the live checks

From a checkout of the repository, on a machine that holds the credentials, run the live
checks before a release and after any change to how the factory talks to Azure DevOps,
Claude, Slack or Teams. They use the real services, so they are run by hand and never by
the pipeline. `npm run test:live -- --project <project> --repo <a repo kept for trying
things>` shows what they will create and spend; add `--yes` to run them. How to run them is
in [testing.md](../testing.md#live-checks), and what they have verified so far in
[live-checks.md](../live-checks.md).

## More people

Administrators add dashboard accounts on the Users tab under Settings, each as a viewer, an
operator or an administrator. See [the dashboard](../dashboard.md#users-and-roles).

## Troubleshoot

**The dashboard says "Factory not running".** Hover over the pill, or open Health, for the
reason. Usually the organization URL, the Azure DevOps token or the Claude credential is
missing. Store what is missing in the dashboard and the factory starts at once; stored with
the admin command instead, it starts within 30 seconds, with no restart. The service's log
says why it waits once, and again only when the reason changes.

**"Sign-in is unavailable" or the credential store is locked.** The service could not read
the master key. Check that `SIGIL_FACTORY_MASTER_KEY_FILE` in the settings file points at a
file the service's user can read, then restart the service.

**Sign-in is refused with the right password.** The six-digit code depends on the clock.
Check the time on the machine and on the phone. After five wrong attempts the account is
locked for 15 minutes.

**The QR code will not scan.** Use "Cannot scan it?" and type the key by hand, choosing a
time-based code. If the account already exists and the code was missed, an administrator
removes the account and adds it again, or you add it again with the admin command.

**A tag does nothing.** The poller checks every 30 seconds. On Health, check that the
poller's last pass is recent and without errors.

![The Health screen: the factory, its capacity, the Azure DevOps poller, projects and repos, webhooks, the credential store and today's spend, each with its state](../images/health.png)

 Then check that the project is on, that
the person who added the tag may start jobs, and that the work item is not already running
a job. When the factory refuses a tag it removes it and says why in a comment on the work
item: neither the description nor a bug's Repro Steps name a repo, the repo is not
switched on, or the person is not allowed.

**A plan finished but nothing happened next.** A plan waits for a person. Add
`factory:implement` to approve it. See plan approval in
[Using the factory](../using-the-factory.md).

**A job failed.** Open it from Jobs. "Why it failed" gives the reason and the transcript
shows what the agent did. Common reasons: the agent reached its turn limit or cost cap, a
setup or verification command failed, or the Azure DevOps token cannot push to the repo.
Select **Retry** to queue the same stage again.

![A failed job's page: "Why it failed" above the transcript, with Retry beside the stage picker](../images/job-failed.png)

**Jobs stay queued.** The queue is paused (Health shows it), both worker slots are busy,
the daily spending cap has been reached (it resets at midnight in the factory's time zone,
which is UTC until one is set on the Time zone card of Settings), or Claude reported a
usage limit and the job is waiting to try again (its status says when).

**Azure DevOps answers 401 or 203.** The token has expired or lacks a scope. Create a new
one and replace it on the Credentials screen, where **Test** checks it at once.

**The service principal does not sign in.** **Test** on its card says which step failed, in
words, with Entra's AADSTS code in brackets:

- *does not know an app with this client ID* (AADSTS700016): the client ID is wrong, or the
  app is registered in another tenant than the one given;
- *does not know this tenant* (AADSTS90002) or *cannot read the tenant ID* (AADSTS900023):
  the tenant ID is wrong;
- *refused the client secret* (AADSTS7000215): the secret is not the app's; the secret's ID
  was stored instead of its value, or the secret was deleted;
- *the client secret has expired* (AADSTS7000222): make a new one and store it;
- *does not accept the certificate* (AADSTS700027): the certificate was not uploaded to the
  app, or was removed; upload the `.crt` that belongs to the stored key;
- *outside its valid time* (AADSTS700024): this machine's clock is wrong;
- *Microsoft Entra issued a token for the service principal, but Azure DevOps did not accept
  it*: Entra is satisfied, but the app has not been added to the organization (step 3), or
  the organization is connected to another directory (step 6).

A job that fails for one of these reasons gives the same words as its reason.

**"Your account can only view" or "Only an administrator can do this".** Your role does not
allow the action. An administrator can change it on the Users tab.

**The disk fills up.** Four things grow. The database, mostly with transcripts: set
retention periods ([Retention](../using-the-factory.md#retention)), then reclaim the space
as [Backups and disk space](../admin-command.md#backups-and-disk-space) describes, because
removing records does not shrink the file by itself. Job workspaces: they are removed when
jobs finish, and any left behind by a failure are removed by the daily retention run.
Cloned repos: they stay in the `repos` folder inside the work folder (`SIGIL_FACTORY_WORK_DIR`)
and are never removed automatically. With the service stopped, `repos` and `workspaces` in
the work folder can be deleted; they are created again as needed. Versions before the work
folder kept both in the data folder; the service removes them from there when it starts.
Warm caches: each repo with a warm-up keeps two in `caches` in the work folder, held together
to "Most disk all warm caches may use" (8 GB unless set), and those no longer kept are removed
by themselves ([Warm-ups](../using-the-factory.md#warm-ups)); `status` shows how much they use.
A repo's caches can be removed from its Warm-up group on the Settings screen.

## What the factory can reach

The agents the factory starts, and the repo's commands it runs for them, run as the same
operating system user as the service. These keep them away from the service's own secrets:

- **Their shell commands run in a sandbox, on Linux, WSL2 and macOS.** Claude Code's own
  sandbox (bubblewrap and socat on Linux, Seatbelt on macOS) confines every command an agent
  runs and what it starts: it cannot read the data folder, the master key, systemd's
  credentials folder or another job's workspace or clone, can write only in its workspace,
  the temp folder and a home folder of its own, and reaches only the hosts listed in "Hosts
  the agent's commands may reach" (the common package registries by default; add your own
  package feeds there). The repo's own settings cannot widen it, and its hooks do not run. A
  sandbox that cannot start fails the job rather than running anything unconfined. The
  Linux installer installs bubblewrap and socat, and ripgrep for the next point;
  `sigil-factory status` says whether the sandbox can run.
- **The repo's setup and verification commands run in the same sandbox.** The factory runs
  them itself, before and after the agent, in Anthropic's sandbox runtime (the engine of
  Claude Code's sandbox) under the same rules: the same folders denied, writes only in the
  workspace and the job's home folder, the same hosts. On Linux this needs ripgrep as well as
  bubblewrap and socat.
- **Their file tools are denied the data folder and the master key.** Every stage runs with
  deny rules for the data folder (`factory.db` and the credentials sealed in it), the master
  key file and, under systemd, the folder the key is decrypted into
  ([Agent runner](../using-the-factory.md#agent-runner)). Claude's Read, Edit, Write, Grep and
  Glob tools are refused those paths, whatever the repo's own `.claude/settings.json` allows.
- **They cannot commit to a protected path.** "Paths the agent may not change" lists paths
  of the repo, such as `docs/legal` or `**/*.pem`, for the whole factory, a project or a repo.
  Before the factory commits a change it lists the files the change touches, from git, and a
  change that touches one of them fails the job with nothing committed or pushed, on every
  platform. The agent's file tools are refused writing them, and so are its commands in the
  sandbox, on macOS every pattern and on Linux only those without a wildcard. "Paths a change is
  flagged for" puts a note first on the pull request and the work item, and asks the review to
  look hard, when a change touches tests, the pipeline, build configuration, agent
  instructions or package scripts; and "A repo with no verification commands" can refuse
  changing code the factory cannot check itself. See
  [Using the factory](../using-the-factory.md#stages-and-workspaces).
- **The dependencies they add are listed, and can be refused.** Each package a change adds,
  removes or upgrades in a `package.json` or a `package-lock.json` is listed on the pull
  request, on the work item and to the review, and other dependency files it touches are named.
  "A change that adds or upgrades a dependency" set to refuse fails such a change with nothing
  pushed, unless the work item is tagged `factory:allow-dependencies`. See
  [Using the factory](../using-the-factory.md#the-other-stages).
- **They work outside the data folder.** A job's workspace, and the clone git keeps for it,
  are in the work folder (`SIGIL_FACTORY_WORK_DIR`), which the service refuses to put inside
  the data folder or to let hold the master key.

What is not confined yet:

- **Native Windows.** The sandbox does not run there. Implement, fix, address and test are
  refused unless an administrator switches on "Agents on a machine with no sandbox"
  (`allow-unsandboxed-agents`); with it on, their commands run unconfined as the service's
  user, and so do the repo's setup and verification commands: a command that runs a program
  (`node`, `python`, `sqlite3`), or reads without naming a path, can read whatever that user
  can, the master key file and the database included, and reach the network. Each such job
  says on its page that it ran without a sandbox. Run the factory under WSL2 instead to have
  them confined.
- **The file tools** rest on the deny rules above, not on the sandbox.
- **Protected paths with a wildcard on Linux.** The sandbox there takes plain paths only, so a
  protected pattern such as `**/*.pem` is not given to it: a command could write such a file,
  and only the check before the commit, which fails the job, keeps it out of the repo.
- **What a repo's own `.claude/settings.json` can still start.** Hooks are off, and the
  factory overrides the credential helpers and a list of environment variables a repo could
  use to run something outside the sandbox or send the session elsewhere; plugins a repo
  enables, and environment variables not on that list, are not covered. The list, and what is
  not yet known, is in
  [internals.md](../internals.md#settings-a-repo-still-brings). Run the factory only on repos
  whose settings you would let a colleague's machine load.
- **Seen live.** The sandbox has not yet been seen to run under the systemd unit, nor its
  rules to hold against a real agent on Linux or macOS: the live check `claude-sandbox`
  ([live-checks.md](../live-checks.md)) has not been run there. The sandbox around the repo's
  commands is shown by an integration test on the pipeline's Ubuntu agent, not yet under the
  systemd unit, WSL2 or macOS.

Until all of that is covered:

- run the factory on a machine, or under an account, used for nothing else;
- give the Azure DevOps token only the scopes listed above, or the service principal only
  the Contributors group of the projects it works in;
- switch on only the repos you want it to work in.
