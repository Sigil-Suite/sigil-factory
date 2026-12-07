// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * Tamper evidence for the audit log: what a check of the hash chain found, and where the
 * log is exported. Shared so the dashboard and the admin command say the same thing in
 * the same words.
 */

/** Where the chain in the database begins. */
export type AuditChainStart =
  /** At the first entry ever written. */
  | { kind: 'origin'; firstId: number }
  /**
   * After entries the retention policy removed. A record of that removal is in the chain
   * and names the entry the log now starts after. `interrupted` is true when that removal
   * has not finished: the record covers more entries than have gone so far.
   */
  | { kind: 'pruned'; firstId: number; removed: number; removedAt: number; interrupted: boolean };

/** The first thing a check found wrong. */
export type AuditProblem =
  /** The entry's content does not give its hash: it was changed after it was written. */
  | { kind: 'edited'; id: number }
  /** The entry does not carry the hash of the entry before it: something was inserted, removed or reordered. */
  | { kind: 'broken-link'; id: number; previousId: number }
  /** Entries are missing between two that are there. */
  | { kind: 'gap'; id: number; previousId: number }
  /** The entry has no hash at all: it did not come through the factory. */
  | { kind: 'unsealed'; id: number }
  /** The entry says it was hashed in a way this version does not know. */
  | { kind: 'unknown-version'; id: number; version: number }
  /** Entries before the first one are missing, and no record of a removal accounts for them. */
  | { kind: 'missing-start'; id: number }
  /** An exported entry is still in the database, with a different hash. */
  | { kind: 'export-mismatch'; id: number; file: string }
  /** An exported entry is gone from the database, and the retention policy did not remove it. */
  | { kind: 'export-missing'; id: number; file: string }
  /** A file in the export folder is not what the export wrote. */
  | { kind: 'export-damaged'; file: string; reason: string };

export interface AuditVerification {
  /** When the check ran. */
  at: number;
  ok: boolean;
  /** How many entries in the database were checked. */
  entries: number;
  firstId: number | null;
  lastId: number | null;
  /** Null when the log is empty or the check stopped at a problem. */
  start: AuditChainStart | null;
  problem: AuditProblem | null;
  /** The export the database was compared with, when there was one. */
  against: { folder: string; files: number; entries: number } | null;
}

export interface AuditExportStatus {
  /** Where the log is exported; null while no folder is set, when nothing is exported. */
  folder: string | null;
  /** The last export that wrote something. */
  lastExport: { at: number; lastId: number; entries: number; files: number } | null;
  /** The last time an export ran without failing, whether or not there was anything new. */
  lastRunAt: number | null;
  /** Why the last export failed; null once one has worked since. */
  failure: { at: number; message: string } | null;
}

/** What the Audit and Health screens show about tamper evidence. */
export interface AuditIntegrityView {
  /** The last check; null before the first one. */
  verification: AuditVerification | null;
  export: AuditExportStatus;
}

const count = (entries: number) => entries.toLocaleString('en-US');
const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);

/** A problem in a sentence, naming the entry it is at. */
export function auditProblemText(problem: AuditProblem): string {
  switch (problem.kind) {
    case 'edited':
      return `Entry ${problem.id} does not match its hash: it was changed after it was written.`;
    case 'broken-link':
      return `Entry ${problem.id} does not follow entry ${problem.previousId}: an entry was inserted, removed or reordered here.`;
    case 'gap':
      return problem.id - problem.previousId === 2
        ? `Entry ${problem.previousId + 1} is missing.`
        : `Entries ${problem.previousId + 1} to ${problem.id - 1} are missing.`;
    case 'unsealed':
      return `Entry ${problem.id} has no hash: it was not written by the factory.`;
    case 'unknown-version':
      return `Entry ${problem.id} was hashed with encoding version ${problem.version}, which this version of the factory cannot check.`;
    case 'missing-start':
      return `The log starts at entry ${problem.id}, and nothing records the removal of the entries before it.`;
    case 'export-mismatch':
      return `Entry ${problem.id} is not what was exported in ${problem.file}: the database was changed after the export.`;
    case 'export-missing':
      return `Entry ${problem.id} was exported in ${problem.file} but is no longer in the database, and the retention policy did not remove it.`;
    case 'export-damaged':
      return `The export file ${problem.file} is not as it was written: ${problem.reason}.`;
  }
}

/**
 * The result of a check as one plain line: "All 120 entries check out.", or what is wrong
 * and at which entry. `day` writes the date a removal happened on.
 */
export function auditVerificationText(result: AuditVerification, day: (time: number) => string = isoDay): string {
  if (result.problem) {
    return auditProblemText(result.problem);
  }
  const parts = [result.entries === 0 ? 'The audit log is empty.' : result.entries === 1 ? 'The 1 entry checks out.' : `All ${count(result.entries)} entries check out.`];
  if (result.start?.kind === 'pruned') {
    const { start } = result;
    parts.push(
      `The log starts at entry ${start.firstId}; ${count(start.removed)} earlier ${start.removed === 1 ? 'entry was' : 'entries were'} removed under the retention policy on ${day(start.removedAt)}.${
        start.interrupted ? ' That removal has not finished; the next run of the policy completes it.' : ''
      }`,
    );
  }
  if (result.against) {
    const { against } = result;
    parts.push(
      against.entries === 0
        ? `Nothing has been exported to ${against.folder} yet.`
        : `The database agrees with the ${count(against.entries)} ${against.entries === 1 ? 'entry' : 'entries'} exported to ${against.folder}.`,
    );
  }
  return parts.join(' ');
}

/** What the retention policy says about audit entries it is holding back until they are exported. */
export const auditHeldBackText = (entries: number) =>
  `${count(entries)} audit ${entries === 1 ? 'entry is' : 'entries are'} past the period but ${entries === 1 ? 'has' : 'have'} not been exported yet, so ${entries === 1 ? 'it is' : 'they are'} kept until the next export.`;
