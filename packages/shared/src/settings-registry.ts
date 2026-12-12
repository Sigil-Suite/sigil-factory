// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
// The small build of zod, made to be bundled: the dashboard loads the registry too.
import { z } from 'zod/mini';
import type { AuditAction } from './audit-actions.js';
import type { Stage } from './index.js';
import { DEFAULT_ALLOWED_HOSTS, hostProblem, MAX_ALLOWED_HOSTS, tidyHost } from './hosts.js';
import { DEFAULT_DEPENDENCY_FILES, DEFAULT_WATCHED_PATHS, MAX_PATH_PATTERNS, pathPatternProblem, tidyPathPattern } from './path-patterns.js';
import { findingsFrom, REVIEW_SEVERITIES } from './review-severity.js';
import { DEFAULT_REQUIREMENT_TYPES, MAX_REQUIREMENT_TYPES, tidyTypePattern, typePatternProblem } from './work-items.js';

/**
 * The simple scoped settings, declared once. Each is a switch, a choice from a short list, an
 * amount, a whole number, a list of names or one name, and can be set for the whole factory, for a project or
 * for a repo, except the few marked `factoryOnly`, which only the whole factory sets, and those
 * marked `noRepo`, which a repo cannot set. Everything
 * else about one follows from its entry here: its type and built-in default
 * (`builtInDefaults()` in `scopes.ts`), how it is inherited and checked, the key it is stored
 * under, its row in the dashboard's editor, the admin command that sets it, what the audit
 * log records of a change to it, whether a change asks for the password again, and its
 * section of `docs/settings.md`.
 *
 * The scoped settings that are not simple stay written by hand next to these: who may start
 * jobs (a switch and a list of people that are shown, counted and stored together), the
 * model of each stage and which notifications are sent (one value for each stage or event).
 */

/** The word that removes an override, so the value is inherited again. */
export const INHERIT = 'inherit';
export type Inherit = typeof INHERIT;

/**
 * Whether the person a work item is assigned to is added as a reviewer on the pull
 * request the factory opens for it: not at all, as an optional reviewer, or as one whose
 * approval the pull request needs.
 */
export const PR_REVIEWER_MODES = ['off', 'optional', 'required'] as const;
export type PrReviewerMode = (typeof PR_REVIEWER_MODES)[number];

/**
 * How the factory opens a pull request: as a draft, which a person publishes when it is
 * ready to be looked at, or ready from the start. It applies when the factory creates the
 * pull request; one that already exists is left as it is.
 */
export const PR_OPEN_MODES = ['draft', 'ready'] as const;
export type PrOpenMode = (typeof PR_OPEN_MODES)[number];

/**
 * What a Feature run does with a story that is still stuck once its retries are used: stop the
 * run at it, or skip it, parking it and the stories that depend on it while the rest are built.
 * A Feature's Plan can say the same in its fixed part (`## If a story gets stuck`).
 */
export const STUCK_ACTIONS = ['stop', 'skip'] as const;
export type StuckAction = (typeof STUCK_ACTIONS)[number];

/** The groups of the dashboard's editor that hold simple settings, in the order they are shown. */
export const SETTING_GROUPS = ['Capacity', 'Spending limits', 'Turn limits', 'Plans and pull requests', 'What a stage reads', 'What a change may touch', 'Agent sandbox', 'Records', 'Notifications', 'Models'] as const;
export type SettingGroup = (typeof SETTING_GROUPS)[number];

/** What one position of a switch is called: as a choice in the editor, and as what a level below is told it inherits. */
export interface SwitchWords {
  option: string;
  inherited: string;
}

/** What every simple setting declares, whatever its kind. `V` is its value. */
interface Declared<V> {
  /** The value when no level sets one, the factory included. */
  default: V;
  /** Its name in the editor: at the factory, and at every level unless `labelBelow` is given. */
  label: string;
  /** Its name in the editor at a project or a repo, where it differs. */
  labelBelow?: string;
  /** True when the setting counts days, so that its name in the editor says which zone they are in. */
  perDay?: boolean;
  /** What it does, shown under its row for the whole factory, where it is first met. Text in `backticks` is shown as code. */
  help?: string;
  /** The group of the editor it is shown in. */
  group: SettingGroup;
  /**
   * True for a setting of the machine the factory runs on, which only the whole factory sets:
   * a project or a repo cannot override it, and a row of it stored for one is not read.
   */
  factoryOnly?: true;
  /**
   * True for a setting that a project decides for all its repos, such as one that names a part
   * of the project's process: the whole factory and a project set it, a repo cannot override it,
   * and a row of it stored for a repo is not read.
   */
  noRepo?: true;
  /** The key it is stored under, at every level. Never changed: it is what an existing install has stored. */
  stored: string;
  /** Its name in the admin command: `override <project> <repo|-> <command> <value>`, and for a switch or a choice the command that sets it for the whole factory. */
  command: string;
  /** What the description of that command says in the admin command's help, one line each, as it is wrapped there. */
  usage: string[];
  /** What a change of the whole factory is recorded as. Settings with the same action are one entry, with each one's detail. */
  audit: {
    action: AuditAction;
    /** The target of the entry, which is also what the service log says of the change. */
    target(value: V): string;
    detail(value: V): Record<string, unknown>;
  };
  /** What the admin command says once it has changed the setting for the whole factory, given the factory's time zone. */
  said(value: V, timeZone: string): string;
}

export interface SwitchSetting extends Declared<boolean> {
  kind: 'switch';
  schema: z.ZodMiniType<boolean>;
  on: SwitchWords;
  off: SwitchWords;
  /**
   * The position that widens what the factory does. Switching the whole factory to it asks
   * for the password again, and so does any change at a project or a repo, "inherit"
   * included. Without it, no change asks.
   */
  widens?: boolean;
  /** Other names the admin command takes for the same command. */
  aliases?: string[];
}

export interface ChoiceSetting<T extends string = string> extends Declared<T> {
  kind: 'choice';
  schema: z.ZodMiniType<T>;
  values: readonly T[];
  /** Each value as a choice in the editor; in lower case, what a level below is told it inherits. */
  options: Record<T, string>;
}

export interface AmountSetting extends Declared<number | null> {
  kind: 'amount';
  schema: z.ZodMiniType<number | null>;
  /** The choice of no amount in the editor: at the factory, and at a project or a repo. */
  none: string;
  noneHere: string;
  /** Its name in the admin command `set-limit <name> <US dollars|none>`, which sets it for the whole factory. */
  limit: string;
}

export interface CountSetting extends Declared<number> {
  kind: 'count';
  schema: z.ZodMiniType<number>;
  /** The least and the most it may be. */
  min: number;
  max: number;
  /** What is counted, in a refusal and in the editor's box: "jobs". */
  unit: string;
}

export interface ListSetting extends Declared<string[]> {
  kind: 'list';
  schema: z.ZodMiniType<string[]>;
  /** The choice of an empty list in the editor, the same at every level. */
  none: string;
  /** The choice of the entries typed into the box. */
  listed: string;
  /** The box's own name, after the row's. */
  box: string;
  /** What the entries are, in a refusal: "host names". */
  items: string;
  /** What one entry is called in the admin command's usage: `name` in `<name,name,...|none>`. */
  argument: string;
  /** How what is typed is tidied, in words for `docs/settings.md`: "in lower case". */
  tidied: string;
  /** A list the setting takes other than its default, not empty: for the reference's examples and the tests every entry is run through. */
  example: string[];
  /** Why one entry is not one the setting takes, or null when it is. */
  itemProblem(entry: string): string | null;
  /** The most entries it may hold. */
  max: number;
  /**
   * True when every change asks for the password again, at every level, "inherit" included: a
   * list that decides what the agent can reach or may change, or what a person is told to look
   * at, where a change one way or the other can widen what goes unseen. False for a list that
   * only changes how something is put to the agent, such as which types are requirements: no
   * change to it asks.
   */
  widens: boolean;
}

