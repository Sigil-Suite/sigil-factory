// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * A thin HTTP client for the Azure DevOps REST API. It knows about authentication,
 * URLs, throttling and error shapes, and nothing about work items or repos.
 */
import { onOrganization } from './addresses.js';

export type AdoCredential =
  /** A personal access token, sent as HTTP Basic with an empty user name. */
  | { kind: 'pat'; token: string }
  /** A Microsoft Entra access token, for a service principal or managed identity. */
  | { kind: 'bearer'; token: string };

export interface AdoClientOptions {
  /** For example `https://dev.azure.com/my-org`. */
  organizationUrl: string;
  /** Called for every request, so a rotated credential is picked up without a restart. */
  credential: () => Promise<AdoCredential> | AdoCredential;
  fetch?: typeof fetch;
  /** How many times a throttled or unavailable request is retried. Defaults to 2. */
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
  /**
   * How long one request may take, answer included, in milliseconds, before it is given up
   * as timed out. Each retry has its own. Defaults to `DEFAULT_REQUEST_TIMEOUT_MS`.
   */
  timeoutMs?: number;
  /** A signal for every request the client makes, such as a check's deadline: when it aborts, the request, or the wait to retry it, is abandoned. */
  signal?: AbortSignal;
}

export interface AdoRequestOptions {
  /** Project name or ID. Omit for organization-level endpoints. */
  project?: string;
  query?: Record<string, string | number | undefined>;
  /** Sent as JSON, unless it is bytes, or text with a `contentType` of its own that is not JSON, which go as they are (an attachment's content). */
  body?: unknown;
  /** Defaults to `application/json`. Work item updates use `application/json-patch+json`. */
  contentType?: string;
  /** The caller's own signal, such as its job's: when it aborts, the request is abandoned. The time limit applies as well. */
  signal?: AbortSignal;
}

/** One request to Azure DevOps that stalls must not hold up a poll, a lock or a worker slot for good. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

/** A request that did not answer in time. It is not retried: the next poll, or the next attempt of the job, asks again. */
export class AdoTimeoutError extends Error {
  constructor(
    readonly method: string,
    readonly path: string,
    readonly timeoutMs: number,
  ) {
    super(`Azure DevOps ${method} ${path} timed out: no answer within ${Math.round(timeoutMs / 1_000)} seconds`);
    this.name = 'AdoTimeoutError';
  }
}

export class AdoHttpError extends Error {
  constructor(
    readonly status: number,
    readonly method: string,
    readonly path: string,
    detail: string,
    /** Azure DevOps' own error type, e.g. `WorkItemUnauthorizedAccessException`. */
    readonly typeKey: string | null = null,
  ) {
    super(`Azure DevOps ${method} ${path} failed with ${status}: ${detail}`);
    this.name = 'AdoHttpError';
  }
}

/** A file read with `download` that was larger than the caller would take. Nothing more of it is read. */
export class AdoFileTooLargeError extends Error {
  constructor(
    readonly path: string,
    readonly maxBytes: number,
  ) {
    super(`Azure DevOps GET ${path} is larger than ${maxBytes} bytes`);
    this.name = 'AdoFileTooLargeError';
  }
}

/** An address `download` will not send the credential to: not on the organization itself. */
export class AdoForeignAddressError extends Error {
  constructor(readonly address: string) {
    super(`${address} is not an address of the Azure DevOps organization, so it was not fetched with its credential`);
    this.name = 'AdoForeignAddressError';
  }
}

/** A file Azure DevOps keeps, as `download` read it. */
export interface AdoFile {
  bytes: Buffer;
  /** As the answer gave it, such as `image/png`; empty when it gave none. */
  contentType: string;
}

const RETRYABLE_STATUSES = new Set([429, 503]);
const DEFAULT_RETRY_DELAY_MS = 2_000;
const MAX_RETRY_DELAY_MS = 30_000;
const MAX_ERROR_DETAIL_LENGTH = 500;

