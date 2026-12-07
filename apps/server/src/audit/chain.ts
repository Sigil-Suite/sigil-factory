// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import type { AuditAction, AuditChainStart, AuditProblem } from '@sigil-factory/shared';

/**
 * The audit log's hash chain, as functions with no I/O: how an entry is written down
 * before it is hashed, how its hash is made, and how a run of entries is checked.
 *
 * The encoding below is a contract with every entry already stored. Changing it in any
 * way breaks the check of old entries, so it is never changed: a different encoding gets a
 * new version number, and `canonicalEntry` keeps writing the old ones as they were. The
 * fixed test vector in `chain.test.ts` holds version 1 still.
 */

/** The encoding new entries are hashed with. Stored with each entry, in `chain_version`. */
export const CHAIN_VERSION = 1;

/** What the first entry of a log carries as its previous hash: sixty-four zeros. */
export const GENESIS_HASH = '0'.repeat(64);

/** The audit actions the chain itself gives rise to. */
export const CHAIN_STARTED_ACTION = 'audit.chain-start' satisfies AuditAction;
export const VERIFY_FAILED_ACTION = 'audit.verify-failed' satisfies AuditAction;
export const EXPORT_ACTION = 'audit.export' satisfies AuditAction;
export const EXPORT_FOLDER_ACTION = 'settings.audit-export' satisfies AuditAction;
/** Written by the retention policy before it removes entries; see `removalRecordOf`. */
export const REMOVAL_ACTION = 'retention.audit' satisfies AuditAction;

/** The fields of an entry that its hash covers. `detail` is a JSON value, or null. */
export interface ChainFields {
  id: number;
  at: number;
  actor: string;
  action: string;
  target: string | null;
  detail: unknown;
}

/** An entry as stored: its fields and its place in the chain. The last three are null on an entry from before the chain. */
export interface ChainedEntry extends ChainFields {
  chainVersion: number | null;
  prevHash: string | null;
  hash: string | null;
}

/**
 * A JSON value as text, in one way only: no white space; an object's keys in ascending
 * order of their UTF-16 code units (JavaScript's default sort); strings and numbers
 * exactly as `JSON.stringify` writes them. A key whose value is undefined is left out and
 * a number that is not finite is written `null`, as `JSON.stringify` does.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  if (typeof value === 'object') {
    const object = value as Record<string, unknown>;
    const members = Object.keys(object)
      .filter((key) => object[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`);
    return `{${members.join(',')}}`;
  }
  throw new TypeError(`A ${typeof value} cannot be written as JSON`);
}

/**
 * An entry's own fields as the text that is hashed. Version 1 is seven lines joined by a
 * line feed, with no line feed after the last:
 *
 *     v1
 *     <id, in decimal>
 *     <at, Unix milliseconds in decimal>
 *     <actor, as a JSON string>
 *     <action, as a JSON string>
 *     <target, as a JSON string, or null>
 *     <detail, as canonical JSON, or null>
 *
 * A JSON string never holds a raw line feed, so the lines cannot run into each other.
 */
export function canonicalEntry(fields: ChainFields, version: number = CHAIN_VERSION): string {
  if (version !== 1) {
    throw new RangeError(`There is no audit encoding version ${version}`);
  }
  return ['v1', String(fields.id), String(fields.at), JSON.stringify(fields.actor), JSON.stringify(fields.action), fields.target === null ? 'null' : JSON.stringify(fields.target), canonicalJson(fields.detail)].join('\n');
}

/**
 * An entry's hash: SHA-256, in lower-case hexadecimal, of the UTF-8 bytes of the previous
 * entry's hash, a line feed, and the entry's canonical text.
 */
export function entryHash(prevHash: string, fields: ChainFields, version: number = CHAIN_VERSION): string {
  return createHash('sha256').update(`${prevHash}\n${canonicalEntry(fields, version)}`, 'utf8').digest('hex');
}

/** The chain columns for a new entry that follows `previousHash` (the genesis hash for the first). */
export function seal(previousHash: string | null, fields: ChainFields): { chainVersion: number; prevHash: string; hash: string } {
  const prevHash = previousHash ?? GENESIS_HASH;
  return { chainVersion: CHAIN_VERSION, prevHash, hash: entryHash(prevHash, fields) };
}

// Removal records

/** What the retention policy wrote down before removing entries from the old end of the log. */
export interface RemovalRecord {
  /** The record's own entry, and when it was written. */
  id: number;
  at: number;
  /** How many entries it set out to remove, and the first and last of them. */
  entries: number;
  firstId: number;
  lastId: number;
  /** The hash of the last entry it set out to remove; null on a record from before the chain. */
  lastHash: string | null;
}

const wholeNumber = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;

/** The removal an entry records, or null when it is not a removal record or cannot be read as one. */
export function removalRecordOf(entry: Pick<ChainFields, 'id' | 'at' | 'action' | 'detail'>): RemovalRecord | null {
  if (entry.action !== REMOVAL_ACTION || !entry.detail || typeof entry.detail !== 'object') {
    return null;
  }
  const { entries, firstId, lastId, lastHash } = entry.detail as Record<string, unknown>;
  if (!wholeNumber(entries) || !wholeNumber(firstId) || !wholeNumber(lastId) || lastId < firstId || lastId >= entry.id) {
    return null;
  }
  return { id: entry.id, at: entry.at, entries, firstId, lastId, lastHash: typeof lastHash === 'string' ? lastHash : null };
}

