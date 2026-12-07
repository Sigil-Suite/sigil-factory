// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { auditProblemText, type AuditChainStart, type AuditProblem } from '@sigil-factory/shared';
import { ChainVerifier, EXPORT_ACTION, type ChainedEntry } from './chain.js';

/**
 * The audit export's decisions, as functions with no I/O: what the files are called, what
 * goes in them, what counts as new since the last export, and whether a database agrees
 * with what was exported. `exporter.ts` does the reading and writing around them.
 *
 * An export is a pair of files in the export folder:
 *
 * - `audit-<first ID>-<last ID>.jsonl`: the entries, one JSON object per line, oldest first.
 * - `audit-<first ID>-<last ID>.checkpoint.json`: what the entries file holds, written
 *   after it. An export counts only once its checkpoint is there.
 *
 * IDs are padded with zeros to twelve digits, so the names sort in the order of the log.
 */

/** The most entries one file holds. A longer run of new entries is written as several files. */
export const EXPORT_FILE_ENTRIES = 5000;
export const EXPORT_FORMAT_VERSION = 1;

const pad = (id: number) => String(id).padStart(12, '0');
const stem = (firstId: number, lastId: number) => `audit-${pad(firstId)}-${pad(lastId)}`;

export const exportFileName = (firstId: number, lastId: number) => `${stem(firstId, lastId)}.jsonl`;
export const checkpointFileName = (firstId: number, lastId: number) => `${stem(firstId, lastId)}.checkpoint.json`;

export interface ExportFileName {
  kind: 'entries' | 'checkpoint';
  name: string;
  firstId: number;
  lastId: number;
}

/** What a file in the export folder is, going by its name; null for a file the export did not write. */
export function parseExportFileName(name: string): ExportFileName | null {
  const match = /^audit-(\d{12,})-(\d{12,})\.(jsonl|checkpoint\.json)$/.exec(name);
  if (!match) {
    return null;
  }
  const firstId = Number(match[1]);
  const lastId = Number(match[2]);
  return firstId >= 1 && lastId >= firstId ? { kind: match[3] === 'jsonl' ? 'entries' : 'checkpoint', name, firstId, lastId } : null;
}

/** The export's files among everything in the folder, each kind in the order of the log. */
export function exportFilesIn(names: string[]): { entries: ExportFileName[]; checkpoints: ExportFileName[] } {
  const known = names.map(parseExportFileName).filter((file): file is ExportFileName => file !== null);
  const ordered = (kind: ExportFileName['kind']) => known.filter((file) => file.kind === kind).sort((a, b) => a.firstId - b.firstId || a.lastId - b.lastId);
  return { entries: ordered('entries'), checkpoints: ordered('checkpoint') };
}

// The entries file

type SealedEntry = ChainedEntry & { chainVersion: number; prevHash: string; hash: string };

/**
 * One entry as a line of the export: a JSON object with its members always in this order
 * and no white space, so the same entries always give the same bytes.
 */
export function exportLine(entry: SealedEntry): string {
  const text = (value: string | null) => (value === null ? 'null' : JSON.stringify(value));
  // `detail` is written by JSON.stringify, not in canonical form: it is what the database holds, and a reader re-canonicalises it to check the hash.
  return `{"id":${entry.id},"at":${entry.at},"actor":${text(entry.actor)},"action":${text(entry.action)},"target":${text(entry.target)},"detail":${JSON.stringify(entry.detail ?? null)},"chainVersion":${entry.chainVersion},"prevHash":${text(entry.prevHash)},"hash":${text(entry.hash)}}`;
}

