// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { AuditChainStart } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import { seal, type ChainedEntry, type ChainFields } from './chain.js';
import {
  checkpointFileName,
  checkpointText,
  compareWithDatabase,
  exportedThrough,
  exportFileName,
  exportFilesIn,
  exportLine,
  parseCheckpoint,
  parseExportFileName,
  parseExportLine,
  planExport,
  readExportFile,
  type Checkpoint,
  type ExportPlan,
} from './export-plan.js';

const AT = Date.UTC(2026, 10, 24, 12);
type Sealed = ChainedEntry & { chainVersion: number; prevHash: string; hash: string };

function chain(entries: Partial<ChainFields>[], firstId = 1, previousHash: string | null = null): Sealed[] {
  const sealed: Sealed[] = [];
  let prev = previousHash;
  entries.forEach((given, index) => {
    const fields: ChainFields = { id: firstId + index, at: AT + index, actor: 'ana', action: 'queue.pause', target: null, detail: null, ...given };
    const entry = { ...fields, ...seal(prev, fields) };
    sealed.push(entry);
    prev = entry.hash;
  });
  return sealed;
}
const plain = (count: number) => Array.from({ length: count }, () => ({}));
const written = (plan: ExportPlan) => {
  if (plan.action !== 'write') {
    throw new Error(`Expected something to write, got ${JSON.stringify(plan)}`);
  }
  return plan;
};
const through = (entries: Sealed[]) => ({ lastId: entries.at(-1)!.id, lastHash: entries.at(-1)!.hash });

describe('export file names', () => {
  it('names a file after its first and last entry, padded so that names sort in the order of the log', () => {
    expect(exportFileName(1, 250)).toBe('audit-000000000001-000000000250.jsonl');
    expect(checkpointFileName(1, 250)).toBe('audit-000000000001-000000000250.checkpoint.json');
    const names = [exportFileName(1000, 1200), exportFileName(9, 10), exportFileName(11, 999), exportFileName(1, 8)];
    expect([...names].sort()).toEqual([exportFileName(1, 8), exportFileName(9, 10), exportFileName(11, 999), exportFileName(1000, 1200)]);
  });

  it('never gives two different runs of entries the same name', () => {
    expect(exportFileName(1, 12)).not.toBe(exportFileName(11, 2));
    expect(exportFileName(1, 5)).not.toBe(exportFileName(1, 6));
  });

  it('keeps an ID longer than the padding whole', () => {
    expect(parseExportFileName(exportFileName(1, 1234567890123))).toMatchObject({ firstId: 1, lastId: 1234567890123 });
  });

  it('reads a name back', () => {
    expect(parseExportFileName('audit-000000000001-000000000250.jsonl')).toEqual({ kind: 'entries', name: 'audit-000000000001-000000000250.jsonl', firstId: 1, lastId: 250 });
    expect(parseExportFileName('audit-000000000251-000000000251.checkpoint.json')).toEqual({ kind: 'checkpoint', name: 'audit-000000000251-000000000251.checkpoint.json', firstId: 251, lastId: 251 });
  });

  it('takes no other file for one of its own', () => {
    for (const name of ['notes.txt', 'audit-1-250.jsonl', 'audit-000000000001-000000000250.json', 'audit-000000000001-000000000250.jsonl.bak', 'x-audit-000000000001-000000000250.jsonl', 'audit-000000000009-000000000003.jsonl', 'audit-000000000000-000000000003.jsonl']) {
      expect(parseExportFileName(name), name).toBeNull();
    }
  });

  it('picks its files out of a folder, each kind in the order of the log', () => {
    const found = exportFilesIn(['.DS_Store', exportFileName(11, 20), checkpointFileName(11, 20), exportFileName(1, 10), checkpointFileName(1, 10), exportFileName(1, 4), 'desktop.ini']);
    expect(found.entries.map((file) => [file.firstId, file.lastId])).toEqual([[1, 4], [1, 10], [11, 20]]);
    expect(found.checkpoints.map((file) => file.name)).toEqual([checkpointFileName(1, 10), checkpointFileName(11, 20)]);
  });
});

