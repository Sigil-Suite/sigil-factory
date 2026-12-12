// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdoClient, AdoFileTooLargeError, AdoForeignAddressError, AdoHttpError, AdoTimeoutError, BEARER_REFUSED, DEFAULT_REQUEST_TIMEOUT_MS, readAnswer } from './client.js';
import { fakeAdo } from './testing.js';

describe('AdoClient', () => {
  it('builds the URL from organization, project, path and query', async () => {
    const { client, requests } = fakeAdo(() => ({ json: { ok: true } }));

    const result = await client.get<{ ok: boolean }>('wit/workitems/42', {
      project: 'Contoso Labs',
      query: { 'api-version': '7.1', $top: 5, skipped: undefined },
    });

    expect(result).toEqual({ ok: true });
    expect(requests[0]!.url.href).toBe('https://dev.azure.com/example/Contoso%20Labs/_apis/wit/workitems/42?api-version=7.1&%24top=5');
    expect(requests[0]!.method).toBe('GET');
  });

  it('sends a PAT as Basic auth with an empty user name', async () => {
    const { client, requests } = fakeAdo(() => ({ json: {} }));

    await client.get('projects');

    expect(requests[0]!.headers.authorization).toBe('Basic OnRlc3QtcGF0');
  });

  it('sends an Entra token as a bearer token, asking for the credential on every request', async () => {
    const seen: string[] = [];
    let issued = 0;
    const client = new AdoClient({
      organizationUrl: 'https://dev.azure.com/example',
      credential: async () => ({ kind: 'bearer', token: `token-${(issued += 1)}` }),
      fetch: (async (_input: string | URL | Request, init?: RequestInit) => {
        seen.push((init!.headers as Record<string, string>).authorization!);
        return new Response('{}', { headers: { 'content-type': 'application/json' } });
      }) as typeof fetch,
    });

    await client.get('projects');
    await client.get('projects');

    expect(seen).toEqual(['Bearer token-1', 'Bearer token-2']);
  });

  it('says a 401 to an Entra token means Azure DevOps does not know the app, for a JSON refusal and a sign-in page alike', async () => {
    const answers = [
      () => new Response(JSON.stringify({ message: 'TF400813: The user is not authorized to access this resource.', typeKey: 'UnauthorizedRequestException' }), { status: 401, headers: { 'content-type': 'application/json' } }),
      () => new Response('<html>Sign in</html>', { status: 203, headers: { 'content-type': 'text/html' } }),
    ];
    const client = new AdoClient({
      organizationUrl: 'https://dev.azure.com/example',
      credential: () => ({ kind: 'bearer', token: 'entra-token' }),
      fetch: (async () => answers.shift()!()) as typeof fetch,
    });

    const refused = (await client.get('projects').catch((error: unknown) => error)) as AdoHttpError;
    expect(refused).toMatchObject({ status: 401, typeKey: 'UnauthorizedRequestException' });
    expect(refused.message).toBe(`Azure DevOps GET projects failed with 401: ${BEARER_REFUSED}`);
    expect(BEARER_REFUSED).toContain('The app has most likely not been added to the organization');
    await expect(client.get('projects')).rejects.toThrow(BEARER_REFUSED);
  });

  it('leaves a 401 to a personal access token, and any other refusal of an Entra token, as Azure DevOps said it', async () => {
    const { client } = fakeAdo(() => ({ status: 401, json: { message: 'TF400813: not authorized' } }));
    await expect(client.get('projects')).rejects.toThrow('failed with 401: TF400813: not authorized');

    const bearer = new AdoClient({
      organizationUrl: 'https://dev.azure.com/example',
      credential: () => ({ kind: 'bearer', token: 'entra-token' }),
      fetch: (async () => new Response(JSON.stringify({ message: 'TF401027: You need the Git Contribute permission.' }), { status: 403, headers: { 'content-type': 'application/json' } })) as typeof fetch,
    });
    await expect(bearer.get('projects')).rejects.toThrow('failed with 403: TF401027: You need the Git Contribute permission.');
  });

  it('sends a JSON body with the requested content type', async () => {
    const { client, requests } = fakeAdo(() => ({ json: {} }));

    await client.patch('wit/workitems/1', { body: [{ op: 'add' }], contentType: 'application/json-patch+json' });

    expect(requests[0]!.headers['content-type']).toBe('application/json-patch+json');
    expect(requests[0]!.body).toEqual([{ op: 'add' }]);
  });

  it('waits for Retry-After and retries when throttled', async () => {
    const { client, requests, delays } = fakeAdo((_request, index) =>
      index === 0 ? { status: 429, json: {}, headers: { 'retry-after': '7' } } : { json: { ok: true } },
    );

    await expect(client.get('projects')).resolves.toEqual({ ok: true });

    expect(requests).toHaveLength(2);
    expect(delays).toEqual([7_000]);
  });

  it('gives up after the retry limit', async () => {
    const { client, requests } = fakeAdo(() => ({ status: 503, text: 'Service Unavailable' }));

    await expect(client.get('projects')).rejects.toMatchObject({ status: 503 });

    expect(requests).toHaveLength(3);
  });

  it('reports the Azure DevOps error message and type', async () => {
    const { client } = fakeAdo(() => ({
      status: 404,
      json: { message: 'TF401232: Work item 99 does not exist.', typeKey: 'WorkItemUnauthorizedAccessException' },
    }));

    const error = await client.get('wit/workitems/99').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AdoHttpError);
    expect(error).toMatchObject({ status: 404, typeKey: 'WorkItemUnauthorizedAccessException' });
    expect((error as Error).message).toContain('TF401232');
    expect((error as Error).message).not.toContain('test-pat');
  });

  it('treats a sign-in page as a rejected credential', async () => {
    const { client } = fakeAdo(() => ({ status: 203, text: '<html>Sign in</html>' }));

    await expect(client.get('projects')).rejects.toMatchObject({ status: 401 });
  });

  it('treats an answer with no content as success, not as a rejected credential', async () => {
    // What Azure DevOps sends when a service-hook subscription is deleted.
    const { client, requests } = fakeAdo(() => ({ status: 204 }));

    await expect(client.request('DELETE', 'hooks/subscriptions/abc')).resolves.toBeUndefined();
    expect(requests[0]!.method).toBe('DELETE');
  });

  it('treats a successful answer with an empty body as success with no value', async () => {
    // What Azure DevOps sends when a comment in a pull request's thread is deleted: 200, no body, no content type.
    const client = new AdoClient({
      organizationUrl: 'https://dev.azure.com/example',
      credential: () => ({ kind: 'pat', token: 'test-pat' }),
      fetch: (async () => new Response(null, { status: 200 })) as typeof fetch,
    });
    await expect(client.request('DELETE', 'git/repositories/app/pullRequests/7/threads/3/comments/2')).resolves.toBeUndefined();

    // The same with a content type and nothing, or only white space, under it.
    await expect(fakeAdo(() => ({ status: 200, text: '' })).client.request('DELETE', 'x')).resolves.toBeUndefined();
    await expect(fakeAdo(() => ({ status: 201, text: ' \r\n' })).client.post('x')).resolves.toBeUndefined();
    await expect(fakeAdo(() => ({ status: 200, text: '', headers: { 'content-type': 'application/json' } })).client.get('x')).resolves.toBeUndefined();
  });

  it('still treats a sign-in page as a rejected credential, whatever its status', async () => {
    const refused = { status: 401, message: expect.stringContaining('the credential was not accepted') };

    await expect(fakeAdo(() => ({ status: 200, text: '<html>Sign in</html>' })).client.get('projects')).rejects.toMatchObject(refused);
    await expect(fakeAdo(() => ({ status: 203, text: '<html>Sign in</html>' })).client.get('projects')).rejects.toMatchObject(refused);
    // A 203 is never a success, even with nothing in it or with JSON in it.
    await expect(fakeAdo(() => ({ status: 203, text: '' })).client.get('projects')).rejects.toMatchObject(refused);
    await expect(fakeAdo(() => ({ status: 203, json: { ok: true } })).client.get('projects')).rejects.toMatchObject(refused);
  });

  it('reads a successful answer with JSON as before', async () => {
    await expect(fakeAdo(() => ({ status: 200, json: { value: [1] } })).client.get('projects')).resolves.toEqual({ value: [1] });
    await expect(fakeAdo(() => ({ status: 201, json: { id: 7 } })).client.post('x')).resolves.toEqual({ id: 7 });
  });
});

