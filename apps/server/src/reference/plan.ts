// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { noReferenceFields, parseReferenceField, REFERENCE_KIND_WORDS, referenceFieldsProblem, SUITE_OWN_FIELDS, type AdoCredentialChoice, type ReferenceFields, type Stage } from '@sigil-factory/shared';
import { caseStages, FIXTURE_SETUP_COMMANDS, FIXTURE_VERIFY_COMMANDS, rootCase, type ReferenceCase, type WorkItemKind } from './cases.js';
import type { RepoVerdict } from './fixture-check.js';

/**
 * What `reference-suite` was asked, what it found, and what it would do: read without
 * touching anything, so that without `--yes` the command shows its plan and stops, and with
 * it a plan that has problems is refused before anything is created.
 */

export const REFERENCE_SUITE_USAGE =
  'Usage: factory reference-suite --project <project> --repo <repo> --out <folder> [--timeout <minutes>] [--requirement-field <field>=<value>]... [--bug-field <field>=<value>]... [--keep] [--yes]';

export interface SuiteOptions {
  project: string;
  repo: string;
  /**
   * The folder the report is written to, as a Markdown file and a JSON file. Null for a run
   * started from the dashboard, whose report is kept with the run only (`reference_runs`).
   */
  out: string | null;
  /** How long each case may take, in minutes. */
  timeoutMinutes: number;
  /** Leave the pull requests open, their branches in place and the work items open. */
  keep: boolean;
  /** Fields set on each work item the suite creates, besides its own, by kind: those the organization's process requires. */
  fields: ReferenceFields;
  yes: boolean;
}

export const DEFAULT_TIMEOUT_MINUTES = 60;

/** Reads the command's arguments, or says what is wrong with them. */
export function parseSuiteArgs(args: string[]): { ok: true; options: SuiteOptions } | { ok: false; problem: string } {
  const options: Partial<SuiteOptions> & { keep: boolean; yes: boolean; fields: ReferenceFields } = { keep: false, yes: false, fields: noReferenceFields() };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    if (argument === '--yes' || argument === '--keep') {
      options[argument === '--yes' ? 'yes' : 'keep'] = true;
      continue;
    }
    const fieldKind = argument === '--bug-field' ? 'bug' : argument === '--requirement-field' ? 'requirement' : null;
    if (argument !== '--project' && argument !== '--repo' && argument !== '--out' && argument !== '--timeout' && fieldKind === null) {
      return { ok: false, problem: `Unknown option "${argument}".\n${REFERENCE_SUITE_USAGE}` };
    }
    const value = args[(index += 1)]?.trim();
    if (!value) {
      return { ok: false, problem: `${argument} needs a value.\n${REFERENCE_SUITE_USAGE}` };
    }
    if (fieldKind) {
      const field = parseReferenceField(value);
      if (!field.ok) {
        return { ok: false, problem: `${argument}: ${field.problem}` };
      }
      options.fields[fieldKind].push(field.value);
    } else if (argument === '--timeout') {
      const minutes = Number(value);
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 24 * 60) {
        return { ok: false, problem: '--timeout is a whole number of minutes, from 1 to 1440.' };
      }
      options.timeoutMinutes = minutes;
    } else {
      options[argument.slice(2) as 'project' | 'repo' | 'out'] = value;
    }
  }
  if (!options.project || !options.repo || !options.out) {
    return { ok: false, problem: `Name the project, the repo dedicated to the suite, and the folder for the report.\n${REFERENCE_SUITE_USAGE}` };
  }
  for (const kind of ['requirement', 'bug'] as const) {
    const problem = referenceFieldsProblem(kind, options.fields[kind]);
    if (problem) {
      return { ok: false, problem: `${REFERENCE_KIND_WORDS[kind].flag}: ${problem}` };
    }
  }
  return {
    ok: true,
    options: { project: options.project, repo: options.repo, out: options.out, timeoutMinutes: options.timeoutMinutes ?? DEFAULT_TIMEOUT_MINUTES, keep: options.keep, fields: options.fields, yes: options.yes },
  };
}

/** The work item types the cases are created as, as the project's process names them. */
export interface CaseTypes {
  requirement: string | null;
  bug: string | null;
}

