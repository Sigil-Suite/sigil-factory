// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { countOverrides, STAGES, type ProjectSettingsView, type RepoGuidance, type RepoSettingsView, type ScopeOverrides } from '@sigil-factory/shared';
import { plural, STAGE_LABELS } from './format.js';

/**
 * What the General settings screen decides without asking anyone: which level and which
 * section an address means, what the picker says beside each level, and which guidance a
 * level is given by the levels above it. No I/O, so every rule here has a unit test.
 */

/** A level settings and guidance are written at: the whole factory, one project, or one repo. */
export type Level = { kind: 'factory' } | { kind: 'project'; project: string } | { kind: 'repo'; project: string; repo: string };

export const FACTORY: Level = { kind: 'factory' };

/** The sections of a level, each with an address of its own, and what each is called in the list of them. */
export const SECTIONS = {
  overview: 'Overview',
  access: 'Access',
  guidance: 'Guidance',
  repos: 'Repos',
  commands: 'Commands',
  models: 'Models',
  plans: 'Plans and pull requests',
  safety: 'Safety',
  capacity: 'Capacity',
  spending: 'Spending',
  notifications: 'Notifications',
  organization: 'Organization',
  'time-zone': 'Time zone',
  retention: 'Retention',
  branding: 'Branding',
} as const;
export type Section = keyof typeof SECTIONS;

/**
 * The sections of a level, in the order they are listed: those every level has, with a
 * project's repos or a repo's commands among them and the whole factory's Capacity, and for the
 * whole factory alone, below a line, the sections of what only the whole factory has.
 */
export function sectionsOf(kind: Level['kind']): { own: Section[]; factory: Section[] } {
  const between: Section[] = kind === 'project' ? ['repos'] : kind === 'repo' ? ['commands'] : [];
  const capacity: Section[] = kind === 'factory' ? ['capacity'] : [];
  return {
    own: ['overview', 'access', 'guidance', ...between, 'models', 'plans', 'safety', ...capacity, 'spending', 'notifications'],
    factory: kind === 'factory' ? ['organization', 'time-zone', 'retention', 'branding'] : [],
  };
}

/** Whether a level has a section of that name. */
const hasSection = (kind: Level['kind'], section: string): section is Section => {
  const { own, factory } = sectionsOf(kind);
  return [...own, ...factory].includes(section as Section);
};

/** What a level is called in a sentence: "the whole factory", or the project's or the repo's name. */
export const levelName = (level: Level) => (level.kind === 'factory' ? 'the whole factory' : level.kind === 'project' ? level.project : level.repo);

/**
 * The address of a level, of one of its sections, and of one row of that section, opened:
 * `#/settings/factory`, `#/settings/project/<project>` or `#/settings/repo/<project>/<repo>`,
 * then `/<section>` and `/<row>`, each name encoded. The Overview is the level's own address.
 */
export function levelHref(level: Level, section: Section = 'overview', row?: string): string {
  const names = level.kind === 'factory' ? ['factory'] : level.kind === 'project' ? ['project', level.project] : ['repo', level.project, level.repo];
  const rest = row !== undefined ? [section, row] : section === 'overview' ? [] : [section];
  return ['#/settings', ...[...names, ...rest].map(encodeURIComponent)].join('/');
}

const decoded = (segment: string): string | null => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
};

/** A level an address names, with the section and the row it names, if any, as they are written: neither is checked here. */
export interface Address {
  level: Level;
  section: string | null;
  row: string | null;
}

/**
 * What an address names, whether or not it exists. `/settings` alone, and anything that is
 * not an address of this screen, is the whole factory. The addresses from before sections,
 * `/settings/<project>` and `/settings/<project>/<repo>`, are read too. Null when the address
 * names a level but cannot be read: a name that is not validly encoded, or too many names.
 */