describe('readAnswer', () => {
  it('reads a 203 as refused, an empty body as empty, and otherwise goes by the content type', () => {
    expect(readAnswer(203, 'text/html', '<html></html>')).toBe('refused');
    expect(readAnswer(203, 'application/json', '{}')).toBe('refused');
    expect(readAnswer(203, '', '')).toBe('refused');
    expect(readAnswer(200, '', '')).toBe('empty');
    expect(readAnswer(200, 'application/json', '  ')).toBe('empty');
    expect(readAnswer(200, 'text/html; charset=utf-8', '<html>Sign in</html>')).toBe('refused');
    expect(readAnswer(200, 'text/plain', 'ok')).toBe('refused');
    expect(readAnswer(200, 'application/json; charset=utf-8; api-version=7.1', '{"value":[]}')).toBe('json');
  });

  describe('a request that does not answer', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    /** A fetch that never answers, recording the signal of every request. With `honoursSignal`, it rejects when that signal aborts, as the real one does. */
    const stalled = (honoursSignal: boolean) => {
      const signals: AbortSignal[] = [];
      const fetchImpl = ((_input: string | URL | Request, init?: RequestInit) => {
        signals.push(init!.signal!);
        return new Promise<Response>((_resolve, reject) => {
          if (honoursSignal) {
            init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason));
          }
        });
      }) as typeof fetch;
      return { signals, fetchImpl };
    };
    const client = (fetchImpl: typeof fetch, timeoutMs?: number) => new AdoClient({ organizationUrl: 'https://dev.azure.com/example', credential: () => ({ kind: 'pat', token: 'test-pat' }), fetch: fetchImpl, timeoutMs, sleep: async () => undefined });

    it('gives up after a minute by default and says plainly that it timed out', async () => {
      const { signals, fetchImpl } = stalled(true);
      expect(DEFAULT_REQUEST_TIMEOUT_MS).toBe(60_000);

      const asked = client(fetchImpl).get('projects').catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(59_999);
      expect(signals[0]!.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);

      const error = await asked;
      expect(error).toBeInstanceOf(AdoTimeoutError);
      expect(error).toMatchObject({ message: 'Azure DevOps GET projects timed out: no answer within 60 seconds', method: 'GET', path: 'projects', timeoutMs: 60_000 });
      expect(signals[0]!.aborted).toBe(true);
      // A timed-out request is not tried again.
      expect(signals).toHaveLength(1);
    });

    it('takes the time limit it is given, and gives up even with a fetch that ignores its signal', async () => {
      const { fetchImpl } = stalled(false);

      const asked = client(fetchImpl, 5_000).post('wit/wiql', { body: { query: 'SELECT' } }).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(5_000);

      expect(await asked).toMatchObject({ name: 'AdoTimeoutError', message: 'Azure DevOps POST wit/wiql timed out: no answer within 5 seconds' });
    });

    it('is abandoned when the caller’s signal aborts, without being called a timeout', async () => {
      const { signals, fetchImpl } = stalled(true);
      const job = new AbortController();

      const asked = client(fetchImpl).get('projects', { signal: job.signal }).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(1_000);
      job.abort(new Error('The job was cancelled.'));

      const error = await asked;
      expect(error).not.toBeInstanceOf(AdoTimeoutError);
      expect(error).toMatchObject({ message: 'The job was cancelled.' });
      expect(signals[0]!.aborted).toBe(true);
      // Nothing is sent for a caller that has already given up.
      await expect(client(fetchImpl).get('projects', { signal: job.signal })).rejects.toThrow('The job was cancelled.');
      expect(signals).toHaveLength(1);
    });

    it("stops waiting to retry a throttled request when the caller's signal, or the client's own, aborts", async () => {
      const throttled = (async () => new Response('{}', { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '30' } })) as typeof fetch;
      const waits: number[] = [];
      // A wait for the retry that would last until the test ends.
      const sleep = (ms: number) => (waits.push(ms), new Promise<void>(() => undefined));
      const made = (signal?: AbortSignal) => new AdoClient({ organizationUrl: 'https://dev.azure.com/example', credential: () => ({ kind: 'pat', token: 'test-pat' }), fetch: throttled, sleep, signal });

      const job = new AbortController();
      const asked = made().get('projects', { signal: job.signal }).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(0);
      expect(waits).toEqual([30_000]);
      job.abort(new Error('The job was cancelled.'));
      expect(await asked).toMatchObject({ message: 'The job was cancelled.' });

      const deadline = new AbortController();
      const checked = made(deadline.signal).get('projects').catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(0);
      deadline.abort(new Error('Azure DevOps did not answer in time'));
      expect(await checked).toMatchObject({ message: 'Azure DevOps did not answer in time' });
      // Nothing more is sent for a client whose signal has aborted.
      await expect(made(deadline.signal).get('projects')).rejects.toThrow('Azure DevOps did not answer in time');
    });

    it('gives each attempt its own time limit, and clears it once the answer is read', async () => {
      let calls = 0;
      const fetchImpl = (async () => {
        calls += 1;
        return calls === 1 ? new Response('{}', { status: 503, headers: { 'content-type': 'application/json' } }) : new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } });
      }) as typeof fetch;

      await expect(client(fetchImpl, 1_000).get('projects')).resolves.toEqual({ ok: true });
      expect(calls).toBe(2);
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});

