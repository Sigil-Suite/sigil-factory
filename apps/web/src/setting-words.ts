// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ChoiceSetting, SimpleSetting, SwitchSetting } from '@sigil-factory/shared';

/**
 * How the settings editor words a simple setting, from the words its entry in the settings
 * registry declares (`packages/shared/src/settings-registry.ts`). The admin command words
 * the same entries its own way, in the registry.
 */

/** The words a level below is told it inherits, for the value in force above it. */
export function inheritedWords(entry: SimpleSetting, value: unknown): string {
  switch (entry.kind) {
    case 'switch':
      return (value ? entry.on : entry.off).inherited;
    case 'choice':
      return (entry.options[value as string] ?? String(value)).toLowerCase();
    case 'amount':
      return value === null ? 'no limit' : `$${String(value)}`;
    case 'count':
      return String(value);
    case 'list': {
      const items = Array.isArray(value) ? (value as unknown[]).map(String) : [];
      return items.length === 0 ? 'none' : items.join(', ');
    }
    case 'name':
      return String(value);
  }
}

/** The choices of a switch's or a choice's row in the editor: the value it sends, and its words. */
export function settingOptions(entry: SwitchSetting | ChoiceSetting): [string, string][] {
  return entry.kind === 'switch'
    ? [
        ['on', entry.on.option],
        ['off', entry.off.option],
      ]
    : entry.values.map((value) => [value, entry.options[value] as string]);
}

/** Its name in the editor at the level, with the zone its days are in when it counts days. */
export function settingLabel(entry: SimpleSetting, top: boolean, timeZone?: string): string {
  const label = top ? entry.label : (entry.labelBelow ?? entry.label);
  return entry.perDay && timeZone !== undefined ? `${label} (${timeZone})` : label;
}