export interface NameSetting extends Declared<string> {
  kind: 'name';
  schema: z.ZodMiniType<string>;
  /** What the name is of, in a refusal and in the editor's box: "work item type". */
  what: string;
  /** How what is typed is tidied, in words for `docs/settings.md`: "without the spaces around it". */
  tidied: string;
  /** A name the setting takes other than its default: for the reference's examples and the tests every entry is run through. */
  example: string;
  /** Why a name is not one the setting takes, or null when it is. */
  itemProblem(name: string): string | null;
}

export type SimpleSetting = SwitchSetting | ChoiceSetting | AmountSetting | CountSetting | ListSetting | NameSetting;

const onOff = (on: boolean) => (on ? 'on' : 'off');
const hostsCount = (hosts: string[]) => (hosts.length === 0 ? 'no hosts' : hosts.length === 1 ? '1 host' : `${hosts.length} hosts`);
const pathsCount = (kind: string) => (patterns: string[]) => (patterns.length === 0 ? `no ${kind} paths` : patterns.length === 1 ? `1 ${kind} path` : `${patterns.length} ${kind} paths`);
const patternsCount = (kind: string) => (patterns: string[]) => (patterns.length === 0 ? `no ${kind} patterns` : patterns.length === 1 ? `1 ${kind} pattern` : `${patterns.length} ${kind} patterns`);

const toggle = (entry: Omit<SwitchSetting, 'kind' | 'schema'>): SwitchSetting => ({ kind: 'switch', schema: z.boolean(), ...entry });
const choice = <const T extends string>(values: readonly [T, ...T[]], entry: Omit<ChoiceSetting<T>, 'kind' | 'schema' | 'values'>): ChoiceSetting<T> => ({ kind: 'choice', schema: z.enum(values), values, ...entry });
const amount = (entry: Omit<AmountSetting, 'kind' | 'schema' | 'default'>): AmountSetting => ({ kind: 'amount', schema: z.nullable(z.number().check(z.positive())), default: null, ...entry });
/** A whole number from `min` to `max`. */
const count = (entry: Omit<CountSetting, 'kind' | 'schema'>): CountSetting => ({ kind: 'count', schema: z.int().check(z.gte(entry.min), z.lte(entry.max)), ...entry });
/**
 * A list of names, each tidied by `tidy` and checked by its entry's `itemProblem`, with no name
 * twice and at most `max` of them. A change asks for the password again unless the entry says
 * `widens: false`.
 */
const list = (entry: Omit<ListSetting, 'kind' | 'schema' | 'widens' | 'max'> & { widens?: false }, tidy: (item: string) => string, max: number): ListSetting => ({
  kind: 'list',
  schema: z.array(z.string().check(z.overwrite(tidy), z.refine((item) => entry.itemProblem(item) === null))).check(
    z.maxLength(max),
    z.overwrite((items) => [...new Set(items)]),
  ),
  widens: true,
  max,
  ...entry,
});

/** One name, tidied of the spaces around it and checked by its entry's `itemProblem`. */
const name = (entry: Omit<NameSetting, 'kind' | 'schema' | 'tidied'>): NameSetting => ({
  kind: 'name',
  schema: z.string().check(
    z.overwrite((text) => text.trim()),
    z.refine((text) => entry.itemProblem(text) === null),
  ),
  tidied: 'without the spaces around it',
  ...entry,
});

/** The characters Azure DevOps does not allow in the name of a work item type. */
const NOT_IN_TYPE_NAMES = /[.,;'`:~\\/*|?"&%$!+=()[\]{}<>#]/;
/** The longest name of a work item type Azure DevOps takes. */
export const MAX_WORK_ITEM_TYPE_NAME = 128;

/** Why a name cannot be a work item type's, or null when it can. */
export function workItemTypeProblem(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return 'Give the name of a work item type, such as Plan.';
  }
  if (trimmed.length > MAX_WORK_ITEM_TYPE_NAME) {
    return `A work item type's name is at most ${MAX_WORK_ITEM_TYPE_NAME} characters.`;
  }
  return NOT_IN_TYPE_NAMES.test(trimmed) ? `"${trimmed}" cannot be the name of a work item type: Azure DevOps does not allow . , ; ' \` : ~ \\ / * | ? " & % $ ! + = ( ) [ ] { } < > or # in one.` : null;
}

/** A switch's audit entry: the words and on or off as its target, and the value under `field` as its detail. */
const switchAudit = (action: AuditAction, words: string, field: string): SwitchSetting['audit'] => ({ action, target: (on) => `${words} ${onOff(on)}`, detail: (on) => ({ [field]: on }) });
/** The spending limits are recorded together, as they were when one request set both. */
const limitAudit = (key: string): AmountSetting['audit'] => ({ action: 'settings.limits', target: () => 'limits', detail: (usd) => ({ [key]: usd }) });

/**
 * A stage's turn limit: the most turns the agent of one job of the stage may take, `turns` by
 * default. `name` is the stage as the dashboard calls it, `word` as a sentence does.
 */
const turnLimit = (stage: Stage, name: string, word: string, turns: number): CountSetting =>
  count({
    default: turns,
    min: 1,
    max: 1_000,
    unit: 'turns',
    label: `Turn limit for ${name}`,
    help: `A turn is one reply of the agent's model, with the tools it called. A ${word} job that reaches the limit fails, saying how many turns it took and naming this setting. Raise it for a repo whose ${word} jobs need more; a lower one stops a job sooner. A job that is running keeps the limit it started with.`,
    group: 'Turn limits',
    stored: `turn-limit-${stage}`,
    command: `turn-limit-${stage}`,
    usage: [`The most turns the agent of one ${word} job may take, from 1 to 1000`, `(${turns} by default). A job that reaches it fails`],
    audit: { action: 'settings.turn-limits', target: () => 'turn limits', detail: (limit) => ({ [stage]: limit }) },
    said: (limit) => `From the next job, the agent of ${/^[aeiou]/.test(word) ? 'an' : 'a'} ${word} job may take up to ${limit === 1 ? '1 turn' : `${limit} turns`}. A job that is running keeps the limit it started with.`,
  });

/**
 * Every simple setting, in the order the editor shows them within their group. A new one is
 * one entry here and the code that uses its value.
 */
