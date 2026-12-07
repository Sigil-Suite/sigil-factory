// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  canonicalEntry,
  canonicalJson,
  CHAIN_VERSION,
  ChainVerifier,
  entryHash,
  explainStart,
  GENESIS_HASH,
  removalRecordOf,
  seal,
  verifyChain,
  type ChainedEntry,
  type ChainFields,
  type RemovalRecord,
} from './chain.js';

const AT = Date.UTC(2026, 10, 24, 12);

/** A chain of entries with IDs from `firstId`, each sealed onto the one before. */
function chain(entries: Partial<ChainFields>[], firstId = 1, previousHash: string | null = null): ChainedEntry[] {
  const sealed: ChainedEntry[] = [];
  let prev = previousHash;
  entries.forEach((given, index) => {
    const fields: ChainFields = { id: firstId + index, at: AT + index, actor: 'ana', action: 'queue.pause', target: null, detail: null, ...given };
    const entry = { ...fields, ...seal(prev, fields) };
    sealed.push(entry);
    prev = entry.hash;
  });
  return sealed;
}

/** What the retention policy writes before it removes `removed`. */
const removalDetail = (removed: ChainedEntry[]) => ({ entries: removed.length, from: 'a', to: 'b', firstId: removed[0]!.id, lastId: removed.at(-1)!.id, lastHash: removed.at(-1)!.hash });

describe('canonicalJson', () => {
  it('writes null, booleans, numbers and strings as JSON does', () => {
    expect(canonicalJson(null)).toBe('null');
    expect(canonicalJson(undefined)).toBe('null');
    expect(canonicalJson(true)).toBe('true');
    expect(canonicalJson(false)).toBe('false');
    expect(canonicalJson(0)).toBe('0');
    expect(canonicalJson(-1.5)).toBe('-1.5');
    expect(canonicalJson(1e21)).toBe('1e+21');
    expect(canonicalJson('a "quoted"\nline\\')).toBe('"a \\"quoted\\"\\nline\\\\"');
    expect(canonicalJson('é ✓')).toBe('"é ✓"');
  });

  it('writes a number that is not finite as null, as JSON.stringify does', () => {
    expect(canonicalJson(Number.NaN)).toBe('null');
    expect(canonicalJson(Number.POSITIVE_INFINITY)).toBe('null');
  });

  it('sorts the keys of every object, at every depth, and uses no white space', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: null } })).toBe('{"a":{"c":null,"d":[3,{"y":2,"z":1}]},"b":1}');
  });

  it('sorts keys by UTF-16 code unit: capitals before lower case, digits before both', () => {
    expect(canonicalJson({ b: 1, B: 2, 10: 3, 9: 4, a: 5 })).toBe('{"10":3,"9":4,"B":2,"a":5,"b":1}');
  });

  it('gives the same text whatever order the keys were written in', () => {
    expect(canonicalJson({ from: 'forever', to: '90 days' })).toBe(canonicalJson({ to: '90 days', from: 'forever' }));
  });

  it('keeps the order of an array', () => {
    expect(canonicalJson(['b', 'a'])).toBe('["b","a"]');
    expect(canonicalJson([])).toBe('[]');
    expect(canonicalJson({})).toBe('{}');
  });

  it('leaves out a key whose value is undefined and writes an undefined array member as null, as JSON.stringify does', () => {
    const value = { kept: 1, dropped: undefined, list: [undefined, 2] };
    expect(canonicalJson(value)).toBe('{"kept":1,"list":[null,2]}');
    expect(canonicalJson(value)).toBe(canonicalJson(JSON.parse(JSON.stringify(value))));
  });

  it('refuses what JSON cannot hold', () => {
    expect(() => canonicalJson(10n)).toThrow('A bigint cannot be written as JSON');
    expect(() => canonicalJson(() => 1)).toThrow(TypeError);
  });
});