export class AdoClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly maxRetries: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;

  constructor(private readonly options: AdoClientOptions) {
    this.baseUrl = options.organizationUrl.replace(/\/+$/, '');
    this.fetchImpl = options.fetch ?? fetch;
    this.maxRetries = options.maxRetries ?? 2;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  /** The organization's address, without a slash at its end: `https://dev.azure.com/my-org`. */
  get organizationUrl(): string {
    return this.baseUrl;
  }

  get<T>(path: string, options: Omit<AdoRequestOptions, 'body' | 'contentType'> = {}): Promise<T> {
    return this.request<T>('GET', path, options);
  }

  post<T>(path: string, options: AdoRequestOptions = {}): Promise<T> {
    return this.request<T>('POST', path, options);
  }

  patch<T>(path: string, options: AdoRequestOptions = {}): Promise<T> {
    return this.request<T>('PATCH', path, options);
  }

  /** `path` is everything after `_apis/`, for example `wit/workitems/42`. */
  request<T>(method: string, path: string, options: AdoRequestOptions = {}): Promise<T> {
    return this.exchange<T>(method, path, this.buildUrl(path, options), 'application/json', options, async (response, credential, signal) => {
      const text = await whileNotAborted(response.text(), signal);
      const answer = readAnswer(response.status, response.headers.get('content-type') ?? '', text);
      if (answer === 'refused') {
        throw new AdoHttpError(401, method, path, credential.kind === 'bearer' ? BEARER_REFUSED : 'the credential was not accepted (received a sign-in page instead of JSON)');
      }
      return (answer === 'empty' ? undefined : JSON.parse(text)) as T;
    });
  }

  /**
   * A file Azure DevOps keeps, read as bytes, such as a work item's attachment. `target` is an
   * API path, as `request` takes, or an address on the organization itself, such as an
   * attachment relation's `url`. An address anywhere else is refused before anything is sent
   * (`AdoForeignAddressError`): the credential goes to the organization only. A file larger
   * than `maxBytes` is refused (`AdoFileTooLargeError`) once that many bytes have come, and the
   * rest is not read. A 203, which is how Azure DevOps answers a rejected credential, is a 401.
   */
  download(target: string, options: Omit<AdoRequestOptions, 'body' | 'contentType'> & { maxBytes: number }): Promise<AdoFile> {
    const absolute = /^https?:[/][/]/i.test(target);
    if (absolute && !onOrganization(target, this.baseUrl)) {
      return Promise.reject(new AdoForeignAddressError(target));
    }
    const url = absolute ? target : this.buildUrl(target, options);
    const shown = absolute ? new URL(target).pathname : target;
    return this.exchange<AdoFile>('GET', shown, url, '*/*', options, async (response, credential, signal) => {
      if (response.status === 203) {
        throw new AdoHttpError(401, 'GET', shown, credential.kind === 'bearer' ? BEARER_REFUSED : 'the credential was not accepted (received a sign-in page instead of the file)');
      }
      return { bytes: await whileNotAborted(readCapped(response, options.maxBytes, shown), signal), contentType: response.headers.get('content-type') ?? '' };
    });
  }

  /**
   * One request, with the credential, the time limit and the retries of a throttled or
   * unavailable answer; `read` turns a successful answer, other than a 204, into the result.
   */
  private async exchange<T>(
    method: string,
    path: string,
    url: string,
    accept: string,
    options: AdoRequestOptions,
    read: (response: Response, credential: AdoCredential, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    // The caller's signal and the client's own, either of which abandons the request.
    const given = [options.signal, this.options.signal].filter((one): one is AbortSignal => one !== undefined);
    const caller = given.length > 1 ? AbortSignal.any(given) : given[0];
    for (let attempt = 0; ; attempt += 1) {
      caller?.throwIfAborted();
      const credential = await this.options.credential();
      const headers: Record<string, string> = {
        accept,
        authorization: authorizationHeader(credential),
      };
      if (options.body !== undefined) {
        headers['content-type'] = options.contentType ?? 'application/json';
      }
      // Each attempt has its own time limit, which covers reading the answer too.
      const timeout = new AbortController();
      const timer = setTimeout(() => timeout.abort(), this.timeoutMs);
      const signal = caller ? AbortSignal.any([timeout.signal, caller]) : timeout.signal;
      let retryDelay: number;
      try {
        const response = await whileNotAborted(
          this.fetchImpl(url, {
            method,
            headers,
            body: options.body === undefined ? undefined : sentAsIs(options) ? (options.body as Uint8Array<ArrayBuffer> | string) : JSON.stringify(options.body),
            signal,
          }),
          signal,
        );

        if (RETRYABLE_STATUSES.has(response.status) && attempt < this.maxRetries) {
          retryDelay = retryDelayMs(response.headers.get('retry-after'));
        } else if (!response.ok) {
          const error = await whileNotAborted(toError(response, method, path), signal);
          throw error.status === 401 && credential.kind === 'bearer' ? new AdoHttpError(401, method, path, BEARER_REFUSED, error.typeKey) : error;
        } else if (response.status === 204) {
          // A delete answers 204 with no body: that is success, with nothing to read. Seen on the live service.
          return undefined as T;
        } else {
          return await read(response, credential, signal);
        }
      } catch (error) {
        // Our own time limit, not the caller's cancel: said plainly, so the log and the job say what happened.
        if (timeout.signal.aborted && !caller?.aborted) {
          throw new AdoTimeoutError(method, path, this.timeoutMs);
        }
        throw error;
      } finally {
        clearTimeout(timer);
      }
      // Throttled or unavailable: wait as the answer asked, then try again, unless the caller gives up first.
      await (caller ? whileNotAborted(this.sleep(retryDelay), caller) : this.sleep(retryDelay));
    }
  }

  private buildUrl(path: string, options: AdoRequestOptions): string {
    const project = options.project ? `/${encodeURIComponent(options.project)}` : '';
    const url = new URL(`${this.baseUrl}${project}/_apis/${path.replace(/^\/+/, '')}`);
    for (const [name, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) {
        url.searchParams.set(name, String(value));
      }
    }
    return url.toString();
  }
}

/** Whether a body goes as it is: bytes, or text whose content type is not JSON. */
function sentAsIs(options: AdoRequestOptions): boolean {
  return options.body instanceof Uint8Array || (typeof options.body === 'string' && options.contentType !== undefined && !options.contentType.includes('json'));
}

/** The answer's body, refused once it passes `maxBytes`. */
async function readCapped(response: Response, maxBytes: number, path: string): Promise<Buffer> {
  const declared = Number(response.headers.get('content-length') ?? Number.NaN);
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new AdoFileTooLargeError(path, maxBytes);
  }
  if (!response.body) {
    return Buffer.alloc(0);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      return Buffer.concat(chunks, size);
    }
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new AdoFileTooLargeError(path, maxBytes);
    }
    chunks.push(Buffer.from(value));
  }
}

