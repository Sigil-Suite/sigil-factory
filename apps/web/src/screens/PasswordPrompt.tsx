// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, setPasswordPrompt } from '../api.js';

/**
 * Asks for the password again when a sensitive change needs it. Mounted once by the
 * app; any request that is refused for want of the password opens it and waits.
 */
export function PasswordPrompt() {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const settle = useRef<((confirmed: boolean) => void) | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    setPasswordPrompt(
      () =>
        new Promise<boolean>((resolve) => {
          // A second request while the prompt is open shares the first one's answer.
          const earlier = settle.current;
          settle.current = (confirmed) => {
            earlier?.(confirmed);
            resolve(confirmed);
          };
          setOpen(true);
        }),
    );
    return () => setPasswordPrompt(() => Promise.resolve(false));
  }, []);

  useEffect(() => {
    if (open && !dialog.current?.open) {
      dialog.current?.showModal();
    }
  }, [open]);

  const finish = (confirmed: boolean) => {
    dialog.current?.close();
    setOpen(false);
    setPassword('');
    setError(null);
    settle.current?.(confirmed);
    settle.current = null;
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    api
      .confirmPassword(password)
      .then(() => finish(true))
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : 'The password could not be checked.');
        setPassword('');
      })
      .finally(() => setBusy(false));
  };

  if (!open) {
    return null;
  }
  return (
    <dialog
      ref={dialog}
      onCancel={(event) => {
        // Escape is Cancel by another name: it waits for a check in flight too.
        if (busy) {
          event.preventDefault();
        } else {
          finish(false);
        }
      }}
      aria-labelledby="confirm-title"
      className="card"
      style={{ maxWidth: 400, width: 'calc(100% - 32px)', padding: 24, color: 'inherit' }}
    >
      <form onSubmit={submit} className="stack">
        <h2 id="confirm-title">Confirm it is you</h2>
        <p className="muted">This change affects what the factory may do, so it needs your password again. You will not be asked again for five minutes.</p>
        <label className="field">
          Your password
          <input type="password" autoComplete="current-password" required autoFocus value={password} onChange={(event) => setPassword(event.target.value)} className="full" />
        </label>
        {error && (
          <p role="alert" className="alert">
            {error}
          </p>
        )}
        <div className="row">
          <button type="submit" className="btn primary" disabled={busy}>
            Confirm
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => finish(false)}>
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}
