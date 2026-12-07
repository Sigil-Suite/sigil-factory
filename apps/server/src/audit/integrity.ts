// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs/promises';
import path from 'node:path';
import { auditVerificationText, type AuditIntegrityView, type AuditProblem, type AuditVerification } from '@sigil-factory/shared';
import { and, asc, gt, gte, lte, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { auditLog } from '../db/schema.js';
import { messageOf } from '../errors.js';
import type { Logger } from '../logger.js';
import { ChainVerifier, EXPORT_ACTION, EXPORT_FOLDER_ACTION, VERIFY_FAILED_ACTION, type ChainResult } from './chain.js';
import { checkpointText, compareWithDatabase, EXPORT_FILE_ENTRIES, exportedThrough, exportFilesIn, parseCheckpoint, planExport, readExportFile, type Checkpoint, type ExportFileName } from './export-plan.js';
import { exportStatus, failureDetail, failureIsNews, stateAfterExport, stateAfterFailure, verificationOf, type ExportOutcome } from './report.js';
import { AuditStore } from './store.js';
import { appendAuditEntry, FACTORY_ACTOR } from './writer.js';

/** The export folder cannot be used, or the database no longer carries on from what is in it. The message is for a person. */
export class AuditExportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuditExportError';
  }
}

/** A check or an export was stopped part way, because the service is shutting down. */
class Halted extends Error {}

export interface AuditIntegrityOptions {
  db: Db;
  now?: () => number;
  logger?: Pick<Logger, 'info' | 'error'>;
  /** How many entries are read from the database at a time. */
  pageSize?: number;
  /** The most entries one export file holds. */
  fileEntries?: number;
  /** Called between pages, so that whatever else is waiting for the database or the process gets its turn. */
  pause?: () => Promise<void>;
}

interface RunOptions {
  signal?: AbortSignal;
}

/**
 * Tamper evidence for the audit log: checks the hash chain, exports the log to a folder
 * on other storage, and checks the database against what was exported.
 *
 * - A check reads the log a page at a time, outside any transaction, with a pause between
 *   pages, so a long log holds neither the database nor the process.
 * - An export only ever adds files, and only ever carries on from the last file it wrote.
 * - Neither stands in the way of the audit log itself: a failed check or export is
 *   recorded, logged and shown, and entries go on being written.
 */
export class AuditIntegrity {
  private readonly db: Db;
  private readonly now: () => number;
  private readonly store: AuditStore;
  private readonly pageSize: number;
  private readonly fileEntries: number;
  private readonly pause: () => Promise<void>;
  private checking: Promise<AuditVerification> | null = null;

  constructor(private readonly options: AuditIntegrityOptions) {
    this.db = options.db;
    this.now = options.now ?? Date.now;
    this.store = new AuditStore(this.db, this.now);
    this.pageSize = Math.max(1, options.pageSize ?? 1000);
    this.fileEntries = Math.max(1, options.fileEntries ?? EXPORT_FILE_ENTRIES);
    this.pause = options.pause ?? (() => new Promise((resolve) => setImmediate(resolve)));
  }

  /** The last check and how the export is doing, as stored. Checks nothing. */
  async status(): Promise<AuditIntegrityView> {
    const folder = await this.store.exportFolder();
    return { verification: await this.store.verification(), export: exportStatus(folder, folder === null ? null : await this.store.exportState(folder)) };
  }

  /**
   * Checks the chain now and, when an export folder is set, the database against the
   * export. The result is stored for the dashboard. A failure is logged as an error, and
   * recorded in the audit log the first time it is found. A call made while a check is
   * under way waits for that check and returns its result.
   */
  verify(options: RunOptions = {}): Promise<AuditVerification> {
    this.checking ??= this.check(null, options).finally(() => {
      this.checking = null;
    });
    return this.checking;
  }

  /** The same check against a folder the caller names, such as a copy of the export kept elsewhere. Throws when that folder cannot be read. */
  verifyAgainst(folder: string): Promise<AuditVerification> {
    return this.check(path.resolve(folder), {});
  }