export function addressFromRoute(route: string): Address | null {
  const rest = /^\/settings\/(.+)$/.exec(route)?.[1] ?? '';
  const names = rest
    .split('/')
    .filter((segment) => segment !== '')
    .map(decoded);
  if (names.length === 0) {
    return { level: FACTORY, section: null, row: null };
  }
  if (names.includes(null)) {
    return null;
  }
  const [first, ...after] = names as [string, ...string[]];
  /** The level, and after its names a section and a row. */
  const named = (level: Level, more: string[]): Address | null => (more.length > 2 ? null : { level, section: more[0] ?? null, row: more[1] ?? null });
  if (first === 'factory') {
    return named(FACTORY, after);
  }
  const [one, two] = after;
  if (first === 'project' && one !== undefined) {
    return named({ kind: 'project', project: one }, after.slice(1));
  }
  if (first === 'repo' && one !== undefined && two !== undefined) {
    return named({ kind: 'repo', project: one, repo: two }, after.slice(2));
  }
  // An address from before sections: a project, or a project and a repo.
  if (after.length > 1) {
    return null;
  }
  return { level: one === undefined ? { kind: 'project', project: first } : { kind: 'repo', project: first, repo: one }, section: null, row: null };
}

/** The level an address names, whether or not it exists; null when the address cannot be read. */
export const levelFromRoute = (route: string): Level | null => addressFromRoute(route)?.level ?? null;

/** The level a screen shows, with the project and the repo it is about, its section, and what to say when the address named something else. */
export interface Selection {
  level: Level;
  project: ProjectSettingsView | null;
  repo: RepoSettingsView | null;
  section: Section;
  /** The row of the section the address opens, or null. */
  row: string | null;
  /** One line saying what the address named that is not here, or null. The whole factory, or the level's Overview, is shown instead. */
  notFound: string | null;
}

/**
 * The level and the section an address selects among the projects and repos the factory
 * knows. An address that names a project or a repo that is not there selects the whole
 * factory, and one that names a section the level does not have selects the level's
 * Overview; each says so.
 */
export function selectLevel(route: string, projects: ProjectSettingsView[]): Selection {
  const factory = (notFound: string | null): Selection => ({ level: FACTORY, project: null, repo: null, section: 'overview', row: null, notFound });
  const named = addressFromRoute(route);
  if (named === null) {
    return factory('This address does not name a project or a repo, so the whole factory is shown.');
  }
  let found: Pick<Selection, 'level' | 'project' | 'repo'> = { level: FACTORY, project: null, repo: null };
  if (named.level.kind !== 'factory') {
    const { project: name } = named.level;
    const project = projects.find((entry) => entry.name === name);
    if (!project) {
      return factory(`The project ${name} was not found, so the whole factory is shown.`);
    }
    found = { level: named.level, project, repo: null };
    if (named.level.kind === 'repo') {
      const { repo: repoName } = named.level;
      const repo = project.repos.find((entry) => entry.name === repoName);
      if (!repo) {
        return factory(`The repo ${repoName} was not found in ${name}, so the whole factory is shown.`);
      }
      found = { ...found, repo };
    }
  }
  if (named.section === null) {
    return { ...found, section: 'overview', row: null, notFound: null };
  }
  if (!hasSection(found.level.kind, named.section)) {
    return { ...found, section: 'overview', row: null, notFound: `There is no section ${named.section} for ${levelName(found.level)}, so its Overview is shown.` };
  }
  return { ...found, section: named.section, row: named.row, notFound: null };
}

/** The pieces guidance is written in, in the order an editor shows them: every stage, then each stage. */
export const GUIDANCE_KEYS = ['all', ...STAGES] as const;
export type GuidanceKey = (typeof GUIDANCE_KEYS)[number];

/** What a piece is called: `Every stage`, or `Plan only`. */
export const pieceLabel = (key: GuidanceKey) => (key === 'all' ? 'Every stage' : `${STAGE_LABELS[key]} only`);

/** How many pieces of guidance a level has written, in words. */
export const notes = (guidance: RepoGuidance) => {
  const written = Object.keys(guidance).length;
  return written === 0 ? 'None' : plural(written, 'note');
};

/** "Own settings" in words: how many a level sets itself. */
export const ownSettings = (overrides: ScopeOverrides, above: string) => {
  const count = countOverrides(overrides);
  return count === 0 ? `All the same as ${above}` : count === 1 ? '1 set here' : `${count} set here`;
};

