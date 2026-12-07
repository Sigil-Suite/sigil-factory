// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import {
  capacityFigures,
  capacityWarning,
  commandUsage,
  countOverrides,
  INHERIT,
  modelExactness,
  modelWarning,
  parseTimeZone,
  recommendationWords,
  simpleSettings,
  STAGES,
  UTC,
  type AmountSetting,
  type ChoiceSetting,
  type CountSetting,
  type ListSetting,
  type MachineCapacityView,
  type NameSetting,
  type ScopeOverrides,
  type ScopeValues,
  type SimpleKey,
  type SimpleSetting,
  type SwitchSetting,
} from '@sigil-factory/shared';
import { DEFAULT_MODEL, isModelId } from './agent/models.js';
import { listed } from './api/scoped-settings.js';
import { oneOf } from './db/stored-settings.js';
import { isStage } from './stages/definitions.js';

/**
 * What the admin command's settings commands take, change and say, as functions with no
 * I/O. Every one of them, for the whole factory or for a project or a repo, comes down
 * to the same thing: a change in the shape of `POST /api/settings/overrides`, which
 * `cli.ts` checks with the route's parser (`api/scoped-settings.ts`) and stores with
 * `SettingsRepository.setOverrides`, the same path the dashboard's changes take. `cli.ts`
 * reads the arguments, calls these, and does the storing and the printing around them.
 */

/** A mistake in how the admin command was called. Its message is printed and the command ends with 1. */
export class UsageError extends Error {}

/** A change to store, still to be checked by the route's parser, and what to say once it is stored; no change when there is nothing to store. */
export interface SettingChange {
  change: Record<string, unknown> | null;
  said: string;
}

/** The simple setting the admin command's `override` calls by this name. */
export function settingByCommand(command: string): [SimpleKey, SimpleSetting] | undefined {
  return simpleSettings().find(([, entry]) => entry.command === command);
}

/** What the admin command says once it has set the setting to `value` for the whole factory, given the factory's time zone. */
export function saidOf(entry: SimpleSetting, value: unknown, timeZone: string): string {
  return (entry as { said(value: unknown, timeZone: string): string }).said(value, timeZone);
}

/** True when the level overrides nothing, for what `overrides` says of a level. */
export function hasNoOverrides(overrides: ScopeOverrides): boolean {
  return countOverrides(overrides) === 0;
}

/** The arguments, when there are exactly `count` and none is empty; otherwise a `UsageError` that shows the usage. */
export function need(args: string[], count: number, usage: string): string[] {
  if (args.length !== count || args.some((arg) => arg.trim() === '')) {
    throw new UsageError(`Usage: factory ${usage}`);
  }
  return args;
}

/** A simple setting that has a command of its own for the whole factory: every kind but an amount. */
type OwnCommandSetting = SwitchSetting | ChoiceSetting | CountSetting | ListSetting | NameSetting;

/**
 * The simple setting a command of its own sets for the whole factory: a switch, a choice, a
 * whole number, a list or a name, by its name in the registry or one of its other names. An
 * amount is set with `set-limit`.
 */
export function simpleCommand(command: string): [SimpleKey, OwnCommandSetting] | undefined {
  const found = simpleSettings().find(([, entry]) => entry.kind !== 'amount' && (entry.command === command || (entry.kind === 'switch' && entry.aliases?.includes(command))));
  return found as [SimpleKey, OwnCommandSetting] | undefined;
}

/** A list as the admin command takes it: its entries separated by commas, or "none" for no entry. */
export const listArgument = (text: string): string[] => (text.trim() === 'none' ? [] : text.split(',').map((item) => item.trim()).filter(Boolean));

/** The commands that change one of the whole factory's settings that are not simple, each its own way, with its own words. */
const OWN_COMMANDS = ['allow-anyone', 'set-model', 'set-limit', 'allow-user', 'disallow-user'] as const;
type OwnCommand = (typeof OWN_COMMANDS)[number];