/**
 * Whether the removal records account for a log that starts at `first` with entries
 * missing before it. Two cases do:
 *
 * - A record names, as the last entry it removed, exactly the entry `first` follows: the
 *   hash it kept is the previous hash `first` carries. The removal ran to its end.
 * - `first` lies inside the range a record set out to remove. The removal was stopped
 *   part way (or is under way), so the record claims more than has gone; everything that
 *   is missing is still something it said it would remove. The next run writes a record
 *   of its own for the rest, which then matches the first case.
 *
 * The newest record that fits is the one reported. Null when none does.
 */
export function explainStart(first: { id: number; prevHash: string }, records: RemovalRecord[]): Extract<AuditChainStart, { kind: 'pruned' }> | null {
  for (const record of [...records].sort((a, b) => b.id - a.id)) {
    if (record.lastHash !== null && record.lastHash === first.prevHash && record.lastId < first.id) {
      return { kind: 'pruned', firstId: first.id, removed: record.entries, removedAt: record.at, interrupted: false };
    }
    if (record.firstId < first.id && first.id <= record.lastId) {
      return { kind: 'pruned', firstId: first.id, removed: first.id - record.firstId, removedAt: record.at, interrupted: true };
    }
  }
  return null;
}

// Verification

export interface ChainResult {
  ok: boolean;
  /** How many entries were checked, and the first and last of them. */
  entries: number;
  firstId: number | null;
  lastId: number | null;
  /** The hash of the last entry checked. */
  lastHash: string | null;
  /** Where the log begins; null when it is empty or a problem was found. */
  start: AuditChainStart | null;
  problem: AuditProblem | null;
}

/**
 * Checks entries handed to it in ID order, a page at a time, so a long log never has to be
 * held in memory. The chain follows IDs, not times: a clock set back changes nothing here.
 *
 * Each entry must carry a hash that its own content gives, follow the entry before it by
 * ID with no gap, and carry that entry's hash as its previous hash. The first entry must
 * either be the first ever (its previous hash is the genesis hash) or be accounted for by
 * a removal record further on in the same chain (`explainStart`).
 */
export class ChainVerifier {
  private entries = 0;
  private first: { id: number; prevHash: string } | null = null;
  private last: { id: number; hash: string } | null = null;
  private readonly removals: RemovalRecord[] = [];
  private problem: AuditProblem | null = null;

  /** Takes the next entries. Returns the first problem found so far, after which nothing more is checked. */
  push(page: ChainedEntry[]): AuditProblem | null {
    for (const entry of page) {
      if (this.problem) {
        break;
      }
      this.problem = this.check(entry);
    }
    return this.problem;
  }

  private check(entry: ChainedEntry): AuditProblem | null {
    if (entry.hash === null || entry.prevHash === null || entry.chainVersion === null) {
      return { kind: 'unsealed', id: entry.id };
    }
    if (entry.chainVersion !== CHAIN_VERSION) {
      return { kind: 'unknown-version', id: entry.id, version: entry.chainVersion };
    }
    if (entryHash(entry.prevHash, entry, entry.chainVersion) !== entry.hash) {
      return { kind: 'edited', id: entry.id };
    }
    if (this.last) {
      if (entry.id > this.last.id + 1) {
        return { kind: 'gap', id: entry.id, previousId: this.last.id };
      }
      if (entry.id <= this.last.id || entry.prevHash !== this.last.hash) {
        return { kind: 'broken-link', id: entry.id, previousId: this.last.id };
      }
    } else {
      this.first = { id: entry.id, prevHash: entry.prevHash };
    }
    const removal = removalRecordOf(entry);
    if (removal) {
      this.removals.push(removal);
    }
    this.last = { id: entry.id, hash: entry.hash };
    this.entries += 1;
    return null;
  }

  /** The verdict on everything pushed. */
  finish(): ChainResult {
    const covered = { entries: this.entries, firstId: this.first?.id ?? null, lastId: this.last?.id ?? null, lastHash: this.last?.hash ?? null };
    if (this.problem) {
      return { ok: false, ...covered, start: null, problem: this.problem };
    }
    if (!this.first) {
      return { ok: true, ...covered, start: null, problem: null };
    }
    const start: AuditChainStart | null = this.first.prevHash === GENESIS_HASH ? { kind: 'origin', firstId: this.first.id } : explainStart(this.first, this.removals);
    return start ? { ok: true, ...covered, start, problem: null } : { ok: false, ...covered, start: null, problem: { kind: 'missing-start', id: this.first.id } };
  }
}

/** Checks a whole run of entries at once. */
export function verifyChain(entries: ChainedEntry[]): ChainResult {
  const verifier = new ChainVerifier();
  verifier.push(entries);
  return verifier.finish();
}
