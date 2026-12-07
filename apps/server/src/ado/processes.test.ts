// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { createPlanType, PlanTypeError } from './processes.js';
import { fakeAdo, type RecordedRequest } from './testing.js';

/**
 * `create-plan-type` against a stand-in of the Work Item Tracking Process REST API, which holds
 * processes, types and states as the live service answered them on 26 November 2026.
 */

const AGILE = { typeId: 'adcc42ab-9882-485e-a3ed-7678f01f66bc', name: 'Agile', customizationType: 'system' };
const OURS = '5c3e7a91-2b4d-4f86-a1e0-8d6b9c2f4e37';

/** A stand-in organization: its processes, and the states of each Plan type by process. */
function organization(start: { process?: boolean; type?: boolean; states?: string[] } = {}) {
  const processes = [AGILE, ...(start.process ? [{ typeId: OURS, name: 'Contoso Labs Agile', parentProcessTypeId: AGILE.typeId, customizationType: 'inherited' }] : [])];
  let type: string | null = start.type ? 'ContosoLabsAgile.Plan' : null;
  let states = (start.states ?? []).map((name, at) => ({ id: `s${at}`, name }));
  let next = states.length;
  const path = (request: RecordedRequest) => decodeURIComponent(request.url.pathname).replace('/example/_apis/', '');
  const ado = fakeAdo((request) => {
    const route = path(request);
    if (route === 'work/processes' && request.method === 'GET') {
      return { json: { value: processes } };
    }
    if (route === 'work/processes' && request.method === 'POST') {
      const body = request.body as { name: string; parentProcessTypeId: string };
      processes.push({ typeId: OURS, name: body.name, parentProcessTypeId: body.parentProcessTypeId, customizationType: 'inherited' });
      return { json: { typeId: OURS, name: body.name } };
    }
    if (route === `work/processes/${OURS}/workitemtypes` && request.method === 'GET') {
      return { json: { value: [{ referenceName: 'ContosoLabsAgile.Bug', name: 'Bug' }, ...(type ? [{ referenceName: type, name: 'Plan' }] : [])] } };
    }
    if (route === `work/processes/${OURS}/workitemtypes` && request.method === 'POST') {
      type = 'ContosoLabsAgile.Plan';
      // A new type starts with these, as the live service gave them.
      states = ['New', 'Active', 'Closed'].map((name) => ({ id: `d-${name}`, name }));
      return { json: { referenceName: type, name: 'Plan' } };
    }
    if (route === `work/processes/${OURS}/workitemtypes/ContosoLabsAgile.Plan/states` && request.method === 'GET') {
      return { json: { value: states } };
    }
    if (route === `work/processes/${OURS}/workitemtypes/ContosoLabsAgile.Plan/states` && request.method === 'POST') {
      const body = request.body as { name: string; order?: number };
      if (body.order !== undefined) {
        return { status: 400, json: { message: 'VS403085: state order invalid' } };
      }
      states.push({ id: `s${next++}`, name: body.name });
      return { json: { id: `s${next}`, name: body.name } };
    }
    const removed = /^work\/processes\/[^/]+\/workitemtypes\/ContosoLabsAgile\.Plan\/states\/(.+)$/.exec(route);
    if (removed && request.method === 'DELETE') {
      states = states.filter((state) => state.id !== removed[1]);
      return { status: 204 };
    }
    return { status: 404, json: { message: `nothing at ${request.method} ${route}` } };
  });
  return { ...ado, states: () => states.map((state) => state.name), path };
}

const run = async (org: ReturnType<typeof organization>, yes: boolean, name = 'Contoso Labs Agile') => {
  const lines: string[] = [];
  await createPlanType(org.client, { base: 'Agile', name, yes }, (line) => lines.push(line));
  return lines;
};