/** Every command that changes one of the whole factory's settings: those of the simple settings in the registry, and the others. */
export const factoryCommands = (): string[] => [...simpleSettings().flatMap(([, entry]) => (entry.kind === 'amount' ? [] : [entry.command, ...((entry.kind === 'switch' && entry.aliases) || [])])), ...OWN_COMMANDS];
export const isFactoryCommand = (command: string): boolean => factoryCommands().includes(command);

/** The one argument of a switch, on or off, refused with the usage otherwise. */
const onOrOff = (args: string[], usage: string): boolean => {
  const [value] = need(args, 1, usage);
  if (value !== 'on' && value !== 'off') {
    throw new UsageError(`Usage: factory ${usage}`);
  }
  return value === 'on';
};

/** A whole number as typed, or the text itself when it is not one, for the route's parser to refuse. */
const wholeNumber = (text: string): number | string => (/^\d+$/.test(text.trim()) ? Number(text.trim()) : text);

/**
 * The value the one argument of a simple setting's own command gives it: on or off for a
 * switch, one of its values for a choice, a whole number in its range, the entries for a list,
 * a name, tidied as the route would.
 * Anything else, a missing argument included, is a `UsageError` that shows the usage, or for
 * a list says what is wrong with the entry.
 */
function simpleArgument(entry: OwnCommandSetting, args: string[]): boolean | number | string | string[] {
  if (entry.kind === 'switch') {
    return onOrOff(args, commandUsage(entry));
  }
  if (entry.kind === 'count') {
    const parsed = entry.schema.safeParse(wholeNumber(need(args, 1, commandUsage(entry))[0]!));
    if (!parsed.success) {
      throw new UsageError(`${entry.command} takes a whole number from ${entry.min} to ${entry.max}. Nothing was changed.`);
    }
    return parsed.data;
  }
  if (entry.kind === 'name') {
    const [typed] = need(args, 1, commandUsage(entry));
    const wrong = entry.itemProblem(typed!);
    if (wrong) {
      throw new UsageError(`${wrong} Nothing was changed.`);
    }
    return entry.schema.parse(typed);
  }
  if (entry.kind === 'list') {
    const items = listArgument(need(args, 1, commandUsage(entry))[0]!);
    const wrong = items.map((item) => entry.itemProblem(item)).find((problem) => problem !== null);
    if (wrong) {
      throw new UsageError(`${wrong} Nothing was changed.`);
    }
    const parsed = entry.schema.safeParse(items);
    if (!parsed.success) {
      throw new UsageError(`Give at most ${entry.max} ${entry.items}. Nothing was changed.`);
    }
    return parsed.data;
  }
  const value = oneOf(entry.values, args[0]);
  if (value === undefined) {
    throw new UsageError(`Usage: factory ${commandUsage(entry)}`);
  }
  return value;
}

const ALLOW_ANYONE_SAID = {
  on: 'A tag from anyone in the organization now starts a job. The list of allowed users is not consulted.',
  off: 'Only tags from the allowed users start a job again.',
};

/**
 * What the admin command says once a stage's model is set: `said`, and after it a warning when
 * the model is not an exact version (`modelWarning`). The model is taken all the same: a job
 * on it is refused only where exact versions are required.
 */
export function withModelWarning(said: string, model: string): string {
  const warning = modelWarning(model);
  return warning === null ? said : `${said}\nWARNING: ${warning}`;
}

/**
 * What `status` says of the models: the model of each stage that has one chosen, and the
 * default for the rest, each that is not an exact version marked so, and whether exact
 * versions are required.
 */