  private async check(named: string | null, options: RunOptions): Promise<AuditVerification> {
    const folder = named ?? (await this.store.exportFolder());
    let result: AuditVerification;
    // The retention policy may remove the oldest entries while a check reads the log, which looks
    // like missing entries. A problem found while the start of the log moved is checked again.
    for (let attempt = 0; ; attempt += 1) {
      const firstBefore = await this.firstId();
      const chain = await this.verifyChain(options);
      let against: AuditVerification['against'] = null;
      let problem: AuditProblem | null = null;
      if (chain.ok && folder !== null) {
        try {
          ({ against, problem } = await this.compareWithExport(folder, chain, options));
        } catch (error) {
          if (named !== null || error instanceof Halted) {
            throw error;
          }
          // The folder that is set cannot be read. The check of the chain stands; the export's failure is shown beside it.
          await this.exportFailed(folder, error);
        }
      }
      result = verificationOf(chain, this.now(), against, problem);
      if (result.ok || attempt >= 2 || (await this.firstId()) === firstBefore) {
        break;
      }
    }
    const previous = await this.store.verification();
    await this.store.setVerification(result);
    if (result.problem) {
      this.options.logger?.error({ problem: result.problem }, `the audit log failed its check: ${auditVerificationText(result)}`);
      if (failureIsNews(previous, result)) {
        try {
          await appendAuditEntry(this.db, { at: this.now(), actor: FACTORY_ACTOR, action: VERIFY_FAILED_ACTION, detail: failureDetail(result.problem) });
        } catch (error) {
          // A log damaged at its newest entry may not take another. The failure is still stored and logged.
          this.options.logger?.error({ err: error }, 'could not record the failed check in the audit log');
        }
      }
    }
    return result;
  }

  private async firstId(): Promise<number | null> {
    const [row] = await this.db.select({ id: sql<number | null>`min(${auditLog.id})` }).from(auditLog);
    return row?.id ?? null;
  }

  private async turn(options: RunOptions): Promise<void> {
    await this.pause();
    if (options.signal?.aborted) {
      throw new Halted();
    }
  }

  /** Walks the whole log in ID order, a page at a time. */
  private async verifyChain(options: RunOptions): Promise<ChainResult> {
    const verifier = new ChainVerifier();
    let after = 0;
    for (;;) {
      const page = await this.db.select().from(auditLog).where(gt(auditLog.id, after)).orderBy(asc(auditLog.id)).limit(this.pageSize);
      if (verifier.push(page) || page.length < this.pageSize) {
        return verifier.finish();
      }
      after = page.at(-1)!.id;
      await this.turn(options);
    }
  }

  private async hashesBetween(firstId: number, lastId: number): Promise<Map<number, string | null>> {
    const hashes = new Map<number, string | null>();
    for (let from = firstId; from <= lastId; from += this.pageSize) {
      const rows = await this.db
        .select({ id: auditLog.id, hash: auditLog.hash })
        .from(auditLog)
        .where(and(gte(auditLog.id, from), lte(auditLog.id, Math.min(lastId, from + this.pageSize - 1))));
      rows.forEach((row) => hashes.set(row.id, row.hash));
    }
    return hashes;
  }

