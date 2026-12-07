// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { AuditVerification } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import type { ChainResult } from './chain.js';
import {
  exportReport,
  exportStatus,
  failureDetail,
  failureIsNews,
  folderSetMessage,
  newExportState,
  parseAuditCommand,
  parseExportState,
  parseVerification,
  stateAfterExport,
  stateAfterFailure,
  verificationOf,
  verifyReport,
} from './report.js';

const AT = Date.UTC(2026, 10, 24, 12);
const FOLDER = '/mnt/audit';
const intact: ChainResult = { ok: true, entries: 12, firstId: 1, lastId: 12, lastHash: 'aa', start: { kind: 'origin', firstId: 1 }, problem: null };
const broken: ChainResult = { ok: false, entries: 4, firstId: 1, lastId: 4, lastHash: 'aa', start: null, problem: { kind: 'edited', id: 5 } };

describe('the export state', () => {
  const state = { folder: FOLDER, lastId: 40, lastExport: { at: AT, lastId: 40, entries: 10, files: 1 }, lastRunAt: AT + 5, failure: { at: AT + 9, message: 'The folder is gone.' } };

  it('starts from nothing for a folder nothing is stored about', () => {
    expect(parseExportState(undefined, FOLDER)).toEqual({ folder: FOLDER, lastId: null, lastExport: null, lastRunAt: null, failure: null });
    expect(newExportState(FOLDER)).toEqual(parseExportState(undefined, FOLDER));
  });

  it('reads back what was stored', () => {
    expect(parseExportState(JSON.stringify(state), FOLDER)).toEqual(state);
  });

  it('starts from nothing when what is stored is about another folder, so a new folder gets the whole log', () => {
    expect(parseExportState(JSON.stringify(state), '/mnt/other')).toEqual(newExportState('/mnt/other'));
  });

  it('starts from nothing when what is stored cannot be read, and drops the parts that are not what they should be', () => {
    expect(parseExportState('not json', FOLDER)).toEqual(newExportState(FOLDER));
    expect(parseExportState('7', FOLDER)).toEqual(newExportState(FOLDER));
    expect(parseExportState('null', FOLDER)).toEqual(newExportState(FOLDER));
    expect(parseExportState(JSON.stringify({ folder: FOLDER, lastId: '40', lastExport: { at: AT }, lastRunAt: null, failure: { at: AT } }), FOLDER)).toEqual(newExportState(FOLDER));
  });

  it('is shown as off when no folder is set', () => {
    expect(exportStatus(null, null)).toEqual({ folder: null, lastExport: null, lastRunAt: null, failure: null });
    expect(exportStatus(FOLDER, state)).toEqual({ folder: FOLDER, lastExport: state.lastExport, lastRunAt: AT + 5, failure: state.failure });
  });

  it('records an export that wrote files, and clears an earlier failure', () => {
    const after = stateAfterExport(state, { files: 2, entries: 7, firstId: 41, lastId: 47 }, 47, AT + 100);
    expect(after).toEqual({ folder: FOLDER, lastId: 47, lastExport: { at: AT + 100, lastId: 47, entries: 7, files: 2 }, lastRunAt: AT + 100, failure: null });
  });

  it('keeps the last export that wrote something when a run finds nothing new, and takes how far the folder reaches from the folder', () => {
    const after = stateAfterExport(state, { files: 0, entries: 0, firstId: null, lastId: null }, 40, AT + 100);
    expect(after).toEqual({ ...state, lastRunAt: AT + 100, failure: null });
    expect(stateAfterExport(newExportState(FOLDER), { files: 0, entries: 0, firstId: null, lastId: null }, null, AT)).toEqual({ ...newExportState(FOLDER), lastRunAt: AT });
  });

  it('records a failure without forgetting how far the export had got', () => {
    expect(stateAfterFailure({ ...state, failure: null }, 'The folder is not writable.', AT + 200)).toEqual({ ...state, failure: { at: AT + 200, message: 'The folder is not writable.' } });
  });
});