export function modelsStatus(models: ScopeValues['models'], required: boolean): string {
  const marked = (model: string) => (modelExactness(model).exact ? model : `${model} (not an exact version)`);
  const chosen = Object.entries(models).filter((entry): entry is [string, string] => entry[1] !== null);
  const list = chosen.length === 0 ? `${marked(DEFAULT_MODEL)} for every stage` : `${chosen.map(([stage, model]) => `${stage}: ${marked(model)}`).join(', ')}; ${marked(DEFAULT_MODEL)} for the rest`;
  return `${list}; ${required ? 'exact versions required: a job on any other is refused' : 'exact versions not required'}`;
}

/** The amounts, by the names `set-limit` takes. */
const amounts = () => simpleSettings().filter((found): found is [SimpleKey, AmountSetting] => found[1].kind === 'amount');
const SET_LIMIT_USAGE = () => `set-limit <${amounts().map(([, entry]) => entry.limit).join('|')}> <US dollars|none>`;

/**
 * Reads one of the commands that change a setting of the whole factory, given the
 * factory's values as they are now (adding or removing one person needs the list). A
 * simple setting's command takes, refuses and says what its registry entry says; the
 * others are written out here. What each takes, refuses and says is what it always has.
 */
export function factorySetting(command: string, args: string[], now: ScopeValues, timeZone: string = UTC): SettingChange {
  const simple = simpleCommand(command);
  if (simple) {
    const [key, entry] = simple;
    const value = simpleArgument(entry, args);
    return { change: { [key]: value }, said: saidOf(entry, value, timeZone) };
  }
  if (!(OWN_COMMANDS as readonly string[]).includes(command)) {
    throw new UsageError(`Unknown command: ${command}`);
  }
  switch (command as OwnCommand) {
    case 'allow-anyone': {
      const on = onOrOff(args, 'allow-anyone <on|off>');
      return { change: { allowAnyone: on }, said: on ? ALLOW_ANYONE_SAID.on : ALLOW_ANYONE_SAID.off };
    }
    case 'set-model': {
      const [stage, model] = need(args, 2, 'set-model <stage> <model|default>');
      if (!stage || !isStage(stage)) {
        throw new UsageError(`There is no stage "${stage}". The stages are: ${STAGES.join(', ')}.`);
      }
      const chosen = model === 'default' ? null : model!;
      if (chosen !== null && !isModelId(chosen)) {
        throw new UsageError('That is not a model ID. Give one such as claude-sonnet-5-5.');
      }
      return { change: { models: { [stage]: chosen } }, said: withModelWarning(`The ${stage} stage runs on ${chosen ?? `the default model (${DEFAULT_MODEL})`} from the next job on.`, chosen ?? DEFAULT_MODEL) };
    }
    case 'set-limit': {
      const [name, amount] = need(args, 2, SET_LIMIT_USAGE());
      const found = amounts().find(([, entry]) => entry.limit === name);
      if (!found) {
        throw new UsageError(`Unknown limit "${name}". Use ${listed(amounts().map(([, entry]) => entry.limit))}.`);
      }
      const usd = amount === 'none' ? null : Number(amount);
      if (usd !== null && (!Number.isFinite(usd) || usd <= 0)) {
        throw new UsageError(`"${amount}" is not an amount. Give US dollars greater than zero, or "none".`);
      }
      const [key, entry] = found;
      return { change: { [key]: usd }, said: saidOf(entry, usd, timeZone) };
    }
    case 'allow-user': {
      const [user] = need(args, 1, 'allow-user <sign-in name>');
      return { change: { allowedUsers: [...now.allowedUsers, user!] }, said: `${user} may now trigger the factory.` };
    }
    case 'disallow-user': {
      const [user] = need(args, 1, 'disallow-user <sign-in name>');
      const normal = user!.trim().toLowerCase();
      return now.allowedUsers.includes(normal)
        ? { change: { allowedUsers: now.allowedUsers.filter((entry) => entry !== normal) }, said: `${user} may no longer trigger the factory.` }
        : { change: null, said: `${user} was not on the list.` };
    }
  }
}

