// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { and, desc, eq, gte, lte, ne, sql } from 'drizzle-orm';
import type { AuditAction } from '@sigil-factory/shared';
import { appendAuditEntry, type AuditExecutor } from '../audit/writer.js';
import type { Db } from './client.js';
import { auditLog, type AuditRow } from './schema.js';

export interface AuditEntry {
  /**
   * The dashboard user who acted, or a name such as `setup` when nobody was signed in.
   * `admin-command` is someone at a terminal on the server (see `rotate-master-key`).
   */
  actor: string;
  /** What was done, as a short stable name from `AUDIT_ACTIONS`: `job.cancel`, `credential.store`, `settings.repo`. */
  action: AuditAction;
  /** What it was done to: a job ID, a credential name, a repo. */
  target?: string;
  /** Anything else worth keeping. Never a secret. */
  detail?: Record<string, unknown>;
}

/** The actor name the factory's own actions are recorded under. */
const FACTORY = 'factory';

export interface AuditFilter {
  /** Matches the actor, the action, the target or the detail. */
  text?: string;
  /** Only what people did, or only what the factory did. */
  who?: 'people' | 'factory';
  /** Unix milliseconds, inclusive. */
  from?: number;
  to?: number;
}

/**
 * The record of what people did through the dashboard, and of what the factory itself did
 * in Azure DevOps. Entries are only ever added, each chained to the one before it by a
 * hash (`audit/chain.ts`): there is deliberately no way here to change or remove one. The one place that removes
 * entries is the retention policy (`retention/runner.ts`), from the old end of the log
 * only, after recording here that it is about to.
 */
export class AuditLog {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Adds an entry to the log. Given a transaction (`within`), the entry is written inside
   * it, and is committed or rolled back with the change it records.
   */
  async record(entry: AuditEntry, within: AuditExecutor = this.db): Promise<void> {
    // Every entry goes through the hash chain; nothing inserts into the table directly.
    await appendAuditEntry(within, { at: this.now(), actor: entry.actor, action: entry.action, target: entry.target, detail: entry.detail });
  }

  /** Newest first. */
  async list(options: AuditFilter & { limit?: number; offset?: number; max?: number } = {}): Promise<{ entries: AuditRow[]; total: number }> {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), options.max ?? 200);
    const text = options.text?.trim();
    const like = text ? `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%` : null;
    const where = and(
      like ? sql`(${auditLog.actor} like ${like} escape '\\' or ${auditLog.action} like ${like} escape '\\' or ${auditLog.target} like ${like} escape '\\' or ${auditLog.detail} like ${like} escape '\\')` : undefined,
      options.who === 'factory' ? eq(auditLog.actor, FACTORY) : options.who === 'people' ? ne(auditLog.actor, FACTORY) : undefined,
      options.from !== undefined ? gte(auditLog.at, options.from) : undefined,
      options.to !== undefined ? lte(auditLog.at, options.to) : undefined,
    );
    const entries = await this.db
      .select()
      .from(auditLog)
      .where(where)
      .orderBy(desc(auditLog.id))
      .limit(limit)
      .offset(Math.max(options.offset ?? 0, 0));
    const [counted] = await this.db.select({ count: sql<number>`count(*)` }).from(auditLog).where(where);
    return { entries, total: Number(counted?.count ?? 0) };
  }
}
