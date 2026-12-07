// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { NOTIFY_CHANNELS, type NotificationsView, type NotifyChannel, type SettingsScope } from '@sigil-factory/shared';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { useResource } from '../resource.js';
import { ActionScope, ErrorNote, Pill, useAction, type Action } from '../ui.js';

/** What each chat service is called, and what its address looks like. */
export const CHANNELS: Record<NotifyChannel, { label: string; help: string; placeholder: string }> = {
  slack: { label: 'Slack', help: 'An incoming webhook address from a Slack app, for one channel.', placeholder: 'https://hooks.slack.com/services/…' },
  teams: { label: 'Microsoft Teams', help: 'The address of a Workflows webhook ("Post to a channel when a webhook request is received").', placeholder: 'https://….logic.azure.com/…' },
};

/** What the controls of a channel's row are called: each says which channel, and whose, it acts on. */
export interface ChannelNames {
  test: string;
  edit: string;
  remove: string;
  save: string;
  cancel: string;
  /** For Slack, Save and Cancel when the form is for a Slack app channel. */
  saveApp?: string;
  cancelApp?: string;
}

/** What is said under the form of a Slack app channel: where its ID is, and what it is posted with. */
export const SLACK_APP_HELP =
  "The channel's ID, at the bottom of its details in Slack. Add the app to the channel first (in the channel: Add apps). Messages are posted with the Slack bot token from the Credentials screen, in a thread for each work item.";

/**
 * One Slack or Teams channel of a level: whether it has a webhook address, Send a test,
 * Set up or Replace, which opens a form for the address, and Remove. The whole factory's
 * channels (the Notifications card) and a project's or a repo's own (in its settings) are
 * both this row; what differs is given. The requests carry `where`, the level's project and
 * repo, when there is one. The card's `action` holds the busy flag and the refusal.
 */
export function ChannelRow({
  channel,
  label,
  configured,
  available,
  where,
  action,
  editing,
  setEditing,
  status,
  names,
  editText,
  placeholder,
  help,
  group,
  slackApp,
  onChange,
}: {
  channel: NotifyChannel;
  label: string;
  configured: boolean;
  /** False when the credential store is locked, so no address can be stored. */
  available: boolean;
  where?: { project: string; repo: string | null };
  action: Action;
  editing: boolean;
  setEditing: (editing: boolean) => void;
  /** What the row says of the channel, given whether a test message was just sent. */
  status: (tested: boolean) => ReactNode;
  names: ChannelNames;
  /** The text of the button that opens the form, when no address is stored. */
  editText: string;
  placeholder?: string;
  /** Said under the form: where to find the address. */
  help?: string;
  /** The row's name as a group, for the whole factory's channels, which are set apart by a line. */
  group?: string;
  /**
   * For Slack, which may post through the Slack app instead of a webhook: the level's Slack app
   * channel, or null when it has a webhook or nothing. The form then offers both.
   */
  slackApp?: { channelId: string | null };
  onChange: (view: NotificationsView) => void;
}) {
  const [url, setUrl] = useState('');
  const [channelId, setChannelId] = useState('');
  const [mode, setMode] = useState<'webhook' | 'app'>('webhook');
  const [tested, setTested] = useState(false);
  const radios = useId();
  const app = slackApp !== undefined && mode === 'app';
  const path = `/api/notifications/channels/${channel}`;
  const store = action.to(path);
  const test = action.to(`${path}/test`);

  const close = () => {
    // A typed address is a secret: do not keep it in the box for the next time the form opens.
    setUrl('');
    setEditing(false);
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    void store.post<NotificationsView>(app ? { ...where, channelId: channelId.trim() } : { ...where, url: url.trim() }, (view) => {
      onChange(view);
      close();
      setTested(false);
    });
  };

  return (
    <div role={group ? 'group' : undefined} aria-label={group} className={group ? 'stack gap-8 separator' : 'stack gap-6'}>
      <div className="row between">
        {status(tested)}
        {!editing && (
          <div className="row">
            {configured && (
              <button type="button" className="btn" aria-label={names.test} {...test.gate()} onClick={() => void test.post(where, () => setTested(true))}>
                Send a test
              </button>
            )}
            <button
              type="button"
              className="btn"
              aria-label={names.edit}
              {...store.gate(!available)}
              onClick={() => {
                setUrl('');
                // The channel's ID is not a secret, so a replacement starts from the one stored.
                setChannelId(slackApp?.channelId ?? '');
                setMode(slackApp?.channelId ? 'app' : 'webhook');
                setEditing(true);
              }}
            >
              {configured ? 'Replace' : editText}
            </button>
            {configured && (
              <button
                type="button"
                className="btn danger"
                aria-label={names.remove}
                {...store.gate()}
                onClick={() =>
                  void store.post<NotificationsView>({ ...where, url: null }, (view) => {
                    onChange(view);
                    setTested(false);
                  })
                }
              >
                Remove
              </button>
            )}
          </div>
        )}
      </div>
      {editing && slackApp && (
        <fieldset className="field" style={{ border: 'none', padding: 0, margin: 0 }}>
          <legend>{label} posts through</legend>
          <div className="row gap-16">
            <label>
              <input type="radio" name={radios} checked={mode === 'webhook'} onChange={() => setMode('webhook')} /> An incoming webhook
            </label>
            <label>
              <input type="radio" name={radios} checked={mode === 'app'} onChange={() => setMode('app')} /> The Slack app, in a thread for each work item
            </label>
          </div>
        </fieldset>
      )}
      {editing && (
        <form className="row end" onSubmit={save}>
          {app ? (
            <label className="field grow">
              {label} app channel ID
              <input autoComplete="off" spellCheck={false} required placeholder="C0123456789" value={channelId} onChange={(event) => setChannelId(event.target.value)} className="full mono" />
            </label>
          ) : (
            <label className="field grow">
              {label} webhook address
              <input type="password" autoComplete="off" spellCheck={false} required placeholder={placeholder} value={url} onChange={(event) => setUrl(event.target.value)} className="full" />
            </label>
          )}
          <button type="submit" className="btn primary" aria-label={app ? (names.saveApp ?? names.save) : names.save} {...store.gate()}>
            Save
          </button>
          <button type="button" className="btn" aria-label={app ? (names.cancelApp ?? names.cancel) : names.cancel} onClick={close}>
            Cancel
          </button>
        </form>
      )}
      {editing && (app ? <p className="muted">{SLACK_APP_HELP}</p> : help && <p className="muted">{help}</p>)}
    </div>
  );
}