/**
 * The status's line for the work folder. When it is on the same file system as the data folder,
 * it says so: jobs' builds then share a disk with the factory's database, and on a slow disk
 * their writes and deletes can stall the service. Null for `sameDisk` when it could not be told.
 */
export function workFolderLine(workDir: string, sameDisk: boolean | null): string {
  const note = sameDisk ? ` (on the same disk as the data folder: see "The work folder's disk" in docs/playbooks/linux.md)` : '';
  return `Work folder:      ${workDir}${note}`;
}

/**
 * What the admin command says of Jobs at once beside its value, in `status` and after a change:
 * the recommendation for the machine with the figures behind it, and a warning when the number
 * is above the recommendation or the machine is too small even for one job.
 */
export function jobsAtOnceLines(jobs: number, capacity: MachineCapacityView): string[] {
  const warning = capacityWarning(jobs, capacity);
  return [`${recommendationWords(capacity)}. ${capacityFigures(capacity)}`, ...(warning === null ? [] : [`WARNING: ${warning}`])];
}

export const SET_TIME_ZONE_USAGE = 'set-time-zone <zone|utc>';

/**
 * Reads `set-time-zone <zone|utc>`: the factory's time zone to store, checked and given the case of its IANA name, and
 * what to say once it is stored. A name the server does not know is a `UsageError` that says why.
 */
export function timeZoneSetting(args: string[]): { zone: string; said: string } {
  const [typed] = need(args, 1, SET_TIME_ZONE_USAGE);
  const parsed = parseTimeZone(typed);
  if (!parsed.ok) {
    throw new UsageError(`${parsed.error} Nothing was changed.`);
  }
  return {
    zone: parsed.value,
    said: `The factory's time zone is ${parsed.value}. Today on the Jobs screen, the daily cost cap, the Queue's spend today and the days of Analytics now begin at midnight there.`,
  };
}

/** What `status` says of the factory's time zone. */
export const timeZoneStatus = (stored: string | null) => (stored === null ? `${UTC} (not set; days are counted in UTC)` : stored);

/** The help's width of the command column in its first part, and under Spending limits. */
const COMMAND_WIDTH = 36;
const LIMIT_WIDTH = 40;
/** The most a line of a description in the help holds. */
const HELP_WIDTH = 79;

/** A command and its description as the help lays them out: the command padded to `width`, the description's other lines under its first. */
function helpLines(command: string, lines: string[], width: number): string {
  const indent = ' '.repeat(2 + width);
  const [first = '', ...rest] = lines;
  const head = command.length < width ? `  ${command.padEnd(width)}${first}` : `  ${command}\n${indent}${first}`;
  return [head, ...rest.map((line) => `${indent}${line}`)].join('\n');
}

/** Words put on lines of at most `width` characters. */
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  for (const word of text.split(' ')) {
    const last = lines.at(-1);
    if (last !== undefined && last.length + 1 + word.length <= width) {
      lines[lines.length - 1] = `${last} ${word}`;
    } else {
      lines.push(word);
    }
  }
  return lines;
}

/** The help of the commands that set a switch or a choice for the whole factory, in the registry's order. */
export const simpleCommandsHelp = (): string =>
  simpleSettings()
    .filter(([, entry]) => entry.kind !== 'amount')
    .map(([, entry]) => helpLines(commandUsage(entry), entry.usage, COMMAND_WIDTH))
    .join('\n');

/** The help of `set-limit`, one command for each amount. */
export const setLimitHelp = (): string => amounts()
  .map(([, entry]) => helpLines(commandUsage(entry), entry.usage, LIMIT_WIDTH))
  .join('\n');