describe('a verification', () => {
  it('is intact when the chain is and nothing was compared', () => {
    expect(verificationOf(intact, AT)).toEqual({ at: AT, ok: true, entries: 12, firstId: 1, lastId: 12, start: { kind: 'origin', firstId: 1 }, problem: null, against: null });
  });

  it('carries the chain\'s own problem', () => {
    expect(verificationOf(broken, AT)).toEqual({ at: AT, ok: false, entries: 4, firstId: 1, lastId: 4, start: null, problem: { kind: 'edited', id: 5 }, against: null });
  });

  it('fails on a disagreement with the export even though the chain checks out', () => {
    const against = { folder: FOLDER, files: 1, entries: 5 };
    expect(verificationOf(intact, AT, against)).toMatchObject({ ok: true, against });
    expect(verificationOf(intact, AT, against, { kind: 'export-mismatch', id: 3, file: 'f' })).toMatchObject({ ok: false, start: null, problem: { kind: 'export-mismatch', id: 3 }, against });
  });

  it('reads back as it was stored', () => {
    const result = verificationOf(intact, AT, { folder: FOLDER, files: 1, entries: 5 });
    expect(parseVerification(JSON.stringify(result))).toEqual(result);
    const failed = verificationOf(broken, AT);
    expect(parseVerification(JSON.stringify(failed))).toEqual(failed);
  });

  it('is nothing when nothing is stored or it cannot be read', () => {
    expect(parseVerification(undefined)).toBeNull();
    expect(parseVerification('{')).toBeNull();
    expect(parseVerification('[]')).toBeNull();
    expect(parseVerification(JSON.stringify({ at: AT, ok: 'yes', entries: 3 }))).toBeNull();
    expect(parseVerification(JSON.stringify({ at: AT, ok: true, entries: 3 }))).toEqual({ at: AT, ok: true, entries: 3, firstId: null, lastId: null, start: null, problem: null, against: null });
  });
});

describe('failureIsNews', () => {
  const ok = verificationOf(intact, AT);
  const failed = verificationOf(broken, AT);

  it('is news the first time, and after a check that passed', () => {
    expect(failureIsNews(null, failed)).toBe(true);
    expect(failureIsNews(ok, failed)).toBe(true);
  });

  it('is not news when the check before found the same thing', () => {
    expect(failureIsNews(failed, { ...failed, at: AT + 86_400_000 })).toBe(false);
  });

  it('is news when the problem is a different one', () => {
    expect(failureIsNews(failed, verificationOf({ ...broken, problem: { kind: 'edited', id: 2 } }, AT))).toBe(true);
    expect(failureIsNews(failed, verificationOf({ ...broken, problem: { kind: 'gap', id: 5, previousId: 3 } }, AT))).toBe(true);
  });

  it('is never news that a check passed', () => {
    expect(failureIsNews(failed, ok)).toBe(false);
    expect(failureIsNews(null, ok)).toBe(false);
  });

  it('records which entry and which file, with the problem in words', () => {
    expect(failureDetail({ kind: 'edited', id: 5 })).toEqual({ problem: 'edited', entry: 5, message: 'Entry 5 does not match its hash: it was changed after it was written.' });
    expect(failureDetail({ kind: 'export-mismatch', id: 3, file: 'audit-a.jsonl' })).toMatchObject({ problem: 'export-mismatch', entry: 3, file: 'audit-a.jsonl' });
    expect(failureDetail({ kind: 'export-damaged', file: 'audit-a.jsonl', reason: 'it was cut short' })).toEqual({ problem: 'export-damaged', file: 'audit-a.jsonl', message: 'The export file audit-a.jsonl is not as it was written: it was cut short.' });
  });
});

