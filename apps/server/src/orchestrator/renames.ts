// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0

/** A project or a repo as the factory has it: its name, and its Azure DevOps ID once discovery has seen it. */
export interface KnownEntry {
  name: string;
  adoId: string | null;
}

/** A project or a repo as Azure DevOps lists it. */
export interface ListedEntry {
  id: string;
  name: string;
}

/**
 * What discovery does to bring the factory's projects (or one project's repos) in step with
 * Azure DevOps, besides adding new ones:
 * - `identify`: an entry the factory knows only by name is given the ID Azure DevOps lists for that name;
 * - `rename`: an entry whose ID Azure DevOps now lists under another name takes that name;
 * - `conflict`: such a rename cannot be made, because the factory already has an entry of the
 *   new name (`holder`) that is not being renamed away. Nothing is changed; a person decides.
 */
export type DirectoryChange =
  | { kind: 'identify'; name: string; adoId: string }
  | { kind: 'rename'; from: string; to: string; adoId: string }
  | { kind: 'conflict'; from: string; to: string; adoId: string; holder: string };

/** Azure DevOps names are unique without regard to case, so two names that differ only in case are one. */
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * The changes that bring `known` in step with `listed`, in the order they are to be made: each
 * rename comes after any rename that frees the name it takes, so two entries can trade places
 * along a chain. An entry Azure DevOps no longer lists is left as it is, except that its name
 * goes to a new entry of the same name: a repo deleted and made again under its old name keeps
 * its settings, as it did before the factory knew IDs.
 */
export function directoryChanges(known: readonly KnownEntry[], listed: readonly ListedEntry[]): DirectoryChange[] {
  const listedIds = new Set(listed.map((entry) => entry.id));
  // The names as they will be once the changes so far are made, by the entry's current name.
  const names = new Map(known.map((entry) => [entry.name, entry.name]));
  const changes: DirectoryChange[] = [];
  const pending: { from: string; to: string; adoId: string }[] = [];

  for (const entry of listed) {
    const byId = known.find((candidate) => candidate.adoId === entry.id);
    if (byId) {
      if (byId.name !== entry.name) {
        pending.push({ from: byId.name, to: entry.name, adoId: entry.id });
      }
      continue;
    }
    // Known by name only, or by a name whose ID Azure DevOps no longer lists: the name wins.
    const byName = known.find((candidate) => sameName(candidate.name, entry.name) && (candidate.adoId === null || !listedIds.has(candidate.adoId)));
    if (byName && !known.some((candidate) => candidate !== byName && sameName(candidate.name, entry.name))) {
      changes.push({ kind: 'identify', name: byName.name, adoId: entry.id });
    }
  }

  // Make each rename whose new name is free, until none can be made; what is left cannot.
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const rename of [...pending]) {
      const holder = [...names].find(([current, name]) => current !== rename.from && sameName(name, rename.to));
      if (holder) {
        continue;
      }
      changes.push({ kind: 'rename', ...rename });
      names.set(rename.from, rename.to);
      pending.splice(pending.indexOf(rename), 1);
      progressed = true;
    }
  }
  for (const rename of pending) {
    const holder = [...names].find(([current, name]) => current !== rename.from && sameName(name, rename.to))!;
    changes.push({ kind: 'conflict', ...rename, holder: holder[1] });
  }
  return changes;
}

/**
 * The names of the entries in `known` that Azure DevOps no longer lists: neither by their ID nor
 * by their name. One listed by ID under another name is being renamed, and one listed by name is
 * identified (`directoryChanges`), so neither is missing.
 */
export function missingNames(known: readonly KnownEntry[], listed: readonly ListedEntry[]): string[] {
  return known
    .filter((entry) => !listed.some((each) => (entry.adoId !== null && each.id === entry.adoId) || sameName(each.name, entry.name)))
    .map((entry) => entry.name);
}

/** The names an entry was known by before, once it takes `to`: the old name added, the new one left out, each once. */
export function formerNamesAfter(former: readonly string[], from: string, to: string): string[] {
  const kept = [...former, from].filter((name) => !sameName(name, to));
  return kept.filter((name, index) => kept.findIndex((other) => sameName(other, name)) === index);
}

/** The line Settings shows for a rename that could not be made. */
export function conflictNote(change: Extract<DirectoryChange, { kind: 'conflict' }>, project: string | null): string {
  const what = project === null ? `The project "${change.from}"` : `The repo "${change.from}" in "${project}"`;
  return `${what} is called "${change.to}" in Azure DevOps now, but the factory already has a ${project === null ? 'project' : 'repo'} called "${change.holder}", so it has not been renamed.`;
}
