// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { USER_ROLES, type NewAccountView, type UserRole, type UsersView, type UserView } from '@sigil-factory/shared';
import { useState, type FormEvent } from 'react';
import { when } from '../format.js';
import { QrCode } from '../qr-lazy.js';
import { useResource } from '../resource.js';
import { ActionScope, AdminTabs, ErrorNote, Pill, ROLE_LABELS, useAction, type Action, type Sender } from '../ui.js';

const ROLE_HELP: Record<UserRole, string> = {
  viewer: 'Sees every screen except this one. Changes nothing.',
  operator: 'Also starts, cancels and retries jobs, and pauses the queue.',
  admin: 'Also changes settings, credentials, notifications and accounts.',
};

/** Where a change to one account is sent: `role`, `password` or `remove`. */
const accountPath = (username: string, change: 'role' | 'password' | 'remove') => `/api/users/${encodeURIComponent(username)}/${change}`;

/** Accounts that can sign in to the dashboard. Administrators only. */
export function Users() {
  const { data, error, setData, reload } = useResource<UsersView>('/api/users', 0);
  const [created, setCreated] = useState<NewAccountView | null>(null);

  return (
    <main className="wrap">
      <AdminTabs current="users" />
      <div>
        <h1>Users</h1>
        <p className="muted">Who can sign in to the dashboard, and what each of them may do. This is separate from who may start jobs by tagging work items in Azure DevOps.</p>
      </div>
      <ErrorNote error={error} />
      {!data && !error && <p className="muted">Loading.</p>}
      {created && (
        <section className="card stack" role="status" style={{ borderColor: 'var(--accent)' }}>
          <h2>
            Give this to <span className="mono">{created.username}</span> now
          </h2>
          <p>They need it to sign in, and it is not shown again. Have them scan it with their authenticator app, or send them the key by a private channel. Tell them their password separately.</p>
          <div className="row start gap-16">
            <QrCode text={created.otpauthUrl} label={`QR code for ${created.username}'s authenticator app`} size={180} />
            <div className="shrink" style={{ flex: '1 1 260px' }}>
              <div className="k">Key to type by hand</div>
              <p className="code anywhere secret" aria-label="Authenticator secret">
                {created.totpSecret}
              </p>
            </div>
          </div>
          <div>
            <button type="button" className="btn primary" onClick={() => setCreated(null)}>
              They have it
            </button>
          </div>
        </section>
      )}
      {data && (
        // One change to the accounts at a time: the table and the form hold their controls while either sends one.
        <ActionScope>
          <Accounts view={data} onChange={setData} />
          <AddUser
            onAdded={(account) => {
              setCreated(account);
              reload();
            }}
          />
        </ActionScope>
      )}
    </main>
  );
}

