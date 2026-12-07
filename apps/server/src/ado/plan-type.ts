// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * The admin command's `create-plan-type`, as functions with no I/O: what it takes, the Plan type
 * it gives an inherited process, what of that is already there and what it would do, and what it
 * says. `processes.ts` reads the organization's processes and makes the changes through the Work
 * Item Tracking Process REST API.
 */

/** The system processes an inherited process can be made from, by the names Azure DevOps gives them. */
export const BASE_PROCESSES = ['Agile', 'Scrum', 'Basic', 'CMMI'] as const;
export type BaseProcess = (typeof BASE_PROCESSES)[number];

export const CREATE_PLAN_TYPE_USAGE = 'Usage: factory create-plan-type --base <Agile|Scrum|Basic|CMMI> [--name <process name>] [--yes]';

/** The work item type plans are written into, and its states, as the playbook gives them. */
export const PLAN_TYPE = {
  name: 'Plan',
  description: 'An implementation plan for its parent work item, drafted by Sigil Factory and edited and approved by people.',
  color: '5C2D91',
  icon: 'icon_list',
  /** In the order people move a plan through them. Each state's category decides its column and its order. */
  states: [
    { name: 'Draft', stateCategory: 'Proposed', color: 'b2b2b2' },
    { name: 'Approved', stateCategory: 'InProgress', color: '339947' },
    { name: 'Superseded', stateCategory: 'Completed', color: '7a7a7a' },
  ],
} as const;

/** The states a new work item type starts with, which the Plan type does not keep. */
export const DEFAULT_STATES = ['New', 'Active', 'Resolved', 'Closed'];

/** The process the command makes when it is not named: the base's name with "with Plans" after it. */
export const defaultProcessName = (base: BaseProcess) => `${base} with Plans`;

/** What `create-plan-type` was asked for. */
export interface PlanTypeAsk {
  base: BaseProcess;
  name: string;
  yes: boolean;
}

/** Reads the command's arguments, or says what is wrong with them. */
export function parsePlanTypeArgs(args: string[]): { ok: true; ask: PlanTypeAsk } | { ok: false; problem: string } {
  let base: string | undefined;
  let name: string | undefined;
  let yes = false;
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at]!;
    if (arg === '--yes' && !yes) {
      yes = true;
    } else if ((arg === '--base' && base === undefined) || (arg === '--name' && name === undefined)) {
      const value = args[at + 1];
      if (value === undefined || value.startsWith('--') || value.trim() === '') {
        return { ok: false, problem: CREATE_PLAN_TYPE_USAGE };
      }
      if (arg === '--base') {
        base = value;
      } else {
        name = value.trim();
      }
      at += 1;
    } else {
      return { ok: false, problem: CREATE_PLAN_TYPE_USAGE };
    }
  }
  const known = BASE_PROCESSES.find((process) => process.toLowerCase() === base?.toLowerCase());
  if (!known) {
    return { ok: false, problem: base === undefined ? CREATE_PLAN_TYPE_USAGE : `There is no base process "${base}". Give one of ${BASE_PROCESSES.join(', ')}. ${CREATE_PLAN_TYPE_USAGE}` };
  }
  return { ok: true, ask: { base: known, name: name ?? defaultProcessName(known), yes } };
}

/** A process as `GET work/processes` lists it. */
export interface FoundProcess {
  typeId: string;
  name: string;
  parentProcessTypeId?: string | null;
  customizationType?: string;
}

/** What the organization has of what the command makes: the processes, and, in the process it makes, the Plan type and its states. */
export interface PlanTypeFound {
  processes: FoundProcess[];
  /** The Plan type in the inherited process, when the process and the type exist. */
  planType: { referenceName: string } | null;
  /** The states of the Plan type, when it exists. */
  states: { id: string; name: string }[];
}

/** One thing the command makes, or found already there. */
export type PlanTypeStep =
  | { kind: 'process'; done: boolean }
  | { kind: 'type'; done: boolean }
  | { kind: 'add-state'; state: (typeof PLAN_TYPE.states)[number]; done: boolean }
  | { kind: 'remove-state'; state: string; id: string | null; done: boolean };

/** What the command would do, given what is there; or why it cannot. */
export type PlanTypePlan = { ok: true; base: FoundProcess; process: FoundProcess | null; steps: PlanTypeStep[]; leftAlone: string[] } | { ok: false; problem: string };

/**
 * What the command does to make the inherited process with the Plan type, given what the
 * organization has: the process, from the base, when there is none of that name; the type in
 * it; each of the three states it lacks; and, from a type it makes or has made, the states a new
 * type starts with. Any other state a type already has is left alone and named. A process of that
 * name that is a system process, or is made from another base, is refused: the command changes
 * only a process it would have made.
 */