export const SIMPLE_SETTINGS = {
  jobsAtOnce: count({
    default: 2,
    min: 1,
    max: 32,
    unit: 'jobs',
    label: 'Jobs at once',
    factoryOnly: true,
    help: "How many jobs run at the same time, across every project and repo. A change applies the next time the worker looks at the queue, without a restart: a higher number starts queued jobs straight away, and a lower one stops no job that is running, so no new one starts until there is room. Jobs at once share the Claude subscription's or the API key's usage limits, so a higher number mostly reaches those limits sooner. The recommendation is worked out from the CPUs and the memory the factory may use on this machine, a container's or the WSL VM's limits included, and from the peak memory and CPU time of recent jobs once at least 10 have them.",
    group: 'Capacity',
    stored: 'jobs-at-once',
    command: 'jobs-at-once',
    usage: ['How many jobs may run at once, across every project and repo, from 1 to 32', '(2 by default). A lower number stops no job that is running'],
    audit: { action: 'settings.jobs-at-once', target: (jobs) => `jobs at once ${jobs}`, detail: (jobs) => ({ jobs }) },
    said: (jobs) => `Up to ${jobs === 1 ? '1 job runs' : `${jobs} jobs run`} at once from the worker's next look at the queue. A job that is running is not stopped.`,
  }),
  warmCachesGb: count({
    default: 8,
    min: 1,
    max: 10_000,
    unit: 'GB',
    label: 'Most disk all warm caches may use',
    factoryOnly: true,
    help: "The repos' warm caches together, in the work folder's `caches` folder. A warm-up whose cache would take them past this fails, saying the size it reached, and its jobs start without a cache for that key. Each repo keeps its newest cache; older ones, and the caches of repos switched off or with no warm-up, are removed once no running job uses them. The default suits the playbook's smallest machine, with 20 GB of disk.",
    group: 'Capacity',
    stored: 'warm-caches-gb',
    command: 'warm-caches-gb',
    usage: ["The most disk every repo's warm caches may use together, in GB, from 1 to", '10000 (8 by default). A warm-up that would pass it fails'],
    audit: { action: 'settings.warm-caches-gb', target: (gb) => `warm caches ${gb} GB`, detail: (gb) => ({ gb }) },
    said: (gb) => `From the next warm-up, the warm caches may use up to ${gb} GB together. A cache already filled is not removed for it.`,
  }),
  maxCostPerJobUsd: amount({
    label: 'Most one job may cost',
    none: 'No limit',
    noneHere: 'No limit here',
    group: 'Spending limits',
    stored: 'max-cost-per-job-usd',
    command: 'max-cost-per-job',
    limit: 'job-cost',
    usage: ['Stop a job when its estimated cost passes this'],
    audit: limitAudit('maxCostPerJobUsd'),
    said: (usd) => (usd === null ? 'The job-cost limit is removed.' : `A job is stopped when its estimated cost passes $${usd.toFixed(2)}.`),
  }),
  dailyCostCapUsd: amount({
    label: 'Most all jobs may cost per day',
    labelBelow: 'Most its jobs may cost per day',
    perDay: true,
    none: 'No cap',
    noneHere: 'No cap here',
    group: 'Spending limits',
    stored: 'daily-cost-cap-usd',
    command: 'daily-cost-cap',
    limit: 'daily-cost',
    usage: ["Start no new job once today's jobs have cost this; today is counted in the", "factory's time zone (see set-time-zone)"],
    audit: limitAudit('dailyCostCapUsd'),
    said: (usd, timeZone) => (usd === null ? 'The daily-cost limit is removed.' : `No new job starts once the jobs finished today (${timeZone}) have cost $${usd.toFixed(2)}.`),
  }),
  turnLimitTriage: turnLimit('triage', 'Triage', 'triage', 30),
  turnLimitRefine: turnLimit('refine', 'Refine', 'refine', 30),
  turnLimitPlan: turnLimit('plan', 'Plan', 'plan', 60),
  turnLimitImplement: turnLimit('implement', 'Implement', 'implement', 300),
  turnLimitReview: turnLimit('review', 'Review', 'review', 60),
  turnLimitFix: turnLimit('fix', 'Fix build', 'fix', 100),
  turnLimitAddress: turnLimit('address', 'Address review', 'address', 100),
  turnLimitTest: turnLimit('test', 'Add tests', 'test', 150),
  turnLimitReleaseNotes: turnLimit('release-notes', 'Release notes', 'release notes', 40),
  planApproval: toggle({
    default: true,
    label: 'Plan approval override',
    on: { option: 'factory:auto items wait for approval too', inherited: 'factory:auto items wait for approval too' },
    off: { option: 'factory:auto items run straight into implement', inherited: 'factory:auto items run straight into implement' },
    widens: false,
    help: 'A plan always waits for a person to add `factory:implement` before any code is written, except on a work item tagged `factory:auto`. With the override on, those wait for approval after their plan too. With it off, `factory:auto` on a Feature applies refine\'s changes to its stories and builds from them, from the Plan as written, with nobody looking until the pull request into the default branch.',
    group: 'Plans and pull requests',
    stored: 'plan-approval',
    command: 'plan-approval-override',
    aliases: ['plan-approval'],
    usage: ['Make factory:auto items wait for factory:implement after their plan too', '(on by default). Without factory:auto a plan always waits'],
    audit: switchAudit('settings.plan-approval', 'plan approval', 'required'),
    said: (on) =>
      on
        ? 'The override is on: a plan waits for a person to add factory:implement, even with factory:auto.'
        : 'The override is off: with factory:auto, implement starts as soon as the plan is posted, and a Feature tagged factory:auto is refined, planned and built with nobody looking until its pull request into the default branch. Without factory:auto, a plan still waits for factory:implement.',
  }),
  allowFactoryAuto: toggle({
    default: true,
    label: 'Work items tagged factory:auto',
    on: { option: 'Chain stages on factory:auto', inherited: 'chaining stages on factory:auto' },
    off: { option: 'Refuse a trigger on an item tagged factory:auto', inherited: 'refusing a trigger on an item tagged factory:auto' },
    widens: true,
    help: 'Off, a trigger tag on a work item that also carries `factory:auto` is refused with a comment and nothing runs: every stage then waits for a person to ask for it. The trigger tag is taken off, as for any refused trigger, and `factory:auto` is left for a person to remove.',
    group: 'Plans and pull requests',
    stored: 'allow-factory-auto',
    command: 'allow-factory-auto',
    usage: ['Whether a trigger on a work item tagged factory:auto runs, chaining the stages', 'after it (on by default). Off, such a trigger is refused with a comment'],
    audit: switchAudit('settings.allow-factory-auto', 'factory:auto', 'allowed'),
    said: (on) =>
      on
        ? 'A trigger on a work item tagged factory:auto runs, and the stages after it follow by themselves.'
        : 'A trigger on a work item tagged factory:auto is now refused with a comment; every stage waits for a person to ask for it.',
  }),
  planTasks: toggle({
    default: false,
    label: 'Child tasks from a plan',
    on: { option: 'Create child tasks', inherited: 'creating child tasks' },
    off: { option: 'Do not create child tasks', inherited: 'not creating child tasks' },
    widens: true,
    help: 'When a plan splits into separate pieces of work, the factory creates a child Task for each one, tagged `factory:plan-task`. Planning again does not create them twice.',
    group: 'Plans and pull requests',
    stored: 'plan-tasks',
    command: 'plan-tasks',
    usage: ['Whether the plan stage creates child Tasks from a plan (off by default)'],
    audit: switchAudit('settings.plan-tasks', 'plan tasks', 'enabled'),
    said: (on) => (on ? 'The plan stage now creates a child Task for each task a plan proposes.' : 'The plan stage no longer creates child Tasks.'),
  }),
  planWorkItemType: name({
    default: 'Plan',
    label: 'Work item type of a plan',
    what: 'work item type',
    example: 'Implementation Plan',
    itemProblem: workItemTypeProblem,
    noRepo: true,
    help: "The plan stage writes its plan into a child work item of this type, in state Draft. People edit it there, and approve it by moving it to Approved; implement then starts by itself, and builds from the revision that was approved. The type is added to the project's process by an organization administrator: see the playbook Plans as work items, or `factory create-plan-type`. A project's process decides its types, so a repo has its project's.",
    group: 'Plans and pull requests',
    stored: 'plan-work-item-type',
    command: 'plan-work-item-type',
    usage: ['The work item type the plan stage writes its plan into, as a child of the work', "item (Plan by default). Set it for a project whose process names it otherwise"],
    audit: { action: 'settings.plan-work-item-type', target: (type) => `plan work item type ${type}`, detail: (type) => ({ type }) },
    said: (type) => `The plan stage now writes its plan into a child ${type}, in every project whose process has that type and does not name its own.`,
  }),
  planFallbackToTask: toggle({
    default: true,
    label: 'A project without that type',
    on: { option: 'Write the plan into a child Task', inherited: 'writing the plan into a child Task' },
    off: { option: 'Refuse to plan', inherited: 'refusing to plan' },
    noRepo: true,
    help: 'On, where the project\'s process has no work item type of that name, the plan is written into a child Task named "Plan: <the work item\'s title>", and it is approved as before, by adding `factory:implement`. Off, a plan job there fails before the agent starts, saying that the type is missing.',
    group: 'Plans and pull requests',
    stored: 'plan-fallback-to-task',
    command: 'plan-fallback-to-task',
    usage: ['Whether a project without the plan work item type gets its plan in a child Task', 'instead (on by default). Off, a plan job there is refused'],
    audit: switchAudit('settings.plan-fallback-to-task', 'plan fallback to a Task', 'fallback'),
    said: (on) =>
      on
        ? 'Where a project has no plan work item type, the plan stage writes its plan into a child Task, approved by adding factory:implement.'
        : 'Where a project has no plan work item type, a plan job is now refused, saying that the type is missing.',
  }),
  prReviewer: choice(PR_REVIEWER_MODES, {
    default: 'optional',
    label: "Work item's owner as pull request reviewer",
    options: { off: 'Do not add a reviewer', optional: 'Optional reviewer', required: 'Required reviewer' },
    help: 'Required means the pull request cannot be completed without their approval. A work item with nobody assigned gets no reviewer, and the comment on it says so. A pull request into a Feature branch, which its Feature run completes itself, gets an optional reviewer where this says required.',
    group: 'Plans and pull requests',
    stored: 'pr-reviewer',
    command: 'pr-reviewer',
    usage: ["Whether the work item's owner is added as a reviewer on the factory's", 'pull requests (optional by default)'],
    audit: { action: 'settings.pr-reviewer', target: (mode) => `pull request reviewer ${mode}`, detail: (mode) => ({ mode }) },
    said: (mode) => (mode === 'off' ? 'The factory no longer adds a reviewer to its pull requests.' : `The person a work item is assigned to is added as ${mode === 'required' ? 'a required' : 'an optional'} reviewer on its pull request.`),
  }),
  prOpenAs: choice(PR_OPEN_MODES, {
    default: 'draft',
    label: 'Draft or ready pull request',
    options: { draft: 'Open pull requests as drafts', ready: 'Open pull requests ready for review' },
    help: 'This applies when the factory creates the pull request: one that already exists is left as it is.',
    group: 'Plans and pull requests',
    stored: 'pr-open-as',
    command: 'pr-open-as',
    usage: ['Whether the factory opens a pull request as a draft or ready for review', '(draft by default). One that already exists is left as it is'],
    audit: { action: 'settings.pr-open-as', target: (mode) => `pull requests opened ${mode === 'draft' ? 'as drafts' : 'ready for review'}`, detail: (mode) => ({ mode }) },
    said: (mode) => (mode === 'draft' ? 'The factory opens its pull requests as drafts.' : 'The factory opens its pull requests ready for review. One that already exists is left as it is.'),
  }),
  autoReview: toggle({
    default: false,
    label: 'Automatic review of a new pull request',
    on: { option: 'Review pull requests automatically', inherited: 'reviewing pull requests automatically' },
    off: { option: 'Review only when someone asks', inherited: 'reviewing only when someone asks' },
    widens: true,
    help: 'An automatic review starts as soon as implement has opened or updated a pull request, and posts the findings that Reviews post findings from lets through, as any review does. Each one is a job of its own, so it counts toward the spending limits.',
    group: 'Plans and pull requests',
    stored: 'auto-review',
    command: 'auto-review',
    usage: ['Whether the factory reviews a pull request by itself as soon as implement', 'has opened or updated it (off by default)'],
    audit: switchAudit('settings.auto-review', 'automatic review', 'enabled'),
    said: (on) =>
      on
        ? 'The factory now reviews a pull request by itself as soon as implement has opened or updated it, and posts the findings review-post-severity lets through. Each one is a job of its own and counts toward the spending limits.'
        : 'The factory no longer reviews pull requests by itself. A review starts when someone adds factory:review.',
  }),
  reviewPostSeverity: choice(REVIEW_SEVERITIES, {
    default: 'high',
    label: 'Reviews post findings from',
    options: { high: 'High severity only', medium: 'Medium severity and higher', low: 'Low: every finding' },
    help: "The lowest severity a review posts as a thread of its own on the pull request: an automatic review, the review of a whole Feature, and a review someone asks for with `factory:review` alike. Findings below it are held back: the review's summary on the work item counts them by severity and lists them, and posts none of them. Where Safety-critical is on, every finding is posted whatever this says. The same bar decides when a pull request goes back for an address round: in a Feature run, a story's pull request goes back while a finding at or above it is open, and so does a Feature's pull request under `factory:auto`.",
    group: 'Plans and pull requests',
    stored: 'review-post-severity',
    command: 'review-post-severity',
    usage: ['The lowest severity a review posts as a thread on the pull request, and that sends', 'a pull request back for an address round in a Feature run (high by default)'],
    audit: { action: 'settings.review-post-severity', target: (from) => `reviews post findings from ${from}`, detail: (from) => ({ from }) },
    said: (from) =>
      from === 'low'
        ? 'Reviews now post every finding as a thread on the pull request, and any finding sends a pull request in a Feature run back for an address round.'
        : `Reviews now post only ${findingsFrom(2, from)} as threads on the pull request, and list the rest in their summary; those findings, and no others, send a pull request in a Feature run back for an address round.`,
  }),
  pipelineWaitMinutes: count({
    default: 10,
    min: 0,
    max: 120,
    unit: 'minutes',
    label: "Longest a review waits for the pull request's pipeline",
    help: "A review's agent starts at once. Once it has answered, the factory looks up the pipeline run of the commit reviewed, and waits for a run that is queued, still going or not there yet, until this long after the review started: the time the agent took counts. A run that failed is a finding of the factory's own. A run still going when the wait ends is reported as no result yet: the review and the pull request say not to merge until the run has finished and passed, but it is not a finding against the change. Set it a little above how long the repo's pipeline usually takes. While it waits the job counts as none of the Jobs at once, so another job can start, and its page says which run it waits for. 0 does not wait once the agent has answered.",
    group: 'Plans and pull requests',
    stored: 'pipeline-wait-minutes',
    command: 'pipeline-wait-minutes',
    usage: ["How long after a review starts it waits for the pull request's pipeline run", 'to finish, in minutes, from 0 to 120 (10 by default). 0 does not wait'],
    audit: { action: 'settings.pipeline-wait-minutes', target: (minutes) => `pipeline wait minutes ${minutes}`, detail: (minutes) => ({ minutes }) },
    said: (minutes) =>
      minutes === 0
        ? "From the next review, the factory does not wait for the pull request's pipeline run: once the agent has answered, it reports the result as it is."
        : `From the next review, the factory waits for the pull request's pipeline run to finish until ${minutes === 1 ? '1 minute' : `${minutes} minutes`} after the review started.`,
  }),
  autoAddress: toggle({
    default: false,
    label: 'Automatic address on a Waiting for author vote',
    on: { option: 'Address on a Waiting for author vote', inherited: 'addressing on a Waiting for author vote' },
    off: { option: 'Address only when someone asks', inherited: 'addressing only when someone asks' },
    widens: true,
    help: 'A reviewer who votes Waiting for author on a pull request the factory opened starts the address stage, once per vote. The reviewer must be allowed to start jobs, and the pull request must have an open review comment.',
    group: 'Plans and pull requests',
    stored: 'auto-address',
    command: 'auto-address',
    usage: ['Whether a reviewer\'s "Waiting for author" vote on a pull request the factory', 'opened starts an address job by itself (off by default)'],
    audit: switchAudit('settings.auto-address', 'automatic address', 'enabled'),
    said: (on) =>
      on
        ? 'A "Waiting for author" vote on a pull request the factory opened now starts an address job by itself, when the voter is allowed to start jobs and the pull request has open review comments. Each one is a job of its own and counts toward the spending limits.'
        : 'A vote on a pull request no longer starts a job. Review comments are addressed when someone adds factory:address.',
  }),
  autoFixConflicts: toggle({
    default: true,
    label: 'Fix conflicts automatically',
    on: { option: 'Fix a conflicted pull request by itself', inherited: 'fixing a conflicted pull request by itself' },
    off: { option: 'Fix a conflict only when someone asks', inherited: 'fixing a conflict only when someone asks' },
    widens: true,
    help: 'When Azure DevOps finds that a pull request the factory opened conflicts with the branch it merges into, the factory tags its work item `factory:conflict`, says so on it, and starts the fix stage by itself, once for each conflict: fix merges that branch in, has the agent resolve the conflicts, verifies the result and pushes the merge. Off, the comment asks for `factory:fix` instead. Each fix is a job of its own, so it counts toward the spending limits and the limit of fix attempts. On, a Feature run also keeps its Feature branch up to date: between two stories, a default branch that has moved on is merged into the Feature branch the same way, as a job of the Feature.',
    group: 'Plans and pull requests',
    stored: 'auto-fix-conflicts',
    command: 'auto-fix-conflicts',
    usage: ['Whether a pull request the factory opened that conflicts with the branch it', 'merges into starts a fix job by itself, once for each conflict (on by default)'],
    audit: switchAudit('settings.auto-fix-conflicts', 'automatic conflict fix', 'enabled'),
    said: (on) =>
      on
        ? 'A pull request the factory opened that conflicts with the branch it merges into now starts a fix job by itself, once for each conflict. Each one is a job of its own and counts toward the spending limits.'
        : 'A conflicted pull request no longer starts a job by itself. Its work item is still tagged factory:conflict and told, and a conflict is fixed when someone adds factory:fix.',
  }),
  fixAndAddressRounds: count({
    default: 4,
    min: 0,
    max: 20,
    unit: 'rounds',
    label: 'Fix and address rounds',
    help: "In a Feature run, how many times a story's pull request may go back for an address job (for findings at or above Reviews post findings from, or acceptance criteria the review found unmet) or a fix job (for a conflict with the Feature branch) before the story counts as stuck. Each round is reviewed again. 0 merges a story only when its first review clears the bar. On a Feature tagged `factory:auto`, it is also how many fix (for a failed pipeline run) and address (for findings at or above Reviews post findings from) rounds the Feature's pull request into the default branch is given before the run stops and its owner is told.",
    group: 'Plans and pull requests',
    stored: 'fix-and-address-rounds',
    command: 'fix-and-address-rounds',
    usage: ["In a Feature run, how many address or fix rounds a story's pull request is given", 'before the story counts as stuck, from 0 to 20 (4 by default)'],
    audit: { action: 'settings.fix-and-address-rounds', target: (rounds) => `fix and address rounds ${rounds}`, detail: (rounds) => ({ rounds }) },
    said: (rounds) =>
      rounds === 0
        ? 'In a Feature run, a story is now merged only when its first review clears the bar; otherwise it counts as stuck.'
        : `In a Feature run, a story's pull request is now given up to ${rounds === 1 ? '1 address or fix round' : `${rounds} address or fix rounds`}, each reviewed again, before the story counts as stuck.`,
  }),
  stuckRetries: count({
    default: 1,
    min: 0,
    max: 5,
    unit: 'retries',
    label: 'Retries when a story gets stuck',
    help: "In a Feature run, how many times the step a story got stuck at is run again before the story counts as stuck: a job that failed, a pull request Azure DevOps did not merge, or a plan the independent check did not approve (written again with the check's reasons). Each step of a story has its own count. Findings left after the last address round are not retried: the rounds were the retries. A Feature's Plan can say otherwise.",
    group: 'Plans and pull requests',
    stored: 'stuck-retries',
    command: 'stuck-retries',
    usage: ['In a Feature run, how many times the step a story got stuck at is run again', 'before the story counts as stuck, from 0 to 5 (1 by default)'],
    audit: { action: 'settings.stuck-retries', target: (retries) => `stuck retries ${retries}`, detail: (retries) => ({ retries }) },
    said: (retries) =>
      retries === 0
        ? 'In a Feature run, a story now counts as stuck the first time a step of it fails.'
        : `In a Feature run, the step a story got stuck at is now run again up to ${retries === 1 ? 'once' : `${retries} times`} before the story counts as stuck.`,
  }),
  stuckAction: choice(STUCK_ACTIONS, {
    default: 'stop',
    label: 'When a story is still stuck',
    options: { stop: 'Stop the Feature run', skip: 'Skip the story and those that depend on it' },
    help: "In a Feature run, what follows once a stuck story's retries are used. Skip parks the story, and every story after it in the Build order that a Predecessor link says depends on it, and builds the rest; the Feature waits for a person while any is parked. A Feature's Plan can say otherwise.",
    group: 'Plans and pull requests',
    stored: 'stuck-action',
    command: 'stuck-action',
    usage: ['In a Feature run, whether a story still stuck after its retries stops the run or', 'is skipped with the stories that depend on it (stop by default)'],
    audit: { action: 'settings.stuck-action', target: (action) => `stuck story ${action}`, detail: (action) => ({ action }) },
    said: (action) =>
      action === 'stop'
        ? 'In a Feature run, a story still stuck after its retries now stops the run.'
        : 'In a Feature run, a story still stuck after its retries is now parked, with the stories that depend on it, and the rest are built.',
  }),
  safetyCritical: toggle({
    default: false,
    label: 'Safety-critical',
    on: { option: 'Require a safety impact section in plans and reviews', inherited: 'requiring a safety impact section in plans and reviews' },
    off: { option: 'Plan and review as usual', inherited: 'planning and reviewing as usual' },
    widens: false,
    help: 'On, the plan and the review are told to write a Safety impact section: what the change could affect, the units and the coordinate and sign conventions involved, the timing, concurrency or interlock behaviour it touches and the hazards to re-examine, or that there is none and why. A plan or a review without that section fails its job, and nothing of it is posted. Every review then posts every finding, whatever Reviews post findings from says; only those at or above it send a pull request back for an address round. The section is a draft for a person to judge, not the team\'s risk analysis.',
    group: 'Plans and pull requests',
    stored: 'safety-critical',
    command: 'safety-critical',
    usage: ['Whether plans and reviews must have a Safety impact section, and every review', 'posts every finding (off by default)'],
    audit: switchAudit('settings.safety-critical', 'safety-critical', 'critical'),
    said: (on) =>
      on
        ? 'Plans and reviews must now have a Safety impact section, or their job fails and nothing is posted. Every review posts every finding.'
        : 'Plans and reviews are written as before, with no Safety impact section, and a review posts the findings review-post-severity lets through.',
  }),
  relatedWorkItems: count({
    default: 10,
    min: 0,
    max: 25,
    unit: 'work items',
    label: 'Related work items read whole',
    noRepo: true,
    help: "Every stage is given the content of this many of the work item's related work items: those it links to other than its parent, which is given whole anyway, and its children. Requirements come first, then the others in the order of their links; each is cut to 4,000 characters and all of them together to 24,000. The rest stay one line each under Linked work items, as every link did before.",
    group: 'What a stage reads',
    stored: 'related-work-items',
    command: 'related-work-items',
    usage: ["How many of a work item's related work items each stage is given whole, from 0", 'to 25 (10 by default). 0 gives each link one line only'],
    audit: { action: 'settings.related-work-items', target: (items) => `related work items ${items}`, detail: (items) => ({ items }) },
    said: (items) =>
      items === 0 ? "A stage is now given one line for each of a work item's links, and none of them whole." : `A stage is now given up to ${items === 1 ? '1 related work item' : `${items} related work items`} whole.`,
  }),
  requirementTypes: list(
    {
      default: [...DEFAULT_REQUIREMENT_TYPES],
      label: 'Work item types that are requirements',
      none: 'No type: every related item is background',
      listed: 'Only the types listed',
      box: 'Type names or patterns, one per line',
      items: 'work item type patterns',
      argument: 'type',
      tidied: 'each once, without the spaces around it, with a run of spaces in it as one',
      example: ['Requirement', 'Product Backlog Item'],
      itemProblem: typePatternProblem,
      widens: false,
      noRepo: true,
      help: "A related work item whose type's name matches one of these is given to a stage as a requirement the change must satisfy, in a section of its own, and not as background. Give a type's name, or a pattern with `*` for any characters; case does not matter. The default, `*requirement*`, matches CMMI's Requirement and an inherited process's types such as Regulatory Requirement, and no type of the stock Basic, Agile or Scrum process. A project's process decides its types, so a repo has its project's.",
      group: 'What a stage reads',
      stored: 'requirement-types',
      command: 'requirement-types',
      usage: ['The work item types a related work item is a requirement of, by name or with *', 'for any characters, comma separated, or "none" (*requirement* by default)'],
      audit: { action: 'settings.requirement-types', target: (types) => (types.length === 0 ? 'no requirement types' : types.length === 1 ? '1 requirement type' : `${types.length} requirement types`), detail: (types) => ({ types }) },
      said: (types) =>
        types.length === 0
          ? 'No related work item is given as a requirement now: each is given as background.'
          : `A related work item of a type matching ${types.join(', ')} is now given to a stage as a requirement the change must satisfy.`,
    },
    tidyTypePattern,
    MAX_REQUIREMENT_TYPES,
  ),
  discovery: toggle({
    default: false,
    label: 'Discovery in other repos and work items',
    on: { option: 'Give plan, implement and review the discovery tools', inherited: 'giving plan, implement and review the discovery tools' },
    off: { option: 'Read only what the work item links to', inherited: 'reading only what the work item links to' },
    widens: true,
    help: "On, and with a reader credential stored, the plan, implement and review stages are given read-only tools that search code and work items across the organization, read a work item, list repos, and read a file or a folder at a branch, a tag or a commit. The factory makes those calls itself, as the reader identity, so the agent never has a credential, and Azure DevOps lets it read only what that identity may. Every answer is capped, marked as data and not instructions, and each call is in the job's transcript. Off, or with no reader credential, a stage reads only its own repo and what the work item links to.",
    group: 'What a stage reads',
    stored: 'discovery',
    command: 'discovery',
    usage: ['Whether plan, implement and review may search and read other repos and work items', 'with the reader credential (off by default)'],
    audit: switchAudit('settings.discovery', 'discovery', 'enabled'),
    said: (on) =>
      on
        ? 'Plan, implement and review are now given the discovery tools, while a reader credential is stored: they may search and read other repos and work items, as far as the reader identity may.'
        : 'Plan, implement and review now read only their own repo and what the work item links to.',
  }),
  discoveryLogLines: count({
    default: 30,
    min: 0,
    max: 150,
    unit: 'lines',
    label: 'Log lines discovery gives of a failed step',
    help: "When a stage given the discovery tools reads a failed pipeline run, it is given each failed step's errors and this many of the last lines of its log, at most five steps. Pipeline logs can hold what a build printed, such as paths, versions and the output of tests, and what a stage reads is in its job's transcript, which everyone who may see the dashboard can read.",
    group: 'What a stage reads',
    stored: 'discovery-log-lines',
    command: 'discovery-log-lines',
    usage: ["How many of the last lines of a failed step's log the discovery tools give, from 0", 'to 150 (30 by default). 0 gives the steps and their errors, and no log text'],
    audit: { action: 'settings.discovery-log-lines', target: (lines) => `discovery log lines ${lines}`, detail: (lines) => ({ lines }) },
    said: (lines) =>
      lines === 0
        ? "The discovery tools now give a failed pipeline run's steps and their errors, and no log text."
        : `The discovery tools now give up to the last ${lines === 1 ? 'line' : `${lines} lines`} of each failed step's log.`,
  }),
  protectedPaths: list(
    {
      default: [],
      label: 'Paths the agent may not change',
      none: 'No protected paths',
      listed: 'Only the paths listed',
      box: 'Path patterns from the root of the repo, one per line',
      items: 'path patterns',
      argument: 'pattern',
      tidied: 'each once, without the spaces around it or a leading `./`',
      example: ['docs/legal', '**/*.pem'],
      itemProblem: pathPatternProblem,
      help: "A change that adds, changes, deletes or renames a file one of these matches is not committed: the job fails and names the files and the patterns they matched. Give paths from the root of the repo: `docs/legal` for a folder and everything in it, `*` for any part of a name and `**` for any number of folders, as in `**/*.pem`. The agent's file tools are refused them as well, and so are its commands as far as the sandbox can name them.",
      group: 'What a change may touch',
      stored: 'protected-paths',
      command: 'protected-paths',
      usage: ['Path patterns the factory never commits a change to, comma separated, or', '"none" (none by default). A change touching one fails the job'],
      audit: { action: 'settings.protected-paths', target: pathsCount('protected'), detail: (patterns) => ({ patterns }) },
      said: (patterns) =>
        patterns.length === 0 ? 'No path is protected now: the factory commits a change wherever it is.' : `A change touching ${patterns.join(', ')} now fails its job, and nothing of it is committed.`,
    },
    tidyPathPattern,
    MAX_PATH_PATTERNS,
  ),
  watchedPaths: list(
    {
      default: DEFAULT_WATCHED_PATHS.map((entry) => entry.pattern),
      label: 'Paths a change is flagged for',
      none: 'Flag no path',
      listed: 'Only the paths listed',
      box: 'Path patterns from the root of the repo, one per line',
      items: 'path patterns',
      argument: 'pattern',
      tidied: 'each once, without the spaces around it or a leading `./`',
      example: ['**/*.test.*', '.github/workflows/**'],
      itemProblem: pathPatternProblem,
      help: 'A change that touches one of these is pushed as usual, and its pull request, the comment on its work item and the review of it say so near the top, with each file and why it is watched: a change to a test or a gate can make a check pass by weakening it. The defaults are test files, pipeline files, lint, build and test configuration, agent instructions, and `package.json` files, which are flagged only when their `scripts` change.',
      group: 'What a change may touch',
      stored: 'watched-paths',
      command: 'watched-paths',
      usage: ['Path patterns a change is flagged for on its pull request and in its review,', 'comma separated, or "none" (tests, pipelines, build configuration by default)'],
      audit: { action: 'settings.watched-paths', target: pathsCount('watched'), detail: (patterns) => ({ patterns }) },
      said: (patterns) => (patterns.length === 0 ? 'No change is flagged for the paths it touches now.' : `A change touching ${patterns.join(', ')} is now flagged on its pull request and in its review.`),
    },
    tidyPathPattern,
    MAX_PATH_PATTERNS,
  ),
  requireVerification: toggle({
    default: false,
    label: 'A repo with no verification commands',
    on: { option: 'Refuse to change its code', inherited: 'refusing to change its code' },
    off: { option: 'Change its code, and say nothing was verified', inherited: 'changing its code and saying nothing was verified' },
    widens: false,
    help: "On, implement, fix, address and test are refused before anything is checked out when the repo has no verification commands, so the factory pushes nothing it has not checked itself. Set the commands in the repo's Commands section.",
    group: 'What a change may touch',
    stored: 'require-verification',
    command: 'require-verification',
    usage: ['Whether implement, fix, address and test are refused for a repo with no', 'verification commands (off by default)'],
    audit: switchAudit('settings.require-verification', 'verification required', 'required'),
    said: (on) =>
      on
        ? 'Implement, fix, address and test are now refused for a repo with no verification commands.'
        : 'A repo with no verification commands is changed as before, and each result says that the factory verified nothing itself.',
  }),
  dependencyFiles: list(
    {
      default: [...DEFAULT_DEPENDENCY_FILES],
      label: 'Dependency files',
      none: 'Only package.json and package-lock.json',
      listed: 'Those and the files listed',
      box: 'Path patterns from the root of the repo, one per line',
      items: 'path patterns',
      argument: 'pattern',
      tidied: 'each once, without the spaces around it or a leading `./`',
      example: ['**/requirements*.txt', '**/go.mod'],
      itemProblem: pathPatternProblem,
      help: "Every `package.json` and `package-lock.json` a change touches is read, and each package it adds, removes or changes is listed near the top of its pull request, of the comment on its work item and of its review. A change to a file one of these patterns matches is listed there too, as a file to read the diff of: the factory does not read it. The defaults are the manifests and lockfiles of Python, .NET, Go, Rust, Java, Ruby and PHP, and the lockfiles of Yarn and pnpm.",
      group: 'What a change may touch',
      stored: 'dependency-files',
      command: 'dependency-files',
      usage: ['Path patterns of dependency files besides package.json and package-lock.json,', 'comma separated, or "none" (the common manifests and lockfiles by default)'],
      audit: { action: 'settings.dependency-files', target: patternsCount('dependency file'), detail: (patterns) => ({ patterns }) },
      said: (patterns) =>
        patterns.length === 0
          ? 'Only package.json and package-lock.json are read for the dependencies a change touches now.'
          : `A change to ${patterns.join(', ')} is now listed among the dependency changes on its pull request and in its review, besides package.json and package-lock.json.`,
    },
    tidyPathPattern,
    MAX_PATH_PATTERNS,
  ),
  refuseNewDependencies: toggle({
    default: false,
    label: 'A change that adds or upgrades a dependency',
    on: { option: 'Refuse it, unless the work item is tagged factory:allow-dependencies', inherited: 'refusing it unless the work item is tagged factory:allow-dependencies' },
    off: { option: 'Push it, listed on the pull request', inherited: 'pushing it, listed on the pull request' },
    widens: false,
    help: 'On, a change that adds a package or upgrades one, directly or as a dependency of another, is not committed: the job fails and names the packages. A range that admits newer versions than it did counts as an upgrade, and so does a change to a dependency file the factory does not read; a package removed or downgraded does not. A work item tagged `factory:allow-dependencies` is let through.',
    group: 'What a change may touch',
    stored: 'refuse-new-dependencies',
    command: 'refuse-new-dependencies',
    usage: ['Whether a change that adds or upgrades a dependency fails its job, unless the', 'work item is tagged factory:allow-dependencies (off by default)'],
    audit: switchAudit('settings.refuse-new-dependencies', 'new dependencies refused', 'refused'),
    said: (on) =>
      on
        ? 'A change that adds or upgrades a dependency now fails its job, and nothing of it is committed, unless its work item is tagged factory:allow-dependencies.'
        : 'A change that adds or upgrades a dependency is pushed as before, with the packages listed on its pull request.',
  }),
  allowedHosts: list(
    {
      default: [...DEFAULT_ALLOWED_HOSTS],
      label: "Hosts the agent's commands may reach",
      none: 'No host: no network at all',
      listed: 'Only the hosts listed',
      box: 'Host names, one per line',
      items: 'host names',
      argument: 'name',
      tidied: 'in lower case and each once',
      example: ['registry.npmjs.org', '*.example.com'],
      itemProblem: hostProblem,
      help: "The shell commands an agent runs in its sandbox, and the repo's setup and verification commands, which the factory runs in the same sandbox, reach the network through a proxy that lets through only these hosts. Give a host name such as `registry.npmjs.org`, or `*.example.com` for every host under a domain, and list `example.com` too for the domain itself. The defaults are the common package registries. Where the factory runs with no sandbox, nothing is held back.",
      group: 'Agent sandbox',
      stored: 'allowed-hosts',
      command: 'allowed-hosts',
      usage: ["The hosts the agent's sandboxed commands may reach, comma separated, or", '"none" for no network (the common package registries by default)'],
      audit: { action: 'settings.allowed-hosts', target: hostsCount, detail: (hosts) => ({ hosts }) },
      said: (hosts) =>
        hosts.length === 0 ? "The agent's sandboxed commands now reach no host at all." : `The agent's sandboxed commands may now reach ${hosts.join(', ')}, and no other host.`,
    },
    tidyHost,
    MAX_ALLOWED_HOSTS,
  ),
  agentCommandMinutes: count({
    default: 30,
    min: 2,
    max: 240,
    unit: 'minutes',
    label: "Longest an agent's shell command may run",
    help: "For implement, fix, address and test, whose agents run commands of their own choosing. The agent is told both limits, so that it gives a long build a longer time or runs it in the background. Raise it for a repo whose build takes longer, such as a large Rust or C++ workspace. The repo's setup and verification commands have a limit of their own.",
    group: 'Agent sandbox',
    stored: 'agent-command-minutes',
    command: 'agent-command-minutes',
    usage: ["How long one of the agent's shell commands may run, in minutes, from 2 to 240", '(30 by default). A command given no time of its own stops after 10'],
    audit: { action: 'settings.agent-command-minutes', target: (minutes) => `agent command minutes ${minutes}`, detail: (minutes) => ({ minutes }) },
    said: (minutes) => `From the next job, one of the agent's shell commands may run for up to ${minutes} minutes.`,
  }),
  commandMinutes: count({
    default: 20,
    min: 1,
    max: 240,
    unit: 'minutes',
    label: 'Longest a setup or verification command may run',
    help: "Each of the repo's setup, verification and holdout commands, which the factory runs itself, is stopped when it runs longer than this, and the job fails saying it ran out of time. Raise it for a repo whose build or tests take longer, such as a large Rust or C++ workspace on a small machine. The agent's own commands have a limit of their own.",
    group: 'Agent sandbox',
    stored: 'command-minutes',
    command: 'command-minutes',
    usage: ["How long one of the repo's setup, verification or holdout commands may run,", 'in minutes, from 1 to 240 (20 by default)'],
    audit: { action: 'settings.command-minutes', target: (minutes) => `command minutes ${minutes}`, detail: (minutes) => ({ minutes }) },
    said: (minutes) => `From the next job, one of the repo's setup, verification or holdout commands may run for up to ${minutes} minutes.`,
  }),
  warmCacheGb: count({
    default: 4,
    min: 1,
    max: 1_000,
    unit: 'GB',
    label: "Largest a repo's warm cache may be",
    help: "One cache of the repo's warm-up, as its commands leave it. A warm-up whose cache is larger fails, saying the size it reached, and its jobs start without a cache for that key. Raise it for a repo whose build fills a large cache, such as a Rust workspace's `target` folder, and raise the limit for all of them with it.",
    group: 'Agent sandbox',
    stored: 'warm-cache-gb',
    command: 'warm-cache-gb',
    usage: ["The largest one of a repo's warm caches may be, in GB, from 1 to 1000", '(4 by default). A warm-up whose cache is larger fails'],
    audit: { action: 'settings.warm-cache-gb', target: (gb) => `warm cache ${gb} GB`, detail: (gb) => ({ gb }) },
    said: (gb) => `From the next warm-up, one of the repo's warm caches may be up to ${gb} GB. A cache already filled is not removed for it.`,
  }),
  allowUnsandboxedAgents: toggle({
    default: false,
    label: 'Agents on a machine with no sandbox',
    on: { option: 'Run implement, fix, address and test unconfined', inherited: 'running them unconfined' },
    off: { option: 'Refuse implement, fix, address and test', inherited: 'refusing them' },
    widens: true,
    factoryOnly: true,
    help: "Only for a machine where the agent's sandbox does not run, such as native Windows. Implement, fix, address and test run shell commands of their own choosing; with this on they run them unconfined, as the service's account, with its network access and whatever it can read, and so do the repo's setup and verification commands: only the agent's file tools are kept out of the data folder. Off, those stages are refused there. On Linux, macOS and WSL2 the sandbox is always used, whatever this says.",
    group: 'Agent sandbox',
    stored: 'allow-unsandboxed-agents',
    command: 'allow-unsandboxed-agents',
    usage: ['Run implement, fix, address and test without a sandbox on a machine that has', 'none, such as native Windows (off by default). Their commands run unconfined'],
    audit: switchAudit('settings.unsandboxed-agents', 'unsandboxed agents', 'allowed'),
    said: (on) =>
      on
        ? 'WARNING: where there is no sandbox, implement, fix, address and test now run their shell commands unconfined, as the service\'s account, with its network access. Each such job records that it ran without a sandbox.'
        : 'Implement, fix, address and test are refused where there is no sandbox.',
  }),
  retentionHold: toggle({
    default: false,
    label: 'Retention hold',
    on: { option: 'Hold every record from the retention policy', inherited: 'holding every record from the retention policy' },
    off: { option: 'Let the retention policy remove records', inherited: 'letting the retention policy remove records' },
    widens: false,
    help: "On, the retention policy removes nothing of a job in this scope: not its transcript, not the job's record, not the instructions its agent was given. Each run says how many jobs it kept back because of a hold. Export the change's record (on the Job or Work items screen) before switching it off again.",
    group: 'Records',
    stored: 'retention-hold',
    command: 'retention-hold',
    usage: ['Hold every record of a job from the retention policy, while a change is under', 'review or in dispute (off by default)'],
    audit: switchAudit('settings.retention-hold', 'retention hold', 'held'),
    said: (on) =>
      on
        ? 'The retention policy now removes nothing of any job: its transcript, its record and its instructions are kept until the hold is switched off.'
        : 'The retention hold is off: the retention policy removes records past their periods again, except where a project or a repo holds its own.',
  }),
  requireExactModels: toggle({
    default: false,
    label: 'Require exact model versions',
    on: { option: 'Refuse a job on a model that is not an exact version', inherited: 'refusing a job on a model that is not an exact version' },
    off: { option: 'Run on any model ID, with a warning', inherited: 'running on any model ID' },
    widens: false,
    help: 'On, a job is refused before anything is checked out when the model its stage runs on is not an exact version but an alias, such as `sonnet`, `claude-sonnet-4-5` or an ID ending in `-latest`, which can move to a new model without anyone choosing it. An ID ending in a date, such as `claude-haiku-4-5-20251001`, is exact, and so is one with no date from version 4.6 on, such as `claude-opus-5-5`. Either way, a model that is not exact is marked beside its stage.',
    group: 'Models',
    stored: 'require-exact-models',
    command: 'require-exact-models',
    usage: ['Whether a job is refused when its stage would run on a model that is not an', 'exact version, such as an alias (off by default)'],
    audit: switchAudit('settings.require-exact-models', 'exact models required', 'required'),
    said: (on) =>
      on
        ? 'A job is now refused when its stage would run on a model that is not an exact version.'
        : 'A job runs on the model its stage is set to, an alias included. A model that is not an exact version is still marked on the Settings screen and by status.',
  }),
  independentChecking: toggle({
    default: false,
    label: 'Independent checking',
    on: { option: 'Check a change on a different model from the one that wrote it', inherited: 'checking a change on a different model from the one that wrote it' },
    off: { option: 'Check a change on any model', inherited: 'checking a change on any model' },
    widens: false,
    help: 'On, a review is refused before anything is checked out when it would run on a model that wrote code on the pull request, by an implement, fix, address or test job, and a test job is refused when it would run on a model that wrote the change. The test stage is also told to decide which tests the work item and its acceptance criteria call for before it reads the implementation. Compare models by their exact IDs: an alias such as `opus` is not matched to the model it stands for, so require exact model versions as well. Either way, each comment names the model that wrote the change and the one that checked it.',
    group: 'Models',
    stored: 'independent-checking',
    command: 'independent-checking',
    usage: ['Whether a review or a test job is refused when it would run on a model that', 'wrote the change, and tests start from the requirement (off by default)'],
    audit: switchAudit('settings.independent-checking', 'independent checking', 'required'),
    said: (on) =>
      on
        ? 'A review or a test job is now refused when it would run on a model that wrote the change, and the test stage starts from the work item before it reads the code.'
        : 'Reviews and tests run on the model set for them, whichever model wrote the change, and the test stage is given its usual instructions.',
  }),
  directMessageOwner: toggle({
    default: false,
    label: "Direct message to the work item's owner",
    on: { option: 'Also send it to the owner in a direct message', inherited: 'also sending it to the owner in a direct message' },
    off: { option: 'Only mention the owner in the thread', inherited: 'only mentioning the owner in the thread' },
    help: "On a Slack app channel, a result to look at or a failure mentions the person the work item is assigned to in its thread. On, the factory also sends it to them in a direct message from the Slack app, with a link to the thread. The app's Messages tab must be on: see docs/integrations.md.",
    group: 'Notifications',
    stored: 'direct-message-owner',
    command: 'direct-message-owner',
    usage: ["Whether a result or a failure is also sent to the work item's owner in a direct", 'message from the Slack app, as well as mentioning them in its thread (off by default)'],
    audit: switchAudit('settings.direct-message-owner', 'direct message to the owner', 'enabled'),
    said: (on) =>
      on
        ? "A result to look at or a failure is now also sent to the work item's owner in a direct message from the Slack app."
        : "A result to look at or a failure only mentions the work item's owner in its thread, with no direct message.",
  }),
} as const satisfies Record<string, SimpleSetting>;

