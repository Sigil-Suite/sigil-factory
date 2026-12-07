// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { auditProblemText, auditVerificationText, type AuditExportStatus, type AuditProblem, type AuditVerification } from '@sigil-factory/shared';
import type { ChainResult } from './chain.js';

/**
 * What is kept between checks and exports, and what the admin command is asked and
 * prints, as functions with no I/O. `store.ts`, `integrity.ts` and `command.ts` do the
 * reading and writing around them.
 */

// Keys: the export folder is a row of `settings`, the export's state and the last check rows of `operational_state`

export const EXPORT_FOLDER_KEY = 'audit/export-folder';
export const EXPORT_STATE_KEY = 'audit/export-state';
export const VERIFICATION_KEY = 'audit/verification';

// The export's state

/** What the database remembers about the export. The export folder itself, not this, says how far the export has got. */
export interface ExportState {
  /** The folder this is about. A different folder starts again from nothing. */
  folder: string;
  /** The last entry known to be in that folder; null until something has been exported there. */
  lastId: number | null;
  lastExport: AuditExportStatus['lastExport'];
  lastRunAt: number | null;
  failure: AuditExportStatus['failure'];
}

export const newExportState = (folder: string): ExportState => ({ folder, lastId: null, lastExport: null, lastRunAt: null, failure: null });

const parseJson = (value: string | undefined): Record<string, unknown> | null => {
  if (value === undefined) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};
const numberOrNull = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** The stored state for `folder`, or a fresh one when nothing is stored, it cannot be read, or it is about another folder. */
export function parseExportState(value: string | undefined, folder: string): ExportState {
  const stored = parseJson(value);
  if (!stored || stored.folder !== folder) {
    return newExportState(folder);
  }
  const last = stored.lastExport as Record<string, unknown> | null | undefined;
  const failure = stored.failure as Record<string, unknown> | null | undefined;
  return {
    folder,
    lastId: numberOrNull(stored.lastId),
    lastExport:
      last && typeof last.at === 'number' && typeof last.lastId === 'number' && typeof last.entries === 'number' && typeof last.files === 'number'
        ? { at: last.at, lastId: last.lastId, entries: last.entries, files: last.files }
        : null,
    lastRunAt: numberOrNull(stored.lastRunAt),
    failure: failure && typeof failure.at === 'number' && typeof failure.message === 'string' ? { at: failure.at, message: failure.message } : null,
  };
}

/** The export as the dashboard shows it. */
export const exportStatus = (folder: string | null, state: ExportState | null): AuditExportStatus => ({
  folder,
  lastExport: state?.lastExport ?? null,
  lastRunAt: state?.lastRunAt ?? null,
  failure: state?.failure ?? null,
});

/** What an export wrote. */
export interface ExportOutcome {
  files: number;
  entries: number;
  firstId: number | null;
  lastId: number | null;
}

/** The state after an export that worked. `through` is how far the folder's checkpoints now reach. */
export function stateAfterExport(state: ExportState, outcome: ExportOutcome, through: number | null, at: number): ExportState {
  return {
    ...state,
    lastId: through,
    lastExport: outcome.files > 0 && outcome.lastId !== null ? { at, lastId: outcome.lastId, entries: outcome.entries, files: outcome.files } : state.lastExport,
    lastRunAt: at,
    failure: null,
  };
}

export const stateAfterFailure = (state: ExportState, message: string, at: number): ExportState => ({ ...state, failure: { at, message } });

// Verification

/** A check's result as it is stored and shown. A `problem` from the comparison with an export overrides a chain that checked out. */
export function verificationOf(chain: ChainResult, at: number, against: AuditVerification['against'] = null, problem: AuditProblem | null = null): AuditVerification {
  const found = chain.problem ?? problem;
  return { at, ok: found === null, entries: chain.entries, firstId: chain.firstId, lastId: chain.lastId, start: found ? null : chain.start, problem: found, against };
}

