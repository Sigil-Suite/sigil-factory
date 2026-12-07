# Notifications and webhooks

Two optional connections to other services: messages to Slack and Teams, and notifications from Azure DevOps that make the factory react at once.

## Notifications

Optional. The factory can post a short message to Slack and Microsoft Teams when something
needs a person. Set a channel up on the Settings screen, under Notifications, **Where they
are sent**, in one of two ways:

![The Notifications section of Settings: what is sent, and where: Slack and Microsoft Teams](images/settings-notifications.png)

- **An incoming webhook**: a Slack incoming webhook (`https://hooks.slack.com/...`) or a
  Teams Workflows webhook. The address is a secret, since anyone who has it can post, so it
  is stored encrypted, never shown again, and changing it asks for the password. Only those
  services' own hosts are accepted, and a redirect is never followed. A webhook can only
  post: each message stands on its own in the channel.
- **The Slack app** (Slack only): the factory's own Slack app posts with its bot token, and
  keeps each work item's messages in [one thread](#one-thread-per-work-item). The channel
  is given by its ID; see [The Slack app](#the-slack-app).

| Event | Default | Says |
|---|---|---|
| A job failed | On | The stage, the work item and the first line of the reason |
| A job finished and its result is waiting | On | The stage, the work item and the pull request if there is one |
| A job was cancelled | Off | The stage and the work item |
| A credential expires within two weeks, or has expired | On | Which one; once a day until it is replaced. For the Azure DevOps service principal, its certificate's end date, or the day given for its client secret when it was stored |

The three job events are sent when a job has finished. A [Feature run](using-the-factory.md#a-feature-runs-progress-and-cost)
tells its Feature's owner through the same events: its refinements ready, its Plan waiting
for approval, a bug's triage ready and its pull request into the default branch open as a
result waiting, and the run stopped or a story parked as a failure, in the Feature's thread,
with a link to the run's page (for a triage, to the triage job's). On a Slack app channel a job also
has a message in its work item's thread while it runs, with a Cancel button; see
[Buttons](#buttons). A webhook and Teams are told nothing of a start.

A project or a repo can post to a channel of its own, and switch each job event on or off
for itself; see [Settings for one project or one repo](using-the-factory.md#settings-for-one-project-or-one-repo).
A job's message goes to the channel of the nearest level that has one: the repo's, then
the project's, then the factory's. For Slack, a level has a webhook or a Slack app channel,
never both: storing one removes the other.

**Links.** Every message about a job links to what it names, wherever it is posted: the
work item's type, number and title ("Bug #42 Add export") to the work item in Azure DevOps,
the pull request ("Pull request 7") to the pull request, and "Open in Sigil Factory" to the
job, when the dashboard URL is set. The Azure DevOps links are built from the organization's
address, so they are there without a dashboard URL. In Slack they are links in the text; a
Teams card shows plain text, so there each is a button ("Open Bug #42", "Open pull request
7", "Open in …").

A chat service that is down never fails a job; the failure is logged. **Send a test** posts
a test message. The Teams card format has only been tested against a fake; the Slack
webhook passed a live check on 26 November 2026; the Slack app, its buttons and Socket Mode
have only been tested against a fake until their live checks run (see
[docs/live-checks.md](live-checks.md)).

### The Slack app

A Slack app posts with Slack's Web API (`chat.postMessage`) instead of a webhook, which is
what lets the factory reply in a thread it started, and put [buttons](#buttons) on its
messages. One app serves the whole factory: every level's Slack app channel is posted to
with its one bot token. It needs no address the factory can be reached at: button presses
arrive over a connection the factory opens to Slack itself (Socket Mode), so a factory
behind a firewall works.

To set it up:

1. At [api.slack.com/apps](https://api.slack.com/apps), choose **Create New App**, then
   **From a manifest**, pick the workspace, and paste the manifest below (the YAML tab).
   Change the name if you like, then create the app.
2. On the app's **Install App** page (or **OAuth & Permissions**), install it to the
   workspace and allow what it asks for.
3. Copy the **Bot User OAuth Token**, which starts with `xoxb-`, from **OAuth &
   Permissions**. Store it on the Credentials screen as the **Slack bot token** and press
   **Test**, or store it with `npm run factory -- set-credential slack-bot-token`. Any
   other kind of Slack token is refused. A bot token does not expire, since the manifest
   leaves token rotation off, so none is asked for and no expiry notice is sent; it stops
   working only if the app is uninstalled or the token is revoked.
4. In Slack, open the channel's details: its **Channel ID** (such as `C0123456789`) is at the
   bottom. The app can post to any public channel without being added (`chat:write.public`);
   a private channel must have the app added first (the channel's details, **Integrations**,
   **Add apps**).
5. On the Settings screen, under Notifications, **Where they are sent**, choose **Set up**
   (or **Replace**) for Slack, then **The Slack app, in a thread for each work item**, paste
   the channel ID and save. A project or a repo sets its own the same way. **Send a test**.
6. For the buttons: on the app's **Basic Information** page, under **App-Level Tokens**,
   choose **Generate Token and Scopes**, name it, add the scope `connections:write`, and
   generate it. Copy the token, which starts with `xapp-`, and store it on the Credentials
   screen as the **Slack app-level token** and press **Test** (which asks Slack for a
   connection and does not open it), or store it with
   `npm run factory -- set-credential slack-app-token`. Any other kind of token is refused,
   the bot token among them. It does not expire, so none is asked for. The **Slack buttons**
   card on the Queue and health screen says **Connected** within a few seconds, with no
   restart. Socket Mode must be on for the app (the manifest turns it on; it is on the app's
   **Socket Mode** page).

```yaml
display_information:
  name: Sigil Factory
  description: Posts what the factory does, in one thread for each work item.
  background_color: "#1f2937"
features:
  bot_user:
    display_name: Sigil Factory
    always_online: true
  # The app's direct messages, which a work item's owner is sent a result or a failure in
  # when that is switched on. Read-only: nobody writes to the app there.
  app_home:
    home_tab_enabled: false
    messages_tab_enabled: true
    messages_tab_read_only_enabled: true
oauth_config:
  scopes:
    bot:
      # Post, reply in a thread, write to a work item's owner in a direct message, and replace
      # a message's buttons once one is pressed; delete the app's own messages (the live checks do).
      - chat:write
      # Post to a public channel without being added to it first.
      - chat:write.public
      # Who pressed a button (users.info), matched by email, and which app the bot is of (bots.info);
      # who a work item's owner is in Slack (users.lookupByEmail), to mention them.
      - users:read
      - users:read.email
settings:
  # Button presses arrive over a connection the factory opens (Socket Mode), so the
  # factory needs no public address, and no request URL is set.
  interactivity:
    is_enabled: true
  socket_mode_enabled: true
  org_deploy_enabled: false
  token_rotation_enabled: false
```

The bot token posts and updates the messages and reads who pressed; the **app-level token**
(step 6) opens the Socket Mode connection. Nothing in the manifest lets the app read a
channel's messages. An app set up from the manifest of an earlier version needs one change
for the direct messages: on its **App Home** page, under **Show Tabs**, turn on the
**Messages Tab**, and leave **Allow users to send Slash commands and messages from the
messages tab** unticked. Its scopes are the same, so it is not installed again.

The ID is kept, not the channel's name, because the ID does not change when the channel
is renamed. It is not a secret, so it is shown on the Settings screen.

### One thread per work item

On a Slack app channel the first message about a work item starts a thread, and each later
message about it is a reply in that thread: a plan, the implement run that followed it, its
review and any failure read as one conversation. Every reply stays in its thread and is
never also sent to the channel, so the channel shows one message per work item.

Slack tells nobody of a reply in a thread the factory started, so a message that needs a
person, a result to look at or a failure, mentions the person the work item is assigned to
in Azure DevOps: "Assigned to @Ana Lima". Slack notifies a person mentioned wherever the
message is. The factory finds them in Slack by the email address they sign in to Azure DevOps
with (`users.lookupByEmail`, which the manifest's `users:read.email` allows), and remembers
whom it found, or that it found nobody, for an hour. A message mentions nobody when the work
item is assigned to nobody, when the owner's sign-in name is not an email address, when no
one in the Slack workspace has that address (or only a bot or a deactivated user), or when
either service cannot be asked; it is posted all the same. A start and a cancellation
mention nobody. Anyone else who wants to hear of a work item follows its thread (**Get
notified about new replies** in the message's menu), or looks in **Threads**.

With **Direct message to the work item's owner** on (Settings, Notifications; off by
default, and set for the whole factory, a project or a repo), the person mentioned is also
sent the message in a direct message from the app, with **See it in its thread** linking to
it. The buttons stay in the thread: the direct message has none, so there is one place
where a result is acted on. It goes to whoever the message mentions, so only for a result
to look at or a failure, and never when it mentions nobody. It needs the app's **Messages
Tab**, which the manifest turns on. If Slack refuses it, the factory logs why and goes on:
the thread has the message already.

A project and a repo that post to different channels each have their own thread for
the work item. If Slack says the thread is gone (its first message was deleted), the next
message starts a new one. A credential's coming expiry and a test message are posted in the
channel, in no thread. What is kept, and how, is in
[docs/internals.md](internals.md#chat-messages-and-slack-threads).

### Buttons

On a Slack app channel, with the app-level token stored, the messages that have a next
step carry buttons for it. Slack only: Teams keeps its one-way messages.

| Message | Button | What it does |
|---|---|---|
| A plan finished, and its Plan waits in Draft | **Approve plan**, with **Open Plan #…** beside it | Asks first, then moves the Plan to Approved as it stood at the revision the message showed, and comments on the Plan "Approved in Slack by Ana Lima (ana@example.com) at revision 3." Implement then starts by itself, within a poll |
| A refine, a plan whose approval is the tag (a child Task, or a plan in the comment) or an implement finished, and the work item waits for a person | **Start Plan**, **Start Implement** or **Start Review** | Starts the stage `factory:auto` would chain to, as if the person had added its tag |
| A job failed | **Retry …** | Queues the same stage again, as the dashboard's Retry does. For a job of a Feature run that stopped, it resumes the run instead |
| A Feature run stopped at a story whose last job failed | **Retry the Feature run at #…** | Resumes the run at that story, as putting `factory:implement` back on the Feature does |
| A job started (posted in the thread, not in the channel) | **Cancel …** | Asks first, then stops the job, as the dashboard's Cancel does. When the job ends the button gives way to how it ended |

There is no Advance after triage or review, nor for fix, address, test or release notes,
which a person asks for; nor where the factory carries on by itself (`factory:auto`, or the
review that follows implement).

**Who may press.** All four buttons are held to the list of people allowed to start jobs
for the job's repo, the rule a trigger tag is held to. The factory asks Slack who pressed
(`users.info`) and matches their email address, which Slack must say is confirmed, against
the list. Dashboard roles are not consulted. Only full members of the app's workspace may
press, whatever the list says: a guest (single-channel or multi-channel) is refused, and so
is someone of another organisation in a Slack Connect channel, whose own workspace
(`team_id` in `users.info`) is not the app's, though the press comes through the app's
workspace. So where the repo lets anyone start jobs (`allowAnyone`), any full member who can
see the channel may press. A press by a bot or a deactivated account is refused, as is one
whose account has no confirmed email, or of which Slack does not say whether it is a full
member. The refusal says "Only full members of <workspace> may use the factory's buttons;
nothing was done.", and is audited as `chat.refused`. In an Enterprise Grid organisation,
someone whose own workspace in the organisation is another one is refused as well.

**What a refusal looks like.** Only the person who pressed sees it: a message in the
channel shown to them alone ("Only visible to you"), saying why, such as "Your Slack
account's email, ben@example.com, is not on the list of people allowed to start jobs for
Contoso Web, so nothing was done." The buttons stay for others. A press is checked against
the job as it is now: if the job has been retried, cancelled or followed by another, or a
running job has already ended, the press is refused the same way and the buttons give way to
a line saying so, for everyone.

**Once pressed**, the buttons give way to a line under the message saying who did what and
when, such as "Ana Lima (ana@example.com) retried it from Slack, 2026-11-27 10:05 UTC." The
rest of the message stays as it was.

**A plan edited since the message.** Approve approves only the text the message offered: if
the Plan's Description or Title was changed after the revision the message names (a comment
does not count), the press is refused, and the Plan is posted again in the thread, with its
link and an Approve button for the revision it is at now.

**How implement knows.** The Plan's history shows the factory moved it to Approved, so the
factory keeps its own record of who pressed, for that Plan and that revision; the comment
on the Plan is for people, and is not trusted. Implement's commit trailers, its pull request
and the work item's record then name the person: "approved in Slack by Ana Lima
(ana@example.com)". Without that record, a move to Approved by the factory's own app
approves nothing. Every press, done or refused, is in the audit log with the Slack user and
the email they were matched by. The details are in
[docs/internals.md](internals.md#buttons-on-slack-messages).

The **Slack buttons** card on the Queue and health screen says whether the connection is
up. Pressing each button once by hand is part of the live checks
([docs/live-checks.md](live-checks.md#pressing-the-slack-buttons)).

## Webhooks

Optional. Without them the poller finds a new tag within 30 seconds; with them the factory
reacts within a second or two. They need the server to be reachable from Azure DevOps at a
public https address.

```sh
npm run factory -- create-webhooks            # uses the dashboard URL; or give https://factory.example.com
npm run factory -- disable-webhooks
```

`create-webhooks` makes a random secret, stores it encrypted, and creates a service-hook
subscription for work item updates in every enabled project (safe to run again; run it
again after switching on another project). Azure DevOps then posts to
`/hooks/azure-devops` with that secret as its basic-auth password. A notification is only
a nudge: with the right secret, the poller looks for trigger tags at once. Nothing in the
notification's body is read into the factory or stored, so who may start a job is decided
exactly as it is for polling. Queue and health shows whether webhooks are on and how many
arrived in the last day. The subscription call has not been run against a live
organization yet.