/** The accounts, each with its role, a password reset and its removal. A refusal is shown under the table. */
function Accounts({ view, onChange }: { view: UsersView; onChange: (view: UsersView) => void }) {
  const action = useAction();
  // One account at a time has its password reset or its removal asked about.
  const [open, setOpen] = useState<{ username: string; form: 'reset' | 'remove' } | null>(null);
  return (
    <section className="card stack" aria-label="Accounts">
      <div className="scroll">
        <table className="t">
          <thead>
            <tr>
              <th scope="col">Username</th>
              <th scope="col">Role</th>
              <th scope="col">Added</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {view.users.map((user) => (
              <Account key={user.username} user={user} you={view.you} action={action} form={open?.username === user.username ? open.form : null} setForm={(form) => setOpen(form && { username: user.username, form })} onChange={onChange} />
            ))}
          </tbody>
        </table>
      </div>
      <ErrorNote error={action.error} />
      <dl className="kv">
        {USER_ROLES.map((role) => (
          <div key={role} style={{ display: 'contents' }}>
            <dt>{ROLE_LABELS[role]}</dt>
            <dd>{ROLE_HELP[role]}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Account({ user, you, action, form, setForm, onChange }: { user: UserView; you: string; action: Action; form: 'reset' | 'remove' | null; setForm: (form: 'reset' | 'remove' | null) => void; onChange: (view: UsersView) => void }) {
  const role = action.to(accountPath(user.username, 'role'));
  const password = action.to(accountPath(user.username, 'password'));
  const remove = action.to(accountPath(user.username, 'remove'));
  return (
    <tr>
      <td>
        <span className="mono">{user.username}</span> {user.username === you && <Pill>You</Pill>} {user.locked && <Pill tone="wait">Locked for a few minutes</Pill>}
      </td>
      <td>
        <span className="field">
          <select aria-label={`Role of ${user.username}`} value={user.role} {...role.gate()} onChange={(event) => void role.post({ role: event.target.value }, onChange)}>
            {USER_ROLES.map((entry) => (
              <option key={entry} value={entry}>
                {ROLE_LABELS[entry]}
              </option>
            ))}
          </select>
        </span>
      </td>
      <td className="muted">{when(user.createdAt)}</td>
      <td>
        {form === 'reset' ? (
          <PasswordForm username={user.username} send={password} onSave={(next) => void password.post({ password: next }, onChange).then((saved) => saved && setForm(null))} onCancel={() => setForm(null)} />
        ) : form === 'remove' ? (
          <div role="group" aria-label={`Remove ${user.username}`} className="stack gap-8">
            <p>
              Remove <span className="mono">{user.username}</span>? They are signed out at once and can no longer sign in. This cannot be undone.
            </p>
            <div className="row">
              <button type="button" className="btn danger" aria-label={`Remove ${user.username} for good`} {...remove.gate()} onClick={() => void remove.post(undefined, onChange).then((removed) => removed && setForm(null))}>
                Remove
              </button>
              <button type="button" className="btn" aria-label={`Cancel removing ${user.username}`} disabled={action.busy} onClick={() => setForm(null)}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="row">
            <button type="button" className="btn" aria-label={`Reset the password of ${user.username}`} {...password.gate()} onClick={() => setForm('reset')}>
              Reset password
            </button>
            {user.username !== you && (
              <button type="button" className="btn danger" aria-label={`Remove ${user.username}`} {...remove.gate()} onClick={() => setForm('remove')}>
                Remove
              </button>
            )}
          </div>
        )}
      </td>
    </tr>
  );
}

function AddUser({ onAdded }: { onAdded: (account: NewAccountView) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<UserRole>('operator');
  const action = useAction('The account could not be created.');
  const add = action.to('/api/users');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void add.post<NewAccountView>({ username, password, role }, (account) => {
      onAdded(account);
      setUsername('');
      setPassword('');
    });
  };
  return (
    <section className="card" aria-label="Add a user">
      <form onSubmit={submit} className="stack">
        <div>
          <h2>Add a user</h2>
          <p className="muted">You choose their first password and tell it to them. After adding, this screen shows a code for their authenticator app once.</p>
        </div>
        <div className="row end">
          <label className="field">
            Username
            <input type="text" autoComplete="off" required value={username} onChange={(event) => setUsername(event.target.value)} />
          </label>
          <label className="field">
            First password (at least 12 characters)
            <input type="password" autoComplete="new-password" required minLength={12} value={password} onChange={(event) => setPassword(event.target.value)} />
          </label>
          <label className="field">
            Role
            <select value={role} onChange={(event) => setRole(event.target.value as UserRole)}>
              {USER_ROLES.map((entry) => (
                <option key={entry} value={entry}>
                  {ROLE_LABELS[entry]}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="btn primary" {...add.gate()}>
            Add user
          </button>
        </div>
        <p className="muted">{ROLE_HELP[role]}</p>
        <ErrorNote error={action.error} />
      </form>
    </section>
  );
}

function PasswordForm({ username, send, onSave, onCancel }: { username: string; send: Sender; onSave: (password: string) => void; onCancel: () => void }) {
  const [password, setPassword] = useState('');
  return (
    <form
      className="row end"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(password);
      }}
    >
      <label className="field">
        New password for {username}
        <input type="password" autoComplete="new-password" required minLength={12} value={password} onChange={(event) => setPassword(event.target.value)} />
      </label>
      <button type="submit" className="btn primary" aria-label={`Save the new password for ${username}`} {...send.gate()}>
        Save
      </button>
      <button type="button" className="btn" aria-label={`Cancel the new password for ${username}`} onClick={onCancel}>
        Cancel
      </button>
    </form>
  );
}
