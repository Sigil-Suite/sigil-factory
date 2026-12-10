// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import {
  applyOverrides,
  builtInDefaults,
  CHECKING_STAGES,
  INHERIT,
  modelWarning,
  sameModel,
  SETTING_GROUPS,
  simpleSetting,
  simpleSettings,
  STAGES,
  type NotifyEvent,
  type ProjectSettingsView,
  type RepoSettingsView,
  type ScopeOverrides,
  type ScopeOverridesPatch,
  type ScopeValues,
  type SettingGroup,
  type SettingsView,
  type SimpleKey,
  type Stage,
} from '@sigil-factory/shared';
import { plural, STAGE_LABELS } from './format.js';
import { settingLabel } from './setting-words.js';
import { GUIDANCE_KEYS, NO_VERIFICATION_WARNING, pieceLabel, publishesUnchecked, SECTIONS, sectionsOf, type Level, type Section } from './settings-levels.js';

/**
 * What the sections of the General settings screen show, worked out from the settings the
 * screen has loaded: which section each setting is in, the rows of a level with their values
 * in words and where each comes from, what a project or a repo sets for itself, what is in
 * force there and what is to be warned of, and which settings a search finds. No I/O.
 */

/**
 * The section each group of the settings registry is shown in. The registry is the only list
 * of settings, and a setting's section follows from its group here, the only place it is said.
 */
export const GROUP_SECTIONS: Record<SettingGroup, Section> = {
  Capacity: 'capacity',
  'Spending limits': 'spending',
  'Turn limits': 'spending',
  'Plans and pull requests': 'plans',
  'What a stage reads': 'plans',
  'What a change may touch': 'safety',
  'Agent sandbox': 'safety',
  Records: 'safety',
  Notifications: 'notifications',
  Models: 'models',
};

/** The events that belong to a job, and so to a project and repo. Credential expiry is the factory's alone. */
export const JOB_EVENTS: { event: NotifyEvent; label: string }[] = [
  { event: 'job-failed', label: 'A job failed' },
  { event: 'job-needs-review', label: 'A job finished and is waiting for a person' },
  { event: 'job-cancelled', label: 'A job was cancelled' },
];
/** Every event, for the whole factory: the job events, and a credential's expiry, which only the factory sends. */
export const ALL_EVENTS: { event: NotifyEvent; label: string }[] = [...JOB_EVENTS, { event: 'credential-expiring', label: 'A credential expires within two weeks, or has expired' }];

/** A row's id, in its section's address: a simple setting's key, `access`, `model-<stage>` or `notify-<event>`. */
export type RowKind = { kind: 'simple'; key: SimpleKey } | { kind: 'access' } | { kind: 'model'; stage: Stage } | { kind: 'notify'; event: NotifyEvent };

/** One setting's row, as every level of a kind shows it. */
export interface RowSpec {
  id: string;
  of: RowKind;
  /** Its name, at this kind of level: with the zone its days are in when it counts days and `timeZone` is given. */
  label: string;
  section: Section;
  /** The group of the registry it is in, which heads it in a section that holds more than one group; null for the rows written by hand. */
  group: SettingGroup | null;
  /** What it does, as the registry says it, with code in `backticks`; null when there is nothing to say. */
  help: string | null;
}

/**
 * The rows a kind of level shows, section by section, in the order they are listed. A setting
 * only the whole factory has is not a row of a project or a repo, nor one a project decides for
 * its repos a row of a repo.
 */
export function settingRows(kind: Level['kind'], timeZone?: string): RowSpec[] {
  const top = kind === 'factory';
  const simple = (section: Section): RowSpec[] =>
    SETTING_GROUPS.filter((group) => GROUP_SECTIONS[group] === section).flatMap((group) =>
      simpleSettings()
        .filter(([, entry]) => entry.group === group && (top || !entry.factoryOnly) && !(entry.noRepo && kind === 'repo'))
        .map(([key, entry]) => ({ id: key, of: { kind: 'simple', key }, label: settingLabel(entry, top, timeZone), section, group, help: entry.help ?? null })),
    );
  const byHand = (section: Section): RowSpec[] => {
    switch (section) {
      case 'access':
        return [{ id: 'access', of: { kind: 'access' }, label: 'Whose tags start a job', section, group: null, help: null }];
      case 'models':
        return STAGES.map((stage) => ({ id: `model-${stage}`, of: { kind: 'model', stage }, label: STAGE_LABELS[stage], section, group: 'Models', help: null }));
      case 'notifications':
        return (top ? ALL_EVENTS : JOB_EVENTS).map(({ event, label }) => ({ id: `notify-${event}`, of: { kind: 'notify', event }, label, section, group: null, help: null }));
      default:
        return [];
    }
  };
  return sectionsOf(kind).own.flatMap((section) => [...byHand(section), ...simple(section)]);
}