/** A line of an entries file as an entry, or null when it is not one. */
export function parseExportLine(line: string): SealedEntry | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') {
    return null;
  }
  const { id, at, actor, action, target, detail, chainVersion, prevHash, hash } = parsed as Record<string, unknown>;
  const valid =
    Number.isInteger(id) &&
    Number.isInteger(at) &&
    typeof actor === 'string' &&
    typeof action === 'string' &&
    (target === null || typeof target === 'string') &&
    Number.isInteger(chainVersion) &&
    typeof prevHash === 'string' &&
    typeof hash === 'string';
  return valid ? { id: id as number, at: at as number, actor: actor as string, action: action as string, target: target as string | null, detail: detail ?? null, chainVersion: chainVersion as number, prevHash: prevHash as string, hash: hash as string } : null;
}

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

// The checkpoint

export interface Checkpoint {
  version: number;
  /** The entries file this is the checkpoint of. */
  file: string;
  firstId: number;
  lastId: number;
  /** The hash of the last entry in the file: where the next export carries on from. */
  lastHash: string;
  entries: number;
  /** When the export was written, as ISO text. */
  exportedAt: string;
  /** SHA-256 of the entries file's bytes. */
  sha256: string;
}

export const checkpointText = (checkpoint: Checkpoint) => `${JSON.stringify(checkpoint, null, 2)}\n`;

/** A checkpoint file's content, or null when it cannot be read as one. */
export function parseCheckpoint(text: string): Checkpoint | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') {
    return null;
  }
  const { version, file, firstId, lastId, lastHash, entries, exportedAt, sha256: digest } = parsed as Record<string, unknown>;
  const valid =
    version === EXPORT_FORMAT_VERSION &&
    typeof file === 'string' &&
    Number.isInteger(firstId) &&
    Number.isInteger(lastId) &&
    typeof lastHash === 'string' &&
    Number.isInteger(entries) &&
    typeof exportedAt === 'string' &&
    typeof digest === 'string';
  return valid ? { version: version as number, file: file as string, firstId: firstId as number, lastId: lastId as number, lastHash: lastHash as string, entries: entries as number, exportedAt: exportedAt as string, sha256: digest as string } : null;
}

/** How far the export has got: the checkpoint that reaches the highest ID, or null when there is none. */
export function exportedThrough(checkpoints: Checkpoint[]): Checkpoint | null {
  return checkpoints.reduce<Checkpoint | null>((furthest, checkpoint) => (furthest === null || checkpoint.lastId > furthest.lastId ? checkpoint : furthest), null);
}

// What is new

export type ExportPlan =
  /** There is nothing to write. */
  | { action: 'nothing' }
  | { action: 'write'; fileName: string; content: string; checkpointName: string; checkpoint: Checkpoint }
  /** The database does not carry on from what was exported. Nothing is written. */
  | { action: 'refuse'; reason: string };

/**
 * Decides what the next export file holds. `last` is how far the export has got, `entries`
 * the entries after that in ID order (at most one file's worth), and `logFirstId` the
 * oldest entry the database still has.
 *
 * - No entries, nothing to write.
 * - Entries that are all records of earlier exports are not new: every export writes one
 *   such record, and exporting it alone would write another, for ever. They wait, and go
 *   out with the next entry of any other kind.
 * - The export only ever carries on its own chain. The first new entry must follow the
 *   last exported one and carry its hash, and the new entries must check out among
 *   themselves. Otherwise the database has been changed since the last export, and the
 *   export refuses rather than write the changed version beside the old one.
 * - The one break allowed is where the retention policy removed entries that were never
 *   exported (it does that only while no export folder is set): then the export carries
 *   on from the oldest entry the database still has.
 */
