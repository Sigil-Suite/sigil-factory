// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { auditRecord, commandUsage, exampleValues, INHERIT, overrideValues, simpleSettings, type SimpleKey, type SimpleSetting } from './settings-registry.js';

/**
 * The part of `docs/settings.md` that lists the simple settings, written from the registry
 * by `npm run settings:docs` and checked by `npm run lint`. Markdown, between the two marks.
 */

export const REFERENCE_START = '<!-- settings-reference:start -->';
export const REFERENCE_END = '<!-- settings-reference:end -->';

const code = (text: string) => `\`${text}\``;

/** What the setting takes, in words. */
function takes(entry: SimpleSetting): string {
  switch (entry.kind) {
    case 'switch':
      return 'On or off: `true` or `false`';
    case 'choice':
      return `One of ${entry.values.map(code).join(', ')}`;
    case 'amount':
      return 'A number of US dollars above zero, or `null` for none (`none` in the admin command)';
    case 'count':
      return `A whole number from ${entry.min} to ${entry.max}`;
    case 'list':
      return `A list of ${entry.items}, ${entry.tidied} (the dashboard and the admin command tidy what is typed), or an empty list for none (\`none\` in the admin command)`;
    case 'name':
      return `The name of a ${entry.what}, ${entry.tidied}`;
  }
}

/** What the setting takes, in a few words for the table. */
function shortTakes(entry: SimpleSetting): string {
  switch (entry.kind) {
    case 'switch':
      return 'on or off';
    case 'choice':
      return entry.values.map(code).join(', ');
    case 'amount':
      return 'US dollars, or none';
    case 'count':
      return `${entry.min} to ${entry.max}`;
    case 'list':
      return `${entry.items}, or none`;
    case 'name':
      return `a ${entry.what}'s name`;
  }
}

/** The built-in default, in words. */
function defaultOf(entry: SimpleSetting): string {
  switch (entry.kind) {
    case 'switch':
      return entry.default ? 'on' : 'off';
    case 'choice':
      return code(entry.default);
    case 'amount':
      return 'none';
    case 'count':
      return String(entry.default);
    case 'list':
      return entry.default.length === 0 ? 'none' : entry.default.map(code).join(', ');
    case 'name':
      return code(entry.default);
  }
}

/** When a change asks for the password again, in words. */
function password(entry: SimpleSetting): string {
  if (entry.kind === 'list') {
    return entry.widens ? `any change, at the whole factory and at ${below(entry)}, "inherit" included` : 'never';
  }
  if (entry.kind !== 'switch' || entry.widens === undefined) {
    return 'never';
  }
  return entry.factoryOnly
    ? `when it is switched ${entry.widens ? 'on' : 'off'}`
    : `when the whole factory is switched ${entry.widens ? 'on' : 'off'}; at ${below(entry)}, any change, "inherit" included`;
}

/** The admin commands that change the setting. */
function commands(entry: SimpleSetting): string {
  const own = `${code(`factory ${commandUsage(entry)}`)} for the whole factory`;
  const aliases = entry.kind === 'switch' && entry.aliases?.length ? ` (also ${entry.aliases.map(code).join(', ')})` : '';
  if (entry.factoryOnly) {
    return `${own}${aliases}, or ${code(`factory override - - ${entry.command} <${overrideValues(entry).replace(`|${INHERIT}`, '')}>`)}; a project or a repo cannot set it`;
  }
  if (entry.noRepo) {
    return `${own}${aliases}; ${code(`factory override <project> - ${entry.command} <${overrideValues(entry)}>`)} for a project, or "- -" for the whole factory; a repo cannot set it`;
  }
  return `${own}${aliases}; ${code(`factory override <project> <repo|-> ${entry.command} <${overrideValues(entry)}>`)} for a project or a repo, or "- -" for the whole factory`;
}

/** The levels below the whole factory that set the setting, in words. */
const below = (entry: SimpleSetting) => (entry.noRepo ? 'a project' : 'a project or a repo');