/** The last check as stored in the settings, or null when there is none or it cannot be read. */
export function parseVerification(value: string | undefined): AuditVerification | null {
  const stored = parseJson(value);
  if (!stored || typeof stored.at !== 'number' || typeof stored.ok !== 'boolean' || typeof stored.entries !== 'number') {
    return null;
  }
  return {
    at: stored.at,
    ok: stored.ok,
    entries: stored.entries,
    firstId: numberOrNull(stored.firstId),
    lastId: numberOrNull(stored.lastId),
    start: (stored.start as AuditVerification['start']) ?? null,
    problem: (stored.problem as AuditProblem | null) ?? null,
    against: (stored.against as AuditVerification['against']) ?? null,
  };
}

/**
 * Whether a failed check is worth a new entry in the audit log: only when the check
 * before it passed or found something else. The same problem found again every day, or on
 * every look at the Audit screen, is recorded once.
 */
export function failureIsNews(previous: AuditVerification | null, current: AuditVerification): boolean {
  return current.problem !== null && JSON.stringify(previous?.problem ?? null) !== JSON.stringify(current.problem);
}

/** What the audit log records about a failed check. */
export const failureDetail = (problem: AuditProblem): Record<string, unknown> => ({ problem: problem.kind, ...('id' in problem ? { entry: problem.id } : {}), ...('file' in problem ? { file: problem.file } : {}), message: auditProblemText(problem) });

// The admin command

export const AUDIT_COMMANDS = ['verify-audit', 'set-audit-export', 'export-audit'] as const;
export type AuditCommandName = (typeof AUDIT_COMMANDS)[number];

export type AuditCommand =
  /** `against` is a folder to compare with instead of the export folder that is set. */
  | { action: 'verify'; against: string | null }
  | { action: 'set-export'; folder: string | null }
  | { action: 'export' }
  /** What was typed cannot be done; `problem` says why, and nothing is changed. */
  | { action: 'refuse'; problem: string };

/** What one of the admin command's audit commands asks for, or why it cannot be done. */
export function parseAuditCommand(command: AuditCommandName, args: string[]): AuditCommand {
  if (command === 'export-audit') {
    return args.length === 0 ? { action: 'export' } : { action: 'refuse', problem: 'Usage: factory export-audit' };
  }
  if (command === 'verify-audit') {
    if (args.length === 0) {
      return { action: 'verify', against: null };
    }
    return args.length === 2 && args[0] === '--against' && args[1]!.trim() !== '' ? { action: 'verify', against: args[1]! } : { action: 'refuse', problem: 'Usage: factory verify-audit [--against <folder>]' };
  }
  const [folder] = args;
  if (args.length !== 1 || !folder?.trim()) {
    return { action: 'refuse', problem: 'Usage: factory set-audit-export <folder|off>' };
  }
  return { action: 'set-export', folder: folder === 'off' ? null : folder };
}

/** `factory verify-audit`: the result, and what it does and does not prove. */
export function verifyReport(result: AuditVerification): string[] {
  const lines = [auditVerificationText(result)];
  if (!result.ok) {
    lines.push('The audit log has been changed outside the factory, or is damaged. Compare it with the export and with a backup to see what the entries were.');
  } else if (!result.against) {
    lines.push(
      'This shows that no entry was changed, removed or inserted on its own. It cannot show that the whole chain was not rewritten: set an export folder (factory set-audit-export <folder>) and check against it for that.',
    );
  }
  return lines;
}

/** `factory export-audit`. */
export function exportReport(folder: string, outcome: ExportOutcome): string[] {
  return outcome.files === 0
    ? [`Nothing new to export to ${folder}.`]
    : [`Exported ${outcome.entries === 1 ? '1 entry' : `${outcome.entries.toLocaleString('en-US')} entries`} (${outcome.firstId} to ${outcome.lastId}) to ${folder}, in ${outcome.files === 1 ? '1 file' : `${outcome.files} files`}.`];
}

/** `factory set-audit-export`: what to say once the folder is stored. */
export function folderSetMessage(folder: string | null): string[] {
  return folder === null
    ? ['The audit log is no longer exported. Files already exported stay where they are. The retention policy no longer waits for an export before it removes audit entries.']
    : [
        `The audit log is exported to ${folder} once a day, and when you run: factory export-audit`,
        'The factory cannot tell where that folder is kept. It protects the log only if it is on other storage than the database, or is copied off this machine.',
        'The retention policy now removes audit entries only once they have been exported.',
      ];
}
