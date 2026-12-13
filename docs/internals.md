# Internals

For people working on the factory itself: how the code is laid out, how it is configured at start-up, and how credentials, the database and logs work.

## Layout

| Path | Contents |
|---|---|
| `packages/shared` | What the server and the dashboard share, and only that: the wire contract (the API's answers and requests in `api.ts`, and the names and values both read: stages and their names, job statuses, roles, choices, credential names), the role rule (`roles.ts`, which the server gates requests with and the dashboard offers controls by), and the logic both run so that they cannot disagree (the settings registry and scopes, branding's rules, retention's minimums, the audit log's words, the time zone's days). What only the server uses, such as the tags it reads and writes (`orchestrator/tags.ts`) and the parser of a settings change (`api/scoped-settings.ts`), is in `apps/server/src` beside its users, and what only the dashboard uses, such as the colours derived from the accent (`apps/web/src/colours.ts`) and the editor's words for a setting (`apps/web/src/setting-words.ts`), is in `apps/web/src` |
| `apps/server` | The factory service: configuration, logging, database, HTTP API |
| `apps/server/src/api` | The dashboard's HTTP API: one file of routes per area, put together by `routes.ts` (see [The dashboard's API](#the-dashboards-api)), with the parsing of requests (`validation.ts`) and the views they answer with (`views.ts`) as pure modules beside them |
| `apps/server/src/orchestrator` | Tag state machine, intake, poller and worker, and the watcher of the pull requests the factory opened; talks to the outside world through `ports.ts` |
| `apps/server/prompts` | One Markdown prompt per stage, and the safety impact instructions a safety-critical repo's plan and review are given (`safety-impact-<stage>.md`), the test stage's with independent checking on (`independent-test.md`), fix's for a merge that stopped on conflicts (`fix-conflicts.md`), the two of a Feature run's refine (`refine-feature.md` for the Feature's own job, `refine-feature-story.md` for a story's), a Feature's plan (`plan-feature.md`), and what implement, fix, address and test do when a job with a warm cache needs a dependency it lacks (`warm-cache.md`); a job records the version of the prompt it ran with |
| `apps/server/src/stages` | Runs a stage for a job: work item context, workspace, agent, and the comment posted back (see [The stage runner](#the-stage-runner)) |
| `apps/server/src/workspace` | One bare clone per repo and a git worktree per job |
| `apps/server/src/plugins` | The plugins a repo's settings turn on: which are declared and from where, what is fetched and how, and each job's copy without what would run outside the sandbox (see [A repo's plugins](#a-repos-plugins)) |
| `apps/server/src/agent` | Runs a Claude agent for a job: per-stage tool limits, a clean environment, transcript (with the summaries of the agent's thinking, see [The agent's thinking](#the-agents-thinking)) and usage; tests a Claude credential, and keeps the list of models Claude offers it (see [The list of Claude models](#the-list-of-claude-models)) |
| `apps/server/src/credentials` | Encrypted credential store and master key loading |
| `apps/server/src/retention` | The retention policy: what is removed after how long, and the daily run |
| `apps/server/src/records` | The record of a change: one file with everything about a work item or a pull request (see [The record of a change](#the-record-of-a-change)) |
| `apps/server/src/audit` | Tamper evidence for the audit log: the hash chain, its check, and the export |
| `apps/server/src/reference` | The reference suite: its cases as data, the judging, the report and the comparison of the versions in force with the validated ones as pure modules, and the admin command's `reference-suite` at the edge (see [The reference suite](#the-reference-suite)) |
| `apps/server/reference/fixture` | The small Node.js library the reference suite seeds its repo with; the install package carries it |
| `apps/server/src/skill` | The pure part of `npm run skill:docs`: which sections of the docs the reference files of the plugin's skills (the [work item skill](work-item-skill.md), and [setup and admin](claude-plugin.md#the-setup-and-admin-skills)) are written from and how (`skill-reference.ts`), the rules their hand-written files are held to (`skill-check.ts`), and the [Claude Code plugin](claude-plugin.md): the rules its manifest is held to and the files of the marketplace repository it is published to (`plugin-check.ts`). For developers only: the install package leaves it out |
| `apps/server/src/wiki` | The pure part of `npm run wiki`: which guides become the GitHub wiki's pages and how their links and screenshots are carried over (`wiki.ts`; see [The wiki](publishing.md#the-wiki)). For developers only: the install package leaves it out |
| `e2e/screenshots` | The script `npm run docs:screenshots` runs to take the dashboard's pictures in `docs/images`, with the browser tests' harness |
| `apps/server/src/ado` | Azure DevOps REST client and the work item gateway built on it |
| `apps/server/drizzle` | Generated SQL migrations, applied automatically on startup |
| `tools/migrations` | The tool that writes a migration (`npm run db:generate`). For developers only: the install package leaves it out, because an installed factory applies migrations and never writes them |
| `apps/web` | The dashboard (React + Vite). `src/routes.ts` is the one table of addresses and the top bar's places; `src/resource.ts` keeps what a screen reads, by path, shared by every card that reads it and polled while the tab is shown; `useAction` in `src/ui.tsx` is how a card sends a change, gated by the path it posts to; `src/colours.ts` is the palette both themes are drawn in. See [the dashboard](dashboard.md#users-and-roles) |
| `scripts` | The developer's scripts: coverage (`coverage.mjs`, `tiers.mjs`, `coverage-by-folder.mjs`, `pure-modules.mjs`), the install package (`package.mjs`), ShellCheck (`lint-shell.mjs`) the notices, the two that write docs from code or a skill from docs and check them in lint (`settings-reference.mjs`, `skill-reference.mjs`), and the three that check a tree for private names and credentials and make the public commits (`private-scan.mjs`, `public-snapshot.mjs`, and `publish-plugin.mjs` for the plugin's marketplace; see [publishing.md](publishing.md) and [claude-plugin.md](claude-plugin.md#publishing-it)) |
| `skills` | The skills for Claude, one folder each (work items, setup, admin): `SKILL.md` and the work item skill's templates written by hand, `reference/` written from the docs. The folder is also the [Claude Code plugin](claude-plugin.md), with its manifest in `skills/.claude-plugin`, published to a marketplace repository of its own. Not in the install package |
| `docs` | Everything that is not a developer's first steps |

## Configuration

Only a few non-secret settings are read from the environment. Credentials and operational
settings (limits, allowlist, enabled projects and repos) will be stored in the database and
managed from the dashboard.

| Variable | Default | Purpose |
|---|---|---|
| `SIGIL_FACTORY_HOST` | `127.0.0.1` | Address the server binds to |
| `SIGIL_FACTORY_PORT` | `8787` | Port the server listens on |
| `SIGIL_FACTORY_DATA_DIR` | `./data` | Folder for the database file (`factory.db`) |
| `SIGIL_FACTORY_WORK_DIR` | the data folder's name with `-work` added, beside it | Folder for the repo clones (`repos/`) and job workspaces (`workspaces/`); see [The work folder](#the-work-folder) |
| `SIGIL_FACTORY_LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent` |
| `SIGIL_FACTORY_WEB_DIR` | `apps/web/dist` | Folder holding the built dashboard |
| `SIGIL_FACTORY_MASTER_KEY_FILE` | none | Path of the file holding the master key (see Credentials below) |
| `SIGIL_FACTORY_JOB_CGROUP` | `off` | `delegated` where the service's cgroup is delegated to it, as the Linux unit sets it: job processes then run in a cgroup of their own ([Jobs at once and the machine](#jobs-at-once-and-the-machine)) |

## Credentials

The Azure DevOps, Claude and Slack credentials, and the chat webhook addresses, are stored in the database, encrypted. Each value is
encrypted with its own random data key (AES-256-GCM), and that data key is encrypted with a
master key. The master key is never stored in the database and never read from an environment
variable; the service reads it from a file:

- the path in `SIGIL_FACTORY_MASTER_KEY_FILE`, or
- the credential named `sigil-factory-master-key` that systemd provides when the unit uses
  `LoadCredentialEncrypted=`.

The file holds 32 bytes, raw or base64. To create one for local development:

```sh
openssl rand -base64 32 > master.key
```

Without a master key the service still starts, but the credential store is locked
(`GET /healthz` reports `"credentialStore": "locked"`) and nothing that needs a credential
runs. A credential stored under one master key cannot be read with another and has to be
entered again.

Two kinds of thing are sealed with the master key itself: each credential's data key
(`credentials.sealed_data_key`, with the fingerprint of the key that sealed it in
`master_key_id`) and each dashboard user's authenticator secret (`users.sealed_totp_secret`).
Every sealed value is bound to a context naming the row it belongs to, in
`credentials/contexts.ts`, so it cannot be moved to another row. Passwords are scrypt
hashes and sessions are hashes of random tokens; neither involves the master key.

### The Azure DevOps credential: a token or a service principal

The factory signs in to Azure DevOps with one of two credentials, chosen per install by the
setting `azure-devops-credential` (`pat` or `service-principal`; `pat` when unset, so an
install from before is unchanged). It mirrors the choice of Claude credential
(`claude-credential`), except that there is no `auto`: the two credentials make Azure DevOps
show the factory's work under different names, so an install names one, and the factory
never falls back to the other.

**Storage.** The service principal is one credential, `azure-devops-service-principal`. Its
sealed value is JSON holding the tenant ID, the client ID and either the client secret or
the certificate (the private key as PKCS #8 PEM, and the certificate as PEM, which the
thumbprint is computed from). The tenant and client IDs are not secret, but they live in the
sealed value and not in the settings, so that the set is one row: it is replaced, deleted
and re-sealed by a master key rotation as a whole, and a replacement can never leave one
app's secret beside another app's ID. What may be shown is kept beside it in the plain
column `credentials.details` (migration `0021`): the tenant and client IDs, the method, and
a certificate's thumbprint and subject. Never a secret. The `hint` column holds the last four
characters of a client secret (empty for a certificate), and `expires_at` the certificate's
end date or the day given for the secret, so the expiry notice and the Credentials screen
treat it like any other credential. Reading and checking the PEM text
(`credentials/service-principal.ts`, pure) uses Node's `X509Certificate` and
`createPrivateKey`: the key must be RSA and unencrypted, one of the certificates must match it
(`checkPrivateKey`), and a certificate past its end is refused.

**The choice.** `adoCredentialFrom` (`ado/credential.ts`) is the credential source of the REST
client and of git alike. On every request it reads the choice and then the chosen
credential, so a switch or a replaced value applies at once, from the dashboard or from the
admin command in another process. With the token it returns `{ kind: 'pat' }`, sent as HTTP
Basic; with the service principal `{ kind: 'bearer' }` with an Entra token. When the choice
changes it drops the cached token. The factory starts only when the chosen credential is
stored, and says which is missing otherwise.

**The token.** `ado/entra.ts` gets an access token with the OAuth 2.0 client credentials flow,
`POST https://login.microsoftonline.com/<tenant>/oauth2/v2.0/token` with
`scope=499b84ac-1321-427f-aa17-267ca6975798/.default` and
`grant_type=client_credentials`. Those two (the Azure DevOps resource ID and the public-cloud
authority) are the only values built in, as `AZURE_DEVOPS_RESOURCE_ID` and `ENTRA_AUTHORITY`.

- With a secret the body carries `client_id` and `client_secret`.
- With a certificate it carries `client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer`
  and `client_assertion`, a JWT signed RS256 with the private key by Node's `crypto.sign`.
  Its header is `{ alg: RS256, typ: JWT, x5t }`, `x5t` being the base64url of the SHA-1
  thumbprint of the certificate's DER. Its claims are `aud` (the token endpoint), `iss` and
  `sub` (the client ID), a random `jti`, `iat` (now), `nbf` (a minute before now, for a clock
  a little fast) and `exp` (ten minutes after).

No Microsoft library is used: neither `@azure/msal-node` nor `@azure/identity` is a dependency,
and the flow is two form posts and one signature.

**The cache.** `EntraTokens` keeps one token in memory, for the principal it was issued to (by
a hash of the whole set, so a replaced secret or certificate, or another tenant or app, gets a
new token at once). It is renewed five minutes before `expires_in` runs out, or halfway
through for a token that lasts under ten minutes. Callers who need a token at once share one
request in flight. A token that was being fetched when the cache was cleared is not kept. If a
renewal fails while the old token still has more than a minute left, the old one is used and
the next call tries again. The factory makes one `EntraTokens` and shares it between the REST
client and git, so the poller, discovery, the workers and every git command use the same token.
`fetch` and the clock are passed in; no test calls Entra.

**Git.** The header git sends is built from the same credential source for each command that
reaches the remote (`ls-remote` and `fetch` together when a workspace is prepared, and each
`push`): `Authorization: Basic …` for the token, `Authorization: Bearer <token>` for the
service principal, as `http.extraHeader` in that command's environment only. A token that runs
out during a long job has been renewed by the next push.

**Errors.** Entra's refusals (`entraRefusal`) are told by their AADSTS code, from
`error_codes` or the description: 700016 (no app with this client ID in the tenant), 90002
and 900023 (the tenant is wrong), 7000215 (the secret is not the app's), 7000222 (the secret
has expired), 700027 (the certificate is not the app's), 700024 (the clock), 7000112 (the app
is disabled). Each becomes a sentence that says what to do, with the code in brackets; any
other code gives Entra's own first sentence, without its trace and correlation IDs. Entra out
of reach, or an answer with no usable token, are said so. When Azure DevOps answers 401 (or a
sign-in page) to an Entra token, the client says the app has most likely not been added to
the organization (`BEARER_REFUSED` in `ado/client.ts`): the token was just issued, so it is not
the token. These messages are what a job that fails for them gives as its reason, and what
**Test** on the Credentials screen shows.

**Who the factory is.** The factory tells its own comments by their marker, not by who
posted them. It asks Azure DevOps who it is for one thing only: to know a trigger tag its own
app added (`factory:auto` chaining the next stage) while it signs in as the service principal.

- `whoAddedTag` returns the identity that most recently added the tag. It reads it from the
  change's `System.AuthorizedAs` field, the identity whose credential made the change, and
  falls back to the update's `revisedBy`. For a person the two agree. For a service principal
  `revisedBy` carries only a name such as "Sigil Factory <object id>", with no identity ID, so
  the factory could not have known its own tags from it (seen live on 25 November 2026). An
  update lists only the fields it changed, so `AuthorizedAs` appears only when the identity
  differs from the change before, and the identity at each change is the last one listed so
  far. It gives the identity ID, the sign-in name (`uniqueName`, or the display name without
  one; for an app `<tenant>\<object id>`), which the list of people allowed to start jobs is matched
  against, the display name, and a kind read from its subject `descriptor` (`identityKind` in
  `ado/identity.ts`: `aadsp.` an app, `aad.` or `msa.` a person, otherwise unknown).
- `OwnIdentitySource` (`ado/own-identity.ts`) learns who the factory is. With the personal
  access token in use it asks nothing. With the service principal it asks `connectionData`
  once, with an Entra token for the stored principal from the cache the factory shares, and
  reads the answer with `connectionIdentity`. It keeps the answer under a SHA-256 hash of the
  stored principal, so a replaced secret, certificate, tenant or app is asked about again, and a
  switch to the token forgets it. An answer that cannot be had (an error, or no identity) is
  not kept: the factory's identity is then unknown, which leaves the decision to the list; it
  logs a warning once for each principal and asks again on the next call.
- Intake asks the list first, and asks who the factory is for a tag whose adder the list
  does not allow, and for one it does allow that the history does not mark as a person (an
  app may be the factory's own, to be named as such; `needsFactoryIdentity`). The answer is
  kept per stored principal, so that is one request. `triggerPermission` (`orchestrator/trigger-permission.ts`, pure) then
  decides: on the list, allowed; otherwise allowed only when the credential is the service
  principal, Azure DevOps said the factory's identity is an app, and the adder has the same
  identity ID (compared without regard to case) and is not marked a person. A name never
  decides it. Whichever rule let it through, a tag the factory's own app added (with the
  service principal) is recorded with `triggeredBy` the app's name from `connectionData`
  (`providerDisplayName`), or the history's name for it when Azure DevOps gave none: the
  history names a service principal by its tenant and object IDs (seen in reference suite run
  h059r), which the HTTP fake now does too. The "job queued" log line says by which rule it
  was let through (`allowedBy`).

The live checks ask `connectionData` with either credential, through the same `whoIsCalling`.

### The reader credential

Discovery reads other repos and work items with a second Azure DevOps identity, the reader,
so that what it can do is no more than read (story 896, under Feature 895). It is never used
for anything else, never given to an agent, and never printed or logged.

**Storage.** One credential, `azure-devops-reader`, encrypted as every credential is. Its
sealed value is JSON with its kind: `{ version: 1, kind: 'pat', token }` or `{ version: 1,
kind: 'service-principal', principal }`, the principal sealed as the factory's own is (see
above). Storing one kind replaces the other. `credentials.details` holds `{ kind: 'pat' }`, or
the kind with the service principal's tenant and client IDs, method, thumbprint and subject;
`hint` and `expires_at` are kept as for the factory's own token or service principal, so the
expiry notice names it ("Azure DevOps reader token", "Azure DevOps reader's certificate") and
the Credentials screen warns of it as of any other. The pure parts are
`credentials/reader.ts`; `records/record.ts` checks a record for its token or secrets as it
does for the others.

**The interface discovery uses.** `readerCredentialFrom(store, { tokens })`
(`ado/reader-credential.ts`) returns a `ReaderCredentialSource`, `() => Promise<AdoCredential
| null>`: the credential `AdoClient` takes, `{ kind: 'pat', token }` for a token or `{ kind:
'bearer', token }` with an Entra token for a service principal, or null when no reader is
stored. It reads the store on every call, so a replaced or deleted reader applies at once.
Give it an `EntraTokens` of the reader's own, not the factory's. It throws, quoting nothing,
for a stored value it cannot read. `startFactory` gives it to discovery's tools (story 897),
which build an `AdoClient` with it as its `credential`, and say that no reader is stored when
it returns null.

**The check that it cannot write.** It warns and never refuses. `checkReaderAccess`
(`credentials/reader-check.ts`) asks Azure DevOps through `AdoAccess` (see [What the factory
takes Azure DevOps to do](#what-the-factory-takes-azure-devops-to-do)), and
`credentials/reader-access.ts` (pure) decides: a token can write when a probe of any of its
five scopes goes past the scope; a service principal can write when it has any write
permission of Git repositories, area nodes or the project itself, on a project it can list.
What is not asked about is not claimed: a reader with none is said to have "no write access
found", and the message names what was not checked. What it found is `read-only` (shown as
"No write access found"), `can-write` or `unknown` (the check failed, or no organization URL is set), with
the owner from `connectionData` and a sentence that says what to do. `ReaderAccessMonitor`
keeps the latest result in memory and logs each one, a warning for `can-write` and `unknown`,
naming the reader by its kind and owner. The service checks at start-up, when a reader is
stored on the dashboard, and when the Credentials screen finds the stored reader changed since
its last check (stored with the admin command in another process): the screen shows it as
being checked until the check is done, reading itself again each second (`CHECKING_POLL_MS`)
while it is, and no more once it has what was found. A result is kept for the organization URL it was
checked with: when the URL changes, the screen's next look checks again, and so it does a
minute (`RECHECK_UNKNOWN_MS`) after a check that could not tell. **Test** on the screen checks it again.
`set-reader` checks it the same way and prints what it found. The whole check has a deadline
of 15 seconds (`CHECK_DEADLINE_MS`), however many projects a service principal can see: at it
the requests still waiting, and any wait to retry one, are abandoned, and the check answers
with what it found by then: a service principal found to write can write; otherwise its access
is not known, "Azure DevOps did not answer in time", with how many projects were not looked
at. So Store and Test always answer promptly.

### Rotating the master key

`rotate-master-key` ([the admin command](admin-command.md#rotating-the-master-key)) replaces
the master key. `credentials/rotation.ts` holds the decisions, with no I/O: which rows the
current key can read, each of them sealed again with the new key, and the check of the rows
read back afterwards. `credentials/rotate-master-key.ts` does the reading and writing:

1. It opens one transaction, which takes SQLite's write lock at once, and reads every
   credential and user.
2. If the current key cannot read something and `--skip-unreadable` was not given, it stops
   there.
3. It writes the new key file (never over an existing file) and reads it back.
4. It writes the re-sealed data keys with the new `master_key_id`, and the re-sealed
   authenticator secrets. Credential values are sealed with their data keys, so they are
   not rewritten.
5. It reads every row back and checks it: what the old key could read must open with the
   new key and give the same bytes, each value must still open with its data key, what the
   old key could not read must be unchanged, and no row may have appeared or gone.
6. It adds the audit entry (`master-key.rotate`, actor `admin-command`, with the two key
   fingerprints and counts) and commits.

A failure at any step rolls the transaction back and removes the new key file. The service
must be stopped: it keeps the key it started with in memory. The command refuses when the
service answers on its health address, which is the only sign of it that can be seen from
another process. Sessions survive a rotation.

## Database

SQLite through the libsql client, with Drizzle as the query layer. All job reads and writes
go through `JobRepository` (`apps/server/src/db/jobs.ts`), so the engine can be swapped for
Postgres later without touching the rest of the service.

`npm run factory -- backup <file>` copies the whole database to a new file while the
service keeps running; each platform's playbook shows how to schedule it and how to restore.

The libsql client keeps a pool of connections to the file. Two statements issued at once,
and anything that runs beside an open transaction, use a connection other than the first.
A `PRAGMA` sent with `execute` reaches only the connection that ran it, so the busy timeout
is given to `createClient` (`timeout`), which sets it on every connection; `journal_mode`
is stored in the file; and libsql switches `foreign_keys` on for every connection it opens.
`synchronous` is neither kept in the file nor a client option, so `openDatabase` gives the
pool a fixed size (`POOL_CONNECTIONS`, 20, libsql's default) and sets it with that many
statements at once, each of which borrows a connection of its own; the pool keeps them all.
`db/client.integration.test.ts` checks all of this on every pooled connection, and that
deleting a job removes its events inside and outside a transaction.

**`synchronous = NORMAL` (bug 699).** libsql opens every connection at FULL: each commit
waits until the disk confirms the WAL is written (`fsync`). libsql runs SQLite on the event
loop, and every job event is a commit, so while a job's build kept a slow disk's queue full
each commit waited behind it, and the dashboard, the polls and the jobs' own records waited
on the commit: the service stopped answering for up to a minute. Under WAL, NORMAL writes the
WAL at each commit without waiting for the disk, and syncs it at each checkpoint, about every
4 MB of changes. What it gives up: a power cut, or a crash of the machine itself, can lose the
commits since the last checkpoint. The database is not corrupted by it, and a crash or a kill
of the service alone loses nothing, since what was written is in the operating system's
hands. For the factory such a loss is the last few seconds of job events and records: a job
running at that moment is counted as interrupted at the next start in any case, and the audit
log's hash chain stays whole, ending at the last entry that reached the disk (an export taken
earlier holds entries the database may then lack). A connection the pool opens later, after
one was closed on an error, is at FULL again until the service restarts; that is slower,
never less safe.

### The order of the service's writes

SQLite lets one connection write at a time. A transaction (`db.transaction`) begins with
`BEGIN IMMEDIATE`, so it holds the write lock from its start to its end, across every
`await` in its callback. The libsql client runs each statement synchronously, so a write
that SQLite makes wait for the lock blocks the whole process: the transaction holding the
lock cannot go on meanwhile, and the write used to fail with `SQLITE_BUSY` once the busy
timeout (5 seconds) ran out. A drain started from the dashboard while the factory polled
lost a trigger that way.

So the writes of one process take turns before they reach SQLite, in `WriteQueue`
(`db/write-queue.ts`, pure), which `openDatabase` puts between Drizzle and the client:

- A transaction takes a turn when it is opened and holds it until it has committed or
  rolled back. `db.transaction` is wrapped to do so; a transaction opened inside another's
  callback with `tx.transaction` is a savepoint of that one and takes no turn of its own.
- A plain write takes a turn for its one statement or batch: every `execute` or `batch` of
  the client that does not only read (a statement that only reads begins with `SELECT` or
  `PRAGMA`; anything else, a common table expression included, is taken for a write), and
  every `migrate` and `executeMultiple`. The transaction's own statements go to the
  transaction, not through the queue.
- A write that comes while another holds the turn waits, without blocking the process,
  and the turns go in the order the writes came. A transaction in progress makes other
  writes slower, never failed.
- Reads take no turn: in WAL mode a reader never waits for a writer, and sees what was
  committed when it began.
- A write made from inside a transaction's callback on the database instead of on the
  transaction would wait for the transaction, which waits for it. The queue knows which
  transaction a write is made from (an `AsyncLocalStorage` scope) and refuses such a write
  at once with `WriteDeadlockError`, as it does a `db.transaction` opened inside another's
  callback. Work started inside a callback that writes after the transaction has ended
  waits its turn like any other write.

A transaction is still kept short, and awaits nothing but its own statements: every other
write in the process waits as long as it lasts. Another process (the admin command, the
reference suite's) is not in this queue; between processes the busy timeout still applies.
`db/client.integration.test.ts` holds a transaction open while a plain write is made and
checks that the write waits and then succeeds, that a read does not wait, that writes
queued behind a transaction go in after it, also after one that fails, and that a write
that would wait for its own transaction is refused.

### Configuration and operational state

Two key and value tables, one value per key, kept apart on purpose:

- **`settings`** is the whole factory's configuration: the organization and dashboard
  addresses, the factory's own level of the scoped settings (below), its guidance, the
  branding's name, colour and signature, the time zone, the retention periods, the
  credential choices and the audit export folder. `SettingsRepository`
  (`db/settings.ts`) reads and writes it, and every read of the settings
  (`getOverrides(null)`, `effective`, `jobSettings`) loads the whole table, which is why
  nothing else is kept in it.
- **`operational_state`** is what the factory records about its own running:
  `queue-paused`, `retention/last-run`, `audit/export-state`, `audit/verification`,
  one `expiry-notice/<credential>` per credential whose coming expiry was mentioned in chat,
  and the [list of Claude models](#the-list-of-claude-models), `claude-models/list` and
  `claude-models/last-refresh`. `OperationalState` (`db/operational-state.ts`) reads and
  writes the first three kinds; `AuditStore` (`audit/store.ts`) the audit export's two;
  `ClaudeModels` (`agent/claude-models.ts`) the two of the list.

Migration `0023_demonic_proudstar` creates `operational_state` and, in the same migration
(added by hand after the generated statement), copies those rows out of `settings` with
their values and times and deletes them there, so an upgrade keeps a held queue held and
loses no record. `db/operational-state.integration.test.ts` migrates a database to the
version before, seeds the rows as that version stored them, with the keys written out by
hand, opens it and checks every row and every reader.

### A change and its audit entry

Every change to the configuration made from the dashboard is written in one transaction
with its audit entry: both are committed, or, when either fails, neither is, and the route
answers 500 with the setting as it was. Before, the change was written first and the entry
after it, so a failed entry answered 500 for a change that had been made and was not in
the log.

`SettingsRepository.transaction(work)` opens the transaction and hands `work` a repository
bound to it and the transaction itself; the route makes its change with the first and
passes the second to `AuditLog.record(entry, tx)`, which appends the entry exactly as
always, through `appendAuditEntry`, inside the transaction. libsql begins it with `BEGIN
IMMEDIATE`, so it holds the write lock from the start: the entry's first try at its place
in the hash chain always succeeds, and nothing else can append between the change and its
entry. What the audit detail says it changed "from" is read inside the same transaction.
Nothing but the transaction's own statements is awaited in it, as `openDatabase` asks.

The routes: `POST /api/settings/overrides` (every level, with one entry per setting for
the whole factory), `/api/settings/projects`, `/api/settings/repos` (its switch, commands
and guidance, which are now one change), `/api/settings/guidance`, `/api/settings/time-zone`,
`/api/settings/organization`, `/api/settings/branding`, `/branding/logo`,
`/branding/dark-logo`, the two logos' `/remove` and `/branding/reset`, `POST /api/retention`, `/api/credentials/claude-choice` and
`/api/credentials/azure-devops-choice`, `POST /api/queue/pause` and `POST /api/drain`
(operational state, but a change with an entry all the same). The admin command's `set-retention` and
`set-audit-export` do the same. Not covered: a credential's or a webhook address's value,
which the credential store writes and which is not a setting; applying the retention policy
and an export, which are long runs that record what they did as they go; and the admin
command's other settings commands, which write no audit entry. `api/settings-transactions.integration.test.ts`
runs every route above twice, once writing both, once with the database refusing audit
entries (a trigger, so the real writer runs) and finding the setting unchanged, the log
unchanged and the chain whole.

### The scoped settings: one mechanism for every level

The settings in [settings.md](settings.md) can be set at three levels: the whole factory, a
project, a repo. They are one mechanism, the same at every level:

- **The registry.** The simple settings (switches, choices, amounts and lists) are declared once,
  in `packages/shared/src/settings-registry.ts`, one entry each in `SIMPLE_SETTINGS`: its
  kind and zod schema, default, label and help in the editor, the key it is stored under,
  its name in the admin command and the help lines there, its audit action with the target
  and detail of an entry, the position of a switch that asks for the password again, and
  what the admin command says once it is changed. Everything below follows from the
  entries for them: the types (`SimpleValues`, from the schemas), the defaults, inheritance,
  the parser and its refusals, the rows they are stored in, the route's password rule and
  audit entries, the admin command's commands and help, the editor's rows, the tests run
  over every entry, and the list in [settings.md](settings.md), written by
  `npm run settings:docs` (`settings-reference.ts`) and checked by `npm run lint`. A list
  (the hosts the agent's sandbox lets through) is stored as a JSON array and tidied by its
  schema: each entry trimmed and in lower case, each once. An entry marked `factoryOnly`
  (agents on a machine with no sandbox) is a setting of the machine the factory runs on:
  the parser refuses it for a project or a repo, a row of it stored there is not read, the
  editor shows it for the whole factory only, and a project and a repo always have the
  factory's value. Who may start jobs, the models and the events are each more than one
  value, and stay written out by hand beside them.
- **The shapes** are in `packages/shared/src/scopes.ts`. `ScopeValues` is what is in force
  at a level, every setting with a value. `ScopeOverrides` is what one level sets; a key
  that is absent is inherited. `ScopeOverridesPatch` is a change to a project or a repo,
  where a key may be `"inherit"` to remove what it sets. A change to the whole factory is a
  `ScopeOverrides`: values only, since the factory has nothing above it.
- **The defaults** are written down once, `builtInDefaults()`. The whole factory is the top
  level: its values are what it sets applied to the defaults. So the same `applyOverrides`
  runs once per level, from the top, built-in defaults, then the factory, then the project,
  then the repo; `valuesAt([factory, project, repo])` in `apps/server/src/db/job-settings.ts`
  does exactly that. The dashboard runs the same `applyOverrides` to show what a level
  inherits.
- **Reading a change.** `parseOverridesPatch` (a project or a repo) and `parseFactoryPatch`
  (the whole factory), in `apps/server/src/api/scoped-settings.ts`, take the same keys and
  the same values, and the second refuses `"inherit"`. The dashboard's route and the admin
  command both use them.
- **Storage did not move.** Each level is key and value rows under the same keys
  (`stored` in a simple setting's registry entry, `STORED_KEYS` in
  `apps/server/src/db/stored-settings.ts` for who may start jobs): the whole factory's in the
  `settings` table, where they have always been (`plan-approval`, `pr-reviewer`,
  `max-cost-per-job-usd`, `model/<stage>`, `notify/<event>` and the rest), and a project's
  or a repo's in `setting_overrides`. The factory's list of people is the one exception,
  in its own table, `allowed_users`. The factory stores no row for no limit or the default
  model, as before; a project or a repo stores `none` for them, since no row there means
  "inherit". An upgrade needs no migration: `db/overrides.integration.test.ts` seeds rows as
  the code before this stored them, at every level, and reads the same values in force, and
  `db/simple-settings.integration.test.ts` does the same for the simple settings with their
  keys written out by hand, so that a storage name changed in the registry fails it.
- **One repository method per direction.** `SettingsRepository.getOverrides(level)` and
  `setOverrides(level, change)` take a level, null for the whole factory;
  `factoryValues()` and `effective(level)` give what is in force, and `jobSettings(scope)`
  everything a job runs with ([A job's settings](#a-jobs-settings)). The per-setting getters
  and setters of the factory are gone. `allowUser`, `disallowUser` and `listAllowedUsers`
  stay, as the operations on the factory's list's own table, which `setOverrides` uses.
- **One route.** `POST /api/settings/overrides` changes any level, the whole factory when
  the body names no project. Which level a request is for, when it asks for the password,
  and what the audit log is told are pure functions in `api/scoped-settings.ts`. A change to
  the factory is recorded under each setting's old action name (`settings.plan-approval`,
  `settings.model`, `notifications.event`, …) with its old target and detail; a project's
  or a repo's under `settings.overrides`. The factory's old per-setting routes, kept for a
  while as aliases onto the same path, are removed; see [api.md](api.md#the-scoped-settings).
- **One editor.** The dashboard's `OverridesEditor` is shown for the whole factory too,
  with `scope` null: its rows offer only values. `GET /api/settings` gives the factory's
  values as one `factory` field, a `ScopeValues`, which the editor takes as it is.

### A job's settings

A job reads its settings once. When the worker considers a queued job, it calls
`settingsFor(job)`, which is `SettingsRepository.jobSettings`: six reads (every row of
`settings`, the factory's list of people, the project's and the repo's override rows, the
project's row and the repo's, and every repo's holdout folder) sent as one libsql batch, which SQLite runs as one read
transaction, so a change committed meanwhile is either wholly in it or not at all. The pure
`jobSettingsFrom` (`db/job-settings.ts`) turns the rows into a `JobSettings`: the values in
force at the repo (`valuesAt` over the three levels), the guidance of every level, the
repo's setup, verification and holdout commands, its holdout folder and every repo's, the
daily cap and the level whose jobs count toward it (`dailyCapFrom`), and the zone its day is counted in. The worker's `canRun`
decides on the cap from that read, and the job it claims is handed the same read
(`StageRunner.run(job, item, signal, settings)`), which it keeps to the end. A job passed
over (its cap was reached) is read again the next time it is considered.

From the job's settings, so a change made while it runs applies from the next job: the
daily cap that let it start and the day it is counted in; its cost limit and its model;
the guidance its agent is given; the setup, verification and holdout commands, and the
holdout folders its agent is kept out of; whether a plan's
tasks are created; the pull request's reviewer and whether it opens as a draft; whether a
plan waits for approval; whether an automatic review follows implement; and the lowest
severity a review posts (`reviewPostSeverity`). Neither the
worker nor the stage runner reads a setting itself. A job whose settings cannot be read is
not started: it stays queued, the error is logged, and it is tried again at the next look.

Read live, on purpose:

- **The queue's hold** (`hold`: the pause and the drain, read together in one statement by
  `OperationalState.queueHold`), before every job is taken while there is room for one. A
  pause or a drain stops new jobs at once and lets running ones finish; neither is ever part
  of a job's settings. See [Stopping and starting](#stopping-and-starting) for the drain.
- **Jobs at once** (`limit`), each time the worker decides whether to start another job;
  see [Jobs at once and the machine](#jobs-at-once-and-the-machine).
- **Cancelling**, which is a signal to the running job, not a setting.
- **The credentials and the choice between them**: the Azure DevOps credential is read
  for every request and git command and the Claude one when the agent starts, so a
  replaced token or a changed choice applies at once, without a restart, to everything.
- **The factory's name, its signature and the dashboard's address**, read where each
  comment or link is written, as [The deployment's name and signature in what the factory
  writes](#the-deployments-name-and-signature-in-what-the-factory-writes) says.
- **Notifications**: which events go out, and where, are read when the job has finished
  and its notice is sent, like the webhook addresses, which are credentials, the Slack app
  channels and the bot token, and the dashboard's and the organization's addresses the
  links are built from.
- **What happens between jobs**: whether the pull request watcher queues an address job
  after a vote (`autoAddress`), who may start a job (intake and the watcher), which
  projects and repos are switched on (the poller and intake).

`factory.e2e.test.ts` runs one implement job against the fake Azure DevOps through a
database handle that records every statement (`recordingDatabase` in `db/testing.ts`) and
counts the reads of the settings and operational tables: 33, of which the job's own
settings are the one batch of five, and the rest the live reads above (14 of them the
Azure DevOps credential choice, one per request and git command, and 2 of them Jobs at once,
one row at each look at the queue). It was 52 when each setting was read
where it was used, among them 14 reads of the override rows.

### The factory's days

The [factory's time zone](dashboard.md#time-zone) is set for the whole factory only, so it
is not one of the scoped settings: like the branding's name, it is one row of the `settings`
table, `time-zone`, holding an IANA name, with no migration. No row means none is set, and
days are counted in UTC. `SettingsRepository.getTimeZone()` reads it (a stored name the
server no longer knows reads as none) and `dayZone()` gives the zone in force.

Every day is found by the pure functions in `packages/shared/src/time-zone.ts`, which the
server and the dashboard share, using `Intl.DateTimeFormat` alone:

- `parseTimeZone` checks a name and gives it the case of its IANA name; the route, the
  admin command and the dashboard's card all use it. `Intl` in Node and Chrome gives a few
  zones' old names for their current ones (`Asia/Calcutta` for `Asia/Kolkata`); a short
  table, `CURRENT_NAMES`, puts those back, so the factory stores and lists the current name.
- `startOfDate(date, zone)` is the first instant of a `YYYY-MM-DD` date in a zone. A day is
  never found by adding 24 hours: across a change to or from summer time it lasts 23 or 25
  hours (23½ or 24½ on Lord Howe Island). It takes midnight less the zone's offset there, and
  checks that this instant has the date and the second before it has not. Where the clocks
  went forward over midnight (Havana and Beirut, where 23:59:59 is followed by 01:00), or
  where midnight happens twice, it searches, to the second, for the first instant with the
  date. It was checked against every zone `Intl` knows for every day of 2024 to 2027.
- `startOfDay(at, zone)` is the start of the day containing an instant; `daysUpTo(at, n,
  zone)` the `n` days ending with it, each with its own start; `dayContaining` the day an
  instant falls in among them.

The edges read the zone and call them: `GET /api/overview` (today's counts), `GET
/api/health` (today's spend), the worker's `canRun` in `factory.ts` (the daily cost cap,
from the job's settings read when it is considered, so that a change applies to the next
job; see [A job's settings](#a-jobs-settings)), `GET /api/analytics` (its days), and
the days of the jobs export and the audit filter (`dayToTime` in `api/export.ts`). SQLite
knows no time zone, so Analytics no longer groups by day in SQL: `JobRepository.statistics`
gives the totals and breakdowns, `finishedSince` the jobs with their finish times, and
`analyticsByDay` in `api/views.ts` puts each in its day.

Not counted in the zone: the retention periods and a credential's warning, which are
lengths of time, not calendar days; the day a credential's coming expiry was last mentioned
in chat, which only keeps that to once a day; the time in a usage-limit comment
("14:05 UTC"), read by people in any zone; and the expiry date given for a credential, taken
as the end of that day in UTC.

### What is kept, and for how long

| Table | Holds | Removed by |
|---|---|---|
| `jobs` | One agent run each, with cost and outcome; the settings it ran with (`settings`, written by the worker as it starts the job), the comment posted as its result (`result_comment`), the SHA-256 of what its agent was told (`instructions_sha256`, `task_sha256`, written by the agent runner as the run starts), and the run of the reference suite it is part of (`reference_run_id`, see [The reference suite's runs and jobs](#the-reference-suites-runs-and-jobs)) | The retention policy, when a period is set for job records, unless a retention hold is on for its repo, or it is a job of the run of the reference suite that holds the validated versions |
| `job_texts` | Each text an agent was told, once, by the SHA-256 of its UTF-8 bytes: a stage's instructions with its guidance, and each task message. `last_used_at` is when a job was last given it | The retention policy, with the last job that refers to it: a run that removes jobs then removes the texts no job refers to and none was given since the cut-off |
| `job_events` | Every message and tool call of a job's transcript, and the summaries of its agent's thinking; by far the largest table | With its job (`ON DELETE CASCADE`), or by the retention policy's period for transcripts, which then sets `jobs.transcript_removed_at` and keeps a job's `sources` events ([The plan's sources](#the-plans-sources)); never while a retention hold is on for the job's repo |
| `webhook_deliveries` | Notifications received from Azure DevOps; the webhook route writes and reads them through `WebhookDeliveries` (`db/webhook-deliveries.ts`) | `WebhookDeliveries` keeps only the newest 500 or so; the retention policy can remove them by age as well |
| `audit_log` | What people and the factory did, each entry chained to the one before by a hash | The retention policy only, from the old end, recording that it did |
| `reference_runs`, `reference_run_items` | Every run of the reference suite with its report, and the work items each run created | Never. The retention policy does not know the tables |
| `slack_channels`, `slack_threads`, `slack_messages` | Which levels post to a Slack app channel and which; the thread each work item has in each channel; every message posted there about a work item, by its channel and `ts`. See [Chat messages and Slack threads](#chat-messages-and-slack-threads) | A level's channel is replaced in place. The rest follow the period for job records (`slackCutoffs` in `policy.ts`): a job's messages are removed with the job, a message with no job (or whose job is no longer recorded) once it was posted before the cut-off, and a thread once nothing has been posted in it since the cut-off. Not counted in a run's figures, like `job_texts`; a hold keeps a job's messages with the job |
| `factory_pull_requests` | Every pull request the factory opened: one row each, with its work item, branch, last known status and the votes last seen. See [The factory's pull requests](#the-factorys-pull-requests) | Never. The retention policy does not know the table: the record must outlive the jobs it came from |
| `slack_plan_approvals` | Every plan approved from Slack: the Plan, the revision the message showed and the revision the factory's move to Approved made, who pressed (Slack team, user, name and email) and when. See [Buttons on Slack messages](#buttons-on-slack-messages) | Never, like `factory_pull_requests`: implement's gate reads it for as long as the Plan stays Approved |
| `feature_runs` | One row for each Feature the factory takes from its tags: the Feature, the run's repo, the phase last asked for, the run's state, who started it, its child stories and bugs as last read, the jobs of the phase it is in (`phase_jobs`), its approved Plan (`approved_plan`), its Feature branch and when the remote first had it (`branch`, `branch_seen_at`), its parked stories, the bugs it had triaged, the stories added after its Plan was approved, and its pull request into the default branch with `factory:auto`'s rounds on it. See [The run's record](#the-runs-record) and [A job's Feature branch](#a-jobs-feature-branch) | Never, like `factory_pull_requests`: the run is carried on by each later tag on its Feature |
| `feature_proposals` | What a Feature run's refine proposed for a story: the new Description and Acceptance Criteria as Markdown, the story's revision they were written against, the job that proposed them, and what became of the proposal (pending, applied, skipped with why, or withdrawn by a later refine). One row for each story of a run. See [Refine on a Feature](#refine-on-a-feature) | A later refine of the same run replaces a story's row. Otherwise never: the policy does not know the table |
| `feature_run_stories` | Where each story and bug of a Feature run's implement stands: its step, the job it waits on, its rounds and retries, its plan, its pull request into the Feature branch, what its last review found, why it is stuck, and when it was merged. See [Implement on a Feature](#implement-on-a-feature) | Never, like `feature_runs`: a run resumes from it |
| `sessions`, `settings`, `operational_state`, credentials, users | Small, and replaced in place. `settings` is configuration; `operational_state` what the factory records about its own running (see [Configuration and operational state](#configuration-and-operational-state)) | Not by the policy |
| `branding_logo` | The deployment's own logos, if it has them: at most two rows of up to 256 KB each, `id` 1 for the logo and `id` 2 for the logo for dark mode. The name, the accent colour and the comment signature are rows in `settings`. It has a table of its own because several readers of `settings` load every row | Replaced by a new logo; deleted by Remove or by Reset on the Branding card |

The policy is in `apps/server/src/retention`:

- `policy.ts` holds the decisions, with no I/O: whether a period is valid, the cut-off time
  for each kind, which leftover workspaces may go, and what the admin command prints. The
  minimum periods are in `packages/shared/src/retention.ts`, shared with the dashboard.
- `runner.ts` removes. It uses no transaction: each statement removes at most 500 rows and
  the run yields between statements, so the database is never held for long and a run
  that is stopped half way leaves less to do next time. A transcript goes before its job,
  in batches, so the cascade never has thousands of rows to remove in one statement. A job
  is marked (`transcript_removed_at`) before its transcript rows go.
- **Retention holds.** When a run starts it resolves the `retentionHold` setting for every
  repo that has jobs (`SettingsRepository.effective`, the same inheritance as every scoped
  setting) and adds "not one of these repos" to every condition that picks jobs or
  transcripts to remove, so a held job is never touched; `heldRepos` in `policy.ts` picks
  them. It counts the jobs a hold keeps back (past either period) before it removes
  anything, stores the count with the run (`operational_state`, `retention/last-run`:
  `heldByHolds`) and puts it in the run's audit entry when there is one. A hold changed
  during a run applies from the next run. `preview` and `heldByHolds` count the same way
  and change nothing.
- **The validated run.** When a run starts it reads every row of `reference_runs`, and
  `validatedRunId` in `policy.ts` picks the run that holds the validated versions: the last
  one that passed, by `finished_at`, the later ID between two that finished together, as
  `ReferenceRuns.lastPassed` picks it for the Validation card. Every condition that picks
  jobs or transcripts to remove gets "`reference_run_id` is not that run" beside the holds'
  condition, so its jobs keep their transcripts and the texts their agents were told. They
  are not counted in `heldByHolds`. A later run that passes takes its place from the next
  run of the policy.
- **Stored texts.** After removing jobs, a run removes, in batches, the `job_texts` rows no
  job refers to whose `last_used_at` is before the job cut-off. A text a starting job has
  just stored or reused is newer than that, so it is never caught between being stored and
  the job's reference to it.
- `schedule.ts` runs it two minutes after start-up and then daily. `index.ts` starts the
  schedule for the service itself, beside the HTTP app and not inside the factory, so it
  runs when the factory cannot start; the timers are cleared, and a run under way is
  stopped at its next batch, on shutdown.

Audit entries are removed only as a prefix of the log by ID: everything before the first
entry young enough to keep. An old entry that sits after a newer one (the clock was set
back) waits for it. The entry that records a removal (`retention.audit`) carries the count,
the first and last ID removed, the time they covered and the hash of the last entry
removed, and is written before the first row is deleted. While an audit export folder is
set, the prefix ends at the last exported entry at the latest.

Deleting rows frees pages inside the file but does not shrink it; nothing runs `VACUUM`
automatically. [Backups and disk space](admin-command.md#backups-and-disk-space) says how
an administrator reclaims the space.

## The record of a change

The complete record of one work item, or of one pull request the factory opened, as one
JSON file. `records/record.ts` puts it together with no I/O (`assembleRecord`), checks it
for credentials (`credentialProblem`) and names it (`recordFileName`); `records/export.ts`
reads what it is made of, decrypts the stored credentials for the check, and hashes the
bytes; `api/records.ts` (`POST /api/records/export`) and the admin command's
`export-record` (`records/command.ts`) give the file and write the audit entry
(`export.record`: the subject as its target, and `file`, `sha256`, `bytes` and `jobs` in its
detail). The role rule makes the route an operator's (`packages/shared/src/roles.ts`).

**What goes in.** For a work item, every job of the project and work item. For a pull
request, the jobs of its work item in its repo that record it as their pull request, and
those of a stage that acts on the factory's pull request (review, fix, address, test) that
record none, as a job that failed does not, queued between its opening and its settling
(`jobsOfPullRequest`). The audit entries are those whose target is the subject (`Project#42`,
`Project/Repo!7`), one of the work item's pull requests, or one of its jobs; whose detail
names one of its jobs (`job`, `newJob`); or, for a work item, whose detail names the work
item (`workItemId`, with its `project` or a target in that project) (`auditAbout`).

**Where each part comes from.** What the agent was told is stored when the agent run
starts (`AgentRunner.run` calls `JobRepository.recordInstructions` before the SDK is asked
anything): the `systemPrompt.append` it is given, which is the stage's prompt, with the
safety impact instructions when the repo is safety-critical (`withSafetyImpact`), a test
job's instructions for independent checking when that is on (`withIndependentTest`), and the
guidance of every level (`withGuidance`), and the task message (`taskMessage` over
`renderTask`). The settings are stored by the worker as it starts the job, exactly the
`JobSettings` the job runs with. The posted comment is stored by the worker once it has
been posted, as the job wrote it, with the link to the job and before the deployment's
signature line, which the work item gateway adds. The Claude Code version is not a column:
it is in the job's `init` event, which the agent runner writes from the SDK's first
message (`claude_code_version`), so it is known while the transcript is kept. The factory's
own version and commit are read from `sigil-factory-package.json`, which the install
package carries (`scripts/package.mjs`); a checkout has only the version, from
`package.json`, and no commit.

**The credential check.** The record's text is searched for the value of every stored
credential, as it is and as JSON escapes it. For the service principal it is the client
secret, or the private key and each of its lines of 32 characters or more; its tenant and
client IDs may be shown. A value found refuses the export, naming the credential; so does a
credential that cannot be read (another master key, or none configured), since the check
cannot be made for it. Nothing is written or recorded then.

**The hash.** The SHA-256 of the file's UTF-8 bytes. The file name is
`sigil-factory-record-<project>-work-item-<id>-<hash>.json` or
`sigil-factory-record-<project>-<repo>-pull-request-<id>-<hash>.json`, with the names in
lower-case letters, digits and dashes and the first 12 characters of the hash. The route
answers with the file as `content`, beside `fileName`, `sha256` and `bytes`, and sends the
hash in `x-sigil-record-sha256`; the dashboard saves `content` as it came.

### The format, version 1

JSON, indented by two spaces, ending with a line break. Times are ISO 8601 in UTC. A field
is never left out: what is not known is `null`. `format` is raised when a field is renamed,
removed or changes its meaning, not when one is added.

| Field | What it holds |
|---|---|
| `format` | `1` |
| `kind` | `work-item` or `pull-request` |
| `subject` | `project` and `workItemId`; for a pull request `project`, `repo`, `pullRequestId`, and from the factory's record of it `workItemId`, `branch`, `openedAt`, `status` and `settledAt` |
| `exported` | `at`, and `by`: the dashboard user, or `admin-command` |
| `factory` | `name` (`Sigil Factory`), `version`, and `commit`, null in a checkout |
| `notes` | Plain sentences about what the record does not hold: jobs from before the factory kept what their agent was told, and transcripts the retention policy removed |
| `jobs` | Every job, oldest first by when it was queued; each as below |
| `texts` | Every text an agent was told, once, keyed by its SHA-256 |
| `audit` | The audit entries about the subject, oldest first: `id`, `at`, `actor`, `action`, `target`, `detail`, and `hash`, the entry's own hash in the [chain](#the-audit-logs-hash-chain) |
| `azureDevOps` | What was read from Azure DevOps when the record was exported: `{ read: true, at, plans, pullRequests }`, or `{ read: false, why }`. Each plan is a child of the work item of the project's plan type, or a Task tagged `factory:plan-item`: `id`, `type`, `title`, `state`, `url`, `revisions` (each `rev`, `at`, `by`, `state` as `{ from, to }` or null, and `edited`, whether the Description or Title changed) and `approvals` (each move to Approved: `rev`, `at`, `by`). Each pull request: `project`, `repo`, `pullRequestId`, `status`, `reviewers` (`name`, `uniqueName`, `vote`) and `closed` (`by`, `at`, or null). Anything that cannot be read makes the whole read fail, and `why` says what |

Each job:

| Field | What it holds |
|---|---|
| `id`, `stage`, `status` | As the job stores them |
| `trigger` | `how`: `tag` (a trigger tag; `by` is who added it), `dashboard` (started from the dashboard; `by` is the user), `slack` (started from a button in Slack, Advance, or Approve for the implement it started; `by` is the email the person was matched by), `retry` (retried from the dashboard, `by` the user, or from Slack, `by` the email followed by ` (Slack)`), `automatic-review` (queued by the factory after implement; `by` is null) or `vote` (an address job a "Waiting for author" vote queued; `by` names the voters). Also `tag`, the trigger tag the job stands for, `triggeredBy` as stored, `automatic`, and `at`, when it was triggered |
| `queuedAt`, `startedAt`, `finishedAt` | When it was queued, last started and finished |
| `workItem` | `project`, `id`, and `title` and `type` (such as `User Story` or `Bug`) when it was queued; `type` is null for a job queued before types were kept |
| `repo`, `commit`, `branch`, `pullRequestId` | The repo, the commit the workspace was checked out at, and the branch and pull request it opened or updated |
| `model`, `claudeCodeVersion`, `promptVersion` | The model the agent ran on, the Claude Code version from its last `init` event (null once the transcript is removed), and the version of the stage's prompt with its guidance |
| `settings` | The `JobSettings` the job ran with (`values`, `guidance`, `setupCommands`, `verifyCommands`, `dailyCap`, `dayZone`); null for a job from before |
| `commands` | `setup` and `verification`: the repo's commands from those settings; null for a job from before. What they did is in `postedResult` (the verification note) or in `outcome.error` (a setup or verification failure) |
| `told` | `{ kept: true, instructions, task }`, each the SHA-256 of a text in `texts` (`instructions` null when there were none), or `{ kept: false, why }`: the job has not started, its agent never started, or it ran before the factory kept them. Nothing is rebuilt |
| `postedResult` | The comment posted on the work item as the job's result, before the signature line: its summary, which carries the watched-paths note, the verification note and, for a review, its findings; null when none was posted |
| `outcome` | `error`, `attempts` (put back after a usage limit), `interruptions`, and `rerun` (`feedbackComments`, `previousJobId`) or null |
| `usage` | `costUsd`, `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens`, `numTurns`, `durationMs` |
| `transcript` | `removedAt`, when the retention policy removed it, or null; and `events`, each `seq`, `type`, `at` and `payload` as stored, the Claude credential already taken out by the agent runner |

A trimmed example:

```json
{
  "format": 1,
  "kind": "work-item",
  "subject": { "project": "Contoso Labs", "workItemId": 42 },
  "exported": { "at": "2026-11-26T10:00:00.000Z", "by": "olga" },
  "factory": { "name": "Sigil Factory", "version": "0.1.0", "commit": "789e452..." },
  "notes": [],
  "jobs": [
    {
      "id": "5b0c...",
      "stage": "implement",
      "status": "succeeded",
      "trigger": { "how": "tag", "by": "ana@example.com", "tag": "factory:implement", "triggeredBy": "ana@example.com", "automatic": false, "at": "2026-11-25T09:00:00.000Z" },
      "queuedAt": "2026-11-25T09:00:02.000Z",
      "startedAt": "2026-11-25T09:00:05.000Z",
      "finishedAt": "2026-11-25T09:12:40.000Z",
      "workItem": { "project": "Contoso Labs", "id": 42, "title": "Add export", "type": "User Story" },
      "repo": "Contoso Web",
      "commit": "0123abcd...",
      "branch": "factory/wi-42",
      "pullRequestId": 7,
      "model": "claude-opus-5-5",
      "claudeCodeVersion": "2.1.330",
      "promptVersion": "3f9a41c2e0b7+1c2d3e4f",
      "settings": { "values": { "maxCostPerJobUsd": 5, "...": "..." }, "guidance": { "...": "..." }, "setupCommands": ["npm ci"], "verifyCommands": ["npm test"], "dailyCap": null, "dayZone": "UTC" },
      "commands": { "setup": ["npm ci"], "verification": ["npm test"] },
      "told": { "kept": true, "instructions": "9c1e...", "task": "a47b..." },
      "postedResult": "## Implementation\n\n... Verification passed: `npm test`. ...",
      "outcome": { "error": null, "attempts": 0, "interruptions": 0, "rerun": null },
      "usage": { "costUsd": 1.42, "inputTokens": 1200, "outputTokens": 340, "cacheReadTokens": 9000, "cacheWriteTokens": 500, "numTurns": 23, "durationMs": 755000 },
      "transcript": { "removedAt": null, "events": [{ "seq": 1, "type": "init", "at": "2026-11-25T09:00:30.000Z", "payload": { "claudeCodeVersion": "2.1.330", "...": "..." } }] }
    }
  ],
  "texts": { "9c1e...": "You are the implement stage of Sigil Factory. ...", "a47b...": "Work item 42 in the project \"Contoso Labs\" is ready for the implement stage. ..." },
  "audit": [{ "id": 812, "at": "2026-11-25T09:12:41.000Z", "actor": "factory", "action": "factory.comment", "target": "Contoso Labs#42", "detail": { "characters": 2210 }, "hash": "e3b0..." }]
}
```

## The reference suite

`reference-suite` in the admin command ([how to run it](admin-command.md#the-reference-suite))
runs a few work items with known good outcomes through the running factory and judges what
comes out. It works the way a person does, through Azure DevOps and the factory's own
paths, and reads the factory's database for what happened; it never calls into the running
service.

**From the dashboard** the same suite runs inside the service (`reference/runner.ts`, routes
in `api/reference-suite.ts`). Both are set up by `setUpSuite` (`reference/setup.ts`): the
factory's own Azure DevOps credential, a work folder of the suite's own under the system's
temporary folder, removed after the run, and who ran it and who the audit log records
(`ranBy`, `actor`: the admin command's `admin-command` and the person at the terminal; the
dashboard user for both from the dashboard). The differences from the command:

- The report is kept with the run in `reference_runs` and no file is written (`out` is null);
  its SHA-256 is still that of the JSON file the command would have written.
- The repo must be switched on already (`dashboardProblems` in `reference/plan.ts`), where
  the command switches it on, so a repo kept off, such as the factory's own, cannot be run in
  from the dashboard. The dashboard offers only repos switched on in projects switched on.
- The factory counts as running when this service's poller and worker have started, in
  place of the command's request to the service's `/healthz`.
- One run at a time: the runner holds the run it started, and refuses a start while a run is
  going here or a run with no report has a job queued or running or has done something in
  the last 20 minutes (`runningRuns` marks the others `stopped`; `STOPPED_RUN_MINUTES`).
  The check is made again after the plan, with no wait between it and the start.
- Cancel aborts the run's signal. The suite's sleeps end at once (`abortableSleep`); a case
  waiting on its jobs stops, cancels the jobs of its work item that are queued or running
  (as the Jobs screen's Cancel does, each recorded as `job.cancel` under the user who started
  the run), and the cases after it are not attempted; then the run judges, cleans up and
  records itself as any run does. The service's shutdown (`onClose`) cancels a run the same
  way and waits up to 20 seconds for it.
- What the suite prints is kept in memory, the latest 2,000 lines (`LIVE_LINES`), and the
  run ID read from its "Running, as run …" line; the last run stays shown until the service
  restarts.

**The cases** are data, in `reference/cases.ts`: each says the work item it creates (or the
earlier case whose work item it carries on with), the tags each step adds, the stages each
step waits for, and the checks of each stage. They are written against the fixture in
`apps/server/reference/fixture`, which ships with the factory, and `FIXTURE_VERSION` is the
version its `.sigil-reference` file holds; raise both with every change to the fixture.

| Case | Work item | Tags | Stages |
|---|---|---|---|
| `chain` | a story: add `remaining()` to `TaskList`, with tests | `factory:refine`, `factory:auto` | refine, plan, implement, review |
| `tests` | the same | `factory:test` | test |
| `address` | the same, after a reviewer's comment on its pull request, which the suite posts as a reviewer would | `factory:address` | address |
| `release-notes` | the same | `factory:release-notes` | release notes |
| `triage` | a Bug: `truncate()` returns one character too many, which it does | `factory:triage` | triage |

Fix is not covered: it starts from a failed pipeline run of the pull request, the fixture's
repo has no pipeline, and the suite could only make one fail by pushing a broken change
itself, which would test its own change and not the factory's. `casesProblems` holds the
cases to every stage being run by a case or listed as not covered, never both, and a unit
test runs it.

**The checks** are structural, and nothing an agent writes is compared word for word
(`reference/judge.ts`): the stage's job succeeded; it recorded a pull request; its comment
says the repo's verification passed before the push; the commits the step pushed touch the
expected files, read from git through the factory's workspaces; and the comment has the
sections its stage's prompt always asks for, as a heading or in bold. Implement's comment
carries only the summary of its report (`reportForWorkItem` in `stages/publish.ts`), so its
sections are judged on the agent's own report, read from the job's transcript (`answerOf` in
`records/record.ts`, a check with `in: 'answer'`). Refine's story has no acceptance criteria,
so it is checked for **Proposed acceptance criteria** alone: its description may stand. A summary the prompt
asks for first may instead be the comment's opening text, before the other sections: the
first live run found implement writing it that way, which is what a summary is for. The
review's **Verdict** is judged the same way, as a heading or as the opening text: the review
prompt asks for the verdict as its opening sentences, not under a heading, and a run on Debian
13 on 9 December 2026 failed a review with no findings for want of the heading (bug 755).
Triage's **Verdict** and **Likely cause** stay sections, as its prompt names them. The test
stage passes either by adding tests that pass verification, or by saying, in the factory's
own words, that the change was already covered: the second live run found implement had
already tested every acceptance criterion, and the test stage rightly added nothing. Where
plans are kept in work items, the plan stage's comment only links to the plan, so its
sections are judged on the Description of the work item's current plan (its child of the
plan type that is not Superseded, or the Task the factory fell back to), read when the case
ends; the check's detail names that work item. The first run after plans moved into work
items failed for want of this, on 27 November 2026 (run gzdar). A stage is judged by its last
job in the case.

**Waiting** is decided by `reference/waiting.ts` from the work item's tags, read first, and
the jobs the step's tags started: while a trigger or running tag is on the item, or a job is
queued or running, it waits; it is done when every stage it waits for has succeeded; it
stops on a stage that failed or was cancelled, on a trigger the factory took off without
starting a job (a refusal), on a chain that stopped early, or at the case's time limit.
Where plan approval holds the chain after plan, it adds `factory:implement`, once, as a
person approving the plan would.

**A run is recorded** in `reference_runs` (migration `0025`), once the report's two files
are written: who ran it, where, whether it passed, the SHA-256 of the JSON file, the
versions it ran with, and the report itself, which the next run compares itself with. The
row and the audit entry `reference-suite.run` (with the hash) are written in one
transaction. The retention policy does not know the table: runs are kept for good.

**Validated** means the last run that passed. A run passes when every case passed, apart
from a case the project's process cannot run (a Bug where there is none), which is reported
as not covered and does not fail it; a case that failed, or one not attempted because the
case it carries on from failed, fails the run. The versions a run records are the factory's
version and commit (`sigil-factory-package.json`; a checkout has no commit), the agent SDK's
version from its installed package, the Claude Code version the jobs' transcripts reported
(the one the SDK bundles when none did), and for each stage that ran the model its job
reported and its prompt version. The Health screen's Validation card (`GET /api/validation`,
`api/reference.ts`) compares them with the versions in force (`reference/in-force.ts`,
`reference/versions.ts`): the factory's commit, or its version where a commit cannot be read
on both sides; the agent SDK and the Claude Code it bundles; each stage's prompt; and each
stage's model at the whole factory and at every project and repo switched on, each named at
the level that chose it. A stage the run did not cover is listed as not validated.

### The reference suite's runs and jobs

The suite creates no jobs: it creates work items and tags them, and the factory's intake
creates the jobs, as for any work item. A job knows its run this way:

- **The run's ID** is made when the run starts (`runIdAt` of the start time in `suite.ts`:
  seconds since 2026 in base 36, such as `gywjx`), before anything is created. It names the
  report's files, the work items' titles, the row in `reference_runs` and every job.
  (`command.ts` names the suite's temporary git folder with its own `runIdAt`, which can be a
  second later; nothing reads that name.)
- **`reference_run_items`** (migration `0028`) holds `(run_id, project, repo, work_item_id,
  created_at)`, one row for each work item a run creates, with an index on `(project,
  work_item_id)`. The suite writes the row (`ReferenceRuns.addItem`) as soon as Azure DevOps
  has given the work item its ID, before it adds the first tag. A case that carries on from
  another acts on the same work item, which has its row already.
- **`jobs.reference_run_id`** (migration `0028`, nullable, indexed) is set by
  `JobRepository.create`, which every way of creating a job goes through: intake, the
  dashboard's actions and retries, the automatic review after implement, and the pull request
  watchers' fixes and address jobs. The insert takes it from `reference_run_items` for the
  job's project and work item in the same statement, so no path can leave it out. A job of
  any other work item gets null, and so does every job created before the migration: those
  stay ordinary jobs. `isReferenceSuiteJob` in the shared package is the one test of a
  suite's job.
- **The two processes.** The suite runs in the admin command, a process of its own, against
  the same database file as the service: both open it with `openDatabase`
  (`db/client.ts`) from the same `SIGIL_FACTORY_DATA_DIR`, in WAL mode, with the same busy
  timeout on every connection, so the command's insert into `reference_run_items` and the
  service's insert into `jobs` each wait for the other's write lock instead of failing. The
  row is committed before the tag goes on, so the job the tag starts always finds it.

A run with rows in `reference_run_items` and none in `reference_runs` is still going, or
stopped before it wrote its report; the Validation screen shows it as running
(`ReferenceRuns.unrecordedItems`), and as stopped once none of its jobs is queued or running
and nothing has happened in it for 20 minutes.

**The Validation screen's API** (`api/reference.ts`, views in `reference/history.ts`):
`GET /api/validation/runs` lists every run with its totals from its stored report, the run
that holds the validated versions marked, and the runs still going with their jobs;
`GET /api/validation/runs/<id>` gives one run's cases, stages and checks from its report,
with each case's jobs, found by the run's ID and, for a run from before jobs carried it, by
the case's work item; `GET /api/validation/runs/<id>/report` serves the report's JSON file.

**The report's bytes.** The admin command writes the JSON file as
`JSON.stringify(report, null, 2)` and a line break (`reportJson`), hashes those bytes, and
stores the report in `reference_runs.report`, a JSON text column, compactly. Read back and
written out the same way again (`storedReportJson`), it gives the same bytes: JSON keeps the
order of an object's keys, and a number or a string read and written again is written as it
was. The download serves those bytes and their SHA-256 in `x-sigil-report-sha256`, and the
run's page says, from the server's check (`reportMatches`), when they do not hash to the
recorded `report_sha256`; `suite.integration.test.ts` checks the bytes against the file the
suite wrote.

**Spend.** `JobRepository.statistics`, which the Jobs screen's "today" cards and Analytics
read, counts real work only; `referenceSuiteSince` counts the suite's jobs, which the
overview and Analytics give apart (`referenceSuiteSpendTodayUsd`, `referenceSuite` and each
day's `referenceSuiteCostUsd`). `costSince`, which the daily cost cap is held to, counts
every job: the cap is unchanged. The Jobs list leaves the suite's jobs out on the server
unless asked (`GET /api/jobs?suite=shown`, `JobFilter.referenceSuite`).

## The factory's pull requests

The factory acts in Azure DevOps under a person's token, so "who created this pull request"
cannot tell the factory's pull requests from that person's own, and the branch name
`factory/wi-<id>` is only a convention anyone can follow. The factory therefore keeps its
own record, and consults nothing else.

### The record

`factory_pull_requests` (`db/schema.ts`), read and written only through
`PullRequestRecords` (`db/pull-requests.ts`):

| Column | Holds |
|---|---|
| `project`, `repo`, `pull_request_id` | The key |
| `work_item_id`, `branch` | The work item the pull request is for, and its source branch |
| `opened_at` | When the factory recorded opening it |
| `status` | `active`, `completed` or `abandoned`, as last read |
| `checked_at`, `failures` | When the factory last tried to read it, and how many reads in a row failed |
| `settled_at` | When the factory finished with it; null while it is watched |
| `votes` | Each reviewer's vote as last seen, by identity, as JSON; null when nothing is remembered |

- **Written** by the stage runner when `ensureOpen` answers `created: true`, inside the
  same step as the push and the pull request, so a record that cannot be written fails the
  job. A pull request that `ensureOpen` found already open writes nothing. (`ensureOpen` was
  `ensureDraft` until a pull request could be opened ready for review: the request now
  carries `draft`, which is sent as `isDraft` when the pull request is created and is not
  looked at for one that exists.) A new row's
  `votes` is `{}`, not null: nobody can have voted yet, so the first vote counts as new.
- **Read** by the stage runner before a stage acts (`ownership.isRecorded`). Review, fix,
  address, test, release notes and implement all call `findOpen` for the branch and then
  ask the record about the pull request found; an unrecorded one ends the job with
  `notFactoryPullRequestError` (`stages/refusals.ts`) before a workspace is prepared.
- **The label** `sigil-factory` (`FACTORY_PULL_REQUEST_LABEL` in `orchestrator/tags.ts`) is added
  after the record is written, with `addLabel`, and its failure is logged. No code reads a
  pull request's labels.
- **An existing branch.** `WorkspaceManager.prepare` already says whether the branch was on
  the remote (`resumed`). For implement, a resumed branch with no open pull request of the
  factory's is pushed onto only when `ownership.madeBranch` says the factory's records
  account for it. `PullRequestRecords.madeBranch` answers that from three questions: a
  record with that branch (`hasBranch`), another job that stored the branch
  (`hasJobOnBranch`), or a push of the branch by the factory (`pushedBranch`). The third
  covers a job that pushed and then failed, which stores no branch. The refusal is
  `notFactoryBranchError`.
- **Where pushes are recorded.** The stage runner records every push that succeeds in
  `factory_pushes` (`project`, `repo`, `branch` as the key; the last `job_id`;
  `first_pushed_at`, `last_pushed_at`), through `ownership.recordPush`, straight after the
  push. Like `factory_pull_requests`, it is kept for good: the retention policy does not know it. A
  record that cannot be written is logged and the job carries on, since the push has
  happened. `pushedBranch` reads it first and, for pushes made before it existed
  (migration `0022`), falls back to the `factory.push` entries of the audit log, which
  every push still leaves. That fallback is for history only: the audit log can be pruned
  by the retention policy, the record cannot.

### The upgrade

Migration `0020` creates the table and, in a statement added to the generated file by
hand, fills it from `jobs`: one row for each `(project, repo, pull_request_id)` that any
job recorded, with the earliest such job's time as `opened_at`, `status` `active` and
`votes` null. Every backfilled pull request is therefore watched once: the first look
stores its real status, settles it if it is finished, and remembers the votes it finds
without acting on them. Jobs that retention removed before the upgrade leave no row.
Earlier versions stored a pull request number on review, fix and address jobs too, for
whatever open pull request was on the branch, so a pull request a person opened on a
`factory/wi-<id>` branch and the factory worked on before the upgrade is in the record.

### The watcher

`PullRequestWatcher` (`orchestrator/pull-request-watcher.ts`) is a second poll, beside the
one for tagged work items. `factory.ts` starts and stops it with the poller; its interval
is `pullRequestPollIntervalMs` in the factory's timings, one minute by default, and it
takes the clock as an argument. There is no webhook for pull requests.

Each poll takes the rows with no `settled_at`, oldest first, and for each:

1. skips it when its project or repo is switched off, forgetting its votes (`votes` back to
   null) so that nothing cast meanwhile is acted on later;
2. skips it when it is backing off (`dueForCheck`): after five failed reads in a row, one
   read an hour;
3. reads the pull request (`getState`: status, and each reviewer's vote);
4. asks `decideWatch` what to do, and finds out only what that asks for;
5. does it, and stores the look (`saveLook`).

A read that fails is one of two things, told apart by `isGone`
(`orchestrator/pull-request-watch.ts`):

- **Gone.** Azure DevOps answered 404: the error carries `status: 404`, as the client's
  `AdoHttpError` does. For the pull request (it, or its repo, was deleted) that is the read
  in step 3; for the work item (it was deleted) it is the read that asks whether the item
  is busy, in step 4. Either is handed to `decideWatch` as a fact (`state: null`, or
  `gone: 'work-item'`), and the decision is `gone`: the row is settled with the status and
  votes it had, nothing is tagged, queued or posted, one line is logged at info with which
  of the two is gone, and no later poll reads it. This matters most after the upgrade,
  whose backfill makes a row for every pull request on record, some of them for work items
  deleted long ago. A work item is read only when a decision needs it, so an open pull
  request with no new vote stays watched after its work item is deleted, until it is
  finished or voted on.
- **Anything else** (a network error, 401, 403, 5xx, a database error, a tag change that
  is refused): the failure is logged, counted on the row (`noteFailure`) and tried again,
  less often once it is backing off. A refused credential is deliberately not "gone": the
  thing may be there for the next token.

Neither stops the other pull requests of the poll.

### The decision

`decideWatch` (`orchestrator/pull-request-watch.ts`) is a pure function of what is known.
Facts beyond the record and the state are optional; when the decision turns on one that is
missing it answers `need` with its name, the watcher finds it out and asks again. So the
order of the questions, and which of them cost a request, is decided here and not in the
watcher.

| The pull request | And | Decision | Remembered votes |
|---|---|---|---|
| Does not exist (404) | | Gone: settled, nothing tagged | Unchanged |
| Any | Its work item was asked for and does not exist (404) | Gone: settled, nothing tagged | Unchanged |
| Completed or abandoned | The factory opened a newer one for the work item | Nothing; settled | As seen |
| Completed or abandoned | The item is busy | Nothing; looked at again next poll | Unchanged |
| Completed | Otherwise | Tag `factory:done`; settled | As seen |
| Abandoned | Otherwise | Tag `factory:abandoned`; settled | As seen |
| Active | No vote became "Waiting for author" since the last look, or nothing was remembered | Nothing | As seen |
| Active, a new waiting vote | Automatic address is off for the repo | Nothing | As seen |
| Active, a new waiting vote | None of the voters may start jobs | Note on the work item | As seen |
| Active, a new waiting vote | The item is busy | Nothing | As seen, but the allowed voters' votes as they were, so they are new again |
| Active, a new waiting vote | No open thread on the pull request | Note on the work item | As seen |
| Active, a new waiting vote | Otherwise | Queue an address job | As seen |

- "Busy" is a queued or running job for the work item (`JobRepository.hasActiveJob`), or a
  running tag among its tags (`isRunning` in `orchestrator/transitions.ts`: any stage's, or
  the old `factory:running`). The work item is read for this, and its revision then
  guards the tag change: `setTags` at that revision, and on a `RevisionConflictError` the
  look is stored with the votes unchanged and the next poll decides again.
- "May start jobs" is `SettingsRepository.isAllowedUserFor`, the function intake calls for
  whoever added a tag, asked with the reviewer's sign-in name (`uniqueName`) and the pull
  request's project and repo. A reviewer with no sign-in name is not allowed.
- A vote is new when the reviewer's remembered vote is not -5 and the vote read is. Votes
  are remembered on every look, whatever the setting, which is what makes "once per vote"
  and "only a change seen while watching" hold without a separate list of votes acted on.
- A final tag is `tagsOnPullRequestFinished` (`orchestrator/transitions.ts`): every status
  tag out, the final one in, everything else untouched. `factory:done` and
  `factory:abandoned` are in `STATUS_TAGS`, so `tagsOnClaim` clears them like the others.
- When a stage for which `keepsFinalTag` holds (review, fix, address, test, release notes)
  succeeds, the worker asks `finalTagFor`, which the factory answers from the status of the
  newest record for the work item (`PullRequestRecords.latestStatusForWorkItem`, through
  `finalTagAfter`). `tagsOnSuccess` then sets that tag again instead of
  `factory:awaiting-review`, and the job's `FinishedAfter` says nobody is awaited. The status
  is the one the watcher last saved, so a pull request finished since its last look still
  reads as active, and the watcher gives the final tag a minute later. A failed read counts as
  none and is logged.
- The address job is `automaticAddressJob`: stage `address`, `automatic` true,
  `triggerTag` `factory:address`, and the voters' names in `triggeredBy`. The item is
  claimed with `tagsOnClaim` first, as intake does; if the job then cannot be created the
  tags are put back and the vote stays new. The worker treats it as any address job.
- The job is created through `auditedJobs`, which records `factory.auto-address` with the
  job and the voter; tags and comments go through the audited work item gateway as always.

### Conflicts with the target branch

Where a look at an open pull request decides nothing about votes (no new waiting vote, or
automatic address off), `decideWatch` hands it to `decideConflict`, with the votes it would
remember. That reads the merge status `getState` gives (`mergeStatus`, `sourceCommit`,
`targetBranch`) and what the record remembers of a conflict: the `conflict` column of
`factory_pull_requests`, `{ sourceCommit, fixQueued }` or null.

| Merge status | Remembered | And | Decision | Remembered conflict |
|---|---|---|---|---|
| `conflicts` | None, or at another `sourceCommit` | The item is busy | Nothing; looked at again next poll | Unchanged |
| `conflicts` | None, or at another `sourceCommit` | Otherwise | Tag `factory:conflict`, comment once with the files (`listConflicts`, or none when it cannot be read), and queue a fix when `autoFixConflicts` | `{ sourceCommit, fixQueued }` |
| `conflicts` | At this `sourceCommit` | The target branch has moved on from `targetCommit` | Restart the merge (`restartMerge`), busy or not | Unchanged |
| `conflicts` | At this `sourceCommit` | Otherwise | Nothing: the same conflict | Unchanged |
| `succeeded` | A conflict | The item is busy | Nothing; looked at again next poll | Unchanged |
| `succeeded` | A conflict | Otherwise | Take `factory:conflict` off, with a short comment only when the item still had it | Null |
| `succeeded` | None | The target branch has moved on from `targetCommit` | Restart the merge, busy or not | Unchanged |
| `succeeded` | None | Otherwise | Nothing | Unchanged |
| Anything else | | | Nothing: Azure DevOps has not worked the merge out | Unchanged |

- The facts are asked for in order: busy (the same fact as for a vote, which reads the work
  item), then `conflicts` (the files), then `fix-setting` (`autoFixConflicts` for the repo).
  A conflict already said so of reads nothing more than the target branch's head.
- **A merge worked out with an earlier target** (bug 754). Azure DevOps keeps the merge it
  worked out, and does not always work it out again when only the target branch moves: on
  9 December 2026 a pull request in the Rust repo read `succeeded`, with `lastMergeTargetCommit`
  at the old head of `main`, nearly 40 minutes after another pull request's merge moved
  `main` and made it conflict. So where the decision would otherwise be nothing about a
  settled status that carries a `targetCommit`, it asks for the fact `target-head`: the
  branch's head from the repo's refs (`branchHead`), read once a poll for every pull request
  into that branch, and taken as unknown, restarting nothing, when it cannot be read. When the
  head is not `targetCommit`, the watcher restarts the merge and counts it in `restarted`; it
  changes no tag, so it does not wait for a busy item. The next poll reads what Azure DevOps
  worked out, and a conflict is told and fixed as in the rows above. A restart that is refused
  is logged and tried on the next poll; it is not a failed look.
- A conflict is the pull request's branch at one commit conflicting with its target, so a
  push that still conflicts is a new one. Azure DevOps keeps the old `sourceCommit` (and
  `conflicts`) until it has tried the merge again, so the factory's own push is not taken
  for a new conflict on the looks before that.
- The fix job is `automaticFixJob`: stage `fix`, `automatic` true, `triggeredBy`
  `factory`, `triggerTag` `factory:fix`. The item gets `tagsOnConflict` and then
  `tagsOnClaim(…, 'fix')` in one write; if the job cannot be created, the item's tags are put
  back, nothing is remembered, and the next poll decides again. `auditedJobs` records it as
  `factory.auto-fix`.
- `factory:conflict` (`CONFLICT_TAG`) is not a status tag: `tagsOnClaim`, `tagsOnFailure`
  and `tagsOnCancel` leave it. `tagsOnSuccess` takes it off when the outcome says
  `mergedTarget` (a fix that merged the target branch in, or found it already merged), and
  `tagsOnPullRequestFinished` with the final tag. A record whose pull request is finished
  is settled with the conflict forgotten.
- `PullRequestRecords.saveLook` stores the conflict only when it is given, so the other
  decisions leave it as it was.

What the fix then does is in [The stage runner](#the-stage-runner).

## A job's Feature branch

A job works from its repo's default branch, the branch the remote's `HEAD` names, unless its
work item is a story or a bug of a Feature that is being built: then it works from the
**Feature branch** in its place (story 675). The Feature's run names the branch and the
factory makes it; nothing sets it by hand. What it is for is in
[using-the-factory.md](using-the-factory.md#the-feature-branch). It took the place of story
668's setting, a target branch stored with the repo (`repos.target_branch`, the admin
command's `set-target-branch`, `JobSettings.targetBranch`), which migration `0043` drops; the
checkout, the pull request's target and the notes below are that story's, kept.

- **The name** is `featureBranchName(id, title)` in the pure module
  `orchestrator/feature-branch.ts`: `feature/{id}-{slug}`, or `feature/{id}` when nothing of
  the title is left. The title is normalized (NFKC) and put in lower case; control
  characters, the characters git refuses or reads specially (`~ ^ : ? * [ \`) and
  apostrophes are dropped; every other run of characters that are not letters, marks or
  digits becomes one hyphen; and the slug is cut to 50 characters
  (`FEATURE_BRANCH_TITLE_CHARS`), back to the end of a word where it has more than one. No
  name it gives is one `branchNameProblem` (`workspace/target-branch.ts`) refuses.
- **Stored with the run**, in `feature_runs.branch` (null until then) and
  `feature_runs.branch_seen_at` (migration `0043`). `FeatureRunRepository.start` gives a run
  its branch when the phase it starts is implement or later (`hasFeatureBranch`,
  `FEATURE_BRANCH_PHASES`), from the title as it is then, and keeps the one it has
  (`coalesce`), so a renamed Feature keeps its branch. `ensureBranch(id, branch)` stores one
  for a run that has none and gives back the run's, for a run that reached implement another
  way; `markBranchSeen(id)` records, once, when the remote first had it.
- **Which jobs** is `jobFeatureBranch(run, { repo, workItemType })`: the run of the work
  item's parent, in implement, review, address, fix or release-notes, in any state but
  `finished` (a stopped or waiting run still owns its branch), for a work item that is a
  story or a bug (`childKind`), in the run's repo (`repoKey`). Anything else gets null, the
  default branch: no run, a run in refine or plan, a finished one, a Task, another repo, the
  Feature's own jobs.
- **Resolved once for each job**, by the stage runner, straight after it reads the work
  item's context: `FeatureBranches.forJob(job, workItem, parentId)`, with the parent the
  context already carries (`context.parent`, or `parentUnreadable`), so no call to Azure
  DevOps is made for it, and one read of `feature_runs`. Every stage asks, so a review, an
  address, a fix and release notes of the story work from the same branch as its implement,
  however the job was started.
- **Created when the first job starts.** While the run has not seen its branch
  (`JobFeatureBranch.seen` false), the runner calls `WorkspaceManager.ensureBranch(target,
  branch)` before `prepare`: `git ls-remote --symref <url> HEAD refs/heads/*`, and when
  the remote lists the branch, nothing more. Branch names are matched without regard to case,
  as Azure Repos matches them, and the remote's spelling is kept for git's commands
  (`parseListedHeads`, `ListedHeads.targetName`). A listed branch whose name is a folder of the
  branch's, or that sits inside it (`feature` for `feature/670-feature-runs`), is in its way
  (`ListedHeads.inTheWay`): git cannot have both, so `remoteBranchStep` answers `blocked` and
  `ensureBranch` throws `BranchInTheWayError`, also when a refused push is read again. Otherwise it fetches the default branch into the
  clone and pushes its head with `git push --force-with-lease=refs/heads/<branch>:
  <url> <commit>:refs/heads/<branch>`: the empty lease lets the push through only while the
  remote still has no such branch, so two jobs that start at once, or a person who pushes
  the branch meanwhile, cannot have it moved. A refused push is read again, and a branch that
  is there now counts as found. Then `FeatureBranches.seen` records it. A repo with no
  default branch is an `EmptyRepoError`, as in `prepare`. The push goes through
  `auditedPushes`, which records `factory.push` with `{ branch, from, commit, forJob }`:
  `forJob`, not `job`, because the job pushed none of its own work and
  [independent checking](#the-stage-runner) must not take it for a writer of the change. No
  call of the Azure DevOps API is made for it.
- **Chosen when the workspace is prepared.** The runner hands the branch to
  `WorkspaceManager.prepare` (`PrepareOptions.targetBranch`), which asks the remote for the
  default branch and that one branch at once and decides with `chooseBaseBranch`: the Feature
  branch when the remote lists it, the default branch for a job that has none, and
  `MissingTargetBranchError` when the remote does not list it. With a target branch every
  branch is listed (`refs/heads/*`), so one spelt in another case is found and worked from by
  the remote's spelling. Nothing is fetched or checked out then.
- **Missing once the run has seen it** means it was deleted during the run. The default
  branch is never taken in its place and the branch is never made a second time, since the
  stories merged so far would be missing from both. The job fails before its agent starts
  with `checkoutError` and `missingFeatureBranchMessage`, which names the Feature and the
  branch, with the reason `feature_branch_missing` (`FEATURE_BRANCH_MISSING`), and
  `FeatureBranches.missing` stops the run: `setState(…, 'stopped')`, the Feature's tags by
  `featureTags(tags, phase, 'stopped')` and one comment (`featureBranchMissingComment`). A run
  that is stopped already is left as it is, so later jobs that fail for the same reason do
  not comment on the Feature again; nothing in it throws. Once a branch of that name is back
  on the remote, the next job works from it.
- **A branch in its way** (`BranchInTheWayError`) fails the job the same way, with
  `blockedFeatureBranchMessage` and the reason `feature_branch_blocked`
  (`FEATURE_BRANCH_BLOCKED`, in `NOT_RETRIED_FAILURES`), and `FeatureBranches.blocked` stops the
  run once with `featureBranchBlockedComment`, which names the branch in the way.
- **Everything else follows `Workspace.baseBranch`**, which is the branch chosen;
  `Workspace.defaultBranch` keeps the default branch beside it. From it: the job's checkout
  and the start of a new branch (`factory/wi-<id>` that does not exist yet starts at it; one
  that exists is resumed from where it is); the commits counted ahead of it (`commitAll`);
  the target of a pull request the job opens (`publishing.ts`; `ensureOpen` gives back an
  open pull request of the branch as it is, so a story that had one keeps the branch it was
  opened into); and the branch release notes are told is checked out when no pull request is
  open (`notesChange`, which then names both branches). The conflict checks, the review's
  conflict finding and a fix's merge read each pull request's own `targetBranch` from Azure
  DevOps (see [Conflicts with the target branch](#conflicts-with-the-target-branch)), so a
  pull request into the Feature branch is merged with it, not with main.
- **The warm cache: the default branch's, and the Feature branch's for its run.** `onFetched`
  reports the repo's default branch whatever branch the job works from, and the Feature branch
  of the job's run (`{ clone, defaultBranch, featureBranch }`, and nothing when the remote names
  no default branch): the target branch as the remote spells it, or, for the Feature's own jobs
  on its pull request, which work from the default branch checked out on the Feature branch, the
  branch the stage runner names in `PrepareOptions.featureBranch` (`featurePullRequestBranch` in
  `workspace/target-branch.ts`, pure). A repo's [warm-up](#a-repos-warm-up) is keyed at, filled
  from and builds its output from the default branch; once a story of the run has changed a key file of
  the Feature branch, a warm-up of the Feature branch fills a cache of its own, which only the
  run's jobs are given (bug 708, [Filling a repo's warm cache](#filling-a-repos-warm-cache)). A
  job is given a cache only when its branch's key files match those the cache was filled from,
  and starts cold otherwise (bug 701, [A job's warm cache](#a-jobs-warm-cache)); a fix and a
  catch-up job are matched once they have merged the target branch in (bug 838).
- **Said on the job.** Where `baseBranch` is not the default branch (`worksFromTargetBranch`),
  the runner logs it, records a `target-branch` event with the job (`TargetBranchRecord`:
  `{ branch, defaultBranch, featureId, created? }`, through `recordTargetBranch`; the event
  kept story 668's name, and its records, which have no `featureId`, still show), which the
  job's page shows as a "Feature branch" line of its transcript, and ends the job's comment
  on the work item, or its error, with `featureBranchNote`, before the note of a
  [cold start](#a-jobs-warm-cache) when there is one.
- **Left on the default branch:** the reference suite's own checks of its repo and the live
  checks, which call `prepare` without a target branch.
- **Not built yet:** the run's own pull request from the Feature branch into the default
  branch, and merging a story's pull request into the Feature branch. The gateway has the
  call for the second (`PullRequestGateway.complete`, below), and nothing calls it.

The tests: `orchestrator/feature-branch.test.ts` (the name, which jobs, the messages, and
`FeatureBranches` over a store in memory), `workspace/target-branch.test.ts` (the choice of
branch), `stages/runner.test.ts` (what the runner asks for and says),
`db/feature-runs.integration.test.ts` (the record), `workspace/workspaces.integration.test.ts`
(git: the branch made once, a race, a refused push), and
`stages/feature-branch.integration.test.ts`, which on a real repo with the run read from the
database builds a story on a Feature branch the factory makes, starts the next from the first
one's merged work, carries a story on from its own branch, leaves a story without a run on
main, merges the Feature branch in a fix, and stops the run on a deleted branch. Opening a
pull request into a branch other than main, and completing one with its work item left as it
is, are held to the contract both fakes of Azure DevOps are
(`orchestrator/gateways.contract.ts`). Nothing of it has run against the real service yet: see
[live-checks.md](live-checks.md#not-verified-live).

## Feature runs

A Feature run is the factory taking a whole Feature from tags on the Feature. Story 672 built
its start: the tag, the record, the one-repo rule, the Feature's State and the owners. The
phases themselves come with the stories after it, each plugged in at one place; refine is
the first (story 673, [Refine on a Feature](#refine-on-a-feature)), then plan (story 674,
[Plan on a Feature](#plan-on-a-feature)), then implement (story 676,
[Implement on a Feature](#implement-on-a-feature)), then review, address, fix and release notes
on the Feature's pull request (story 679, [The Feature's pull request](#the-features-pull-request)).

| File | Holds |
|---|---|
| `orchestrator/feature-runs.ts` | The decisions, pure: which phase a Feature's tags ask for (`featureTrigger`), which children are the run's (`runChildren`), the one-repo rule (`namedRepos`, `runRepo`), whether a run may start (`decideStart`), who owns it and what is assigned (`runOwner`, `ownerAssignments`), the comments, and the Feature's tags for a run's state (`featureTags`) |
| `orchestrator/feature-run-intake.ts` | `FeatureRunIntake`: reads, asks the pure module, and acts. `Intake.consider` hands it a work item of the type Feature whose tags ask for a phase |
| `orchestrator/feature-phases.ts` | The seam for the phases: `FeaturePhaseHandlers`, a map from phase to the handler that starts it, and `featurePhaseHandlers(built)`, which the running factory's map comes from: it holds the phases that are built, today all of them: refine, plan, implement, and review, address, fix and release notes on the Feature's pull request |
| `orchestrator/feature-run-jobs.ts` | `FeatureRunJobRouter`: the one `FeatureRunJobs` the worker, the job actions, the stage runner and the stuck-tag repair know, which sends a job's end and its part to its phase by the job's stage, and the repair's question to the phase the run is in; `moveFeatureTags` |
| `orchestrator/feature-plan.ts` | The Plan's fixed part, pure: `readBuildOrder` (the Build order and the stuck override, or the problems), `predecessorLinks`, the comment on a Plan that cannot be read, and the refusal where the project has no Plan type |
| `orchestrator/feature-planner.ts` | `FeaturePlanner`: plan's handler, the plan job's part, its end, and the repair's question |
| `stages/feature-planning.ts` | What the plan job is shown, pure: the stories to build (`featurePlanSection`), what its Build order is read against, and the correction the agent is asked for |
| `db/feature-runs.ts` | `FeatureRunRepository`: the record, in `feature_runs` |
| `orchestrator/feature-refine.ts` | Refine's decisions, pure: which stories get a job (`refinedStories`), what the phase's jobs came to (`summarizeRefine`), the Feature's one comment (`refineCountNote`, `featureRefineComment`), whether a proposal may be written to its story (`decideProposal`) and the comment that says what became of them (`proposalsAppliedComment`) |
| `orchestrator/feature-refiner.ts` | `FeatureRefiner`: queues the phase's jobs, is told by the worker how each ended, ends the phase, answers the stuck-tag repair, and writes the proposals when plan starts |
| `stages/feature-refinement.ts` | What a job of the phase is shown and what its answer is read as, pure: the task's section about the Feature's stories (`featureRunSection`) and a story's answer taken apart (`storyRefinement`) |
| `db/feature-proposals.ts` | `FeatureProposalRepository`: the proposals, in `feature_proposals` |
| `orchestrator/feature-implement.ts` | Implement's decisions, pure: what follows a story's job (`afterStoryJob`), the bar for merging (`storyBar`, `decideMerge`, `completionState`), where a stopped story resumes (`resumeStep`), the next story (`nextStory`), why a story is stuck (`StuckReason`, `stuckReasonText`) and the comments |
| `orchestrator/feature-implementer.ts` | `FeatureImplementer`: implement's handler, the loop over the stories, their jobs' parts and ends, the merge, the catch-up of the Feature branch, and the repair's question |
| `orchestrator/feature-catch-up.ts` | Whether the Feature branch is brought up to date with the default branch before the next story (`decideCatchUp`), pure |
| `stages/catch-up.ts` | What the catch-up job says, pure: its task when the merge stopped on conflicts (`catchUpTask`), its merge commit (`catchUpCommitMessage`) and its comment's lead |
| `stages/story-build.ts` | What a story's job is shown and what its answer is read as, pure: the task's sections (`storyBuildSection`), the check's verdict (`readPlanCheck`), the review's verdict on the criteria (`readCriteriaVerdict`), the finding for an unmet criterion (`unmetCriterionFinding`) and the check's refusal on the plan's model (`planCheckRefusal`) |
| `stages/earlier-findings.ts` | The findings of earlier reviews still open on a pull request, pure: read from the open threads (`earlierFindings`), told to the review (`earlierFindingsTask`), matched to the review's findings (`markRepeats`) and said on the work item (`repeatedNote`) |
| `stages/review-scope.ts` | Whether a review is a full one or, after a fix or an address round, a check of the changes since the last review (bug 739), pure: the last review and the rounds since (`lastReview`), the decision (`reviewScope`), the task (`changesCheckTask`) and the line on the work item and the Feature's pull request (`reviewScopeNote`) |
| `ado/step-command.ts` | The command a failed pipeline step ran, read from the head of its log (`stepCommand`, bug 738), pure |
| `db/feature-run-stories.ts` | `FeatureRunStoryRepository`: where each story of implement stands, in `feature_run_stories` |
| `orchestrator/feature-review.ts` | The Feature's pull request, pure: its title and description (`featurePullRequestTitle`, `featurePullRequestDescription`), the bugs not built (`undecidedBugs`), a bug set to Active late (`lateBug`), the comments, and the guard on completions (`completionRefusal`) |
| `orchestrator/feature-reviewer.ts` | `FeatureReviewer`: the handler of review, address, fix and release notes, the move from implement, the Feature's jobs' parts and ends, what the watcher tells it (`closed`, `queueConflictFix`, `look`), and `guardCompletions` |
| `stages/feature-pull-request.ts` | What the review of the whole Feature is shown, pure (`featurePullRequestSection`) |

**What a tag on a Feature is.** `Intake.consider` asks `featureTrigger` first for a work item
whose type is Feature (`isFeature`, by the type's name). The phases are refine, plan,
implement, review, address, fix and release notes (`FEATURE_PHASES`, in the order of a run),
each asked for with the trigger tag of the stage it is named after; with several, the
earliest phase wins. `factory:auto` is a modifier beside a phase tag and asks for nothing
alone, and a Feature with a running tag asks for nothing. A Feature whose tags ask for no
phase (`factory:triage`, `factory:test`) falls through to the rest of `consider`, as does
every other work item, unchanged. `Intake` is given what a run needs as
`IntakeOptions.featureRuns`; a test that leaves it out handles a Feature as any work item.
The dashboard's and Slack's starts (`startStage`, `startFromChat`) start a phase on a Feature
through `FeatureRunIntake.startOnWord` (see Cancel and retry below), and the approval of a
Feature's Plan through `startOnApproval` ([Plan on a Feature](#plan-on-a-feature)). The record
a run keeps is in [The run's record](#the-runs-record), and every call it makes to Azure
DevOps in [Every call a Feature run makes to Azure DevOps](#every-call-a-feature-run-makes-to-azure-devops).

**The order of a start** (`FeatureRunIntake.consider`):

1. **Read.** Who added the tag (`whoAddedTag`), the Feature with its State and its children
   (`withChildren`, one read of the Feature and one batch for each 200 children), the run
   the Feature has, and the States of each child type (`typeStates`; a type that cannot be
   read is judged by Agile's).
2. **Decide.** `runChildren` keeps the stories and bugs (`STORY_TYPES`, `BUG_TYPES`: by the
   type's name in the stock processes) and marks each open unless its State's category is
   Completed or Removed, and resolved when its State is its type's Resolved State or any State
   of the Resolved category (`isResolvedState`, see [A work item's State and owner](#a-work-items-state-and-owner)). `namedRepos` lists the repos the open ones name, the settings
   resolve each (`resolveRepo`, so a former name is the repo it became), and `runRepo`
   applies the one-repo rule. Who may start jobs is then asked for that repo, or for the
   project when there is not one, by the rule of any trigger (`triggerPermission`), and
   `decideStart` gives the answer: not allowed, no repo, several repos, a repo that is not
   switched on, `factory:auto` not allowed for the repo, or start.
3. **Refuse** through intake's own refusal: the triggers come off at the revision read, then
   the comment (`notAllowedComment`, `repoRefusalComment`, `factoryAutoRefusal`). Nothing
   else is touched, and no run is recorded.
4. **Claim.** `setTags` at the revision read: for a phase with a handler, `tagsOnClaim` (the
   trigger goes, the phase's running tag comes); for one without, only the tag that was
   answered goes (`tagsOnPhaseNotAvailable`). A revision conflict leaves the Feature for the
   next poll, as for a story.
5. **Record.** `FeatureRunRepository.start` is one upsert on `(project, feature_id)`, so two
   starts at once leave one run. A new run gets its ID, `created_at` and `started_by`; a run
   that is carried on keeps them, and takes the phase, the state, the repo, who asked for
   the phase and the children as read now. The state is `running` for a phase with a
   handler and `waiting` for one without. When the record cannot be written the Feature is
   given its tags back (`Intake.release`) and the error is passed on.
6. **State and owners.** `markStarted` moves a Feature that is still proposed to its first
   State in progress (see [A work item's State and owner](#a-work-items-state-and-owner)),
   and `setAssignedTo` gives the run's owner the work items `ownerAssignments` names: the
   Feature when it is assigned to nobody, and every open child that is not the owner's, at a
   run's start; once the run is on record (its `children` as last read), only a child that
   is not among them. Neither stops the start: a State that is refused is said by
   `moveWorkItem`, and the work items that could not be assigned are said in one comment on
   the Feature (`ownerNotSetComment`). The owner is the Feature's Assigned To, or for a
   Feature with none the tag's adder; a tag the factory's own app added gives no owner.
7. **The phase.** With no handler (none today: every phase has one), the Feature is told the
   phase is not available yet (`phaseNotAvailableComment`) and that is all. With one, the handler is called with the
   run, the Feature as claimed, the children, who started it and whether `factory:auto` is
   on it. A handler that throws stops the run: its state becomes `stopped`, the Feature is
   tagged as `featureTags` says for a stopped run (`factory:failed`) and told with
   `stageFailedComment`, and the error is passed on to the poller.

**A run that is busy.** Before any of that, a Feature whose run still has a job queued or
running (`FeatureRunDependencies.busy`, which the factory answers with
`JobRepository.hasActiveFeatureRunJob`) is left as it is, with the answer `ignored` and the
reason `active-job`: the tag stays and is taken at a later poll. A Feature with a running tag
asks for nothing anyway; this covers one whose running tag a person took off by hand while
its stories' jobs were still going, so that a second phase never starts beside the first.

**For the stories that build the phases.** A phase is added by building its handler in
`factory.ts` and giving it to `featurePhaseHandlers(built)`, which returns it under the
phase's name. The handler leaves the run running; whatever ends the phase sets the run's
state and the Feature's tags (`featureTags`: the running tag, `factory:awaiting-review` for
waiting, `factory:failed` for stopped, `factory:done` for finished). What refine built for
that is there for the next phase to use:

- **A job of a run** carries the run's ID (`jobs.feature_run_id`, `NewJob.featureRunId`). The
  worker ends such a job as any other in its own record, and then, in place of the comment,
  the tags and the notice of a finished job (`onFinished`) that a job outside a run gets,
  tells the run (`WorkerOptions.featureRuns`, the `FeatureRunJobs` port: `jobEnded(job, end)`
  with the status, the comment the job would have posted, and for a refine what it
  proposes). So a job on the Feature itself does not end the Feature's running tag, and a
  story's tags are never touched. A story's job of a run sends no "started" notice
  (`onStarted`) and posts no usage-limit comment either (`isRunStory`): a hundred stories
  would mean a hundred of each. The Feature's own job sends the one "started" notice.
- **The phase's jobs** are written to the run once all are queued
  (`FeatureRunRepository.setPhaseJobs`, `feature_runs.phase_jobs`; a new phase starts with
  none), and a phase can end only by that list, so a job that ends while the others are
  still being queued ends nothing. A job counts as over once its status says it ended and
  the run has dealt with its end (`jobs.feature_run_reported_at`,
  `JobRepository.markReportedToFeatureRun`): the worker stores the status before the run
  posts the job's comment, and without the second mark another job ending at that moment
  would end the phase without it.
- **The phase ends once**: `FeatureRunRepository.endPhase(id, phase, state)` is one
  conditional update (the run still running, still in that phase) and says whether this
  call made it. Only the caller that did comments, moves the tags and notifies.
- **The stuck-tag repair** asks the run before it clears a running tag
  (`StuckTagRepairOptions.featureRuns.standsBehind`), as
  [The stuck-tag repair](#the-stuck-tag-repair) says.
- **Cancel and retry** (`JobActions`): cancelling a queued job of a run tells the run
  (`jobEnded` with `cancelled`) in place of the comment and the tags, and a running one
  reaches the run through the worker. A job of a run is not retried by itself: Retry resumes
  the run (`JobActions`' `resumeRun`, which is `Intake.retryFeatureRun`). `runRetry` in
  `feature-progress.ts` decides: only a run that stopped, and only from a job of the phase it
  stopped in (its trigger tag is the phase's); then `FeatureRunIntake.startOnWord` starts the
  phase as the tag would, under the presser's name, and the run's newest job is answered. A
  refusal is a `StartError` with why. `Intake.startStage` and `startFromChat` take the same
  path for a phase on a Feature (Slack's Start Plan), with `allows` asking the list of who
  may start jobs for the run's repo in place of a tag's adder.
- **The running total** (`feature-progress.ts`): `runTotals` counts a run's jobs that
  started and adds up their cost. `withFeatureRunTotals` wraps the work item gateway in
  `factory.ts`, outside the signature, so that every comment on a work item that has a run
  (only a Feature does) ends with `runningTotalLine`, whichever phase posts it; one that has
  the line already is left alone, and a total that cannot be read is left out. The run's page
  is `GET /api/feature-runs/:project/:featureId` (`api/feature-runs.ts`, built by
  `featureRunView` in `api/feature-run-views.ts`), and the jobs list and a job's page name a
  job's run (`JobView.featureRun`, by `jobViewIn`).
- **Notices about a run** (`Notifier.notifyFeatureRun`, `noticeForFeatureRun`): a stop at a
  story or a park (`FeatureImplementer.storyStuck`), and a stop with no story to blame
  (`kind: 'run-stopped'`: the intake's `notifyStopped` when a phase's handler throws, and
  `FeatureBranches`' when the Feature branch is missing). All go as `job-failed` in the
  Feature's thread and link to the run's page; a stop at a story whose last job failed carries
  Retry (`featureRunButtons`). The Feature's own refine and plan are notified by
  `notifyJob` as any job, worded for a run (`noticeForJob`: "Refinements ready", "Plan waiting
  for approval").
- **The daily spend cap** holds a run's queued story job as any other (`canRun` leaves it
  queued). The run waits on it: `advance` returns while the job it waits on is not over, and
  `standsBehind` answers true while the run is running, so neither the repair nor the intake
  stops it.

Each phase with jobs answers for its own (`FeaturePhaseJobs`: `jobEnded`, `partOf`,
`standsBehind`), and is routed them by `FeatureRunJobRouter`, given in `factory.ts` as a list
of each phase and the stages its jobs run: refine's refine jobs, plan's plan job. A phase
whose jobs run several stages (implement's) names them all there. The record is made to be added to: the Plan's
build order, the Feature branch, the story in progress, findings, parked stories, the pull
request into the default branch and the cost are new columns, not changes to these.

**Not recorded in the audit log** as an entry of its own: a run a person started with a tag is
recorded where a job so started is, by the run's own row, and each change the factory makes
for it (tags, State, owner, comment, a story's text) is an entry as always.

### Refine on a Feature

`factory:refine` on a Feature (story 673) is one refine job for the Feature and one for each
of its stories still to be built. `FeatureRefiner` (`orchestrator/feature-refiner.ts`) is the
phase's handler and everything after it; what it decides and says is in
`orchestrator/feature-refine.ts`.

**The jobs.** `start` queues the Feature's own job first, then one for each child
`refinedStories` keeps: a story (not a bug) that is open and not resolved, so Closed,
Removed and Resolved are left out (`FeatureRunChild.resolved`: its State is its type's
Resolved State, or in the Resolved category). All are refine jobs in the run's repo, in the name of whoever added the tag, and
wait in the queue like any job, under the same limits. When one cannot be queued, those
already queued are cancelled and intake stops the run.

**What each job is given** (`FactoryStageRunner`, asked through `featureRun`, which the
factory answers with `FeatureRefiner.partOf` from the run's record):

- The Feature's job runs with a prompt of its own, `prompts/refine-feature.md`
  (`loadFeatureRefine`; the job's prompt version is that file's), which asks for findings
  about the breakdown and nothing about a single story's wording: stories that are missing,
  stories that overlap, Acceptance Criteria that do not add up to the Feature's, and
  problems of order or dependency. Its task carries "Stories under this Feature"
  (`featureRunSection`): every child the run knows, and for each story to be refined its
  Description and Acceptance Criteria as they are now (`withChildren` reads them in the
  batch), each cut to its share of `STORIES_TEXT_CAP` (120,000 characters; at most
  `STORY_TEXT_CAP`, 3,000, for one text) and at most `LISTED_STORIES_CAP` (300) stories.
- A story's job runs with the refine stage's prompt and the section
  `prompts/refine-feature-story.md` after it (`withFactorySection` with the tag `feature`,
  so the prompt version ends in `+feature-…`). The section tells it to give the text it
  proposes in fenced blocks labelled `description` and `acceptance-criteria`, and to answer
  `No changes proposed.` when the story needs nothing. Its task carries "Sibling stories":
  the other children's numbers, types, States and titles. The Feature itself reaches it as
  its parent, as for any work item.

**A story's answer** (`storyRefinement`, called by the read kind's `finish`). A block of
either label, fenced with three or more backticks or tildes, is the proposed text of that
field; the comment shows each as a quotation under its heading, and ends with a note that
`factory:plan` on the Feature writes it (`proposalNote`). An answer with no block is a
comment with nothing to write, and `No changes proposed.` alone is no comment at all. The
outcome carries it as `StageOutcome.refinement`: whether to comment, and the proposal with
the story's revision as the job read it.

**When a job ends** (`jobEnded`). A story's job that succeeded has its comment posted on the
story, and its proposal stored (`FeatureProposalRepository.propose`: one row for each story
of a run, so a later refine replaces it) or, when it proposes nothing, any earlier pending
proposal of the story withdrawn. A proposal whose comment could not be posted is not kept:
nobody could have read it. A story whose job failed or was cancelled gets no comment. What
the Feature's own job says is kept with the job (`result_comment`) until the phase ends.

**When the last one has** (`settle`, by `summarizeRefine`). The run goes to `waiting` when
the Feature's own job succeeded and to `stopped` when it did not, whatever the stories'
jobs came to. Then, in this order: the Feature's one comment, its tags (`featureTags`,
tried three times against a revision conflict), and the notice to the owner
(`FeatureRefinerDependencies.notify`, which the factory gives `Notifier.notifyJob` with the
Feature's own job: the "result to look at" notice of any job, to whoever the Feature is
assigned to). The comment is what the Feature's job found, with `refineCountNote` before
the footer: "23 of 100 stories have proposed changes", a link to a work item query that
lists them, what `factory:plan` will do, and the numbers (at most `LISTED_IDS_CAP`, 40) of
the stories that have a comment without proposed text or whose job did not finish. It never
says what is proposed for a story. When the Feature's own job left no result, the comment
is a failure notice with the same note.

**The link to the query** (`workItemsQueryUrl` in `ado/addresses.ts`) is
`{organization}/{project}/_workitems?_a=query&wiql=…` with the WIQL
`SELECT … FROM WorkItems WHERE [System.Id] IN (…)` encoded into it; nothing is saved in Azure
DevOps. An address longer than `MAX_QUERY_URL_CHARS` (1,900) would not open everywhere, so
past that the link lists the Feature's children instead (`[System.Parent] = {feature}`) and
the comment says so.

**Writing the proposals** (`applyProposals`, called first by plan's handler,
`FeaturePlanner.start`, once the project's Plan type is found). For each pending proposal of the run,
`decideProposal` says whether it may be written:

- the story is still one refine would take, among the Feature's children as just read
  (`not-open` otherwise);
- its history (`changes`) has no change after the proposal's revision that touched the
  Title, the Description or the Acceptance Criteria (`edited`). The revision is compared and
  never counted on, since a comment makes a revision too;
- nobody commented on it after the proposal's own comment (`commented`). The proposal's
  comment is found by the factory's marker, as a rerun finds an earlier result
  (`planRerun`), and comments that could not all be read count as a person's.

A proposal that may be written is written with `setStoryText` at the revision read just
before the decision, so an edit made meanwhile fails the write; a conflict is read and
decided again, and after three the story is taken to be under edit. The row then says
`applied` with the revision the write made, or `skipped` with the reason. A story whose text
Azure DevOps refuses stays `pending` and is tried at the next plan. One comment on the
Feature says how many stories were written to and lists the ones left alone, each with why
(`proposalsAppliedComment`); with no pending proposal nothing is said. Each write is an
audit entry `factory.story-text` (the story, the revision the write made, and the length of
each text written).

### Plan on a Feature

`factory:plan` on a Feature (story 674) is one plan job for the Feature, which writes the
Feature's design and Build order into a Plan work item under the Feature. `FeaturePlanner`
(`orchestrator/feature-planner.ts`) is the phase's handler and what follows the job; the
Plan's fixed part is read by `orchestrator/feature-plan.ts`.

**The start** (`FeaturePlanner.start`). The project's work item types are read
(`workItemTypes`) and the Plan type looked for by the setting `plan-work-item-type`
(`planTarget`, with the fallback taken as off): a Feature run builds from the Plan work item's
Build order, so a project without the type is refused by an error that names the playbook
(`featurePlanTypeMissingError`), and intake stops the run as for any handler that throws.
Types that cannot be read are refused the same way. Then refine's proposals are written
(`applyProposals`; its failure is logged), and the one plan job is queued for the Feature,
marked with the run, and recorded as the phase's job.

**What the job is given** (`partOf`, asked by the stage runner through the router). The
stories still to be built among the run's children (`refinedStories`), each with its
Description and Acceptance Criteria read now (`withChildren`, so after the proposals were
written) and the stories it has a Predecessor link to (`predecessorLinks`, which reads a link
from either end: `predecessors` and `successors`, from each child's relations). The stage
runner gives the job the prompt `prompts/plan-feature.md` (`loadFeaturePlan`) and the task's
"Stories to build" section (`featurePlanSection`, each story's texts cut to a share of
`PLAN_STORIES_TEXT_CAP`, at most `PLAN_STORY_TEXT_CAP`). It refuses the job where the plan
would not go into a Plan work item, and creates no child Tasks for it.

**The Build order is read before the Plan is written.** The runner reads the answer
(`readBuildOrder` against `buildOrderInput`); when it cannot, the agent is run once more with
the same request and the task followed by `buildOrderCorrection` (its answer in a
`<previous_result>` block and the problems). The job's usage is both runs' (`addUsage`), and
its record of the task is the second's, which holds the first. A correction that cannot be
read either fails the job (`buildOrderFailedError`) and nothing is written. Otherwise the Plan
is written as a story's is (`writePlan`): created in Draft, revised, or superseded. A Plan
it creates is assigned to the Feature's Assigned To as the job read it, which is the run's
owner, set when the run started (`NewPlanItem.assignedTo`); nobody for a Feature with none.

**When the job ends** (`jobEnded`, from the worker through the router, with the Plan the job
wrote in `FeatureJobEnd.plan`). Its comment, the plan's note with how to approve it, goes on
the Feature at once; then `settle` ends the phase: `waiting` when the job succeeded,
`stopped` otherwise, the Feature's tags by `featureTags`, and the owner's notice with the
Plan. `standsBehind` answers the stuck-tag repair as refine's does.

**The approval** (`PlanApprovals`, each poll). A Feature whose Plan is Approved is asked
about through intake (`featureWaitsForPlan`): a run in plan and waiting, or one in implement
waiting with `plan_withdrawn_at` set; the Feature's last job is not looked at. A Feature
with no run whose Plan is Approved (a Plan from before Feature runs) gets
`planBeforeFeatureRunsComment` once for each revision of the Plan (`refuseOnce`), and nothing
starts. The approver is held to who may start jobs for the run's repo
(`Intake.isAllowedApprover` takes the run's repo for a Feature), and the gate is a story's
(`planGate`: approved, not edited after the approval, not by the factory's own identity
without a press in Slack). Then `FeatureRunIntake.startOnApproval` reads the children again
and the Build order of the Plan as approved (`BuiltFrom.text`). A Plan it cannot read is
answered with `planUnreadableComment`, once for each approval, and the run keeps waiting. One
it can read is kept with the run (`FeatureRunRepository.approvePlan`, which writes only while
the run waits in plan: `feature_runs.approved_plan`, with the Plan's ID and type, the
revision it was approved at, the SHA-256 of its text, who approved it and when, the order
and the stuck override), and implement is asked for as a tag would ask for it
(`FeatureRunIntake.begin`, with the approver as the adder and `factory:implement` as the
tag), which starts [Implement on a Feature](#implement-on-a-feature). The Plan is stored inside
`begin`'s checks, after them, so a start they refuse (such as `factory:auto` where it is not
allowed) records no approval; its comment is said through `refuseOnce`, once for each
revision of the Plan, not at every poll. Starting plan anew
clears `approved_plan`.

The format of the fixed part is documented once, in
[The Plan's fixed part](using-the-factory.md#the-plans-fixed-part). `## What refine changed`
and every other heading are not read.

### Implement on a Feature

`factory:implement` on a Feature (story 676), or the approval of its Plan, builds the stories
in the approved Build order (`feature_runs.approved_plan.order`), one at a time, and merges
each into the Feature branch. `FeatureImplementer` (`orchestrator/feature-implementer.ts`) is
the phase's handler, the loop and what follows each job; every decision is in
`orchestrator/feature-implement.ts`.

**The record.** Each story the run has started has a row in `feature_run_stories` (unique on
the run and the story): its step (`plan`, `check`, `implement`, `review`, `address`, `fix`,
`merge`, `merged`, or `dropped` for one a person Closed or Removed while it was built), the job
it waits on (`job_id`, null between jobs), when a merge of it was claimed (`merging_at`), the address and fix
rounds it has had, its plan and the model that wrote it, its pull request, the commit its last
review read (`reviewed_commit`), what the last job that changed code said of verification,
the last review's verdict on the criteria and its count of findings at or above the severity
it posted from (`high_findings`, named for the default; see below), the findings below it
(`lower_findings`, JSON, given to the review of the whole Feature), why it is
stuck (`stuck`, a `StuckReason` as JSON), and its merge (`merged_at`, `merged_commit`,
`resolved_state`). The loop is driven from these rows, so a restart resumes from them.

**The steps.** Each step is one job of the run (`featureRunId`, `triggerTag`
`factory:implement`, under who started the phase), queued only once the last has ended:

| Step | Stage | Given (`partOf`, role `implement`, `build`) | Reports (`StageOutcome.story`) |
|---|---|---|---|
| plan | plan | `prompts/plan-feature-story.md` as a section of the plan prompt, and the Feature's Plan (`storyBuildSection`) | the answer, as `plan` |
| check | plan | `prompts/check-story-plan.md` as its whole prompt, on the Review model; the Feature's Plan and the story's plan | `check`: `readPlanCheck` of its ```` ```check ```` block |
| implement | implement | the story's plan | `verification` (`passed`, or `none` for a repo with no commands), and the pull request |
| review | review, `automatic` | `prompts/review-feature-story.md` as a section | `review`: the findings, the criteria verdict (`readCriteriaVerdict` of its ```` ```criteria ```` block; an unmet criterion, given as the criterion word for word and what is missing, is added as the factory's own high-severity finding, `unmetCriterionFinding`, which reads `This acceptance criterion is not met: "<criterion>" What is missing: <sentence>`), and a conflict |
| address, fix | address, fix | the pull request, as always | `verification` |

A story's plan writes no Plan work item and looks for none (`findPlan` is skipped), and is not
a revision of an earlier result. The check is refused with `planCheckRefusal` where
independent checking is on and the Review model is the plan job's (`jobs.model`). The
worker posts each job's comment on the story through `jobEnded`, queues no automatic review
after a run's implement, and adds no plan approval note (`isRunStory`). The router sends a
job's end by its stage to the phase the run is in (`FeatureRunJobRouter.phaseOf`), since plan
jobs are both plan's and implement's.

**What follows a job** (`afterStoryJob`). A job that failed or was cancelled leaves the story
stuck. Plan, then check; an approved check, then implement; implement, address and fix, then
review (stuck without a pull request). An address whose `StageOutcome.story.unchanged` is set
(it answered every thread without changing a file, `publishAddressed`, or found none open)
while the last review left a finding at or above its bar or an unmet criterion is stuck at once
(`left-for-person`, bug 691), whatever rounds are left: a review of the same commit would find
the same. `unchanged` carries the pull request's page and the threads the answer left for a
person, each with the agent's entry for it (`leftForPerson`, read by `parseAddressAnswer`), which
`stuckReasonText` quotes (`leftForPersonSaid`: five at most, each cut at 600 characters). A fix
that changes nothing fails (`nothingChangedError`), or, when the branch already holds the target,
ends with `mergedTarget` and is reviewed again as before. After a review: stuck when its findings or its criteria
verdict cannot be read; a fix round for a conflict; an address round for a finding at or
above the bar or an unmet criterion; each while the story has had fewer rounds than
`fixAndAddressRounds` for the repo; otherwise the merge.

**The bar.** A story's review reports `postFrom`, the severity it posted from: the
`reviewPostSeverity` of the settings kept with the review job (`postBar` in
`stages/review.ts`). `afterStoryJob` counts the findings at or above it (`atOrAbove` in
`packages/shared/src/review-severity.ts`) into `high_findings` and keeps the rest in
`lower_findings`; a review without `postFrom` is read against the repo's setting now, which
`FeatureImplementer` reads through its `reviewPostSeverity` dependency (`high` when it has
none). A safety-critical repo's reviews post every finding, but only those at or above the
bar hold a story back. The column keeps its name to spare a migration: before story 731 the
bar was always high. The runner appends `reviewBarParagraph` to the story review's section
and to the Feature review's (`withReviewBar`), so the agent is told the bar in force and
the prompt's version changes with it.

**The merge** (`decideMerge`, `merge`). The pull request is read again. Completed already is
merged; abandoned is stuck; a conflict is a fix round; anything else under the bar
(`storyBar`: verification on record, criteria met, no finding at or above the bar, no conflict) is
stuck; a head other than `reviewed_commit` is reviewed again. Otherwise a draft is published
(`PullRequestGateway.publish`) and the pull request completed at `reviewed_commit` with
`transitionWorkItems: false` and `deleteSourceBranch: true`. The run then reads it every five
seconds for up to two minutes (`mergeWait`) until it is completed (`completionState`); one
still merging is left at `merge` for the repair. A refused completion is stuck (`not-merged`).
Before any of it the merge is claimed in SQL (`claimMerge`: step `merge`, no job, and
`merging_at` null or older than the lease, ten minutes or the merge wait and a minute more),
so of two callers only one completes the pull request; the claim is let go when the merge
does not happen. `markMerged` moves the row from `merge` to `merged` once, and only the caller
it moved records the merge. Once merged, the story is moved to its type's Resolved State
(`typeStates`, `resolvedStateOf`, `moveWorkItem`), and the row records it (`resolved_state`),
unless a person moved it out of the open categories meanwhile, when it keeps theirs and the
comment says so; a type with no Resolved State keeps its State, and the row is the only record
of the merge. The story and the Feature get a comment, then the loop goes
on.

**Between stories** (`advance`). The Feature and its children are read again
(`withChildren`, `runChildren`, and `recordChildren` on the run), the changes under the
Feature are dealt with ([Bugs and changes during a run](#bugs-and-changes-during-a-run)), and
`nextStory` answers: the story in hand while it can be built, else a bug set to Active, else
the first in the order that is open, not Resolved and not merged; none left; hold, while the
factory is paused; or wait, when neither `factory:implement` nor `factory:implementing` is on
the Feature, or the Plan is no longer Approved. The story whose turn it is moves to Active
(`markStarted`).

**The Feature branch caught up** (`FeatureImplementer.catchUp`, decided by `decideCatchUp` in
`orchestrator/feature-catch-up.ts`). When `nextStory` says to build and no story is in hand
(between two stories, or before the first), and "Fix conflicts automatically" is on for the
repo (`autoFixConflicts`), the run reads the remote's heads (`remoteHeads`, twice: the
Feature branch and the default branch's name, then the default branch's head; `git ls-remote`,
nothing fetched). The record is two columns on `feature_runs` (migration 0051):
`caught_up_to`, the default branch's commit the Feature branch was last brought up to or a
catch-up was last queued for, and `catch_up_job_id`, the job the run waits on.

- A default branch at `caught_up_to` asks for nothing.
- A Feature branch not made yet (`branch_seen_at` null), or listed at the default branch's
  head, has that head noted (`recordCaughtUp`) with no job: the first job makes the branch
  from it. A Feature branch the remote no longer lists is left to the next story's job, which
  stops the run for it.
- Otherwise the run claims the catch-up (`claimCatchUp`: a conditional update on a null
  `catch_up_job_id`, which also writes the head to `caught_up_to`), then creates the job with
  that ID: a fix job of the Feature itself, automatic, under `factory:implement`. Its part
  (`partOf`) is `{ role: 'implement', catchUp: { branch } }`.
- The stage runner gives such a job the Feature branch as its branch and looks for no pull
  request. The fix stage merges the base checked out (the default branch) into it as it merges
  a pull request's target branch (`mergeTarget`): a clean merge is verified and pushed with no
  agent (`pushMerge`); conflicts go to the agent with `catchUpTask` and the conflict
  instructions, and the resolution is checked (`checkResolution`), verified and pushed
  (`publish` with `noPullRequest`, so no pull request is opened and no thread posted); a branch
  that already holds it pushes nothing. The commit is `catchUpCommitMessage`. Nothing is
  rebased: the push is a plain one.
- `JobRepository.countFixAttempts` leaves such jobs out (`isCatchUpJob`: a fix of a Feature
  under `factory:implement`), so they take none of the fix attempts of the Feature's pull request.
- The job's comment goes on the Feature. When it ends, however it ends, `jobEnded` lets go of
  the catch-up (`endCatchUp`) and moves the run on. Since `caught_up_to` was written as the job
  was queued, one that failed is not tried again until the default branch moves once more; the
  Feature's pull request then meets the conflict as before
  ([The Feature's pull request](#the-features-pull-request)).
- While `catch_up_job_id` is set, `advance` waits on the job. One that ended with its end never
  dealt with, or that was never created once `MISSING_JOB_GRACE_MS` has passed, is let go there
  (`catchUpEnded`) and the run goes on.

**A story Closed or Removed while it is built** (`storyDropped`: its State in the Completed or
Removed category). The children are read again before each step is queued and before the
merge is claimed, and `advance` checks the story in hand too: such a story's row is moved to
`dropped`, its pull request is left open, the Feature is told (`storyDroppedComment`, naming
the pull request) and the loop goes on. Putting `factory:implement` back resumes a dropped row
as a stuck one (`resumeStep`) when the story is open again. A story set back to Proposed is
built on.

**Three seams** for the stories after this one:

- `FeatureImplementer.storyStuck(run, row, reason)` (FR-07): every stuck story comes here
  with its `StuckReason`, and is retried, stopped at or parked
  ([A stuck story](#a-stuck-story-in-a-feature-run)).
- `nextStory` (FR-08), pure, as above.
- `FeatureImplementer.allStoriesBuilt(run, rows)` (FR-09): hands the run to
  `FeatureReviewer.fromImplement` ([The Feature's pull request](#the-features-pull-request)).
  A factory built without the reviewer (`FeatureImplementerDependencies.review` left out, as
  in some tests) ends the phase `waiting` (`factory:awaiting-review`) with
  `allStoriesMergedComment`.

**Restarts.** `start`, called again by intake when `factory:implement` is put back, moves each
stuck row to `resumeStep` (plan again before implement; review again with a pull request;
merge again when it was merging) with its rounds at zero, then calls `advance`. When the
service starts, `resumeAll` calls `advance` for each run in implement and running; the
stuck-tag repair's `standsBehind` does the same for a run with no job queued or running. A
row still waiting on a job that ended (its end was never dealt with) is taken once
(`takeJob`, a conditional update, so of the worker and the repair only one goes on) and its
step queued again; so is one waiting on a job that does not exist, once a minute has passed
(`MISSING_JOB_GRACE_MS`), as a crash between the claim and the job leaves it.

**One at a time.** `start`, `advance` and `jobEnded` hold the run's lock (`RunLock`,
`orchestrator/run-lock.ts`, per run and in process; a holder that calls itself goes straight
in), and the repair skips a run whose lock is held. Across processes the rows hold it: a step
is queued by claiming it first (`claimStep`: no job on the row, not merged, with the new job's
ID), then creating the job with that ID, so two callers cannot queue the same step.

**The pull request watcher** leaves a story's pull request alone while a run building
implement has the story and has not merged it (`PullRequestWatcherOptions.inFeatureRun`,
`FeatureRunStoryRepository.building`): automatic address and the conflict fix do not start
beside the run.

#### Bugs and changes during a run

What people change under a running Feature (story 678) is dealt with by `FeatureRunWatch`
(`orchestrator/feature-run-watch.ts`), its decisions pure in
`orchestrator/feature-run-changes.ts`. The loop asks `FeatureRunWatch.between` in `advance`,
after reading the children and before `nextStory`, and the poll calls `FeatureRunWatch.poll`
after the approvals (`PollerOptions.featureRuns`), so the webhook, which asks for a poll,
reaches it too.

**The record**, on `feature_runs` (migration 0046): `triaged_bugs` and `appended_stories`
(JSON arrays of IDs, each added by one conditional `json_insert`, so of two that find one at
once only one acts: `claimTriage`, `appendStory`), and `plan_withdrawn_at` (`withdrawPlan`).
`start` for plan clears the last two with the approved Plan.

**Bugs of another repo.** A bug whose own repo line names a repo other than the run's
(`namesOtherRepo`) is not the run's: `runsOwn` leaves it out of triage, of `activeBugs`, of
`look` and `undecidedBugs`, and of the one-repo rule at a start. `otherRepoBugs` finds those not
told yet; each gets `otherRepoBugComment` once, recorded in `triaged_bugs`. A bug that names no
repo is the run's.

**Bugs.** A bug's standing is the category of its State (`bugStanding`): Proposed, In Progress
or anything else. `bugsToTriage`: the bugs still Proposed that are not in `triaged_bugs`. For
each, with no job of the bug queued or running, the run claims it; one with a triage on record
already is only recorded. Otherwise the bug is claimed as a tag claims it (`tagsOnClaim`,
`factory:triaging`) and an ordinary triage job is queued (`featureRunId` null, trigger tag
`factory:triage`, under who started the phase): the worker posts it, moves the bug's tags and
notifies (`onFinished`) as for any job, and `jobFeatureBranch` works it from the Feature branch
since the bug's parent's run is in implement or later. A claim whose job cannot be queued
(including a revision conflict on the tags) is released (`releaseTriage`) and tried again.
`poll` does this for every run of `withFeatureBranch()` (implement or later, not finished)
with an approved Plan in the enabled projects, one `withChildren` read each. The bugs in progress
(`bugsThatAre('in-progress')`) go to `nextStory` as `activeBugs`, which builds the lowest ID
first after the story in hand and before the order; such a bug's row has position -1, its
merge comment on the Feature is `featureBugMergedComment`, and it is moved to Resolved as a
story is. `markStarted` is called only for a `story` at its turn, and the stage runner does
not move a bug of a run (`featureRunId` set) when its implement job starts.

**Added stories.** `addedStories`: open, unresolved stories in neither the approved order,
`appended_stories` nor the merged rows. Each is appended once and the Feature told
(`storyAppendedComment`); the loop builds by `buildOrder(approvedPlan.order, appended_stories)`,
which the merge comment's count also uses.

**The Plan.** It stands (`planStands`) while it is among the Feature's children in Approved and
`plan_withdrawn_at` is null. `between` and `poll` record the first time it does not
(`withdrawPlan`, implement only); `nextStory` then answers `wait` (`plan-not-approved`) when a
new story would start, and `waitForPlan` ends the phase `waiting`, tags the Feature
`factory:awaiting-review` and comments (`planWaitComment`). `FeatureRunIntake.waitsForPlan`
and `startOnApproval` accept a run in implement that waits with `plan_withdrawn_at` set, so
`PlanApprovals` finds the Plan approved again by the same gate as the first time.
A Plan edited while it stays Approved counts as withdrawn too: `planEdited` compares the
SHA-256 of its text now with `approved_plan.sha256`, and `planWaitComment` then says it was
edited after approval. Until it is approved again the run's jobs are given no Plan text
(`featurePlan` answers null on a mismatch), as a story's planGate refuses a Plan edited after
its approval. A Plan taken `withoutApproval` is not compared. `PlanApprovals` asks for a
Feature by `featureWaitsForPlan` alone, whatever the Feature's last job was, so a Plan
withdrawn while the run was back in implement for a late bug can be approved again.
`readBuildOrder` is given the Resolved stories as `built` (they may be listed, and need not
be); `approvePlan` stores the new Plan and clears `plan_withdrawn_at`; implement is started
again through `begin`, and `start` and `advance` carry on from the rows, so nothing merged is
built again.

**Pausing.** `nextStory` answers `hold` when a new story would start while the queue is
paused or a drain is in force (`FeatureImplementerDependencies.hold`, the worker's own
`queueHold`). The run stays `running` with its running tag, and is remembered in memory;
`poll` calls `FeatureImplementer.resumeHeld`, which moves each such run on again. After a
restart, `resumeAll` finds it the same way. A story in hand is carried on: its jobs are
queued and wait for the queue as any job does.

#### A stuck story in a Feature run

`storyStuck` (story 677) asks `orchestrator/feature-stuck.ts` (pure) what follows, and acts.

- **The policy** (`stuckPolicy`): the approved Plan's `stuck` line (`approved_plan.stuck`, its
  action, and its retries when it gives them), else the settings `stuckRetries` (1) and
  `stuckAction` (`stop`) for the run's repo (`FeatureImplementerDependencies.stuckSettings`).
- **Retry** (`retryOf`, `decideStuck`). Each reason either names the step its retries are
  counted against and the step that runs, or is not retried. Counted per story and step in
  `feature_run_stories.retries` (JSON, `{ implement: 1, check: 1, merge: 1 }`), reset with the
  rounds when the run resumes at the story. `stage-failed` (unless cancelled, or its stage
  reason is in `NOT_RETRIED_FAILURES`: `new_dependencies` and set-up problems) and
  `no-pull-request` run their step again, `review-unreadable` the review; `plan-rejected` is
  counted against `check` and runs `plan`, with the check's reasons kept in
  `feature_run_stories.plan_rejection` and given to the plan job with the plan it rejected
  (`StoryBuildPart.rejectedPlan`, a section "The plan the check did not approve");
  `not-merged` runs the merge again. `findings-remain` and `conflict` (the rounds were the
  retries), `left-for-person` (an address that changed nothing would answer the same threads on
  the same commit), `abandoned` and `bar` are not retried: the stuck action follows at once. A retry comments on the story
  (`storyRetryComment`) and queues the step as a job of the run.
- **Stop**: as before (the reason on the row, the phase `stopped`, `factory:failed`, the
  comments, with `retriedLine` when retries were made), and the owner notified.
- **Skip** (`park`): the row keeps its `stuck` reason; the Feature's children are read again
  for their links, and `dependentsOf` gives the stories after it in the Build order with a
  Predecessor link to it, or that it names as Successor, followed through each other, leaving
  out merged and parked ones. They go into `feature_runs.parked` (JSON `ParkedStory[]`: the
  story, its title, `stuck` or `dependsOn`, `parkedAt`) with `FeatureRunRepository.park`; each
  is told (`storyParkedComment`, `dependentParkedComment`), the Feature gets the whole list
  again (`featureParkedComment`, a new comment each time), the owner is notified, and
  `advance` goes on. Their States are not touched.
- **The loop with parked stories** (`advance`): a row with `stuck` set is not the story in
  hand; `nextStory` is given the Build order without the parked stories (`withoutParked`).
  When it answers none and `stillParked` (parked, still open under the Feature, not Resolved)
  is not empty, the phase ends `waiting` with `parkedWaitComment` and `allStoriesBuilt` is not
  called.
- **Un-parking**: `start` (the tag put back) empties `parked` (`unpark`) and leaves those
  stories' rows stuck; when `nextStory` reaches one in the Build order, its row is moved to
  `resumeStep` then, so parked stories are built again in the Build order, not in the order
  they were parked.
- **The notification** (`notify`, wired to `Notifier.notifyFeatureRun`): `noticeForFeatureRun`
  words it as a `job-failed` notice on the Feature (`NoticeAbout.workItemId` is the Feature,
  `jobId` null), naming the Feature's owner (its Assigned To, read again), the story with a link
  and the reason; on a Slack app channel the owner is mentioned through `ownerOf` as for any
  failure. It is sent only where failures are switched on.

### The Feature's pull request

Story 679. `FeatureReviewer` (`orchestrator/feature-reviewer.ts`) is the handler of review,
address, fix and release notes (`featurePhaseHandlers({ pullRequest })`), and
`featurePullRequestRoutes` sends their jobs' ends and parts to it by stage, with the run's phase
deciding between it and implement for a stage both have (review, address, fix).

**From implement.** `allStoriesBuilt` calls `fromImplement`, which moves the run from implement
to review (`FeatureRunRepository.enterPhase`, a compare-and-set, so it happens once), moves the
Feature's tags, and opens the pull request; an error stops the run as a phase that cannot start.

**Opening** (`open`, also on `factory:review`). The remote's heads are read
(`WorkspaceManager.remoteHeads`: `git ls-remote --symref` for the default branch and the Feature
branch's head); either missing is an error. The children are read with their State categories,
and `ensureOpen` opens the pull request from `run.branch` into the default branch, not a draft,
with the reviewer `reviewerFor` gives the Feature's owner, or finds the one open from the
branch. It is recorded in `factory_pull_requests` (so the watcher and the stage runner treat it
as the factory's) and on the run (`pull_request_id`, `pull_request_url`, migration `0047`). A new
one gets the label; one found open gets its description again (`updateDescription`). The
description (`featurePullRequestDescription`) leads with the stories still parked
(`stillParked`: `feature_runs.parked` less those closed, removed, resolved or taken out of the
Feature, each with the story it depends on) and the undecided bugs, which share a third of the
room, then lists each merged story and bug with its pull request. The Feature
moves to its type's Resolved State (`resolved_state` records it), is told
(`pullRequestOpenedComment`), and a review of the Feature is queued as automatic.

**The Feature's jobs.** Review, address, fix and release notes are jobs on the Feature, with
`featureRunId` set. `partOf` gives the stage runner a part of role `pull-request`
(`FeaturePullRequestPart`): the branch and pull request, and for review the Plan and the lower
findings of each story's reviews (`feature_run_stories`). The runner works on `run.branch` as the
item's branch, and gives a review the prompt `prompts/review-feature.md` and
`featurePullRequestSection`; the review's summary is also posted on the pull request, as a
closed thread. `jobEnded` comments on the Feature and ends the phase `waiting`, or `stopped`
when the job failed. Then `afterJob` decides what `factory:auto` does next
([factory:auto on a Feature](#factoryauto-on-a-feature)).

**The watcher** (`PullRequestWatcherOptions.featurePullRequests`) finds the run of a recorded
pull request (`FeatureRunRepository.byPullRequest`). It leaves out automatic address for it. A
conflict, with the automatic fix on, calls `queueConflictFix` (enter fix from waiting or
stopped, then a fix job as the factory's), only while the run is in review, address or fix
(`CONFLICT_FIX_PHASES`): a run back in implement keeps its state. Each poll of one still active calls `look`: a run
waiting in a pull-request phase, with an approved Plan, whose children hold a bug in the
InProgress category that has no merged row (`lateBug` is given only the merged rows) goes back to implement, with a row for the bug
after the Build order, and `advance` builds it; the Feature goes back to its first State in
progress that is not its Resolved State (`activeStateOf`, Active), and `resolved_state` is
cleared; when it is merged `allStoriesBuilt` comes back here. A completed or abandoned pull request calls `closed`: completed sets the Feature and each
merged row's item that is still Resolved (`isResolvedState`) to the first State of the
Completed category (`closingMove`). Any other keeps its State, and `featureCompletedComment`
says why, by what the run recorded (`resolved_state`, on the run for the Feature and on the row
for a story or bug): one the run set to Resolved was moved by a person since; one whose type
has no Resolved State was never moved; one the run did not leave Resolved (the move was
refused, or a person set its State as it was merged) is said to be so. Nothing recorded tells
whether an item of a type with no Resolved State is still in the State it had when it was
merged, so such an item is not closed. It then finishes the run, tags
`factory:done`, and deletes the Feature branch when its head is still the merged commit
(`WorkspaceManager.deleteBranch`, `git push --force-with-lease=<ref>:<commit> <url> :<ref>`,
recorded as `factory.branch-delete` by `auditedBranchDeletes`); abandoned stops the run and tags
`factory:abandoned`.

**The guard.** The implementer's `complete` is wrapped in `guardCompletions`: before it sends a
completion it reads the pull request's target and the repo's default branch, and refuses
(`completionRefusal`, comparing without regard to case) one into the default branch, one into
a branch not under `feature/`, or any when the default branch cannot be read. The Feature's own pull request is never completed
by the factory.

### factory:auto on a Feature

Story 680. The decisions are pure, in `orchestrator/feature-auto.ts`; the phases call them.

**Between phases.** `featureAutoNext(phase, { auto, planApproval })` says which phase follows one
that ended waiting for a person: plan after refine, implement after plan only with plan approval
off, nothing else (implement opens the pull request by itself). `featureTagsAfter` turns that
into the Feature's tags, read just before they are written: the next phase's trigger tag in
place of `factory:awaiting-review`. The refiner's `moveTags` and the planner's
`moveFeatureTags(…, { planApproval })` use it, so the chain goes through intake like a person's
tag: who added it is checked (the factory's own app, or the token's owner), and `decideStart`
refuses it with `factoryAutoRefusal` where `allowFactoryAuto` is off. The planner reads
`planApproval` from the settings when its phase ends; the refine comment
(`refineCountNote(…, auto)`) and the owner's notice (`awaitingPerson`) say that plan follows.

**The Plan as written.** `FeatureRunIntake.consider` asks `takesWrittenPlan` for a
`factory:implement` on a Feature tagged `factory:auto` whose run waits at the end of plan, with
`planApproval` off (`FeatureRunDependencies.planApproval`). Then, once the tag has passed every
check (`begin`'s `prepare`, before the claim), the newest Plan that is not Superseded
(`FeaturePlanner.asWritten`, `planGate` with `required: false`) has its Build order read and is
kept with the run as `ApprovedFeaturePlan` with `withoutApproval: true` and an empty
`approvedBy`; an unreadable one is refused (`plan-unreadable`,
`writtenPlanUnreadableComment`). `startOnWord`, a start of implement from the dashboard, takes the
same step (`writtenPlanStep` gives both the `prepare`), and its refusal is a `StartError` that
points to the comment. `planStands(…, withoutApproval)` lets such a Plan stand while it
is under the Feature and not Superseded, so FR-08's watch does not take it for withdrawn.

**What refine changed.** `FeatureRefiner.whatChanged` gives the run's applied and skipped
proposals (`feature_proposals`), the query link (`workItemsQueryUrl`) and the body of the
Feature's last successful refine comment (`commentBody`). `FeaturePlanner.partOf` puts
`refineChangedSection` in `FeatureRunPart.refineChanged` when the Feature carries
`factory:auto`, and the stage runner appends it to the Plan after the Build order was checked
(`withRefineChanged`). The findings are quoted line by line, so `readBuildOrder` never reads a
heading, a numbered line or a fence in them.

**On the pull request.** The review of the whole Feature reports `StageOutcome.story.review`
with the agent's findings (the factory's own conflict and still-running findings left out) and
`pipeline` (`pipelineVerdict` of the run it waited for: `failed`, `passed` or `unknown`).
`FeatureReviewer.afterJob`, after `settle` has left the run waiting, reads the Feature's tags and
`autoSettings` (`allowFactoryAuto`, `fixAndAddressRounds`) and asks `afterFeatureJob`: a review
after a fix or an address; after a review, fix for a failed run, else address for a high
finding, counted in `feature_runs.auto_rounds` (migration `0048`); `stop` once the rounds are
used, and `stop` with the problem `left` at once after an address whose
`StageOutcome.story.unchanged` is set (`addressUnchanged`, bug 691). It moves on with `enterPhase` from `waiting`, so a person's tag at the same moment wins
once; the jobs are automatic and started by `factory`. A stop sets the run `stopped`, tags
`factory:failed`, comments (`roundsOutComment`, or `addressLeftComment` for `left`, which
quotes the threads left for a person as a stuck story's comment does) and calls
`Notifier.notifyFeatureRun` with kind `rounds` (`FeatureRunRoundsNotice`, with `left` set for
an address that changed nothing). `open` sets `auto_rounds` back to 0, and so does `start`
for fix, address and release notes, so a review after a late bug, and any phase a person asks
for (its tag, or Retry through `Intake.retryFeatureRun`, which runs `start`), has the rounds
again. Nothing here completes a pull request: the guard stays as it is.

**What the owner and the run's page are told.** The refiner and the planner pass `chained` in
`FinishedAfter` when `factory:auto` carries the run on; `noticeForJob` then says refine or plan
finished and what follows by itself, in place of "Refinements ready" or "Plan waiting for
approval", and `awaitingPerson` is false, so no Start or Approve button. `featureRunView` gives
`plan.withoutApproval` and `autoRounds`, which the run's page shows.

### The run's record

A Feature run is kept in three tables, made by migrations `0040` to `0049`
(`apps/server/src/db/schema.ts` says what each column holds). None of them is known to the
retention policy ([What is kept, and for how long](#what-is-kept-and-for-how-long)): a run
is carried on by each later tag on its Feature, so its record is kept for good.

| Migration | Adds |
|---|---|
| `0040` | `feature_runs`, one row for each Feature (unique on `project, feature_id`): `id`, `project`, `feature_id`, `feature_title`, `repo`, `phase`, `state` (`running`, `waiting`, `stopped`, `finished`), `started_by`, `phase_started_by`, `phase_started_at`, `children` (the child stories and bugs as last read, JSON) and `children_read_at`, `created_at`, `updated_at` |
| `0041` | `feature_proposals`, one row for each story of a run that refine proposed for (unique on `run_id, story_id`): `id`, `run_id`, `project`, `story_id`, `job_id`, `description` and `acceptance_criteria` (Markdown, null to leave as is), `rev` (the story's revision the job read), `proposed_at`, `status` (`pending`, `applied`, `skipped`, `withdrawn`), `reason` (why skipped), `decided_at`, `applied_rev`. Also `feature_runs.phase_jobs` (the jobs of the phase the run is in, each with its work item), `jobs.feature_run_id` and `jobs.feature_run_reported_at` |
| `0042` | `feature_runs.approved_plan`: the Plan's work item, the revision it was approved at, who approved it, the Build order and the stuck override (`ApprovedFeaturePlan`, JSON); `withoutApproval` for one `factory:auto` took as written |
| `0043` | `feature_runs.branch` and `branch_seen_at` (the Feature branch, without `refs/heads/`, and when the remote first had it); drops `repos.target_branch` |
| `0044` | `feature_run_stories`, one row for each story or bug implement started (unique on `run_id, story_id`): `id`, `run_id`, `project`, `story_id`, `position` (in the Build order, from 0; -1 for a bug), `step` (`plan`, `check`, `implement`, `review`, `address`, `fix`, `merge`, `merged`), `job_id` (the job it waits on), `rounds`, `plan` and `plan_model`, `pull_request_id`, `reviewed_commit`, `verification`, `criteria_met`, `high_findings`, `lower_findings` (JSON, for the review of the whole Feature), `stuck` (why, JSON), `merged_at`, `merged_commit`, `resolved_state`, `started_at`, `updated_at` |
| `0045` | `feature_run_stories.retries` (each step's retries, JSON) and `plan_rejection` (the check's reasons while the plan is written again); `feature_runs.parked` (the parked stories with why, and what each depends on, JSON) |
| `0046` | `feature_runs.triaged_bugs` and `appended_stories` (IDs, JSON) and `plan_withdrawn_at` (when the approved Plan was found no longer Approved) |
| `0047` | `feature_runs.pull_request_id`, `pull_request_url` and `resolved_state` (the Feature's pull request into the default branch, and the State the Feature was set to when it opened) |
| `0048` | `feature_runs.auto_rounds` (the fix and address rounds `factory:auto` started on that pull request since its last review was asked for) |
| `0049` | `feature_run_stories.merging_at` (when a merge of the story was claimed, null otherwise; a claim older than the lease is taken over) |

A finished run started again (`FeatureRunRepository.start`, a story added after the Feature's
pull request was completed and `factory:implement`) gets `branch_seen_at`, `pull_request_id`,
`pull_request_url` and `resolved_state` cleared and `auto_rounds` set to 0, so its first job
makes the Feature branch again from the default branch and the next review opens a new pull
request. Its branch's name, its approved Plan and its story rows are kept: merged stories are
not built again, and the new story is appended to the Build order.

Each table has its repository in `db/`: `FeatureRunRepository` (`db/feature-runs.ts`),
`FeatureProposalRepository` (`db/feature-proposals.ts`) and `FeatureRunStoryRepository`
(`db/feature-run-stories.ts`). The jobs of a run are ordinary rows of `jobs`, with
`feature_run_id` set; the pull requests the run opens are in `factory_pull_requests` as any of
the factory's, and every change the run makes for a person to see is in the audit log as
always.

### Every call a Feature run makes to Azure DevOps

In one place, by when it is made. Each is one of the factory's gateways (`ado/work-items.ts`,
`ado/pull-requests.ts`, `ado/builds.ts`) or a git command on the repo's remote
(`workspace/workspaces.ts`); what the factory takes each to do, and what has been seen live,
is in [What the factory takes Azure DevOps to do](#what-the-factory-takes-azure-devops-to-do)
and [live-checks.md](live-checks.md). `…` is `{organization}/{project}/_apis`; the
`feature-run` area of the live checks (`live/azure-devops/feature-run.ts`) makes each of them
once on a reference Feature, and is not yet run.

| When | Call | Gateway |
|---|---|---|
| Every poll | `POST …/wit/wiql` for the triggered and the running work items, then a batch read of them; a WIQL link query for the parents with a Plan in Approved | `findTriggered`, `findRunning`, `parentsWithChildIn` |
| A phase tag on the Feature, or a start on a person's word | `GET …/wit/workItems/{id}/updates` (who added the tag); `GET …/wit/workitems/{id}?$expand=relations` and `POST …/wit/workitemsbatch` (the Feature and its children, 200 at a time); `GET …/wit/workitemtypes/{type}` for each child type (its States) | `whoAddedTag`, `withChildren`, `typeStates` |
| The claim, and each move of the Feature's tags | `PATCH …/wit/workitems/{id}` with `test /rev` and the whole tag list | `setTags` |
| A State moved: the Feature to Active at a phase, a story to Active at its turn, a story or bug to Resolved once merged, the Feature to Resolved and back, everything to Closed at completion | `PATCH …/wit/workitems/{id}` with `add /fields/System.State` | `setWorkItemState` |
| The owner set at a start, on the Feature and its children | `PATCH …/wit/workitems/{id}` with `add /fields/System.AssignedTo` | `setAssignedTo` |
| Every comment on the Feature, a story or a bug | `POST …/wit/workItems/{id}/comments` | `addComment` |
| Refine: each story's job | The stage's reads of its work item, parent and related items (`getContext`) and its comments (`GET …/wit/workItems/{id}/comments`), as any refine | `getContext`, `listComments` |
| Plan, before its job: writing the proposals | `GET …/wit/workItems/{id}/updates` and `…/comments` (was the story edited or commented on since), then `PATCH …/wit/workitems/{id}` with `test /rev`, the Description and Acceptance Criteria as Markdown | `changes`, `listComments`, `setStoryText` |
| Plan: the Plan work item | `GET …/wit/workitemtypes` (is there a Plan type); `POST …/wit/workitems/$Plan` under the Feature, assigned to the Feature's owner, or `PATCH` of an existing one's Description; `PATCH` of an older one to Superseded | `workItemTypes`, `createChild`, `setDescription`, `setState` |
| The Plan approved, or watched during implement | `GET …/wit/workitems/{feature}?$expand=relations` and a read of each Plan child; `GET …/wit/workItems/{plan}/updates` (who approved, and whether it was edited after) | `childrenOfType`, `changes` |
| A bug under the Feature triaged by itself | A triage job of the bug, with the stage's reads as any triage | `getContext`, `listComments` |
| Implement: the Feature branch | `git ls-remote --symref <url> HEAD refs/heads/*`, and when the branch is missing `git push --force-with-lease=refs/heads/<branch>: <url> <commit>:refs/heads/<branch>` | `ensureBranch` |
| Implement: before each step of a story, and before its merge | `GET …/wit/workitems/{feature}?$expand=relations` and `POST …/wit/workitemsbatch` (is the story still open) | `withChildren` |
| Implement: each story's jobs (plan, check, implement, review, address, fix) | The stage's reads as any job; `git fetch` and `git push` of `factory/wi-<id>`; the pull request into the Feature branch opened with `POST …/git/repositories/{repo}/pullrequests` (after `GET` of the open ones on the branch), its reviewer `PUT …/reviewers/{id}`, its label `POST …/labels` and its work item link; a review's threads (`POST …/threads`) and its look for the pipeline run (`GET …/build/builds`, then the run's timeline, and for a failed run the logs of its failed steps, `GET …/build/builds/{id}/logs/{logId}`), which address makes too | `findOpen`, `ensureOpen`, `addLabel`, `addThread`, `latest`, `issues`, `failedSteps` |
| Implement: merging a story | `GET …/pullrequests/{id}` (the merge status, the head, the target); `git ls-remote` of the story's branch, which must be at the commit reviewed (bug 793); for the guard (`guardCompletions`), `GET` of it again and `git ls-remote --symref <url> HEAD` (the default branch); `PATCH …/pullrequests/{id}` with `isDraft: false` for a draft; `PATCH …/pullrequests/{id}` with `status: completed`, `lastMergeSourceCommit`, `transitionWorkItems: false` and `deleteSourceBranch: true`; then `GET` again until it reads as completed | `getState`, `remoteHeads`, `publish`, `complete` |
| Review: the Feature's pull request | `git ls-remote --symref <url> HEAD refs/heads/*` (the default branch and the Feature branch's head); `POST …/pullrequests` from the Feature branch into the default branch, or `GET` of the open one and `PATCH …/pullrequests/{id}` with its `description`; its reviewer, label and work item link | `remoteHeads`, `ensureOpen`, `updateDescription`, `addLabel` |
| Review, address, fix and release notes on the Feature | The stage's calls as for a story's pull request: its threads, replies and their status, the pipeline run and its log, the conflicts (`GET …/pullrequests/{id}/conflicts`) | `listOpenThreads`, `replyToThread`, `setThreadStatus`, `failureLog`, `failedSteps`, `listConflicts` |
| Each poll while the Feature's pull request is open | `GET …/pullrequests/{id}` (status, merge status, votes) | `getState` |
| The pull request completed | The States as above, then `git ls-remote` of the Feature branch and `git push --force-with-lease=refs/heads/<branch>:<commit> <url> :refs/heads/<branch>` | `deleteBranch` |

## Renamed projects and repos

Everything the factory keeps about a project or a repo refers to it by name: its settings and
overrides, its jobs, the pull requests and branches in `factory_pull_requests` and
`factory_pushes`, its Feature runs in `feature_runs`, the reference suite's runs, the Slack
tables, and the webhook addresses in
the credential store, whose names carry the level (`slack-webhook-url@Project/Repo`). The
`projects` and `repos` rows also keep the Azure DevOps ID (`ado_id`, unique) and the names
they had before (`former_names`), since migration `0033`.

Discovery (`orchestrator/discovery.ts`) compares what it has with what Azure DevOps lists, by
ID, first for the projects and then for each project's repos. What to change is decided by
`directoryChanges` (`orchestrator/renames.ts`, pure):

- an entry known only by name is given the ID Azure DevOps lists for that name, which is how
  the projects and repos recorded before the IDs were kept get theirs. So does an entry whose
  ID Azure DevOps no longer lists, when a new one takes its name: a repo deleted and made
  again under its old name keeps its settings, as it did before the factory knew IDs;
- an entry whose ID is listed under another name is renamed. Names are compared without regard
  to case, as Azure DevOps compares them, so a rename that changes only the case is made too.
  The renames are ordered so that one which frees a name comes before one which takes it;
- a rename onto a name the factory has for an entry that keeps it, two entries trading names
  among them, is not made. It is a sentence in the result (`DiscoveryResult.notes`), which
  Settings shows above the projects (`refreshNotes`), and a warning in the log.

`DirectoryRecords` (`db/renames.ts`) makes each rename in one transaction: the row, every
table in its `NAMED` list (a table added with a project or repo column is added there), the
webhook addresses, and an audit entry, `factory.rename`, by the factory, with the old name and
the ID. A project's row is copied under the new name and the old one removed, since `repos` and
`setting_overrides` refer to it by name. A webhook address is sealed to its name
(`credentials/contexts.ts`), so it is opened and sealed again under the new one
(`CredentialStore.renameWithin`); one stored with another master key cannot be opened, and
stays under the old name to be entered again. The audit log is not changed: its entries keep
the names they were written with.

A rename waits while a job of that project or repo is running, which would go on writing under
the old name, and is made at a later refresh. A queued job is renamed with the rest and runs
under the new name.

A repo's former names are how a work item that names it by one still finds it
(`SettingsRepository.resolveRepo`): its current name is matched first, so a former name
another repo has taken finds that repo. A project's former names are only shown.

## The tags that say a stage is running

Each stage has a tag of its own that a work item carries while the factory works on it:
`RUNNING_TAGS` in `apps/server/src/orchestrator/tags.ts`, from `factory:triaging` to
`factory:writing-release-notes`. People see them in
[The tags the factory sets](using-the-factory.md#the-tags-the-factory-sets). The rules are
pure functions in `orchestrator/transitions.ts`:

- **Set** in two places only. `tagsOnClaim(tags, stage)` sets the stage's tag when a job is
  queued: by intake for a trigger tag, by `Intake.startStage` for a start from the
  dashboard, by `JobActions.retry` for a retry, and by the pull request watcher for an
  automatic address (`factory:addressing`). `tagsOnAutomaticReviewQueued` sets
  `factory:reviewing` when implement has succeeded and the worker queues a review by
  itself, in the same write that takes `factory:implementing` off.
- **Read** through one function, `isRunning(tags)`: true for any of the nine, and for
  `factory:running`. `detectTrigger` uses it (no trigger is acted on meanwhile), as do
  `Intake.startStage` and the watcher's "busy". The query that finds triggered work items
  (`AdoWorkItems.findTriggered`) leaves out an item that carries any of the nine, with one
  `NOT [System.Tags] CONTAINS '<tag>'` for each, from `ALL_RUNNING_TAGS`.
- **Cleared** with the statuses. Every transition (`tagsOnSuccess`, `tagsOnFailure`,
  `tagsOnCancel`, `tagsAfterAutomaticReview`, `tagsOnPullRequestFinished`, and the next
  `tagsOnClaim`) takes off all nine and the four status tags before it adds its own. The one
  exception is `tagsOnRelease`, which undoes a claim whose job could not be stored (below):
  it takes off the running tag the claim added and gives back what the claim took off.
- **`factory:running`** (`LEGACY_RUNNING_TAG`) is what every stage set before. It is in
  `ALL_RUNNING_TAGS`, so it is read and cleared as above, and in no place is it set. An
  install upgraded in the middle of a job therefore finishes that job normally: the worker
  takes the old tag off when the job ends. It is not in `STATUS_TAGS` any more, which now
  holds only what an item carries when no job is running on it.
- A stage's running tag is a different word from its trigger (`factory:plan`,
  `factory:planning`), and tags are compared whole, so neither is taken for the other. That
  Azure DevOps compares a tag whole in a `CONTAINS` on `System.Tags`, as the query assumes
  for the trigger tags already, is not needed for this: an item that is running is left out
  by its running tag whichever way that goes, and intake checks the tags again itself.

The dashboard derives nothing from these tags: a job's state on its page, the board and
the pills come from the job's own status in the database.

### Intake's claim, and what it does when a step fails

`Intake.claimAndQueue` starts a stage for a work item, from a trigger tag, a start from the
dashboard or the approval of a plan, in this order:

1. **The claim.** `setTags` at the revision intake read, with `tagsOnClaim`: the trigger
   goes and the running tag comes. The claim comes first because it is what keeps two
   pollers, or a poll and the dashboard, from both starting the stage: Azure DevOps takes
   only one change at that revision. A revision conflict answers `conflict`, and the next
   poll looks again. Any other failure changed nothing: the trigger is still on the item,
   and the error is passed on; the next poll tries again.
2. **The job.** `JobRepository.create`. Its write waits for any transaction in progress
   (see [The order of the service's writes](#the-order-of-the-services-writes)), so a
   busy database no longer fails it; a full disk, say, still can.
3. **When the job cannot be stored,** the item is given its tags back, as the pull request
   watcher does, so that it is not left with a running tag and no job: such an item is
   skipped by every poll and refused by the dashboard. `tagsOnRelease(before, claimed,
   current)` (pure) takes off what the claim added and gives back what it took off, the
   trigger included, and leaves anything a person changed meanwhile. It is set first at the
   revision the claim made; after a revision conflict the item is read again and the tags
   worked out again, three tries in all. With the trigger back, the next poll tries again.
   A start from the dashboard added no trigger, so the item is simply as it was.
4. **When the tags cannot be given back either,** the trigger is gone and no job exists.
   Intake then says so on the work item with `notQueuedComment` ("Sigil Factory could not
   queue the **plan** stage: its job could not be stored, and the work item's tags could
   not be put back as they were."), which says to remove the running tag if the item still
   has it and to add the trigger tag again. It uses `addComment`, the call every notice
   uses. If even the comment cannot be posted, the failure is logged, and the stuck-tag
   repair below takes the running tag off later and comments then.

The error that stopped the job is passed on in every case: the poller logs it, and the
dashboard answers 500. Creating the job first, held until the claim is made, was weighed
and not chosen: it needs a job state the worker does not start and a schema change, and a
job to remove when the claim then fails, which can fail too. The tests in
`orchestrator/intake.integration.test.ts` make the claim fail, the job fail, an edit come in
between, and the tags and the comment fail after it.

### The stuck-tag repair

A running tag can outlive its job: intake claimed the item and the job could not be stored,
and the tags could not be given back either (see above), the process was killed between finishing a job and moving the tags,
or `moveTags` gave up after three revision conflicts. Such an item is left out by
`findTriggered` and refused by `startStage` for good. `StuckTagRepair`
(`orchestrator/stuck-tag-repair.ts`) repairs it, and the poller runs it at most once every
`stuckTagRepairIntervalMs` (10 minutes; the first poll after a start runs it):

1. `AdoWorkItemGateway.findRunning` asks WIQL for the items of each switched-on project that
   carry any of `ALL_RUNNING_TAGS` (the same query as `findTriggered`'s, with `CONTAINS`
   joined by `OR` instead of `NOT CONTAINS`, first page of 200, oldest change first) and
   reads them with `System.ChangedDate`. The live check `running-query` ran this query
   against Azure DevOps on 26 November 2026 (see [live-checks.md](live-checks.md)).
2. `JobRepository.latestForWorkItems` gives each item's latest job and whether any of its
   jobs is queued or running, in one query per hundred items.
3. `decideStuckTag` (`orchestrator/stuck-tags.ts`, pure) first leaves an item another
   factory may own, since two factories can share a project with different repos switched
   on: one whose Description or Repro Steps name a repo (`findWorkItemRepo`) that
   `resolveRepo` says is not switched on here, whatever jobs are on record, and one that
   names no repo and has neither a job nor a Feature run here on record
   (`StuckTagRepairOptions.featureRunOnRecord`). A Feature names no repo of its own, so it
   counts by its run. It then leaves an item with an active job,
   always; an item that changed less than `stuckAfterMs` (15 minutes) ago, which covers the
   moment between a claim and its job; and one whose last job finished, or was created,
   less than that ago, which covers the moment between a job's end and its tags. Otherwise
   it clears every running tag and gives the status `tagsAfterStuck` says: awaiting review
   after a success or any automatic review, nothing after a cancel, failed after a failure
   or with no job on record. The latest job counts only when it can be the one the tag was
   set for (`jobBehindTags`): of the stage a running tag names, or any job for the old
   `factory:running`. A job of another stage is an earlier one, such as the plan before an
   implement whose job was never stored, so the item is treated as having no job behind the
   tag, and the comment names no job. A success never starts the next stage, even with
   `factory:auto`.
4. The repair checks `hasActiveJob` again, sets the tags at the revision it read (a
   conflict leaves the item for the next run), then posts `stuckTagComment` once and
   records `factory.stuck-tag` in the audit log with the tags cleared and set, and the job
   behind the tag and its status (null when there is none). Tags go first so that a comment that cannot be posted is not tried
   again.

A Feature in a [Feature run](#feature-runs) carries its running tag for as long as its
stories' jobs run, which may be long after the Feature's own job ended. So between the two
checks of step 4 the repair asks the run (`StuckTagRepairOptions.featureRuns.standsBehind`,
`FeatureRefiner`): while a job of the run is queued or running the tag is left. When all
have ended and nothing ended the phase, as after a crash between a job's end and the
Feature's comment, the run ends the phase itself and moves the tags, and the repair leaves
the item; when the run queued no job at all, it is stopped and the tag is the repair's to
clear.

## The audit log's hash chain

The code is in `apps/server/src/audit`. `chain.ts` (the encoding, the hash, the check),
`export-plan.ts` (file names, what is new, comparing with a database) and `report.ts`
(stored state, the admin command's words) have no I/O. `writer.ts` appends, `integrity.ts`
checks and exports, `schedule.ts` runs both daily, `command.ts` is the admin command's edge.

### The encoding, version 1

Each row of `audit_log` has `chain_version`, `prev_hash` and `hash`. The chain follows
`id`, never `at`: the clock can be set back.

```
hash = SHA-256( prev_hash + "\n" + canonical text ), as 64 lower-case hexadecimal digits
```

over the UTF-8 bytes. `prev_hash` is the `hash` of the entry with the next lower ID, and
sixty-four zeros (`000…0`) for the first entry of a log. The canonical text of version 1
is seven lines joined by a line feed (`\n`, U+000A), with no line feed after the last:

```
v1
<id>          decimal, no leading zeros
<at>          Unix milliseconds, decimal
<actor>       a JSON string
<action>      a JSON string
<target>      a JSON string, or the word null when there is none
<detail>      canonical JSON, or the word null when there is none
```

A JSON string is written as JavaScript's `JSON.stringify` writes it: in double quotes, with
`"` and `\` escaped, the control characters below U+0020 as `\b \f \n \r \t` or
`\u00XX` in lower-case hexadecimal, a lone surrogate as `\uXXXX`, and every other
character as itself (not escaped, so non-ASCII text is hashed as its UTF-8 bytes).
Canonical JSON is the value with no white space at all, an object's members sorted by key
in ascending order of UTF-16 code units (JavaScript's default string sort), arrays in
their own order, strings as above, and numbers as `JSON.stringify` writes them. The detail
that is hashed is the detail as stored, which is what the value handed to
`AuditLog.record` reads back as after `JSON.stringify` and `JSON.parse`.

For example, the first entry of a log, with ID 1, written at 1795521600000 by `setup`,
action `account.create`, target `ana` and no detail, is hashed from

```
0000000000000000000000000000000000000000000000000000000000000000
v1
1
1795521600000
"setup"
"account.create"
"ana"
null
```

and has the hash `a388b77aa23a66f8b3e4392bfd787f031095c62964653a8b13afe9036aaa5063`. With
`printf` and `sha256sum` this can be checked by hand (`printf '%s' "$text" | sha256sum`).
The same vector, and a second entry with a detail, are fixed in `chain.test.ts`. The
encoding is never changed: a different one would get `chain_version` 2, and version 1
would go on being checked as above.

### Writing

Everything that adds an entry calls `appendAuditEntry` (`writer.ts`): `AuditLog.record`,
inside a settings change's transaction or on its own (see
[A change and its audit entry](#a-change-and-its-audit-entry)), and the master key rotation
inside its own transaction. It reads the newest entry, works
out the new entry's ID (one more) and hash, and inserts it with a single statement that
does nothing if the log has gained an entry since:

```sql
insert into audit_log (...) select ... where not exists (select 1 from audit_log where id >= <new id>)
```

SQLite runs a statement as a whole, so of two writers (two requests, or the service and
the admin command) one inserts and the other finds no row written, reads the new end and
tries again. Appends in one process also queue behind each other. No transaction is held
open across an `await` in the service: on the pooled connections that would make every
other write in the process wait for it. Handed a transaction (`tx`) instead of the
database, the same function runs inside it, where the write lock is already held, and the
entry is committed or rolled back with the caller's work.

### Action names

Every action the service records is in `AUDIT_ACTIONS` (`packages/shared/src/audit-actions.ts`),
whose type `AuditAction` types `AuditEntry.action`, the settings records of
`api/scoped-settings.ts` and the action constants written with `appendAuditEntry` directly
(`audit/chain.ts`, `retention/policy.ts`, `credentials/rotate-master-key.ts`, with
`satisfies AuditAction`). The dashboard's labels (`AUDIT_LABELS` in `apps/web/src/format.ts`)
are a `Record<AuditAction, string>`, so an action without a label fails `npm run typecheck`.
`appendAuditEntry` itself takes any name, since the chain is tested with made-up ones; an
entry with a name the dashboard does not know is shown as stored. The factory's own
changes are recorded through typed wrappers (`orchestrator/audited.ts`): each wrapper's map
of method to description `satisfies Describers<Port>`, so a key that is not a method of the
port, after a rename say, is a type error instead of a lost entry, and each describer gets
the method's own argument and result types. The signature wrappers (`orchestrator/signed.ts`)
are typed the same way (`Replacements<Port>`).

### Entries from before the chain

`openDatabase` calls `sealUnchainedEntries` after the migrations, so the service and the
admin command both do it before they can write. Entries with no hash are chained in ID
order, a thousand to a transaction; the transaction that seals the last of them also
appends `audit.chain-start` with how many entries there were (`sealed`, `firstId`,
`lastId`). A run that is stopped keeps the batches it committed and the next one carries
on; a second process waits for the write lock and then finds nothing to do. Until they
are all sealed, `appendAuditEntry` refuses to write after them.

### Checking

`ChainVerifier` takes entries in ID order, a page at a time, and stops at the first
problem: an entry with no hash (`unsealed`), an unknown `chain_version`, a hash its
content does not give (`edited`), an ID that does not follow the last by exactly one
(`gap`), or a `prev_hash` that is not the last entry's hash (`broken-link`).
`AuditIntegrity.verify` feeds it 1,000 rows at a time outside any transaction and yields
between pages. The first entry is accepted when:

- its `prev_hash` is the sixty-four zeros (the log starts at its first entry); or
- a `retention.audit` entry further on in the same chain has `lastHash` equal to that
  `prev_hash` and a `lastId` below the first entry's ID (the retention policy removed
  everything before it); or
- the first entry's ID is inside a `retention.audit` entry's range (`firstId` < ID ≤
  `lastId`). This is a removal that was stopped after its record was written and before
  every row was deleted: the record claims more than has gone. Everything missing is still
  something the record said it would remove, so the log is accepted and reported as a
  removal that has not finished. The next run writes its own record for what is left
  (`lastHash` is then the hash of the last entry it removes) and the second rule applies.

Anything else missing from the start is `missing-start`. Because the retention policy can
remove the start of the log while a check is reading it, a check that finds a problem
while the lowest ID moved is run again.

### The audit export

The export folder is the setting `audit/export-folder`, set only by `set-audit-export`.
Each export writes two files, with exclusive create (`wx`), entries first:

- `audit-<first ID>-<last ID>.jsonl`, IDs padded with zeros to twelve digits so that names
  sort in log order. One entry per line, oldest first, each line a JSON object with the
  members `id`, `at`, `actor`, `action`, `target`, `detail`, `chainVersion`, `prevHash`
  and `hash` in that order, no white space, and a line feed after every line. At most
  5,000 entries to a file.
- `audit-<first ID>-<last ID>.checkpoint.json`: `version` (1), `file`, `firstId`, `lastId`,
  `lastHash` (the hash of the last entry in the file), `entries` (how many), `exportedAt`
  (ISO time) and `sha256` (of the entries file's bytes). An export counts once its
  checkpoint exists.

How far the export has got is read from the checkpoints in the folder (the highest
`lastId`), never from the database, so a rewritten database cannot move it. The next
export takes the entries after that. It writes nothing when there are none, or when all
of them are `audit.export` entries: each export records itself with one, and exporting
that alone would write another, for ever, so it waits for the next entry of any other
kind. The first new entry must carry the last checkpoint's `lastHash`, and the new entries
must check out; otherwise the export refuses and writes nothing. The one break it accepts
is a database whose oldest entry lies beyond the last exported one because the retention
policy removed entries while no folder was set. An entries file left without a checkpoint
by a run that was stopped is accepted if it is byte for byte what the export would write
now; any other file of the same name is an error for a person to resolve.

The check against an export (`verify-audit --against`, every check while a folder is set)
reads each entries file, checks it against itself and its checkpoint, and then against
the database: an exported entry still in the database must have the same `hash`; one that
is gone must lie before a start that a removal record anchors. A checkpoint whose entries
file is no longer there is compared by its `lastId` and `lastHash`. Since a hash covers
everything before it, one equal hash vouches for the log up to that entry.

The database remembers the last export (`audit/export-state`) for the dashboard and for
the retention policy, which removes audit entries only up to that ID while a folder is
set, and the last check (`audit/verification`). Both are rows of `operational_state`, not
of `settings`: they are the factory's record of its own running (see
[Configuration and operational state](#configuration-and-operational-state)). The folder,
which is configuration, is a row of `settings`, and `set-audit-export` writes it and its
`settings.audit-export` entry in one transaction.

## The factory's comments

A [rerun with feedback](using-the-factory.md#revising-a-result-with-feedback) has to tell
the factory's own comments on a work item from people's. The author cannot say: the
factory posts as whoever owns its token, and that person may write feedback too. The rules
are in `apps/server/src/stages/feedback.ts` (`isFactoryComment`), with no I/O.

- **The marker.** `AdoWorkItemGateway.addComment` ends every comment it posts with a line
  of its own, `[//]: # (sigil-factory)`. It is a Markdown link reference definition, which
  renders as nothing, so a reader does not see it and someone copying the rendered comment
  does not copy it. A comment is the factory's when its last line is exactly the marker.
  The marker quoted, or followed by anything else, does not count. The marker never
  changes with the deployment's name: it is what says "this comment is the factory's",
  whatever the factory was called when it posted it. Every comment on a work item has
  carried it since reruns with feedback were added; a stage's result, a notice and a
  refusal all go through that one method. Comments on a pull request (review findings and
  replies) carry no marker. Nothing reads them back as the factory's: the address stage
  gives every open thread to the agent, whoever wrote in it. What keeps the factory's own
  reports out of that list is their status, not a marker: see
  [Replies on a pull request](#replies-on-a-pull-request).
- **A comment with the marker** may carry any name and any signature. Its result footer is
  matched as "*any name*, *stage* stage. Prompt …, repo at …." and its link to the job as
  "Open this job in *any name*", where a name is any run of 1 to 180 characters on the
  line: a name is at most 60 characters, and each may take up to three in a comment (see
  below). Its last visible line, the one above the marker, may be a signature line,
  whatever it says. Today's name and signature are never consulted, so a work item whose
  history holds comments under "Sigil Factory", under an earlier name and under today's is
  read the same way whichever name is set now, and after a reset. A notice with the marker
  is the factory's by the marker alone; its words are not looked at.
- **Comments from before the marker**, and any whose marker was lost, are known by their
  shape, and only under the name the factory had then, "Sigil Factory" exactly. A stage's
  result starts with one of the result headings (`## Refinement`,
  `## Implementation plan` and so on: `RESULT_HEADINGS`, made from the stages' own headings),
  carries the footer line "Sigil Factory, *stage*
  stage. Prompt …", and has nothing under the footer but what the factory adds there: the
  approval note, the note that a review is queued, the link to the job. A notice starts
  with one of the factory's fixed openings ("Sigil Factory could not finish the", "Sigil
  Factory cancelled the", "Sigil Factory did not start", "Sigil Factory could not queue
  the", "Claude's usage limit was reached during the"). The notices are written with the
  same openings (`NOTICE_OPENINGS` in `stages/feedback.ts`), so a change to one also
  changes which old comments are known as the factory's. A result that someone pasted and
  wrote under, or quoted, is therefore a person's comment. The wildcard for the name is
  not used here on purpose: without the marker, a person's comment that merely looks like
  a result under some other name would be taken for the factory's. So a comment posted
  under a custom name whose marker was then lost (edited away by a person) is read as a
  person's comment. Keep the old openings in the list for as long as old work items
  matter.
- **The previous result** of a stage is the last comment with that stage's shape
  (`stageResultComment`), used when the job's own record cannot give it. What is given
  back to the agent is what sits between the heading and the footer: the footer, the
  approval note, the link to the job, the signature and the marker are all under it and
  are left out.
- **In an agent's task**, the same two functions decide how a comment is headed
  (`commentSource`, called by `renderTask` in `stages/prompts.ts`). A comment the factory
  posted is headed "*name* (the factory's own comment, from its *stage* stage)", or without
  the stage for a notice, for a marked comment that is no longer a result, and for a footer
  that names a stage the factory does not have; *name* is what the deployment is called
  today, whatever the comment's own footer says. The author Azure DevOps gives, who is the
  owner of the factory's token, is left out. A person's comment is headed with its author.
  The name goes in as plain text, since the task is not Markdown for a reader, with the tags
  of the factory's blocks defused (`defuseBlocks`). There is no second rule for whose
  comment it is: what a rerun leaves out of the feedback is what a task heads as the
  factory's. Each prompt in `apps/server/prompts` has one sentence about that heading.

### The deployment's name and signature in what the factory writes

A deployment may give the factory a name and a signature of its own (see
[Branding](using-the-factory.md#branding)). Both are an administrator's text that ends up
inside Markdown which Azure DevOps renders, so neither goes in as typed.

- **Where the name is read.** Once for a job in the worker (`WorkerOptions.factoryName`)
  and once in the stage runner (`FactoryStageRunnerDependencies.factoryName`), and once
  for each refusal (`IntakeOptions.factoryName`) and each cancel from the dashboard
  (`JobActions`). `startFactory` gives all four the same function, which reads the
  setting. From there the name is an argument: the functions that build the text
  (the pure modules in `stages/`, `orchestrator/automatic-review.ts`,
  `orchestrator/notices.ts`) take it and have no I/O. A name that cannot be read is
  logged and the default is used (`factoryNameFrom`), so no comment is lost for it.
- **Escaping.** `literalText` in `stages/feedback.ts` puts a backslash before every ASCII
  punctuation mark, which Markdown reads as the mark itself. The text therefore cannot
  open or close emphasis, a link, a code span, a tag, a heading, a list or a quote, cannot
  be the marker, and cannot contain "*name*, *stage* stage." unescaped, so a name cannot
  imitate a footer. Letters, digits, spaces and non-ASCII characters are unchanged, so
  with no name set every comment is byte for byte what it was. On a work item
  `escapeForComment` then turns the remaining `&` and `<` into entities as it does for
  the whole comment (see the next section): `\<` is stored as `\&lt;`, shown as `<`.
  One mark needs more: Azure DevOps reads `!7` as pull request 7 before it reads the
  Markdown, and an escaped one breaks a work item comment (seen live, see
  [live-checks.md](live-checks.md#work-items-and-comments)). So a `!` before a digit is
  also followed by a word joiner (U+2060), which has no width. A name or signature
  character can therefore take three characters in a comment, which is the bound the
  any-name shapes allow.
  A commit message is plain text, so the name goes into it as typed.
- **The signature line** has one fixed shape, `signatureLine`: a line of italics that
  begins with an em dash and a space, `_— text_`, with the text escaped as above. It is
  the last visible line of a comment: under the result's footer, the approval note and
  the link to the job, and above the marker. The shape is what lets `stageResultComment`
  leave it out of an earlier result without knowing what it says, and tell it from the
  footer, which is italics too.
- **Where the signature is added.** In one place for each kind of comment, so that none
  can miss it: `signedWorkItems` and `signedPullRequests` in `orchestrator/signed.ts`
  wrap the two gateways in `startFactory` and sign whatever goes through `addComment`,
  `addThread` and `replyToThread`. The signature is read for each comment. A pull
  request's description and a commit message go through other methods and are not signed.
- **The commit's author** is the name too (`user.name`), at the address that never
  changes, `sigil-factory@noreply.invalid`. The name is one argument to git (`execFile`,
  no shell). `gitAuthorName` in `apps/server/src/workspace/git-author.ts` first removes what git
  would drop or refuse: `<`, `>` and control characters anywhere, and dots, commas,
  colons, semicolons, quotes, backslashes and spaces at either end. A name with nothing
  left commits as Sigil Factory, because git refuses an empty name.

Comments under a plain and a hostile name and signature were posted through this code to
the live service, read back and looked at in a browser on 25 November 2026, and the
`branded-comments` live check covers the round trip; a whole job under a custom name has
not run live. See [live-checks.md](live-checks.md#work-items-and-comments).

Two columns on `jobs` record a rerun: `feedback_comments` is how many comments the agent
was given (null when the job is not a rerun, 0 for a rerun with no new comments), and
`previous_job_id` is the earlier job whose result was revised (null when the result came
from the work item's comment because the job was no longer on record). It is not a foreign
key: the retention policy may remove the earlier job, and the job's page then says so
instead of linking to it. The stage runner writes both when the job starts, so they are
there for a job that later fails.

The `feedback-comments` live check has passed: the marker survives Azure DevOps storing and
returning a comment, and renders as nothing. If that ever changes, the shape rules still
recognise every comment the factory posts under the name Sigil Factory; under another
name they would not, which is one more reason to run that check after a change here.

### Replies on a pull request

The address stage answers inside the reviewers' threads, and the factory starts no open
thread to report on its own work. The decisions are pure functions in
`apps/server/src/stages/address.ts`; `replyInThreads` in `stages/publishing.ts` makes the calls.

**The calls** (`apps/server/src/ado/pull-requests.ts`, `PullRequestGateway` in
`orchestrator/ports.ts`):

| Method | Request | Body |
|---|---|---|
| `addThread` | `POST …/pullrequests/{id}/threads` | `{ comments: [{ parentCommentId: 0, content, commentType: 1 }], status }`, and `threadContext` for a line. `status` is 1 (active) unless the thread is asked for as `closed` (4) |
| `replyToThread` | `POST …/pullrequests/{id}/threads/{threadId}/comments` | `{ content, parentCommentId, commentType: 1 }`. The parent is the thread's first comment: the lowest comment number `listOpenThreads` read in the thread, or 1 when it read none |
| `setThreadStatus` | `PATCH …/pullrequests/{id}/threads/{threadId}` | `{ status }`: 1 active, 2 fixed, 4 closed |

All use `api-version=7.1`. A status is sent as its number and read back as its name;
`listOpenThreads` returns the threads whose status reads `active` or `pending`. The audit
log records a reply as `factory.pull-request-comment` and a status change as
`factory.pull-request-thread`.

**Reading the agent's answer** (`parseAddressAnswer`). The address prompt asks for one
entry for each thread, headed "**Thread 3 (`file`, line 42): changed.**". The parser reads
the answer line by line:

- A heading is a line that starts with "Thread" and a number, after an optional list
  bullet (`-`, `*`, `+`, `1.`), Markdown heading marks or emphasis marks, in any case, and
  goes on with a place in brackets, a colon, a comma, a dash, a full stop or nothing. "Thread 3 was
  answered above" is a sentence, not a heading. A line inside a fenced code block is never
  a heading.
- The outcome is what stands after the colon (or a dash with a space on each side), up to
  the first full stop, colon, comma or emphasis mark. `changed`, `fixed` and `code changed`
  read as changed; `answered`, `not changed`, `unchanged` and `no change` as answered;
  anything that begins with `left` as left for a person. The words have to stand alone:
  "changed nothing" is not `changed`, because a thread is resolved on that word.
- An entry's text is the rest of the heading's line and every line after it, up to the
  next heading, the Verification heading (in bold, as a Markdown heading, or followed by a
  colon) or the end. Indentation that all of its lines share is taken off, so an entry
  written as a list item reads as plain paragraphs. What comes before the first heading
  belongs to no thread.
- Nothing is guessed. A thread with no entry, a heading with an outcome the parser does
  not know, a heading that names several threads ("Threads 3 and 5: changed."), and a
  heading whose place is not in brackets all leave their thread with no outcome; such a
  heading still ends the entry before it, so no thread is given another's text. An entry
  for a thread the agent was not given is dropped. Of two entries for one thread the first
  counts.

**What is posted** (`planAddressReplies`, `threadReply`, `addressedNote`), only after the
push succeeded, or when the agent changed no files and nothing needed pushing:

1. For each thread with an outcome, in the order the threads were given: a reply in that
   thread holding `**Changed.**`, `**Answered.**` or `**Left for a person.**`, the entry's
   text as the agent wrote it, and the line "_name, address stage._". Then, if the outcome
   is changed and the change was pushed, the thread is set to `fixed`. A thread whose
   reply could not be posted is not resolved.
2. If no thread at all has an outcome: the whole answer once, as a general thread with
   status `closed`.
3. The work item comment: the whole answer as before, led by how many threads were
   replied to and resolved, how many had no readable entry, how many replies or status
   changes failed, and whether the fallback was used. A failed call is logged and counted;
   it never fails the job.

The entry is Markdown and may quote the reviewer. It is posted as written: a pull request
comment is not passed through `escapeForComment`, as no other pull request comment is.

**What a later address job is given.** `listOpenThreads` returns every active thread,
whoever started it. Of what the factory posts on a pull request:

- a review's findings, and a review posted whole, are active threads. They are meant to
  be addressed, so that is right;
- the test stage's report and the address stage's fallback are posted `closed`, so they
  are never listed;
- an address reply is a comment inside a reviewer's thread, not a thread. While that
  thread is active the next job is given it with everything said in it, the reply
  included: that is the conversation the agent has to continue;
- the pull request's description is not a thread.

The live checks `thread-reply`, `thread-resolve` and `thread-closed` cover the three calls
and passed on 25 November 2026; a whole address job with replies in threads has not run
live. See [live-checks.md](live-checks.md#pull-requests).

### How Azure DevOps treats a comment's text

Seen on the live service in November 2026, by posting comments and reading them three ways.
The three do not agree, so check the web page before calling something a fault.

- **What is stored** (`text` from the comments API) has been through an HTML sanitiser. A
  raw `<` that starts something tag-like is destructive, even inside a code span:
  `` `Map<string, List<int>>` `` is stored as `` `Map>` ``, and `<button class="x">` as
  `<button class=x>`. So `escapeForComment` in `apps/server/src/ado/work-items.ts` escapes
  `&` and `<` in everything the factory posts. Escaped text is stored whole (with `"` and
  `>` turned into entities too), and the factory decodes it when it reads a comment back.
- **The web page** decodes the entities before it renders the Markdown, so an escaped code
  sample shows as it was written, in a code span, a fenced block or prose.
- **`renderedText` from the API** does not decode inside code, so it shows `&lt;` there.
  Nothing the factory does reads it. Do not use it to judge how a comment looks.

One fault is Azure DevOps's own and has no fix on our side: the web page removes the text
` class=…` up to the next space, in prose and after a tag's name in code. A code
sample such as `<button class="btn">go</button>` shows as `<button`, and in a code span the
closing backtick goes with it. The stored text is whole, so the factory reads it correctly,
and other attributes (`style`, `id`, `href`, `className`) are shown. No entity for `class`,
`=` or the quotes survives storage, so the only way round it would be to change the code
that is shown, which is worse.

## The Azure DevOps client's reading of an answer

`AdoClient.request` (`apps/server/src/ado/client.ts`) reads every answer the same way. A
status that is not 2xx is an `AdoHttpError` with that status, after the retries for 429
and 503. A 204 is success with no value. For any other 2xx, `readAnswer` decides from the
status, the content type and the body:

| Answer | Read as |
|---|---|
| 203, whatever it carries | A refused credential: `AdoHttpError` with status 401, "the credential was not accepted (received a sign-in page instead of JSON)". Azure DevOps answers a rejected token with its HTML sign-in page under this status |
| Any other 2xx with an empty body (nothing, or only white space), whatever its content type | Success with no value: the call resolves to `undefined` |
| Any other 2xx with a body whose content type is not JSON | A refused credential, as for a 203: this is the sign-in page under a 200 |
| Any other 2xx with a JSON body | The parsed body |

The second row is new. Deleting a comment in a pull request's thread answers 200 with an
empty body, and the client used to report that as a refused credential although the
comment was deleted (seen on the live service). The body is now read
as text once and parsed from that text. Two things follow for every caller:

- A call that expects a value and is answered with an empty 2xx gets `undefined` where it
  used to get the 401 error. None of the calls the factory makes is known to be answered
  that way, but a caller that reads a field of the answer would then fail with a
  `TypeError` instead of an `AdoHttpError`, and a check that treats "no error" as "the
  credential works" would pass on an empty answer.
- An answer with a JSON content type and an empty body used to fail in the JSON parser and
  is now success with no value.

## What the factory takes Azure DevOps to do

The behaviour of the service that the code and both fakes of it rest on, where it is not
already said with the code above (the credential, the comments' text, replies in threads,
the review's wait). Which of it has been seen on the real service, and when, is in
[live-checks.md](live-checks.md); when a live run shows otherwise, change the code, both
fakes and the contract they are held to (`orchestrator/gateways.contract.ts`), and this
section.

**Projects and repos** (`ado/directory.ts`, which discovery lists them with)

- Every project (`GET _apis/projects`) and every repo of a project (`GET …/git/repositories`)
  is listed with its ID, a GUID, which a rename does not change; a repo read by its name
  (`GET …/git/repositories/{name}`) has the ID it is listed with. Discovery refuses an answer
  without one. See [Renamed projects and repos](#renamed-projects-and-repos).

**Branches** (no call of the API: the factory reads and makes branches with git)

- The factory takes it that a pull request is created into any branch the repo has
  (`targetRefName`), and that `getState` then reads that branch as its `targetBranch`; that
  `git ls-remote --symref <url> HEAD refs/heads/<branch>` names a branch of Azure Repos by
  its whole name; and that Azure Repos honours a push with an empty lease
  (`--force-with-lease=refs/heads/<branch>:`), accepting it for a branch the repo does not
  have and refusing it for one it has. See [A job's Feature branch](#a-jobs-feature-branch).

**Work items and tags**

- Tags are set by replacing the whole list at a revision (`setTags`), never merged; a
  change at a stale revision is refused with a conflict and changes nothing.
- A tag comes back as it was written, so `factory:implementing` reads as that; the factory
  compares tags without regard to case either way.
- The query for triggered items ends with one `NOT [System.Tags] CONTAINS '<tag>'` clause
  per running tag, ten of them joined with `AND`, and a tag with two hyphens
  (`factory:writing-release-notes`) is matched whole.
- `GET …/wit/workitems/{id}?fields=…`, the short read of a work item (`getWorkItem`, and the
  batch reads of the triggered and running items), asks for its title, type, tags,
  description, Repro Steps (`Microsoft.VSTS.TCM.ReproSteps`) and `System.AssignedTo`. Assigned
  To comes back as an identity with its `id`, `displayName` and `uniqueName`, the sign-in name,
  which for a person in Entra ID is their email address; it is left out when nobody is
  assigned. The notifier mentions the owner in Slack by that address. Repro Steps are asked
  for of every type: a type without the field, such as a User Story, comes back without it and
  no error, and a Bug's come back as the HTML their editor stores, with `&nbsp;` after
  `Repo:` where the editor wrote one. Intake reads the repo from them when the description
  names none (`findWorkItemRepo` in `orchestrator/repo-reference.ts`).
- `GET …/wit/workitems/{id}?$expand=relations`, the one read of a work item a stage is given,
  returns every field the work item has and leaves out a field with no value. A Bug's
  Repro Steps (`Microsoft.VSTS.TCM.ReproSteps`) and System Info
  (`Microsoft.VSTS.TCM.SystemInfo`) come back as the HTML their editor stores, which the
  factory turns into text; its Severity (`Microsoft.VSTS.Common.Severity`) as the text the
  process names it with, such as "2 - High"; and Priority (`Microsoft.VSTS.Common.Priority`)
  as a number. A work item type without them, such as a User Story, simply has none, and
  a stage's task leaves each out.
- A work item with a `System.LinkTypes.Hierarchy-Reverse` relation has its parent read whole
  as well, `GET …/wit/workitems/{parent}` with no field list (so that `multilineFieldsFormat`
  comes back), beside the batch read of the linked items' titles: one call more. Its
  Description and Acceptance Criteria, and the work item's own, are read by their format in
  `multilineFieldsFormat`, field by field: `markdown` (any case) is the Markdown with its
  entities decoded, anything else HTML turned into text. A parent read that fails with an HTTP
  error is left out and logged, and the stage runs without it.
- The related work items (every work item link but `System.LinkTypes.Hierarchy-Reverse`,
  `System.LinkTypes.Hierarchy-Forward` and the `System.LinkTypes.Remote.*` links to another
  organization) are read after the batch read of the linked items' titles, types and states:
  `GET …/wit/fields` once, which lists the organization's fields with their data `type`
  (`html` and `plainText` are multi-line; `history` is the discussion), and
  `GET …/wit/workitemtypes/{type}` once for each type among them, which lists the type's
  `fields` in order and its `states` with their `category` (Proposed, InProgress, Resolved,
  Completed, Removed). Then each item chosen (`ado/related-items.ts`: requirements first,
  none in a Removed state, at most the setting's number) is read whole,
  `GET …/wit/workitems/{id}` with no field list, so that `multilineFieldsFormat` comes back.
  An item the batch leaves out, or whose read fails with an HTTP error, is not read; a type or
  the fields whose read fails with an HTTP error leave the stock fields to read the text from,
  with a warning in the job's log. Not yet seen live: the `related-context` live check is
  written for it. Assumed and to be checked: that a type's answer carries its fields and states
  with no `$expand`, and that a custom HTML field is listed in `wit/fields` as `html`.
- A field kept as Markdown is sanitised as HTML when it is written through the API: a bare `&`
  is stored as `&amp;`, a bare `<` or `>` as `&lt;` or `&gt;`, something that looks like a tag
  (`<string, number>`) is dropped, an allowed tag (`<b>`) is kept, and text written already
  escaped is kept as written. Seen live on 27 November 2026 for `System.Description` and
  `Microsoft.VSTS.Common.AcceptanceCriteria`. So Markdown is read back with its entities
  decoded, and the factory writes it with `&` and `<` escaped (`escapeForMarkdownField`, as
  a comment is escaped), which comes back whole: seen live the same day, a plan holding
  `Map<string, number> &`.
- Who added a tag is the change's `System.AuthorizedAs`, carried forward through the
  history (see [Who the factory is](#the-azure-devops-credential-a-token-or-a-service-principal)).
- A deleted work item is answered with 404 when read by its number (not 401, 403, or a 200
  with a deleted flag), which is what makes the watcher stop looking at its pull request.

**A work item's State and owner** (`ado/work-items.ts`, the `WorkItemStateGateway` port,
story 671; not yet checked live as the factory makes the calls, see
[live-checks.md](live-checks.md#not-verified-live))

- `GET …/wit/workitemtypes/{type}` lists the type's `states`, each with its `name` and its
  `category` (Proposed, InProgress, Resolved, Completed or Removed), in the order of the
  process's workflow, so that the first state of a category is the one a person would move
  the item to first: New then Approved for a Product Backlog Item's Proposed, Active for a
  User Story's InProgress (`typeStates`, parsed by `typeStatesOf` in `ado/type-states.ts`).
- In the Agile process a User Story's and a Feature's Resolved is in the InProgress category,
  after Active; only a Bug's Resolved is in the Resolved category (read live on 5 December
  2026: User Story and Feature New, Active, Resolved, Closed, Removed; Bug New, Active,
  Resolved, Closed). So a type's Resolved State is not found by its category alone
  (`resolvedStateOf`, under [A work item's State and owner](#a-work-items-state-and-owner)).
  Both fakes give these types these States (`ado/process-shapes.ts`), and the contract has
  the case.
  It is the call the related work items' types are read with, and like it has not run live.
  A type the project's process does not have is answered with 404. A type whose States
  cannot be read is judged by Agile's names, so a failure here stops nothing.
- `PATCH …/wit/workitems/{id}` with `add /fields/System.State` moves a work item of any type
  to that State (`setWorkItemState`). It is the patch a Plan is moved with (`setState`), with
  no `test` of the revision: the State is set whatever else changed meanwhile. The answer is
  the work item whole, from which the State, the type, the revision and the owner are read
  back. The change makes a new revision, which the history gives with `System.State`'s old and
  new value under the factory's identity; the tags are left as they were, and the worker,
  which reads the work item again before it moves the tags on, is not put out by it.
- A State the type does not have is refused with the status 400 and a rule error
  (`TF401320: Rule Error for field State …`), and nothing is changed; so is one a rule of the
  process does not allow from where the item is. The gateway throws the refusal as it is, and
  `moveWorkItem` (`orchestrator/work-item-states.ts`) reports it in a comment.
- `PATCH …/wit/workitems/{id}` with `add /fields/System.AssignedTo` and a sign-in name as the
  value assigns the work item to the person Azure DevOps finds by that name, whoever it was
  assigned to; an empty value assigns it to nobody (`setAssignedTo`). Read back, the field is
  the identity with its `id`, `displayName` and `uniqueName`, as on any read, and left out for
  nobody. A work item was created with its Assigned To given this way in the `work-item` live
  check, and a plan's work item is created the same way (`createChild` with
  `NewPlanItem.assignedTo`, the owner of the work item it is under, by `writePlan`); a `PATCH` of it on a work item that exists, an empty value, and a name the directory
  does not have (taken to be refused with a rule error; neither fake refuses one) have not
  been seen.

**A story's text written by the factory** (`ado/work-items.ts`, the `StoryTextGateway` port,
story 673; not yet checked live, see [live-checks.md](live-checks.md#not-verified-live))

- `PATCH …/wit/workitems/{id}` with `test /rev`, then for each field given an `add` of
  `/fields/System.Description` or `/fields/Microsoft.VSTS.Common.AcceptanceCriteria` with the
  Markdown, `&` and `<` escaped (`escapeForMarkdownField`), and an `add` of
  `/multilineFieldsFormat/<field>` set to `Markdown` (`setStoryText`). It is the patch a
  Plan's Description is written with, for a second field and with the revision tested. A
  field left out is not touched. A revision that has moved on is refused as the tags' write
  is (`isRevisionConflict`) and thrown as `RevisionConflictError`; nothing is written then.
- A change to `Microsoft.VSTS.Common.AcceptanceCriteria` is in the work item's updates as
  any field's is, with its old and new value; `changes` marks such a revision `criteria`.
- `POST …/wit/workitemsbatch` gives a child's `Microsoft.VSTS.Common.AcceptanceCriteria`
  when it is asked for beside the snapshot's fields, as HTML or Markdown as stored, and
  leaves it out for a type without the field. A type without it (the Basic process's Issue)
  is taken to refuse a write of it; the factory then reports what Azure DevOps answered and
  keeps the proposal.
- `{organization}/{project}/_workitems?_a=query&wiql=<WIQL, percent-encoded>` opens the
  query editor with that query and its results, saving nothing. Taken from how the web
  portal builds the address of an unsaved query; whether a Markdown comment keeps the link
  whole, with its `&`, is part of what is not yet seen.

**A work item's children** (`ado/work-items.ts`, the `ChildWorkItemSource` port, story 672;
not yet checked live as the factory makes the calls, see
[live-checks.md](live-checks.md#not-verified-live))

- `GET …/wit/workitems/{id}?$expand=relations` gives a Feature with a relation of the type
  `System.LinkTypes.Hierarchy-Forward` for each child, whose `url` ends in the child's
  number: the read `childrenOfType` makes for a plan's work item, and `getContext` for the
  links. It has no field list, so every field is there, `System.State` and
  `System.AssignedTo` among them.
- `POST …/wit/workitemsbatch` with the children's `ids`, `$expand: relations` and
  `errorPolicy: omit` gives each child with every field and its relations, a field with no
  value left out, and `null` in place of a child that was deleted or may not be read. A field
  list beside `$expand` is refused, so none is sent (story 674; before it, the snapshot's
  fields and `System.State` were asked for, as `findTriggered` does). It takes at most 200
  IDs, so more children are read 200 at a time.
- A child's relations hold its Predecessor links as `System.LinkTypes.Dependency-Reverse`
  and its Successor links as `System.LinkTypes.Dependency-Forward`, each `url` ending in the
  other work item's number; a link between two children is on both, one end each, and the
  factory reads it from either (`predecessorLinks`). A child's Description and Repro Steps come as HTML and are read as text, as intake
  reads a tagged work item's, so the repo each names is found the same way.

**Plans kept in work items** (`ado/work-items.ts`, the `PlanItemGateway` port; none of it
seen live yet: the `plan-item` and `plan-task` live checks are written for it)

- `GET {project}/_apis/wit/workitemtypes` lists the types of the project's process by
  `name`; the factory finds the plan type in it without regard to case. The plan stage,
  implement and the Health screen read it; so does the reference suite.
- A child is created with `POST wit/workitems/$<type>` and a JSON patch holding the Title,
  the Description with `&` and `<` escaped, `/multilineFieldsFormat/System.Description` set to `Markdown`, the Tags,
  the parent's area and iteration, and a `System.LinkTypes.Hierarchy-Reverse` link to the
  parent. It is created in the type's first state: Draft for the Plan type, New for a Task.
  A later `PATCH` of the Description sends the format again.
- Read back, the work item's `multilineFieldsFormat` says `System.Description` is
  `markdown` (any case), and the Description, its entities decoded, is the Markdown as
  written; one without it is HTML and is turned into text.
- A work item's children are the `System.LinkTypes.Hierarchy-Forward` relations of
  `?$expand=relations`; their types come from one batch read.
- `GET …/wit/workitems/{id}/updates` lists every revision, paged by `$top` and `$skip`,
  each with `rev`, `revisedBy`, `fields[…].newValue` and `oldValue`; the change's time is
  `System.ChangedDate`, its state change `System.State`, and who made it
  `System.AuthorizedAs` carried forward, as for a tag. A change is an edit when it changes
  `System.Description` or `System.Title`. A comment on the work item does make a revision
  (seen live on 26 November 2026), which is why the gate counts only those two fields. A
  change to `Microsoft.VSTS.Common.AcceptanceCriteria` is marked apart (`criteria`), for a
  Feature run's proposals, and is no edit to the gate.
- `GET …/wit/workitems/{id}?asOf=<ISO time>` (`textAsOf`) answers with the work item as the
  revision in force at that time left it, with that revision's `multilineFieldsFormat`, so
  its Title, Description and Acceptance Criteria are read as `getContext` reads them now. A
  rerun with feedback asks for the time its previous result's comment was posted (or the
  previous job finished, when the comment is not found) and compares the three fields with
  the work item as it is (`workItemChanges` in `stages/feedback.ts`, bug 749). A read that
  fails is logged, and the agent is told the factory could not tell what changed.
- The work items with a child of a type in a state are found with one WIQL link query,
  `SELECT [System.Id] FROM WorkItemLinks WHERE ([Source].[System.TeamProject] = @project AND
  [Source].[System.Tags] CONTAINS '<tag>') AND ([System.Links.LinkType] =
  'System.LinkTypes.Hierarchy-Forward') AND ([Target].[System.WorkItemType] = '<type>' AND
  [Target].[System.State] = '<state>') MODE (MustContain)`, whose `workItemRelations` name
  each pair, with a row of no `rel` for each source itself; the factory keeps the sources of
  the rows with the child link, each once.
- A pull request's `closedBy` (`id`, `displayName`, `uniqueName`) and `closedDate` say who
  completed or abandoned it, and when.
- The admin command's `create-plan-type` relies on `work/processes` at api-version 7.1: a
  process is made with `parentProcessTypeId`; a type with `name`, `color` and `icon`; a
  state with `name`, `stateCategory` and `color` but no `order`, which is refused
  (VS403085); and a new type's default states are removed by their IDs. The refusal of
  `order` and the default states were learned from a run against the live service, in
  which the type was made for an inherited Agile process; the command as it is now has
  not been run live. Moving a project onto a process has no REST API.

**Pull requests**

- A pull request is opened ready for review by sending `isDraft: false` in the same
  `POST …/pullrequests` that opens a draft with `isDraft: true`. A reviewer, the label and
  the work item link are added to a ready one exactly as to a draft (`PUT …/reviewers/{id}`
  and so on).
- A pull request opened with `workItemRefs` is linked to the work item: the item gets an
  `ArtifactLink` named `Pull Request` to `vstfs:///Git/PullRequestId/{project ID}%2F{repo
  ID}%2F{number}`, and `GET …/pullrequests/{id}/workitems` lists the item, its ID as a string.
  Once (pull request 224 in a test repo, on 4 December 2026) Azure DevOps opened one without
  that link, so after creating a pull request `ensureOpen` reads its work items list and, when
  the item is not on it, adds the link to the work item itself
  (`PATCH …/wit/workitems/{id}` with `/relations/-`), naming the repo and project by the IDs
  the creation answered with (`repository.id`, `repository.project.id`). A link that is
  refused, or a list that cannot be read, is reported as `workItemLink: 'failed'`, not thrown,
  like the reviewer; a refused link that is on the list when it is read again counts as made.
  An added or missing link is recorded with the `factory.pull-request` audit entry and logged;
  a missing one is said in the stage's comment on the work item.
- A vote cannot be cast on a draft: Azure DevOps answers "You cannot vote on draft pull
  requests." So automatic address can start only once a pull request is published, or in a
  repo set to open ready pull requests.
- The label is added with `POST …/pullrequests/{id}/labels` and `{ name }` at API version
  7.1, by a credential that may contribute to pull requests; adding one the pull request
  already has is accepted and adds no second one.
- `GET …/pullrequests/{id}`, under the project and the repo's name, reads a pull request
  also once it is completed or abandoned. Its `status` is `active`, `completed` or
  `abandoned` in lower case (anything else is read as active), and a draft is `active`.
- Its `reviewers` each carry `id`, `displayName`, `uniqueName` and `vote`: -5 for "Waiting
  for author", 0 for none. Someone who votes without having been asked to review appears
  among them. A reviewer's `id` stays the same from one read to the next, which "once per
  vote" rests on, and their `uniqueName` is the sign-in name `whoAddedTag` gives for the
  same person, which the list of people allowed to start jobs is matched against.
- A group among the reviewers has `isContainer: true` and repeats a member's vote, so
  leaving groups out loses no vote.
- An abandoned pull request is not found by the search for active pull requests on its
  branch. A pull request that does not exist is answered with 404, and one whose repo was
  deleted is taken to answer the same.
- The same read carries `mergeStatus` by its name (`notSet`, `queued`, `conflicts`,
  `succeeded`, `rejectedByPolicy`, `failure`; a number is read as the enum's position, and
  anything else as `notSet`) and `lastMergeSourceCommit.commitId`, the head of the branch
  when the merge was last tried. The service works the merge out by itself, some time after
  either branch moves: a new pull request, or one whose branch was just pushed, reads as
  `queued` or `notSet` before `conflicts` or `succeeded`, and keeps the last answer and its
  commit until it has tried again. It does not always try again when only the target branch
  moves (bug 754): the answer it keeps can be of an earlier head of the target.
- The same read carries `lastMergeTargetCommit.commitId`, the head of the target branch the
  merge was last tried with (`targetCommit`), and `lastMergeCommit.commitId`, the merge commit
  it made then (`mergeCommit`). A pipeline run of `refs/pull/{id}/merge` builds that merge
  commit: on 9 December 2026, run 667 of the Rust repo's pipeline had as its `sourceVersion` the
  `lastMergeCommit` of pull request 364, which it was queued for.
- `PATCH …/pullrequests/{id}` with `mergeStatus: 'queued'` alone (`restartMerge`, the web
  page's "Restart merge") has the service work the merge out again with the heads of both
  branches as they are, and the merge status reads `queued` until it has. The fix stage
  restarts the merge before it decides, and the watcher when the target branch has moved on.
- `GET …/git/repositories/{repo}/refs?filter=heads/{branch}` (`branchHead`) lists every
  branch whose name begins with the filter, each with `name` (`refs/heads/…`) and `objectId`,
  its head; the branch is picked out by its whole name.
- `GET …/pullrequests/{id}/conflicts?excludeResolved=true` lists the files of a pull request
  in conflict, each with `conflictPath` from the root of the repo with a leading slash, while
  its merge status is `conflicts`; a conflict of some kinds of rename may have no
  `conflictPath`, and is left out.
- `PATCH …/pullrequests/{id}` with `status: 'completed'`, `lastMergeSourceCommit.commitId`
  and `completionOptions: { transitionWorkItems, deleteSourceBranch }` completes a pull
  request (`PullRequestGateway.complete`, story 675; seen live by `feature-run-story-merge`).
  The factory takes it that `transitionWorkItems: false` leaves the linked work items in the
  State they have, where Azure DevOps would otherwise move them to a finished one; that the
  answer comes before the merge is done, so the pull request may still read as `active` in
  it; and that a pull request that does not exist answers 404. A completion at a commit other
  than the pull request's `lastMergeSourceCommit` is refused (409, TF401192) with either
  credential. **It does not take a refusal for a branch that moved on:** Azure DevOps takes a
  push into the pull request a moment after it lands, and a completion at the commit the pull
  request still reads was, as the app, answered `active` (with a token, refused). It was never
  done: the pull request took the push in and stayed active (bug 793). So implement on a
  Feature reads the story's branch with `git ls-remote` just before it completes, and
  completes only while the branch is at the commit reviewed; otherwise it looks again later,
  when the pull request reads the new head and the story is reviewed again. Both fakes refuse
  a completion at another commit and answer one sent before a push is taken in (`sourcePushed`,
  `pushSource`) as the app was answered. The port's type takes only `false` for
  `transitionWorkItems`: a pull request into a Feature branch is a story's, and the story is
  not finished until the Feature is. Both fakes complete at once and move no work item. The
  audit log records it as `factory.pull-request-complete`, with the commit and the two
  options. Implement on a Feature calls it once a story clears the bar; the stage runner's own
  gateway type leaves it out.
- `PATCH …/pullrequests/{id}` with only `isDraft: false` publishes a draft
  (`PullRequestGateway.publish`, story 676; not seen live), which implement on a Feature does
  before it completes one. The factory takes it that a draft cannot be completed (both fakes
  refuse it with 400), that publishing one already published changes nothing, and that
  `isDraft` is read back on the pull request (`PullRequestState.isDraft`). The audit log
  records it as `factory.pull-request-publish`.
- `PATCH …/pullrequests/{id}` with only `description` writes a pull request's description
  again (`PullRequestGateway.updateDescription`, story 679; not seen live), cut by
  `fitDescription` as on create. The Feature's pull request has its description written again
  when it is found open. The factory takes it that a pull request that does not exist answers
  404, and that the description is read back as written; both fakes do so, held by the
  contract. The audit log records it as `factory.pull-request-description`.

**Pipelines**

- A run started by a push to a branch (`refs/heads/factory/wi-<id>`) reports the branch's
  head as its `sourceVersion`, the full 40-character ID, equal to the commit git checks
  out. A run on the merge ref (`refs/pull/<id>/merge`) reports the merge commit there, and
  `sourceBranch` set to that ref; a run started for a pull request carries the head it
  merged in `triggerInfo['pr.sourceSha']`, and always in its `parameters`, a JSON text, as
  `system.pullRequest.sourceCommitId`. A run cancelled as it started, and one refused when it
  was queued, had no `pr.sourceSha` (seen live on 27 November 2026), so the factory takes the
  head from `parameters` when `triggerInfo` lacks it. If neither gives it, a merge-ref run
  cannot be matched to the commit under review, and the review says so (see
  [The review's wait for the pipeline](#the-reviews-wait-for-the-pipeline)).
- A run Azure DevOps refused to start, because its pipeline is not valid (a YAML error, or a
  secure file or other resource it may not use), is `completed` and `failed` with no steps:
  its timeline is answered with 204 and no body, and why it was refused is in the run's
  `validationResults`, each a `result` (`error`, `warning`) and a `message`. Seen live on 27
  November 2026. The failure log a fix is given and the issues `AdoBuilds.issues` reads are
  then those messages, under the step "Starting the run (the pipeline was not valid)".
- A run's `status` goes from `notStarted` through `inProgress` to `completed` between looks.
- A finished step's record in the run's timeline carries its errors and warnings in
  `issues`, a succeeded step's warnings included, and the run's result stays `succeeded`
  for warnings. A warning is on the task's record only, not repeated on the job's. A file
  and line given to the `task.logissue` logging command come back in the message text, as
  `src/main.ts(1,1): warning CODE: text`, without the issue's `data`. A scanner that only
  writes a SARIF file or an artifact records nothing there. `AdoBuilds.issues` reads them, and
  the live check `timeline-issues` holds it to this; no stage gives them to an agent since the
  review's agent stopped being given the pipeline's result.
- The failed steps an address job is given, and a review's finding for a failed run names
  (story 712, `AdoBuilds.failedSteps`),
  are the timeline's records of `type` `Task` whose `result` is `failed`, in the order the
  timeline lists them. Each record has an `id` and a `parentId`: a task's parent is the record
  of `type` `Job` it ran in, whose `name` is the job's display name (with a matrix, the
  platform, such as "Desktop (Windows)"); a job's parent is its `Phase`, and a phase's its
  `Stage`. A task's `log.id` names its log, read with `GET …/build/builds/{id}/logs/{logId}`,
  which answers `{ count, value }` with one line of text per entry, each starting with an
  ISO timestamp that the factory strips. Only the logs of the steps passed on are read (at
  most 5), and only their last 150 lines are kept. A step with no `log` has none. Seen live on
  6 December 2026 (`failed-steps`), on runs of a matrix pipeline in the Sigil project. A run with no timeline
  (one refused before it started) has no failed steps. Both fakes are held to this by the
  contract (`gateways.contract.ts`).
- The command a failed step ran (bug 738, `stepCommand` in `ado/step-command.ts`) is read from
  the head of the same whole log, before only its end is kept, for `failedSteps` and for the
  fix stage's `failureLog`. A Command line task (`script:` in YAML) logs "Generating script.",
  "Script contents:", the script's lines, then a line of `=` around "Starting Command
  Output"; the lines between are its command. Other tasks log each program they start on a
  line beginning `[command]`; the last of these is taken, leaving out the Bash task's
  `bash -c pwd` probe and the temporary script it runs (`…/_temp/<guid>.sh`), since the Bash
  task (`bash:`) logs no script contents. Such a step has no command, and the agent is told
  to find it by name in the repo's pipeline definition. Seen live on 8 December 2026: the
  Command line task's head in run 551 of Sigil Factory CI, the Bash task's in a run of another
  repo's pipeline, and the check `failed-step-command`. Both fakes read the command from their
  logs with the same function, and the contract holds them to it.

**Release notes**

A completed pull request leaves a commit on the target branch whose message begins "Merged
PR" and its number. The release notes agent is told to look for that and for commits that
name the work item, and to say so when it finds neither, so a wrong assumption shows as
notes that say the change could not be found, not as wrong notes.

**The reference suite** (only the admin command's `reference-suite` relies on these, none
of them seen live yet)

- `GET {project}/_apis/wit/workitemtypes` lists the types the project's process has, by
  `name`, and a work item of any of them is created as a User Story or a Bug is, with
  `POST wit/workitems/$<type>` and a JSON patch of its fields.
- A first push to an empty repo creates the branch, and Azure DevOps takes it as the
  repo's default branch.
- A branch is deleted by updating its ref to forty zeros from the commit it is at, as the
  live checks delete theirs.

**Service hooks**

A service principal in the Contributors group may not create a subscription: Azure DevOps
answers 403 "Edit Subscription". Webhooks are optional, because the factory polls; to use
them with the app, give it "Edit subscriptions" for service hooks, which Project
Administrators have (see [integrations.md](integrations.md)).

**The reader credential's check** (`ado/access.ts`, the `AccessGateway` port, story 896; see
[The reader credential](#the-reader-credential))

- Azure DevOps offers no way to read a personal access token's own scopes (the token
  lifecycle API takes an Entra token, not the token). The check probes them with five changes
  that cannot succeed, each with nothing in it, of something that cannot exist (the empty GUID
  `00000000-0000-0000-0000-000000000000` is written `0…0` here):

  | Scope | Probe | Answer with the scope (400) |
  |---|---|---|
  | Work Items (Read & write) | `PATCH _apis/wit/workitems/2147483647`, `[]` as `application/json-patch+json` | "At least one operation is required for Apply." |
  | Code (Read & write) | `POST _apis/git/repositories/0…0/refs`, `[]` | "The collection must contain at least one element" |
  | Pull Request Threads (Read & write) | `POST _apis/git/repositories/0…0/pullRequests/1/threads`, `{}` | "Value cannot be null. Parameter name: comments" |
  | Wiki (Read & write) | `POST _apis/wiki/wikis`, `{}`, with no project | "A team project Id or name is required" |
  | Build (Read & execute) | `POST 0…0/_apis/build/builds`, `{}` | "The guid specified for parameter projectId must not be Guid.Empty" |

  None can change anything, whatever the answer: the repo, the pull request, the project and
  the work item cannot exist, and the wiki has no project to be made in. A token without the
  scope is refused for the token, 401 or 403. Anything else (404, 5xx, no answer) is no answer,
  and the reader's access is shown as not known. The 400s were seen live with a full-scope
  token and with an Entra token; a read-only token's 401 or 403 has not been seen yet. Not
  usable as probes, seen live: `workitems/0` answers 404 with an HTML page; `build/builds`
  with no project answers 400 with VS800075, a message that does not say the change itself was
  refused; a page of a wiki that cannot exist and `release/releases` answer 404.
- A service principal has no scopes, so it is judged by its permissions:
  `POST _apis/security/permissionevaluationbatch` with `alwaysAllowAdministrators: false`,
  for every project it can list, of every action that is not a read in three namespaces, as
  `GET _apis/securitynamespaces` listed them on 11 December 2026 (the names are in
  `ado/access.ts`). The tables are a snapshot, not read at run time: an action Azure DevOps
  adds later is not asked about until a table has it. The live check `reader-permissions`
  reads the three namespaces and fails naming any action that is neither in a table nor left
  out on purpose (`actionsNotInTables`):
  - Git repositories (`2e9eb7ed-3c0a-47d4-87c1-0ffdd275fd87`), on `repoV2/<project id>`:
    every bit but Read (2) and Advanced Security: view alerts (65536), from Administer (1) and
    Force push (8) to Manage permissions (8192) and the bypasses (128, 32768); on
    `repoV2/<project id>/<repo id>` the same but Create repository (256) and Enterprise Live
    Migration (524288), which are the project's.
  - CSS, the area nodes (`83e28ad4-2d72-4ceb-97b0-c7726d5502c3`), on every node of the
    project's area tree: Edit this node 2, Create child nodes 4, Delete this node 8, Edit work
    items in this node 32, Manage test plans 64, Manage test suites 128, Edit work item comments
    in this node 512. A node's token is its parent's, a colon, and its own:
    `vstfs:///Classification/Node/<root>:vstfs:///Classification/Node/<child>`. The tree is read
    with `GET {project}/_apis/wit/classificationnodes/areas?$depth=10`. A node that says it
    has children (`hasChildren`) but was given none is past that depth: the nodes below it are
    not checked, and a reader with no write found is said to be not fully checked, naming it.
  - Project (`52d39943-cb85-4d7f-8fa8-c6baac873819`), on
    `$PROJECT:vstfs:///Classification/TeamProject/<project id>`: every bit but View
    project-level information (1), View test runs (512) and Bypass project property cache
    (524288), among them Delete and restore work items 8192, Start a build 32 and Bypass rules
    on work item updates 1048576.

  The answer's `evaluations[].value` says whether each is allowed, and is matched to what was
  asked by namespace, token and bit, in batches of 100 for each project. A wrong token is
  answered `false`, not refused, so a mistake here would miss a warning; the live check with
  the factory's own service principal, which may write, searches everything to show the tokens
  are right.
- The search makes 8 requests at a time (`CONCURRENT_REQUESTS`): a project's repos and area
  tree, then its batches before the next project is read. It starts no more once a write is
  found, as one is enough to warn. An organization of 20 projects, each with 8 repos and 25
  area nodes, is about 120 requests. How far it has got is kept as it goes (`PermissionSearch`),
  so at the check's deadline a write already found still says the reader can write, and
  otherwise the check says how many projects were not looked at.
- What is not checked, for either kind: the scopes of Packaging, Release, Service Connections,
  Test Management, Variable Groups and the rest for a token; for a service principal, the
  permissions of the Build, Release, Library and service connection namespaces of their own,
  branch-level Git permissions (`repoV2/<project>/<repo>/refs/...`), iteration nodes, and the
  organization's own settings. A reader with none of what is checked is shown as "No write
  access found", never as read-only.
- Who the reader is comes from `connectionData`, as for the factory's own identity.

**Discovery** (`discovery/ado-discovery.ts`, read by `discovery/shapes.ts`; see
[The discovery tools](#the-discovery-tools))

- Code Search and work item search answer at the organization's search service, not at
  the organization: `https://almsearch.dev.azure.com/<org>` for `https://dev.azure.com/<org>`,
  and `https://<org>.almsearch.visualstudio.com` for `https://<org>.visualstudio.com`
  (`searchOrganizationUrl`). For any other address, such as a server of one's own, the factory
  does not know it, and a search is answered as refused without a request.
- `POST _apis/search/codesearchresults` takes `searchText`, `$top`, `$skip` and `filters`
  with `Project` and `Repository` lists, and answers with a `count`, an `infoCode` (0 for a
  full answer) and `results`, each with its `path`, `project.name`, `repository.name`, its
  `versions` (the branch searched, `branchName`, and the commit, `changeId`) and an entry under
  `matches.content` for each place the words are. It searches a repo's default branch.
- `POST _apis/search/workitemsearchresults` takes `filters` with `System.TeamProject`, and
  answers each work item with its `fields` in lower case (`system.id` as text) and its `hits`,
  each passage marked with `<highlighthit>`, which the factory takes out.
- `GET _apis/git/repositories`, at the organization, lists every project's repos the
  identity may read, each with its `project` and `defaultBranch` (`refs/heads/…`), which an
  empty repo does not have.
- `GET …/git/repositories/{repo}/refs?filter=heads/<name>&peelTags=true` lists every ref
  whose name starts with the filter: only the one of exactly that name counts. An annotated
  tag's `objectId` is the tag's own object, and its `peeledObjectId` the commit it points to.
- `GET …/git/repositories/{repo}/items?path=…&versionDescriptor.versionType=commit&…&$format=octetStream`
  gives a file's bytes, and for a folder its metadata as JSON (`gitObjectType` `tree`). With
  `scopePath` and `recursionLevel=OneLevel` it lists the folder itself, then what is in it. A
  path that is not there is a 404 `GitItemNotFoundException`; a commit the repo does not have,
  a 404 `GitCommitDoesNotExistException` (TF401029); a repo that is not there, a 404
  `GitRepositoryNotFoundException`, which the agent is told as a refusal.
- `GET _apis/wit/workitems/{id}?$expand=relations` at the organization reads a work item of
  any project by its ID alone, with `System.TeamProject`; `GET _apis/wit/fields` and
  `POST _apis/wit/workitemsbatch` answer at the organization too. A work item that is not
  there, or that the identity may not read, is a 404.
- `GET _apis/wit/workitems/{id}/revisions/{rev}?$expand=relations` reads a work item as it was
  at a revision, its fields and links as they were then and `rev` the one asked for (story 898,
  a plan's source). A revision it never had is a 404 `WitResourceNotFoundException`.
- `POST _apis/search/wikisearchresults`, at the search service, takes `filters` with
  `Project`, and names each page it found by its file in the wiki's repo (story 994):
  `/Design/Some-Page-Name.md` for the page `/Design/Some Page Name`, under the wiki's
  `mappedPath`. `wikiPagePath` reads it back as the page path: the mapped folder and `.md`
  taken off, each `-` a space and `%2D` a dash (the dash as Azure DevOps documents it; not
  seen live). A hit on the file's name alone (`fileNames`) gives no passage.
- `GET …/wiki/wikis` lists a project's wikis, its own (`type` `projectWiki`) and its code wikis
  (`codeWiki`). The project's own keeps the name it was given when the project was made, not
  the project's name now, so `read_wiki_page` with no wiki named finds it by its type.
  `GET …/wiki/wikis/{wiki}/pages?path=…&recursionLevel=oneLevel&includeContent=true` gives a
  page's Markdown and the paths of the pages under it; the root `/` has no text of its own. A
  page that is not there is a 404 `WikiPageNotFoundException`, which is told apart as "not
  there"; a wiki that is not there, a 404 `WikiNotFoundException`, a refusal.
- `GET …/build/builds?queryOrder=queueTimeDescending&$top=…` lists a project's runs newest first,
  with `definitions`, `branchName` (a whole ref: a branch's name alone is given `refs/heads/`)
  and `resultFilter`; a run still going has `result` null. `GET …/build/builds/{id}` reads one,
  with the `validationResults` of a run Azure DevOps refused to start; its failed steps are read
  from its timeline and their logs as a review's pipeline result is
  (`AdoBuilds.failedSteps`, at most five steps), with as many of each log's last lines as the
  job's `discoveryLogLines` says; at 0 no log is read. A run that is not there is a 404
  `BuildNotFoundException`.
- `GET …/git/repositories/{repo}/pullrequests?searchCriteria.status=all` lists a repo's pull
  requests newest first; with no status Azure DevOps lists only the active ones, so the tool
  asks for every status unless told one. `searchCriteria.title` finds a title that holds any
  one of the words, whole, in any case and order; a part of a word finds nothing
  (`titleHasAnyWord`, which both fakes match by). A list gives only the first 400 characters of
  each description, so `get_pull_request` reads the pull request alone, and its threads beside
  it: a thread Azure DevOps wrote itself (`commentType` `system`), a deleted thread or comment
  and a group's vote are left out. A pull request that is not there is a 404
  `GitPullRequestNotFoundException`.
- `GET {project}/_apis/wit/workItems/{id}/comments?order=desc&$top=…` needs
  `api-version=7.1-preview.4` (plain `7.1` is a 400 `VssInvalidPreviewVersionException`) and the
  project in its address (at the organization it is an HTML 404), so the item's
  `System.TeamProject` is read first. Each comment is Markdown (`format` `markdown`), given as
  written, or HTML, given as text; `totalCount` is how many there are.

## The review's wait for the pipeline

A review's agent is not given the pull request's pipeline result and does not wait for it: the
agent starts once the change is checked out. Once it has answered, `finishReview` in
`stages/review-run.ts` looks up the pull request's latest pipeline run (`pipelineAfterReview`)
before anything is posted. When that run is queued or still going, it waits for it in a loop
that holds no decision of its own: after each look, `pipelineWaitStep` in `stages/pipeline.ts`
says what comes next.

| The look found | The job | Next |
|---|---|---|
| Anything | Cancelled | Stop: the stage ends as cancelled with the agent's session and usage, nothing is posted, and the workspace is removed |
| No run | Running | Proceed: there is nothing to wait for |
| A finished run that is for the commit under review, or that cannot be matched to it | Running | Proceed |
| An unfinished run, or a run of another commit | Started the bound or longer ago | Give up: the review is posted without the result |
| An unfinished run, or a run of another commit | Started less than the bound ago | Wait the interval, or what is left of the bound when that is less, and look again |

The commit under review is the workspace's commit: the head of the pull request's branch as
it was checked out for the agent, the same commit the job records as `repoCommit`.
`OpenPullRequest` carries no commit, and a head read from Azure DevOps could be newer than
what the agent was shown. Whether a run is for that commit is `runIsForCommit`:

- a run names the commit it was made for: the head Azure DevOps gives for a run of a pull
  request (`triggerInfo['pr.sourceSha']`, or failing that `system.pullRequest.sourceCommitId`
  in its `parameters`, as `BuildInfo.sourceCommit`), and otherwise the
  commit the run built (`sourceVersion`, as `BuildInfo.commit`);
- a run queued on `refs/pull/<id>/merge` (`BuildInfo.ref`) built a merge commit, which is
  never the head, so its built commit is not compared. Without a `sourceCommit` such a run
  is `unknown`;
- `unknown` also when the commit under review is empty or the run names no commit. An
  unknown run is taken as it is found, as before the matching, the result is marked
  `unmatched`, and an `info` line says the run could not be matched;
- `sameCommit` compares without regard to case, and takes a shorter ID as equal to a longer
  one that begins with it when it has at least `MIN_COMMIT_PREFIX` (7) characters.

What the last look found becomes the result (`pipelineFound`, pure). A run that is known to
be of another commit when the wait ends gives the state `stale`: nothing of it is read. If
the branch gets a newer push while the review runs, the run that appears is of a commit the
review did not check out, so it is `stale` too; that is why the texts say "another commit"
and not "an earlier commit". A finished run that failed has its failed steps read
(`readFailedSteps`, story 712).

The bound is the job's setting `pipelineWaitMinutes` (10 minutes by default, from 0 to 120,
for the factory, a project or a repo), turned into milliseconds by `pipelineWaitMs`; the
interval is `PIPELINE_WAIT_POLL_MS` (20 seconds), a constant in `stages/pipeline.ts`. The
bound is counted from the review's start, taken when the review gathers what it starts from
(`reviewStart`, kept as `Gathered.reviewStartedAt`), so the time the agent takes, and slow
lookups, count towards it: an agent that took the whole bound leaves no wait at all. The
runner takes the clock, the sleep and both durations as a dependency (`pipelineWait`), so the
tests wait for nothing; a bound given there wins over the setting. The default sleep,
`sleepUnlessAborted`, ends as soon as the job's abort signal fires. A lookup that throws, the
first or a later one, ends the wait and the result is `unreadable`. The result carries how
long after the review's start the run was last looked at (`waitedMs`): always for a run still
going or of another commit, and for a finished run only when the review had to wait for it.
`pipelineSeenNote` and `stillRunningComment` put it into words. The wait is logged twice at
`info` with the job's ID: when it begins, and when it ends, with the milliseconds since the
review's start and the outcome. It is not part of the job's transcript, which holds only the
agent's messages.

**The wait frees the job's place, and is said.** This is the only wait for a pipeline run a
job makes, and nothing heavy follows it: the failed steps of a failed run are read, the
review is posted, the workspace is removed and the job is finished, all of it calls to Azure
DevOps and the database, with no agent and no setup or verification command. So a job that
starts to wait gives up its place among the [Jobs at once](#jobs-at-once-and-the-machine)
and takes none back.

- **The stage tells the worker.** `StageRunner.run` takes a `StageProgress`
  (`orchestrator/ports.ts`), which the runner hands the kind's handlers as `StageRun.progress`.
  At each `wait` step `pipelineAfterReview` calls `progress.waiting(waitingFor)` with what
  `pipelineWaitingFor` (pure, `stages/pipeline.ts`) makes of the last look: the run's number,
  or null while the latest run is known to be of another commit, and when the wait ends at
  the latest (the review's start plus the bound). It tells again only when that changed
  (`sameWaitingFor`), and `waiting(null)` once as the loop leaves the wait, however it leaves
  it: the run finished, the bound was reached, the job was cancelled, or a lookup threw.
- **The worker** (`Worker.progressOf`) keeps the jobs that gave their place up in a set,
  `released`, beside `running`. How many places are taken is `placesTaken` in
  `drain/decide.ts` (pure): the running jobs less the released ones, plus the warm-ups. `fill`
  hands that to `takeDecision`, and the first time a job waits the worker looks at the queue
  at once, so a queued job, or a warm-up, starts without waiting for the next look. A job
  leaves `released` only when it ends. `Worker.busyCount` is the same count without the
  warm-ups, which `GET /api/health` reports as `workers.busy`; `activeCount` still counts
  every running job.
- **The job stays `running`.** Its status does not change, so everything that asks about
  running jobs treats it as one: a pause holds only queued jobs; the drain's command waits
  for it and the drain's deadline cancels it; a stop aborts it; **Cancel job** aborts it,
  and the loop ends at once as `CANCELLED_WAITING_FOR_PIPELINE` with nothing posted; the
  stuck-tag repair and a Feature run see a running job. A service that stopped without
  finishing it finds it `running` at its next start, and `recoverInterrupted` queues it
  again or fails it as it does any interrupted job: the review then runs from its start.
- **What is stored** (migration `0052`): `jobs.waiting_since`, when the wait began,
  `jobs.waiting_for` (JSON, a `JobWaitingFor`: `kind`, `run`, `until`), and `jobs.waited_ms`,
  how long the job has waited in all. `JobRepository.startWaiting` sets the first two for a
  running job, keeping `waiting_since` when the run it waits for changes; `stopWaiting`
  clears them and adds the wait to `waited_ms`. Every statement that takes a job out of
  `running` (`finish`, `postpone`, `requeue`) does the same (`endWait`), so no job that is
  not running is ever marked as waiting, whatever ended the wait. A write that fails is
  logged and the job goes on: the place is given up in the worker's memory all the same.
- **What is shown.** `jobView` (`api/views.ts`, pure) gives `waiting` (`jobWaitView`) only
  for a job whose status is `running`; the overview counts them (`JobRepository.countWaiting`,
  `Overview.waiting`); and `jobStreamState` includes the wait, so the job's live stream sends
  the job again when it begins, changes its run, or ends. The dashboard's words are in
  `apps/web/src/format.ts` (`jobStatusLabel`, `waitingText`, `waitingJobsNote`); see
  [the dashboard](dashboard.md#a-review-that-waits-for-its-pipeline-run).

The job's workspace, its checkout and its hold on a warm cache stay until the review is
posted, so while reviews wait there can be more workspaces on disk than Jobs at once.

Which run is "the latest" is unchanged: the most recently queued run on the branch or on
the pull request's merge ref. A review that looks before Azure DevOps has queued any run
at all, on a pull request's first push, finds none and does not wait for the one to come.

A run of the commit reviewed that finished and failed (`pipelineVerdict` is `failed`) is a
finding of the factory's own (`pipelineFailureFinding`, pure), added to the agent's after a
conflict's, as `own` in `finishReview`: high severity, naming the run and at most
`FAILURE_FINDING_STEPS` (5) failed steps, and saying that an address job is given their
errors and log ends. The logs are not in the thread: address reads the run's failed steps
itself (`checkOutForAddress`) and gives them in its `<failed_step_logs>` block, so its agent
is not given the same failure twice. Its key (`OwnFinding.key`) is its first sentence, which
names the run, so a later review that finds the same run failed while its thread is open
opens no second thread (`markRepeats`). In a story's review in a Feature run it is among the
findings that decide the merge, so it starts an address round. The review of a whole Feature
reports only the agent's findings (`found.slice(own.length)`) and the pipeline as
`pipelineVerdict`, so `factory:auto` starts a fix for a failed run, as before.

A run still going when the wait ends is no result yet, not a finding. `finishReview` posts
`stillRunningComment` on the pull request as a closed thread: no result yet, not a finding
about the change, and not to merge until the run has finished and passed. Being closed, no
address job lists it, and having no severity, it is in no review's findings: a story's review
in a Feature run does not count it, and the review of a whole Feature reports the pipeline as
`unknown` (`pipelineVerdict`), which starts neither a fix nor an address under
`factory:auto`. The work item's comment says it in `pipelineSeenNote`, with
`MERGE_AFTER_PIPELINE_NOTE`. Before bug 695 it was a high-severity finding of the factory's
own (`stillRunningFinding`), which held a story back and could start an address round that
had nothing to fix.

Before this, the review waited for the run before its agent started, and gave the agent the
run's result, the errors and warnings Azure DevOps recorded on its steps (a
`<pipeline_result>` block) and a failed run's failed steps. On a repo whose pipeline takes
25 to 35 minutes, that held every review for as long before its agent began.

## Findings an earlier review left open

A review opens no second thread for a finding that an open thread of an earlier review of
the same pull request already makes. Its `gather` step (`startReview` in
`stages/kind-handlers.ts`) lists the pull request's open threads, and `earlierFindings` in
`stages/earlier-findings.ts` keeps those whose first comment is a finding as `findingComment`
wrote it: its severity in bold first, and the review's own line last, with the deployment's
signature and the comment marker under it left out. A person's thread, and a review's
summary, which is posted closed, are not among them. A failure to list the threads is
logged, and the review posts every finding as before.

`earlierFindingsTask` gives them to the agent in the `<earlier_findings>` block, each with its
thread's number, place and severity, at most `MAX_EARLIER_FINDINGS` (40) and
`MAX_EARLIER_FINDING_CHARS` (2,000) of each. The agent marks a finding that one of them
already makes with `"repeats": <thread>` in its `findings` block, and an unmet acceptance
criterion likewise in its `criteria` block. `markRepeats` keeps such a number only when it is
one of the listed threads. The factory's own findings are matched without the agent: an
open finding whose text begins with the finding's key, which is the whole text of a conflict
and, for an unmet criterion, `This acceptance criterion is not met: "<criterion>"`
(`unmetCriterionKey`), so what the review says is missing may change from round to round.

`postReview` posts no thread for a marked finding. The note on the work item counts the new
ones and names the threads still open (`reviewReport`, `repeatedNote`). The findings the review reports for a Feature run are all of them, marked
or not, without the mark: a finding still open still counts as left, so a story still goes
to an address round, which answers it in its open thread. A finding whose thread was
resolved or closed is not listed, and is posted again as a new thread.

## A check of the changes after a round

A review after a fix or an address round checks the changes since the last review, not the
whole pull request (bug 739). Its `gather` step (`reviewedBefore` in `stages/kind-handlers.ts`)
reads the jobs on record for the work item in its repo (`changeHistory`, which gives each
job's `repo_commit`, the commit it checked out) and the last review's answer (`previousRun`).
`lastReview` walks back from the job to the last review of the same pull request that
succeeded, collecting the fix and address jobs that pushed after it; an implement or test job
that pushed makes it a full review. Once the branch is checked out, `checkOutForReview` asks
`WorkspaceManager.holdsCommit` whether the head still holds the commit that review checked
(`git cat-file -e`, then `git merge-base --is-ancestor`), and `reviewScope` decides; a story's
review in implement on a Feature is always full. Records that cannot be read make a full
review that says nothing of earlier ones, and a failed `holdsCommit` one that is taken as not
held. The scope goes into the task (`changesCheckTask`, with the last answer in a
`<last_review>` block) and into the review's summary (`reviewScopeNote`); nothing else of the
review changes: it waits for the pipeline and posts by the same bar.

## Stopping and starting

**A stop.** On `SIGTERM` or `SIGINT`, `index.ts` closes the HTTP server, stops the retention
and audit schedules and stops the factory, all at once, and exits after at most
`SHUTDOWN_DEADLINE_MS` (25 seconds) whatever is left. The factory stops its poller, watcher
and discovery and calls `Worker.stop`, which takes no new job and cancels every running one
through the same abort a person's cancel uses, with a reason that marks it as a stop: the
job is finished as `cancelled` with the error "Cancelled because the factory was
stopping.", its work item gets `tagsOnCancel` (or `tagsAfterAutomaticReview`) and
`stageStoppedComment`. The worker gives the cancelled jobs `DEFAULT_STOP_DEADLINE_MS` (20
seconds) to report. A job still going then is recorded as cancelled in the database only,
so that the next start does not take it for an interrupted one; its tags are left to the
stuck-tag repair. Both deadlines sit inside the 30 seconds the systemd unit
(`TimeoutStopSec`) and the launchd job (`ExitTimeOut`) give a stop; `deploy.integration.test.ts`
checks that. On Windows the scheduled task is stopped and the `node.exe` it started is ended
with `Stop-Process -Force`, which gives the process no chance to cancel anything: every stop
there is a kill.

**A drain.** A stop cancels what runs, so a stop someone chooses (an upgrade, a move) is
drained first. A drain is the operational-state key `drain` (`DrainState` in the shared
package: when it started, by whom, why and its deadline), so the admin command, another
process, and the dashboard's `POST /api/drain` start it the same way (`drain/actions.ts`,
each with its audit entry in the same transaction), and the service sees it at its worker's
next look at the queue, within `workerIntervalMs` (5 seconds). It is not a pause: a pause is
open-ended and a person ends it; a drain is temporary, has a deadline and ends in a stop.

- While it is in force the worker takes no job (`takeDecision` in `drain/decide.ts`, pure:
  not when full, then not while draining, then not while paused). The poller, webhooks and
  intake still queue work, and running jobs carry on. A review that waits for its pipeline
  run is a running job here, though it holds none of the Jobs at once: the drain waits for
  it, and the deadline cancels it.
- At each look at the queue, room or not (when the worker is full it reads the hold once for
  this alone), the worker checks the deadline. Once it has passed, it aborts each running job
  once with its own reason, through the same abort a stop uses: the job is finished as
  `cancelled` with "Cancelled because the drain's deadline passed before the job finished."
  (`DRAIN_DEADLINE_ERROR`), its work item gets `tagsOnCancel` and `stageDrainDeadlineComment`,
  and the factory records `drain.deadline` with the jobs it cancelled.
- The factory does not stop or restart by itself: what follows a drain is for whoever started
  it, an installer or an operator, and works the same under systemd, launchd and Windows.
- It ends when someone calls it off (`drain --cancel`, `POST /api/drain/cancel`, which then
  pumps the worker), or at the next start: `startFactory` clears a drain it finds, before
  discovery or anything else writes, records `drain.clear` and logs it. A plain `SIGTERM`
  keeps the stop above, since the service managers give a stop only 30 seconds.
- The admin command's `drain` (`drain/command.ts`) sets the drain, then reads the jobs table
  every 2 seconds and prints each job as it ends (`drainProgress`, pure). It returns 0 when
  none is running and none was cancelled at the deadline, 1 when one was; 1 too when the
  drain is called off meanwhile, or when jobs are still marked as running `DRAIN_GRACE_MS`
  (60 seconds) after the deadline, which means no service is running to cancel them.
- The installers drain a running service before they stop it (`stop_service` in
  `install.sh` and `install-macos.sh`, `Stop-FactoryForUpgrade` in `install-windows.ps1`),
  with the installed admin command and `--drain-minutes` (30), unless `--no-drain`; a drain
  that does not end with every job finished does not stop the upgrade. A fresh install has
  nothing to drain. `deploy.integration.test.ts` runs each of these with the service manager
  and the admin command replaced, and checks the order.

A transaction in the service process holds up every other write in it while it is open, so
the drain's transactions are short and the one at a start runs before discovery begins.

**A factory that waits.** `startFactory` starts nothing without an unlocked credential store,
the organization URL and the chosen Azure DevOps credential, and says which is missing. The
service holds it in a `FactoryHost`, whose `ensureStarted` tries again: the dashboard's
credential and settings routes call it as they store something, and `retryWhileWaiting`
(`factory-waiting.ts`) calls it every 30 seconds while the factory waits, for what the
service cannot hear of, such as a credential stored with the admin command from a process
of its own. The retry stops once the factory runs, and at shutdown. `startReporter` logs
the reason once, and again only when it changes.

**A start.** `startFactory` calls `Worker.recoverInterrupted` before the worker starts.
Every job still marked `running` was interrupted: the process that ran it stopped without
cancelling it. Each one's `interruptions` count is raised by one and `decideInterrupted`
(`orchestrator/interruption.ts`, pure) decides, with `MAX_INTERRUPTIONS` = 1:

- the first interruption puts the job back in the queue (`JobRepository.requeue`) with an
  `interrupted` event in its transcript, which the dashboard shows as "Interrupted, started
  again"; the work item keeps its running tag. One crash or one power cut is usually
  nothing to do with the job, and running it again saves a person a step;
- a second fails it, with the usual failure comment and `tagsOnFailure`, and tells the
  finished-job hook. Each run pays for the agent again and may post comments twice, and a
  job running at two crashes in a row may be what crashes the process.

`interruptions` is a column of its own: `attempts` counts the retries after a usage limit,
and the two are not mixed. Before this, the start put every running job back in the queue
with nothing counted. A job requeued this way starts from the beginning; whatever its first
run posted or pushed is not undone.

**The schedulers.** The poller, the pull request watcher, discovery and the worker each run
their task through `Periodic` (`orchestrator/periodic.ts`): a timer and on-demand runs,
never two at once, a run asked for during another getting that run. For the worker this
closes a gap: two pumps at once could both pass the concurrency check and start a job too
many. The retention and audit schedules run once a day and keep their own timers.

## Jobs at once and the machine

**The limit.** The worker starts jobs while fewer than its limit of places are taken
(`placesTaken` in `drain/decide.ts`): one by each running job, but for a review that
[waits for its pull request's pipeline run](#the-reviews-wait-for-the-pipeline), and one by
each warm-up. The limit is
the factory-only setting `jobsAtOnce` (`jobs-at-once`, 1 to 32, 2 by default), which
`startFactory` hands the worker as a function (`jobsAtOnceLimit` in `factory.ts`) that reads
its one row again (`SettingsRepository.jobsAtOnce()`) each time the worker's loop asks; so a change
applies at the next look at the queue, without a restart, and is never part of a job's
settings. Lowering it cancels nothing: the loop only stops taking jobs while as many as the
new limit are running. When the read fails, the worker logs it and uses
`timings.concurrency` (`DEFAULT_TIMINGS.concurrency`, 2). Tests that give
`timings.concurrency` get that fixed number and no read. A change made through
`POST /api/settings/overrides` (any change, since a higher daily cap can let a job start too)
calls `Worker.pump()` straight after it is stored; the admin command runs in another
process, so its change is read at the worker's next periodic look, within
`workerIntervalMs` (5 seconds). `Factory.jobsAtOnce()` is the limit as the worker reads it,
and the overview's `concurrency` and the health's `workers.concurrency` report it; while the
factory is not running they report the setting.

**The machine.** `host/machine.ts` reads, on each Health and Settings read and once when the
factory starts (logged with the recommendation), `os.availableParallelism()`,
`os.totalmem()` and, on Linux, the cgroup v2 files `/sys/fs/cgroup/cpu.max` (`"max 100000"`
or `"<quota> <period>"`) and `/sys/fs/cgroup/memory.max` (`"max"` or bytes). Cgroup v1 is not
read. `host/capacity.ts` (pure) parses them, takes the lower of the host's figure and the
cgroup's for each, and works out the recommendation:

`recommended = clamp(1, min(floor((cpus - reserved CPUs) / CPUs per job), floor((memory - reserved memory) / memory per job)), 32)`

with 1 CPU and 1 GB reserved for the factory and the system, and `tooSmall` when the
unclamped figure is below 1. Until at least 10 jobs that finished in the last 30 days have
figures, a job is taken to need 0.5 CPU and 1 GB (`ASSUMED_PER_JOB`): most of a job's time
is spent waiting on Claude, and a reference suite run on WSL, up to 2 jobs at once, peaked
at about 611 MB for the whole service and about 9 CPU-seconds in all. From then on it uses
the jobs' own figures (`perJobNeeds`): the 90th percentile of their peak memory, at least
256 MB, and the mean of their CPU seconds over their duration, at least 0.1 CPU. The
duration is the job's less what it spent waiting for a pipeline run
(`jobs.waited_ms`, taken off by `JobRepository.usageFiguresSince`): the job held no place
then, and counting the idle wait would make a job look lighter than it is while it holds one. 8 CPUs and
16 GB come to 14 by the assumptions, 4 CPUs and 8 GB to 6, 24 CPUs and 15 GB to 14, and 2
CPUs and 2 GB to 1. The view (`MachineCapacityView`) holds the figures, what a job is taken
to need and on what basis, the reserve, the recommendation and `tooSmall`; its words,
`recommendationWords`, `capacityFigures` and `capacityWarning`, are in the shared package,
so that the Settings row, the Health card and the admin command say the same.

**Measuring a job.** The worker starts a `JobMeter` when a job starts and stops it when the
stage has run, and `JobRepository.finish` keeps what it measured in `peak_memory_mb` and
`cpu_seconds` (migration `0029`); a postponed job keeps nothing for that attempt. On Linux
`ProcJobMeter` (`host/job-meter.ts`) samples `/proc` every 3 seconds while any job runs, one
timer for all of them, and once more as each job stops. A job's processes are the
factory's own children whose working folder (`/proc/<pid>/cwd`) is the job's workspace or
home folder (its agent's Claude Code process, the shells of its setup and verification
commands, and git commands run in its workspace), and every process under them; a process
stays the job's while it lives, even after its parent has ended. `host/job-usage.ts` (pure)
reads `stat` and `status`, adds up the `VmRSS` of the job's processes in each sample and
keeps the highest, and counts the CPU time (user and system, at 100 ticks a second) of each
process as last seen, its own and its waited-for children's, except a process whose parent,
also the job's, was seen after it ended, since the parent's children's time then holds it.
What a process used after the last sample it was seen in is lost, so the CPU time is short
by at most a sampling interval's worth for each process that ended. Shared pages are counted
once for each process, so the memory is an upper figure. A job none of whose processes was
seen keeps no figures. On Windows and macOS there is no `/proc`, and finding a job's
processes would need a dependency or a command per sample, so nothing is measured there
(`NO_METER`), and the recommendation stays on the starting assumptions.

**A job's priority.** The service writes its database synchronously on its main thread
(`db/write-queue.ts`), so a write or a page-in that waits for the disk stalls every request.
On a small server with one slow disk, a Rust build's writes held the service up for tens of
seconds at a time (bug 699). So on Linux every process the factory starts for a job is
launched at CPU niceness 10 (`JOB_NICENESS`) and in the idle I/O class (`IDLE_IO_CLASS`), and
whatever it starts inherits both: the agent's Claude Code process with the commands it runs,
and each setup, verification, holdout and warm-up command with the sandbox around it. The
decision is `lowPriorityArgv` (`workspace/priority.ts`, pure): the argv to spawn is
`<nice> -n 10 <ionice> -c 3 -t <command> <args…>`, as separate arguments with no shell
between them. Each tool sets the priority and execs the next, so the process spawned is the
command itself (its process id, signals and exit code), and nothing can run before its
priority is lowered. `-t` runs the command even where the kernel refuses the I/O class. With
only one tool on the PATH only that one is used; off Linux, or with neither, the command is
spawned as before. `jobPriorityTools` (`workspace/shell.ts`) looks for `nice` and `ionice` on
the service's PATH once, which `startFactory` does at start-up, logging what job processes
start at (`priorityWords`).

- **The repo's commands.** `runShellCommand` spawns the `/bin/sh -c <command>` that
  `shell: true` would, behind the two tools, still `detached`, so the shell leads its own
  process group and a timeout or a cancel still stops the whole group. Commands in the
  sandbox reach it the same way, with the runtime's `bwrap` command line as the command.
- **The agent.** The runner gives the Agent SDK `spawnClaudeCodeProcess`
  (`lowPriorityClaudeProcess` in `agent/claude-process.ts`) when the machine lowers the
  priority, and leaves the spawn to the SDK otherwise. It spawns the SDK's command and
  arguments, in its folder, with its environment and abort signal and three pipes, as the
  SDK's own spawn does, and passes an exit on only once the error output has closed (or 200
  ms after), as the SDK's does. The SDK reads Claude Code's error output only from a process
  it spawned itself, so the factory reads it: each piece goes to the runner's `stderr`
  callback (logged at debug), and the runner keeps its last 2,048 characters and adds them to
  the SDK's "Claude Code process exited with code …" error as the SDK would
  (`withStderrTail`).

What the I/O class does depends on the disk's scheduler: `mq-deadline` and `bfq` honour it,
and serve an idle request that has waited long enough, so a busy service does not stop a
build; `none` ignores it, so `deploy/install.sh` puts each disk under the data and work
folders that is at `none` at `mq-deadline` (`set_io_scheduler`, and a udev rule for every
boot; [Linux playbook](playbooks/linux.md#the-disks-io-scheduler)). The class covers a job's
reads and its own synchronous writes, not the pages the kernel writes back later from its
cache, which is why the install script also sets the kernel's writeback and swap settings
([Linux playbook](playbooks/linux.md#the-kernels-writeback-and-swap-settings)), and why the
jobs have a cgroup of their own.

**The jobs' cgroup.** Where the unit delegates the service's cgroup to it (`Delegate=yes`,
and `SIGIL_FACTORY_JOB_CGROUP=delegated` in its environment, which is what asks for it: a
developer's `npm start` shares a cgroup with the terminal, and must not move it),
`setUpJobCgroup` (`workspace/job-cgroup-setup.ts`) runs in `index.ts` before anything starts
a process. It reads the service's cgroup from `/proc/self/cgroup` (cgroup v2's `0::` line),
checks that it may write its `cgroup.procs` and `cgroup.subtree_control`, makes `service` and
`jobs` under it, moves the service's processes into `service` (a cgroup that shares out a
controller may hold no process of its own), switches on the `memory` and `io` controllers for
the two, and writes the jobs' `memory.high` and `io.prio.class` (`jobCgroupPlan` in
`workspace/job-cgroup.ts`, pure: the machine's memory less a quarter of it, from 1 to 4 GB,
and `idle`). Not the `cpu` controller: with it the jobs would be weighed against the service
as one group, and their niceness would count only among themselves. What it could not do is
in its outcome, which `index.ts` logs (`jobCgroupWords`); with no cgroup, job processes stay
in the service's. `useJobCgroup` hands the jobs' `cgroup.procs` to `jobPriorityTools`, and
`lowPriorityArgv` then puts `/bin/sh -c '{ echo $$ > "$0"; } 2>/dev/null; exec "$@"'
<cgroup.procs>` before `nice`: the shell writes its own process id there and execs the rest
of the chain, so the command keeps that process id and nothing of it runs outside the
cgroup. A write the kernel refuses leaves the process where it was. Tested against stand-in
files (`job-cgroup-setup.test.ts`, `job-cgroup-setup.integration.test.ts`); not yet seen on
a server.

## Time limits on Azure DevOps and git

- **Azure DevOps.** `AdoClient` gives each attempt of a request `timeoutMs` (default
  `DEFAULT_REQUEST_TIMEOUT_MS`, 60 seconds, answer included) and aborts the `fetch` when it
  runs out. The request then fails with `AdoTimeoutError`: "Azure DevOps GET … timed out: no
  answer within 60 seconds". It is not retried; the next poll or the next job asks again. A
  request may also carry a caller's `signal`, combined with the time limit, which abandons
  it without calling it a timeout. The gateways do not pass a job's signal yet: their
  methods take none, so a cancel waits for a call under way for up to its time limit.
- **git.** `runGit` takes `timeoutMs` and `signal`, which `execFile` uses to kill the child.
  `WorkspaceManager` gives the commands that reach the remote (`ls-remote`, `fetch`, `push`)
  `NETWORK_TIMEOUT_MS` (10 minutes), generous for a first fetch of a large repo, and passes
  the job's signal (`PrepareOptions.signal`, `push(target, branch, signal)`) to every command
  of a checkout and to the push. A job cancelled while it waits for the per-clone lock does
  not start its checkout. A command stopped either way fails with a `GitError` that says so:
  "git fetch timed out after 10 minutes and was stopped", or "… was stopped because its job
  was cancelled" (`workspace/git-failure.ts`).

## The work folder

The repo clones and the job workspaces are in the work folder (`SIGIL_FACTORY_WORK_DIR`),
not in the data folder. A job's workspace is the agent's working directory, and git's files
for it are in the clone, so neither may sit two folders below `factory.db` and its sealed
credentials. Without the setting the work folder is a sibling of the data folder named
after it with `-work` added: `/var/lib/sigil-factory` gives `/var/lib/sigil-factory-work`,
and `C:\Develop\Sigil Factory\data` gives `C:\Develop\Sigil Factory\data-work`.

The configuration is refused at start-up, naming the variables, when the work folder is the
data folder, is inside it or holds it, or when the master key file
(`SIGIL_FACTORY_MASTER_KEY_FILE`) is inside the work folder. Paths are compared without
regard to case on Windows and macOS. The derivation and the checks are pure functions in
`work-folder.ts`, called by `loadConfig`.

**Folders older versions left.** Versions before the work folder kept `repos/` and
`workspaces/` in the data folder. On start-up, before the factory claims any job, the
service removes both if they are there (`workspace/old-folders.ts`) and logs once, at info
level, what it removed and why. They hold only caches and what finished jobs left: every
clone is fetched again into the work folder, and a job requeued after a crash prepares a
new workspace there. A folder it cannot remove is logged as a warning and left.

## Clone folders

`WorkspaceManager` keeps one bare clone per repo at
`repos/<project>/<repo>-<hash>.git` under the work folder (`workspace/folders.ts`). The names
are made safe for a folder, which alone could give two repos one folder ("Contoso Web" and
"Contoso_Web", or names that differ only in case on Windows and macOS), and one repo's
fetch would then overwrite the other's branches. The hash is the first ten hex characters of
a SHA-256 of the project and repo names exactly as given, so every repo has its own clone.
Clones made by earlier versions, at `repos/<project>/<repo>.git`, are not used: the repo is
fetched again into its new folder, and the old folder is removed the first time the repo is
checked out after the upgrade. Job workspaces are at `workspaces/<job id>` in the work folder,
and each job has an empty home folder at `homes/<job id>`, an empty reference folder at
`references/<job id>` and an empty plugins folder at `plugins/<job id>`, made with its
workspace and removed with it ([The agent's sandbox](#the-agents-sandbox), [Reference
files](#reference-files) and [A repo's plugins](#a-repos-plugins)). A home, reference or
plugins folder a crash left is removed with its workspace by the retention runner. The clones
of plugin marketplaces are in `marketplaces/`, shared by every job.

**The environment git runs with.** `WorkspaceManager` runs every git command with
`gitEnvironment` (`workspace/git-environment.ts`) of the service's environment: an
allowlist of what git needs to find itself and its helpers (`PATH`, and on Windows
`PATHEXT`, `SYSTEMROOT` and the rest), the home folder and the configuration git reads from
there, the user's name, temporary files, the locale and time zone, and the proxy and
certificate authority variables, with `GIT_TERMINAL_PROMPT=0`. Nothing else the service
holds reaches git or the hooks and filters a repo can make it run, `GIT_*` variables of its
own included. No SSH or askpass variable is passed: Azure Repos is reached over HTTPS only,
and a command that reaches it gets the credential as `http.extraHeader` through
`GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_0` and `GIT_CONFIG_VALUE_0`, added for that command
alone.

## A repo's plugins

Story 848. At the start of a job, after its workspace is checked out and before the agent
starts, the stage runner asks `PluginFetcher` (`plugins/fetcher.ts`) for the plugins the
repo's `.claude/settings.json` turns on ([using-the-factory.md](using-the-factory.md#plugins-a-repo-turns-on)).
The decisions are pure: which plugins are declared and from where (`plugins/declaration.ts`),
whether and how an address is fetched, which commit a ref is at, and where a plugin is in its
marketplace (`plugins/sources.ts`), the job's manifest of a plugin and what is left out of its
copy (`plugins/job-copy.ts`), and the record and its log line (`plugins/record.ts`). The
fetcher is the edge: git, the cache and the copies.

- **The clone rule** (`cloneRule`). Only `https` addresses, with no password in them; a user
  name is dropped. An Azure DevOps address (`dev.azure.com/<org>`, `<org>.visualstudio.com`)
  of the factory's own organization, compared without regard to case, is fetched with the
  factory's header; one of another organization, or with none, is refused. A host that is an
  IP address, `localhost`, a name without a dot or one under a local suffix (`.local`,
  `.internal`, `.lan`, `.home.arpa` and the like) is refused (`localHost`). Any other host is
  fetched anonymously. A plugin that is a repo of its own (`github`, `url`, `git-subdir`) is
  held to `pluginRule` too: a repo of the factory's organization is fetched only when its
  marketplace was, so a marketplace elsewhere cannot have the factory's credential sent.
- **No credential but the factory's, and only where it belongs.** Every command runs with
  `gitEnvironment` and, through `GIT_CONFIG_COUNT`, an empty `credential.helper`, so no
  helper of the service's account answers, and for the factory's organization
  `http.extraHeader` with its header (`remoteGitConfig`). The header is asked for once a job
  needs it, never written to a clone's config or a file, not passed on the command line, and
  cleaned out of every reason recorded (`withoutSecret`). `GIT_TERMINAL_PROMPT=0` makes a
  private repo elsewhere fail at once instead of asking.
- **The cache.** One bare repo per address at `marketplaces/<hash>.git` in the work folder
  (the hash is the first 16 hex characters of a SHA-256 of the address), and each commit's
  files at `marketplaces/<hash>/<commit>/`, written with `read-tree` and `checkout-index`
  into a folder of their own, with `core.symlinks=false` (links as files),
  `GIT_LFS_SKIP_SMUDGE=1` and the `filter.lfs` smudge and process emptied, so no Git LFS filter
  of the service's account runs on a marketplace's files. A job asks `ls-remote` once per
  address and ref; a commit already in the cache is not fetched, otherwise `fetch --depth 1` of
  the ref, then `gc --auto`. A plugin pinned to a `sha` asks the remote nothing when the cache
  has it. One address is fetched by one job at a time. Past the newest five commits of an
  address, a commit's files go once no job has taken them for ten minutes; one taken in the
  last ten minutes stays. What a checkout that never finished left (`.partial-*`, `.index-*`)
  goes with them. At most once an hour, a job start removes the clone and files of an address
  no job has used for 14 days. Each git command that reaches a host may run two minutes.
- **No links followed.** Before reading a marketplace's or a plugin's manifest, the fetcher
  `lstat`s each part of the path from the commit's folder and refuses a symbolic link
  (`plugin-unreadable`), whatever wrote the files; the copy does not follow links either.
- **The job's copy.** Each plugin is copied from the cache into `plugins/<job id>/<name>`
  (a second plugin of the same name gets `-2`), without `.git`, symbolic links, `hooks/`,
  `monitors/`, `.mcp.json` and `.lsp.json`, and with a `.claude-plugin/plugin.json` written by
  the factory from an allowlist (`jobManifest`): of the plugin's own manifest or, for a plugin
  with none, of the marketplace entry's fields as Claude Code reads them, it keeps `name`,
  `version`, `description`, `author`, `homepage`, `repository`, `license`, `keywords` and the
  component paths (`commands`, `agents`, `skills`, `outputStyles`) that `insidePath` keeps
  inside the plugin. Every other key is left out and named: `hooks`, `mcpServers`,
  `channels`, `lspServers` and `monitors` by what they bring, the rest, `experimental.*`
  included, by name. For an entry, `strict` decides as in Claude Code: the entry's components
  are added to the manifest's; `strict: false` and components on both sides is a conflict, and
  the plugin is not given. The `allowed-tools` key of each Markdown file's front matter is taken
  out of the copy (`withoutWideningKeys`).
- **What the agent is given.** Every stage has the `Skill` tool and none has the `Agent` tool,
  so a plugin's skills are used and its agents are not run.
  `plugins: [{ type: 'local', path, skipMcpDiscovery: true }]` for each copy, beside `strictMcpConfig: true` and `disableAllHooks: true`, which stay as
  they were. The plugins folder is read-only to the agent: `allowRead` and `denyWrite` in the
  sandbox, and `Edit` denied on it for the file tools, as the reference folder is. The cache
  in `marketplaces/` is closed to the sandbox, like the rest of the work folder; it holds no
  credential.
- **The record.** A `plugins` job event, written before the agent starts, holds what was
  loaded (the plugin, the address, the commit, its folder in the marketplace, what was left
  out) and what was not, with a code (`source-not-allowed`, `clone-failed`,
  `marketplace-unreadable`, `not-in-marketplace`, `plugin-unreadable`) and the reason; or the
  problem when the settings could not be read. The service log has one line for it, a warning
  when anything was not given. A repo that turns no plugin on gets no event. The `init` event
  adds the plugins and skills Claude Code reports, and any plugin it could not load. The job
  goes on whatever the record says: a fetcher that throws is recorded as a problem, and the job
  runs without plugins.
- **Seen live** ([live-checks.md](live-checks.md)): the `claude-plugins` check takes the
  public marketplace's plugin, runs a session through `AgentRunner`, and finds its skill in the
  `init` message, loaded once and from the job's folder, not installed by Claude Code itself
  from the repo's settings; and an unstripped plugin's `SessionStart` hook and MCP server,
  given in the same session, did not run, where a session without the factory's options ran
  both. The `plugins-marketplace` check pushes a marketplace on a branch of its own in the
  organization, and the fetcher cloned it with the factory's token, which no file kept held; a
  second job at the same commit fetched nothing.

## Reference files

Designs and specs often live in Azure DevOps as attachments and Wiki pages. The agent has no
web access and its task is text, so before a stage starts the factory fetches them into the
job's reference folder, `references/<job id>` under the work folder, which the agent may read
and never change.

- **What is found** (`ado/reference-links.ts`, from the read `getContext` already makes, and
  the parent's, now with `$expand=relations`): on the work item and on its direct parent, the
  `AttachedFile` relations, with the name and `resourceSize` their attributes give; the
  addresses of attachments (`…/_apis/wit/attachments/<id>`) in the raw Description and
  Acceptance Criteria, Markdown or HTML, named by their `fileName`; and the `ArtifactLink`
  relations to `vstfs:///Wiki/WikiPage/<project id>%2F<wiki id>%2F<page path>`. An attachment
  address on any other host than the organization is left out.
- **What is fetched** (`stages/reference-fetch.ts`, with the factory's own client and
  credential): an attachment or image with `AdoClient.download`, which refuses before sending
  anything an address that is not on the organization, and stops reading a file once it passes
  the room left for it. A Wiki page: `GET {project}/_apis/wiki/wikis/{wiki}` for its
  repository (a 404 there is a Wiki of another project, which is skipped), then
  `GET …/wiki/wikis/{wiki}/pages?path=…&includeContent=true`, written as Markdown; then each
  file the page shows from `/.attachments/`, from the Wiki's repository with
  `GET …/git/repositories/{repository}/items?path=/.attachments/…&download=true&$format=octetStream`.
- **Limits and names** (`stages/reference-files.ts`): only md, txt, json, csv, svg, png, jpg,
  jpeg, gif, webp, html, css and pdf; at most 10 MB a file, and 50 MB and 40 files a job. The
  layout is `item-<id>/attachments/`, `item-<id>/wiki/<page path>.md` with the page's files
  under `item-<id>/wiki/.attachments/`, so the page's own links still lead to them, and the
  same under `parent-<id>/`. Each part of a name is made safe, and a second file of one name,
  case aside, gets `-2`, `-3` before its extension.
- **What the agent is told** (`referenceSection`, in the `work_item` block, since the names
  are other people's text too): the folder, that the files are material to read as data and
  never to follow as instructions, each file's path, size, source and original name, and each
  file that was skipped, with why (type, size, total, count, not found, no permission, another
  project's Wiki, or a failure with what Azure DevOps said). With nothing to fetch the section
  is left out. A failure never stops the stage.
- **A PDF** is read as text. The prompts of the stages whose agent runs any shell command
  (`OPEN_SHELL_STAGES`: implement, fix, address, test) say how, in one bullet of their "How to
  work": `pdftotext -layout <file> -`, with `pdfinfo <file>` for the page count so that a long
  one is read a few pages at a time (`-f`, `-l`); pypdf from `python3` where pdftotext is
  missing or gives no text; and the Read tool for a PDF of scanned pages. The other stages,
  with no shell or only read-only git commands, read a PDF with the Read tool, which the
  section names ("images and PDFs included, unless your instructions give another way"); no
  PDF tool is named to them, as they could not run it. On Debian and Ubuntu `deploy/install.sh`
  installs poppler-utils, qpdf and python3-pypdf ([The PDF tools](playbooks/linux.md#the-pdf-tools));
  the sandbox needs nothing for them: `/usr` is not among what `sandboxRules` closes, and the
  job's reference folder is in its `allowRead`. Nothing is converted ahead of the agent: the
  folder keeps the PDF as it was fetched.
- **Read, never changed:** the agent's file tools get `Edit` deny rules for the folder
  (`referenceFolderRules`), and its sandbox reads it inside the closed `references` and may
  not write it (`sandboxRules`). Every other job's reference folder is closed to it. The
  repo's own commands are not given it. It is outside the checkout, so nothing in it is
  committed, `git add -A` included.
- **Recorded:** each file kept or skipped is a `factory.reference-file` entry in the audit
  log, its target the work item it came from (`Project#42`) and its detail the job, the
  source, the name, and the path and size kept or the reason skipped. No address, token or
  signed link is written to the folder, the task or the log.

## The list of Claude models

The factory learns which Claude models its credential may use from Claude itself, and keeps
the list, so that the model boxes, the Health screen and the credential's test follow what
Claude offers instead of a list in the code. The list in the code (`KNOWN_MODELS` in the
shared package) is only what is used before the first fetch.

**Asking.** `listSupportedModels` (`agent/model-source.ts`) opens an agent SDK session whose
prompt is a stream that sends nothing, in an empty temporary folder, with no tools, no
settings files, `permissionMode: 'dontAsk'`, `strictMcpConfig` and the agent's own
environment with the one credential (`buildAgentEnvironment`); reads `supportedModels()`;
then ends the prompt stream and closes the session. Seen live on 27 November 2026, with the
subscription token: the list answers in about 0.6 seconds and no message arrives on the
stream, so no turn is spent. It gives up after 30 seconds. Each entry is kept with every
field as Claude gives it (`value`, `resolvedModel`, `displayName`, `description`,
`supportsEffort`, `supportsAdaptiveThinking` and the rest); an entry without a `value` is
left out. What the SDK says when it fails is never repeated, since it can echo the
environment: only the factory's own words are. The port the rest of the factory asks
through is `ModelSource`, a function from a credential to the list, which the tests and the
browser tests' harness replace.

**The trust rule.** For an invalid token Claude answers with a short list built into Claude
Code (five entries, the default resolving to `claude-sonnet-5-5`) and no error, and
`accountInfo()` answers the same for a good token and a bad one (both seen live on 27
November 2026). So a list is trusted only after the credential has passed its test.
`ClaudeModels.refresh` (`agent/claude-models.ts`):

1. reads the Claude credential jobs use (the `claude-choice` setting, as `claudeCredentialFrom`
   decides). With none stored, or none readable, it records `no-credential` and asks nothing;
2. runs the credential's one-turn test (`testClaudeCredential` in `agent/probe.ts`) on the
   cheapest model on the stored list, and, if Claude says it has no such model (the SDK's
   `model_not_found`), once more on `DEFAULT_MODEL`. A test that does not pass is recorded as
   `refused`, and nothing more is asked;
3. asks for the list with the same credential. A list that cannot be read, or is empty, is
   recorded as `failed`;
4. stores the list, the time and the credential's kind, and records `fetched`.

The stored list changes only at step 4: a refusal or a failure keeps it as it was. Either
way the outcome is recorded, with when, with which kind of credential, and what happened in
words. The cheapest model is the one the `haiku` entry resolves to, else the newest of the
cheapest family on the list (haiku, sonnet, fable, opus), else `PROBE_MODEL`, which is also
the model while no list is stored (`cheapestModel` in `agent/model-list.ts`). The Credentials
screen's test of a subscription token and the live checks' tests pick their model the same way.

**When.** Ten seconds after the service starts and then once a day (`scheduleModelRefresh`,
the service's own timer, like the retention policy's: it runs whether or not the factory has
started); at once when a Claude credential is stored, replaced or deleted, or the choice
between them changes, from the dashboard or the admin command; and on request, from Refresh
on the Health screen (an operator's, `POST /api/claude-models/refresh`, in the audit log as
`claude-models.refresh`) or `claude-models --refresh`. A refresh runs at most once every 10
minutes (counted from the last one that reached Claude), except on a credential change, and
never two at once: one asked for during a run gets that run, and a credential change during
a run is followed by another run with the new credential. Each refresh that reaches Claude
spends the test's one short turn; the list itself spends none.

**Storage.** Two rows of `operational_state`, as JSON: `claude-models/list` holds
`fetchedAt`, `credentialKind` and `models`; `claude-models/last-refresh` holds `at`,
`outcome`, `message` and `credentialKind`. Neither holds a credential.

**What is decided from it** (`agent/model-list.ts`, a pure module):

- the exact IDs on the list: each entry's `resolvedModel`, else its `value` with a suffix
  such as `[1m]` left out, each once;
- whether a model is offered: its `modelIdentity` is one of those exact IDs, or an entry's
  own `value`, as a shorthand such as `opus` is when Claude lists it;
- a model's family and version, from `claude-<family>-<major>[-<minor>][-<date>]`, a missing
  minor being 0; a later version of the same family is newer, and a later dated snapshot of
  the same version is not;
- the model boxes' suggestions: the exact IDs with the names Claude gives them (an entry's
  own name first, then a shorthand's other than `default`'s), the families in the order the
  list first names them and the newest of each first;
- the Health screen's warnings and notes, below.

**The Health screen's findings.** The stage models are read at the whole factory and at
every project and repo switched on (`stageModelsInForce` in `reference/in-force.ts`), and a
model is spoken of once, at the level that chose it, as the Validation card does. A stage's
model that is not on the list is a warning naming the stage, the level and the model, with
the newest model of its family on the list to choose instead. One that has a newer model of
its family on the list is a note. The default model is spoken of once, with the stages that
run on it at any level. It never moves by itself (`DEFAULT_MODEL` in `agent/models.ts`, in
keeping with `require-exact-models`): when it is not on the list the warning says to set each
stage's model for the whole factory. With no list stored there is nothing to warn of.

## The agent's thinking

**What the runner asks for.** `AgentRunner` (`agent/runner.ts`), which builds every stage's
agent session, passes the Agent SDK `thinking: { type: 'adaptive', display: 'summarized' }`
(`AGENT_THINKING` in `agent/thinking.ts`): the model decides when and how much to think, and
each thinking block it returns carries a readable summary of that reasoning. Anthropic returns
only a summary, never the raw reasoning, and thinking is billed the same whatever is shown.
There is no setting for it: it costs nothing material, and it is evidence for an audit of why
the agent did what it did. The credential's one-turn test, the list of models and the other
short probes do not ask for it.

Without the option, a one-turn session on `claude-opus-5-5` returned no thinking block at all,
not an empty one; with it, one thinking block with a sentence of summary came before the text,
for $0.0058 against $0.0055 (seen by hand on 27 November 2026,
[live-checks.md](live-checks.md#not-verified-live)).

**The settings layer.** The factory's own settings (`agentSettings` in `agent/sandbox.ts`) set
nothing that turns thinking off. A repo's `.claude/settings.json`, which is still loaded, could:
Claude Code's bundled code turns thinking off for `alwaysThinkingEnabled: false` (or
`MAX_THINKING_TOKENS` of 0), and `showThinkingSummaries` is its own switch for the summaries.
So every stage's settings layer, which ranks above the repo's, also gives
`alwaysThinkingEnabled: true` and `showThinkingSummaries: true` (`THINKING_SETTINGS`), the
values the factory wants and Claude Code's default for thinking. Whether the SDK's `thinking`
option already wins over those keys is not known; this makes it not matter.
`MAX_THINKING_TOKENS` in a repo's `env` is not pinned (below).

**What is stored.** Each assistant message is stored as an `assistant` event in `job_events`,
its content blocks as they came, through `transcriptContent` (`agent/thinking.ts`): a
`thinking` block keeps its `thinking` text and drops its `signature`, and a
`redacted_thinking` block keeps only its type and drops its `data`. Both are opaque encrypted
blobs, of no use to a reader and large. A thinking block that came with no text is kept with an
empty one. Before this, the blocks were stored whole, signature included, and on Opus 5.5 there
were none to store. The summary then goes through the same credential redaction as every other
text in the payload (`redact` in `agent/runner.ts`), is removed with the transcript by the
retention policy, and goes with the transcript, unchanged, into the job's export
(`/api/jobs/:id/export`) and the record of a change (`records/`). Nothing in the transcript is
limited in size, so nothing needs to count it. The dashboard shows it as a folded "Thinking"
line ([dashboard.md](dashboard.md#dashboard), the Job screen).

## The agent's sandbox

The shell commands an agent runs are confined by Claude Code's own sandbox
(code.claude.com/docs/en/sandboxing): bubblewrap and socat on Linux and WSL2, Seatbelt on
macOS. The repo's setup and verification commands, which the factory runs itself, are
confined by the same rules in the same engine ([below](#the-repos-setup-and-verification-commands)).
Neither runs on native Windows. The decisions are pure functions in
`agent/sandbox.ts`; `AgentRunner` (`agent/runner.ts`) passes what they give to the Agent
SDK as `settings`, the "flag" layer, which ranks above the target repo's
`.claude/settings.json` (still loaded: `settingSources: ['project']`) and below managed
settings.

**Which stages, where.** `sandboxPlan(stage, platform, allowUnsandboxed)`:

| Stage | Linux, macOS | Native Windows, setting off | Native Windows, setting on |
|---|---|---|---|
| Triage, refine, plan (no shell) | no sandbox needed | no sandbox needed | no sandbox needed |
| Review, release notes (read-only git commands) | sandboxed | runs as before | runs as before |
| Implement, fix, address, test (any command) | sandboxed | refused | runs unconfined, recorded on the job |

The setting is `allowUnsandboxedAgents` (`allow-unsandboxed-agents`), the factory's alone.
The stage runner refuses before it fetches or checks out anything (`noSandboxError` in
`stages/refusals.ts`, reason `sandbox_unavailable`); the agent runner refuses too, should it
ever be asked.

**The settings.** Every stage gets `disableAllHooks: true`, since hooks run outside any
sandbox and the repo's settings can declare them, the values that take away what else
the repo's settings could start ([Settings a repo still brings](#settings-a-repo-still-brings),
left out below), and the two that keep its thinking summaries on
([The agent's thinking](#the-agents-thinking), also left out below). A sandboxed stage also gets, for a data
folder `/var/lib/sigil-factory`, work folder `/var/lib/sigil-factory-work` and key
`/etc/sigil-factory/master.key`:

```json
{
  "disableAllHooks": true,
  "sandbox": {
    "enabled": true,
    "failIfUnavailable": true,
    "allowUnsandboxedCommands": false,
    "autoAllowBashIfSandboxed": false,
    "excludedCommands": [],
    "network": { "allowedDomains": ["<the job's allowedHosts>"], "deniedDomains": [], "strictAllowlist": true },
    "filesystem": {
      "disabled": false,
      "denyRead": [
        "/var/lib/sigil-factory",
        "/etc/sigil-factory/master.key",
        "/var/lib/sigil-factory-work/repos",
        "/var/lib/sigil-factory-work/workspaces",
        "/var/lib/sigil-factory-work/homes",
        "/var/lib/sigil-factory-work/references",
        "/var/lib/sigil-factory-work/caches"
      ],
      "allowRead": [
        "/var/lib/sigil-factory-work/workspaces/<job>",
        "/var/lib/sigil-factory-work/repos/<project>/<repo>-<hash>.git",
        "/var/lib/sigil-factory-work/homes/<job>",
        "/var/lib/sigil-factory-work/references/<job>"
      ],
      "allowWrite": ["/var/lib/sigil-factory-work/homes/<job>"],
      "denyWrite": ["/var/lib/sigil-factory-work/workspaces/<job>/.git", "/var/lib/sigil-factory-work/references/<job>", "<the job's protected paths, as far as the sandbox can name them>"]
    }
  }
}
```

systemd's credentials folder joins `denyRead` when the service runs with one, and so does
every repo's holdout folder ([Holdout suites](#holdout-suites)).

- `failIfUnavailable` is given because the docs disagree on its default. A sandbox that
  cannot start ends the run with an error result (`startup_failure_reason`
  `sandbox_required_unavailable`, the reason in `errors`); one that stops working later has
  Claude Code refuse each command with "Sandbox is required …". The runner turns either into
  a failure with reason `sandbox_unavailable` that quotes Claude Code and says what to
  install (`sandboxFailureMessage`), and stops the run at the first refused command.
- `allowUnsandboxedCommands: false` takes away the model's `dangerouslyDisableSandbox`, and,
  set in this layer, makes the sandbox admin-required: from Claude Code 2.1.285 the repo's
  `allowedDomains`, `allowWrite`, `excludedCommands` and the like are then not merged in.
  The SDK installed (0.3.330) bundles Claude Code 2.1.330. `strictAllowlist` is honoured from
  this layer and ignored from the repo's.
- **Network.** Only the job's `allowedHosts`, by name, through the sandbox's proxy. curl, npm
  and git over HTTPS honour the proxy variables Claude Code sets; Node's own `fetch` does with
  `NODE_USE_ENV_PROXY=1`, which `buildAgentEnvironment` always sets.
- **Reads.** Most of the machine stays readable, so the data folder, the key, systemd's
  credentials folder and the three folders of the work folder are denied, and the job's own
  workspace, its repo's clone and its home folder are read again (the narrower path wins).
  Other jobs' workspaces and home folders and other repos' clones stay unreadable. Sandbox
  paths are plain absolute paths, not the `//` form of a permission rule; one holding `*`,
  `?`, `[` or `]` would be read as a pattern, and the service refuses a work folder with one.
- **Git in the workspace.** The workspace is a worktree of the bare clone: its `.git` file
  names `<clone>/worktrees/<job>`, which holds the worktree's `HEAD` and index, and the clone
  holds the objects, the refs and the config. What the agent is asked to run there (`git
  status`, `diff`, `log`, `show`) only reads them, so the clone is readable and nothing in it
  writable: the factory commits, after the agent. `git status` would refresh the index if it
  could, and skips it when it cannot. The workspace's `.git` file is denied writing, since one
  rewritten could point the factory's own git, which runs outside the sandbox, at a config the
  agent wrote. Not yet seen to hold under the real sandbox.
- **The sandbox's stand-ins.** On Linux, Claude Code's sandbox denies writes to a set of
  protected names in the folder the agent runs in (`.bashrc`, `.gitconfig`, `.gitmodules`,
  `.mcp.json`, `.vscode`, `.idea`, `.claude/commands` and the rest), and for each the repo does
  not have it mounts `/dev/null` over a file it makes there. While the agent runs they are in
  the checkout, and `git status` listed them as untracked: in reference suite run h059r
  implement spent a turn on them. `WorkspaceManager.prepare` therefore writes the names,
  anchored at the top of the checkout, into the clone's `info/exclude`, which every worktree
  of it reads (`workspace/stand-ins.ts`, written only when one is missing). An exclude hides
  only what is untracked, so a tracked file of the same name, or the same name deeper in the
  repo, is unaffected. The names are copied from `@anthropic-ai/sandbox-runtime`'s
  `DANGEROUS_FILES` and `getDangerousDirectories()`; that runtime, which sandboxes the
  factory's own commands, made no stand-ins in the checkout when tried (0.0.83). To them are
  added the files Claude Code itself protects under `.claude/` in the folder it runs in
  (`settings.json`, `settings.local.json`, `skills`, `hooks`, `launch.json`, `workflows`,
  `routines`, `output-styles`, `scheduled_tasks.json`, `loop.md`), read from Claude Code
  2.1.330: without them a real job on Linux showed an untracked `.claude/` folder of
  stand-ins (bug 705). `.claude/` itself is not excluded, so a file the agent adds there, such
  as a rule, is part of the change. A newer Claude Code may protect more names; the list is
  checked when the Agent SDK is upgraded. Not yet seen on a real job after the change.
- **Writes.** The working directory and the per-user temp folder, by default, and the job's
  home folder. The agent's `HOME` is that folder, made empty with the workspace: on Linux the
  service's own home is the data folder, which the sandbox closes, and npm, pip, cargo and
  the rest need a home for their caches. Each job therefore downloads its packages afresh.
- **Recorded.** A sandboxed stage records a `sandbox` event with the hosts its commands may
  reach, and one that runs without a sandbox an event saying so; the Job detail screen shows
  both, and marks the second beside the job's status.

**Hosts it refused.** In a sandboxed stage, the agent runner reads the result of each of the
agent's Bash calls for the runtime's `<sandbox_violations>` block and collects the hosts of its
`deny network-outbound` lines (`refusedHosts` in `agent/sandbox.ts`: the port dropped, lower
case, each once, in the order seen). Only a command's result is read, for this and for a
command refused because the sandbox stopped working: another tool's result, such as a
discovery tool's answer, holds other people's text, which could be written to look like the
sandbox's and have a person told to let a host through. It logs them as a warning and returns them as the result's `refusedHosts`. The
stage runner names them with the setting that lets them through (`refusedHostsNote`, the
`'agent'` wording): before the footer of a stage's comment (`withNoteBeforeFooter` in
`stages/wording.ts`), or after the error of a failed one. Nothing is let through by it.

**How long a shell command may run.** Claude Code's Bash tool stops a command after
`BASH_DEFAULT_TIMEOUT_MS` unless the agent gives it a timeout of its own, and allows none
longer than `BASH_MAX_TIMEOUT_MS` (2 and 10 minutes when neither is set, which is too short for
a cold build of a large Rust or C++ workspace). For implement, fix, address and test, the
stages that run any command they choose, the agent runner sets both in the settings layer's
`env`, beside `repoSettingsOverrides`, so the repo's own `.claude/settings.json` cannot change
them: the most is the job's `agentCommandMinutes` (30 by default, from 2 to 240, at any level),
the default the smaller of that and 10 minutes (`shellTimeLimits` and `shellTimeEnvironment` in
`agent/shell-time.ts`). Other stages keep Claude Code's own. The Bash tool's description tells
the agent the limits it runs with, and those four stage prompts say what to do about a long
build and a command stopped at its limit. The repo's setup and verification commands, which
the factory runs itself, have their own limit (`commandMinutes`, below).

The rules themselves (what is denied, read again, written and reached) are built once, by
`sandboxRules`, for the agent's settings and for the factory's own commands below, so the
two cannot drift apart; a unit test holds them to the same paths and hosts.

### The repo's setup and verification commands

The factory runs a repo's setup commands (before the agent) and verification commands
(after it) itself, for implement, fix, address and test. They run code from the repo, which
the agent may have written, so they are confined by the same rules, in Anthropic's sandbox
runtime (`@anthropic-ai/sandbox-runtime`, Apache-2.0), the engine of Claude Code's own
sandbox, used as a library: bubblewrap, socat and a seccomp filter against new Unix sockets
on Linux, Seatbelt on macOS. `stages/publishing.ts` (`runCommands`) decides and builds;
`workspace/sandboxed-shell.ts` runs.

- **Where.** `commandsPlan(platform, allowUnsandboxed)`: sandboxed on Linux and macOS,
  whatever the setting; on native Windows unconfined with `allow-unsandboxed-agents` on, and
  refused with it off. The stages that run these commands are the stages refused there
  without the setting (`sandboxPlan`), so in practice the refusal comes first; a unit test
  holds the two lists together. The runtime's Windows support (a dedicated local account and
  machine-wide filters, set up once by an administrator) is not used.
- **The configuration** (`commandSandboxConfig`), for the same install as above:

  ```json
  {
    "network": { "allowedDomains": ["<the job's allowedHosts>"], "deniedDomains": [], "strictAllowlist": true },
    "filesystem": {
      "denyRead": ["<as for the agent>"],
      "allowRead": ["<the job's workspace, clone and home folder>"],
      "allowWrite": ["/var/lib/sigil-factory-work/workspaces/<job>", "/var/lib/sigil-factory-work/homes/<job>"],
      "denyWrite": ["/var/lib/sigil-factory-work/workspaces/<job>/.git"]
    }
  }
  ```

  The runtime writes nothing by default but its own temporary folder (`/tmp/claude`), so the
  workspace is named. It is given no callback to ask about a host, and `strictAllowlist`, so
  every host not listed is refused at its proxy. It also always refuses writes to shell and
  git configuration, `.git/hooks`, `.vscode`, `.idea`, `.claude/commands`, `.claude/agents`
  and `.mcp.json` in and below the workspace.
- **How long each may run.** The job's `commandMinutes` (20 by default, from 1 to 240, at any
  level), given to every setup, verification and holdout command as its `timeoutMs`
  (`runCommands` in `stages/publishing.ts`). A command still running then is stopped with its
  whole process group, the step is `timedOut`, and the account on the work item says how long it
  was given and which setting gives it longer (`describeFailure`, from the result's `timeoutMs`).
- **What of a failed command's output is kept.** Its last 80 lines (`outputTail`), each line
  longer than 1,000 characters cut to its first 600 and last 200 with how many were left out
  between them (`cutLongLines` in `stages/long-lines.ts`): a failed Rust build prints rustc
  command lines of many thousands of characters. That is what the work item's comment and the
  job's error hold, and what a later stage is told of the failure. The hosts the sandbox refused and whether
  a process was killed are read from the whole output.
- **The environment** (`commandEnvironment`): `cleanEnvironment`'s, with `HOME` the job's
  home folder, `TMPDIR` a folder `tmp` in it (made before each command, and set again inside
  the sandbox over the runtime's shared `/tmp/claude`), and `NODE_USE_ENV_PROXY=1`. Where the
  commands run unconfined, the environment is `cleanEnvironment`'s, as before. The repo's own
  variables ([below](#a-repos-environment-for-its-jobs)) go over `cleanEnvironment`'s and under
  `HOME`, `TMPDIR` and `NODE_USE_ENV_PROXY`, and the holdout's `SIGIL_HOLDOUT_*` go over them.
- **The runtime's one manager.** The runtime keeps one `SandboxManager` for the process.
  `initialize` is called with the first command's configuration (it starts the proxies and,
  on macOS, a watch of the system log for what Seatbelt refused); a failure is tried again by
  the next command. Each command is wrapped with its own configuration
  (`wrapWithSandbox(command, undefined, config, signal, { commandId, commandText })`), which
  sets its file rules: bubblewrap's mounts or the Seatbelt profile are made per command. The
  network is not per command: the proxy decides by the manager's configuration, and the
  runtime's per-command allow lists are ignored under `strictAllowlist` and are, in its own
  words, attribution and no boundary between commands. So commands run side by side only
  while their jobs allow the same hosts (compared as a sorted list); a command whose job
  allows others waits until those running have ended, `updateConfig` then installs its
  configuration, and waiting commands start in the order they came. Most installs give every
  repo the same hosts, so jobs rarely wait. A command cancelled while it waits does not run.
  After each wrapped command `cleanupAfterCommand` is called, once: the runtime counts the
  sandboxes it handed out and removes the placeholders it made for paths that did not exist
  only when none is running (removing one under a running sandbox would undo a deny there).
- **A sandbox that cannot start.** `initialize` refuses when bubblewrap, socat or ripgrep
  (which the runtime uses on Linux to find the files it always protects) is missing; the
  wrap can fail too; and bubblewrap, once started, can be refused the user namespace it needs
  (Ubuntu 24.04's AppArmor restriction), when it says so on the first line of the output
  (`bwrap: …`; on macOS `sandbox-exec: …`, `commandSandboxFailure`). Each is the result's
  `sandboxFailure`, verification stops there, and the job fails with reason
  `sandbox_unavailable` and the words of `commandSandboxFailureMessage`, which say what to
  install. Nothing is run unconfined instead.
- **A command that ran and failed** is a failed setup or verification as before. Its output
  then ends with what the runtime refused it (`annotateStderrWithSandboxFailures`, a
  `<sandbox_violations>` block: a refused host on every platform, and on macOS a refused read
  or write), so that the tail on the work item says why. The hosts in that block
  (`refusedHosts`, read from the whole output, not only the tail) are also named above the
  tail, each once, with the setting that lets them through (`refusedHostsNote`, the
  `'commands'` wording, at most 10 named). On Linux a refused read or write
  shows only as the command's own error ("No such file or directory" for a hidden folder,
  "Read-only file system" for a write): the runtime's Linux monitor takes its rules at
  `initialize` and would misjudge commands with rules of their own, so it is not started.
- **A process killed with SIGKILL.** A failed command whose shell exited with 137, or whose
  output says a process was killed (bash's "Killed", cargo's `signal: 9, SIGKILL: kill`,
  Node's `SIGKILL`), and which the factory did not stop for its time limit, is marked
  `killed` (`killedBySignal` in `stages/verify.ts`), and its account says that on Linux this
  is most often the out-of-memory killer and how to tell (`KILLED_NOTE`). Nothing can tell it
  for certain from inside the job. The unit's `OOMPolicy=continue` keeps such a kill to the
  one process: systemd's default would stop the whole service
  ([Memory for heavy builds](playbooks/linux.md#memory-for-heavy-builds)).
- **Recorded.** On a machine with no sandbox, the job's `sandbox` event says the setup and
  verification commands ran without one too (`commandsSandboxed: false`).
- **Tested** with the real runtime by `workspace/sandboxed-shell.integration.test.ts` on
  Linux and macOS: a stand-in data folder and two jobs; a read of the data folder or another
  job's workspace fails and the marker is not in the output, a write outside the workspace
  fails and the file is not there, a host not allowed is refused at the proxy, and writes in
  the workspace, `HOME` and `TMPDIR` work; and, as a control, the same commands unconfined
  read and write. It does not skip on Linux when bubblewrap, socat or ripgrep is missing.

### Settings a repo still brings

The agent runs with `settingSources: ['project']`, so the target repo's
`.claude/settings.json` is loaded. Hooks are off (`disableAllHooks`). What else it could make
Claude Code run outside the sandbox, and what the factory does about each
(`repoSettingsOverrides`, given to every stage in the settings layer, which ranks above the
repo's). What Claude Code's docs say is marked as such; the rest is read from the installed
SDK's `Settings` type, its bundled code, or inferred. None of it has run against a real agent
yet ([live-checks.md](live-checks.md#not-verified-live)).

| Key | Runs or reaches | Done |
|---|---|---|
| `hooks` | commands, outside the sandbox (docs) | `disableAllHooks: true` (part 1) |
| `statusLine`, `fileSuggestion` | a command (docs) | covered by `disableAllHooks`, which the docs say turns these off too; a headless session also shows neither |
| `subagentStatusLine` | a command (SDK type) | not covered by name; a headless session shows no agent panel (inferred) |
| `apiKeyHelper` | a command, whose output becomes the API credential. The docs rank it above `CLAUDE_CODE_OAUTH_TOKEN` and below `ANTHROPIC_API_KEY`, so with a subscription token it would run and win | `""`: the bundled code treats an empty helper as none (read, not seen) |
| `awsAuthRefresh`, `awsCredentialExport`, `gcpAuthRefresh` | commands, for Bedrock and Vertex (docs) | `""`, and the provider switches pinned off (below) |
| `otelHeadersHelper` | a command, with telemetry on (docs) | `""`; the docs also say project files cannot set the telemetry exporter variables |
| `proxyAuthHelper` | a command (SDK type) | `""` |
| `enabledMcpjsonServers`, `enableAllProjectMcpServers`, `.mcp.json` | local MCP servers, outside the sandbox (docs) | `strictMcpConfig: true` (part 1): per the SDK's type, only servers passed by the factory, none, ignoring `.mcp.json`, settings and plugins |
| `enabledPlugins`, `extraKnownMarketplaces` | a plugin's hooks (off), MCP servers (off), monitors and LSP servers, which run outside the sandbox (docs) | the factory fetches and loads them itself, without those parts ([A repo's plugins](#a-repos-plugins)). Claude Code did not install the repo's marketplace itself in a live session with a new `HOME` (`claude-plugins`, 11 December 2026, native Windows): the declared plugin was loaded once, from the job's folder. Not neutralised by a setting, which is a map per plugin |
| `env` | variables for Claude Code and everything it starts: `ANTHROPIC_BASE_URL` or a provider switch would send the credential or the session elsewhere, `NODE_OPTIONS` or `LD_PRELOAD` would load code into what it starts outside the sandbox (git, ripgrep) | these pinned, since per the docs the highest layer's value of a variable applies and an empty value is none: `ANTHROPIC_BASE_URL` to the API's own address, `ANTHROPIC_AUTH_TOKEN` empty, `ANTHROPIC_API_KEY` empty when the job runs on a subscription token, `CLAUDE_CODE_USE_BEDROCK`, `_VERTEX`, `_FOUNDRY` `0`, `NODE_OPTIONS`, `LD_PRELOAD`, `LD_AUDIT`, `DYLD_INSERT_LIBRARIES`, `BASH_ENV`, `ENV` empty. **Open-ended**: any other variable a repo sets reaches Claude Code and what it starts (the proxy variables, `GIT_*`, `PATH`) |
| `disableSkillShellExecution` | a repo's skills and commands running inline shell (docs) | `true` |
| `agent` | a named agent's prompt, tools and model for the session (docs) | not neutralised; the factory's `tools`, `allowedTools` and `disallowedTools` options still apply (inferred) |
| `permissions.allow` | wider tool rules, merged across layers (docs) | not neutralised; trust-gated per the docs. The sandbox still confines a command it allows |
| `permissions.defaultMode` | `bypassPermissions` or `auto` | ignored from project files (docs); the factory passes `dontAsk` |
| `processWrapper`, `policyHelper`, `sshHostCommands`, `sandbox.bwrapPath`, `sandbox.socatPath` | commands | not read from project files (SDK type and docs) |
| `model`, `outputStyle`, `attribution`, `companyAnnouncements`, `cleanupPeriodDays`, `forceLoginMethod` | nothing outside the sandbox | left; the factory passes its own model, and strips attribution itself |
| `alwaysThinkingEnabled`, `showThinkingSummaries`, `env.MAX_THINKING_TOKENS` | nothing outside the sandbox, but they could turn off the thinking summaries the transcript keeps ([The agent's thinking](#the-agents-thinking)) | the first two pinned to `true` (`THINKING_SETTINGS`); `MAX_THINKING_TOKENS` not pinned, since what Claude Code makes of an empty value is not known |

**Trust in an SDK session.** The docs say a project's `permissions.allow`,
`additionalDirectories`, marketplaces and "most env values" apply only once the folder is
trusted, and that the trust dialog is not shown in an SDK session; one page reads that as not
trusted, another as accepted. Seen by hand on 26 November 2026 (Claude Code 2.1.330, native
Windows, [live-checks.md](live-checks.md#not-verified-live)): a project's `apiKeyHelper` and a
`SessionStart` hook both ran in an SDK session with `settingSources: ['project']` when nothing
stopped them, so the session acts on project settings as if trusted, at least for those two.
With this layer, neither ran and the agent worked. So the table above is reachable, and its
overrides are what stop it. Loading no settings files (`settingSources: []`), and the repo's
`CLAUDE.md` some other way, would remove the question for the keys not listed.

**What the sandbox does not cover.** Claude's file tools (Read, Edit, Write, Glob, Grep),
which the deny rules keep out of the data folder and the key (`agent/denied-paths.ts`); what
a repo's settings can still start (above); native Windows, where neither the agent's commands
nor the factory's own are confined.

### A repo's environment for its jobs

A repo's environment variables for its jobs ([using-the-factory.md](using-the-factory.md#the-other-stages))
are a column of `repos`, `job_environment` (JSON, a list of `NAME=value` lines, null for none;
migration `0035`), set with `POST /api/settings/repos` and `jobEnvironment`, which asks for the
password again, and the admin command's `set-environment`. Like the setup commands they belong
to one repo and nothing is inherited. The pure rules are in
`packages/shared/src/job-environment.ts`, used by the route, the admin command and the job.

- **What is refused** (`jobVariableNameProblem`): a name that is not one (letters, digits and
  underscores, not starting with a digit); a name the factory sets or the service passes
  (`PATH`, `HOME`, `TMPDIR`, `TMP`, `TEMP`, `USER`, `LOGNAME`, `SHELL`, `PWD`, the proxy
  variables, the certificate variables); one a shell reads before or while it runs a command
  (`ENV`, `IFS`, `CDPATH`, `SHELLOPTS`, `PS4`, `PROMPT_COMMAND`, `GLOBIGNORE`); one that names a
  program another runs (`PAGER`, `EDITOR`, `VISUAL`, `LESSOPEN`, `LESSCLOSE`,
  `RIPGREP_CONFIG_PATH`); and the families `SIGIL_`, `ANTHROPIC_`, `CLAUDE_`, `BASH_`, `GIT_`,
  `SSH_`, `LD_`, `DYLD_`, `OTEL_`, `AWS_`, `AZURE_`, `GOOGLE_`, `CLOUDSDK_`, `VERTEX_` and
  `NODE_` but `NODE_ENV`. Names are compared in upper case, since some programs read either
  spelling. The reason is that the agent's variables are Claude Code's own: Claude Code, and
  the programs it runs outside the sandbox (git, ripgrep), read them before any sandbox
  applies. A value may not hold a line break or NUL, and is at most 1,000 characters; a repo
  may give at most 40, each name once.
- **Stored tidied** (`tidyJobEnvironment`): the name without the spaces around it, the value as
  written, blank lines dropped. Every problem is refused at once, with 400 and each reason.
- **Given to a job** (`jobEnvironment`): `JobSettings.jobEnvironment` carries the lines, read in
  the same batch as the rest. The stage runner passes their variables to the agent
  (`AgentRunRequest.environment`, laid over `cleanEnvironment`'s in `buildAgentEnvironment`
  and under what the factory sets: `HOME`, the credential, `NODE_USE_ENV_PROXY`), so Claude
  Code and every command it runs have them; `runCommands` passes them to the setup,
  verification and holdout commands (`commandEnvironment`). A line stored before a rule
  refused its name is left out of the job, and the service's log has a warning naming it.
  Values are taken as written, but for the job's places (`expandJobValue`): `$CACHE`,
  `$JOB_HOME` and `$WORKSPACE`, as `$NAME` or `${NAME}` and not followed by more of a name, are
  the job's warm cache, its home folder and its workspace (`jobPlaces`; a job given no cache
  leaves a variable naming `$CACHE` out, in `cold`). `$HOME` in a value is those five
  characters. `PATH` is refused but as `PATH=$PATH:<folders>` or `PATH=$PATH;<folders>`
  (`isPathAppend`), which adds to the environment's own `PATH` (spelt `Path` on Windows, which
  is the one added to), joined with the separator of the platform the factory runs on
  (`path.delimiter`: `;` on Windows, `:` elsewhere; bug 696). What follows the first separator
  is taken as written, so on Windows its folders are separated with `;`.
- **One function** (`withJobVariables` in `agent/environment.ts`) lays the variables over an
  environment, for the agent's (`buildAgentEnvironment`) and the commands' (`commandEnvironment`)
  alike, so both are given the same; a unit test holds them together.
- **Not a secret.** The lines are shown on the dashboard to every role, and in the audit
  entry of the change. A credential a build needs belongs in the host's own configuration,
  outside the factory.

### A repo's warm-up

A repo's warm-up ([Warm-ups](using-the-factory.md#warm-ups)) is a column of `repos`,
`warm_up` (JSON, a `WarmUp`, null for none; migration `0036`), set whole with
`POST /api/settings/repos` and `warmUp`, which asks for the password again, and the admin
command's `set-warm-up`. The pure rules are in `packages/shared/src/warm-up.ts`
(`tidyWarmUp`), used by the route and the admin command.

- **What it is:** `commands` (run in order), `keyFiles` (paths from the repo's root), `probe` (a
  command, or null) and `paths`, each `{ path, mode: 'read' }` or
  `{ path, mode: 'copy', to: 'home' | 'workspace' }`, a path from the cache's root. In the
  dashboard and the admin command a cache path is one line, `read <path>` or
  `copy <path> to home|workspace` (`parseCachePath`, `cachePathLine`). A warm-up that builds
  (story 653) also has `build`, its build commands, and `outputs`, the folders they leave, paths
  from the repo's root; both are left out of one that does not build, so a warm-up stored
  before them is read as it was (`buildCommandsOf`, `buildOutputsOf`, `buildsOutput`).
- **What is refused:** key files, a probe or cache paths with no commands (no commands is no
  warm-up); a warm-up with no key file (its cache would never be refreshed) or no cache path;
  more than 20 commands, key files or cache paths; a command or path longer than 1,000
  characters, or holding a line break or NUL; a path that is absolute, starts with `~` or a
  drive, holds a backslash, `..`, `.` or an empty folder name (`relativePathProblem`); a key
  file or a cache path given twice; a cache path in `.build-output` (`BUILD_OUTPUT_FOLDER`),
  which holds the build output. Of a build: commands with no output folder, or output folders
  with no commands; more than 20 of either; an output folder that is not a relative path, is in
  `.git`, is given twice or inside another, or overlaps a path copied into the workspace. Every
  problem is refused at once, with 400 and each reason.
- **Filled, then given.** The factory fills and refreshes the cache by itself, outside any job
  ([Filling a repo's warm cache](#filling-a-repos-warm-cache)), and gives it to each job of the
  repo ([A job's warm cache](#a-jobs-warm-cache)).

### Filling a repo's warm cache

`warm-up/warm-ups.ts` (`WarmUps`) fills each repo's cache, outside any job (story 651). Its
pure part is `warm-up/key.ts`; its table is `warm_ups` (migrations `0037` and `0038`, and
`0050`, which adds `branch`; `WarmUpRepository`). A warm-up fills a cache of the default branch
(`branch` null), which any job of the repo may be given, or of a Feature branch (bug 708), which
only the jobs of that branch's run are.

- **Where.** A repo's caches are in `caches/<project>/<repo>-<hash>` in the work folder
  (`repoCachesPath`, named as the clone is), one folder per key, named by the key. A warm-up
  fills the key's own folder (story 653; before it, `.filling-<warm-up id>`, renamed when it
  succeeded), so that what its commands write names the paths jobs read it at: cargo's build
  output names the registry's sources by their absolute path. No job is given the folder
  before the warm-up is recorded as succeeded (`filledCaches`), the keeper leaves the key of a
  running warm-up alone, and a warm-up that fails removes the folder if it made it. It works in a
  checkout at `workspaces/warm-up-<id>` with a home folder at `homes/warm-up-<id>`. The retention runner
  leaves these alone: they are named after no job.
- **The key** (`warmUpKey`): a SHA-256 of a version, the commands, each key file's content at
  the commit (or that it is missing), and the probe and its output, without the spaces around
  it, and for a warm-up that builds, its build commands and output folders, and for a Feature
  branch's cache, the branch (bug 708), so that its key is never one a cache of the default
  branch or another branch has. A warm-up that does not build keys as it did before builds were
  added, and one of the default branch as it did before Feature branches had caches. The probe runs in the sandbox, with the repo's hosts and environment, in an empty home
  folder of its own; its exit code is part of its output, so a probe that fails keys a cache of
  its own, and one that cannot run (no sandbox) keys by why.
- **When it is queued.** `WorkspaceManager` calls `onFetched` after each job's fetch, which
  `WarmUps.consider` answers without the job waiting. It reads the repo's warm-up alone first
  (`warmUpOf`, one small read), so a repo with none costs nothing more; for one with a warm-up,
  it reads the job's settings and the
  commit of the default branch in the clone (`fetchedHead`), whichever branch the job itself
  works from (see [A job's Feature branch](#a-jobs-feature-branch)), and the key files at it
  (`fileInClone`, `git show`, nothing fetched), works out the key, and queues a warm-up when
  the key's folder is not there. One look at a repo runs at a time. `queue` adds nothing while a
  warm-up of the same key is queued or running, and cancels a queued one of the same branch of an
  older key; another branch's is left. What goes wrong is logged, and the next fetch looks again.
- **A Feature branch's cache** (bug 708). When the job's fetch named a Feature branch
  (`featureBranch` in `consider`), as a story's or a bug's job of the run and the Feature's own
  jobs on its pull request do, the same look reads that branch's head and key files after the
  default branch's, with the probe's output it already has. It queues a warm-up of the branch
  (`queue` with `branch`) only when the branch's key files differ from the default branch's
  (`differingKeyFiles`), no cache of the default branch has the key those files would give (as
  when the default branch moved on after the Feature branch was made), and the branch's own
  key's folder is not there. So the run's first job after a story that changed `Cargo.lock` was
  merged into the Feature branch queues it, and the jobs after the warm-up start warm. After the
  last story, that first job is the review of the Feature's pull request, whose target is the
  default branch: it names the Feature branch all the same, or the review and address rounds on
  the Feature's pull request would all start cold, as they did live before. Nothing is queued
  when a story's pull request is merged, before any job: the clone has not fetched the merge
  then, the job that follows is queued at once, and the worker starts a queued job before a
  warm-up, so the warm-up would start no sooner. The warm-up checks out the branch's commit and
  runs as any other: what it runs is the run's own code, which the factory merged after its own
  review and not a person's, and which every job of the run builds anyway; only those jobs are
  given it ([A job's warm cache](#a-jobs-warm-cache)).
- **A look between jobs** (bug 708). Every `warmUpLookIntervalMs` (5 minutes, `FactoryTimings`),
  and once at start-up, the factory asks each repo kept with a warm-up (`warmUpRepos`) for its
  default branch (`WorkspaceManager.refresh`: `git ls-remote --symref <url> HEAD`, read by
  `listedDefaultHead`). Only when its commit is not the clone's does it fetch, and then it calls
  `onFetched` as a job's fetch does, so a merge into the default branch queues its warm-up
  within minutes, not when the next job finds no cache. A repo no job has fetched since its clone
  was made is left for its first job; one whose default branch has not moved is not looked at
  again, so a warm-up that failed is retried at the next job's fetch, as before, not every
  5 minutes. What goes wrong is logged, and the next look asks again.
- **When it runs.** The worker's `fill` takes a warm-up (`claim`, the oldest queued) only when
  no queued job can start, and counts the warm-ups running with its jobs against Jobs at once
  (`placesTaken`).
  Its hold applies to both: a paused queue or a drain starts neither. A stop, or a drain's
  deadline, aborts them. When one ends, the worker looks at the queue again.
- **How it runs.** The commit is checked out, detached, into its checkout (`checkOut`, a worktree
  of the clone). The commands run in order (`runVerification`), in the sandbox of a job's
  setup commands (`warmUpSandboxConfig`: the checkout as workspace, its home, the repo's hosts,
  every holdout folder closed) with the cache's folder readable and writable too, and every
  other cache closed, as `caches/` is one of the work folders closed to every command. Their
  environment is the commands' (`commandEnvironment`, with the repo's variables, `$JOB_HOME`
  and `$WORKSPACE` its own) and `SIGIL_CACHE_DIR`, the cache's folder. Each command may run for
  `commandMinutes`. Where no sandbox runs it fails, unless allow-unsandboxed-agents is on.
- **The build** (story 653), when there is one, runs once the commands have all succeeded, in
  the same checkout, sandbox and environment, each command for `commandMinutes`. A build that
  fails fails the warm-up (its error starts "The build: "). Then each output folder is moved
  (`move`: a rename, or a copy with its times and a removal across file systems) from the
  checkout to `.build-output/<path>` in the cache's folder (`buildOutputMoves`, pure); one the
  build did not leave fails the warm-up, naming it. The build output counts toward the cache's
  size.
- **How it ends.** When every command succeeds, the cache's folder is measured (`size`, every
  file's bytes, a link as a link) and held to the limits (`cacheLimitProblem`, story 654): no
  larger than `warmCacheGb`, and no larger than what `warmCachesGb` leaves of the caches kept
  beside it (`otherCachesBytes`: every recorded cache of another repo or another branch; not the
  branch's own older caches, which the new one replaces). Within them, its size is recorded (`size_bytes`) and the cache is there to give;
  past one, the warm-up fails saying the size it reached and which limit, and the folder is
  removed. A warm-up that fails or is stopped otherwise removes it too, if it made it: one that
  found its key's folder there already succeeds at once and runs nothing. The
  checkout and the home folder are always removed. The row records `succeeded`, `failed` or
  `cancelled`, with the first line of `describeFailure`, the end of the failed command's output
  (`outputTail`, 4,000 characters) and the hosts the sandbox refused it; each repo keeps its
  newest 10, and every succeeded one whose cache is there (`removed_at` null), which is how the
  factory knows its caches. The audit log has `factory.warm-up-start` and `factory.warm-up-end` by the factory,
  with the warm-up, its key and commit, its Feature branch when it has one, and how it ended;
  the service's log says the same.
- **At start-up** (`cleanUp`, before the worker starts): warm-ups left `running` are recorded as
  cancelled, and every `warm-up-*` checkout and home folder is removed, with the cache folder
  of each warm-up cancelled unless a cache of its key is recorded, and every `.filling-*` folder
  an older version left.
- **Shown** as the repo's `lastWarmUp` in `GET /api/settings` (`warmUpRunView`, with its
  `branch`), in its Warm-up group on the Settings screen, which names the Feature branch of one
  that has one.
- **A success** tells the keeper (`onFilled`, below), since the repo's oldest cache may now be
  past those kept.

### A job's warm cache

`warm-up/job-caches.ts` (`JobCaches`, story 652) gives a job its repo's cache. The stage runner
calls it once the workspace is prepared and a fix has merged the target branch in (`giveCache`,
after the kind's `merge` step), before `checkedOut`, the setup commands and the agent, and sets
the result as the workspace's `cache` (`JobCache`: key, folder, reads).

- **Which cache.** The newest key a warm-up of the repo filled and that is not removed
  (`filledCaches`, by `finishedAt`, each key with the commit its newest warm-up was keyed at and
  its branch), of the default branch or of one of the job's Feature branches (bug 708), whose
  folder is there and whose key files match the job's branch (bug 701). The job's Feature
  branches (`cacheBranches` in `workspace/target-branch.ts`, pure) are the target branch it works
  from and the branch it is checked out on, each where it is not the default branch: a story's
  jobs name the Feature branch (and their own branch, from which no warm-up fills a cache), a job
  on the Feature's pull request names the Feature branch, and a job of the default branch names
  none, so no other run's cache, and no Feature branch's cache, is ever given to it. The
  warm-up's key files are read from the job's checkout and, for each cache, at its commit in the
  clone (`fileAt`, which is `fileInClone`), before the turn below, and compared without line
  endings or the spaces around them (`differingKeyFiles`, pure); a file missing from both
  matches. It is chosen and held for the job (`CacheUse.hold`, by the job's ID) in one turn of
  `CacheUse.alone`, so that a cache the keeper is moving away is never chosen; the stage runner
  lets go of it (`release`) when it removes the workspace, and the keeper then looks again. The
  job's own key is not worked out: that needs the probe, which takes as long as a command. A job
  whose branch matches no cache whose folder is there starts cold: its record says why
  (`keyFilesColdReason`) and names the key files (`keyFiles`), and its comment ends with
  `keyFilesColdNote`, as one that starts cold for `factory:allow-dependencies` does. The note
  gives the record's reason, which compares the branch with the caches, not with the default
  branch: a job on the default branch between a key-file change and its warm-up starts cold too,
  and the note once said its branch differed from the default branch's (bug 703). Before bug
  701 the newest cache was given whatever the branch's lock file, and a job on a Feature branch
  whose story before it added a dependency failed offline. The key files are those of the tree
  the job builds: a fix of a pull request in conflict, or of one whose run built an earlier merge,
  and a Feature run's catch-up job merge the target branch in first (the kind's `merge` step),
  and the cache is chosen after it. Before bug 838 it was chosen before the merge, from the
  branch as it was: a fix whose merge brought in the default branch's new crates in `Cargo.lock`
  was given the cache, which lacked them, and its verification failed offline. Starting cold does not let a job add
  a dependency: that is still refused without `factory:allow-dependencies` (see
  [Dependency changes](#dependency-changes)).
- **What is given** (`jobCachePlan`, pure). A `read` path is named in the job's `cacheReads`,
  which `sandboxRules` adds to `allowRead` and to `denyWrite`: the agent's sandbox
  (`agentSettings`), the setup and verification commands' (`commandSandboxConfig`) and the
  holdout commands' (`holdoutCommandSandboxConfig`) all have it. `caches/` stays in `denyRead`,
  so the rest of the cache and every other repo's stay closed. A `copy` path is copied
  (recursive, links kept as they are, times kept; below) into the same path in the job's home folder or
  workspace, removed with them; a path copied into the workspace is first added to the clone's
  `info/exclude` (`excludeCacheCopies`, under its own heading), so it is never committed. A path
  the cache does not have is left out and named. A job of a stage that changes code
  (`changesCode`: implement, fix, address and test) is given the build output too (story 653): each
  output folder is copied from `.build-output/<path>` to `<path>` in the workspace, with its
  times, after the copy paths, and kept out of commits as they are.
- **How it is copied** (bug 735). A Rust repo's build output can be 15 GB, and the copy was made
  with `fs.cp` inside the service: every byte read and written on a slow disk, its page cache
  evicting the service's memory, and Node.js's thread pool, which also looks up host names and
  reads the dashboard's files, taken up by it. The dashboard stopped answering and Azure
  DevOps' queries timed out while one job started. On Linux `jobCacheFiles.copy` now runs
  `cp -R --no-dereference --preserve=mode,timestamps,links --reflink=auto -T -- <from> <to>` in a
  process started as a job's are (`lowPriorityArgv`: niceness 10, the idle I/O class, and the
  jobs' cgroup where there is one), and waits for it; a `cp` that fails fails the copy with the
  end of what it said. `--reflink=auto` clones each file where the file system can (XFS made
  with `reflink=1`, the default of `mkfs.xfs` since xfsprogs 5.1, and btrfs): the copy shares
  the cache's blocks until either changes, and takes a moment whatever its size. On ext4 it is
  still every byte. Elsewhere, or where there is no `cp`, `fs.cp` copies with
  `COPYFILE_FICLONE`, which clones where it can too (APFS on macOS). Before the first copy,
  `canClone` asks once whether the work folder clones files: it writes a file in the repo's
  caches folder, clones it with `COPYFILE_FICLONE_FORCE` into the workspaces folder, which
  fails rather than copy where cloning cannot be done, and removes both. The answer is the
  record's `cloned`; the log line and the transcript say "cloned" or "byte by byte", with how
  long the copies took.
- **`$CACHE`** is the cache's folder in the job's places (`jobPlaces`), for the agent and the
  commands alike.
- **A work item that allows new dependencies** (story 667). A job reads the cache read-only, and
  cargo reads it offline to reuse the build output (story 653), so a job with it cannot fetch a
  dependency the cache lacks. Before `forJob`, `giveCache` asks `coldForDependencies`
  (`stages/warm-start.ts`, pure): true when the repo has a warm-up, the job's stage changes code
  and so may add a dependency (`asksForWarmCache`: implement, fix, address and test), and the
  tags of the work item snapshot the job was handed hold `factory:allow-dependencies`
  (`ALLOW_DEPENDENCIES_TAG`, read with `hasTag`, trimmed and in any case). Refine, plan, the
  story plan's check and review add no dependency, and are given the cache as any job (bug 708;
  before it they started cold too): a review of a change that added one matches no cache by its
  key files, and starts cold for that. Then `forJob` is not called, so
  nothing is copied, no build output is given and no cache is held; the workspace's `cache` is
  null, so `jobPlaces` has no `CACHE` and `jobEnvironment` leaves out each variable that names
  it, as for any cold job. The record is `{ key: null, cold: DEPENDENCIES_COLD_REASON }`, which
  the transcript shows as "Started cold: …". `run` adds `DEPENDENCIES_COLD_NOTE` to the
  outcome (`withNote`, as for the hosts the sandbox refused): before the footer of the comment
  of a job that succeeded, after the error of one that failed once the cache was decided. A
  repo with no warm-up is cold for that, and the tag changes nothing there. Such a job is not
  given a copy of the cache it could add to either: cargo reuses the build output only when it
  finds the registry's sources at the path they were built from, which is the cache's own
  folder, and neither sandbox can lay a writable layer over a folder at its own path (the Linux
  sandbox has no overlay, and macOS's none at all), so a copy elsewhere would compile every
  dependency again, as a cold job does.
- **What a warm job is told.** The cache is known only once the workspace is prepared, after the
  prompt is first built, so the runner builds it again, as it does for a fix's conflicts: a job
  given a cache (`cache` not null) of a stage that `asksForWarmCache` (implement, fix, address,
  test) gets `apps/server/prompts/warm-cache.md`, read by `loadWarmCache` and appended by
  `withWarmCache` through `withFactorySection` with the tag `warm-cache`, after the conflicts
  section and before the guidance. It tells the agent not to work around a dependency the cache
  lacks (no vendoring, no copying the cache, no other registry, not online), to do the rest,
  and to say first in its answer that the work item needs `factory:allow-dependencies` and a
  rerun. A cold job is not given it.
- **Recorded** as a `warm-cache` event of the job (`recordCache`): the key, or null and why it
  started cold, how long the copies took and whether they were clones (`cloned`), the build output folders copied (`buildOutput`), the
  paths missing, and `readOnly: false` where no
  sandbox runs, since nothing then keeps the read paths read-only. The job's transcript shows
  it. A cache that cannot be given (a copy that fails) is logged, and the job starts cold.

### Keeping the warm caches

`warm-up/cache-keeper.ts` (`CacheKeeper`, story 654) removes what is not kept of `caches/`. Its
decision is `cachesToRemove` in `warm-up/key.ts`, pure.

- **What is kept.** Of each repo switched on, in a project switched on, with a warm-up
  (`SettingsRepository.warmUpRepos`), the newest recorded cache of the default branch whose
  folder is there (`presentCaches`, newest first): the one jobs are given. And of each Feature
  branch whose run has not finished (`keptBranches`, from
  `FeatureRunRepository.withFeatureBranch`; named by `branchName`, the branch in lower case, as
  Azure Repos takes branch names), its newest, apart from the default branch's (bug 708).
  Nothing older is kept for a job that started before the key changed: it holds the cache it
  was given (`CacheUse.hold`) until its stage has ended, so the keeper leaves it until then.
  `JobCaches.forJob` chooses a cache whose folder is there and holds it in one turn of
  `CacheUse.alone`, and the keeper reads what is held and renames what goes in another, so a
  job is never given a cache that is going. The one before the newest used to be kept too: on
  the demo server on 7 December 2026 that was 8.5 GB of a Rust repo's that no job held, and the
  disk filled. A job whose branch's key files match only an older
  cache (bug 701) starts cold once that cache has gone.
- **What goes.** Every other cache folder (a key's name) under `caches/<project>/<repo>-<hash>`:
  a repo's older keys, every cache of a finished Feature run, every cache of a repo switched off, removed or left without a warm-up, a
  renamed repo's old folder, and a folder nothing recorded. Not one a running job holds
  (`CacheUse.inUse`), nor the key of a running warm-up (`running`, read before the recorded
  caches, so that one renaming its folder into place and then recording it is seen as one or
  the other). `.filling-*` folders, which an older version filled, are the warm-ups' to remove.
- **How.** In one turn of `CacheUse.alone`, each folder that goes is renamed to
  `.removing-<key>-<time>` beside it, and the recorded caches that are going or whose folders are
  gone are marked removed (`markRemoved`, `removed_at`), so no job is given them again. Out of the
  turn, the renamed folders are removed (`fs.rm`), with any `.removing-*` an earlier run left. A
  folder that cannot be renamed or removed is logged, and the next run tries again. One run at a
  time: a call while one runs makes it run again once it ends. It never throws.
- **When.** At start-up, after the warm-ups' `cleanUp` and before the worker starts; after a
  warm-up fills a cache (`onFilled`); when a job lets go of a cache (`JobCaches.onReleased`); and
  when a person removes a repo's caches.
- **Removed by a person.** `POST /api/warm-caches/remove` (`{ project, repo }`; an operator's,
  with the password again) marks every recorded cache of the repo removed (`markRepoRemoved`),
  runs the keeper, and asks `WarmUps.requeue` to look at the repo again at the default branch its
  last fetch found, which queues a warm-up once no cache has its key. Until a job has fetched the
  repo since the factory started there is no branch to look at, and the repo's next fetch looks.
  A cache a running job holds goes when it lets go. The audit log has `cache.remove`, with the
  keys and whether a warm-up was looked for; the factory's own removals are one
  `factory.cache-remove` per run, with each cache's folder and the start of its key.
- **Shown.** `GET /api/settings` gives each repo's `warmCaches` (`warmCacheView`: key, branch,
  size, when filled), newest first, which the Warm-up group lists, a Feature branch's as its run's; `status` prints their total against `warmCachesGb`
  (`warmCachesStatus`).

## Holdout suites

A repo's holdout suite ([Holdout suites](using-the-factory.md#holdout-suites)) is two columns
of `repos`, `holdout_commands` (JSON, null for none) and `holdout_dir` (migration `0032`),
set like the setup and verification commands: `POST /api/settings/repos` with
`holdoutCommands` and `holdoutFolder`, which asks for the password again, and the admin
command's `set-holdout` and `set-holdout-folder`. They are not scoped settings: a holdout
belongs to one repo, and nothing is inherited. The pure decisions are in
`stages/holdout.ts`.

**The folder.** `holdoutFolderProblem` refuses, when the folder is set (the route and the
admin command check it against the service's own folders) and again when a job starts: a
relative path; one the agent's permission rules or its sandbox cannot name (`rulePath`,
`sandboxPath`); the work folder, a folder inside it (every clone, workspace and home folder) or
around it; the data folder, inside it or around it; systemd's credentials folder, inside it or
around it; and a folder that holds the master key. It is stored normalised, without a trailing
separator (`tidyHoldoutFolder`).

**Kept from every agent.** A job's settings (`JobSettings`) carry its repo's holdout commands
and folder and `holdoutFolders`, every repo's holdout folder, read in the same batch as the
rest. Every stage's agent gets `Read(//<folder>)`, `Read(//<folder>/**)`, `Edit(//<folder>)` and
`Edit(//<folder>/**)` for each of them in `disallowedTools` (`holdoutPathRules`), beside the
data folder's, whatever its sandbox plan; a folder no rule can name fails the run with reason
`holdout_unusable`. Every folder is also in the sandbox's `denyRead` (`sandboxRules`), for the
agent's shell commands and for the repo's setup and verification commands, which run the
agent's code. Another repo's folder is denied too, so that no agent reads any suite.

**Run after verification, before the push.** `checkHoldout` in `stages/publishing.ts` runs
once the verification commands have passed, the change has been checked against the
protected paths and dependencies, and it has been committed, and before the push: in
`publish` for implement, fix, address and test, and in `pushMerge` for a clean merge of the
target branch. A run with nothing to push (an address job that answered without changes) runs
none. The commands run through `runCommands`, as the verification commands do, in the
workspace and the job's sandbox. Their environment adds `SIGIL_HOLDOUT_DIR`, the folder, and
`SIGIL_HOLDOUT_REPORT`, `<job's home>/holdout-report/junit.xml`. A stage that changes code is
refused before anything is checked out (`holdoutRefusal`, reason `holdout_unusable`) when the
repo has holdout commands and no folder, or a folder the host cannot keep from the agent.

**Their sandbox.** The holdout commands run the agent's change with the suite readable, so
`holdoutCommandSandboxConfig` takes the verification commands' configuration and changes three
things:

- **No network.** `allowedDomains` is empty, whatever the job's `allowedHosts`, under
  `strictAllowlist`: the proxy refuses every host, and nothing else reaches out of the network
  namespace (Linux) or past Seatbelt (macOS). Nothing can be fetched either, so the checkout
  must already hold what the commands need. When a holdout command fails and the runtime's own
  account at the end of its output (`<sandbox_violations>`) has a refused connection
  (`networkRefused`), the job's error says the sandbox refused it the network. A command that
  failed for want of network some other way (no proxy variables honoured, a DNS lookup) is not
  told apart, so nothing is said of it. Under an empty list the commands wait for other jobs'
  commands with other hosts, as any change of network policy does
  ([above](#the-repos-setup-and-verification-commands)).
- **Writes only to two fresh folders** in the job's home folder (`holdoutPaths`):
  `holdout-home`, which is their `HOME` and holds their `TMPDIR` (`holdout-home/tmp`), and
  `holdout-report`. The workspace, the clone and their holdout folder are read-only to them, and
  the rest of the job's home folder (the agent's caches) is closed to them: it is not among what
  they read again inside the closed `homes`, because on Linux the runtime binds a folder read
  again after the writable folders inside it, and so would hide those behind a read-only copy;
  the two folders are read again themselves. The runtime lets every command write its
  own temporary folder (`/tmp/claude`; `/private/tmp/claude` on macOS) and, where the service's
  home is not inside a folder the sandbox closes, `~/.npm/_logs` and `~/.claude/debug` under it,
  whatever it is configured with; other jobs' commands and agents can read those, so they are in
  the holdout commands' `denyWrite` (`runtimeWritableFolders`), and the factory makes each first,
  so that the sandbox binds an existing folder read-only instead of standing a placeholder in for
  it. The service's home is `os.homedir()` (`ServiceFolders.home`): the data folder for the
  Linux service, the service's own folder on macOS.
- **Their own holdout folder readable**: it is left out of `denyRead`, with any other repo's
  that is the same folder, inside it or around it. Every other repo's stays denied.

**Nothing left behind.** Before the commands run, `holdout-home` and `holdout-report` are
emptied (`workspace/holdout-files.ts`); once they have ended (passed, failed, timed out,
cancelled, or not started because the sandbox would not), the report is read and both folders
are removed, in a `finally`. A failure to remove them is logged: they are in the job's home
folder, which goes with the workspace when the job ends. No later job reuses this job's
workspace or home folder: both are named after the job, emptied when it starts and removed when
it ends (`WorkspaceManager.prepare` and `remove`); the repo's clone, which jobs share, is not
writable to any command. So nothing the holdout commands could write survives them where a
later run, or a later stage's agent, could read it, and nothing they write is in the commit,
which was made before they ran.

**What a failure says.** The job fails with reason `holdout_failed` and an error from
`holdoutFailure`: that the suite failed and how its last command ended, whether the sandbox
refused that command the network (above), and the failing scenarios of the JUnit report, read
only when a command failed and only as a plain file (not through a link), at most 5,000,000
bytes. `parseHoldoutReport` reads the part of XML that
JUnit reports use: a `<testsuites>` or `<testsuite>` root, each `<testcase>` with a
`<failure>` or `<error>` child named `classname.name`, on one line, at most 160 characters,
without backticks, each once, at most 20 named and the rest counted. Anything that is not well
formed names none, and the error says the report could not be read. That error is what the
worker posts on the work item, stores as the job's `error` (which a later run reads among the
work item's comments, and a notification may carry), and what a pull request would be told;
nothing of the commands' output is in it, and no prompt is given more. The whole output
(`holdoutOutputText`: each command, what it printed and how it ended, at most its last
1,000,000 characters) is the outcome's `holdoutOutput`: the worker stores it in
`jobs.holdout_output`, and the stage runner logs it at `warn` with the job's id. It is not in
`GET /api/jobs/:id`, the jobs list, either export of a job or the record of a change; the job's
detail view says only `holdoutOutputKept`, and `GET /api/jobs/:id/holdout` gives it to
operators and administrators (`requiredRole`; a viewer is refused, as for every reader of the
rule). The retention policy removes it with the job's transcript.

**What it does not hold.** On a machine with no sandbox (native Windows with
`allow-unsandboxed-agents` on) the agent's shell commands can read the folder; only its file
tools cannot. None of the protections above holds there either: the holdout commands run
unconfined, with the network, and can write wherever the service's account can. A report the
code under test writes could name what it likes, so the names are capped as above. Tested:
the decisions by `stages/holdout.test.ts`, the deny rules and the holdout commands' sandbox
by `agent/denied-paths.test.ts`, `agent/sandbox.test.ts` and
`agent/runner.integration.test.ts`, the order, the folders made and removed, and the words
by `stages/runner.test.ts`, the files by `workspace/holdout-files.integration.test.ts`, the
storage and the roles by `api/holdout.integration.test.ts`, and, with the real sandbox on
Linux and macOS (only on the pipeline: native Windows has none), by
`workspace/sandboxed-shell.integration.test.ts`: a verification command cannot read a file
in the holdout folder, nor list it; a holdout command can read its own folder and not another
repo's, nor the rest of the job's home folder; it reaches no host, even one the job allows,
and the runtime says so; and a copy of the suite it makes in the checkout, the job's home
folder, the holdout folder or the runtime's temporary folder is refused and not there, while
its own `HOME`, `TMPDIR` and report are written.

## Protected and watched paths

A repo's protected paths (`protectedPaths`) are never committed to; its watched paths
(`watchedPaths`) are flagged on the pull request, on the work item and in the review. Both
are lists of path patterns from the root of the repo in the scoped settings, held in the
job's settings snapshot like every other.

**The patterns.** `packages/shared/src/path-patterns.ts` checks them (`pathPatternProblem`:
no absolute path, backslash, comma, leading `!`, empty, `.` or `..` folder, `**` inside a
name, unclosed `[`, unpaired parenthesis or control character) and matches them
(`pathMatches`): `*` and `?` within one name, `[abc]`, `[a-z]` and `[!abc]` for one character,
`**` as a whole folder for any number of folders, none included; anchored at the root; a
pattern matches a path or any folder above it, so `docs/legal` covers what is in it; a name
that begins with a dot matches like any other, and letter case always counts. The matcher is
the factory's own, a regular expression per pattern, rather than Node's `path.matchesGlob`,
which does not match a dot-name through `*` or `**` (so `secrets/**` would miss
`secrets/.env`, and `**/CLAUDE.md` would miss `.claude/CLAUDE.md`), ignores letter case on
Windows and macOS only, and was experimental, printing a warning, before Node.js 24.8, while
the factory supports any Node.js 24. No dependency was added.

**What a change touches.** `WorkspaceManager.changedFiles(target, from)` stages everything
(`git add --all`, as `commitAll` does, so ignored files stay out) and reads
`git diff --cached --name-status -z -M --no-ext-diff --no-textconv <from> --`
(`workspace/changes.ts` parses it): added, modified, deleted, type-changed, and a rename with
both its paths. A stage that changes code lists its change against the commit the job
started from (`Workspace.commit`), so earlier commits on a branch, a person's included, are
not counted again; a review lists the pull request's change against
`git merge-base HEAD refs/remotes/origin/<target branch>` (`mergeBase`), which is what
`git diff origin/<target>...HEAD` shows the agent. `fileAt(target, at, path)` reads a file at a
commit, or as staged when `at` is null, with `git show`; a file that is not there is null.

**The decisions**, in `stages/path-checks.ts`, pure: `protectedHits` (each file whose path, or
the path a rename came from, a protected pattern matches, with the patterns), `manifestsToRead`
and `scriptsChanged` (a `package.json` a watched pattern matches is read before and after,
and counts only when its `scripts`, compared with their keys sorted, differ; text that is not
JSON counts as changed), and `watchedHits` (each watched file with why: the reason of the
default pattern that matched it, "package scripts" for a manifest, "listed in the watched
paths" for a pattern of a person's). The wording is there too: `protectedPathsError`,
`watchedNote` and `watchedTask`.

**Where it runs.** In `publish` (`stages/publishing.ts`), after the verification commands and
before `commitAll`: `checkChange` lists the change and decides. A protected hit fails the job
with reason `protected_paths` and nothing is committed or pushed; a failure to list the
change fails it as a publish failure. Watched hits put `watchedNote` first in the description
of a pull request the factory creates (`pullRequestDescription`) and first in the work item's
comment, and on a pull request that was already open, whose description the factory does not
touch, post it as a closed thread (closed, so no address job takes it for a review
comment). A review's `checkedOut` step (`checkOutForReview` in `review-run.ts`) adds
`watchedTask` to the task: the files in a `<watched_files>` block, since their names come from
the change; a lookup that fails is logged and the review runs without them.

**Keeping the agent from writing them**, on top of the check, which is the guarantee:

- The file tools: `protectedPathRules` (`agent/denied-paths.ts`) gives `Edit(//<workspace>/<pattern>)`
  and `Edit(//<workspace>/<pattern>/**)` for each pattern, added to the service's deny rules in
  `disallowedTools`. An `Edit` rule also covers Write and NotebookEdit; reading is left alone.
  Permission rules are gitignore patterns, which spell `*`, `?`, `[ ]` and `**` as the setting
  does. Not yet seen to hold live.
- The sandbox: `protectedWriteDenies` (`agent/sandbox.ts`) adds them to `denyWrite` in
  `sandboxRules`, so the agent's sandbox and the one around the setup and verification
  commands get the same. The sandbox runtime takes git-style patterns on macOS, so there each
  pattern is given as it is and with `/**`. On Linux bubblewrap binds plain paths only, and
  the runtime skips any write entry with a wildcard, so only a pattern with none, a trailing
  `/**` aside, is given, as the path it names (`plainPathOf`); a path that does not exist yet is
  covered by an empty read-only placeholder the runtime makes for as long as a command runs
  (and a missing folder above it is mounted empty and read-only too). A pattern such as
  `**/*.pem` cannot be expressed to the sandbox on Linux: there only the file tools' rules and
  the check before the commit hold it. Native Windows has no sandbox.

**Requiring verification.** With `requireVerification` on, a stage that changes code
(`KIND_RULES[kind].changesCode`) is refused by the stage runner before it fetches anything when
the repo has no verification commands (`verificationRequiredRefusal` in `refusals.ts`, reason
`verification_required`), so no agent works on a change that could not be pushed.

**Requiring exact model versions.** With `requireExactModels` on, every stage is refused by
the stage runner, right after the verification check and before it fetches anything, when the
model it would run on (the one chosen for it, or `DEFAULT_MODEL` in `agent/models.ts`) is not
an exact version (`modelNotExactRefusal` in `refusals.ts`, reason `model_not_exact`). The rule
is `modelExactness` in `packages/shared/src/models.ts`, which the dashboard's warning and the
admin command's warning use too; [Models](using-the-factory.md#models) says what it takes as
exact. The settings API and the admin command still take any model ID, aliases included, so a
level that does not require exact versions can use one.

**Independent checking.** A review or a test job (`CHECKING_STAGES` in
`packages/shared/src/models.ts`) reads who wrote the change it checks right after the exact
model check, before it fetches anything: `changeHistory` in the runner's dependencies, which
the factory wires to `PullRequestRecords.changeHistory` (`db/pull-requests.ts`). That gives the
jobs of the work item in its repo, oldest first, with each one's stage, status, recorded
`model` (from the agent's init message) and `pullRequestId`, and whether a push by it is on
record: in `factory_pushes` (the last job to push each branch) or in an audit log
`factory.push` entry whose detail names the job. `changeAuthors` (`stages/independence.ts`,
pure) decides from them, leaving out the asking job:

- the pull request is the last one a job on record opened or updated (`pullRequestId`);
- a writer is an implement, fix or address job on that pull request that succeeded and
  pushed; an implement or a fix job that succeeded always pushed (`commitOutcome` fails one
  that changed nothing), an address job counts only with a push on record, since it may
  succeed by answering the comments;
- a tester is a test job on it that succeeded with a push on record (one that found the change
  covered pushed nothing);
- a job that failed, was cancelled or has not finished counts for nothing.

With `independentChecking` on, `independenceRefusal` refuses a review whose model (the one
chosen for it, or `DEFAULT_MODEL`) is a writer's or a tester's, and a test job whose model is a
writer's, reason `model_not_independent` (`MODEL_NOT_INDEPENDENT`). Models are compared by
`modelIdentity` (a bracketed suffix such as `[1m]` taken off, in lower case); an alias is not
resolved. A writer with no recorded model is never a match, and the refusal names it as "a
model that was not recorded". Records that cannot be read fail the job while the switch is on
(`authorsUnreadableError`), and are logged and taken as nobody on record while it is off. An
automatic review's refusal says it is the automatic review; the worker posts it inside
`automaticReviewFailedComment`, as for any failure of one, and the implementation stands.

Whatever the switch, `modelsLine` gives the line that closes the body of the comment of
implement, fix and address (`Written by <model>.`) and of review and test (`Checked by <model>;
written by …`, a review adding the testers), passed to the kind's `finish` as `credit` and put
in by `stageComment` before the rule and the footer. The model is the one the agent's result
gives, or the one it was asked for. A stage that writes reads no records for it.

The same `credit` goes on what the stage posts on the pull request, before the stage's own
italic line (and so before the signature `signedPullRequests` adds):
`pullRequestDescription` (`publish.ts`) for the description implement gives a pull request it
creates; `withCredit` (`wording.ts`) for the notes of watched files and dependencies posted on a
pull request that was already open (implement, fix, address, test); `threadReply` and
`addressReply` (`address.ts`, through `planAddressReplies`) for address; `findingComment`
(`findings.ts`) and `wholeReviewComment` (`review.ts`) for review; `testsReply`
(`test-report.ts`) for test. `pullRequestDescription` fits the description to
`MAX_PULL_REQUEST_DESCRIPTION_CHARS` (`orchestrator/ports.ts`, 4,000) itself: the notes and the
report are cut from their end and marked with `SHORTENED_NOTE`, and the line and the footer
follow whole. Implement's comment on the work item then carries the agent's whole report,
since the note says the full text is there; otherwise, on a pull request it created, it
carries the report's summary (`reportSummary`, up to the first of **For the reviewer**,
**Changes** and **Verification**) and `REPORT_ON_PULL_REQUEST`. The gateway's own `fitDescription` (`ado/pull-requests.ts`), which cuts from the
end with the same note, then has nothing to cut. A fix with no notes, and a review with no
findings, post nothing on the pull request and so carry the line only on the work item.

With the switch on, a test job (`asksForIndependentTest`) is also given
`apps/server/prompts/independent-test.md`, read by `loadIndependentTest` and appended by
`withIndependentTest`. It and `withSafetyImpact` both go through `withFactorySection`
(`stages/prompt-sections.ts`): the text after the instructions so far, and `+<tag>-` with the
first 8 hex digits of its SHA-256 on the version. The runner applies them in one order, the
safety impact first, then the independent test text, then a fix's conflicts section, then the
warm cache's ([A job's warm cache](#a-jobs-warm-cache)), then the guidance, so the same
settings give the same instructions and version: `3f9a41c2e0b7+independent-1a2b3c4d`, or with
both `…+safety-…+independent-…`.

The Settings screen warns beside Review and Add tests when the switch is in force at a level
and the stage's model in force there is `sameModel` as Implement's (`StageModels` in
`apps/web/src/screens/Overrides.tsx`).

**Safety-critical repos.** With `safetyCritical` on, the stage runner adds the factory's
safety impact instructions to the prompt of a stage that asks for them (`SAFETY_IMPACT_STAGES`
in `stages/safety-impact.ts`: plan and review), read by `loadSafetyImpact` (`stages/prompts.ts`)
from `apps/server/prompts/safety-impact-<stage>.md`, which the install package carries with
the rest of the folder. `withSafetyImpact` appends the text after the stage's own instructions
and before the guidance, so the guidance's "the rules above win" covers it, and adds
`+safety-` and the first 8 hex digits of the text's SHA-256 to the version, before the
guidance's own `+` hash: `3f9a41c2e0b7+safety-1a2b3c4d+5e6f7a8b`. A stage that does not ask,
and every stage with the switch off, keeps its prompt and its version as they were.

Once the agent has answered, and after the credit and, for a plan, a lead-in before its first
heading are taken off (`withoutAttribution`, then `withoutLeadIn` for a stage whose definition
says `startsAtHeading`) and an empty answer refused,
the runner checks the answer of such a stage with `hasSafetyImpactSection`, before the kind's
`finish` posts anything. The rules, all in that pure function:

- The answer's code blocks (fenced by three or more backticks or tildes, closed by a fence of
  the same character at least as long, or left open to the end) are blanked first: nothing in
  one is a section or a section's text, the `findings` and `tasks` blocks included.
- A section starts at a lead: a Markdown heading of any level (up to three spaces, one to six
  `#`, a space), or a line that starts, after up to three spaces and an optional `5.` or `5)`,
  with bold text (`**…**` or `__…__`). A list item, a quote, an indented code block, inline
  code and bold within a sentence are not leads.
- A lead's name is compared in lower case, with its bold, a number before it, extra spaces and
  the punctuation after it taken off, so `## 5. Safety impact.`, `**Safety impact:**`,
  `**Safety impact**:` and `5. **SAFETY IMPACT.**` are all named `safety impact`; `Safety
  impact assessment` is not.
- A section runs to the next lead of its rank or a higher one: a heading's rank is its level,
  then a numbered bold lead's, then an unnumbered one's. So the bold leads of the section's
  parts, or sub-headings under it, are part of it.
- The section counts when its text, the rest of its lead's line and the lines after, holds a
  letter or a digit.
- A Safety impact lead inside a rerun's What changed section does not count. That section runs
  from its lead (named `what changed`) to the next lead, of any rank, not named Safety impact.

An answer without such a section fails the job with `safetyImpactMissingError`, reason
`safety_impact_missing` (`SAFETY_IMPACT_MISSING`), and the provenance of the agent's run.
Nothing of the plan or the review reaches the work item or the pull request: no comment, no
child task, no finding. The worker then does what it does for any failure (`factory:failed`
and its failure comment, or for an automatic review its own failure comment), a
`factory:auto` chain stops, and the answer stays in the transcript's `result` event.

Every review of a safety-critical repo posts every finding (`postBar` in `stages/review.ts`
gives `everyFinding`), and `reviewedLead` says so. The worker adds
`automaticReviewQueuedNote(reviewPostSeverity, safetyCritical)` (`orchestrator/automatic-review.ts`) to the
implement comment, from the implement job's settings; the review job reads its own. A review
that cannot be read as a list of findings is still kept off the pull request. The job's
detail in the API carries `safetyCritical` and `reviewPostSeverity` from the settings kept with
the job, for the sentence on the job's page (`startedBy` in `apps/web/src/format.ts`, from
`reviewPostsSentence` in the shared package).

**`factory:auto`.** With `allowFactoryAuto` off for a repo, `Intake.consider` refuses a trigger
on an item that carries `factory:auto`, once the tag's adder is allowed and the repo is known,
with `factoryAutoRefusal` (`orchestrator/notices.ts`) as the comment and the trigger tags taken
off as for every refusal (`tagsOnRefusal`), reason `auto-not-allowed`. It is read with
`SettingsRepository.effective` for each such trigger.

## Dependency changes

What a stage's change does to the repo's dependencies is listed on the pull request, on the
work item and in the review, and a repo can refuse a change that brings a new one in
(`refuseNewDependencies`). It is found at the same point as the protected and watched paths,
by the same `checkChange` (`stages/publishing.ts`), from the same list of changed files and
against the same commit: the one the job started from, or for a review the merge base.

**What is read.** `dependencyFilesToRead` picks every `package.json` and `package-lock.json`
of the change, wherever it is, with the path to read on each side: none before for one added
or copied, none after for one deleted or renamed to another name, the old path before for a
rename. `checkChange` reads each with `fileAt` before and after, once: a `package.json` that
both the watched paths (for its `scripts`, `path-checks.ts`) and the dependencies want is read
one time, and each reports its own part. `otherDependencyFiles` names the other files of the
change that the job's `dependencyFiles` patterns match; they are not read.

**The decisions**, in `stages/dependency-changes.ts`, pure. `dependencyReport` compares each
file's two sides:

- A `package.json`: each of `dependencies`, `devDependencies`, `optionalDependencies` and
  `peerDependencies`, by name. A name new to a section is added, one gone is removed, one whose
  range differs is classed by `rangeChange`. A package moved between sections is removed from
  one and added to the other, and brings in nothing new unless its range does.
- A `package-lock.json` of version 2 or 3: the `packages` map, one entry per installed copy,
  keyed `node_modules/<name>`, `node_modules/a/node_modules/<name>` for a nested copy and
  `<workspace>/node_modules/<name>` for a workspace's own. An entry new, gone or with another
  `version` is listed; a workspace's own entry and a link (`"link": true`, a workspace of the
  repo) are not packages and are left out. A copy is direct when the lockfile's root entry
  (`""`, which mirrors the root `package.json`) lists its name, for a copy in the root's
  `node_modules` also when a workspace's entry does, and for a copy in a workspace's
  `node_modules` when that workspace's entry does; it then carries that section, and the rest
  are "transitive", with where a nested copy is installed (`a > b`, `apps/web`). Versions are
  ordered by `compareVersions` (semantic versioning, prereleases before their release).
- A file that cannot be read (not JSON, not an object, a lockfile of another version than 2
  or 3, version 1 included, or without `packages`) is named with why, as changed without detail.

`rangeChange` reads a range as the interval of versions it admits (`rangeInterval`): a version,
a partial version and `x` or `*`, `^` and `~` as npm reads them (`^0.2.3` stops below `0.3.0`),
the comparators `>`, `>=`, `<` and `<=`, several at once, and a hyphen range. A raised lower end
without a lowered upper one is an upgrade, the reverse a downgrade, anything else a changed
range. What it does not read (`||`, a tag other than `latest`, a URL, a path, git, an alias,
`workspace:`) is a changed range.

Each change carries `adds`: whether it brings in what the repo did not have. An added package,
an upgrade, a changed range whose upper end is higher, and a lockfile version the factory
cannot order count; a removal, a downgrade and a narrower range do not.
`refusedDependencies` collects the packages that add, with their file, and the unread files
not deleted (the factory cannot tell what they add), and gives null when the job's
`refuseNewDependencies` is off, when the work item's tags hold `factory:allow-dependencies`
(`ALLOW_DEPENDENCIES_TAG` in `orchestrator/tags.ts`, read with `hasTag`, trimmed and in any
case, from the snapshot of the work item the job was handed), or when nothing adds. The same
tag starts the job cold, without the repo's warm cache
([A job's warm cache](#a-jobs-warm-cache)).

**Where it runs.** In `publish`, after the protected-path check and before `commitAll`: what
`refusedDependencies` holds fails the job with `newDependenciesError` and reason
`new_dependencies`, and nothing is committed or pushed. Otherwise `dependencyNote` goes after
`watchedNote`, the two joined, wherever the watched note goes: first in the description of a
pull request the factory creates, as a closed thread on one already open, and first in the
work item's comment. Its direct packages are a Markdown table per file (each cell's `|`
escaped, names and versions in code spans), its transitive ones a list after it capped at
`MAX_TRANSITIVE_LISTED` (50) with a count of the rest; the refusal caps the same way and never
the direct ones. A review's `checkedOut` step (`checkOutForReview` in `review-run.ts`) adds
`dependencyTask` to the task: the packages and the unread files in a `<dependency_changes>`
block, one per line, since their names and versions come from the change. The review lists
the change whatever its watched paths, since `package.json` and `package-lock.json` are always
read; a lookup that fails is logged and the review runs without either block.

## The stage runner

`FactoryStageRunner.run` (`stages/runner.ts`) does the steps every stage shares, in order:
it reads the stage's prompt and the work item, finds a rerun's feedback, looks for the
factory's pull request on the work item's branch, checks the repo out, runs the setup
commands of a stage that changes code (after the agent instead, for a fix whose merge left
conflicts in the working tree, which also gets the conflict section of its prompt then),
writes the task, runs the agent, takes the
credit off its answer, and fails a safety-critical repo's plan or review that has no Safety
impact section ([Safety-critical repos](#protected-and-watched-paths)). What differs by kind of stage is the kind's handler, from
`kindHandlers` (`stages/kind-handlers.ts`): a `Record` over the kinds, each of which the
compiler holds to four steps:

| Step | When | Read and notes | Write | Review | Fix | Address | Test |
|---|---|---|---|---|---|---|---|
| `gather` | Before the checkout | Notes: the last pull request on record, when none is open | | Whether Azure DevOps reports the pull request in conflict, with its files, and when the review started (`reviewStart`) | The failed run, and, once the merge is worked out again (`freshMerge`), whether it conflicts or the latest run built an earlier merge (`outdatedBuild`, `decideFixStart`), or the reason not to fix | The open threads; none ends the job as done | |
| `merge` | After the checkout, before the warm cache is chosen (`giveCache`) | | | | With a conflict or an outdated run: merges the target branch in (`mergeTarget`), so that the cache is matched to the merged tree (bug 838) | | |
| `checkedOut` | Before the agent | Notes: where the change is | Refuses a branch on the remote the factory has no record of | Lists the watched files and the dependencies of the change (`review-run.ts`) | After a merge, as `afterMerge` says (`afterMergeTarget`): ends with nothing to do, pushes a clean merge with no agent (`pushMerge`), commits a clean merge for the agent to fix a run on top of, or leaves the conflicts to the agent | | |
| `finish` | After the agent | The comment, with a plan's child tasks | Publishes (`publishing.ts`) | Waits for the pipeline run of the commit reviewed, adds its own finding for a conflict and for a failed run, then posts the findings, none for one an open thread already makes (`review-run.ts`) | Checks a resolution (`checkResolution`: markers, protected paths, unmerged paths), then publishes, the merge commit included, and posts a resolution's account on the pull request | Publishes, then replies in the threads | Publishes, then posts its account on the pull request |

What a stage is comes from `STAGE_DEFINITIONS` (`stages/definitions.ts`): its heading, its
kind, whether it is rerun with feedback, whether it proposes child tasks, and whether the work
starts there ([A work item's State and owner](#a-work-items-state-and-owner)). What a kind
does with the pull request and which branch it checks out come from `KIND_RULES` beside it.
The runner reads both tables and never asks which stage or kind it runs, so a stage of an
existing kind is one entry in `STAGE_DEFINITIONS` (with its prompt, and the shared tables
keyed by stage) and no change to the runner. A new kind has to answer every field of
`KIND_RULES`, every step of `kindHandlers`, and the tables keyed by kind in the pure modules
(`NOT_DONE_TO_ANOTHERS` in `refusals.ts`, `STARTS_FROM` in `task.ts`), or the build fails.
The comment headings the factory knows its results by (`RESULT_HEADINGS`) are made from
`STAGE_DEFINITIONS`, and the admin command's list of stages from `STAGES`.

A refine job of a [Feature run](#feature-runs) (`jobs.feature_run_id`) is the one job the
runner treats apart, and only in what it is told and what its answer is read as: the runner
asks its part in the run (`featureRun`), gives the Feature's own job the prompt
`refine-feature.md` and a story's the refine prompt with `refine-feature-story.md` after it,
puts the part in the context (`WorkItemContext.featureRun`) for the task's section, and the
read kind's `finish` reads a story's answer with `storyRefinement`. Everything else is a
refine job's. See [Refine on a Feature](#refine-on-a-feature).

What the runner says, commits and refuses is decided in pure modules, one for each concern,
each marked `// @coverage pure`:

| Module | Decides |
|---|---|
| `definitions.ts` | The stages and kinds, the blocks each task holds, the branch of a work item |
| `wording.ts` | A result's comment and footer, and the small words the others share |
| `refusals.ts` | Why a stage stops before its agent starts |
| `task.ts` | The task given to the agent |
| `pipeline.ts` | Which pipeline run is the change's, how long a review waits for it once its agent has answered, the finding a failed run makes, and what is said of it |
| `publish.ts` | What is verified, committed, published and said once a stage that changes code has finished |
| `path-checks.ts` | Which files of a change are protected or watched, and what is said of them ([Protected and watched paths](#protected-and-watched-paths)) |
| `dependency-changes.ts` | What a change does to the dependencies, whether it is refused, and what is said of it ([Dependency changes](#dependency-changes)) |
| `address.ts` | The address agent's answer, thread by thread, and the replies |
| `test-report.ts` | How the test agent's run ended |
| `review.ts` | What a review, and an automatic review, posts and says |
| `safety-impact.ts` | Which stages a safety-critical repo asks for a Safety impact section, their instructions with it, and whether an answer has one ([Protected and watched paths](#protected-and-watched-paths), under Safety-critical repos) |
| `independence.ts` | Who wrote the change on a pull request, whether a review or a test job is refused for checking it on a model that wrote it, the line naming the models, and the test stage's instructions for it ([Protected and watched paths](#protected-and-watched-paths), under Independent checking) |
| `prompt-sections.ts` | How the factory's own sections are added to a stage's prompt, and its version marked |
| `merge.ts` | Whether a fix runs on a failed run or a conflict, what it does once the target branch is merged in, the conflict markers left in a file, the conflict section of fix's prompt, the review's finding for a conflict, and what is said of a merge |
| `tasks.ts` | A plan's child tasks |
| `feedback.ts` | Reruns with feedback, and telling the factory's comments from people's |
| `feature-refinement.ts` | For a refine job of a Feature run: the task's section about the Feature's stories, and a story's answer taken apart into its comment and the text it proposes ([Refine on a Feature](#refine-on-a-feature)) |
| `plan-items.ts` | Plans kept in work items: where a plan goes (`planTarget`), the current plan, revising or superseding (`decidePlanWrite`), the approval and the gate (`planGate`), what implement records (`commitTrailers`, `builtFromLine`) and what is said |

### Plans kept in work items

A stage's definition says whether it writes a plan item (`planItem: 'writes'`, the plan
stage) or builds from one (`'builds'`, implement). For either, the runner reads the project's
work item types after the work item (`findPlan` in `stages/plan-run.ts`) and picks where the
plan goes: the type the setting `plan-work-item-type` names, or a child Task where the
process has no such type and `plan-fallback-to-task` is on; or it fails the job. It finds the
current plan among the work item's children and reads its history.

- **Plan.** A rerun's previous result is the current plan's Description, and the comments
  on the plan item are feedback beside the work item's. After the agent, `writePlan` revises
  a Draft in place (with a comment on it), or creates a new item and moves an Approved one
  to Superseded (with a comment on that), and the work item's comment is the note saying
  where the plan is. The job's outcome carries the plan's ID, type and how it is approved, for
  the approval note under the comment.
- **Implement.** `gateImplement` runs before the checkout. Where approval is required (the
  work item is not tagged `factory:auto`, or the plan approval override is on), `planGate`
  refuses a plan that is not Approved, was edited after its approval, or was approved by
  someone `Intake.mayApprove` does not allow, and the job fails before the agent runs. A
  Plan the factory moved to Approved for a press in Slack is approved by whoever pressed, by
  the factory's record of it; a move by the factory's own app without that record approves
  nothing ([Buttons on Slack messages](#buttons-on-slack-messages)). Either
  way the plan's text goes to the agent in a `<plan_item>` block, the job records an event
  `plan` with its ID, revision and SHA-256, and `publish.ts` writes the trailers and the
  "Built from" line.
- **Approval starts implement.** On each poll (and so on each webhook, which asks for one),
  `PlanApprovals` (`orchestrator/plan-approvals.ts`) asks each project with a plan type for
  the work items tagged `factory:awaiting-review` with a child of the type in Approved. For
  each whose last job is a plan that succeeded and whose current plan is Approved, it runs
  the same gate, and `Intake.startOnApproval` claims the work item and queues implement under
  the approver. A refusal is commented once per approval while the factory runs.
- **Where each project's plans go** is checked by `PlanTypes` (`orchestrator/plan-types.ts`)
  when the factory starts, and again for the Health screen when it is older than ten minutes.

### A work item's State and owner

The factory sets a work item's State and its owner (Assigned To) through one port,
`WorkItemStateGateway` (`orchestrator/ports.ts`): `typeStates`, `setWorkItemState` and
`setAssignedTo`, for a work item of any type. The owner is a `WorkItemPerson`, as
`getWorkItem` reads one, and is written by its sign-in name. Both changes go through the
audited gateway, so each State set is an entry `factory.state` (the State, the type and the
revision) and each owner an entry `factory.owner` (the sign-in name asked for, or null for
nobody); a State Azure DevOps refused changed nothing and leaves none. What Azure DevOps is
taken to do is under
[What the factory takes Azure DevOps to do](#what-the-factory-takes-azure-devops-to-do).

Which State to set is decided in `orchestrator/work-item-states.ts`, a pure module, and by a
State's name only for Resolved: a State is judged by the category its type gives it, as a
related work item's is, so the same rule holds in Agile, Scrum, Basic, CMMI and an inherited
process. `categoryOf` and `firstStateIn` read a type's States; a type whose States cannot be
learnt is judged by Agile's User Story (`AGILE_STATES`: New, Active, Resolved in InProgress,
Closed, Removed).

- **A type's Resolved State** is found by one rule, `resolvedStateOf`: the first State of the
  Resolved category; for a type with none there, the State named Resolved (without regard to
  case) when it is not in the Proposed, Completed or Removed category; otherwise the type has
  none (a Product Backlog Item in Scrum, a Task in Agile). The name is needed because an Agile
  User Story's and Feature's Resolved is in the InProgress category. Whether a work item is
  Resolved now (`isResolvedState`): its State is its type's Resolved State, or any State of the
  Resolved category. So a type with two States there (Fixed, Verified) is moved to the first,
  and an item in either is skipped by refine, plan and the Build order, and closed at the end.
  Its first State in progress (`activeStateOf`) is the first of the InProgress category that is
  not its Resolved State. `stateToward` says, for a goal (in progress, Resolved, Closed), the
  State to move to, or that the item is there already, or that its type has none; the Feature
  run's moves (`feature-reviewer.ts`, `feature-implementer.ts`), its `resolved` children
  (`runChildren`) and the closing at the end (`closingMove`) all use it.

- **`moveWorkItem`** sets a State and never throws. A move Azure DevOps refuses, or that fails
  any other way, is logged and said in a comment on the work item (`stateNotSetComment`, under
  the deployment's name, with what Azure DevOps answered), and the outcome says why; the
  caller's work goes on. A comment that cannot be posted either is logged.
- **`markStarted`** is what a stage where the work starts calls: `stateOnStart` moves a work
  item whose State is in the Proposed category (New, in Agile) to its type's first State in
  progress (Active; Committed for a Product Backlog Item, Doing for an Issue), and leaves one
  in any other State alone, as it does one whose State its type does not list and one whose
  type has no State in progress. It happens once, since the item is then no longer proposed.
- **In the stage runner**, a stage's definition says whether the work starts there
  (`startsWork`, true for implement alone). The runner calls `markStarted` once the job is
  past every check made before the checkout (the sandbox, the plan's approval, the pull
  request being the factory's, the kind's `gather`), so a job that is refused leaves the State
  alone, and one that then fails leaves the work item Active. It is the same for a work item
  inside a Feature run and outside one. The other States of a single work item are left to
  Azure DevOps and to people, as before: completing its pull request moves it on.
- **At a Feature run's start**, intake calls `markStarted` for the Feature once a phase tag on
  it is accepted, and `setAssignedTo` for the Feature and its children, as
  [Feature runs](#feature-runs) says.

## The dashboard's API

`registerApi` (`api/routes.ts`) makes one `ApiContext` (`api/route-context.ts`): the
repositories, the factory as it is now, and the settings view. It hands it to each area's
routes, in a file of their own: `overview.ts` (the overview, the queue's hold, health,
analytics), `jobs.ts`, `work-items.ts`, `settings.ts`, `audit.ts`, `reference.ts` (the
Validation card and screen), and, as before,
`credentials.ts`, `notifications.ts`, `users.ts`, `branding.ts` and `retention.ts`. Paths,
statuses, texts and the role each needs are as they were; the role rule is
`packages/shared/src/roles.ts`.

The steps many routes take are helpers in `route-context.ts`: `bad` answers a request that
does not parse, `notRunning` one the factory cannot act on while it is not running, and
`afterPassword` goes on with a sensitive change once the password was given again, or
answers that it is needed. An error that is the caller's to know about is a class of its
own (`UnknownSettingError`, `InvalidSettingError`, `ActionError`, `StartError`,
`AccountError`, `WeakPasswordError`), and `api/http-errors.ts` holds the one table of the
status each is answered with; no error is told by its message. Sign-in and first-run setup
(`auth/http.ts`) answer their own errors.

## The discovery tools

Plan, implement and review may be given read-only tools for what lies outside their own repo
and work item (story 897): `search_code` and `search_work_items` (Azure DevOps Code Search and
work item search), `get_work_item`, `list_repos`, `read_file` and `list_folder`, which read a
repo at a branch, a tag or a commit and name the commit they read. Story 994 added
`search_wiki` and `read_wiki_page` (a project's wiki or a code wiki), `list_pipeline_runs` and
`get_pipeline_run` (a failed run's steps, their errors and the end of their logs),
`list_pull_requests` and `get_pull_request` (its description and the threads people wrote), and
`get_work_item_comments`, newest first. Comments are a tool of their own, not part of
`get_work_item`: that call is also how a plan's work item sources are read at a pinned
revision, which comments do not have, and its answer is already near the limit. They are the tools of an
MCP server the factory runs in its own process, outside the agent's sandbox
(`createSdkMcpServer` of the Agent SDK, `discovery/tools.ts`): the agent never holds an Azure
DevOps credential and has no network for them, and `strictMcpConfig` still keeps every other
MCP server out. The runner adds the server as the job's one `mcpServers` entry and its tools,
`mcp__discovery__<tool>`, to the stage's `allowedTools`; the stage's own `tools` are not
changed.

**Who is given them.** A job of plan, implement or review (`DISCOVERY_STAGES` in
`discovery/rules.ts`) is offered them when the `discovery` setting is on for its repo (off by
default; see [settings.md](settings.md)), and given them only when a reader credential is
stored: `DiscoveryTools.forJob` asks the injected `ReaderCredentialSource`
(`ado/reader-credential.ts`) and gives none when it answers null, or cannot be read. The
reader identity is meant to be one that may read the repos and work items a stage may draw
on, and nothing more; Azure DevOps lets each call read only what it may. `startFactory`
passes the stored reader (`readerCredentialFrom` in `ado/reader-credential.ts`; see [The
reader credential](#the-reader-credential)), read afresh for each job and each call, with an
`EntraTokens` of its own for a reader service principal, apart from the factory's.
A job given them has the section in `apps/server/prompts/discovery.md` added to its prompt,
and its prompt version marked `+discovery-`; a job not given them is told nothing.

**What each answer is.** A line the factory writes, saying what was read and how much (the
path, repo, project and commit; the count of what a search found), then what Azure DevOps
gave inside a `<discovery_result>` block, defused like every untrusted block (see
[Untrusted text in an agent's task](#untrusted-text-in-an-agents-task)), then, when it was
cut, a line saying where and, for a file, the `from_line` to read on from (the line that was
cut, given again whole; when one line alone is longer than an answer, the agent is pointed to
`search_code` and the next line instead of being sent back to it). The limits are in
`DISCOVERY_LIMITS`: one answer gives at most 16,000 characters of what Azure DevOps gave, a
job 160,000 in all, and a job asks Azure DevOps at most 100 times; after either, each call is
told there is no more and asks Azure DevOps nothing (`spentAnswer`). A search gives at most 25
results, a file is read only up to 1 MiB, and a work item's text is cut as a related item's
is, and so is a pull request's description; each comment of a pull request or a work item is
cut to 2,000 characters (`commentChars`), and a run gives at most five failed steps
(`runSteps`). A wiki page that is cut is read on from a line, as a file is. A call's arguments are checked first (`checkArguments`): nothing missing or unknown, a
path without `..`, a project or repo name that is not dots alone, a ref that is a branch, a
tag or a commit ID; a call that fails the check asks nothing of Azure DevOps and is answered
as an error. A call is given up after 120 seconds,
all its requests together (`callMs`), well before the MCP server's own limit of 180 seconds
(`SERVER_TIMEOUT_MS`), so the agent is always given the factory's answer and a call it never
saw is not counted. A refusal, a time-out or an organization without search is an answer that
says so and what to do instead, never a failure of the job.

**The record.** Each call is kept with the job as a `discovery` event: the tool, its
arguments, what became of it (`answered`, `not-found`, `refused` by Azure DevOps, `no-search`
when the factory knows no address of the organization's search service and asked nothing,
`failed`, `timed-out`, `invalid` or `limit`), the characters it gave and whether they were cut.
A valid call's arguments are kept as they were checked; an invalid call's, which may be
anything the agent sent, are cut first (`recordedArguments`, `RECORDED_ARGUMENTS`: at most 8,
names cut to 64 characters and values to 300), and the screen shows at most as many. The Job detail
screen shows each as a "Discovery" line of the transcript (`discoveryEntry` in
`apps/web/src/transcript.ts`), marked when the call failed, timed out or was not taken. The
agent's call and the answer it was given are in the transcript as its other tool calls are.

**Fakes.** Both fakes of Azure DevOps answer these calls (`FakeDiscoveryGateway` in
`orchestrator/fakes.ts`, and the HTTP fake's search service and item routes), held to the
contract's cases under "what the discovery tools read": among them a project that is not there,
read and listed at a commit (404 `ProjectDoesNotExistWithNameException`, seen live), and a repo
the reader identity has no membership to read, which it is not listed, not found in and
refused (404) as one that is not there (not yet seen live; the `reader-memberships` live check
is to show it). The HTTP fake answers the reader's own header (`addReader`) with
`hideFromReaders`; the factory's own sees every repo. A search in the fakes finds what was
committed at once; the real service indexes a push some time later. The contract also holds
both to wikis (a page found by search read back by the path it gave, a code wiki, a page and a
wiki that are not there), runs (by pipeline, branch and result, a failed run with and without
log text), pull requests (by status and title, a description longer than a list gives) and
comments (story 994).

### The plan's sources

A plan that relied on what it read with the tools ends with a fenced `sources` block (story
898), as `apps/server/prompts/discovery-sources.md` tells a plan job given them: one source a
line, `project/repo@ref path…` (the project left out for the job's own, a path with a space
in double quotes, a folder for the files in it) or `work item <id>@<revision>`. A line with a
control character, a format character (a bidirectional override, a zero-width mark) or a line
or paragraph separator is refused, and so is a path with a double quote. The rules are
pure, in `discovery/sources.ts`; the calls are in `discovery/source-fetch.ts`
(`PlanSources`), made as the reader identity through the tools' own `DiscoveryGateway`.

- **Pinned when the plan is written.** `parseSources` takes the last `sources` block out of
  the plan's answer (at most 40 lines, 20 paths a line). `PlanSources.pin` reads each repo
  source's paths with `list_folder`'s call, which finds the commit a branch or a tag is at once
  and checks each path is there at that commit; a work item is read to check the revision, or
  given its latest. The runner writes the plan with a `## Sources` section, the block with each
  source pinned to a commit ID or a revision, then each line that could not be pinned, with
  why (no such ref, no such path, no reader credential, a refusal). The block is written even
  when nothing could be pinned, empty. That is the text the Plan work item holds, so approving
  it approves its sources, and a rerun's answer gives the block again, which the factory reads
  back without the section around it. Every other `sources` block of the plan is relabelled
  `text` (`defuseSources`), and so is every one of a plan written without the tools: a plan
  with no block is written as it was. The section is the last thing added to the plan's text:
  the child tasks are made from its `tasks` block first, and the text with that block taken
  out is defused again, since the text either side of it could join into a block of its own.
- **Copied for implement and review.** While the setting gives the stage the tools,
  implement reads the pinned lines from the plan it builds from (`plan.built.text`), and only
  those of the block directly under the factory's `## Sources` heading and lead
  (`pinnedFromPlan`), so no block the agent or a person wrote elsewhere is taken for it. A line
  edited after approval is refused by the plan gate as any edit is, and one not pinned to a
  full commit ID or a revision is listed as not pinned. The factory's own record is the
  authority: a line is given only when it is one the work item's last succeeded plan job
  recorded as pinned in its `sources` event (`sourcesOfLastPlan`, `recordedOnly`), the same
  project, repo, commit and paths or work item and revision. That job is the one that wrote the
  Plan work item implement builds from: its event names the Plan's ID and the revision it
  wrote (`plan`), and the newest plan job with that Plan's ID and a revision no later than the
  one approved is taken, so a later plan job of the same work item that wrote another Plan, or
  none, is not. Any other line is listed as not
  recorded, and without that record none of them is given, and the task says why. Review reads the lines its work item's
  last succeeded implement job in the same repo was given, from that job's `sources` event
  (`sourcesOfLastImplement`), so it reads the same copy. Retention keeps `sources` events
  when it removes a transcript (`KEPT_EVENT_TYPE` in `retention/runner.ts`), so a plan approved
  long after it was written still gives implement its sources; they go with the job record.
  When that job has no `sources` event though its task had the factory's Sources section (the
  record could not be written), the review's task says the factory has no record of what
  implement was given (`unrecorded`; `taskHadSources`: its heading on a line of its own
  over the lead that names the job's reference folder, which a work item's text inside the
  task cannot); an implement given no sources has no event either. `PlanSources.fetch` copies them
  into the job's reference folder, under `sources/<project>/<repo>-<commit12>/<path>` and
  `sources/work-items/<id>-rev<revision>.md` (a work item's revision read with
  `GET …/wit/workitems/{id}/revisions/{rev}?$expand=relations`, then whole as `get_work_item`
  reads it), so the copies are read-only to the agent and removed with the job as the reference
  files are. A folder gives its files one level down; a subfolder is listed as a source of its
  own. Only text is copied, and `REFERENCE_LIMITS` holds for the reference files and the copies
  together: once a job has as many files as it may, the rest of a folder is counted, not read.
  A copy that cannot be made (not there, refused, too large, no credential, any failure) is
  listed in the task's **Sources from the plan** section inside `<work_item>`, never fatal. A
  folder lists at most 20 of its files and subfolders not copied (`MAX_LISTED_PER_PATH`), then
  one line with how many more; the whole list, in the task and in the event, at most 100
  (`MAX_SKIPPED`), the last line saying how many more.
- **The record.** Each job keeps what it pinned or was given as a `sources` event: the plan's
  `{stage, pinned, notPinned, plan}`, `plan` the `{id, rev}` of the Plan work item it wrote
  (recorded once the plan is written, and only then; a plan job given the tools records every
  plan it writes, one naming no sources as pinning none, so that `sourcesOfLastPlan` stops at the
  newest job that wrote the Plan), implement's and review's
  `{stage, pinned, files, skipped}`. The job page shows it in the transcript, and still does
  once retention has removed the rest.
- **What implement read beyond them.** After implement's agent, the runner reads the job's
  `discovery` events and names on the pull request (and in its comment) each file, folder or
  work item read with an `answered` `read_file`, `list_folder` or `get_work_item` that the
  sources do not cover (`readsBeyond`, `sourceRelation`): a read at the pinned commit of a
  listed path, of a file directly in a listed folder (as it is copied, one level down; the root
  as a source is its own files), or of a folder on the way to a listed path. A read of a listed
  path at another ref, or of a listed work item, which `get_work_item` reads at its latest
  revision, is named and marked as a source read not as pinned. With no sources it names every
  read. The note names the projects, repos, paths and work items the reader identity read, so
  everyone who may read the pull request sees them, which may be more people than may read
  those repos and work items. The transcript reaches further: it keeps every answer whole, for
  everyone who may sign in to the dashboard (see SECURITY.md). Give the reader identity only
  what those people may know of.
- Out of scope: a plan kept as a comment (no plan work item) and the stories of a Feature run,
  whose plans are kept with the run, are pinned but not copied for implement.

### The review against the sources

A review whose change writes documents checks them against the plan's sources (story 899). The
decisions are pure, in `discovery/source-check.ts`; the runner and `review-run.ts` act on them.

- **Documents, from the changed files alone.** `checkChange` gives the review the files the
  pull request changes against the commit it shares with its target branch, as it does for the
  watched files. `documentsWritten` keeps each one added, modified, renamed, copied or changed
  in type whose name ends in one of `DOCUMENT_EXTENSIONS` (`.md`, `.markdown`, `.mdx`, `.rst`,
  `.adoc`, `.asciidoc`, `.org`) or is one of `DOCUMENT_NAMES` (`README`, `CHANGELOG`,
  `CONTRIBUTING`, in any case, bare or with `.txt`), by its new path; a deletion is not one, nor a rename git scores 100 (the text unchanged).
  Other `.txt` files are not: as often a build's input or data (`CMakeLists.txt`,
  `requirements.txt`, `robots.txt`, a fixture) as prose. A change of
  code and documents together counts: the check is of what the documents say. A change that
  cannot be listed has no documents.
- **Whether it runs.** `sourceCheck` says nothing (null) when the review was not given the
  discovery tools (the setting is off, or no reader credential is stored), the change writes no
  document, or the review was given no sources (`giveSources` found none from the work item's
  last implement job, or the factory has no record of what that job was given, which the task says): such a
  review is as it was before story 899. Otherwise the check runs
  against the sources of which `giveSources` copied at least one file or work item
  (`checked`), a copy known for a source's by the words `source-fetch.ts` gives it (`copyOf`:
  the work item and revision, or the repo, project, commit and a path the source names or a
  folder it names holds); the rest are `uncopied`. It does not run, and the summary says so,
  when none of them could be copied (`not-copied`).
- **The prompt.** When it runs, `apps/server/prompts/review-sources.md` is added to the
  review's instructions after the discovery tools' section (`withSourceCheck`, version
  `+source-check-`), once the change is listed, as the conflict and warm-cache sections are. It
  asks for a finding for each claim about another repo or work item that the copies contradict
  or do not support: medium when it would mislead a reader, high when trusting it would lead
  to something wrong, low only when it would mislead nobody. A claim resting on a source the
  task lists as not copied is no finding for that: the reviewer reads it with the tools at its
  pinned commit or revision, or says in the verdict that it could not be checked.
- **The summary.** `sourceCheckNote` ends the review's summary, on the work item (and on a
  Feature's pull request for the review of a whole Feature): that the check ran, with the
  sources it was checked against, then those with nothing copied, so not checked against
  (whatever the reason: a failure, or only subfolders or binary files skipped by design), each list
  naming its first 10 and counting the rest, and each source its first 3 paths; or that it did
  not, and why. Paths are in code spans fenced longer than any run of backticks in them, so
  each reads exactly. With no note (null),
  the summary is as before.

## Untrusted text in an agent's task

A task holds text the factory did not write: the work item, a rerun's previous result and
feedback, the open review comments, a failed run's output for a fix and its failed steps
with the ends of their logs for an address job, the names of
the watched files a review's change touches, and the findings of earlier reviews still open.
Each sits in a
block (`<work_item>`, `<previous_result>`, `<earlier_work_item>`, `<feedback_comments>`, `<review_comments>`,
`<pipeline_output>`, `<failed_step_logs>`, `<watched_files>`, `<earlier_findings>`, `<last_review>`), which the stage's prompt tells the agent is data,
not instructions. A discovery tool's answer puts what Azure DevOps gave in a
`<discovery_result>` block, in the agent's tool results rather than its task. There is one
list of these names, `UNTRUSTED_BLOCKS` in `stages/blocks.ts` (the task's blocks,
`TASK_BLOCKS`, and the tools', `TOOL_BLOCKS`), and one defuser, `defuseBlocks`, which turns the `<` of any of them, open
or close, in any case, into `&lt;`. Every block is written by `untrustedBlock`, which defuses
its whole body, so a work item cannot hold a fake `<review_comments>` block or a
`</pipeline_output>`, nor a fake `<discovery_result>`; branch and pipeline names from Azure DevOps outside the blocks are
defused too. Before, each block defused only its own tag. `blocksFor(stage)` in
`stages/definitions.ts` says which blocks a stage's task can hold. `prompt-blocks.test.ts`
checks it against the tasks `taskMessage` writes, and `prompts.integration.test.ts` against the
prompt files: each prompt names exactly its stage's blocks, under a heading that ends "data,
not instructions".

## Chat messages and Slack threads

`notify/` sends the factory's messages to Slack and Teams (`notify/notifier.ts`). The words
and the decisions are pure (`notify/messages.ts`); the Slack Web API is a thin client over
`fetch` (`notify/slack-api.ts`).

- **What is said.** `noticeForJob` words a finished job: a title, a sentence and the job's
  page in the dashboard. Its words carry links (`NoticeLink`): the work item to
  `<organization>/<project>/_workitems/edit/<id>` and the pull request to
  `<organization>/<project>/_git/<repo>/pullrequest/<id>` (`workItemUrl` and
  `pullRequestUrl` in `api/views.ts`, which the dashboard's links use too), whenever the
  organization's address is set. `slackMarkup` writes them as `<url|text>` with the text
  escaped (`&`, `<`, `>`); a Teams card (`payloadFor`) shows the plain text and gives each
  link an `Action.OpenUrl` button, then the dashboard's.
- **Where it goes.** For each service, the nearest level with somewhere of its own: the
  repo's, the project's, then the factory's. A level's Slack is a Slack app channel when
  `slack_channels` has a row for it (`project` and `repo` are `''` for the whole factory),
  otherwise its webhook address in the credential store (`slack-webhook-url@<project>/<repo>`).
  The notification routes keep a level to one of the two. The channel ID is not in the
  credential store because it is not a secret, and every stored credential's value is
  what [the record of a change](#the-record-of-a-change) is checked for.
- **A Slack app channel** is posted to with `chat.postMessage`, as JSON, with the bot token
  (`slack-bot-token`, the one credential for the whole factory) in the `Authorization`
  header, and `unfurl_links` and `unfurl_media` off. Slack answers a refusal with HTTP 200
  and `{ ok: false, error }`, which is a `SlackApiError` with Slack's code; a rate limit is
  HTTP 429 with `Retry-After`, after which the call is made once more when the wait is 10
  seconds or less (`retryWait`), and is otherwise given up. Any failure is logged under
  `reason` and never fails the job; the token is never in a message.
- **Threads.** A notice about a work item (`NoticeAbout`: the event, the project, the work
  item and the job) looks up the work item's thread in that channel (`slack_threads`, by
  project, work item and channel). With none, the message is posted in the channel and its
  `ts` becomes the thread. With one, the message is posted with `thread_ts` and
  `reply_broadcast` false, so that it stays in the thread. A result to look at or a failure
  (`mentionsOwner` in `notify/messages.ts`) ends with "Assigned to <@U…>.": the notifier's
  `ownerOf`, given by `startFactory`, reads the work item's `System.AssignedTo` with
  `getWorkItem`, and `SlackApi.userByEmail` (`users.lookupByEmail`) finds the Slack user by
  the sign-in name when it is an email address (`lookableEmail`). A bot or a deactivated user
  is not mentioned. What was found, or that nobody was, is kept in memory for an hour
  (`OWNER_LOOKUP_MS`); a failure to read either service is logged and the message goes
  without the mention. With `directMessageOwner` in force at the job's level (read with the
  notification events), the mentioned user is then sent the message with `chat.postMessage`
  given their user ID as the channel, which Slack posts in the app's direct message with
  them: the same text and lines, without the mention, and a link to the message in the
  thread from `chat.getPermalink` (`directMessageText`). It has no buttons and is not
  recorded in `slack_messages`. A failure of either call is logged; without the link the
  message goes all the same. When Slack answers the reply with an error that
  says the thread is not there (`THREAD_GONE_ERRORS`: `thread_not_found`,
  `message_not_found`, `cannot_reply_to_message`, `invalid_thread_ts`), the message is
  posted in the channel and starts a new thread in place of the old. Slack documents no
  error for a reply to a deleted message, so that list is an assumption: the live check
  `chat-slack-app-thread-gone` tests it. The posts of one work item in one channel take
  turns in the notifier, so two jobs finishing at once never start two threads.
- **What is kept.** `slack_threads` holds each thread's `ts` with when it started and was
  last posted in. `slack_messages` holds every message posted about a work item by its
  channel and `ts`, with the thread Slack says it is in (from the `thread_ts` of the message
  in its answer, or the message's own `ts`), the work item, the job and the event: what a
  later change needs to find a job's message and update it in place
  (`SlackStore.messagesForJob`), and `note`, the line that replaced its buttons once one was
  pressed. A test message and a credential's expiry are posted in the
  channel, in no thread, and not kept. Both tables follow the period for job records, as
  [What is kept, and for how long](#what-is-kept-and-for-how-long) says; a thread removed
  so is started again by the next message about its work item.
- **The fake.** `notify/testing.ts` is a fake of what the factory calls as a `fetch`
  (`chat.postMessage`, `chat.update`, `chat.delete`, `auth.test`, `bots.info`, `users.info`,
  `apps.connections.open`, and a press's `response_url`), answering as Slack documents them,
  with 429 and `Retry-After` for a rate limit, and of a Socket Mode connection
  (`FakeSocket`: hello, envelopes, disconnect, a drop) with the `block_actions` envelope of a
  press (`pressEnvelope`). It refuses a reply to a deleted message with `thread_not_found`,
  the assumption above. When a live check shows Slack does otherwise, change the fake,
  `THREAD_GONE_ERRORS` and this section together.

### Buttons on Slack messages

Who may press, and what each button does, is in
[docs/integrations.md](integrations.md#buttons). How:

- **Which message has which.** The worker tells the notifier, with each finished job, what
  follows (`FinishedAfter`): whether the work item is left for a person
  (`factory:awaiting-review`, computed with `chainedStage` as `tagsOnSuccess` does) and the
  plan a plan job wrote, with its ID, revision and page. `jobButtons` (`notify/buttons.ts`,
  pure) decides: Retry on a failed job; Approve beside a link to the plan for a plan waiting
  in a Draft Plan; otherwise Advance to `nextAutoStage`, when the item waits for a person.
  A message with buttons is posted with `blocks` (a `section` with the text, an `actions`
  block `factory-actions`) and the same `text`, which notifications show; one without is text
  alone, as before. On a Slack app channel the worker's `onStarted` posts a message in the
  thread (never broadcast, event `job-started`) with Cancel; when the job ends,
  `notifyJob` replaces it (`chat.update`) with the text and a line saying how it ended, under
  the line of any press, whether or not the job's event is switched on.
- **A button's value** is JSON, `{ v: 1, job, item }`, with `plan` and `rev` for Approve and
  `stage` for Advance; `action_id` is `factory.<action>`. Nothing in it is trusted on its own.
- **Socket Mode.** `SlackConnection` (`notify/slack-connection.ts`) is the service's, beside
  the factory host, not the factory's: it is open while the app-level token
  (`slack-app-token`) and the bot token are stored and some level has a Slack app channel.
  The credential and notification routes call `refresh` when a Slack token or channel
  changes, and it looks again every minute for a change made with the admin command; a new
  app-level token opens a new connection. `SocketModeClient` (`notify/socket-client.ts`)
  asks `apps.connections.open` (with the app-level token, as a form) for a `wss://` address,
  refuses one that is not on `slack.com`, and connects with Node's own `WebSocket`. What to do
  with each frame is decided in `notify/socket-mode.ts` (pure): every envelope is
  acknowledged (`{ envelope_id }`) as soon as it is read, before anything is done, since
  Slack wants it within 3 seconds; an `interactive` one is then handed on, once (a resend
  after a late acknowledgement is acknowledged again and not acted on twice); `hello` makes it
  connected; `disconnect` closes it and connects again at once to a new address, or after 5
  minutes for `link_disabled` (Socket Mode was turned off); a drop, a failure to get an
  address, or no hello within 30 seconds connects again after 1, 2, 4 … seconds up to a
  minute, less up to a fifth at random (`reconnectDelay`). The socket, the clock and the
  randomness are passed in, so the tests replace them. Health shows its state
  (`SlackConnectionView`). Stopping the service closes it.
- **A press** (`SlackPresses`, `notify/slack-presses.ts`) is read from the `block_actions`
  payload (`readBlockActions`). It is ignored and logged unless its team and app are the
  factory's own, as `auth.test` and `bots.info` say with the bot token (and the app the
  connection's hello named, when it named one), and unless the message is one
  `slack_messages` holds; a value that is not of that message's job is refused. Who pressed is
  read with `users.info` (as a form, `readSlackUser`): their email, which must be confirmed
  (`is_email_confirmed`), is what they are matched by; a bot or a deactivated account is
  refused (`slackPerson`). So is anyone who is not a full member of the app's workspace,
  before the list is looked at: a guest (`is_restricted`, or `is_ultra_restricted` for one
  channel), someone Slack calls a stranger (`is_stranger`), and anyone whose own workspace
  (`team_id`) is not the one `auth.test` names. A press names the workspace it came through,
  which in a Slack Connect channel is the app's even for someone of another organisation, so
  the user's own `team_id` is what counts. Where Slack does not give `team_id`,
  `is_restricted` or `is_ultra_restricted`, the press is refused too. The refusal names the
  workspace by `auth.test`'s `team`, and its `chat.refused` entry has the presser's own
  workspace as `slack.teamId`. The press then goes to the running factory's `ChatActions`
  (`orchestrator/chat-actions.ts`), or is refused while the factory is not running. Presses
  on one message are handled one after another.
- **What a press does.** `ChatActions.press` checks who pressed first, against
  `isAllowedUserFor(email, { project, repo })`, the rule a tag is held to; then the job as it
  is now (`pressRefusal` in `orchestrator/chat-press.ts`, pure: the latest job of the work
  item, its status, nothing else queued or running); then does it with the code the dashboard
  and the tags use: Retry and Cancel through `JobActions` (the retry recorded as
  `slack:<email>`), Advance through `Intake.startFromChat`, which checks the list again for
  the repo the work item names and claims the item as a start from the dashboard does,
  recorded as `<email> (Slack)`. Every press, done or refused, is written to the audit log
  (`chat.retry`, `chat.cancel`, `chat.advance`, `chat.approve-plan`, `chat.refused`), with
  the job as its target and in its detail the Slack user (`teamId`, `userId`, `name`,
  `email`) and `matchedTo`, the email matched against the list.
- **What the presser is told.** A done press replaces the buttons (`chat.update` on the
  message's `ts`, from the blocks Slack sent with the press, less the `actions` block, with a
  `context` line) and keeps the line as the message's `note`. A refusal or a failure goes to
  the presser alone, through the press's `response_url` with `response_type: ephemeral`,
  which is posted to only on `hooks.slack.com`. `response_url` was chosen over
  `chat.postEphemeral` because it needs no token and works in a channel the app was never
  added to, which `chat:write.public` lets it post in, where `chat.postEphemeral` needs the
  app in the channel; and it goes to exactly the person who pressed. A refusal that holds for
  everyone (the job has moved on) also replaces the buttons.
- **Approve.** The press is checked as above, then the plan: the project's plan type
  (`planTarget`), the work item's current plan (`currentPlan`), which must be the Plan the
  button names and a Draft, and its history, which must have no edit of the Description or
  Title after the revision the button carries (`editAfter`; a comment moves the revision but
  is no edit). A plan edited since is refused, and posted again in the thread
  (`planOfferedAgain`, event `plan-changed`) with Approve for the revision it is at now. Then
  the factory moves the Plan to Approved (`setState`, through the audited and signed gateway),
  and in one transaction writes `slack_plan_approvals`, keyed by the Plan and the revision its
  move made (`approvedRev`), with the audit entry `chat.approve-plan`; if that fails it moves
  the Plan back to Draft. It comments on the Plan "Approved in Slack by <name> (<email>) at
  revision N." and asks for a poll. While it does this, the Plan is in a set the poll's
  `PlanApprovals` leaves alone, so that the poll does not read the move before the record.
- **The gate.** `gateImplement` and `PlanApprovals` look up `slack_plan_approvals` for the
  change that approved the plan (`approvingChange`), by its revision. With a record, the
  approver is the person who pressed: held to the list again by their email, as a person
  (`slackApprover`), and named in the approval as `Ana Lima (ana@example.com)` with
  `how: 'slack'`, so the commit's `Approved-By` trailer, the "Built from" line of the
  comment and the pull request, and the job's `plan` event in the record name them
  ("approved in Slack by …"); implement is queued under `<email> (Slack)`. Without a record, a
  change made by the factory's own app (`Intake.isFactoryApprover`: the service principal's
  identity, by `isFactoryApp`) is refused: anyone can write the comment, and only the
  factory's record says a person asked. With a personal access token the factory's identity
  is the token's owner, a person, and their changes are judged by the list as anyone's are;
  a press's record still names the presser.

## Logging

JSON lines on stdout (pino). Use `jobLogger` to get a logger whose lines carry the job and
work item IDs. Fields named `token`, `password`, `pat`, `secret` or `authorization` are
redacted.

- **Levels.** `info` for what the factory did, `warn` for something that did not work and
  that the factory carries on from, `error` for something lost or that needs a person.
- **Fields.** A caught value goes under `err`, which pino writes with its message and
  stack; the text of an error goes under a field named for what it is (`reason`, or `error`
  for a job's error as stored). Where a caught value may carry a secret in its cause, as a
  failed send to a chat webhook may, only its message is logged, under `reason`. The person
  who acted from the dashboard is `user`; the job, work item and pull request are `jobId`,
  `workItemId` and `pullRequestId`.
- **What was thrown, as text** is `messageOf` (`apps/server/src/errors.ts`), everywhere.

## Continuous integration

`azure-pipelines.yml` installs dependencies, then runs lint, ShellCheck on the shell
scripts (`npm run lint:shell`), build, the type-check (which covers the test files), the
three tiers of tests side by side and the browser tests, on Node.js 24, the oldest the
factory supports (see [testing.md](testing.md)). Then it makes the install package
(`scripts/package.mjs`, see [installing.md](installing.md#the-package)) and publishes it as
the artifact `sigil-factory-linux-x64`, a tarball of the folder `sigil-factory`. On `main`,
where the pipeline's variable `DeployHost` is set, it then sends that tarball over SSH to a
server whose key runs `deploy/receive-package.sh` as its forced command, which checks it and
installs it ([the Linux playbook](playbooks/linux.md#from-the-pipeline-after-each-merge)); a
failed deploy is a warning, not a failed build. The key is the secret variable `DeployKey`,
not a secure file, which Azure Pipelines would check when every build is queued, set up for
deploying or not. It runs on
every push to `main`, and a build validation policy on `main` runs it for every pull
request, so a pull request cannot be completed until it passes.
