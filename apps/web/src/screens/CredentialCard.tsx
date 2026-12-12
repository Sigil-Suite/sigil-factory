// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { CREDENTIAL_NAMES, type CredentialsView, type CredentialTestResult, type CredentialView, type ReaderAccessView, type ServicePrincipalView } from '@sigil-factory/shared';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { credentialLabel, expiry, when } from '../format.js';
import { Pill, useAction, type Tone } from '../ui.js';

/**
 * The card of each credential on the Credentials screen: a secret value (a token or a key),
 * the service principal, or the reader. All are the one shell, CredentialShell, with what
 * differs given.
 */

/**
 * What each secret value is, and what its box is called. The service principal has a form of
 * its own. `expires: false` is for a value that never expires, which is offered no expiry date.
 */
const DETAILS: Record<string, { what: string; entry: string; expires?: false }> = {
  [CREDENTIAL_NAMES.azureDevOpsPat]: {
    what: 'A personal access token that can read and write work items, read and write code, and read builds.',
    entry: 'Personal access token',
  },
  [CREDENTIAL_NAMES.claudeSubscriptionToken]: {
    what: 'From `claude setup-token`. Jobs count against your subscription.',
    entry: 'Subscription token',
  },
  [CREDENTIAL_NAMES.claudeApiKey]: {
    what: 'An Anthropic API key. Jobs are billed to the API account.',
    entry: 'API key',
  },
  [CREDENTIAL_NAMES.slackBotToken]: {
    what: "The Slack app's Bot User OAuth Token, which starts with xoxb-. It posts to the Slack app channels set under Notifications, in a thread for each work item.",
    entry: 'Bot token',
    // A bot token expires only when the app turns token rotation on, which the manifest in docs/integrations.md does not.
    expires: false,
  },
  [CREDENTIAL_NAMES.slackAppToken]: {
    what: "The Slack app's app-level token, which starts with xapp- and has the scope connections:write. It opens the connection the buttons on the factory's Slack messages answer over, so the factory needs no public address.",
    entry: 'App-level token',
    // An app-level token does not expire.
    expires: false,
  },
};

export const SERVICE_PRINCIPAL = CREDENTIAL_NAMES.azureDevOpsServicePrincipal;

/** A stored credential's expiry date in words: the day, and how soon when that is close. */
const expiryText = (expiresAt: number | null) => {
  const due = expiry(expiresAt);
  return expiresAt === null ? 'No date recorded' : `${new Date(expiresAt).toISOString().slice(0, 10)}${due ? ` (${due.text.toLowerCase()})` : ''}`;
};

/**
 * What every credential's card has: its name and state, what it is, Test, Store or Replace,
 * and Delete, what is known of the stored value, the outcome of a test, and the form that
 * stores, replaces or deletes it, which asks for the password. What differs is given: the
 * boxes of a value (`fields`), what deleting it means, and what is known of it (`details`).
 */