export type SimpleKey = keyof typeof SIMPLE_SETTINGS;
/** The value of each simple setting, as its schema gives it. */
export type SimpleValues = { [K in SimpleKey]: z.output<(typeof SIMPLE_SETTINGS)[K]['schema']> };

/** The setting that holds each stage's turn limit. */
export const TURN_LIMIT_KEYS = {
  triage: 'turnLimitTriage',
  refine: 'turnLimitRefine',
  plan: 'turnLimitPlan',
  implement: 'turnLimitImplement',
  review: 'turnLimitReview',
  fix: 'turnLimitFix',
  address: 'turnLimitAddress',
  test: 'turnLimitTest',
  'release-notes': 'turnLimitReleaseNotes',
} as const satisfies Record<Stage, SimpleKey>;

/** The entry of a stage's turn limit: its default, its name and its admin command. */
export const turnLimitSetting = (stage: Stage): CountSetting => SIMPLE_SETTINGS[TURN_LIMIT_KEYS[stage]];

/** A stage's turn limit in some level's values, such as those a job runs with. */
export const turnLimitOf = (values: Pick<SimpleValues, (typeof TURN_LIMIT_KEYS)[Stage]>, stage: Stage): number => values[TURN_LIMIT_KEYS[stage]];

/** The keys of the simple settings, in the registry's order. */
export const SIMPLE_KEYS = Object.keys(SIMPLE_SETTINGS) as SimpleKey[];

