// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ClaudeCredentialKind } from '@sigil-factory/shared';
import { CredentialUnreadableError, type CredentialStore } from '../credentials/store.js';
import type { Db } from '../db/client.js';
import { OperationalState } from '../db/operational-state.js';
import { SettingsRepository } from '../db/settings.js';
import type { Logger } from '../logger.js';
import { claudeCredentialFrom, MissingClaudeCredentialError, type ClaudeCredential } from './environment.js';
import { modelEntries, nextRefreshAt, offeredIds, parseModelList, parseRefreshRecord, REFRESH_SAID, tooSoonMessage, type RefreshRecord, type StoredModelList } from './model-list.js';
import { ModelListError, type ModelSource } from './model-source.js';
import { testClaudeCredential } from './probe.js';
import type { QueryFunction } from './runner.js';

/** The keys the list and the last refresh are kept under in the operational state. */
export const MODEL_LIST_KEY = 'claude-models/list';
export const MODEL_REFRESH_KEY = 'claude-models/last-refresh';

/** What asked for a refresh. Only a change of the Claude credential may refresh within 10 minutes of the last. */
export type RefreshReason = 'start-up' | 'daily' | 'asked' | 'credential';

/** What a request for a refresh came to: it ran and ended as `record` says, or it did not run, for `why`. */
export type RefreshResult = { ran: true; record: RefreshRecord; list: StoredModelList | null } | { ran: false; why: string };

/** Why nothing is refreshed where the service was put together without a way to ask Claude. */
export const NO_SOURCE = 'This service was started without a way to ask Claude for its models, so the list cannot be refreshed here.';

export interface ClaudeModelsDependencies {
  db: Db;
  /** Null while no master key is available. */
  credentials: Pick<CredentialStore, 'get'> | null;
  /** How to ask Claude for its list. Without one nothing is asked and the stored list stays as it is. */
  source?: ModelSource;
  /** Runs the credential's one-turn test; the agent SDK's own without one. Tests give a scripted stream. */
  query?: QueryFunction;
  env?: Record<string, string | undefined>;
  logger?: Pick<Logger, 'info' | 'warn'>;
  now?: () => number;
}

/**
 * The list of models Claude offers the factory's credential, and its refresh. A refresh tests
 * the credential jobs use with one short turn first (`testClaudeCredential`, on the cheapest
 * model the stored list offers), and only once it has passed asks Claude for its list with the
 * same credential: Claude answers a bad credential with a list of its own and no error, so a
 * list fetched with one that did not pass is never stored. Whatever happens, the stored list
 * changes only to a new list that was fetched, and the refresh's outcome is recorded.
 *
 * A refresh runs at most once every 10 minutes, except when the Claude credential changes,
 * and never two at once: one asked for during a run gets that run, and a credential change
 * during a run is followed by another run.
 */