describe('create-plan-type', () => {
  it('shows what it would make, and changes nothing, without --yes', async () => {
    const org = organization();

    const lines = await run(org, false);

    expect(lines[0]).toBe('This would make, through the Work Item Tracking Process REST API:');
    expect(lines).toContain('Nothing was changed. Run it again with --yes to make it.');
    expect(lines.at(-2)).toContain('Organization settings > Boards > Process > Agile > Projects');
    expect(org.requests.map((request) => request.method)).toEqual(['GET']);
    expect(org.requests[0]!.url.searchParams.get('api-version')).toBe('7.1');
  });

  it('makes the process, the type and its three states with --yes, without an order, and removes the states a new type starts with', async () => {
    const org = organization();

    const lines = await run(org, true);

    expect(org.states()).toEqual(['Draft', 'Approved', 'Superseded']);
    const posted = org.requests.filter((request) => request.method === 'POST').map((request) => [org.path(request), request.body]);
    expect(posted).toEqual([
      ['work/processes', { name: 'Contoso Labs Agile', parentProcessTypeId: AGILE.typeId, description: 'Agile, with the Plan work item type that Sigil Factory writes its plans into.' }],
      [`work/processes/${OURS}/workitemtypes`, { name: 'Plan', description: 'An implementation plan for its parent work item, drafted by Sigil Factory and edited and approved by people.', color: '5C2D91', icon: 'icon_list', isDisabled: false }],
      [`work/processes/${OURS}/workitemtypes/ContosoLabsAgile.Plan/states`, { name: 'Draft', stateCategory: 'Proposed', color: 'b2b2b2' }],
      [`work/processes/${OURS}/workitemtypes/ContosoLabsAgile.Plan/states`, { name: 'Approved', stateCategory: 'InProgress', color: '339947' }],
      [`work/processes/${OURS}/workitemtypes/ContosoLabsAgile.Plan/states`, { name: 'Superseded', stateCategory: 'Completed', color: '7a7a7a' }],
    ]);
    expect(lines).toContain('  made the inherited process "Contoso Labs Agile", made from Agile');
    expect(lines).toContain('  made the work item type Plan in it (colour #5C2D91), ContosoLabsAgile.Plan');
    expect(lines.filter((line) => line.startsWith('  removed the state'))).toEqual(['  removed the state New from Plan', '  removed the state Active from Plan', '  removed the state Closed from Plan']);
    expect(lines).toContain('Done: "Contoso Labs Agile" has the work item type Plan, with the states Draft, Approved, Superseded.');
  });

  it('reports "already there" and changes nothing for a process that has it all, run twice or with --yes', async () => {
    const org = organization({ process: true, type: true, states: ['Draft', 'Approved', 'Superseded'] });

    const lines = await run(org, true);

    expect(lines[0]).toBe('Already there: the process "Contoso Labs Agile", made from Agile, with the work item type Plan and its states Draft, Approved, Superseded. Nothing to do.');
    expect(org.requests.every((request) => request.method === 'GET')).toBe(true);
  });

  it('finishes a type made before: adds the states it lacks, removes a default it kept, and leaves another state alone', async () => {
    const org = organization({ process: true, type: true, states: ['Draft', 'New', 'Review'] });

    const lines = await run(org, true);

    expect(org.states()).toEqual(['Draft', 'Review', 'Approved', 'Superseded']);
    expect(lines).toContain('  removed the state New from Plan');
    expect(lines).toContain('Left as they are: the states Review of Plan, which the factory does not use. Remove them in the web UI if nothing is in them.');
  });

  it('makes the type in a process that has none yet', async () => {
    const org = organization({ process: true });

    await run(org, true);

    expect(org.states()).toEqual(['Draft', 'Approved', 'Superseded']);
    expect(org.requests.filter((request) => request.method === 'POST').map((request) => org.path(request))[0]).toBe(`work/processes/${OURS}/workitemtypes`);
  });

  it('refuses a name that is a system process, and reads no further', async () => {
    const org = organization();

    await expect(run(org, true, 'Agile')).rejects.toThrow(new PlanTypeError('"Agile" is a system process, which cannot be changed. Give the name of an inherited process with --name.'));
    expect(org.requests).toHaveLength(1);
  });
});