export function planTypePlan(ask: PlanTypeAsk, found: PlanTypeFound): PlanTypePlan {
  const base = found.processes.find((process) => process.customizationType === 'system' && process.name.toLowerCase() === ask.base.toLowerCase());
  if (!base) {
    return { ok: false, problem: `The organization has no system process called ${ask.base}, which the process would be made from.` };
  }
  const process = found.processes.find((each) => each.name.toLowerCase() === ask.name.toLowerCase()) ?? null;
  if (process && process.customizationType === 'system') {
    return { ok: false, problem: `"${process.name}" is a system process, which cannot be changed. Give the name of an inherited process with --name.` };
  }
  if (process && process.parentProcessTypeId?.toLowerCase() !== base.typeId.toLowerCase()) {
    const parent = found.processes.find((each) => each.typeId.toLowerCase() === process.parentProcessTypeId?.toLowerCase());
    return { ok: false, problem: `The process "${process.name}" is made from ${parent?.name ?? 'another process'}, not ${ask.base}. Give --base ${parent?.name ?? '<its base>'}, or another name with --name.` };
  }
  const hasType = process !== null && found.planType !== null;
  const has = (name: string) => found.states.some((state) => state.name.toLowerCase() === name.toLowerCase());
  const wanted = (name: string) => PLAN_TYPE.states.some((state) => state.name.toLowerCase() === name.toLowerCase());
  const steps: PlanTypeStep[] = [
    { kind: 'process', done: process !== null },
    { kind: 'type', done: hasType },
    ...PLAN_TYPE.states.map((state) => ({ kind: 'add-state' as const, state, done: hasType && has(state.name) })),
  ];
  // A type made now starts with the default states, by names only known once it is made; one made before keeps only the defaults left over.
  const leftover = hasType ? found.states.filter((state) => !wanted(state.name) && DEFAULT_STATES.includes(state.name)) : [];
  steps.push(...(hasType ? leftover.map((state) => ({ kind: 'remove-state' as const, state: state.name, id: state.id, done: false })) : [{ kind: 'remove-state' as const, state: 'the states a new type starts with', id: null, done: false }]));
  const leftAlone = hasType ? found.states.filter((state) => !wanted(state.name) && !DEFAULT_STATES.includes(state.name)).map((state) => state.name) : [];
  return { ok: true, base, process, steps, leftAlone };
}

const stateWords = PLAN_TYPE.states.map((state) => state.name).join(', ');

/** One step in words, as the plan and the run say it. */
export function stepText(step: PlanTypeStep, ask: PlanTypeAsk): string {
  switch (step.kind) {
    case 'process':
      return `the inherited process "${ask.name}", made from ${ask.base}`;
    case 'type':
      return `the work item type ${PLAN_TYPE.name} in it (colour #${PLAN_TYPE.color})`;
    case 'add-state':
      return `the state ${step.state.name} of ${PLAN_TYPE.name}, in the category ${step.state.stateCategory}`;
    case 'remove-state':
      return step.id === null ? `${step.state} (${DEFAULT_STATES.join(', ')}, as it has them), removed from ${PLAN_TYPE.name}` : `the state ${step.state}, removed from ${PLAN_TYPE.name}`;
  }
}

/** What the command says it will do, or has found already there, before it does anything. */
export function planTypePlanLines(ask: PlanTypeAsk, plan: Extract<PlanTypePlan, { ok: true }>): string[] {
  const todo = plan.steps.filter((step) => !step.done);
  const there = plan.steps.filter((step) => step.done);
  const lines: string[] = [];
  if (todo.length === 0) {
    lines.push(`Already there: the process "${plan.process!.name}", made from ${ask.base}, with the work item type ${PLAN_TYPE.name} and its states ${stateWords}. Nothing to do.`);
  } else {
    lines.push(ask.yes ? 'Making:' : 'This would make, through the Work Item Tracking Process REST API:', ...todo.map((step) => `  - ${stepText(step, ask)}`));
    if (there.length > 0) {
      lines.push('Already there:', ...there.map((step) => `  - ${stepText(step, ask)}`));
    }
  }
  if (plan.leftAlone.length > 0) {
    lines.push(`Left as they are: the states ${plan.leftAlone.join(', ')} of ${PLAN_TYPE.name}, which the factory does not use. Remove them in the web UI if nothing is in them.`);
  }
  if (!ask.yes && todo.length > 0) {
    lines.push('', 'Nothing was changed. Run it again with --yes to make it.');
  }
  return lines;
}

/** What the command says last: that a project is moved onto the process in the web UI, and how. */
export function changeProcessLines(ask: PlanTypeAsk): string[] {
  return [
    '',
    `To use it, move each project onto "${ask.name}". Only the web UI does that: Microsoft documents no REST API or command line way. In Azure DevOps, go to`,
    `Organization settings > Boards > Process > ${ask.base} > Projects, open the ... menu of the project, choose Change process, and choose "${ask.name}".`,
    `Then the factory writes the project's plans into a ${PLAN_TYPE.name} (the setting plan-work-item-type), and the Health screen says so. See the playbook "Plans as work items" (docs/playbooks/plans.md).`,
  ];
}