export class ClaudeModels {
  private readonly state: OperationalState;
  private readonly settings: SettingsRepository;
  private readonly now: () => number;
  private running: Promise<RefreshResult> | null = null;
  /** The last refresh asked for, so that `idle` can wait for every one. */
  private latest: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: ClaudeModelsDependencies) {
    this.now = deps.now ?? Date.now;
    this.state = new OperationalState(deps.db, this.now);
    this.settings = new SettingsRepository(deps.db, this.now);
  }

  /** The list last fetched, or null before the first time. */
  async stored(): Promise<StoredModelList | null> {
    return parseModelList(await this.state.get(MODEL_LIST_KEY));
  }

  /** How the last refresh ended, or null before the first. */
  async lastRefresh(): Promise<RefreshRecord | null> {
    return parseRefreshRecord(await this.state.get(MODEL_REFRESH_KEY));
  }

  /** Refreshes the list, unless it was refreshed in the last 10 minutes and the credential has not changed. */
  refresh(reason: RefreshReason): Promise<RefreshResult> {
    let asked: Promise<RefreshResult>;
    if (this.running && reason === 'credential') {
      // The run under way may have read the credential before it changed: another follows it.
      asked = this.running.then(() => this.refresh('credential'));
    } else {
      this.running ??= this.run(reason).finally(() => {
        this.running = null;
      });
      asked = this.running;
    }
    this.latest = asked;
    return asked;
  }

  /** Resolves once no refresh is under way or waiting. */
  async idle(): Promise<void> {
    let seen: Promise<unknown>;
    do {
      seen = this.latest;
      await seen.catch(() => undefined);
    } while (seen !== this.latest);
  }

  private async run(reason: RefreshReason): Promise<RefreshResult> {
    const { source, credentials, logger } = this.deps;
    if (!source) {
      return { ran: false, why: NO_SOURCE };
    }
    const next = nextRefreshAt(await this.lastRefresh(), this.now());
    if (reason !== 'credential' && next !== null) {
      return { ran: false, why: tooSoonMessage(next, this.now()) };
    }
    const result = await this.attempt(source, credentials);
    await this.state.put(MODEL_REFRESH_KEY, JSON.stringify(result.record));
    logger?.info({ reason, outcome: result.record.outcome, kind: result.record.credentialKind }, 'refreshed the list of Claude models');
    return { ran: true, ...result };
  }

  private async attempt(source: ModelSource, credentials: Pick<CredentialStore, 'get'> | null): Promise<{ record: RefreshRecord; list: StoredModelList | null }> {
    const stored = await this.stored();
    const ended = (outcome: RefreshRecord['outcome'], message: string, kind: ClaudeCredentialKind | null) => ({ record: { at: this.now(), outcome, message, credentialKind: kind }, list: stored });
    if (!credentials) {
      return ended('no-credential', REFRESH_SAID.noCredential('The credential store is locked: the server has no master key.'), null);
    }
    let credential: ClaudeCredential;
    try {
      credential = await claudeCredentialFrom(credentials, await this.settings.getClaudeChoice());
    } catch (error) {
      if (error instanceof MissingClaudeCredentialError) {
        return ended('no-credential', REFRESH_SAID.noCredential(error.message), null);
      }
      if (error instanceof CredentialUnreadableError) {
        return ended('no-credential', REFRESH_SAID.noCredential('The Claude credential was stored with a different master key and cannot be read'), null);
      }
      throw error;
    }
    const kind = credential.kind;
    const tested = await testClaudeCredential(credential, { models: stored?.models ?? null, query: this.deps.query, env: this.deps.env });
    if (!tested.ok) {
      return ended('refused', REFRESH_SAID.refused(kind, tested.message), kind);
    }
    let models;
    try {
      models = modelEntries(await source(credential));
    } catch (error) {
      // The SDK's own words can echo the environment; only the factory's own are repeated.
      const why = error instanceof ModelListError ? error.message.charAt(0).toLowerCase() + error.message.slice(1) : 'its list of models could not be read';
      this.deps.logger?.warn({ kind, why }, 'could not read the list of Claude models');
      return ended('failed', REFRESH_SAID.failed(kind, why), kind);
    }
    if (models.length === 0) {
      return ended('failed', REFRESH_SAID.failed(kind, 'Claude listed no models'), kind);
    }
    const list: StoredModelList = { fetchedAt: this.now(), credentialKind: kind, models };
    await this.state.put(MODEL_LIST_KEY, JSON.stringify(list));
    return { record: { at: list.fetchedAt, outcome: 'fetched', message: REFRESH_SAID.fetched(kind, offeredIds(models).length), credentialKind: kind }, list };
  }
}

export interface ModelRefreshScheduleOptions {
  /** How long after start-up the first refresh is. */
  firstDelayMs?: number;
  /** How often after that. */
  intervalMs?: number;
  /** Replaceable for tests: runs `task` once after `ms`, or every `ms`, and returns how to cancel it. */
  later?: (task: () => void, ms: number) => () => void;
  every?: (task: () => void, ms: number) => () => void;
}

/**
 * Refreshes the list shortly after start-up and then once a day, for as long as the service
 * runs, as the retention policy is applied. It belongs to the service, not to the factory: the
 * list is wanted whether or not the factory has what it needs to start. A refresh that fails
 * is recorded, logged and never thrown. Stopping clears the timers.
 */
export function scheduleModelRefresh(models: Pick<ClaudeModels, 'refresh'>, logger: Pick<Logger, 'warn'>, options: ModelRefreshScheduleOptions = {}): { stop(): void } {
  const later =
    options.later ??
    ((task, ms) => {
      const timer = setTimeout(task, ms);
      timer.unref();
      return () => clearTimeout(timer);
    });
  const every =
    options.every ??
    ((task, ms) => {
      const timer = setInterval(task, ms);
      timer.unref();
      return () => clearInterval(timer);
    });
  const run = (reason: RefreshReason) => () => void models.refresh(reason).catch((error: unknown) => logger.warn({ err: error }, 'could not refresh the list of Claude models'));
  const cancelFirst = later(run('start-up'), options.firstDelayMs ?? 10_000);
  const cancelDaily = every(run('daily'), options.intervalMs ?? 24 * 60 * 60_000);
  // A refresh under way is not waited for: it changes nothing until its answer is in, and the process can go without it.
  return {
    stop: () => {
      cancelFirst();
      cancelDaily();
    },
  };
}
