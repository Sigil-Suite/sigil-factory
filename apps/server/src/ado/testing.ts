// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { AdoClient } from './client.js';

export interface RecordedRequest {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: unknown;
}

export interface CannedResponse {
  status?: number;
  json?: unknown;
  text?: string;
  headers?: Record<string, string>;
}

/**
 * An AdoClient whose HTTP calls are answered by `respond`, with every request recorded.
 * For tests only.
 */
export function fakeAdo(respond: (request: RecordedRequest, index: number) => CannedResponse) {
  const requests: RecordedRequest[] = [];
  const delays: number[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const request: RecordedRequest = {
      method: init?.method ?? 'GET',
      url: new URL(String(input)),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    requests.push(request);
    const canned = respond(request, requests.length - 1);
    if (canned.status === 204) {
      // No content: no body and no content type, as the real service answers a delete.
      return new Response(null, { status: 204, headers: canned.headers });
    }
    const isJson = canned.text === undefined;
    return new Response(isJson ? JSON.stringify(canned.json ?? {}) : canned.text, {
      status: canned.status ?? 200,
      headers: { 'content-type': isJson ? 'application/json; charset=utf-8' : 'text/html', ...canned.headers },
    });
  }) as typeof fetch;

  const client = new AdoClient({
    organizationUrl: 'https://dev.azure.com/example/',
    credential: () => ({ kind: 'pat', token: 'test-pat' }),
    fetch: fetchImpl,
    sleep: async (ms) => {
      delays.push(ms);
    },
  });
  return { client, requests, delays };
}