/** One simple setting's entry, as any kind. */
export const simpleSetting = (key: SimpleKey): SimpleSetting => SIMPLE_SETTINGS[key];

/** The simple settings as key and entry, in the registry's order. */
export const simpleSettings = (): [SimpleKey, SimpleSetting][] => SIMPLE_KEYS.map((key) => [key, simpleSetting(key)]);

/** Values the setting can take, at least two and its default among them: for the reference's examples, and for the tests every entry is run through. */
export function exampleValues(entry: SimpleSetting): unknown[] {
  switch (entry.kind) {
    case 'switch':
      return [true, false];
    case 'choice':
      return [...entry.values];
    case 'amount':
      return [null, 2.5];
    case 'count':
      return [...new Set([entry.default, entry.min, entry.max])];
    case 'list':
      return [entry.default, entry.example, []];
    case 'name':
      return [entry.default, entry.example];
  }
}

/** What the audit log records of the setting set to `value` for the whole factory. */
export function auditRecord(entry: SimpleSetting, value: unknown): { action: AuditAction; target: string; detail: Record<string, unknown> } {
  const audit = entry.audit as Declared<unknown>['audit'];
  return { action: audit.action, target: audit.target(value), detail: audit.detail(value) };
}

/** What the admin command's own command for the setting takes, as its help and a refusal show it. */
export function commandUsage(entry: SimpleSetting): string {
  switch (entry.kind) {
    case 'switch':
      return `${entry.command} <on|off>`;
    case 'choice':
      return `${entry.command} <${entry.values.join('|')}>`;
    case 'amount':
      return `set-limit ${entry.limit} <US dollars|none>`;
    case 'count':
      return `${entry.command} <${entry.min}-${entry.max}>`;
    case 'list':
      return `${entry.command} <${entry.argument},${entry.argument},...|none>`;
    case 'name':
      return `${entry.command} <name>`;
  }
}

/** What `override` takes for the setting as its value. */
export function overrideValues(entry: SimpleSetting): string {
  switch (entry.kind) {
    case 'switch':
      return `on|off|${INHERIT}`;
    case 'choice':
      return `${entry.values.join('|')}|${INHERIT}`;
    case 'amount':
      return `US dollars|none|${INHERIT}`;
    case 'count':
      return `${entry.min}-${entry.max}|${INHERIT}`;
    case 'list':
      return `${entry.argument},${entry.argument},...|none|${INHERIT}`;
    case 'name':
      return `name|${INHERIT}`;
  }
}
