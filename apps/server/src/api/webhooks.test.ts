// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { fakeAdo } from '../ado/testing.js';
import { createSubscriptions } from './webhooks.js';

describe('createSubscriptions', () => {
  it('creates one subscription per project and leaves existing ones alone', async () => {
    const hookUrl = 'https://factory.example.com/hooks/azure-devops';
    const ado = fakeAdo((request) => {
      if (request.method === 'GET' && request.url.pathname.endsWith('/_apis/hooks/subscriptions')) {
        return { json: { value: [{ id: 's1', eventType: 'workitem.updated', consumerInputs: { url: hookUrl }, publisherInputs: { projectId: 'id-Old' } }] } };
      }
      if (request.method === 'GET') {
        return { json: { id: `id-${decodeURIComponent(request.url.pathname.split('/').pop()!)}` } };
      }
      return { json: { id: 'new' } };
    });

    const results = await createSubscriptions(ado.client, ['Old', 'New One'], hookUrl, 'the-secret');

    expect(results).toEqual([
      { project: 'Old', outcome: 'already there' },
      { project: 'New One', outcome: 'created' },
    ]);
    const posts = ado.requests.filter((request) => request.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body).toMatchObject({
      publisherId: 'tfs',
      eventType: 'workitem.updated',
      consumerId: 'webHooks',
      consumerActionId: 'httpRequest',
      publisherInputs: { projectId: 'id-New One' },
      consumerInputs: { url: hookUrl, basicAuthUsername: 'sigil-factory', basicAuthPassword: 'the-secret', resourceDetailsToSend: 'minimal' },
    });
  });
});