/** Which levels set the setting, in words. */
function levels(entry: SimpleSetting): string {
  if (entry.factoryOnly) {
    return "the whole factory only; a project and a repo have the factory's";
  }
  return entry.noRepo
    ? "the whole factory and a project, the more specific winning; a repo has its project's, since a project's process decides it"
    : 'the whole factory, a project and a repo; the most specific level that sets it wins';
}

/** The text of the setting's labels in the editor: at the whole factory, and below where it differs. */
function labels(entry: SimpleSetting): string {
  const day = entry.perDay ? ' (with the time zone its days are counted in)' : '';
  const under = entry.labelBelow ? `; at ${below(entry)} "${entry.labelBelow}"` : '';
  return `"${entry.label}"${day}${under}, under ${entry.group}`;
}

/** What the audit log records of a change of the whole factory: the action, the targets of the example values, the detail's fields, and the settings an entry is shared with. */
function audit(key: SimpleKey, entry: SimpleSetting): string {
  const records = exampleValues(entry).map((value) => auditRecord(entry, value));
  const targets = [...new Set(records.map((record) => code(record.target)))];
  const fields = [...new Set(records.flatMap((record) => Object.keys(record.detail)))];
  const sharing = simpleSettings()
    .filter(([other, found]) => other !== key && found.audit.action === entry.audit.action)
    .map(([other]) => code(other));
  const shared = sharing.length > 0 ? `, one entry with ${sharing.join(', ')} when they change together` : '';
  return `${code(entry.audit.action)} for the whole factory, with the target ${targets.join(' or ')} and the detail \`{ ${fields.join(', ')} }\`${shared}`;
}

function section(key: SimpleKey, entry: SimpleSetting): string {
  // What the admin command's help says of it, as a sentence (its lines end without a full stop), then what the dashboard says under its row.
  const about = [`${entry.usage.join(' ')}.`, ...(entry.help ? [entry.help] : [])].join(' ');
  return [
    `### ${entry.label}`,
    '',
    `${code(key)}. ${about}`,
    '',
    `- **Levels:** ${levels(entry)}.`,
    entry.factoryOnly ? `- **Takes:** ${takes(entry)}.` : `- **Takes:** ${takes(entry)}; at ${below(entry)} also \`"inherit"\`.`,
    `- **Default:** ${defaultOf(entry)}.`,
    `- **Dashboard:** ${labels(entry)}.`,
    `- **Admin command:** ${commands(entry)}.`,
    `- **Password asked again:** ${password(entry)}.`,
    `- **Audit log:** ${audit(key, entry)}${entry.factoryOnly ? '' : `; \`settings.overrides\` for ${below(entry)}, with the level as its target and the change as its detail`}.`,
    `- **Stored as:** ${code(entry.stored)}.`,
  ].join('\n');
}

/** The generated part of the reference, with its marks. */
export function settingsReference(): string {
  const settings = simpleSettings();
  const table = [
    '| Setting | Key | Takes | Default | Admin command | Password asked again |',
    '|---|---|---|---|---|---|',
    ...settings.map(([key, entry]) => `| [${entry.label}](#${anchor(entry.label)}) | ${code(key)} | ${shortTakes(entry)} | ${defaultOf(entry)} | ${code(entry.command)} | ${password(entry) === 'never' ? 'no' : 'yes'} |`),
  ].join('\n');
  return [
    REFERENCE_START,
    'Written by `npm run settings:docs` from `packages/shared/src/settings-registry.ts`: do not edit it by hand. `npm run lint` fails when it does not match the registry.',
    '',
    table,
    '',
    ...settings.flatMap(([key, entry]) => [section(key, entry), '']),
    REFERENCE_END,
  ].join('\n');
}

/** The anchor a Markdown heading gets: lower case, spaces as dashes, punctuation left out. */
export const anchor = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/[^a-z0-9 -]/g, '')
    .replace(/ /g, '-');

/**
 * The page with its generated part replaced by `generated`. A page without the marks is
 * refused, so that the script cannot write over a page someone has rearranged.
 */
export function withReference(page: string, generated: string): string | null {
  const start = page.indexOf(REFERENCE_START);
  const end = page.indexOf(REFERENCE_END);
  if (start < 0 || end < start) {
    return null;
  }
  return `${page.slice(0, start)}${generated}${page.slice(end + REFERENCE_END.length)}`;
}