  /** Every file in the export folder, checked against itself and then against the database. */
  private async compareWithExport(folder: string, chain: ChainResult, options: RunOptions): Promise<{ against: NonNullable<AuditVerification['against']>; problem: AuditProblem | null }> {
    const listing = await readExportFolder(folder);
    const against = { folder, files: 0, entries: 0 };
    const unreadable = listing.checkpoints.find((entry) => entry.checkpoint === null);
    if (unreadable) {
      return { against, problem: { kind: 'export-damaged', file: unreadable.file.name, reason: 'it cannot be read as a checkpoint' } };
    }
    const checkpoints = new Map(listing.checkpoints.map((entry) => [entry.checkpoint!.file, entry.checkpoint!]));
    let previous: { id: number; hash: string } | null = null;
    for (const file of listing.entries) {
      const read = readExportFile(file, await fs.readFile(path.join(folder, file.name), 'utf8'), checkpoints.get(file.name) ?? null);
      if ('problem' in read) {
        return { against, problem: read.problem };
      }
      if (previous && file.firstId === previous.id + 1 && read.entries[0]!.prevHash !== previous.hash) {
        return { against, problem: { kind: 'export-damaged', file: file.name, reason: 'it does not follow the file before it' } };
      }
      const problem = compareWithDatabase(file.name, read.entries, await this.hashesBetween(file.firstId, file.lastId), chain.start);
      if (problem) {
        return { against, problem };
      }
      checkpoints.delete(file.name);
      against.files += 1;
      against.entries += read.entries.length;
      const last = read.entries.at(-1)!;
      previous = { id: last.id, hash: last.hash };
      await this.turn(options);
    }
    // A checkpoint whose entries file has been moved away still says what the last of its entries was.
    for (const checkpoint of checkpoints.values()) {
      const problem = compareWithDatabase(checkpoint.file, [{ id: checkpoint.lastId, hash: checkpoint.lastHash }], await this.hashesBetween(checkpoint.lastId, checkpoint.lastId), chain.start);
      if (problem) {
        return { against, problem };
      }
    }
    return { against, problem: null };
  }

  /**
   * Writes what is new since the last export into the export folder, and records that it
   * did. Returns null when no folder is set. A failure is stored for the dashboard, logged
   * and thrown; it changes nothing in the folder that was already there.
   */
  async export(actor: string, options: RunOptions = {}): Promise<{ folder: string; outcome: ExportOutcome } | null> {
    const folder = await this.store.exportFolder();
    if (folder === null) {
      return null;
    }
    try {
      const { outcome, through } = await this.writeExport(folder, options);
      if (outcome.files > 0) {
        // This entry is itself new to the export. On its own it is not exported (see `planExport`), or every run would write a file.
        await appendAuditEntry(this.db, { at: this.now(), actor, action: EXPORT_ACTION, detail: { folder, files: outcome.files, entries: outcome.entries, firstId: outcome.firstId, lastId: outcome.lastId } });
        this.options.logger?.info({ folder, ...outcome }, 'audit log exported');
      }
      await this.store.setExportState(stateAfterExport(await this.store.exportState(folder), outcome, through, this.now()));
      return { folder, outcome };
    } catch (error) {
      if (!(error instanceof Halted)) {
        await this.exportFailed(folder, error);
      }
      throw error;
    }
  }

  private async exportFailed(folder: string, error: unknown): Promise<void> {
    this.options.logger?.error({ err: error, folder }, `the audit log could not be exported: ${messageOf(error)}`);
    await this.store.setExportState(stateAfterFailure(await this.store.exportState(folder), messageOf(error), this.now()));
  }

  private async writeExport(folder: string, options: RunOptions): Promise<{ outcome: ExportOutcome; through: number | null }> {
    const listing = await readExportFolder(folder);
    const unreadable = listing.checkpoints.find((entry) => entry.checkpoint === null);
    if (unreadable) {
      throw new AuditExportError(`${path.join(folder, unreadable.file.name)} cannot be read as a checkpoint, so there is no telling how far the export has got. Nothing was exported.`);
    }
    // The folder, not the database, says how far the export has got: a database that was rewritten cannot move that.
    let last: Checkpoint | null = exportedThrough(listing.checkpoints.map((entry) => entry.checkpoint!));
    const logFirstId = await this.firstId();
    const outcome: ExportOutcome = { files: 0, entries: 0, firstId: null, lastId: null };
    for (;;) {
      const entries = await this.db
        .select()
        .from(auditLog)
        .where(gt(auditLog.id, last?.lastId ?? 0))
        .orderBy(asc(auditLog.id))
        .limit(this.fileEntries);
      const plan = planExport(last, entries, logFirstId, this.now());
      if (plan.action === 'refuse') {
        throw new AuditExportError(`${plan.reason} Nothing more was exported.`);
      }
      if (plan.action === 'nothing') {
        break;
      }
      await writeNew(path.join(folder, plan.fileName), plan.content, true);
      await writeNew(path.join(folder, plan.checkpointName), checkpointText(plan.checkpoint), false);
      last = plan.checkpoint;
      outcome.files += 1;
      outcome.entries += plan.checkpoint.entries;
      outcome.firstId ??= plan.checkpoint.firstId;
      outcome.lastId = plan.checkpoint.lastId;
      if (entries.length < this.fileEntries) {
        break;
      }
      await this.turn(options);
    }
    return { outcome, through: last?.lastId ?? null };
  }