/** A project's or repo's own Slack and Teams channels. With none, it posts where the level above does. They change apart from the settings around them. */
export function ScopeChannels(props: { scope: SettingsScope; above: string }) {
  return (
    <ActionScope>
      <Channels {...props} />
    </ActionScope>
  );
}

function Channels({ scope, above }: { scope: SettingsScope; above: string }) {
  const { data, error, setData } = useResource<NotificationsView>('/api/notifications', 0);
  const action = useAction();
  const [editing, setEditing] = useState<NotifyChannel | null>(null);
  const name = scope.repo ?? scope.project;

  if (!data) {
    return <ErrorNote error={error} />;
  }
  const level = data.scopes.find((entry) => entry.project === scope.project && entry.repo === (scope.repo ?? null));
  const own = level?.channels ?? [];
  const slackChannel = level?.slackChannel ?? null;

  return (
    <div className="stack gap-8">
      <ErrorNote error={action.error} />
      {slackChannel && !data.slackBotToken && <SlackTokenMissing />}
      {NOTIFY_CHANNELS.map((channel) => {
        const { label } = CHANNELS[channel];
        const has = own.includes(channel);
        return (
          <ChannelRow
            key={channel}
            channel={channel}
            label={label}
            configured={has}
            available={data.available}
            where={{ project: scope.project, repo: scope.repo ?? null }}
            action={action}
            editing={editing === channel}
            setEditing={(open) => setEditing(open ? channel : null)}
            status={(tested) => (
              <span>
                {label}: {has ? <Pill tone="run">Its own channel</Pill> : <span className="muted">same channel as {above}</span>}
                {channel === 'slack' && slackChannel && (
                  <span className="muted">
                    {' '}
                    through the Slack app, to <span className="mono">{slackChannel}</span>
                  </span>
                )}
                {tested && <Pill tone="ok">Test message sent</Pill>}
              </span>
            )}
            names={{
              test: `Send a test to the ${label} channel of ${name}`,
              edit: `${has ? 'Replace' : 'Set'} the ${label} channel here`,
              remove: `Remove the ${label} channel of ${name}`,
              save: `Save the ${label} webhook address of ${name}`,
              cancel: `Cancel the ${label} webhook address of ${name}`,
              saveApp: `Save the ${label} app channel of ${name}`,
              cancelApp: `Cancel the ${label} app channel of ${name}`,
            }}
            editText="Set its own"
            slackApp={channel === 'slack' ? { channelId: slackChannel } : undefined}
            onChange={setData}
          />
        );
      })}
    </div>
  );
}

/** Said where a Slack app channel is set while no bot token is stored, so nothing can be posted to it. */
export function SlackTokenMissing() {
  return (
    <p role="alert" className="alert">
      No Slack bot token is stored, so nothing can be posted to a Slack app channel. Store one on the <a href="#/credentials">Credentials</a> screen.
    </p>
  );
}
