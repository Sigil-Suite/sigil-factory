// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ReaderAccessView } from '@sigil-factory/shared';
import { AdoAccess, newPermissionSearch } from '../ado/access.js';
import { AdoClient, type AdoCredential } from '../ado/client.js';
import { EntraTokens } from '../ado/entra.js';
import { readerCredentialFrom } from '../ado/reader-credential.js';
import type { AccessGateway, PermissionSearch } from '../orchestrator/ports.js';
import { checkFailed, judgeServicePrincipal, judgeToken, ownerName, readerAccessLog, type ReaderAccess } from './reader-access.js';
import { readerShown } from './reader.js';
import { CREDENTIAL_NAMES, type CredentialInfo, type CredentialStore } from './store.js';

/**
 * The check of the reader credential's access, at the edge: it reads the reader, asks Azure
 * DevOps through `AdoAccess`, and leaves the decision to `reader-access.ts`. It runs when a
 * reader is stored and when the service starts, and says what it found in the log; it never
 * refuses a reader, and never logs or answers a secret.
 */

export interface ReaderCheckDependencies {
  store: Pick<CredentialStore, 'get' | 'info'>;
  organizationUrl: () => Promise<string | null>;
  /** How Azure DevOps is asked, with a credential; through `AdoAccess` over the real client without it. */
  gateway?: (credential: AdoCredential, organizationUrl: string) => AccessGateway;
  fetch?: typeof fetch;
  /** The reader service principal's Entra tokens, apart from the factory's own. */
  tokens?: Pick<EntraTokens, 'token'>;
  now?: () => number;
  /** How long the whole check may take; `CHECK_DEADLINE_MS` without it. */
  deadlineMs?: number;
}

/**
 * The whole check may take this long, however many projects a service principal can see: it is
 * asked while someone waits for Store or Test on the Credentials screen.
 */
export const CHECK_DEADLINE_MS = 15_000;

/** A check that could not tell is tried again when the screen next looks, once this long has passed. */
export const RECHECK_UNKNOWN_MS = 60_000;

const TIMED_OUT = 'Azure DevOps did not answer in time, and the check was stopped';

/** What the check has got to, for an answer at the deadline: whom it found, and a service principal's search. */
interface Progress {
  owner: string | null;
  search: PermissionSearch;
}

/**
 * The answer when the check stops before it is done: a service principal found to write can
 * write, whatever was left; otherwise it could not tell, and says how much was left.
 */
function cutShort(progress: Progress, reason: string, at: number): ReaderAccess {
  const { owner, search } = progress;
  if (search.found.length > 0) {
    return judgeServicePrincipal(owner, search.found, at);
  }
  const left = search.projects === null ? '' : ` with ${search.projects - search.checked} of ${search.projects} projects not looked at`;
  return checkFailed(owner, `${reason.replace(/\.$/, '')}${left}`, at);
}

/**
 * What the check found for the stored reader; null when none is stored. At its deadline it
 * stops the requests still waiting and answers with what it found by then.
 */
