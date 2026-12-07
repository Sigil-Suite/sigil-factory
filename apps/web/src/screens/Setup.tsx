// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { brandName, type NewAccountView, type SetupStatus } from '@sigil-factory/shared';
import { useState, type FormEvent } from 'react';
import { api } from '../api.js';
import { useBranding } from '../branding.js';
import { QrCode } from '../qr-lazy.js';
import { useResource } from '../resource.js';
import { Brand, Pill, ThemeToggle, type ThemeMode } from '../ui.js';

interface Props {
  themeClass: string;
  mode: ThemeMode;
  onMode: (mode: ThemeMode) => void;
  /** Called when the first account exists and its owner is ready to sign in. */
  onDone: () => void;
}

/** First-run setup: creates the first dashboard account with the one-time code from the server log. */
export function Setup({ themeClass, mode, onMode, onDone }: Props) {
  const [code, setCode] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [account, setAccount] = useState<NewAccountView | null>(null);
  const { branding } = useBranding();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (password !== again) {
      setError('The two passwords are not the same.');
      return;
    }
    setBusy(true);
    setError(null);
    api
      .post<NewAccountView>('/api/setup/account', { code, username, password })
      .then((created) => {
        setAccount(created);
        setPassword('');
        setAgain('');
        setCode('');
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'The account could not be created.'))
      .finally(() => setBusy(false));
  };

  return (
    <div className={`${themeClass} standalone`}>
      <div className="row standalone-bar">
        <ThemeToggle mode={mode} onChange={onMode} />
      </div>
      <main className="centred">
        <div className="card alone" style={{ maxWidth: 460 }}>
          <span className="brand">
            <Brand />
          </span>
          {account ? (
            <>
              <h1>Add your authenticator app</h1>
              <p>
                The account <span className="mono">{account.username}</span> exists. Signing in needs a six-digit code from an authenticator app, so scan this with yours now. It is not shown again.
              </p>
              <div style={{ display: 'flex', justifyContent: 'center' }}>
                <QrCode text={account.otpauthUrl} label="QR code to scan with an authenticator app" />
              </div>
              <details>
                <summary className="muted">Cannot scan it? Enter the key by hand</summary>
                <p className="code anywhere secret" style={{ marginTop: 8 }} aria-label="Authenticator secret">
                  {account.totpSecret}
                </p>
                <p className="muted">
                  Choose to enter a setup key in the app, with any account name and a time-based code. If the app is on this device, <a href={account.otpauthUrl}>open it there</a> instead.
                </p>
              </details>
              <button type="button" className="btn primary" onClick={onDone}>
                I have added it. Continue to sign in
              </button>
            </>
          ) : (
            <form onSubmit={submit} className="stack gap-14">
              <div className="stack gap-8">
                <h1>Set up {brandName(branding.name)}</h1>
                <p className="muted">
                  No account exists yet. Create the first one with the setup code the server wrote to its log when it started (for example <span className="mono">sudo journalctl -u sigil-factory | grep setupCode</span>).
                </p>
              </div>
              <label className="field">
                Setup code
                <input type="text" autoComplete="off" spellCheck={false} required placeholder="XXXXX-XXXXX-XXXXX-XXXXX" value={code} onChange={(event) => setCode(event.target.value)} className="mono full" />
              </label>
              <label className="field">
                Username
                <input type="text" autoComplete="username" required value={username} onChange={(event) => setUsername(event.target.value)} className="full" />
              </label>
              <label className="field">
                Password (at least 12 characters)
                <input type="password" autoComplete="new-password" required minLength={12} value={password} onChange={(event) => setPassword(event.target.value)} className="full" />
              </label>
              <label className="field">
                The same password again
                <input type="password" autoComplete="new-password" required value={again} onChange={(event) => setAgain(event.target.value)} className="full" />
              </label>
              {error && (
                <p role="alert" className="alert">
                  {error}
                </p>
              )}
              <button type="submit" className="btn primary" disabled={busy}>
                {busy ? 'Creating the account' : 'Create the account'}
              </button>
            </form>
          )}
        </div>
      </main>
    </div>
  );
}

const STEPS: { key: keyof Pick<SetupStatus, 'organization' | 'azureDevOpsToken' | 'claudeCredential' | 'allowedUser' | 'repoEnabled'>; label: string; href: string; where: string }[] = [
  { key: 'organization', label: 'Say which Azure DevOps organization to work in', href: '#/settings', where: 'Settings' },
  { key: 'azureDevOpsToken', label: 'Store an Azure DevOps token or service principal', href: '#/credentials', where: 'Credentials' },
  { key: 'claudeCredential', label: 'Store a Claude subscription token or API key', href: '#/credentials', where: 'Credentials' },
  { key: 'allowedUser', label: 'Add the people whose tags may start jobs', href: '#/settings/factory/access', where: 'Settings' },
  { key: 'repoEnabled', label: 'Turn on a project and a repo', href: '#/settings', where: 'Settings' },
];

/** The checklist shown on the Jobs screen until the factory has all it needs for a first job. */
export function GettingStarted() {
  // A failed load is deliberately quiet: the checklist is an aid on a screen that reports its own
  // errors, and a second alert for a list that is usually absent would be noise. It is asked for
  // again every ten seconds.
  const { data } = useResource<SetupStatus>('/api/setup/status', 10_000);
  if (!data || data.complete) {
    return null;
  }
  const next = STEPS.find((step) => !data[step.key]);
  return (
    <section className="card stack" aria-label="Getting started">
      <div>
        <h2>Getting started</h2>
        <p className="muted">The factory picks up its first work item once these are done. Then tag a work item whose description names its repo with factory:plan.</p>
      </div>
      <ol className="plain stack gap-8">
        {STEPS.map((step) => (
          <li key={step.key} className="row">
            <Pill tone={data[step.key] ? 'ok' : step === next ? 'wait' : ''}>{data[step.key] ? 'Done' : step === next ? 'Next' : 'To do'}</Pill>
            <span className="grow">{step.label}</span>
            {!data[step.key] && <a href={step.href}>Open {step.where}</a>}
          </li>
        ))}
      </ol>
    </section>
  );
}