/** The settings, guidance and commands of the levels a row's value can come from. */
export interface Levels {
  view: SettingsView;
  project: ProjectSettingsView | null;
  repo: RepoSettingsView | null;
}

/** The kind of level a selection is at. */
const kindOf = ({ project, repo }: Pick<Levels, 'project' | 'repo'>): Level['kind'] => (repo ? 'repo' : project ? 'project' : 'factory');

/** The values in force at each level of a selection: the built-in defaults, the factory's, and the project's and the repo's where there are. */
export function valuesAt({ view, project, repo }: Levels): { defaults: ScopeValues; factory: ScopeValues; project: ScopeValues | null; here: ScopeValues } {
  const projectValues = project ? applyOverrides(view.factory, project.overrides) : null;
  const here = repo && projectValues ? applyOverrides(projectValues, repo.overrides) : (projectValues ?? view.factory);
  return { defaults: builtInDefaults(), factory: view.factory, project: projectValues, here };
}

/** A row's value in some level's values, as one value that can be compared. */
function rowValue(of: RowKind, values: ScopeValues): unknown {
  switch (of.kind) {
    case 'simple':
      return values[of.key];
    case 'access':
      return [values.allowAnyone, values.allowedUsers];
    case 'model':
      return values.models[of.stage];
    case 'notify':
      return values.notifyEvents[of.event];
  }
}

/** Whether a level's overrides set a row. */
function setBy(of: RowKind, overrides: ScopeOverrides): boolean {
  switch (of.kind) {
    case 'simple':
      return overrides[of.key] !== undefined;
    case 'access':
      return overrides.allowAnyone !== undefined || overrides.allowedUsers !== undefined;
    case 'model':
      return overrides.models?.[of.stage] !== undefined;
    case 'notify':
      return overrides.notifyEvents?.[of.event] !== undefined;
  }
}

const same = (one: unknown, other: unknown) => JSON.stringify(one) === JSON.stringify(other);

/** A list in a row: up to three entries, and how many more. */
const listed = (items: string[]) => (items.length <= 3 ? items.join(', ') : `${items.slice(0, 3).join(', ')} and ${items.length - 3} more`);

/** A simple setting's value, in the words of its entry in the registry. */
function simpleWords(key: SimpleKey, value: unknown): { text: string; code: boolean } {
  const entry = simpleSetting(key);
  switch (entry.kind) {
    case 'switch':
      return { text: (value ? entry.on : entry.off).option, code: false };
    case 'choice':
      return { text: entry.options[value as string] ?? String(value), code: false };
    case 'amount':
      return { text: value === null ? entry.none : `$${(value as number).toFixed(2)}`, code: false };
    case 'count':
      return { text: String(value), code: false };
    case 'list': {
      const items = value as string[];
      return items.length === 0 ? { text: entry.none, code: false } : { text: listed(items), code: true };
    }
    case 'name':
      return { text: value as string, code: true };
  }
}

/** A row's value in some level's values, in words, and whether the words are code (a model, a path, a name). */
export function rowWords(of: RowKind, values: ScopeValues, defaultModel: string): { text: string; code: boolean } {
  switch (of.kind) {
    case 'simple':
      return simpleWords(of.key, values[of.key]);
    case 'access':
      return { text: values.allowAnyone ? 'Anyone in the organization' : values.allowedUsers.length === 0 ? 'Nobody listed' : `${plural(values.allowedUsers.length, 'person', 'people')} listed`, code: false };
    case 'model': {
      const model = values.models[of.stage];
      return { text: model ?? `${defaultModel} (default)`, code: true };
    }
    case 'notify':
      return { text: values.notifyEvents[of.event] ? 'Sent' : 'Not sent', code: false };
  }
}

/** The change that puts a row back to the same as the level above, as choosing "Same as …" sends it. */
export function resetPatch(of: RowKind): ScopeOverridesPatch {
  switch (of.kind) {
    case 'simple':
      return { [of.key]: INHERIT } as ScopeOverridesPatch;
    case 'access':
      return { allowAnyone: INHERIT, allowedUsers: INHERIT };
    case 'model':
      return { models: { [of.stage]: INHERIT } };
    case 'notify':
      return { notifyEvents: { [of.event]: INHERIT } };
  }
}

/** Where a value that is not set at the level comes from. */
export const SET_HERE = 'Set here';