describe('an exported entry', () => {
  const [entry] = chain([{ actor: 'ana "the" admin', action: 'settings.repo', target: 'Contoso Labs/Contoso Web', detail: { enabled: true, commands: ['npm ci'] } }], 7, 'ab'.repeat(32));

  it('is one line of JSON with its fields always in the same order, hashes included', () => {
    const line = exportLine(entry!);
    expect(line).toBe(
      `{"id":7,"at":${AT},"actor":"ana \\"the\\" admin","action":"settings.repo","target":"Contoso Labs/Contoso Web","detail":{"enabled":true,"commands":["npm ci"]},"chainVersion":1,"prevHash":"${'ab'.repeat(32)}","hash":"${entry!.hash}"}`,
    );
    expect(line).not.toContain('\n');
  });

  it('reads back as the entry it was', () => {
    expect(parseExportLine(exportLine(entry!))).toEqual(entry);
    const [bare] = chain([{}]);
    expect(parseExportLine(exportLine(bare!))).toEqual(bare);
  });

  it('is not read from a line that is not an entry', () => {
    const good = JSON.parse(exportLine(entry!)) as Record<string, unknown>;
    expect(parseExportLine('')).toBeNull();
    expect(parseExportLine('not json')).toBeNull();
    expect(parseExportLine('null')).toBeNull();
    expect(parseExportLine('[]')).toBeNull();
    for (const broken of [{ id: '7' }, { at: 1.5 }, { actor: null }, { action: 3 }, { target: 3 }, { chainVersion: null }, { prevHash: null }, { hash: undefined }]) {
      expect(parseExportLine(JSON.stringify({ ...good, ...broken })), JSON.stringify(broken)).toBeNull();
    }
  });
});

describe('a checkpoint', () => {
  const checkpoint: Checkpoint = { version: 1, file: exportFileName(1, 3), firstId: 1, lastId: 3, lastHash: 'cd'.repeat(32), entries: 3, exportedAt: new Date(AT).toISOString(), sha256: 'ef'.repeat(32) };

  it('reads back as it was written', () => {
    expect(parseCheckpoint(checkpointText(checkpoint))).toEqual(checkpoint);
    expect(checkpointText(checkpoint).endsWith('}\n')).toBe(true);
  });

  it('is not read from anything else', () => {
    expect(parseCheckpoint('')).toBeNull();
    expect(parseCheckpoint('3')).toBeNull();
    expect(parseCheckpoint('null')).toBeNull();
    for (const broken of [{ version: 2 }, { file: 1 }, { firstId: '1' }, { lastId: 1.5 }, { lastHash: null }, { entries: 'three' }, { exportedAt: AT }, { sha256: null }]) {
      expect(parseCheckpoint(JSON.stringify({ ...checkpoint, ...broken })), JSON.stringify(broken)).toBeNull();
    }
  });

  it('says how far the export has got: the checkpoint that reaches furthest, whatever order they come in', () => {
    const later = { ...checkpoint, firstId: 4, lastId: 9 };
    expect(exportedThrough([])).toBeNull();
    expect(exportedThrough([checkpoint])).toBe(checkpoint);
    expect(exportedThrough([later, checkpoint])).toBe(later);
    expect(exportedThrough([checkpoint, later])).toBe(later);
  });
});

