// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { AdoClient } from './client.js';
import { changeProcessLines, PLAN_TYPE, planTypePlan, planTypePlanLines, stepText, type FoundProcess, type PlanTypeAsk, type PlanTypeFound } from './plan-type.js';

/**
 * The admin command's `create-plan-type`, through the Work Item Tracking Process REST API
 * (`work/processes`, api-version 7.1): reads what the organization has, says what it would make,
 * and with `--yes` makes it. What to make is decided in `plan-type.ts`.
 *
 * What a run against the live service taught (26 November 2026): a state is added without an
 * `order`, which Azure DevOps refuses (VS403085, "state order invalid") and does without, ordering
 * the states by their category; and a type starts with the states New, Active and Closed, which
 * are removed by their IDs once the three of its own are there.
 */

const API = { 'api-version': '7.1' };

/** Thrown when the command cannot go on; its message is for the person at the terminal. */
export class PlanTypeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlanTypeError';
  }
}

interface RawState {
  id: string;
  name: string;
}

const typesPath = (processId: string) => `work/processes/${processId}/workitemtypes`;
const statesPath = (processId: string, type: string) => `${typesPath(processId)}/${encodeURIComponent(type)}/states`;

/** What the organization has: its processes, and the Plan type and its states in the process of that name, when there are. */
async function read(client: AdoClient, name: string): Promise<PlanTypeFound> {
  const processes = (await client.get<{ value?: FoundProcess[] }>('work/processes', { query: API })).value ?? [];
  const process = processes.find((each) => each.name.toLowerCase() === name.toLowerCase());
  if (!process || process.customizationType === 'system') {
    return { processes, planType: null, states: [] };
  }
  const types = (await client.get<{ value?: { referenceName: string; name: string }[] }>(typesPath(process.typeId), { query: API })).value ?? [];
  const planType = types.find((type) => type.name.toLowerCase() === PLAN_TYPE.name.toLowerCase()) ?? null;
  const states = planType ? ((await client.get<{ value?: RawState[] }>(statesPath(process.typeId, planType.referenceName), { query: API })).value ?? []) : [];
  return { processes, planType: planType && { referenceName: planType.referenceName }, states };
}

/**
 * Makes, idempotently, the inherited process from the base with the Plan type and its three
 * states, saying each thing as it is made; without `ask.yes` it says what it would make and
 * changes nothing. It ends with how a project is moved onto the process, which only the web UI
 * does. A state the type has that is neither its own nor one a new type starts with is left alone.
 */
export async function createPlanType(client: AdoClient, ask: PlanTypeAsk, out: (line: string) => void): Promise<void> {
  const found = await read(client, ask.name);
  const plan = planTypePlan(ask, found);
  if (!plan.ok) {
    throw new PlanTypeError(plan.problem);
  }
  planTypePlanLines(ask, plan).forEach(out);
  const todo = plan.steps.filter((step) => !step.done);
  if (ask.yes && todo.length > 0) {
    let processId = plan.process?.typeId;
    if (!processId) {
      const made = await client.post<{ typeId: string }>('work/processes', { query: API, body: { name: ask.name, parentProcessTypeId: plan.base.typeId, description: `${ask.base}, with the ${PLAN_TYPE.name} work item type that Sigil Factory writes its plans into.` } });
      processId = made.typeId;
      out(`  made ${stepText({ kind: 'process', done: false }, ask)}`);
    }
    let type = found.planType?.referenceName;
    if (!type) {
      const made = await client.post<{ referenceName: string }>(typesPath(processId), { query: API, body: { name: PLAN_TYPE.name, description: PLAN_TYPE.description, color: PLAN_TYPE.color, icon: PLAN_TYPE.icon, isDisabled: false } });
      type = made.referenceName;
      out(`  made ${stepText({ kind: 'type', done: false }, ask)}, ${type}`);
    }
    for (const step of todo) {
      if (step.kind === 'add-state') {
        // Without `order`: Azure DevOps refuses one (VS403085), and orders the states by their category.
        await client.post<unknown>(statesPath(processId, type), { query: API, body: { name: step.state.name, stateCategory: step.state.stateCategory, color: step.state.color } });
        out(`  made ${stepText(step, ask)}`);
      }
    }
    // The defaults, read now: a type made in this run has them only from now on.
    const wanted = new Set<string>(PLAN_TYPE.states.map((state) => state.name.toLowerCase()));
    const states = (await client.get<{ value?: RawState[] }>(statesPath(processId, type), { query: API })).value ?? [];
    const removable = found.planType ? todo.filter((step) => step.kind === 'remove-state').map((step) => step.state.toLowerCase()) : null;
    for (const state of states.filter((each) => !wanted.has(each.name.toLowerCase()) && (removable === null ? true : removable.includes(each.name.toLowerCase())))) {
      await client.request<unknown>('DELETE', `${statesPath(processId, type)}/${state.id}`, { query: API });
      out(`  removed the state ${state.name} from ${PLAN_TYPE.name}`);
    }
    out(`Done: "${ask.name}" has the work item type ${PLAN_TYPE.name}, with the states ${PLAN_TYPE.states.map((state) => state.name).join(', ')}.`);
  }
  changeProcessLines(ask).forEach(out);
}