/** One row of a level: its value in words, where the value comes from, and the value the level above would give. */
export interface RowState extends RowSpec {
  value: string;
  /** Whether the value is shown as code. */
  code: boolean;
  /** "Set here", "Default" for the built-in value, "Factory", or the project's name. */
  source: string;
  /** Whether the level sets it itself. For the whole factory, whether it differs from the built-in value. */
  set: boolean;
  /** The value the level above would give, in words; null for the whole factory. */
  above: string | null;
}

/** The rows of the selected level, each with its value and where it comes from. */
export function rowStates(levels: Levels, timeZone?: string): RowState[] {
  const { project, repo, view } = levels;
  const values = valuesAt(levels);
  const aboveValues = repo ? values.project! : project ? values.factory : null;
  return settingRows(kindOf(levels), timeZone).map((row) => {
    const of = row.of;
    const factorySet = !same(rowValue(of, values.factory), rowValue(of, values.defaults));
    const fromAbove = repo && setBy(of, project!.overrides) ? project!.name : factorySet ? 'Factory' : 'Default';
    const own = repo ?? project;
    const set = own ? setBy(of, own.overrides) : factorySet;
    const words = rowWords(of, values.here, view.defaultModel);
    return {
      ...row,
      value: words.text,
      code: words.code,
      source: set ? SET_HERE : own ? fromAbove : 'Default',
      set,
      above: aboveValues ? rowWords(of, aboveValues, view.defaultModel).text : null,
    };
  });
}

/** How many settings a level sets in a section, by section. */
export type SectionCounts = Partial<Record<Section, number>>;

/** One thing a project or a repo sets for itself, as its Overview lists it. */
export interface OwnItem {
  id: string;
  label: string;
  value: string;
  code: boolean;
  /** The value the level above would give, for a setting; null for guidance and commands, which do not replace the level above's. */
  above: string | null;
  section: Section;
  /** The change that puts it back to the level above's, or null for guidance and commands, which are changed in their section. */
  reset: ScopeOverridesPatch | null;
}

/**
 * What a project or a repo sets for itself, section by section: its own settings, each with
 * what the level above would give and how to put it back, its pieces of guidance and a repo's
 * commands. Nothing for the whole factory, which has nothing above it.
 */
export function ownItems(levels: Levels, timeZone?: string): OwnItem[] {
  const own = levels.repo ?? levels.project;
  if (!own) {
    return [];
  }
  const settings: OwnItem[] = rowStates(levels, timeZone)
    .filter((row) => row.set)
    .map((row) => ({ id: row.id, label: row.label, value: row.value, code: row.code, above: row.above, section: row.section, reset: resetPatch(row.of) }));
  const guidance: OwnItem[] = GUIDANCE_KEYS.filter((key) => (own.guidance[key] ?? '') !== '').map((key) => ({
    id: `guidance-${key}`,
    label: `Guidance: ${pieceLabel(key)}`,
    value: plural((own.guidance[key] ?? '').split('\n').length, 'line'),
    code: false,
    above: null,
    section: 'guidance',
    reset: null,
  }));
  const commands: OwnItem[] = levels.repo
    ? (
        [
          ['setup', 'Setup commands', levels.repo.setupCommands],
          ['verify', 'Verification commands', levels.repo.verifyCommands],
          ['holdout', 'Holdout commands', levels.repo.holdoutCommands],
          ['holdout-folder', 'Holdout folder', levels.repo.holdoutFolder ? [levels.repo.holdoutFolder] : []],
          ['environment', 'Environment', levels.repo.jobEnvironment],
          ['warm-up', 'Warm-up', levels.repo.warmUp.commands],
        ] as const
      )
        .filter(([, , list]) => list.length > 0)
        .map(([id, label, list]) => ({ id: `commands-${id}`, label, value: list.join(' · '), code: true, above: null, section: 'commands', reset: null }))
    : [];
  const order = sectionsOf(kindOf(levels)).own;
  return [...settings, ...guidance, ...commands].sort((one, other) => order.indexOf(one.section) - order.indexOf(other.section));
}

/** How many things a level sets for itself in each of its sections. */
export function sectionCounts(items: OwnItem[]): SectionCounts {
  const counts: SectionCounts = {};
  for (const item of items) {
    counts[item.section] = (counts[item.section] ?? 0) + 1;
  }
  return counts;
}

/**
 * What is in force at a project or a repo, in short: who may start jobs, the models, the
 * daily cap with where it comes from, and how many events are sent.
 */