describe('AdoClient.download', () => {
  const fileClient = (answer: () => Response) => {
    const asked: { url: string; headers: Record<string, string> }[] = [];
    const client = new AdoClient({
      organizationUrl: 'https://dev.azure.com/example',
      credential: () => ({ kind: 'pat', token: 'test-pat' }),
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        asked.push({ url: String(input), headers: init!.headers as Record<string, string> });
        return answer();
      }) as typeof fetch,
    });
    return { client, asked };
  };

  it('reads a file on the organization as bytes, with the credential, by its address or by an API path', async () => {
    const { client, asked } = fileClient(() => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } }));

    const file = await client.download('https://dev.azure.com/example/c9ba/_apis/wit/attachments/abc?fileName=a.png', { maxBytes: 10 });
    await client.download('git/repositories/r/items', { project: 'Contoso Labs', query: { path: '/.attachments/a.png' }, maxBytes: 10 });

    expect([...file.bytes]).toEqual([1, 2, 3]);
    expect(file.contentType).toBe('image/png');
    expect(asked[0]!.url).toBe('https://dev.azure.com/example/c9ba/_apis/wit/attachments/abc?fileName=a.png');
    expect(asked[0]!.headers.authorization).toMatch(/^Basic /);
    expect(asked[0]!.headers.accept).toBe('*/*');
    expect(asked[1]!.url).toBe('https://dev.azure.com/example/Contoso%20Labs/_apis/git/repositories/r/items?path=%2F.attachments%2Fa.png');
  });

  it('sends nothing to an address that is not on the organization', async () => {
    const { client, asked } = fileClient(() => new Response('x'));

    await expect(client.download('https://evil.example/example/_apis/wit/attachments/abc', { maxBytes: 10 })).rejects.toBeInstanceOf(AdoForeignAddressError);
    expect(asked).toEqual([]);
  });

  it('refuses a file larger than it will take, whether its length is given or not', async () => {
    const declared = fileClient(() => new Response(new Uint8Array(20), { headers: { 'content-length': '20' } }));
    await expect(declared.client.download('wit/attachments/abc', { maxBytes: 10 })).rejects.toBeInstanceOf(AdoFileTooLargeError);

    const streamed = fileClient(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(6));
              controller.enqueue(new Uint8Array(6));
              controller.close();
            },
          }),
        ),
    );
    await expect(streamed.client.download('wit/attachments/abc', { maxBytes: 10 })).rejects.toMatchObject({ name: 'AdoFileTooLargeError', maxBytes: 10 });
    const empty = fileClient(() => new Response(null, { status: 200 }));
    expect((await empty.client.download('wit/attachments/abc', { maxBytes: 10 })).bytes).toHaveLength(0);
  });

  it('reads a sign-in page as a refused credential, and an error as an error', async () => {
    const signIn = fileClient(() => new Response('<html>', { status: 203, headers: { 'content-type': 'text/html' } }));
    await expect(signIn.client.download('wit/attachments/abc', { maxBytes: 10 })).rejects.toMatchObject({ name: 'AdoHttpError', status: 401 });

    const missing = fileClient(() => new Response('{"message":"gone"}', { status: 404, headers: { 'content-type': 'application/json' } }));
    await expect(missing.client.download('wit/attachments/abc', { maxBytes: 10 })).rejects.toBeInstanceOf(AdoHttpError);
  });

  it('sends bytes, and text of a type other than JSON, as they are', async () => {
    const sent: unknown[] = [];
    const client = new AdoClient({
      organizationUrl: 'https://dev.azure.com/example',
      credential: () => ({ kind: 'pat', token: 'test-pat' }),
      fetch: (async (_input: string | URL | Request, init?: RequestInit) => {
        sent.push(init!.body);
        return new Response('{}', { headers: { 'content-type': 'application/json' } });
      }) as typeof fetch,
    });
    const bytes = new Uint8Array([1, 2]);

    await client.post('wit/attachments', { body: bytes, contentType: 'application/octet-stream' });
    await client.post('wiki/x', { body: 'abc', contentType: 'application/octet-stream' });
    await client.post('wit/x', { body: 'abc' });

    expect(sent).toEqual([bytes, 'abc', '"abc"']);
  });
});
