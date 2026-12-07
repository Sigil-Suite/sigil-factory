// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { AdoHttpError } from '../../ado/client.js';
import { createSubscriptions } from '../../api/webhooks.js';
import { Skip, type Check } from '../runner.js';
import { API, service, type AdoLiveContext, type RawSubscription } from './context.js';

/** The service-hook subscription the factory makes for its webhook. */

export const webhook = ({ target, client, project, runId, hookUrl }: AdoLiveContext): Check => ({
  id: 'webhook',
  service,
  title: 'A service-hook subscription is created once, found the second time, and removed',
  creates: 'a service-hook subscription pointing at an address that does not exist',
  run: async (context) => {
    const subscriptions = () => client.get<{ value: RawSubscription[] }>('hooks/subscriptions', { query: { 'api-version': API } });
    context.cleanup('the service-hook subscription', async () => {
      for (const subscription of (await subscriptions()).value.filter((entry) => entry.consumerInputs?.url === hookUrl)) {
        await client.request<unknown>('DELETE', `hooks/subscriptions/${subscription.id}`, { query: { 'api-version': API } });
      }
    });
    let first: Awaited<ReturnType<typeof createSubscriptions>>;
    try {
      first = await createSubscriptions(client, [project], hookUrl, `live-check-${runId}`);
    } catch (error) {
      // A service principal in the Contributors group may not manage service hooks: seen live on
      // 25 November 2026, a 403 asking for "Edit Subscription". Webhooks are optional (the factory
      // polls), so this is a permission to grant if they are wanted, not a fault in the factory.
      if (target.credential === 'service-principal' && error instanceof AdoHttpError && error.status === 403) {
        throw new Skip(`the app may not manage service hooks (${error.message}). Webhooks are optional; to use them, give the app "Edit subscriptions" for service hooks, which Project Administrators have`);
      }
      throw error;
    }
    const second = await createSubscriptions(client, [project], hookUrl, `live-check-${runId}`);
    if (first[0]?.outcome !== 'created' || second[0]?.outcome !== 'already there') {
      throw new Error(`creating gave "${first[0]?.outcome}", then "${second[0]?.outcome}"; expected "created", then "already there"`);
    }
    const mine = (await subscriptions()).value.filter((entry) => entry.consumerInputs?.url === hookUrl);
    if (mine.length !== 1) {
      throw new Error(`${mine.length} subscriptions exist for the address instead of one`);
    }
  },
});