  /** The daily run: check, then export. Nothing it meets is thrown; everything is stored and logged. */
  async runScheduled(options: RunOptions = {}): Promise<void> {
    try {
      await this.verify(options);
      await this.export(FACTORY_ACTOR, options);
    } catch (error) {
      if (!(error instanceof Halted) && !(error instanceof AuditExportError)) {
        this.options.logger?.error({ err: error }, 'the audit log could not be checked or exported');
      }
    }
  }

  /**
   * Sets where the log is exported, or stops exporting with null, and records the change.
   * The folder must exist. Returns the folder as stored: an absolute path.
   */
  async setExportFolder(folder: string | null, actor: string): Promise<string | null> {
    const resolved = folder === null ? null : path.resolve(folder);
    if (resolved !== null) {
      const found = await fs.stat(resolved).catch(() => null);
      if (!found?.isDirectory()) {
        throw new AuditExportError(`${resolved} is not a folder that exists. Create it first. Nothing was changed.`);
      }
    }
    // The folder and its audit entry are written together, or neither is.
    await this.db.transaction(async (tx) => {
      const store = new AuditStore(tx, this.now);
      const before = await store.exportFolder();
      await store.setExportFolder(resolved);
      await appendAuditEntry(tx, { at: this.now(), actor, action: EXPORT_FOLDER_ACTION, detail: { from: before ?? 'off', to: resolved ?? 'off' } });
    });
    return resolved;
  }
}

/** The export's files in a folder, with each checkpoint read (null where one cannot be). */
async function readExportFolder(folder: string): Promise<{ entries: ExportFileName[]; checkpoints: { file: ExportFileName; checkpoint: Checkpoint | null }[] }> {
  let names: string[];
  try {
    names = await fs.readdir(folder);
  } catch (error) {
    throw new AuditExportError(`The export folder ${folder} cannot be read: ${messageOf(error)}.`);
  }
  const files = exportFilesIn(names);
  const checkpoints = [];
  for (const file of files.checkpoints) {
    checkpoints.push({ file, checkpoint: parseCheckpoint(await fs.readFile(path.join(folder, file.name), 'utf8')) });
  }
  return { entries: files.entries, checkpoints };
}

/**
 * Writes a file that must not exist yet. A file of that name is never overwritten: one
 * with the same content (left by an export that was stopped before its checkpoint) is
 * accepted when `sameIsFine`, and anything else is an error for a person to look at.
 */
async function writeNew(file: string, content: string, sameIsFine: boolean): Promise<void> {
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(file, 'wx');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw new AuditExportError(`${file} could not be written: ${messageOf(error)}.`);
    }
    if (sameIsFine && (await fs.readFile(file, 'utf8').catch(() => null)) === content) {
      return;
    }
    throw new AuditExportError(`${file} already exists and is not what this export would write. It was left as it is.`);
  }
  try {
    await handle.writeFile(content, 'utf8');
    await handle.sync();
  } catch (error) {
    // Only ever a file this call created a moment ago: half of an export is worse than none.
    await handle.close().catch(() => undefined);
    await fs.rm(file, { force: true }).catch(() => undefined);
    throw new AuditExportError(`${file} could not be written: ${messageOf(error)}.`);
  }
  await handle.close();
}