/**
 * The types the cases are created as, from the types the project has: the first of the common
 * processes' requirement types (Agile's User Story, Scrum's Product Backlog Item, CMMI's
 * Requirement, Basic's Issue), and a Bug where the process has one. Matched in any case.
 */
export const REQUIREMENT_TYPES = ['User Story', 'Product Backlog Item', 'Requirement', 'Issue'] as const;
export function caseTypes(available: string[]): CaseTypes {
  const find = (wanted: string) => available.find((name) => name.trim().toLowerCase() === wanted.toLowerCase()) ?? null;
  return { requirement: REQUIREMENT_TYPES.map(find).find((name) => name !== null) ?? null, bug: find('Bug') };
}

/** A field of a work item type, as `GET wit/workitemtypes/{type}` lists it: required when Azure DevOps fills in no value for it. */
export interface TypeField {
  /** Its reference name, such as `Custom.Team`. */
  field: string;
  name: string;
  /** Always required, with no default value: a work item of the type cannot be created without it. */
  required: boolean;
}

/** A case type's fields, or why they could not be read. */
export type TypeFields = { type: string; fields: TypeField[] } | { type: string; error: string };

/**
 * The fields a work item of the type needs that the suite does not set and Azure DevOps does
 * not fill in: required with no default, other than Azure DevOps's own `System.` fields (the
 * area and iteration, which it fills in) and those the suite writes itself.
 */
export const fieldsToGive = (fields: readonly TypeField[]): TypeField[] =>
  fields.filter((each) => each.required && !/^System\./i.test(each.field) && !SUITE_OWN_FIELDS.some((own) => own.toLowerCase() === each.field.toLowerCase()));

/** Who the factory's credential adds the tags as, and whether a tag from them starts a job in the repo. */
export interface Tagger {
  name: string;
  allowed: boolean;
}

/** What the command found, before anything is done. */
export interface SuiteState {
  options: SuiteOptions;
  organizationUrl: string | null;
  credential: AdoCredentialChoice;
  credentialStored: boolean;
  /** Where the running factory answered; null when it did not. */
  serviceUrl: string | null;
  queuePaused: boolean;
  project: { known: boolean; enabled: boolean };
  repo: { known: boolean; enabled: boolean; setupCommands: string[]; verifyCommands: string[] };
  /** The settings in force for the repo that decide whether the cases can run. */
  inForce: { allowFactoryAuto: boolean; planApproval: boolean };
  /** Null when it could not be found out, with `taggerProblem` saying why. */
  tagger: Tagger | null;
  taggerProblem?: string;
  /** The project's work item types, or why they could not be read. */
  types: { available: string[] } | { error: string };
  /** The fields of each type a case is created as, by kind: left out for a kind the project has no type for. */
  typeFields: Partial<Record<WorkItemKind, TypeFields>>;
  /** What the repo holds, or why it could not be read. */
  found: RepoVerdict | { error: string };
}

/** The change the suite makes to its repo's settings, and nothing else. */
export interface RepoPreparation {
  /** The repo is not known to the factory yet: it is recorded. */
  add: boolean;
  /** The repo is off: it is switched on. */
  enable: boolean;
  /** Set when the commands differ from the fixture's. */
  setupCommands: string[] | null;
  verifyCommands: string[] | null;
  /**
   * The plan approval override is switched off for the repo. Set when it is in force and the
   * factory signs in as the service principal: the suite approves a plan with the factory's own
   * credential, and the plan gate does not take a move the factory made itself as a person's
   * approval, so the chain could never go on to implement.
   */
  planApprovalOff: boolean;
}

export interface CasePlan {
  id: string;
  title: string;
  stages: Stage[];
  /** Whether it creates a work item of its own, rather than carrying on with another case's. */
  own: boolean;
  /** The kind of work item it is about, its own or the one it carries on with. */
  kind: WorkItemKind;
  /** The type its work item is created as; null for a case that carries on with another's, or one that cannot run here. */
  type: string | null;
  /** Why it cannot run here, when it cannot. */
  notCovered: string | null;
}

