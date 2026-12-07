// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { conflictNote, directoryChanges, formerNamesAfter, missingNames, type KnownEntry, type ListedEntry } from './renames.js';

const known = (name: string, adoId: string | null = null): KnownEntry => ({ name, adoId });
const listed = (name: string, id: string): ListedEntry => ({ name, id });

describe('directoryChanges', () => {
  it('changes nothing when every entry is known by its ID under the same name', () => {
    expect(directoryChanges([known('A', '1'), known('B', '2')], [listed('A', '1'), listed('B', '2')])).toEqual([]);
  });

  it('leaves new entries to be added', () => {
    expect(directoryChanges([known('A', '1')], [listed('A', '1'), listed('B', '2')])).toEqual([]);
  });

  it('gives an entry known only by name the ID listed for that name, whatever its case', () => {
    expect(directoryChanges([known('Contoso Labs')], [listed('contoso labs', '1')])).toEqual([{ kind: 'identify', name: 'Contoso Labs', adoId: '1' }]);
  });

  it('gives a name whose ID is no longer listed to the new entry that has it', () => {
    expect(directoryChanges([known('A', 'gone')], [listed('A', 'new')])).toEqual([{ kind: 'identify', name: 'A', adoId: 'new' }]);
  });

  it('identifies nobody when two entries have the name', () => {
    expect(directoryChanges([known('repo'), known('Repo')], [listed('Repo', '1')])).toEqual([]);
  });

  it('does not take a name from an entry whose ID is listed under another name', () => {
    expect(directoryChanges([known('A', '1')], [listed('B', '1'), listed('A', '2')])).toEqual([{ kind: 'rename', from: 'A', to: 'B', adoId: '1' }]);
  });

  it('renames an entry whose ID is listed under another name, a change of case included', () => {
    expect(directoryChanges([known('Old', '1'), known('sandbox', '2')], [listed('New', '1'), listed('Sandbox', '2')])).toEqual([
      { kind: 'rename', from: 'Old', to: 'New', adoId: '1' },
      { kind: 'rename', from: 'sandbox', to: 'Sandbox', adoId: '2' },
    ]);
  });

  it('renames along a chain, freeing each name before it is taken', () => {
    expect(directoryChanges([known('A', '1'), known('B', '2')], [listed('B', '1'), listed('C', '2')])).toEqual([
      { kind: 'rename', from: 'B', to: 'C', adoId: '2' },
      { kind: 'rename', from: 'A', to: 'B', adoId: '1' },
    ]);
  });

  it('does not rename onto a name the factory has for an entry that keeps it', () => {
    expect(directoryChanges([known('Old', '1'), known('New')], [listed('New', '1')])).toEqual([{ kind: 'conflict', from: 'Old', to: 'New', adoId: '1', holder: 'New' }]);
    expect(directoryChanges([known('Old', '1'), known('new', 'gone')], [listed('New', '1')])).toEqual([{ kind: 'conflict', from: 'Old', to: 'New', adoId: '1', holder: 'new' }]);
  });

  it('does not rename two entries that trade names', () => {
    expect(directoryChanges([known('A', '1'), known('B', '2')], [listed('B', '1'), listed('A', '2')])).toEqual([
      { kind: 'conflict', from: 'A', to: 'B', adoId: '1', holder: 'B' },
      { kind: 'conflict', from: 'B', to: 'A', adoId: '2', holder: 'A' },
    ]);
  });
});

describe('missingNames', () => {
  it('names an entry listed neither by its ID nor by its name', () => {
    expect(missingNames([known('Gone', '1'), known('Kept', '2')], [listed('Kept', '2')])).toEqual(['Gone']);
  });

  it('names an entry known by name only that is not listed', () => {
    expect(missingNames([known('Contoso Labs')], [listed('Sigil Factory', '9')])).toEqual(['Contoso Labs']);
  });

  it('does not name an entry listed by its ID under another name, which is being renamed', () => {
    expect(missingNames([known('Old', '1')], [listed('New', '1')])).toEqual([]);
  });

  it('does not name an entry listed by its name, in any case, with another ID or none known', () => {
    expect(missingNames([known('Sandbox', '1'), known('Reference')], [listed('sandbox', '2'), listed('REFERENCE', '3')])).toEqual([]);
  });

  it('names every entry when nothing is listed, and none when nothing is known', () => {
    expect(missingNames([known('A', '1'), known('B')], [])).toEqual(['A', 'B']);
    expect(missingNames([], [listed('A', '1')])).toEqual([]);
  });
});

describe('formerNamesAfter', () => {
  it('adds the old name once, and leaves out the new one', () => {
    expect(formerNamesAfter([], 'A', 'B')).toEqual(['A']);
    expect(formerNamesAfter(['A', 'B'], 'C', 'b')).toEqual(['A', 'C']);
    expect(formerNamesAfter(['A'], 'a', 'B')).toEqual(['A']);
  });
});

describe('conflictNote', () => {
  const change = { kind: 'conflict', from: 'Old', to: 'New', adoId: '1', holder: 'new' } as const;

  it('names a project or a repo in its project', () => {
    expect(conflictNote(change, null)).toBe('The project "Old" is called "New" in Azure DevOps now, but the factory already has a project called "new", so it has not been renamed.');
    expect(conflictNote(change, 'Contoso Labs')).toBe('The repo "Old" in "Contoso Labs" is called "New" in Azure DevOps now, but the factory already has a repo called "new", so it has not been renamed.');
  });
});