export function inForce(levels: Levels, timeZone?: string): [term: string, value: string, code: boolean][] {
  const values = valuesAt(levels).here;
  const rows = rowStates(levels, timeZone);
  const find = (id: string) => rows.find((row) => row.id === id)!;
  const models = [...new Set(STAGES.map((stage) => values.models[stage] ?? levels.view.defaultModel))];
  const cap = find('dailyCostCapUsd');
  const events = rows.filter((row) => row.of.kind === 'notify');
  const sent = events.filter((row) => row.value === 'Sent').length;
  return [
    ['Who may start jobs', find('access').value, false],
    ['Models', models.join(', '), true],
    ['Daily cap', cap.source === SET_HERE || cap.source === 'Default' ? cap.value : `${cap.value} (${cap.source === 'Factory' ? 'the factory' : cap.source})`, false],
    ['Notifications', `${sent} of ${plural(events.length, 'event')} sent`, false],
  ];
}

/**
 * What is said beside the review or the test stage when independent checking is in force at
 * the level and the stage would run there on the model implement runs on: such a job is
 * refused once implement has written the change.
 */
export const independentWarning = (stage: string, model: string) =>
  `${stage} runs on ${model} here, the same model as Implement. Independent checking is on, so a job of this stage is refused when that model wrote the change. Choose another model for it, such as ${sameModel(model, 'claude-sonnet-5-5') ? 'claude-fable-5-2' : 'claude-sonnet-5-5'}.`;

/**
 * What is to be said beside a stage's model at a level: that the model it runs on is not an
 * exact version, and that it is implement's model while independent checking is in force for
 * a stage that checks a change.
 */
export function stageWarnings(values: ScopeValues, stage: Stage, defaultModel: string): { notExact: string | null; sameAsImplement: string | null } {
  const runsOn = (on: Stage) => values.models[on] ?? defaultModel;
  const model = runsOn(stage);
  const sameAsImplement = values.independentChecking && CHECKING_STAGES.includes(stage) && sameModel(model, runsOn('implement'));
  return { notExact: modelWarning(model), sameAsImplement: sameAsImplement ? independentWarning(STAGE_LABELS[stage], model) : null };
}

/** What the Overview of a project or a repo warns of: a repo the factory publishes from unchecked, and each stage's model warnings. */
export function warningsAt(levels: Levels): string[] {
  const values = valuesAt(levels).here;
  const unchecked = levels.repo ? (publishesUnchecked(levels.repo) ? [NO_VERIFICATION_WARNING] : []) : (levels.project?.repos ?? []).filter(publishesUnchecked).map((repo) => `${repo.name}: ${NO_VERIFICATION_WARNING}`);
  const models = STAGES.flatMap((stage) => {
    const { notExact, sameAsImplement } = stageWarnings(values, stage, levels.view.defaultModel);
    return [...(notExact ? [`${STAGE_LABELS[stage]}: ${notExact}`] : []), ...(sameAsImplement ? [sameAsImplement] : [])];
  });
  return [...unchecked, ...models];
}

/** A row a search found, and whether it was found in the row's name or only in its help. */
export interface Found {
  row: RowState;
  in: 'name' | 'help';
}

/** Text as it is searched: without the backticks that mark code, in lower case. */
const searched = (text: string) => text.split('`').join('').toLowerCase();

/** The rows whose name, or else whose help, holds what was typed, ignoring case; nothing for a search of only spaces. */
export function findSettings(rows: RowState[], query: string): Found[] {
  const wanted = query.trim().toLowerCase();
  if (wanted === '') {
    return [];
  }
  return rows.flatMap((row): Found[] => (searched(row.label).includes(wanted) ? [{ row, in: 'name' }] : row.help !== null && searched(row.help).includes(wanted) ? [{ row, in: 'help' }] : []));
}

/** The sections of a level, other than its Overview, whose name holds what was typed. */
export function findSections(kind: Level['kind'], query: string): Section[] {
  const wanted = query.trim().toLowerCase();
  const { own, factory } = sectionsOf(kind);
  return wanted === '' ? [] : [...own, ...factory].filter((section) => section !== 'overview' && SECTIONS[section].toLowerCase().includes(wanted));
}

/** Text cut where it holds what was typed, ignoring case, so that each place is marked. */
export function marked(text: string, query: string): { text: string; mark: boolean }[] {
  const wanted = query.trim().toLowerCase();
  const parts: { text: string; mark: boolean }[] = [];
  let from = 0;
  for (let at = wanted === '' ? -1 : text.toLowerCase().indexOf(wanted); at >= 0; at = text.toLowerCase().indexOf(wanted, from)) {
    if (at > from) {
      parts.push({ text: text.slice(from, at), mark: false });
    }
    parts.push({ text: text.slice(at, at + wanted.length), mark: true });
    from = at + wanted.length;
  }
  if (from < text.length) {
    parts.push({ text: text.slice(from), mark: false });
  }
  return parts;
}