export async function checkReaderAccess(deps: ReaderCheckDependencies): Promise<ReaderAccess | null> {
  const now = deps.now ?? Date.now;
  const deadline = new AbortController();
  const found: Progress = { owner: null, search: newPermissionSearch() };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<ReaderAccess>((resolve) => {
    timer = setTimeout(() => {
      deadline.abort(new Error(TIMED_OUT));
      resolve(cutShort(found, TIMED_OUT, now()));
    }, deps.deadlineMs ?? CHECK_DEADLINE_MS);
  });
  // Every request of the check is abandoned at the deadline, as well as at its own time limit, and so is a wait to retry one.
  const fetchImpl = deps.fetch ?? fetch;
  const withDeadline = ((input: string | URL | Request, init?: RequestInit) =>
    fetchImpl(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, deadline.signal]) : deadline.signal })) as typeof fetch;
  try {
    return await Promise.race([check({ ...deps, fetch: withDeadline }, found, now, deadline.signal), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

async function check(deps: ReaderCheckDependencies, found: Progress, now: () => number, signal: AbortSignal): Promise<ReaderAccess | null> {
  // Everything is inside: a store or settings that cannot be read (the database busy with the
  // admin command's write) is a check that could not tell, never a rejection nobody handles.
  try {
    const info = await deps.store.info(CREDENTIAL_NAMES.azureDevOpsReader);
    if (!info) {
      return null;
    }
    const organizationUrl = await deps.organizationUrl();
    if (!organizationUrl) {
      return checkFailed(null, 'no Azure DevOps organization URL is set', now());
    }
    const credential = await readerCredentialFrom(deps.store, { tokens: deps.tokens ?? new EntraTokens({ fetch: deps.fetch }) })();
    if (!credential) {
      return null;
    }
    const gateway = deps.gateway?.(credential, organizationUrl) ?? new AdoAccess(new AdoClient({ organizationUrl, credential: () => credential, fetch: deps.fetch, signal }));
    found.owner = ownerName(await gateway.whoAmI());
    return credential.kind === 'pat' ? judgeToken(found.owner, await gateway.writeScopes(), now()) : judgeServicePrincipal(found.owner, await gateway.writePermissions(found.search), now(), found.search.unchecked);
  } catch (error) {
    // A write found before the failure still says it can write.
    return cutShort(found, error instanceof Error ? error.message : 'the check failed', now());
  }
}

/** Where the checks say what they found: the service's log, with the fields first, as pino takes them. */
export interface ReaderCheckLogger {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
}

/**
 * The latest check of the stored reader, for the Credentials screen, and the checks that keep
 * it current: one at start-up, one when a reader is stored, and one when the screen finds the
 * stored reader changed since (stored with the admin command, which runs in a process of its
 * own). Each says in the log what it found.
 */
export class ReaderAccessMonitor {
  private last: { updatedAt: number; organizationUrl: string | null; access: ReaderAccess } | null = null;
  private running: Promise<ReaderAccess | null> | null = null;
  /** The last check that could not read the store, which has no stored reader to be kept against. */
  private failed: ReaderAccess | null = null;

  constructor(private readonly deps: ReaderCheckDependencies & { logger: ReaderCheckLogger }) {}

  /** Checks the stored reader now, logs what was found, and keeps it. `why` is said in the log: `start-up`, `stored`, `changed`, `asked`. */
  check(why: string): Promise<ReaderAccess | null> {
    const done = this.run(why);
    this.running = done;
    return done.finally(() => {
      if (this.running === done) {
        this.running = null;
      }
    });
  }

  /**
   * What may be shown of the check of the stored reader: the last result for it as stored and
   * for the organization URL now set, or `checking` while one runs, when one is started because
   * the reader or the URL has changed since the last check, or because that check could not
   * tell and `RECHECK_UNKNOWN_MS` has passed.
   */
  view(info: Pick<CredentialInfo, 'updatedAt'>, organizationUrl: string | null): ReaderAccessView {
    if (this.last?.updatedAt === info.updatedAt && this.last.organizationUrl === organizationUrl && !this.stale(this.last.access)) {
      return { ...this.last.access };
    }
    // A check that could not even read the store is shown, and left alone, for as long as any that could not tell.
    if (this.failed && !this.stale(this.failed)) {
      return { ...this.failed };
    }
    if (!this.running) {
      // Nobody waits for this check, so whatever it throws is logged here, never left unhandled.
      this.check('changed').catch((error: unknown) => this.couldNotCheck('changed', error));
    }
    return { state: 'checking', owner: null, message: 'Checking whether it can write.', checkedAt: null };
  }

  /** A result that could not tell, a minute on: worth asking again, as whatever stopped it may have passed. */
  private stale(access: ReaderAccess): boolean {
    return access.state === 'unknown' && (this.deps.now ?? Date.now)() - access.checkedAt >= RECHECK_UNKNOWN_MS;
  }

  private couldNotCheck(why: string, error: unknown): ReaderAccess {
    const reason = error instanceof Error ? error.message : 'the check failed';
    this.deps.logger.warn({ credential: CREDENTIAL_NAMES.azureDevOpsReader, why }, `the reader credential could not be checked: ${reason}`);
    this.failed = checkFailed(null, reason, (this.deps.now ?? Date.now)());
    return this.failed;
  }

  private async run(why: string): Promise<ReaderAccess | null> {
    let info: CredentialInfo | null;
    let organizationUrl: string | null;
    try {
      info = await this.deps.store.info(CREDENTIAL_NAMES.azureDevOpsReader);
      organizationUrl = await this.deps.organizationUrl();
    } catch (error) {
      return this.couldNotCheck(why, error);
    }
    this.failed = null;
    // Checked against the URL read here, so the result is kept for that URL alone.
    const access = await checkReaderAccess({ ...this.deps, organizationUrl: async () => organizationUrl });
    const shown = readerShown(info?.details ?? null);
    if (!info || !access || !shown) {
      this.last = null;
      return access;
    }
    this.last = { updatedAt: info.updatedAt, organizationUrl, access };
    const said = readerAccessLog(access, shown.kind);
    this.deps.logger[said.level]({ credential: CREDENTIAL_NAMES.azureDevOpsReader, kind: shown.kind, access: access.state, owner: access.owner, why }, said.message);
    return access;
  }
}