describe('canonicalEntry', () => {
  const fields: ChainFields = { id: 7, at: 1795521600000, actor: 'ana', action: 'settings.retention', target: 'the audit log', detail: { to: '90 days', from: 'forever' } };

  it('writes version 1 as seven lines: the version, the ID, the time, then actor, action, target and detail as JSON', () => {
    expect(canonicalEntry(fields)).toBe('v1\n7\n1795521600000\n"ana"\n"settings.retention"\n"the audit log"\n{"from":"forever","to":"90 days"}');
  });

  it('writes a missing target and a missing detail as null, which is not the same as an empty one', () => {
    expect(canonicalEntry({ ...fields, target: null, detail: null })).toBe('v1\n7\n1795521600000\n"ana"\n"settings.retention"\nnull\nnull');
    expect(canonicalEntry({ ...fields, target: '', detail: {} })).toBe('v1\n7\n1795521600000\n"ana"\n"settings.retention"\n""\n{}');
    expect(canonicalEntry({ ...fields, target: 'null', detail: null })).toContain('\n"null"\nnull');
  });

  it('keeps a line feed inside a field from starting a new line', () => {
    expect(canonicalEntry({ ...fields, actor: 'ana\n"factory"' }).split('\n')).toHaveLength(7);
  });

  it('knows no other version', () => {
    expect(() => canonicalEntry(fields, 2)).toThrow('There is no audit encoding version 2');
  });
});