/**
 * What a successful answer (2xx, other than a 204) holds, by its status, its content type and its body:
 * - `refused`: a rejected credential. Azure DevOps answers it with the HTML sign-in page, as a
 *   203 or a 200. Every 203 is read that way, whatever it carries, and so is any body that is not JSON.
 * - `empty`: no body at all. The request succeeded and there is nothing to read: deleting a
 *   comment in a pull request's thread answers 200 with an empty body. Seen on the live service.
 * - `json`: a body to parse.
 */
export function readAnswer(status: number, contentType: string, body: string): 'refused' | 'empty' | 'json' {
  if (status === 203) {
    return 'refused';
  }
  if (body.trim() === '') {
    return 'empty';
  }
  return contentType.includes('json') ? 'json' : 'refused';
}

/**
 * What a 401 means when the request carried an Entra token. The factory only sends one
 * that Entra issued and that has not run out, so the token itself is good: Azure DevOps
 * does not know the app.
 */
export const BEARER_REFUSED =
  'Microsoft Entra issued a token for the service principal, but Azure DevOps did not accept it. The app has most likely not been added to the organization (Organization settings, Users, with Basic access), or the organization is connected to a different Microsoft Entra directory than the app\'s tenant';

/** The value of the `Authorization` header for a credential: HTTP Basic for a personal access token, Bearer for an Entra token. */
export function authorizationHeader(credential: AdoCredential): string {
  if (credential.kind === 'pat') {
    return `Basic ${Buffer.from(`:${credential.token}`).toString('base64')}`;
  }
  return `Bearer ${credential.token}`;
}

/**
 * `work`, or a rejection as soon as `signal` aborts if that comes first: a `fetch` that does
 * not watch its signal cannot hold a request past its time limit either.
 */
function whileNotAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    work.catch(() => undefined);
    return Promise.reject(signal.reason as Error);
  }
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason as Error);
    signal.addEventListener('abort', abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/** `Retry-After` is in seconds; anything unreadable falls back to a short default. */
function retryDelayMs(retryAfter: string | null): number {
  const seconds = retryAfter === null ? Number.NaN : Number(retryAfter);
  if (!Number.isFinite(seconds) || seconds < 0) {
    return DEFAULT_RETRY_DELAY_MS;
  }
  return Math.min(seconds * 1_000, MAX_RETRY_DELAY_MS);
}

async function toError(response: Response, method: string, path: string): Promise<AdoHttpError> {
  const text = await response.text().catch(() => '');
  let detail = text.slice(0, MAX_ERROR_DETAIL_LENGTH) || response.statusText;
  let typeKey: string | null = null;
  try {
    const parsed = JSON.parse(text) as { message?: unknown; typeKey?: unknown };
    if (typeof parsed.message === 'string') {
      detail = parsed.message;
    }
    if (typeof parsed.typeKey === 'string') {
      typeKey = parsed.typeKey;
    }
  } catch {
    // Not JSON; keep the start of the body as the detail.
  }
  return new AdoHttpError(response.status, method, path, detail, typeKey);
}
