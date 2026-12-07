// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { type NotificationsView, type NotifyChannel } from '@sigil-factory/shared';
import { useState } from 'react';
import { when } from '../format.js';
import { useResource } from '../resource.js';
import { ErrorNote, Pill, Titled, useAction } from '../ui.js';
import { CHANNELS, ChannelRow, SlackTokenMissing } from './Channel.js';

/** What the part of the Notifications section that says where they go is called, at every level. */
export const WHERE_SENT = 'Where they are sent';

/**
 * Where the whole factory's notifications go: its Slack and Teams channels, in the
 * Notifications section of the whole factory, under the events it sends.
 */
export function Notifications() {
  const { data, error, setData } = useResource<NotificationsView>('/api/notifications', 0);
  const action = useAction();
  const [editing, setEditing] = useState<Record<NotifyChannel, boolean>>({ slack: false, teams: false });

  if (!data) {
    return error ? <ErrorNote error={error} /> : null;
  }
  return (
    <div role="group" aria-label={WHERE_SENT} className="stack separator">
      <Titled
        as="h3"
        title={WHERE_SENT}
        about="Short messages to Slack or Teams when something needs a person. A webhook address lets anyone who has it post to the channel, so it is stored encrypted and never shown again. Slack can instead post through the Slack app, which keeps each work item's messages in one thread."
      />
      {!data.available && <p className="alert">The credential store is locked, so no webhook address can be stored.</p>}
      {(data.channels.some((channel) => channel.slackChannel) || data.scopes.some((scope) => scope.slackChannel)) && !data.slackBotToken && <SlackTokenMissing />}
      <ErrorNote error={action.error} />
      {data.channels.map((channel) => {
        const { name } = channel;
        const { label, help, placeholder } = CHANNELS[name];
        return (
          <ChannelRow
            key={name}
            channel={name}
            label={label}
            configured={channel.configured}
            available={data.available}
            action={action}
            editing={editing[name]}
            setEditing={(open) => setEditing((current) => ({ ...current, [name]: open }))}
            status={(tested) => (
              <div className="row">
                <h4>{label}</h4>
                <Pill tone={channel.configured ? 'ok' : ''}>{channel.configured ? 'Connected' : 'Not set up'}</Pill>
                {channel.slackChannel && (
                  <span className="muted">
                    through the Slack app, to <span className="mono">{channel.slackChannel}</span>
                  </span>
                )}
                {channel.configured && <span className="muted">since {when(channel.updatedAt)}</span>}
                {tested && <Pill tone="ok">Test message sent</Pill>}
              </div>
            )}
            names={{
              test: `Send a test to ${label}`,
              edit: `${channel.configured ? 'Replace' : 'Set up'} ${label}`,
              remove: `Remove ${label}`,
              save: `Save the ${label} webhook address`,
              cancel: `Cancel the ${label} webhook address`,
              saveApp: `Save the ${label} app channel`,
              cancelApp: `Cancel the ${label} app channel`,
            }}
            slackApp={name === 'slack' ? { channelId: channel.slackChannel } : undefined}
            editText="Set up"
            placeholder={placeholder}
            help={help}
            group={label}
            onChange={setData}
          />
        );
      })}
    </div>
  );
}