function CredentialShell({
  credential,
  view,
  label,
  noun,
  about,
  pills,
  details,
  fields,
  body,
  replaceNote,
  deleteText,
  formWidth,
  onOpen,
  onClose,
  onChange,
}: {
  credential: CredentialView;
  view: CredentialsView;
  /** The card's heading and name. */
  label: string;
  /** What the buttons call it: "service principal". */
  noun: string;
  about: string;
  /** Pills beside the heading, after its state: whether it is in use. */
  pills: ReactNode;
  /** What is known of the stored value, as the rows of a list. */
  details: ReactNode;
  /** The boxes of a new value. */
  fields: ReactNode;
  /** What storing it sends, without the password. */
  body: () => Record<string, unknown>;
  replaceNote: string;
  deleteText: ReactNode;
  formWidth: number;
  /** Fills the boxes when the form opens. */
  onOpen?: () => void;
  /** Empties the boxes when the form closes. */
  onClose: () => void;
  onChange: (view: CredentialsView) => void;
}) {
  const [mode, setMode] = useState<'idle' | 'store' | 'delete'>('idle');
  const [password, setPassword] = useState('');
  const [test, setTest] = useState<CredentialTestResult | null>(null);
  const action = useAction();
  const path = `/api/credentials/${encodeURIComponent(credential.name)}`;
  const store = action.to(path);
  const remove = action.to(`${path}/delete`);
  const check = action.to(`${path}/test`);
  const article = /^[aeiou]/i.test(noun) ? 'an' : 'a';

  const close = () => {
    setMode('idle');
    setPassword('');
    onClose();
    action.setError(null);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTest(null);
    const done = (next: CredentialsView) => {
      onChange(next);
      close();
    };
    const sent = mode === 'delete' ? remove.post({ password }, done) : store.post({ ...body(), password }, done);
    // A refused password is not left in the box.
    void sent.then((accepted) => !accepted && setPassword(''));
  };
  const runTest = () => {
    setTest(null);
    void check.post<CredentialTestResult>(undefined, setTest, (message) => setTest({ outcome: 'failed', message }));
  };

  const due = expiry(credential.expiresAt);
  const state: { tone: Tone; text: string } = !credential.stored
    ? { tone: '', text: 'Not stored' }
    : !credential.readable
      ? { tone: 'bad', text: 'Cannot be read' }
      : due?.tone === 'bad'
        ? { tone: 'bad', text: 'Expired' }
        : { tone: 'ok', text: 'Stored' };

  return (
    <section className="card stack" aria-label={label}>
      <div className="row between start">
        <div className="shrink">
          <div className="row">
            <h2>{label}</h2>
            <Pill tone={state.tone}>{state.text}</Pill>
            {pills}
            {due && due.tone === 'wait' && <Pill tone="wait">{due.text}</Pill>}
          </div>
          <p className="muted">{about}</p>
        </div>
        {mode === 'idle' && (
          <div className="row">
            {credential.stored && (
              <button type="button" className="btn" aria-label={`Test the ${noun}`} {...check.gate(!view.available)} onClick={runTest}>
                Test
              </button>
            )}
            <button
              type="button"
              className={credential.stored ? 'btn' : 'btn primary'}
              aria-label={credential.stored ? `Replace the ${noun}` : `Store ${article} ${noun}`}
              {...store.offer(!view.available)}
              onClick={() => {
                onOpen?.();
                setMode('store');
              }}
            >
              {credential.stored ? 'Replace' : 'Store'}
            </button>
            {credential.stored && (
              <button type="button" className="btn danger" aria-label={`Delete the ${noun}`} {...remove.offer(!view.available)} onClick={() => setMode('delete')}>
                Delete
              </button>
            )}
          </div>
        )}
      </div>
      {details}
      {credential.stored && !credential.readable && <p className="alert">It was stored with a different master key and cannot be read. Replace it.</p>}
      {test && (
        <p role="status" className={test.outcome === 'failed' ? 'alert' : undefined}>
          <Pill tone={test.outcome === 'passed' ? 'ok' : test.outcome === 'failed' ? 'bad' : 'wait'}>{test.outcome === 'passed' ? 'Test passed' : test.outcome === 'failed' ? 'Test failed' : 'Not tested'}</Pill> {test.message}
        </p>
      )}
      {mode !== 'idle' && (
        <form onSubmit={submit} className="stack separator" style={{ maxWidth: formWidth }}>
          {mode === 'store' ? (
            <>
              {fields}
              {credential.stored && <p className="muted">{replaceNote}</p>}
            </>
          ) : (
            <p>{deleteText}</p>
          )}
          <label className="field">
            Your password, to confirm
            <input type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} className="full" />
          </label>
          {action.error && (
            <p role="alert" className="alert">
              {action.error}
            </p>
          )}
          <div className="row">
            <button type="submit" className={mode === 'delete' ? 'btn danger' : 'btn primary'} {...(mode === 'delete' ? remove : store).gate()}>
              {mode === 'delete' ? 'Delete' : credential.stored ? 'Replace' : 'Store'}
            </button>
            <button type="button" className="btn" onClick={close}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

/**
 * The service principal: its tenant and client IDs with a client secret or a certificate,
 * stored and replaced as one. The IDs are shown in full, since they are not secret; of a
 * secret only its last characters, and of a certificate its thumbprint, subject and expiry.
 */
export function ServicePrincipalCard({ credential, view, onChange }: { credential: CredentialView; view: CredentialsView; onChange: (view: CredentialsView) => void }) {
  const principal = view.servicePrincipal;
  const form = useServicePrincipalForm('service-principal-method');
  const inUse = view.azureDevOpsInUse === SERVICE_PRINCIPAL;

  return (
    <CredentialShell
      credential={credential}
      view={view}
      label={credentialLabel(SERVICE_PRINCIPAL)}
      noun="service principal"
      about="An app registered in Microsoft Entra and added to the organization, which the factory signs in as. It proves who it is with a client secret or a certificate. Nothing about a tenant or an app is built in."
      pills={inUse && <Pill tone="run">In use</Pill>}
      details={
        credential.stored &&
        principal && (
          <dl className="kv">
            <PrincipalRows principal={principal} credential={credential} />
          </dl>
        )
      }
      fields={form.fields}
      body={form.body}
      replaceNote="The stored service principal is replaced as a whole, at once. Jobs already running keep going; the next request uses the new one."
      deleteText={
        <>
          Delete the service principal? {inUse ? 'The factory signs in with it, and will no longer be able to reach Azure DevOps.' : 'The factory does not sign in with it now.'} This cannot be undone.
        </>
      }
      formWidth={620}
      onOpen={() => form.fill(principal)}
      onClose={form.clear}
      onChange={onChange}
    />
  );
}

/** What is known of a stored service principal, as rows of a list: its IDs, how it proves itself, when it changed and when it expires. */
function PrincipalRows({ principal, credential }: { principal: ServicePrincipalView; credential: CredentialView }) {
  return (
    <>
      <dt>Tenant ID</dt>
      <dd className="mono">{principal.tenantId}</dd>
      <dt>Client ID</dt>
      <dd className="mono">{principal.clientId}</dd>
      <dt>Proves itself with</dt>
      <dd>{principal.method === 'secret' ? `A client secret${credential.hint ? ` ending in …${credential.hint}` : ''}` : 'A certificate'}</dd>
      {principal.method === 'certificate' && (
        <>
          <dt>Thumbprint</dt>
          <dd className="mono">{principal.thumbprint}</dd>
          <dt>Subject</dt>
          <dd>{principal.subject}</dd>
        </>
      )}
      <dt>Last changed</dt>
      <dd>{when(credential.updatedAt)}</dd>
      <dt>{principal.method === 'certificate' ? 'Certificate expires' : 'Client secret expires'}</dt>
      <dd>{expiryText(credential.expiresAt)}</dd>
    </>
  );
}

/**
 * The boxes of a service principal, for the factory's own and for the reader: its IDs, and a
 * client secret or a certificate. `radioName` keeps each card's choice of the two apart.
 */
function useServicePrincipalForm(radioName: string) {
  const [tenantId, setTenantId] = useState('');
  const [clientId, setClientId] = useState('');
  const [method, setMethod] = useState<'secret' | 'certificate'>('secret');
  const [secret, setSecret] = useState('');
  const [secretExpiresOn, setSecretExpiresOn] = useState('');
  const [certificate, setCertificate] = useState('');
  const pemHelp = useId();

  const fields = (
    <>
      <label className="field">
        Directory (tenant) ID
        <input autoComplete="off" spellCheck={false} required value={tenantId} onChange={(event) => setTenantId(event.target.value)} className="full" />
      </label>
      <label className="field">
        Application (client) ID
        <input autoComplete="off" spellCheck={false} required value={clientId} onChange={(event) => setClientId(event.target.value)} className="full" />
      </label>
      <fieldset className="field" style={{ border: 'none', padding: 0, margin: 0 }}>
        <legend>The app proves who it is with</legend>
        <div className="row gap-16">
          <label>
            <input type="radio" name={radioName} checked={method === 'secret'} onChange={() => setMethod('secret')} /> A client secret
          </label>
          <label>
            <input type="radio" name={radioName} checked={method === 'certificate'} onChange={() => setMethod('certificate')} /> A certificate
          </label>
        </div>
      </fieldset>
      {method === 'secret' ? (
        <>
          <label className="field">
            Client secret (its value, not its ID)
            <input type="password" autoComplete="off" spellCheck={false} required value={secret} onChange={(event) => setSecret(event.target.value)} className="full" />
          </label>
          <label className="field">
            Day the client secret expires (optional, for a warning before it does)
            <input type="date" value={secretExpiresOn} onChange={(event) => setSecretExpiresOn(event.target.value)} className="full" />
          </label>
        </>
      ) : (
        <>
          <label className="field">
            Certificate and private key (PEM)
            <textarea
              aria-describedby={pemHelp}
              autoComplete="off"
              spellCheck={false}
              required
              rows={8}
              className="mono full"
              placeholder={'-----BEGIN CERTIFICATE-----\n…\n-----END CERTIFICATE-----\n-----BEGIN PRIVATE KEY-----\n…\n-----END PRIVATE KEY-----'}
              value={certificate}
              onChange={(event) => setCertificate(event.target.value)}
            />
          </label>
          <p id={pemHelp} className="muted">
            Paste both, each with its BEGIN and END lines; a key with a passphrase is refused. The key is sealed in the credential store and never shown again. The thumbprint and the expiry date are read from the certificate.
          </p>
        </>
      )}
    </>
  );
  return {
    fields,
    body: (): Record<string, unknown> => (method === 'secret' ? { tenantId, clientId, method, secret, secretExpiresOn: secretExpiresOn || null } : { tenantId, clientId, method, certificate }),
    /** The IDs are not secret, so a replacement starts from the ones stored; the secret and the key never come back. */
    fill: (principal: ServicePrincipalView | null) => {
      setTenantId(principal?.tenantId ?? '');
      setClientId(principal?.clientId ?? '');
      setMethod(principal?.method ?? 'secret');
    },
    clear: () => {
      setSecret('');
      setSecretExpiresOn('');
      setCertificate('');
    },
  };
}

const READER = CREDENTIAL_NAMES.azureDevOpsReader;

/** The pill of what the check of the reader's access found. */
const ACCESS_PILLS: Record<ReaderAccessView['state'], { tone: Tone; text: string }> = {
  'read-only': { tone: 'ok', text: 'No write access found' },
  'can-write': { tone: 'bad', text: 'Can write' },
  checking: { tone: 'wait', text: 'Checking access' },
  unknown: { tone: 'wait', text: 'Access not known' },
};

/**
 * The reader: the second Azure DevOps identity discovery reads other repos and work items
 * with, a personal access token or a service principal, stored and replaced as one. What the
 * factory found it can do is shown with it, with a warning when it can write; it is used
 * all the same.
 */
export function ReaderCard({ credential, view, onChange }: { credential: CredentialView; view: CredentialsView; onChange: (view: CredentialsView) => void }) {
  const reader = view.reader;
  const [kind, setKind] = useState<'pat' | 'service-principal'>('pat');
  const [token, setToken] = useState('');
  const [expiresOn, setExpiresOn] = useState('');
  const form = useServicePrincipalForm('reader-method');
  const access = reader?.access ?? null;
  const pill = access ? ACCESS_PILLS[access.state] : null;

  return (
    <CredentialShell
      credential={credential}
      view={view}
      label={credentialLabel(READER)}
      noun="reader credential"
      about="A second identity, used only by discovery to read other repos, work items, wikis and pipeline runs, and never given to an agent: a personal access token with only Code (Read), Work Items (Read), Wiki (Read) and Build (Read), or a service principal in the Readers group of the projects it may read."
      pills={credential.stored && pill && <Pill tone={pill.tone}>{pill.text}</Pill>}
      details={
        credential.stored &&
        reader && (
          <>
            <dl className="kv">
              <dt>Kind</dt>
              <dd>{reader.kind === 'pat' ? 'Personal access token' : 'Service principal'}</dd>
              <dt>Owner</dt>
              <dd>{reader.access.owner ?? 'Not known yet'}</dd>
              {reader.servicePrincipal ? (
                <PrincipalRows principal={reader.servicePrincipal} credential={credential} />
              ) : (
                <>
                  <dt>Ends in</dt>
                  <dd className="mono">{credential.hint ? `…${credential.hint}` : 'Too short to show'}</dd>
                  <dt>Last changed</dt>
                  <dd>{when(credential.updatedAt)}</dd>
                  <dt>Expires</dt>
                  <dd>{expiryText(credential.expiresAt)}</dd>
                </>
              )}
            </dl>
            {reader.access.state === 'can-write' ? (
              <p role="alert" className="alert">
                {reader.access.message}
              </p>
            ) : (
              <p className="muted">{reader.access.message}</p>
            )}
          </>
        )
      }
      fields={
        <>
          <fieldset className="field" style={{ border: 'none', padding: 0, margin: 0 }}>
            <legend>The reader is</legend>
            <div className="row gap-16">
              <label>
                <input type="radio" name="reader-kind" checked={kind === 'pat'} onChange={() => setKind('pat')} /> A personal access token
              </label>
              <label>
                <input type="radio" name="reader-kind" checked={kind === 'service-principal'} onChange={() => setKind('service-principal')} /> A service principal
              </label>
            </div>
          </fieldset>
          {kind === 'pat' ? (
            <>
              <label className="field">
                Personal access token
                <input type="password" autoComplete="off" spellCheck={false} required value={token} onChange={(event) => setToken(event.target.value)} className="full" />
              </label>
              <label className="field">
                Expiry date, if it has one (optional)
                <input type="date" value={expiresOn} onChange={(event) => setExpiresOn(event.target.value)} className="full" />
              </label>
            </>
          ) : (
            form.fields
          )}
        </>
      }
      body={() => (kind === 'pat' ? { kind, value: token, expiresOn: expiresOn || null } : { kind, ...form.body() })}
      replaceNote="The stored reader is replaced as a whole, at once, a token by a service principal too, and its access is checked again."
      deleteText={<>Delete the reader credential? Discovery has nothing to read with until another is stored. This cannot be undone.</>}
      formWidth={620}
      onOpen={() => {
        setKind(reader?.kind ?? 'pat');
        form.fill(reader?.servicePrincipal ?? null);
      }}
      onClose={() => {
        setToken('');
        setExpiresOn('');
        form.clear();
      }}
      onChange={onChange}
    />
  );
}

/** A credential that is one secret value: a token or a key. */
export function SecretCard({ credential, view, onChange }: { credential: CredentialView; view: CredentialsView; onChange: (view: CredentialsView) => void }) {
  const label = credentialLabel(credential.name);
  const details = DETAILS[credential.name] ?? { what: '', entry: 'Value' };
  const [value, setValue] = useState('');
  const [expiresOn, setExpiresOn] = useState('');

  return (
    <CredentialShell
      credential={credential}
      view={view}
      label={label}
      noun={label}
      about={details.what.replace(/`/g, '')}
      pills={
        <>
          {view.claudeInUse === credential.name && <Pill tone="run">Used by jobs</Pill>}
          {view.azureDevOpsInUse === credential.name && <Pill tone="run">In use</Pill>}
        </>
      }
      details={
        credential.stored && (
          <dl className="kv">
            <dt>Ends in</dt>
            <dd className="mono">{credential.hint ? `…${credential.hint}` : 'Too short to show'}</dd>
            <dt>Last changed</dt>
            <dd>{when(credential.updatedAt)}</dd>
            <dt>Expires</dt>
            <dd>{details.expires === false ? 'Never' : expiryText(credential.expiresAt)}</dd>
          </dl>
        )
      }
      fields={
        <>
          <label className="field">
            {details.entry}
            <input type="password" autoComplete="off" spellCheck={false} required value={value} onChange={(event) => setValue(event.target.value)} className="full" />
          </label>
          {details.expires !== false && (
            <label className="field">
              Expiry date, if it has one (optional)
              <input type="date" value={expiresOn} onChange={(event) => setExpiresOn(event.target.value)} className="full" />
            </label>
          )}
        </>
      }
      body={() => (details.expires === false ? { value } : { value, expiresOn: expiresOn || null })}
      replaceNote="The stored value is replaced at once. Jobs already running keep going; the next request uses the new value."
      deleteText={
        <>
          Delete the {label}?{' '}
          {credential.name === CREDENTIAL_NAMES.slackBotToken
            ? 'Nothing is posted to a Slack app channel until another is stored; webhooks keep working.'
            : credential.name === CREDENTIAL_NAMES.slackAppToken
              ? "The factory closes its connection to Slack, and the buttons on its messages do nothing until another is stored. Messages are still posted."
              : credential.name !== CREDENTIAL_NAMES.azureDevOpsPat
              ? 'Jobs that need it will fail until another is stored.'
              : view.azureDevOpsChoice === 'service-principal'
                ? 'The factory signs in with the service principal, so it keeps reaching Azure DevOps.'
                : 'The factory will no longer be able to reach Azure DevOps.'}{' '}
          This cannot be undone.
        </>
      }
      formWidth={520}
      onClose={() => {
        setValue('');
        setExpiresOn('');
      }}
      onChange={onChange}
    />
  );
}