/** The help of `override`: what it does, and every setting it takes. */
export function overrideHelp(): string {
  const all = simpleSettings();
  const lastAmount = all.findLastIndex(([, entry]) => entry.kind === 'amount');
  const simple = all.map(([, entry], at) => (at === lastAmount ? `${entry.command} (dollars or none)` : entry.command));
  const lines = [
    'Set something for one project (repo "-") or one repo instead of the',
    "whole factory; a repo's value beats its project's, which beats the",
    'factory\'s. "- -" is the whole factory itself, which takes a value but',
    ...wrap(`not inherit. Settings: allow-anyone, allowed-users (comma separated), ${simple.join(', ')}, model:<stage>, notify:<event>`, HELP_WIDTH),
  ];
  return helpLines('override <project> <repo|-> <setting> <value|inherit>', lines, COMMAND_WIDTH);
}

/** The settings `override` takes, as a refusal names them: who may start jobs, the simple settings in the registry's order, a stage's model and an event. */
export const OVERRIDE_SETTINGS = `Settings: allow-anyone, allowed-users, ${simpleSettings()
  .map(([, entry]) => entry.command)
  .join(', ')}, model:<stage>, notify:<event>`;

/**
 * Reads `override <project> <repo|-> <setting> <value>`: the level, and the change it
 * asks for. A project of "-" (with a repo of "-") is the whole factory, which takes the
 * same settings and values except "inherit", since it has nothing above it. Whether a
 * value is right is left to the route's parser, except for a switch, whose words are the
 * command's own.
 */
export function overrideSetting(project: string, repo: string, setting: string, value: string): { level: { project: string; repo: string | null } | null; change: Record<string, unknown>; said: string } {
  const factory = project === '-';
  if (factory && repo !== '-') {
    throw new UsageError('A repo is in a project: give the project, or "-" for both to change the whole factory.');
  }
  if (factory && value === INHERIT) {
    throw new UsageError(`The whole factory is the top level, so there is nothing to inherit: give ${setting} a value.`);
  }
  const flag = () => {
    if (value !== 'on' && value !== 'off' && value !== INHERIT) {
      throw new UsageError(factory ? `${setting} takes on or off` : `${setting} takes on, off or ${INHERIT}`);
    }
    return value === INHERIT ? INHERIT : value === 'on';
  };
  const amount = () => (value === INHERIT ? INHERIT : value === 'none' ? null : Number(value));
  /** The value a simple setting is given, by its kind: a switch's words are the command's own, a choice or a list is checked by the route's parser. */
  const simpleValue = (entry: SimpleSetting) =>
    entry.kind === 'switch' ? flag() : entry.kind === 'amount' ? amount() : entry.kind === 'count' ? (value === INHERIT ? INHERIT : wholeNumber(value)) : entry.kind === 'list' ? (value === INHERIT ? INHERIT : listArgument(value)) : value;
  const [group, name] = setting.split(':');
  const simple = settingByCommand(setting);
  const change: Record<string, unknown> =
    setting === 'allow-anyone'
      ? { allowAnyone: flag() }
      : setting === 'allowed-users'
        ? { allowedUsers: value === INHERIT ? INHERIT : value.split(',').map((user) => user.trim()).filter(Boolean), ...(value === INHERIT ? {} : { allowAnyone: false }) }
        : simple
          ? { [simple[0]]: simpleValue(simple[1]) }
          : group === 'model' && name
            ? { models: { [name]: value === 'default' ? null : value } }
            : group === 'notify' && name
              ? { notifyEvents: { [name]: flag() } }
              : {};
  if (Object.keys(change).length === 0) {
    throw new UsageError(OVERRIDE_SETTINGS);
  }
  const where = factory ? 'the whole factory' : repo !== '-' ? `the repo "${repo}" in "${project}"` : `the project "${project}"`;
  const said = value === INHERIT ? `${setting} for ${where} is inherited again.` : `${setting} for ${where} is now ${value}.`;
  return {
    level: factory ? null : { project, repo: repo === '-' ? null : repo },
    change,
    // A stage's model given here is warned of as set-model warns of it; the default model and "inherit" are not judged here.
    said: group === 'model' && value !== INHERIT && value !== 'default' ? withModelWarning(said, value) : said,
  };
}