/** What a project or a repo sets for itself: a repo has its commands as well. */
export interface OwnSettings {
  overrides: ScopeOverrides;
  guidance: RepoGuidance;
  setupCommands?: string[];
  verifyCommands?: string[];
  holdoutCommands?: string[];
  holdoutFolder?: string | null;
  jobEnvironment?: string[];
  warmUp?: { commands: string[] };
}

/** How many of a repo's lists of commands, its environment and its warm-up are not empty, and whether it has a holdout folder: each is one thing the repo sets for itself. */
const commandLists = (level: OwnSettings) =>
  [level.setupCommands ?? [], level.verifyCommands ?? [], level.holdoutCommands ?? [], level.jobEnvironment ?? [], level.warmUp?.commands ?? []].filter((commands) => commands.length > 0).length + (level.holdoutFolder ? 1 : 0);

/** How many things a project or a repo sets itself: its own settings, its pieces of guidance and, for a repo, its lists of commands. */
export const setCount = (level: OwnSettings) => countOverrides(level.overrides) + Object.keys(level.guidance).length + commandLists(level);

/** What the picker says beside a project or a repo: `off`, or how many things it sets itself when it sets any. */
export function stateText(level: OwnSettings & { enabled: boolean }): string {
  const set = setCount(level);
  return !level.enabled ? 'off' : set > 0 ? `${set} set` : '';
}

/** What is said of a repo Azure DevOps no longer lists: deleted there, or never there. */
export const MISSING_REPO = 'Not in Azure DevOps';

/** A repo's state in the list of levels: missing from Azure DevOps before anything else, then as `stateText` says. */
export function repoStateText(repo: OwnSettings & { enabled: boolean; missingSince: number | null }): string {
  return repo.missingSince !== null ? 'not in Azure DevOps' : stateText(repo);
}

/** How many of a project's repos the factory may work in: `1 of 3`. */
export const reposSwitchedOn = (project: ProjectSettingsView) => `${project.repos.filter((repo) => repo.enabled).length} of ${project.repos.length}`;

/** What is said of a repo whose holdout commands have no folder to run on. */
export const HOLDOUT_WITHOUT_FOLDER = 'Holdout commands are set but no holdout folder: implement, fix, address and test are refused in this repo until one is set.';

/** What is said of a repo the factory works in and has no verification commands for. */
export const NO_VERIFICATION_WARNING = 'No verification commands: the factory publishes without checking the result itself.';

/**
 * Whether a repo is to be marked with that warning: it is switched on, so the factory may
 * push changes there, and it has no verification commands, so nothing is run before a push.
 * A repo that is off is not marked: the factory does not work there.
 */
export const publishesUnchecked = (repo: Pick<RepoSettingsView, 'enabled' | 'verifyCommands'>) => repo.enabled && repo.verifyCommands.length === 0;

/** Guidance one level above says, with where it comes from. */
export interface InheritedGuidance {
  /** Where it was written, as the agent's instructions head it: `For every repository`, or `For the project Contoso Labs`. */
  source: string;
  /** The address of that level's guidance, where it is edited. */
  href: string;
  /** What it says, piece by piece, in the order an agent is given them. */
  pieces: { key: GuidanceKey; label: string; text: string }[];
}

/**
 * What the levels above a project or a repo already say, in the order an agent is given
 * it: the factory's, then (for a repo) the project's. Guidance adds up, so all of it
 * applies at the level as well as what is written there. A level that says nothing is left
 * out, and the whole factory has no level above it.
 */
export function inheritedGuidance(level: Level, factory: RepoGuidance, project: RepoGuidance = {}): InheritedGuidance[] {
  if (level.kind === 'factory') {
    return [];
  }
  const above: [source: string, at: Level, guidance: RepoGuidance][] = [['For every repository', FACTORY, factory]];
  if (level.kind === 'repo') {
    above.push([`For the project ${level.project}`, { kind: 'project', project: level.project }, project]);
  }
  return above
    .map(([source, at, guidance]) => ({
      source,
      href: levelHref(at, 'guidance'),
      pieces: GUIDANCE_KEYS.map((key) => ({ key, label: pieceLabel(key), text: (guidance[key] ?? '').trim() })).filter((piece) => piece.text !== ''),
    }))
    .filter((entry) => entry.pieces.length > 0);
}