export function planExport(last: { lastId: number; lastHash: string } | null, entries: ChainedEntry[], logFirstId: number | null, exportedAt: number): ExportPlan {
  const [first] = entries;
  if (!first) {
    return { action: 'nothing' };
  }
  if (entries.every((entry) => entry.action === EXPORT_ACTION)) {
    return { action: 'nothing' };
  }
  const verifier = new ChainVerifier();
  const problem = verifier.push(entries);
  if (problem) {
    return { action: 'refuse', reason: auditProblemText(problem) };
  }
  if (last) {
    if (first.id === last.lastId + 1) {
      if (first.prevHash !== last.lastHash) {
        return { action: 'refuse', reason: `Entry ${first.id} does not follow entry ${last.lastId} as it was exported: the database was changed after the last export.` };
      }
    } else if (first.id !== logFirstId) {
      return { action: 'refuse', reason: `Entries ${last.lastId + 1} to ${first.id - 1} are missing from the database and were never exported.` };
    }
  }
  const sealed = entries as SealedEntry[];
  const final = sealed.at(-1)!;
  const content = sealed.map((entry) => `${exportLine(entry)}\n`).join('');
  const fileName = exportFileName(first.id, final.id);
  return {
    action: 'write',
    fileName,
    content,
    checkpointName: checkpointFileName(first.id, final.id),
    checkpoint: { version: EXPORT_FORMAT_VERSION, file: fileName, firstId: first.id, lastId: final.id, lastHash: final.hash, entries: sealed.length, exportedAt: new Date(exportedAt).toISOString(), sha256: sha256(content) },
  };
}

// Checking a database against the export

const damaged = (file: string, reason: string): { problem: AuditProblem } => ({ problem: { kind: 'export-damaged', file, reason } });

/**
 * Reads an entries file and checks it against itself: every line is an entry, the entries
 * run from the first ID in the file's name to the last with none missing, each one's hash
 * is what its content gives, each follows the one before, and the file is what its
 * checkpoint (when it has one) says it is.
 */
export function readExportFile(file: ExportFileName, content: string, checkpoint: Checkpoint | null): { entries: SealedEntry[] } | { problem: AuditProblem } {
  const lines = content.split('\n');
  if (lines.pop() !== '') {
    return damaged(file.name, 'it does not end with a complete line');
  }
  const entries: SealedEntry[] = [];
  for (const [index, line] of lines.entries()) {
    const entry = parseExportLine(line);
    if (!entry) {
      return damaged(file.name, `line ${index + 1} is not an audit entry`);
    }
    entries.push(entry);
  }
  if (entries.length === 0 || entries[0]!.id !== file.firstId || entries.at(-1)!.id !== file.lastId) {
    return damaged(file.name, 'it does not hold the entries its name says');
  }
  const problem = new ChainVerifier().push(entries);
  if (problem) {
    return damaged(file.name, `inside it, ${auditProblemText(problem).replace(/\.$/, '')}`);
  }
  if (checkpoint && (checkpoint.sha256 !== sha256(content) || checkpoint.entries !== entries.length || checkpoint.lastHash !== entries.at(-1)!.hash || checkpoint.firstId !== file.firstId || checkpoint.lastId !== file.lastId)) {
    return damaged(file.name, 'it does not match its checkpoint');
  }
  return { entries };
}

/**
 * Compares exported entries with the database. `present` holds the database's hash for
 * each of those IDs it still has; `start` is where the database's own chain begins, from
 * a check of it that found no problem (null when the database holds no entry).
 *
 * An exported entry that is still in the database must have the same hash: the hash
 * covers everything before it, so one match vouches for the whole log up to there, and a
 * database whose chain was rewritten from end to end cannot produce it. An exported entry
 * that is gone is accounted for only when it comes before a start that a removal record
 * anchors. Returns the first disagreement, or null.
 */
export function compareWithDatabase(file: string, exported: { id: number; hash: string }[], present: ReadonlyMap<number, string | null>, start: AuditChainStart | null): AuditProblem | null {
  for (const entry of exported) {
    if (present.has(entry.id)) {
      if (present.get(entry.id) !== entry.hash) {
        return { kind: 'export-mismatch', id: entry.id, file };
      }
    } else if (!(start?.kind === 'pruned' && entry.id < start.firstId)) {
      return { kind: 'export-missing', id: entry.id, file };
    }
  }
  return null;
}