describe('parseAuditCommand', () => {
  it('checks the log, against the folder that is set or one that is named', () => {
    expect(parseAuditCommand('verify-audit', [])).toEqual({ action: 'verify', against: null });
    expect(parseAuditCommand('verify-audit', ['--against', '/mnt/copy'])).toEqual({ action: 'verify', against: '/mnt/copy' });
  });

  it('refuses a check it cannot make sense of', () => {
    const usage = { action: 'refuse', problem: 'Usage: factory verify-audit [--against <folder>]' };
    expect(parseAuditCommand('verify-audit', ['--against'])).toEqual(usage);
    expect(parseAuditCommand('verify-audit', ['--against', ' '])).toEqual(usage);
    expect(parseAuditCommand('verify-audit', ['/mnt/copy'])).toEqual(usage);
    expect(parseAuditCommand('verify-audit', ['--with', '/mnt/copy'])).toEqual(usage);
    expect(parseAuditCommand('verify-audit', ['--against', 'a', 'b'])).toEqual(usage);
  });

  it('sets the export folder, or switches the export off', () => {
    expect(parseAuditCommand('set-audit-export', ['/mnt/audit'])).toEqual({ action: 'set-export', folder: '/mnt/audit' });
    expect(parseAuditCommand('set-audit-export', ['off'])).toEqual({ action: 'set-export', folder: null });
  });

  it('refuses to set a folder without exactly one', () => {
    const usage = { action: 'refuse', problem: 'Usage: factory set-audit-export <folder|off>' };
    expect(parseAuditCommand('set-audit-export', [])).toEqual(usage);
    expect(parseAuditCommand('set-audit-export', [' '])).toEqual(usage);
    expect(parseAuditCommand('set-audit-export', ['a', 'b'])).toEqual(usage);
  });

  it('exports, and takes no arguments for it', () => {
    expect(parseAuditCommand('export-audit', [])).toEqual({ action: 'export' });
    expect(parseAuditCommand('export-audit', ['now'])).toEqual({ action: 'refuse', problem: 'Usage: factory export-audit' });
  });
});

describe('what the admin command prints', () => {
  const ok: AuditVerification = verificationOf(intact, AT);

  it('says what a passed check without an export does not prove', () => {
    const lines = verifyReport(ok);
    expect(lines[0]).toBe('All 12 entries check out.');
    expect(lines[1]).toContain('It cannot show that the whole chain was not rewritten');
    expect(lines).toHaveLength(2);
  });

  it('says only the result when the check was against an export', () => {
    expect(verifyReport(verificationOf(intact, AT, { folder: FOLDER, files: 2, entries: 12 }))).toEqual(['All 12 entries check out. The database agrees with the 12 entries exported to /mnt/audit.']);
  });

  it('says what is wrong, at which entry, and what to do', () => {
    const lines = verifyReport(verificationOf(broken, AT));
    expect(lines[0]).toBe('Entry 5 does not match its hash: it was changed after it was written.');
    expect(lines[1]).toContain('Compare it with the export and with a backup');
  });

  it('says what an export wrote', () => {
    expect(exportReport(FOLDER, { files: 0, entries: 0, firstId: null, lastId: null })).toEqual(['Nothing new to export to /mnt/audit.']);
    expect(exportReport(FOLDER, { files: 1, entries: 1, firstId: 7, lastId: 7 })).toEqual(['Exported 1 entry (7 to 7) to /mnt/audit, in 1 file.']);
    expect(exportReport(FOLDER, { files: 2, entries: 6200, firstId: 1, lastId: 6200 })).toEqual(['Exported 6,200 entries (1 to 6200) to /mnt/audit, in 2 files.']);
  });

  it('says that the factory cannot check where the folder is kept, and what changes for retention', () => {
    const set = folderSetMessage(FOLDER);
    expect(set[0]).toContain('/mnt/audit');
    expect(set.join(' ')).toContain('The factory cannot tell where that folder is kept');
    expect(set.join(' ')).toContain('removes audit entries only once they have been exported');
    expect(folderSetMessage(null).join(' ')).toContain('no longer exported');
  });
});