export interface SuitePlan {
  /** Why the suite cannot run as things are; empty when it can. */
  problems: string[];
  preparation: RepoPreparation | null;
  seed: boolean;
  cases: CasePlan[];
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((entry, index) => entry === b[index]);

/** Whether the suite's own approval of a plan would be the factory approving it: plan approval is in force, and the suite's tags and moves are the service principal's. */
export const approvesAsTheFactory = (state: Pick<SuiteState, 'credential' | 'inForce'>) => state.credential === 'service-principal' && state.inForce.planApproval;

export function repoPreparation(repo: SuiteState['repo'], planApprovalOff = false): RepoPreparation | null {
  const preparation: RepoPreparation = {
    add: !repo.known,
    enable: !repo.enabled,
    setupCommands: sameList(repo.setupCommands, FIXTURE_SETUP_COMMANDS) ? null : [...FIXTURE_SETUP_COMMANDS],
    verifyCommands: sameList(repo.verifyCommands, FIXTURE_VERIFY_COMMANDS) ? null : [...FIXTURE_VERIFY_COMMANDS],
    planApprovalOff,
  };
  return preparation.add || preparation.enable || preparation.setupCommands || preparation.verifyCommands || preparation.planApprovalOff ? preparation : null;
}

/** Whether plan approval holds the chain once the repo is prepared: the suite then approves the plan itself, as a person would. */
export const planApprovalInForce = (state: Pick<SuiteState, 'inForce'>, plan: Pick<SuitePlan, 'preparation'>) => state.inForce.planApproval && !(plan.preparation?.planApprovalOff ?? false);

/** Each case's type and whether it can run here: a case needs a type for its kind of work item, and one that carries on needs the case it carries on from. */
export function planCases(cases: readonly ReferenceCase[], types: CaseTypes): CasePlan[] {
  const typeOf: Record<WorkItemKind, string | null> = { requirement: types.requirement, bug: types.bug };
  const missing: Record<WorkItemKind, string> = {
    requirement: 'the project has no User Story, Product Backlog Item, Requirement or Issue type to create its work item as',
    bug: 'the project has no Bug type: its process does not track bugs as their own kind of work item',
  };
  return cases.map((each) => {
    const root = rootCase(cases, each);
    const kind = 'kind' in root.workItem ? root.workItem.kind : 'requirement';
    const type = typeOf[kind];
    return {
      id: each.id,
      title: each.title,
      stages: caseStages(each),
      own: root === each,
      kind,
      type: root === each ? type : null,
      notCovered: type === null ? (root === each ? missing[kind] : `it carries on from "${root.id}", which cannot run here: ${missing[kind]}`) : null,
    };
  });
}

export function planSuite(state: SuiteState, cases: readonly ReferenceCase[]): SuitePlan {
  const { options } = state;
  const problems: string[] = [];
  if (!state.organizationUrl) {
    problems.push('The organization URL is not set (factory set-organization <url>).');
  }
  if (!state.credentialStored) {
    problems.push(`The factory signs in to Azure DevOps with ${state.credential === 'pat' ? 'a personal access token' : 'the service principal'}, and none is stored.`);
  }
  if (!state.serviceUrl) {
    problems.push('The factory is not running on this machine, or does not answer: the suite runs against the running factory. Start the service first.');
  }
  if (state.queuePaused) {
    problems.push('The queue is paused, so no job would start. Resume it first (factory resume).');
  }
  if (!state.project.known) {
    problems.push(`The project "${options.project}" is not known to the factory. Check its name, or wait until the factory has found it, then switch it on: factory enable-project "${options.project}".`);
  } else if (!state.project.enabled) {
    problems.push(`The project "${options.project}" is switched off. Switching a project on is a decision about all of it, so the suite leaves it to you: factory enable-project "${options.project}".`);
  }
  if (!state.inForce.allowFactoryAuto) {
    problems.push(`Work items tagged factory:auto are refused in "${options.repo}", and the suite chains its first case with it. Allow factory:auto there first.`);
  }
  if (state.tagger === null) {
    problems.push(`Who the suite's tags would be added as could not be found out${state.taggerProblem ? `: ${state.taggerProblem}` : ''}.`);
  } else if (!state.tagger.allowed) {
    problems.push(`The suite adds its tags with the factory's credential, as ${state.tagger.name}, who may not start jobs in "${options.repo}". Allow them first (factory allow-user ${state.tagger.name}).`);
  }
  let types: CaseTypes = { requirement: null, bug: null };
  let available: string[] | null = null;
  if ('error' in state.types) {
    problems.push(`The project's work item types could not be read: ${state.types.error}`);
  } else {
    available = state.types.available;
    types = caseTypes(available);
  }
  let seed = false;
  if ('error' in state.found) {
    problems.push(`The repo "${options.repo}" could not be read: ${state.found.error}`);
  } else if (state.found.use === 'refused') {
    problems.push(state.found.why);
  } else {
    seed = state.found.use === 'seed';
  }
  const planned = planCases(cases, types);
  problems.push(...fieldProblems(options.fields, state.typeFields, planned));
  // Without a requirement type most of the stages could not run, and a run of what is left would validate almost nothing.
  if (available !== null && types.requirement === null) {
    problems.push(`The project "${options.project}" has none of the types the suite creates a story as (${REQUIREMENT_TYPES.join(', ')}): its work item types are ${available.join(', ') || 'none'}.`);
  }
  return { problems, preparation: repoPreparation(state.repo, approvesAsTheFactory(state)), seed, cases: planned };
}

/**
 * What is wrong with the fields a run sets, for each kind a case creates a work item of: a
 * field the type does not have, which Azure DevOps refuses, and a field it requires that the
 * run does not set. A type whose fields could not be read is said in the plan, not refused:
 * its cases fail on their own if it needs more.
 */
export function fieldProblems(fields: ReferenceFields, typeFields: SuiteState['typeFields'], planned: readonly CasePlan[]): string[] {
  const problems: string[] = [];
  const kinds = [...new Set(planned.filter((each) => each.own && each.type !== null).map((each) => each.kind))];
  for (const kind of kinds) {
    const known = typeFields[kind];
    if (!known || 'error' in known) {
      continue;
    }
    const given = new Set(fields[kind].map((each) => each.field.toLowerCase()));
    const has = new Set(known.fields.map((each) => each.field.toLowerCase()));
    const { noun, flag } = REFERENCE_KIND_WORDS[kind];
    for (const each of fields[kind].filter((value) => !has.has(value.field.toLowerCase()))) {
      problems.push(`The ${known.type} type has no field ${each.field}, which the run sets on each ${noun}: check its reference name.`);
    }
    for (const each of fieldsToGive(known.fields).filter((field) => !given.has(field.field.toLowerCase()))) {
      problems.push(`The ${known.type} type requires ${each.name} (${each.field}), which the suite does not set: give it with ${flag} ${each.field}=<value>, or under Fields for each ${noun} on the dashboard.`);
    }
  }
  return problems;
}

/**
 * What is in the way of a run from the dashboard besides the plan's own problems. The admin
 * command switches a repo on for the suite; from the dashboard the suite runs only in a repo
 * already switched on, so that a repo kept off, such as the factory's own, cannot be chosen.
 */
export function dashboardProblems(state: Pick<SuiteState, 'options' | 'repo'>): string[] {
  return state.repo.known && !state.repo.enabled ? [`The repo "${state.options.repo}" is switched off. From the dashboard the suite runs only in a repo the factory has switched on: switch it on in Settings first.`] : [];
}

const quoted = (commands: readonly string[]) => commands.map((command) => `"${command}"`).join(', ');

/** What the plan says of the fields each kind of work item is created with, for each kind a case creates. */
function fieldLines(state: SuiteState, plan: SuitePlan): string[] {
  const lines: string[] = [];
  const kinds = [...new Set(plan.cases.filter((each) => each.own && each.type !== null).map((each) => each.kind))];
  for (const kind of kinds) {
    const type = plan.cases.find((each) => each.own && each.kind === kind)!.type!;
    const given = state.options.fields[kind];
    const known = state.typeFields[kind];
    if (given.length > 0) {
      lines.push(`  Each ${type} is created with ${given.map((each) => `${each.field} = "${each.value}"`).join(', ')}, besides the suite's own fields.`);
    }
    if (known && 'error' in known) {
      lines.push(`  The fields the ${type} type requires could not be read (${known.error}): a field it requires that the run does not set fails its cases.`);
    }
  }
  return lines;
}

/** The plan, as the command prints it before anything is touched. */
export function planText(state: SuiteState, plan: SuitePlan, notCovered: readonly { stage: Stage; reason: string }[]): string {
  const { options } = state;
  const lines = [
    `The reference suite runs the factory's stages on fresh work items in "${options.project}", in the repo "${options.repo}", through the running factory${state.serviceUrl ? ` (${state.serviceUrl})` : ''}.`,
    `It adds their tags with the factory's own Azure DevOps credential (${state.credential === 'pat' ? 'the personal access token' : 'the service principal'})${state.tagger ? `, as ${state.tagger.name}` : ''}, as a person adds them.`,
    '',
    'The repo:',
  ];
  if (plan.seed) {
    lines.push(`  It is empty: the fixture that ships with the factory is pushed as the first commit of its default branch, main.`);
  } else if (!('error' in state.found) && state.found.use === 'as-it-is') {
    lines.push(`  It holds this factory's fixture on ${state.found.branch}, as seeded. It is not changed.`);
  } else {
    lines.push('  It cannot be used; see below.');
  }
  lines.push('', `The factory's settings for "${options.repo}" (no other repo, and nothing for the whole factory):`);
  const preparation = plan.preparation;
  if (!preparation) {
    lines.push('  Nothing to change: it is on, set up with the fixture\'s commands.');
  } else {
    if (preparation.add) {
      lines.push('  - record the repo');
    }
    if (preparation.enable) {
      lines.push('  - switch it on');
    }
    if (preparation.setupCommands) {
      lines.push(`  - set its setup commands to ${quoted(preparation.setupCommands)}`);
    }
    if (preparation.verifyCommands) {
      lines.push(`  - set its verification commands to ${quoted(preparation.verifyCommands)}`);
    }
    if (preparation.planApprovalOff) {
      lines.push(
        "  - switch its plan approval override off: the suite approves a plan with the factory's own credential, the service principal, and the factory does not take its own approval as a person's, so implement would never start. A person's approval of a plan is therefore not covered by this run",
      );
    }
    lines.push('  Each change is recorded in the audit log, as from the dashboard.');
  }
  lines.push('', `Cases (${plan.cases.length}):`);
  plan.cases.forEach((entry, index) => {
    const on = entry.own ? `a new ${entry.type ?? 'work item'}` : 'the same work item';
    lines.push(`  ${index + 1}. ${entry.id}: ${entry.title}. ${on}; ${entry.stages.join(', ')}.${entry.notCovered ? ` Not covered here: ${entry.notCovered}.` : ''}`);
  });
  lines.push(...fieldLines(state, plan));
  if (planApprovalInForce(state, plan)) {
    lines.push('  Plan approval is in force for the repo: the suite approves the plan as a person would, by moving its Plan work item to Approved, or by adding factory:implement where the plan is not a work item of its own.');
  }
  lines.push('', 'Not covered by any case:', ...notCovered.map((entry) => `  - ${entry.stage}: ${entry.reason}.`));
  lines.push(
    '',
    'Creates: a work item for each case that has one of its own, which stays as the record of the run, and the branch and pull request implement opens.',
    options.keep
      ? 'With --keep the pull request is left open, its branch in place and the work items open.'
      : 'At the end the pull request is abandoned, never merged, its branch deleted, and the work items closed, with their plans and tasks (--keep leaves them).',
    `Each case waits at most ${options.timeoutMinutes} minutes for its jobs.`,
    'Spend: each stage runs once, on the model it is set to, as any job does: estimated at API rates, and with a subscription a share of its usage. The fixture is small, so each job is short.',
    options.out ? `Report: a Markdown file and a JSON file, written to ${options.out}.` : 'Report: kept with the run, and shown on the Validation screen.',
  );
  if (plan.problems.length > 0) {
    lines.push('', 'It cannot run as things are:', ...plan.problems.map((problem) => `  - ${problem}`));
  }
  return lines.join('\n');
}
