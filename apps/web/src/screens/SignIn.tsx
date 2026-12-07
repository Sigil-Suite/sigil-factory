// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from 'react';
import { api } from '../api.js';
import { Brand, ThemeToggle, type ThemeMode } from '../ui.js';

interface Props {
  themeClass: string;
  mode: ThemeMode;
  onMode: (mode: ThemeMode) => void;
  /** False when the server has no master key, so nobody can sign in. */
  available: boolean;
  onSignedIn: (username: string) => void;
}

export function SignIn({ themeClass, mode, onMode, available, onSignedIn }: Props) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    api
      .post<{ username: string }>('/api/auth/sign-in', { username, password, code })
      .then((session) => onSignedIn(session.username))
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : 'Sign-in failed.');
        setCode('');
      })
      .finally(() => setBusy(false));
  };

  return (
    <div className={`${themeClass} standalone`}>
      <div className="row standalone-bar">
        <ThemeToggle mode={mode} onChange={onMode} />
      </div>
      <main className="centred">
        <form className="card alone" onSubmit={submit} style={{ maxWidth: 380 }}>
          <div className="stack gap-8">
            <span className="brand">
              <Brand />
            </span>
            <h1>Sign in</h1>
            <p className="muted">Sign in with your factory account.</p>
          </div>
          {!available && (
            <p role="alert" className="alert">
              Sign-in is unavailable: the server has no master key configured.
            </p>
          )}
          <label className="field">
            Username
            <input type="text" autoComplete="username" required value={username} onChange={(event) => setUsername(event.target.value)} className="full" />
          </label>
          <label className="field">
            Password
            <input type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} className="full" />
          </label>
          <label className="field">
            Six-digit code from your authenticator app
            <input type="text" inputMode="numeric" autoComplete="one-time-code" required pattern="[0-9 ]{6,7}" value={code} onChange={(event) => setCode(event.target.value)} className="full" />
          </label>
          {error && (
            <p role="alert" className="alert">
              {error}
            </p>
          )}
          <button type="submit" className="btn primary" disabled={busy || !available}>
            {busy ? 'Signing in' : 'Sign in'}
          </button>
          <p className="muted small">
            Sessions last 12 hours. Accounts are created on the server with the admin command.
          </p>
        </form>
      </main>
    </div>
  );
}
