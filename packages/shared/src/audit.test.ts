// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { auditHeldBackText, auditProblemText, auditVerificationText, type AuditProblem, type AuditVerification } from './audit.js';

const AT = Date.UTC(2026, 10, 24, 12);
const result = (set: Partial<AuditVerification> = {}): AuditVerification => ({ at: AT, ok: true, entries: 120, firstId: 1, lastId: 120, start: { kind: 'origin', firstId: 1 }, problem: null, against: null, ...set });

describe('auditProblemText', () => {
  const cases: [AuditProblem, string][] = [
    [{ kind: 'edited', id: 12 }, 'Entry 12 does not match its hash: it was changed after it was written.'],
    [{ kind: 'broken-link', id: 12, previousId: 11 }, 'Entry 12 does not follow entry 11: an entry was inserted, removed or reordered here.'],
    [{ kind: 'gap', id: 14, previousId: 12 }, 'Entry 13 is missing.'],
    [{ kind: 'gap', id: 20, previousId: 12 }, 'Entries 13 to 19 are missing.'],
    [{ kind: 'unsealed', id: 12 }, 'Entry 12 has no hash: it was not written by the factory.'],
    [{ kind: 'unknown-version', id: 12, version: 3 }, 'Entry 12 was hashed with encoding version 3, which this version of the factory cannot check.'],
    [{ kind: 'missing-start', id: 40 }, 'The log starts at entry 40, and nothing records the removal of the entries before it.'],
    [{ kind: 'export-mismatch', id: 7, file: 'audit-a.jsonl' }, 'Entry 7 is not what was exported in audit-a.jsonl: the database was changed after the export.'],
    [{ kind: 'export-missing', id: 7, file: 'audit-a.jsonl' }, 'Entry 7 was exported in audit-a.jsonl but is no longer in the database, and the retention policy did not remove it.'],
    [{ kind: 'export-damaged', file: 'audit-a.jsonl', reason: 'it does not match its checkpoint' }, 'The export file audit-a.jsonl is not as it was written: it does not match its checkpoint.'],
  ];

  it.each(cases)('says what is wrong and where: %j', (problem, text) => {
    expect(auditProblemText(problem)).toBe(text);
  });
});

describe('auditVerificationText', () => {
  it('says that every entry checks out, with how many', () => {
    expect(auditVerificationText(result())).toBe('All 120 entries check out.');
    expect(auditVerificationText(result({ entries: 12_500 }))).toBe('All 12,500 entries check out.');
    expect(auditVerificationText(result({ entries: 1 }))).toBe('The 1 entry checks out.');
  });

  it('says so when the log is empty', () => {
    expect(auditVerificationText(result({ entries: 0, firstId: null, lastId: null, start: null }))).toBe('The audit log is empty.');
  });

  it('says where a log starts after the retention policy removed entries, apart from an unexplained gap', () => {
    expect(auditVerificationText(result({ entries: 80, firstId: 41, start: { kind: 'pruned', firstId: 41, removed: 40, removedAt: AT, interrupted: false } }))).toBe(
      'All 80 entries check out. The log starts at entry 41; 40 earlier entries were removed under the retention policy on 2026-11-24.',
    );
    expect(auditVerificationText(result({ start: { kind: 'pruned', firstId: 2, removed: 1, removedAt: AT, interrupted: false } }))).toContain('1 earlier entry was removed under the retention policy');
  });

  it('says so when that removal has not finished', () => {
    expect(auditVerificationText(result({ start: { kind: 'pruned', firstId: 3, removed: 2, removedAt: AT, interrupted: true } }))).toBe(
      'All 120 entries check out. The log starts at entry 3; 2 earlier entries were removed under the retention policy on 2026-11-24. That removal has not finished; the next run of the policy completes it.',
    );
  });

  it('writes the date the way it is asked to', () => {
    const text = auditVerificationText(result({ start: { kind: 'pruned', firstId: 3, removed: 2, removedAt: AT, interrupted: false } }), () => '24 November');
    expect(text).toContain('on 24 November.');
  });

  it('says what the database was compared with', () => {
    expect(auditVerificationText(result({ against: { folder: '/mnt/audit', files: 2, entries: 118 } }))).toBe('All 120 entries check out. The database agrees with the 118 entries exported to /mnt/audit.');
    expect(auditVerificationText(result({ against: { folder: '/mnt/audit', files: 1, entries: 1 } }))).toContain('agrees with the 1 entry exported to');
    expect(auditVerificationText(result({ against: { folder: '/mnt/audit', files: 0, entries: 0 } }))).toBe('All 120 entries check out. Nothing has been exported to /mnt/audit yet.');
  });

  it('says only what is wrong when there is a problem', () => {
    expect(auditVerificationText(result({ ok: false, start: null, problem: { kind: 'edited', id: 12 }, against: { folder: '/mnt/audit', files: 0, entries: 0 } }))).toBe(
      'Entry 12 does not match its hash: it was changed after it was written.',
    );
  });
});

describe('auditHeldBackText', () => {
  it('says how many entries wait for the export', () => {
    expect(auditHeldBackText(1)).toBe('1 audit entry is past the period but has not been exported yet, so it is kept until the next export.');
    expect(auditHeldBackText(1200)).toBe('1,200 audit entries are past the period but have not been exported yet, so they are kept until the next export.');
  });
});
