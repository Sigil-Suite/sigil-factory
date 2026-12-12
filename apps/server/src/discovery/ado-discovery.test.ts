// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { AdoDiscovery, discoveryClients } from './ado-discovery.js';

const READER = { kind: 'pat', token: 'reader-test-token' } as const;

describe('a discovery call Azure DevOps throttles', () => {
  it("is given up when the call's signal aborts, not after the 30 seconds Azure DevOps asked it to wait", async () => {
    const sent: string[] = [];
    // Azure DevOps throttling every request, asking for a wait of 30 seconds before the next.
    const throttled = (async (input: string | URL | Request) => {
      sent.push(String(input));
      return new Response(JSON.stringify({ message: 'Request was blocked due to exceeding usage of resource.' }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '30' } });
    }) as typeof fetch;
    const discovery = new AdoDiscovery(discoveryClients('https://dev.azure.com/example', () => Promise.resolve(READER), throttled));
    const asked = (call: (signal: AbortSignal) => Promise<unknown>) => {
      const tool = new AbortController();
      const answer = call(tool.signal).catch((error: unknown) => error);
      // Once the first request has been throttled, the tool call runs out of time.
      setTimeout(() => tool.abort(new Error('the discovery call took too long')), 20);
      return answer;
    };

    const started = Date.now();
    expect(await asked((signal) => discovery.listRepos(null, signal))).toMatchObject({ message: 'the discovery call took too long' });
    expect(await asked((signal) => discovery.searchCode({ text: 'widget', top: 25 }, signal))).toMatchObject({ message: 'the discovery call took too long' });
    expect(Date.now() - started).toBeLessThan(2_000);
    // One request each: the retry was never sent.
    expect(sent).toHaveLength(2);
  });
});