describe('entryHash', () => {
  // A fixed vector. If this fails, the encoding has changed and every stored entry would fail
  // its check: do not update the expected values, add a new version of the encoding instead.
  it('holds version 1 of the encoding to a fixed vector', () => {
    const first: ChainFields = { id: 1, at: 1795521600000, actor: 'setup', action: 'account.create', target: 'ana', detail: null };
    const second: ChainFields = { id: 2, at: 1795521660000, actor: 'ana', action: 'settings.repo', target: 'Contoso Labs/Contoso Web', detail: { setupCommands: ['npm ci'], enabled: true, note: 'café ✓' } };

    expect(CHAIN_VERSION).toBe(1);
    expect(GENESIS_HASH).toBe('0000000000000000000000000000000000000000000000000000000000000000');
    const firstHash = entryHash(GENESIS_HASH, first);
    expect(firstHash).toBe('a388b77aa23a66f8b3e4392bfd787f031095c62964653a8b13afe9036aaa5063');
    expect(canonicalEntry(second)).toBe('v1\n2\n1795521660000\n"ana"\n"settings.repo"\n"Contoso Labs/Contoso Web"\n{"enabled":true,"note":"café ✓","setupCommands":["npm ci"]}');
    expect(entryHash(firstHash, second)).toBe('028c492a4811c9e9d4e13aadc9deb6fc73225b38546cde8e6d1868e6ad8f6bc1');
  });

  it('changes when any field changes, and when the previous hash does', () => {
    const fields: ChainFields = { id: 3, at: AT, actor: 'ana', action: 'job.cancel', target: 'abc', detail: { reason: 'stuck' } };
    const hash = entryHash(GENESIS_HASH, fields);
    const changed: ChainFields[] = [
      { ...fields, id: 4 },
      { ...fields, at: AT + 1 },
      { ...fields, actor: 'bo' },
      { ...fields, action: 'job.retry' },
      { ...fields, target: null },
      { ...fields, detail: { reason: 'slow' } },
      { ...fields, detail: null },
    ];
    for (const other of changed) {
      expect(entryHash(GENESIS_HASH, other)).not.toBe(hash);
    }
    expect(entryHash('1'.repeat(64), fields)).not.toBe(hash);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('seals the first entry onto the genesis hash and each later one onto the hash before it', () => {
    const fields: ChainFields = { id: 1, at: AT, actor: 'ana', action: 'sign-in', target: null, detail: null };
    expect(seal(null, fields)).toEqual({ chainVersion: 1, prevHash: GENESIS_HASH, hash: entryHash(GENESIS_HASH, fields) });
    expect(seal('ab'.repeat(32), fields)).toEqual({ chainVersion: 1, prevHash: 'ab'.repeat(32), hash: entryHash('ab'.repeat(32), fields) });
  });
});

describe('removalRecordOf', () => {
  const record = { id: 9, at: AT, action: 'retention.audit', detail: { entries: 3, firstId: 1, lastId: 3, lastHash: 'aa' } };

  it('reads what the retention policy recorded', () => {
    expect(removalRecordOf(record)).toEqual({ id: 9, at: AT, entries: 3, firstId: 1, lastId: 3, lastHash: 'aa' });
  });

  it('reads a record from before the chain, which has no hash', () => {
    expect(removalRecordOf({ ...record, detail: { entries: 3, firstId: 1, lastId: 3 } })?.lastHash).toBeNull();
  });

  it('is nothing for any other entry, or for a record that does not make sense', () => {
    expect(removalRecordOf({ ...record, action: 'retention.apply' })).toBeNull();
    expect(removalRecordOf({ ...record, detail: null })).toBeNull();
    expect(removalRecordOf({ ...record, detail: 'text' })).toBeNull();
    expect(removalRecordOf({ ...record, detail: { entries: '3', firstId: 1, lastId: 3 } })).toBeNull();
    expect(removalRecordOf({ ...record, detail: { entries: 3, firstId: 1.5, lastId: 3 } })).toBeNull();
    expect(removalRecordOf({ ...record, detail: { entries: 3, firstId: 1, lastId: -3 } })).toBeNull();
    expect(removalRecordOf({ ...record, detail: { entries: 3, firstId: 4, lastId: 3 } })).toBeNull();
    // A record cannot remove itself, or anything after it.
    expect(removalRecordOf({ ...record, detail: { entries: 3, firstId: 1, lastId: 9 } })).toBeNull();
  });
});

describe('explainStart', () => {
  const record = (set: Partial<RemovalRecord>): RemovalRecord => ({ id: 50, at: AT, entries: 10, firstId: 1, lastId: 10, lastHash: 'h10', ...set });

  it('accepts a start that follows the last entry a record removed', () => {
    expect(explainStart({ id: 11, prevHash: 'h10' }, [record({})])).toEqual({ kind: 'pruned', firstId: 11, removed: 10, removedAt: AT, interrupted: false });
  });

  it('accepts a start inside the range a record set out to remove, as a removal that has not finished', () => {
    expect(explainStart({ id: 5, prevHash: 'h4' }, [record({})])).toEqual({ kind: 'pruned', firstId: 5, removed: 4, removedAt: AT, interrupted: true });
    expect(explainStart({ id: 10, prevHash: 'h9' }, [record({})])).toMatchObject({ removed: 9, interrupted: true });
  });

  it('reports the newest record that fits', () => {
    const records = [record({ id: 50, at: AT, firstId: 1, lastId: 10, lastHash: 'h10' }), record({ id: 80, at: AT + 5, entries: 6, firstId: 5, lastId: 10, lastHash: 'h10' })];
    expect(explainStart({ id: 11, prevHash: 'h10' }, records)).toMatchObject({ removed: 6, removedAt: AT + 5, interrupted: false });
  });

  it('refuses a start no record accounts for', () => {
    // The hash is not the one the record kept.
    expect(explainStart({ id: 11, prevHash: 'other' }, [record({})])).toBeNull();
    // Past the range, with entries missing that the record never named.
    expect(explainStart({ id: 14, prevHash: 'h13' }, [record({})])).toBeNull();
    // At the very start of the range: nothing of it has gone, so it explains nothing missing before it.
    expect(explainStart({ id: 4, prevHash: 'h3' }, [record({ firstId: 4, lastId: 10 })])).toBeNull();
    // The hash matches but the record claims to have removed entries after the start.
    expect(explainStart({ id: 11, prevHash: 'h10' }, [record({ firstId: 12, lastId: 20 })])).toBeNull();
    // A record from before the chain has no hash to match.
    expect(explainStart({ id: 11, prevHash: 'h10' }, [record({ lastHash: null })])).toBeNull();
    expect(explainStart({ id: 11, prevHash: 'h10' }, [])).toBeNull();
  });
});

describe('verifyChain', () => {
  it('finds an empty log intact', () => {
    expect(verifyChain([])).toEqual({ ok: true, entries: 0, firstId: null, lastId: null, lastHash: null, start: null, problem: null });
  });

  it('finds a chain from the first entry intact, and says what it covered', () => {
    const entries = chain([{}, { action: 'job.cancel', target: 'abc', detail: { b: 1, a: [1, 2] } }, {}]);
    expect(verifyChain(entries)).toEqual({ ok: true, entries: 3, firstId: 1, lastId: 3, lastHash: entries[2]!.hash, start: { kind: 'origin', firstId: 1 }, problem: null });
  });

  it('follows IDs, not times: a clock set back changes nothing', () => {
    expect(verifyChain(chain([{ at: AT }, { at: AT - 86_400_000 }, { at: AT - 5 }])).ok).toBe(true);
  });

  it('checks what is stored whatever order the keys of a detail come back in', () => {
    const [entry] = chain([{ detail: { from: 'forever', to: '90 days' } }]);
    expect(verifyChain([{ ...entry!, detail: { to: '90 days', from: 'forever' } }]).ok).toBe(true);
  });

  it.each([
    ['the actor', { actor: 'mallory' }],
    ['the action', { action: 'job.retry' }],
    ['the target', { target: 'other' }],
    ['the detail', { detail: { amount: 2 } }],
    ['the time', { at: AT - 1 }],
  ])('finds an entry edited in %s, at that entry', (_what, edit) => {
    const entries = chain([{}, { target: 'abc', detail: { amount: 1 } }, {}]);
    entries[1] = { ...entries[1]!, ...edit };
    expect(verifyChain(entries)).toMatchObject({ ok: false, entries: 1, start: null, problem: { kind: 'edited', id: 2 } });
  });

  it('finds an entry whose hash was replaced', () => {
    const entries = chain([{}, {}]);
    entries[0] = { ...entries[0]!, hash: 'f'.repeat(64) };
    expect(verifyChain(entries).problem).toEqual({ kind: 'edited', id: 1 });
  });

  it('finds an entry that was edited and given a new hash of its own, at the entry after it', () => {
    const entries = chain([{}, {}, {}]);
    const forged = { ...entries[1]!, actor: 'mallory' };
    entries[1] = { ...forged, hash: entryHash(forged.prevHash!, forged) };
    expect(verifyChain(entries).problem).toEqual({ kind: 'broken-link', id: 3, previousId: 2 });
  });

  it('finds a removed entry as a gap', () => {
    const entries = chain([{}, {}, {}, {}]);
    expect(verifyChain([entries[0]!, entries[3]!]).problem).toEqual({ kind: 'gap', id: 4, previousId: 1 });
  });

  it('finds an entry removed from the middle and the rest renumbered', () => {
    const entries = chain([{}, {}, {}]);
    expect(verifyChain([entries[0]!, { ...entries[2]!, id: 2 }]).problem).toEqual({ kind: 'edited', id: 2 });
  });

  it('finds an inserted entry: one with no hash, and one that carries a hash but does not follow', () => {
    const entries = chain([{}, {}]);
    const loose: ChainedEntry = { id: 3, at: AT, actor: 'mallory', action: 'sign-in', target: null, detail: null, chainVersion: null, prevHash: null, hash: null };
    expect(verifyChain([...entries, loose]).problem).toEqual({ kind: 'unsealed', id: 3 });

    const [forged] = chain([{ actor: 'mallory' }], 3);
    expect(verifyChain([...entries, forged!]).problem).toEqual({ kind: 'broken-link', id: 3, previousId: 2 });
  });

  it('finds reordered entries', () => {
    const entries = chain([{ action: 'a' }, { action: 'b' }, { action: 'c' }]);
    // The contents of two entries swapped under their IDs.
    const swapped = [entries[0]!, { ...entries[2]!, id: 2 }, { ...entries[1]!, id: 3 }];
    expect(verifyChain(swapped).problem).toEqual({ kind: 'edited', id: 2 });
    // The rows themselves out of order.
    expect(verifyChain([entries[0]!, entries[2]!, entries[1]!]).problem).toEqual({ kind: 'gap', id: 3, previousId: 1 });
    expect(verifyChain([entries[1]!, entries[0]!]).problem).toEqual({ kind: 'broken-link', id: 1, previousId: 2 });
  });

  it('refuses an entry hashed with an encoding it does not know', () => {
    const entries = chain([{}, {}]);
    entries[1] = { ...entries[1]!, chainVersion: 2 };
    expect(verifyChain(entries).problem).toEqual({ kind: 'unknown-version', id: 2, version: 2 });
  });

  it('stops at the first problem and ignores what is pushed after it', () => {
    const entries = chain([{}, {}, {}, {}]);
    entries[1] = { ...entries[1]!, actor: 'mallory' };
    const verifier = new ChainVerifier();
    expect(verifier.push(entries.slice(0, 2))).toEqual({ kind: 'edited', id: 2 });
    expect(verifier.push(entries.slice(2))).toEqual({ kind: 'edited', id: 2 });
    expect(verifier.finish()).toMatchObject({ ok: false, entries: 1, lastId: 1 });
  });

  it('gives the same verdict however the entries are paged', () => {
    const entries = chain(Array.from({ length: 25 }, () => ({})));
    const verifier = new ChainVerifier();
    for (let start = 0; start < entries.length; start += 7) {
      expect(verifier.push(entries.slice(start, start + 7))).toBeNull();
    }
    expect(verifier.finish()).toEqual(verifyChain(entries));
  });

  describe('a log the retention policy has removed entries from', () => {
    /** Entries 1 to `removed` gone, after a record of that at the end of the log. */
    const pruned = (total: number, removed: number) => {
      const before = chain(Array.from({ length: total }, () => ({})));
      const [record] = chain([{ at: AT + 1000, actor: 'factory', action: 'retention.audit', detail: removalDetail(before.slice(0, removed)) }], total + 1, before.at(-1)!.hash);
      return { before, record: record!, kept: [...before.slice(removed), record!] };
    };

    it('accepts a start that the removal record anchors, and says how many entries went and when', () => {
      const { kept } = pruned(6, 4);
      expect(verifyChain(kept)).toMatchObject({
        ok: true,
        entries: 3,
        firstId: 5,
        lastId: 7,
        start: { kind: 'pruned', firstId: 5, removed: 4, removedAt: AT + 1000, interrupted: false },
        problem: null,
      });
    });

    it('accepts a log of which only the removal record is left', () => {
      const { record } = pruned(3, 3);
      expect(verifyChain([record])).toMatchObject({ ok: true, entries: 1, start: { kind: 'pruned', firstId: 4, removed: 3 } });
    });

    it('accepts a removal that was stopped part way: the record claims more than has gone', () => {
      const { before, record } = pruned(6, 4);
      // Only entries 1 and 2 went before the run was stopped.
      expect(verifyChain([...before.slice(2), record])).toMatchObject({ ok: true, entries: 5, start: { kind: 'pruned', firstId: 3, removed: 2, interrupted: true } });
    });

    it('accepts the log after the next run has recorded and removed the rest', () => {
      const { before, record } = pruned(6, 4);
      const [second] = chain([{ at: AT + 2000, actor: 'factory', action: 'retention.audit', detail: removalDetail(before.slice(2, 4)) }], 8, record.hash);
      expect(verifyChain([...before.slice(4), record, second!])).toMatchObject({ ok: true, start: { kind: 'pruned', firstId: 5, removed: 2, removedAt: AT + 2000, interrupted: false } });
    });

    it('refuses entries missing at the start with no record of a removal', () => {
      const entries = chain([{}, {}, {}, {}]);
      expect(verifyChain(entries.slice(2))).toMatchObject({ ok: false, entries: 2, start: null, problem: { kind: 'missing-start', id: 3 } });
    });

    it('refuses more missing at the start than the record accounts for', () => {
      const { kept } = pruned(6, 3);
      expect(verifyChain(kept.slice(1)).problem).toEqual({ kind: 'missing-start', id: 5 });
    });

    it('refuses an entry missing from the middle even when a removal is recorded', () => {
      const { kept } = pruned(8, 3);
      expect(verifyChain([kept[0]!, ...kept.slice(2)]).problem).toEqual({ kind: 'gap', id: 6, previousId: 4 });
    });

    it('refuses a removal record that was edited to cover more', () => {
      const { before, kept } = pruned(6, 3);
      const record = kept.at(-1)!;
      const forged = { ...record, detail: removalDetail(before.slice(0, 5)) };
      expect(verifyChain([...before.slice(5), forged]).problem).toEqual({ kind: 'edited', id: 7 });
    });
  });
});