describe('planExport', () => {
  it('writes nothing when there is nothing new', () => {
    expect(planExport(null, [], null, AT)).toEqual({ action: 'nothing' });
    expect(planExport({ lastId: 9, lastHash: 'aa' }, [], 1, AT)).toEqual({ action: 'nothing' });
  });

  it('writes everything there is the first time, with a checkpoint that says what the file holds', () => {
    const entries = chain(plain(3));
    const plan = written(planExport(null, entries, 1, AT));

    expect(plan.fileName).toBe('audit-000000000001-000000000003.jsonl');
    expect(plan.checkpointName).toBe('audit-000000000001-000000000003.checkpoint.json');
    expect(plan.content).toBe(entries.map((entry) => `${exportLine(entry)}\n`).join(''));
    expect(plan.checkpoint).toMatchObject({ version: 1, file: plan.fileName, firstId: 1, lastId: 3, lastHash: entries[2]!.hash, entries: 3, exportedAt: new Date(AT).toISOString() });
    expect(plan.checkpoint.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('gives the same bytes for the same entries every time', () => {
    const entries = chain([{ detail: { b: 1, a: 2 } }, {}]);
    expect(written(planExport(null, entries, 1, AT)).content).toBe(written(planExport(null, entries, 1, AT + 5000)).content);
  });

  it('carries on from the last exported entry', () => {
    const entries = chain(plain(5));
    const plan = written(planExport(through(entries.slice(0, 3)), entries.slice(3), 1, AT));
    expect(plan.fileName).toBe(exportFileName(4, 5));
    expect(plan.checkpoint).toMatchObject({ firstId: 4, lastId: 5, entries: 2 });
  });

  it('does not export the record of an export on its own, so a quiet log is not exported again every run', () => {
    const entries = chain([{}, {}, { actor: 'factory', action: 'audit.export', detail: { files: 1 } }]);
    expect(planExport(through(entries.slice(0, 2)), entries.slice(2), 1, AT)).toEqual({ action: 'nothing' });
    // Nor several of them, from several folders or runs.
    const more = chain([{ action: 'audit.export' }, { action: 'audit.export' }], 4, entries[2]!.hash);
    expect(planExport(through(entries.slice(0, 2)), [entries[2]!, ...more], 1, AT)).toEqual({ action: 'nothing' });
  });

  it('exports the record of an export with the next entry of any other kind', () => {
    const entries = chain([{}, {}, { actor: 'factory', action: 'audit.export' }, { action: 'sign-in' }]);
    const plan = written(planExport(through(entries.slice(0, 2)), entries.slice(2), 1, AT));
    expect(plan.checkpoint).toMatchObject({ firstId: 3, lastId: 4, entries: 2 });
  });

  it('refuses when the database no longer carries on from what was exported', () => {
    const exported = chain(plain(3));
    // The whole chain was rewritten: every entry checks out, but the fourth follows a different third.
    const rewritten = chain([{ actor: 'mallory' }, {}, {}, {}]);
    expect(planExport(through(exported), rewritten.slice(3), 1, AT)).toEqual({
      action: 'refuse',
      reason: 'Entry 4 does not follow entry 3 as it was exported: the database was changed after the last export.',
    });
  });

  it('refuses new entries that do not check out among themselves', () => {
    const entries = chain(plain(4));
    const edited = [entries[2]!, { ...entries[3]!, actor: 'mallory' }];
    expect(planExport(through(entries.slice(0, 2)), edited, 1, AT)).toEqual({ action: 'refuse', reason: 'Entry 4 does not match its hash: it was changed after it was written.' });
    const unsealed = [{ ...entries[0]!, chainVersion: null, prevHash: null, hash: null }];
    expect(planExport(null, unsealed, 1, AT)).toMatchObject({ action: 'refuse', reason: 'Entry 1 has no hash: it was not written by the factory.' });
  });

  it('refuses when entries after the last exported one are missing', () => {
    const entries = chain(plain(6));
    expect(planExport(through(entries.slice(0, 2)), entries.slice(4), 1, AT)).toEqual({ action: 'refuse', reason: 'Entries 3 to 4 are missing from the database and were never exported.' });
  });

  it('carries on from the oldest entry left when the retention policy removed entries that were never exported', () => {
    const entries = chain(plain(6));
    const plan = written(planExport(through(entries.slice(0, 2)), entries.slice(4), 5, AT));
    expect(plan.checkpoint).toMatchObject({ firstId: 5, lastId: 6 });
  });
});

describe('readExportFile', () => {
  const entries = chain(plain(3), 4, 'ab'.repeat(32));
  const plan = written(planExport(null, entries, 4, AT));
  const file = parseExportFileName(plan.fileName)!;
  const problemOf = (content: string, checkpoint: Checkpoint | null = plan.checkpoint, as = file) => {
    const read = readExportFile(as, content, checkpoint);
    return 'problem' in read ? read.problem : null;
  };

  it('reads the entries of a file that is as it was written, with or without its checkpoint', () => {
    expect(readExportFile(file, plan.content, plan.checkpoint)).toEqual({ entries });
    expect(readExportFile(file, plan.content, null)).toEqual({ entries });
  });

  it('finds a file that was cut short', () => {
    expect(problemOf(plan.content.slice(0, -10))).toEqual({ kind: 'export-damaged', file: plan.fileName, reason: 'it does not end with a complete line' });
    expect(problemOf('')).toMatchObject({ reason: 'it does not hold the entries its name says' });
  });

  it('finds a line that is not an entry', () => {
    expect(problemOf(`${exportLine(entries[0]!)}\nnot an entry\n`)).toMatchObject({ kind: 'export-damaged', reason: 'line 2 is not an audit entry' });
  });

  it('finds a file that does not hold the entries its name says', () => {
    const lines = plan.content.split('\n');
    expect(problemOf(`${lines.slice(0, 2).join('\n')}\n`, null)).toMatchObject({ reason: 'it does not hold the entries its name says' });
    expect(problemOf(plan.content, null, parseExportFileName(exportFileName(3, 6))!)).toMatchObject({ reason: 'it does not hold the entries its name says' });
    expect(problemOf('\n', null)).toMatchObject({ reason: 'line 1 is not an audit entry' });
  });

  it('finds an entry that was edited in the file', () => {
    expect(problemOf(plan.content.replace('"ana"', '"bob"'), null)).toEqual({
      kind: 'export-damaged',
      file: plan.fileName,
      reason: 'inside it, Entry 4 does not match its hash: it was changed after it was written',
    });
  });

  it('finds a file that is not what its checkpoint says', () => {
    for (const wrong of [{ sha256: '0'.repeat(64) }, { entries: 4 }, { lastHash: 'ff' }, { firstId: 3 }, { lastId: 7 }]) {
      expect(problemOf(plan.content, { ...plan.checkpoint, ...wrong }), JSON.stringify(wrong)).toMatchObject({ kind: 'export-damaged', reason: 'it does not match its checkpoint' });
    }
  });
});

describe('compareWithDatabase', () => {
  const exported = chain(plain(4)).map(({ id, hash }) => ({ id, hash }));
  const present = (rows: { id: number; hash: string | null }[]) => new Map(rows.map((row) => [row.id, row.hash]));
  const origin: AuditChainStart = { kind: 'origin', firstId: 1 };
  const prunedAt = (firstId: number): AuditChainStart => ({ kind: 'pruned', firstId, removed: firstId - 1, removedAt: AT, interrupted: false });

  it('finds nothing wrong when every exported entry is in the database with the same hash', () => {
    expect(compareWithDatabase('f', exported, present(exported), origin)).toBeNull();
    expect(compareWithDatabase('f', [], present([]), null)).toBeNull();
  });

  it('finds an entry whose hash is no longer what was exported, which is how a rewritten chain shows', () => {
    const rewritten = exported.map((entry) => ({ ...entry, hash: `${entry.hash.slice(0, 60)}beef` }));
    expect(compareWithDatabase('audit-x.jsonl', exported, present(rewritten), origin)).toEqual({ kind: 'export-mismatch', id: 1, file: 'audit-x.jsonl' });
    expect(compareWithDatabase('f', exported, present([...exported.slice(0, 2), rewritten[2]!, exported[3]!]), origin)).toMatchObject({ kind: 'export-mismatch', id: 3 });
    expect(compareWithDatabase('f', exported, present([{ id: 1, hash: null }, ...exported.slice(1)]), origin)).toMatchObject({ kind: 'export-mismatch', id: 1 });
  });

  it('accepts exported entries the retention policy has removed, when the start of the log is anchored', () => {
    expect(compareWithDatabase('f', exported, present(exported.slice(2)), prunedAt(3))).toBeNull();
    expect(compareWithDatabase('f', exported, present([]), prunedAt(5))).toBeNull();
  });

  it('finds an exported entry that is missing with nothing to account for it', () => {
    // The log claims to start from its first entry, further on than the export did.
    expect(compareWithDatabase('f', exported, present(exported.slice(2)), { kind: 'origin', firstId: 3 })).toEqual({ kind: 'export-missing', id: 1, file: 'f' });
    // The newest entries were cut off.
    expect(compareWithDatabase('f', exported, present(exported.slice(0, 3)), origin)).toEqual({ kind: 'export-missing', id: 4, file: 'f' });
    // Missing from the kept part of a pruned log.
    expect(compareWithDatabase('f', exported, present([exported[2]!]), prunedAt(3))).toEqual({ kind: 'export-missing', id: 4, file: 'f' });
    // The database is empty.
    expect(compareWithDatabase('f', exported, present([]), null)).toEqual({ kind: 'export-missing', id: 1, file: 'f' });
  });
});
