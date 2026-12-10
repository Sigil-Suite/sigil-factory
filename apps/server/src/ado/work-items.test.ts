// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { RevisionConflictError } from '../orchestrator/ports.js';
import { isGone } from '../orchestrator/pull-request-watch.js';
import { FACTORY_COMMENT_MARKER, isFactoryComment } from '../stages/feedback.js';
import { fieldsAnswer, PROCESS_TYPES, typeAnswer, type TypeDefinition } from './process-shapes.js';
import { fakeAdo, type CannedResponse, type RecordedRequest } from './testing.js';
import { AdoWorkItemGateway } from './work-items.js';

const PROJECT = 'Contoso Labs';

function gatewayWith(respond: (request: RecordedRequest, index: number) => CannedResponse) {
  const ado = fakeAdo(respond);
  return { ...ado, gateway: new AdoWorkItemGateway(ado.client) };
}

const rawItem = (id: number, rev: number, tags: string) => ({
  id,
  rev,
  fields: {
    'System.Title': `Item ${id}`,
    'System.WorkItemType': 'User Story',
    'System.Tags': tags,
    'System.Description': '<div>Build it.</div><div>Repo: Contoso Web</div>',
  },
});

describe('getWorkItem', () => {
  it('fails with the status 404 for a work item that was deleted, and with another status when it was only refused', async () => {
    const deleted = gatewayWith(() => ({ status: 404, json: { message: 'TF401232: Work item 123 does not exist, or you do not have permissions to read it.', typeKey: 'WorkItemUnauthorizedAccessException' } }));
    const gone = await deleted.gateway.getWorkItem(PROJECT, 123).catch((error: unknown) => error);
    expect(gone).toMatchObject({ name: 'AdoHttpError', status: 404 });
    expect(isGone(gone)).toBe(true);

    const refused = gatewayWith(() => ({ status: 403, json: { message: 'Forbidden' } }));
    expect(isGone(await refused.gateway.getWorkItem(PROJECT, 123).catch((error: unknown) => error))).toBe(false);
  });
});

describe('createChildTask', () => {
  it('creates a Task under the parent, in its area and iteration, tagged as the factory\'s', async () => {
    const ado = fakeAdo((request) =>
      request.method === 'GET'
        ? { json: { id: 42, url: 'https://dev.azure.com/example/_apis/wit/workItems/42', fields: { 'System.AreaPath': 'Contoso Labs\\Sandbox', 'System.IterationPath': 'Contoso Labs\\Sprint 3' } } }
        : { json: { id: 501 } },
    );

    const id = await new AdoWorkItemGateway(ado.client).createChildTask('Contoso Labs', 42, 'Add the field to the model');

    expect(id).toBe(501);
    const post = ado.requests.find((request) => request.method === 'POST')!;
    expect(post.url.pathname).toBe('/example/Contoso%20Labs/_apis/wit/workitems/$Task');
    expect(post.headers['content-type']).toBe('application/json-patch+json');
    expect(post.body).toEqual([
      { op: 'add', path: '/fields/System.Title', value: 'Add the field to the model' },
      { op: 'add', path: '/fields/System.Tags', value: 'factory:plan-task' },
      { op: 'add', path: '/fields/System.AreaPath', value: 'Contoso Labs\\Sandbox' },
      { op: 'add', path: '/fields/System.IterationPath', value: 'Contoso Labs\\Sprint 3' },
      { op: 'add', path: '/relations/-', value: { rel: 'System.LinkTypes.Hierarchy-Reverse', url: 'https://dev.azure.com/example/_apis/wit/workItems/42' } },
    ]);
  });
});

describe('the work items plans are kept in', () => {
  const planRaw = (over: Record<string, unknown> = {}) => ({
    id: 901,
    rev: 2,
    multilineFieldsFormat: { 'System.Description': 'Markdown' },
    fields: { 'System.Title': 'Plan: Add export', 'System.WorkItemType': 'Plan', 'System.State': 'Draft', 'System.Tags': 'factory:plan-item', 'System.Description': '## Plan\n\n1. Add it.' },
    ...over,
  });

  it('creates a child of the type in the parent\'s area and iteration, its Description kept as Markdown, and reads it back as Markdown', async () => {
    const ado = fakeAdo((request) =>
      request.method === 'GET'
        ? { json: { id: 42, url: 'https://dev.azure.com/example/_apis/wit/workItems/42', fields: { 'System.AreaPath': 'Contoso Labs\\Sandbox' } } }
        : { json: planRaw({ rev: 1 }) },
    );

    const created = await new AdoWorkItemGateway(ado.client).createChild(PROJECT, 42, { type: 'Implementation Plan', title: 'Plan: Add export', markdown: '## Plan\n\n1. Add it.', tags: ['factory:plan-item'] });

    expect(created).toEqual({
      project: PROJECT,
      id: 901,
      rev: 1,
      type: 'Plan',
      title: 'Plan: Add export',
      state: 'Draft',
      tags: ['factory:plan-item'],
      description: '## Plan\n\n1. Add it.',
      markdown: true,
      url: 'https://dev.azure.com/example/Contoso%20Labs/_workitems/edit/901',
    });
    const post = ado.requests.find((request) => request.method === 'POST')!;
    expect(post.url.pathname).toBe('/example/Contoso%20Labs/_apis/wit/workitems/$Implementation%20Plan');
    expect(post.body).toEqual([
      { op: 'add', path: '/fields/System.Title', value: 'Plan: Add export' },
      { op: 'add', path: '/fields/System.Description', value: '## Plan\n\n1. Add it.' },
      { op: 'add', path: '/multilineFieldsFormat/System.Description', value: 'Markdown' },
      { op: 'add', path: '/fields/System.Tags', value: 'factory:plan-item' },
      { op: 'add', path: '/fields/System.AreaPath', value: 'Contoso Labs\\Sandbox' },
      { op: 'add', path: '/relations/-', value: { rel: 'System.LinkTypes.Hierarchy-Reverse', url: 'https://dev.azure.com/example/_apis/wit/workItems/42' } },
    ]);
  });

  it('writes a plan with & and < escaped, as Azure DevOps would otherwise drop or change them, and reads one back decoded', async () => {
    const markdown = '## Plan\n\n1. Add `Map<string, number>` & a <b>bold</b> step.\n> quoted';
    // What the service stores for the escaped text: the same, kept as written.
    const stored = '## Plan\n\n1. Add `Map&lt;string, number>` &amp; a &lt;b>bold&lt;/b> step.\n> quoted';
    const ado = fakeAdo((request) =>
      request.method === 'GET'
        ? { json: { id: 42, url: 'https://dev.azure.com/example/_apis/wit/workItems/42' } }
        : { json: planRaw({ fields: { 'System.WorkItemType': 'Plan', 'System.Description': stored } }) },
    );
    const gateway = new AdoWorkItemGateway(ado.client);

    const created = await gateway.createChild(PROJECT, 42, { type: 'Plan', title: 'Plan: Add export', markdown, tags: [] });
    await gateway.setDescription(PROJECT, 901, markdown);

    const written = ado.requests.filter((request) => request.method !== 'GET').map((request) => (request.body as { path: string; value: unknown }[]).find((operation) => operation.path === '/fields/System.Description')?.value);
    expect(written).toEqual([stored, stored]);
    expect(created.description).toBe(markdown);
  });

  it('refuses to create a child of a parent with no address, and creates one with no tags or area when it has none', async () => {
    const noUrl = fakeAdo(() => ({ json: { id: 42 } }));
    await expect(new AdoWorkItemGateway(noUrl.client).createChild(PROJECT, 42, { type: 'Plan', title: 'P', markdown: 'm', tags: [] })).rejects.toThrow('Work item 42 has no address to link a child to');

    const bare = fakeAdo((request) => (request.method === 'GET' ? { json: { id: 42, url: 'u' } } : { json: { id: 7, rev: 1 } }));
    const created = await new AdoWorkItemGateway(bare.client).createChild(PROJECT, 42, { type: 'Plan', title: 'P', markdown: 'm', tags: [] });
    expect(bare.requests[1]!.body).toHaveLength(4);
    expect(created).toMatchObject({ id: 7, type: '', state: '', tags: [], description: '', markdown: false });
  });

  it("creates a child assigned to the person given, by their sign-in name, as an owner is set on a work item", async () => {
    const ado = fakeAdo((request) => (request.method === 'GET' ? { json: { id: 42, url: 'u' } } : { json: { id: 7, rev: 1 } }));
    const gateway = new AdoWorkItemGateway(ado.client);

    await gateway.createChild(PROJECT, 42, { type: 'Plan', title: 'P', markdown: 'm', tags: [], assignedTo: { id: 'id-olga', name: 'Olga Owner', signIn: 'olga@example.com' } });
    await gateway.createChild(PROJECT, 42, { type: 'Plan', title: 'P', markdown: 'm', tags: [], assignedTo: null });

    const posts = ado.requests.filter((request) => request.method === 'POST').map((request) => request.body as { path: string; value: unknown }[]);
    expect(posts[0]).toContainEqual({ op: 'add', path: '/fields/System.AssignedTo', value: 'olga@example.com' });
    expect(posts[1]!.some((operation) => operation.path === '/fields/System.AssignedTo')).toBe(false);
  });

  it('writes the Description again as Markdown, and moves the item to a state, each with one patch', async () => {
    const ado = fakeAdo(() => ({ json: planRaw() }));
    const gateway = new AdoWorkItemGateway(ado.client);

    await gateway.setDescription(PROJECT, 901, 'Revised.');
    await gateway.setState(PROJECT, 901, 'Superseded');

    expect(ado.requests.map((request) => [request.method, request.url.pathname, request.headers['content-type']])).toEqual([
      ['PATCH', '/example/Contoso%20Labs/_apis/wit/workitems/901', 'application/json-patch+json'],
      ['PATCH', '/example/Contoso%20Labs/_apis/wit/workitems/901', 'application/json-patch+json'],
    ]);
    expect(ado.requests[0]!.body).toEqual([
      { op: 'add', path: '/fields/System.Description', value: 'Revised.' },
      { op: 'add', path: '/multilineFieldsFormat/System.Description', value: 'Markdown' },
    ]);
    expect(ado.requests[1]!.body).toEqual([{ op: 'add', path: '/fields/System.State', value: 'Superseded' }]);
  });

  it("lists a work item's children of one type, oldest first, each read whole, and reads an HTML Description as text", async () => {
    const ado = fakeAdo((request) => {
      if (request.url.pathname.endsWith('/workitems/42')) {
        return {
          json: {
            id: 42,
            relations: [
              { rel: 'System.LinkTypes.Hierarchy-Forward', url: 'https://dev.azure.com/example/_apis/wit/workItems/905' },
              { rel: 'System.LinkTypes.Hierarchy-Forward', url: 'https://dev.azure.com/example/_apis/wit/workItems/903' },
              { rel: 'System.LinkTypes.Hierarchy-Forward', url: 'https://dev.azure.com/example/_apis/wit/workItems/904' },
              { rel: 'System.LinkTypes.Hierarchy-Reverse', url: 'https://dev.azure.com/example/_apis/wit/workItems/7' },
              { rel: 'System.LinkTypes.Hierarchy-Forward', url: 'not a work item' },
            ],
          },
        };
      }
      if (request.url.pathname.endsWith('/workitemsbatch')) {
        return { json: { value: [{ id: 905, fields: { 'System.WorkItemType': 'Plan' } }, { id: 903, fields: { 'System.WorkItemType': 'plan' } }, { id: 904, fields: { 'System.WorkItemType': 'Task' } }, null] } };
      }
      const id = Number(request.url.pathname.split('/').at(-1));
      return { json: id === 903 ? planRaw({ id, multilineFieldsFormat: undefined, fields: { 'System.WorkItemType': 'Plan', 'System.Description': '<div>1. Add &amp; test.</div>' } }) : planRaw({ id }) };
    });

    const children = await new AdoWorkItemGateway(ado.client).childrenOfType(PROJECT, 42, 'Plan');

    expect(children.map((child) => [child.id, child.markdown, child.description])).toEqual([
      [903, false, '1. Add & test.'],
      [905, true, '## Plan\n\n1. Add it.'],
    ]);
    expect(ado.requests[0]!.url.searchParams.get('$expand')).toBe('relations');
    expect(ado.requests[1]!.body).toEqual({ ids: [905, 903, 904], fields: ['System.WorkItemType'], errorPolicy: 'omit' });
  });

  it('lists no children of a work item that has none, without a batch', async () => {
    const ado = fakeAdo(() => ({ json: { id: 42 } }));
    expect(await new AdoWorkItemGateway(ado.client).childrenOfType(PROJECT, 42, 'Plan')).toEqual([]);
    expect(ado.requests).toHaveLength(1);
  });

  it("reads each change of the history: its revision, when, who by AuthorizedAs carried forward, the state it moved to, and whether it edited the text", async () => {
    const person = { id: 'id-ana', uniqueName: 'ana@example.com', displayName: 'Ana', descriptor: 'aad.ana' };
    const ado = fakeAdo((request) => {
      const skip = Number(request.url.searchParams.get('$skip'));
      if (skip > 0) {
        return { json: { value: [{ rev: 202, fields: { 'System.Title': { newValue: 'Renamed' } } }] } };
      }
      const page = Array.from({ length: 200 }, (_, at) => ({ rev: at + 1, fields: {} as Record<string, unknown> }));
      page[0] = { rev: 1, fields: { 'System.AuthorizedAs': { newValue: person }, 'System.State': { newValue: 'Draft' }, 'System.Description': { newValue: 'x' }, 'System.ChangedDate': { newValue: '2026-11-26T10:00:00Z' } } };
      page[1] = { rev: 2, fields: { 'System.State': { oldValue: 'Draft', newValue: 'Approved' }, 'System.ChangedDate': { newValue: '2026-11-26T10:05:00Z' } } };
      page[3] = { rev: 4, fields: { 'Microsoft.VSTS.Common.AcceptanceCriteria': { newValue: '<div>It exports.</div>' } } };
      page[2] = { rev: undefined as unknown as number, fields: undefined as unknown as Record<string, unknown> };
      return { json: { value: page } };
    });

    const changes = await new AdoWorkItemGateway(ado.client).changes(PROJECT, 901);

    expect(changes).toHaveLength(201);
    expect(changes[0]).toEqual({ rev: 1, at: '2026-11-26T10:00:00Z', by: { id: 'id-ana', name: 'ana@example.com', displayName: 'Ana', kind: 'person' }, state: { from: null, to: 'Draft' }, edited: true });
    expect(changes[1]).toMatchObject({ rev: 2, state: { from: 'Draft', to: 'Approved' }, edited: false, by: { name: 'ana@example.com' } });
    expect(changes[2]).toMatchObject({ rev: 3, at: '', state: null, edited: false });
    // A change to the Acceptance Criteria is told from one to the Description: a story's history is read for both.
    expect([changes[3]!.edited, changes[3]!.criteria, changes[1]!.criteria]).toEqual([false, true, undefined]);
    expect(changes[200]).toMatchObject({ rev: 202, edited: true });
    expect(ado.requests.map((request) => request.url.searchParams.get('$skip'))).toEqual(['0', '200']);
  });

  it('finds the work items with a tag that have a child of a type in a state, by one query of links', async () => {
    const ado = fakeAdo(() => ({
      json: {
        workItemRelations: [
          { rel: null, source: null, target: { id: 42 } },
          { rel: 'System.LinkTypes.Hierarchy-Forward', source: { id: 42 }, target: { id: 901 } },
          { rel: 'System.LinkTypes.Hierarchy-Forward', source: { id: 42 }, target: { id: 902 } },
          { rel: 'System.LinkTypes.Hierarchy-Forward', source: { id: 17 }, target: { id: 903 } },
        ],
      },
    }));

    const found = await new AdoWorkItemGateway(ado.client).parentsWithChildIn(PROJECT, 'factory:awaiting-review', { type: "O'Brien Plan", state: 'Approved' });

    expect(found).toEqual([17, 42]);
    expect((ado.requests[0]!.body as { query: string }).query).toBe(
      "SELECT [System.Id] FROM WorkItemLinks WHERE ([Source].[System.TeamProject] = @project AND [Source].[System.Tags] CONTAINS 'factory:awaiting-review') AND ([System.Links.LinkType] = 'System.LinkTypes.Hierarchy-Forward') AND ([Target].[System.WorkItemType] = 'O''Brien Plan' AND [Target].[System.State] = 'Approved') MODE (MustContain)",
    );
    expect(await new AdoWorkItemGateway(fakeAdo(() => ({ json: {} })).client).parentsWithChildIn(PROJECT, 't', { type: 'Plan', state: 'Approved' })).toEqual([]);
  });

  it("lists the project's work item types by name", async () => {
    const ado = fakeAdo(() => ({ json: { value: [{ name: 'Bug' }, { name: 'Plan' }, { referenceName: 'no name' }] } }));
    expect(await new AdoWorkItemGateway(ado.client).workItemTypes(PROJECT)).toEqual(['Bug', 'Plan']);
    expect(ado.requests[0]!.url.pathname).toBe('/example/Contoso%20Labs/_apis/wit/workitemtypes');
    expect(await new AdoWorkItemGateway(fakeAdo(() => ({ json: {} })).client).workItemTypes(PROJECT)).toEqual([]);
  });
});

describe("a work item's State and owner", () => {
  const raw = (over: Record<string, unknown> = {}) => ({
    id: 42,
    rev: 8,
    fields: { 'System.Title': 'Add export', 'System.WorkItemType': 'Feature', 'System.State': 'Active', 'System.Tags': 'mvp', ...over },
  });
  const olga = { id: 'id-olga', name: 'Olga Owner', signIn: 'olga@example.com' };

  it("reads a type's States in order with their categories, from the type by its name", async () => {
    const { gateway, requests } = gatewayWith(() => ({ json: typeAnswer(PROCESS_TYPES.scrum, 'Product Backlog Item') }));

    expect(await gateway.typeStates(PROJECT, 'Product Backlog Item')).toEqual([
      { name: 'New', category: 'Proposed' },
      { name: 'Approved', category: 'Proposed' },
      { name: 'Committed', category: 'InProgress' },
      { name: 'Done', category: 'Completed' },
      { name: 'Removed', category: 'Removed' },
    ]);
    expect([requests[0]!.method, requests[0]!.url.pathname, requests[0]!.url.searchParams.get('api-version')]).toEqual(['GET', '/example/Contoso%20Labs/_apis/wit/workitemtypes/Product%20Backlog%20Item', '7.1']);
  });

  it("fails for a type the process does not have, with Azure DevOps's status", async () => {
    const { gateway } = gatewayWith(() => ({ status: 404, json: { message: 'VS402323: Work item type Spec does not exist in project Contoso Labs or you do not have permission to access it.' } }));

    expect(isGone(await gateway.typeStates(PROJECT, 'Spec').catch((error: unknown) => error))).toBe(true);
  });

  it('moves a work item of any type to a State with one patch, held to no revision, and reads its State and owner back from the answer', async () => {
    const { gateway, requests } = gatewayWith(() => ({ json: raw({ 'System.AssignedTo': { id: 'id-olga', displayName: 'Olga Owner', uniqueName: 'olga@example.com' } }) }));

    const moved = await gateway.setWorkItemState(PROJECT, 42, 'Active');

    expect(moved).toEqual({ project: PROJECT, id: 42, rev: 8, type: 'Feature', state: 'Active', assignedTo: olga });
    expect(requests).toHaveLength(1);
    expect([requests[0]!.method, requests[0]!.url.pathname, requests[0]!.headers['content-type']]).toEqual(['PATCH', '/example/Contoso%20Labs/_apis/wit/workitems/42', 'application/json-patch+json']);
    expect(requests[0]!.body).toEqual([{ op: 'add', path: '/fields/System.State', value: 'Active' }]);
  });

  it("writes a story's Description and Acceptance Criteria as Markdown in one patch, held to the revision read, with & and < escaped", async () => {
    const { gateway, requests } = gatewayWith(() => ({ json: raw({ 'System.WorkItemType': 'User Story', 'System.State': 'New' }) }));

    const written = await gateway.setStoryText(PROJECT, 42, 7, { description: 'Use `Map<string, number>` & keep it.', acceptanceCriteria: '- [ ] `a < b` holds.' });

    expect(written).toEqual({ project: PROJECT, id: 42, rev: 8, type: 'User Story', state: 'New', assignedTo: null });
    expect(requests).toHaveLength(1);
    expect([requests[0]!.method, requests[0]!.url.pathname, requests[0]!.headers['content-type']]).toEqual(['PATCH', '/example/Contoso%20Labs/_apis/wit/workitems/42', 'application/json-patch+json']);
    expect(requests[0]!.body).toEqual([
      { op: 'test', path: '/rev', value: 7 },
      { op: 'add', path: '/fields/System.Description', value: 'Use `Map&lt;string, number>` &amp; keep it.' },
      { op: 'add', path: '/multilineFieldsFormat/System.Description', value: 'Markdown' },
      { op: 'add', path: '/fields/Microsoft.VSTS.Common.AcceptanceCriteria', value: '- [ ] `a &lt; b` holds.' },
      { op: 'add', path: '/multilineFieldsFormat/Microsoft.VSTS.Common.AcceptanceCriteria', value: 'Markdown' },
    ]);
  });

  it("leaves a story's text that is given as null out of the patch, reports a patch refused for the revision as a conflict, and throws any other refusal as it is", async () => {
    const one = gatewayWith(() => ({ json: raw() }));
    await one.gateway.setStoryText(PROJECT, 42, 7, { description: null, acceptanceCriteria: '- It exports.' });
    expect(one.requests[0]!.body).toEqual([
      { op: 'test', path: '/rev', value: 7 },
      { op: 'add', path: '/fields/Microsoft.VSTS.Common.AcceptanceCriteria', value: '- It exports.' },
      { op: 'add', path: '/multilineFieldsFormat/Microsoft.VSTS.Common.AcceptanceCriteria', value: 'Markdown' },
    ]);

    const stale = gatewayWith(() => ({ status: 412, json: { message: 'Precondition failed' } }));
    await expect(stale.gateway.setStoryText(PROJECT, 42, 7, { description: 'Late.', acceptanceCriteria: null })).rejects.toBeInstanceOf(RevisionConflictError);

    const refused = gatewayWith(() => ({ status: 400, json: { message: 'TF51535: Cannot find field Microsoft.VSTS.Common.AcceptanceCriteria.' } }));
    await expect(refused.gateway.setStoryText(PROJECT, 42, 7, { description: null, acceptanceCriteria: 'x' })).rejects.toMatchObject({ name: 'AdoHttpError', status: 400 });
  });

  it("throws Azure DevOps's refusal of a State the type does not have as it is, with its status and message", async () => {
    const { gateway } = gatewayWith(() => ({ status: 400, json: { message: 'TF401320: Rule Error for field State. Error code: Required, InvalidListValue.', typeKey: 'RuleValidationException' } }));

    const refused = await gateway.setWorkItemState(PROJECT, 42, 'Committed').catch((error: unknown) => error);

    expect(refused).toMatchObject({ name: 'AdoHttpError', status: 400, typeKey: 'RuleValidationException' });
    expect((refused as Error).message).toContain('TF401320: Rule Error for field State');
  });

  it('assigns a work item by sign-in name, and to nobody with an empty value, each with one patch', async () => {
    const answers = [raw({ 'System.AssignedTo': { id: 'id-olga', displayName: 'Olga Owner', uniqueName: 'olga@example.com' } }), raw({})];
    const { gateway, requests } = gatewayWith((_request, index) => ({ json: answers[index] }));

    const assigned = await gateway.setAssignedTo(PROJECT, 42, olga);
    const nobody = await gateway.setAssignedTo(PROJECT, 42, null);

    expect(assigned).toEqual({ project: PROJECT, id: 42, rev: 8, type: 'Feature', state: 'Active', assignedTo: olga });
    expect(nobody.assignedTo).toBeNull();
    expect(requests.map((request) => [request.method, request.url.pathname, request.body])).toEqual([
      ['PATCH', '/example/Contoso%20Labs/_apis/wit/workitems/42', [{ op: 'add', path: '/fields/System.AssignedTo', value: 'olga@example.com' }]],
      ['PATCH', '/example/Contoso%20Labs/_apis/wit/workitems/42', [{ op: 'add', path: '/fields/System.AssignedTo', value: '' }]],
    ]);
  });

  it('reads an answer with no fields as a work item with no type, State or owner', async () => {
    const { gateway } = gatewayWith(() => ({ json: { id: 42, rev: 3 } }));

    expect(await gateway.setWorkItemState(PROJECT, 42, 'Active')).toEqual({ project: PROJECT, id: 42, rev: 3, type: '', state: '', assignedTo: null });
  });
});

describe("a work item's children", () => {
  const childLink = (id: number) => ({ rel: 'System.LinkTypes.Hierarchy-Forward', url: `https://dev.azure.com/example/_apis/wit/workItems/${id}`, attributes: { name: 'Child' } });
  const feature = (relations: unknown[]) => ({
    id: 42,
    rev: 6,
    fields: { 'System.Title': 'Feature runs', 'System.WorkItemType': 'Feature', 'System.State': 'New', 'System.Tags': 'factory:refine', 'System.Description': '<div>The whole Feature.</div>' },
    relations,
  });

  it('reads the work item with its State, and its children of every type by ID, each with its State, its text and its owner', async () => {
    const olga = { id: 'id-olga', displayName: 'Olga Owner', uniqueName: 'olga@example.com' };
    const { gateway, requests } = gatewayWith((request) => {
      if (request.url.pathname.endsWith('/workitemsbatch')) {
        return {
          json: {
            value: [
              { id: 52, rev: 2, fields: { 'System.Title': 'A bug', 'System.WorkItemType': 'Bug', 'System.State': 'Active', 'Microsoft.VSTS.TCM.ReproSteps': '<div>Open it.</div><div>Repo: Contoso Web</div>', 'System.AssignedTo': olga } },
              // A child deleted between the two calls is left out of the answer.
              null,
              {
                id: 51,
                rev: 1,
                fields: { 'System.Title': 'A story', 'System.WorkItemType': 'User Story', 'System.State': 'New', 'System.Tags': 'mvp', 'System.Description': '<div>Build it.</div><div>Repo: Contoso Web</div>', 'Microsoft.VSTS.Common.AcceptanceCriteria': '<ul><li>It is built.</li></ul>' },
                // Its Predecessor links (twice to one), a Successor link, and links of other kinds, which are not dependencies.
                relations: [
                  { rel: 'System.LinkTypes.Dependency-Reverse', url: 'https://dev.azure.com/example/_apis/wit/workItems/53' },
                  { rel: 'System.LinkTypes.Dependency-Reverse', url: 'https://dev.azure.com/example/_apis/wit/workItems/50' },
                  { rel: 'System.LinkTypes.Dependency-Reverse', url: 'https://dev.azure.com/example/_apis/wit/workItems/53' },
                  { rel: 'System.LinkTypes.Dependency-Forward', url: 'https://dev.azure.com/example/_apis/wit/workItems/52' },
                  { rel: 'System.LinkTypes.Related', url: 'https://dev.azure.com/example/_apis/wit/workItems/54' },
                  { rel: 'System.LinkTypes.Hierarchy-Reverse', url: 'https://dev.azure.com/example/_apis/wit/workItems/42' },
                ],
              },
            ],
          },
        };
      }
      return { json: feature([childLink(52), childLink(51), childLink(53), childLink(51), { rel: 'System.LinkTypes.Hierarchy-Reverse', url: 'https://dev.azure.com/example/_apis/wit/workItems/7' }, { rel: 'System.LinkTypes.Hierarchy-Forward', url: 'not a work item' }]) };
    });

    const family = await gateway.withChildren(PROJECT, 42);

    expect(family.parent).toEqual({ project: PROJECT, id: 42, rev: 6, title: 'Feature runs', type: 'Feature', tags: ['factory:refine'], description: 'The whole Feature.', acceptanceCriteria: '', reproSteps: '', assignedTo: null, state: 'New' });
    expect(family.children).toEqual([
      { project: PROJECT, id: 51, rev: 1, title: 'A story', type: 'User Story', tags: ['mvp'], description: 'Build it.\nRepo: Contoso Web', acceptanceCriteria: '- It is built.', reproSteps: '', assignedTo: null, state: 'New', predecessors: [50, 53], successors: [52] },
      { project: PROJECT, id: 52, rev: 2, title: 'A bug', type: 'Bug', tags: [], description: '', acceptanceCriteria: '', reproSteps: 'Open it.\nRepo: Contoso Web', assignedTo: { id: 'id-olga', name: 'Olga Owner', signIn: 'olga@example.com' }, state: 'Active', predecessors: [], successors: [] },
    ]);
    expect(requests.map((request) => [request.method, request.url.pathname])).toEqual([
      ['GET', '/example/Contoso%20Labs/_apis/wit/workitems/42'],
      ['POST', '/example/Contoso%20Labs/_apis/wit/workitemsbatch'],
    ]);
    expect(requests[0]!.url.searchParams.get('$expand')).toBe('relations');
    // Every field, with the relations: Azure DevOps refuses `$expand` beside a field list.
    expect(requests[1]!.body).toEqual({ ids: [51, 52, 53], $expand: 'relations', errorPolicy: 'omit' });
  });

  it('reads a work item without children with none, and no batch; one with no State as an empty one', async () => {
    const { gateway, requests } = gatewayWith(() => ({ json: { id: 42, rev: 1 } }));

    expect(await gateway.withChildren(PROJECT, 42)).toEqual({ parent: { project: PROJECT, id: 42, rev: 1, title: '', type: '', tags: [], description: '', acceptanceCriteria: '', reproSteps: '', assignedTo: null, state: '' }, children: [] });
    expect(requests).toHaveLength(1);
  });

  it('reads more than 200 children in batches of 200', async () => {
    const ids = Array.from({ length: 201 }, (_, index) => 1000 + index);
    const { gateway, requests } = gatewayWith((request) => {
      if (request.url.pathname.endsWith('/workitemsbatch')) {
        return { json: { value: (request.body as { ids: number[] }).ids.map((id) => ({ id, rev: 1, fields: { 'System.State': 'New' } })) } };
      }
      return { json: feature(ids.map(childLink)) };
    });

    const family = await gateway.withChildren(PROJECT, 42);

    expect(family.children.map((child) => child.id)).toEqual(ids);
    expect(requests.slice(1).map((request) => (request.body as { ids: number[] }).ids.length)).toEqual([200, 1]);
  });
});

describe('AdoWorkItemGateway', () => {
  it('reads a work item into a snapshot', async () => {
    const { gateway, requests } = gatewayWith(() => ({ json: rawItem(42, 7, 'mvp; factory:plan') }));

    const item = await gateway.getWorkItem(PROJECT, 42);

    expect(item).toEqual({
      project: PROJECT,
      id: 42,
      rev: 7,
      title: 'Item 42',
      type: 'User Story',
      tags: ['mvp', 'factory:plan'],
      description: 'Build it.\nRepo: Contoso Web',
      reproSteps: '',
      assignedTo: null,
    });
    expect(requests[0]!.url.pathname).toBe('/example/Contoso%20Labs/_apis/wit/workitems/42');
    expect(requests[0]!.url.searchParams.get('fields')).toBe('System.Title,System.WorkItemType,System.Tags,System.Description,Microsoft.VSTS.TCM.ReproSteps,System.AssignedTo');
  });

  it("reads a Bug's Repro Steps into the snapshot as text, a non-breaking space decoded", async () => {
    const bug = { ...rawItem(413, 16, 'factory:triage'), fields: { 'System.WorkItemType': 'Bug', 'Microsoft.VSTS.TCM.ReproSteps': '<div>Repo:&nbsp;Contoso Web </div><div>Reload the page.</div>' } };
    const { gateway } = gatewayWith(() => ({ json: bug }));

    expect(await gateway.getWorkItem(PROJECT, 413)).toMatchObject({ type: 'Bug', description: '', reproSteps: 'Repo: Contoso Web\nReload the page.' });
  });

  it('reads who the work item is assigned to, with their sign-in name, and nobody for a field without one', async () => {
    const assigned = (value: unknown) => ({ json: { ...rawItem(42, 7, 'mvp'), fields: { ...rawItem(42, 7, 'mvp').fields, 'System.AssignedTo': value } } });
    const olga = { id: 'id-olga', displayName: 'Olga Owner', uniqueName: 'olga@example.com' };
    const read = async (value: unknown) => (await gatewayWith(() => assigned(value)).gateway.getWorkItem(PROJECT, 42)).assignedTo;

    expect(await read(olga)).toEqual({ id: 'id-olga', name: 'Olga Owner', signIn: 'olga@example.com' });
    expect(await read({ ...olga, displayName: '' })).toEqual({ id: 'id-olga', name: 'olga@example.com', signIn: 'olga@example.com' });
    expect(await read({ ...olga, uniqueName: '' })).toBeNull();
    expect(await read({ ...olga, id: '' })).toBeNull();
    expect(await read('Olga Owner <olga@example.com>')).toBeNull();
  });

  it('reads a work item that has no tags', async () => {
    const { gateway } = gatewayWith(() => ({ json: { id: 1, rev: 1, fields: { 'System.Title': 'Untagged' } } }));

    expect((await gateway.getWorkItem(PROJECT, 1)).tags).toEqual([]);
  });

  it('replaces tags only if the work item is still at the revision that was read', async () => {
    const { gateway, requests } = gatewayWith(() => ({ json: rawItem(42, 8, 'mvp; factory:planning') }));

    const updated = await gateway.setTags(PROJECT, 42, 7, ['mvp', 'factory:planning']);

    expect(updated).toMatchObject({ rev: 8, tags: ['mvp', 'factory:planning'] });
    expect(requests[0]!.method).toBe('PATCH');
    expect(requests[0]!.headers['content-type']).toBe('application/json-patch+json');
    expect(requests[0]!.body).toEqual([
      { op: 'test', path: '/rev', value: 7 },
      { op: 'replace', path: '/fields/System.Tags', value: 'mvp; factory:planning' },
    ]);
  });

  it.each([
    ['a 412', { status: 412, json: { message: 'Precondition failed' } }],
    ['the test-operation error type', { status: 400, json: { message: 'Rejected', typeKey: 'TestOperationFailedException' } }],
    ['the VS403351 message', { status: 409, json: { message: 'VS403351: Test Operation for path /rev failed.' } }],
  ])('reports %s as a revision conflict', async (_name, response) => {
    const { gateway } = gatewayWith(() => response);

    await expect(gateway.setTags(PROJECT, 42, 7, [])).rejects.toBeInstanceOf(RevisionConflictError);
  });

  it('passes other update failures through', async () => {
    const { gateway } = gatewayWith(() => ({ status: 403, json: { message: 'No permission' } }));

    await expect(gateway.setTags(PROJECT, 42, 7, [])).rejects.toMatchObject({ name: 'AdoHttpError', status: 403 });
  });

  it('posts a comment as Markdown', async () => {
    const { gateway, requests } = gatewayWith(() => ({ json: { id: 1 } }));

    await gateway.addComment(PROJECT, 42, '**Done**');

    expect(requests[0]!.method).toBe('POST');
    expect(requests[0]!.url.pathname).toBe('/example/Contoso%20Labs/_apis/wit/workItems/42/comments');
    expect(requests[0]!.url.searchParams.get('format')).toBe('markdown');
    expect(requests[0]!.body).toEqual({ text: `**Done**\n\n${FACTORY_COMMENT_MARKER}` });
  });

  it('ends every comment it posts with the factory’s marker, which reads back as a factory comment', async () => {
    const { gateway, requests } = gatewayWith((request) =>
      request.method === 'POST' ? { json: { id: 1 } } : { json: { totalCount: 1, comments: [{ text: (requests[0]!.body as { text: string }).text, createdDate: '2026-11-20T10:00:00Z' }] } },
    );

    await gateway.addComment(PROJECT, 42, 'Something new the factory says, with `<code>` in it.');
    const { comments } = await gateway.listComments(PROJECT, 42, 10);

    expect(comments[0]!.text).toBe(`Something new the factory says, with \`<code>\` in it.\n\n${FACTORY_COMMENT_MARKER}`);
    expect(isFactoryComment(comments[0]!.text)).toBe(true);
  });

  describe('textAsOf', () => {
    it('reads the work item as it was at the time, by asOf, its fields as getContext reads them: Markdown as kept, HTML as text (bug 749)', async () => {
      const { gateway, requests } = gatewayWith(() => ({
        json: {
          id: 42,
          rev: 3,
          multilineFieldsFormat: { 'System.Description': 'Markdown' },
          fields: { 'System.Title': 'Source on GitHub', 'System.Description': 'Add a **Source** link &amp; an icon.', 'Microsoft.VSTS.Common.AcceptanceCriteria': '<div>It links to the repo.</div>' },
        },
      }));

      expect(await gateway.textAsOf(PROJECT, 42, '2026-12-09T14:39:00.000Z')).toEqual({ title: 'Source on GitHub', description: 'Add a **Source** link & an icon.', acceptanceCriteria: 'It links to the repo.' });
      expect(requests).toHaveLength(1);
      expect(requests[0]!.method).toBe('GET');
      expect(requests[0]!.url.pathname).toBe('/example/Contoso%20Labs/_apis/wit/workitems/42');
      expect(Object.fromEntries(requests[0]!.url.searchParams)).toEqual({ asOf: '2026-12-09T14:39:00.000Z', 'api-version': '7.1' });
    });

    it('gives empty text for a field the work item had no value in then', async () => {
      const { gateway } = gatewayWith(() => ({ json: { id: 42, rev: 1, fields: { 'System.Title': 'Export' } } }));

      expect(await gateway.textAsOf(PROJECT, 42, '2026-12-09T14:39:00.000Z')).toEqual({ title: 'Export', description: '', acceptanceCriteria: '' });
    });
  });

  describe('listComments', () => {
    const page = {
      totalCount: 240,
      comments: [
        { text: '<div>Newest</div>', createdDate: '2026-11-20T10:00:00Z', createdBy: { displayName: 'Ana' } },
        { text: 'Sigil Factory cancelled the **plan** stage.', createdDate: '2026-11-19T10:00:00Z', createdBy: { displayName: 'Ana' } },
        { text: 'Oldest &lt;b&gt;', createdDate: '2026-11-18T10:00:00Z' },
      ],
    };

    it('reads one page of the newest comments, as plain text, oldest first, with the total', async () => {
      const { gateway, requests } = gatewayWith(() => ({ json: page }));

      const listed = await gateway.listComments(PROJECT, 42, 200);

      expect(listed).toEqual({
        comments: [
          { author: 'Unknown', createdAt: '2026-11-18T10:00:00Z', text: 'Oldest <b>' },
          { author: 'Ana', createdAt: '2026-11-19T10:00:00Z', text: 'Sigil Factory cancelled the **plan** stage.' },
          { author: 'Ana', createdAt: '2026-11-20T10:00:00Z', text: 'Newest' },
        ],
        totalComments: 240,
      });
      expect(requests).toHaveLength(1);
      expect(requests[0]!.method).toBe('GET');
      expect(requests[0]!.url.pathname).toBe('/example/Contoso%20Labs/_apis/wit/workItems/42/comments');
      expect(Object.fromEntries(requests[0]!.url.searchParams)).toEqual({ $top: '200', order: 'desc', 'api-version': '7.1-preview.4' });
    });

    it('never asks for more than the 200 a page holds, nor for fewer than one', async () => {
      const { gateway, requests } = gatewayWith(() => ({ json: page }));

      await gateway.listComments(PROJECT, 42, 5_000);
      await gateway.listComments(PROJECT, 42, 0);

      expect(requests.map((request) => request.url.searchParams.get('$top'))).toEqual(['200', '1']);
    });

    it('counts what it was given when Azure DevOps gives no total, and copes with no comments at all', async () => {
      expect((await gatewayWith(() => ({ json: { comments: page.comments } })).gateway.listComments(PROJECT, 42, 200)).totalComments).toBe(3);
      expect(await gatewayWith(() => ({ json: {} })).gateway.listComments(PROJECT, 42, 200)).toEqual({ comments: [], totalComments: 0 });
    });
  });

  it('escapes markup in a comment so Azure DevOps does not strip it from code samples', async () => {
    const { gateway, requests } = gatewayWith(() => ({ json: { id: 1 } }));

    await gateway.addComment(PROJECT, 42, '> Note\n\n`<button class="x" (click)="go()">` and `a && b => c`');

    expect(requests[0]!.body).toEqual({
      text: `> Note\n\n\`&lt;button class="x" (click)="go()">\` and \`a &amp;&amp; b => c\`\n\n${FACTORY_COMMENT_MARKER}`,
    });
  });

  describe('whoAddedTag', () => {
    const update = (user: string, oldValue: string, newValue: string) => ({
      revisedBy: { uniqueName: user },
      fields: { 'System.Tags': { oldValue, newValue } },
    });

    it('returns the user who most recently added the tag', async () => {
      const { gateway } = gatewayWith(() => ({
        json: {
          value: [
            update('first@example.com', '', 'factory:plan'),
            { revisedBy: { uniqueName: 'editor@example.com' }, fields: { 'System.Title': { oldValue: 'a', newValue: 'b' } } },
            update('factory@example.com', 'factory:plan', 'factory:planning'),
            update('second@example.com', 'factory:awaiting-review', 'factory:awaiting-review; Factory:Plan'),
            update('other@example.com', 'factory:awaiting-review; Factory:Plan', 'factory:awaiting-review; Factory:Plan; mvp'),
          ],
        },
      }));

      expect(await gateway.whoAddedTag(PROJECT, 42, 'factory:plan')).toEqual({ id: '', name: 'second@example.com', displayName: '', kind: 'unknown' });
    });

    it("gives the adder's identity ID, display name and kind as the history records them", async () => {
      const { gateway } = gatewayWith(() => ({
        json: {
          value: [
            { revisedBy: { id: 'a1b2', uniqueName: 'app@tenant', displayName: 'Sigil Factory app', descriptor: 'aadsp.Y2JjNw' }, fields: { 'System.Tags': { oldValue: '', newValue: 'factory:plan' } } },
            { revisedBy: { id: 'p1', uniqueName: 'ana@example.com', displayName: 'Ana', descriptor: 'aad.MDA0' }, fields: { 'System.Tags': { oldValue: '', newValue: 'factory:fix' } } },
            // No sign-in name: the display name is the name the list is asked about.
            { revisedBy: { id: 'p2', displayName: 'Ben', descriptor: 'msa.MDA1' }, fields: { 'System.Tags': { oldValue: '', newValue: 'factory:review' } } },
          ],
        },
      }));

      expect(await gateway.whoAddedTag(PROJECT, 42, 'factory:plan')).toEqual({ id: 'a1b2', name: 'app@tenant', displayName: 'Sigil Factory app', kind: 'app' });
      expect(await gateway.whoAddedTag(PROJECT, 42, 'factory:fix')).toEqual({ id: 'p1', name: 'ana@example.com', displayName: 'Ana', kind: 'person' });
      expect(await gateway.whoAddedTag(PROJECT, 42, 'factory:review')).toEqual({ id: 'p2', name: 'Ben', displayName: 'Ben', kind: 'person' });
    });

    it("takes a service principal's identity from the change's AuthorizedAs field, since the history's revisedBy has only its name", async () => {
      // As Azure DevOps answered on 25 November 2026 for a tag the factory's app added.
      const app = {
        id: '4e8b1c3d-7a2f-69ef-bf8f-0d5c9e2a6b14',
        displayName: 'Sigil Factory',
        uniqueName: '7d1e4b2a-6c93-4f05-8a7e-2b9c0d4e6f13\\9a4c2e7b-1d58-4b36-b0f2-5e8a3c6d7f21',
        descriptor: 'aadsp.MTZhZGFjNDItMmU2NS03OWVmLWJmOGYtYzkzM2U2MWFlYmRl',
      };
      const { gateway } = gatewayWith(() => ({
        json: {
          value: [
            {
              revisedBy: { name: 'Sigil Factory <9a4c2e7b-1d58-4b36-b0f2-5e8a3c6d7f21>', displayName: 'Sigil Factory <9a4c2e7b-1d58-4b36-b0f2-5e8a3c6d7f21>' },
              fields: { 'System.Tags': { oldValue: 'mvp', newValue: 'mvp; factory:plan' }, 'System.AuthorizedAs': { newValue: app } },
            },
          ],
        },
      }));

      expect(await gateway.whoAddedTag(PROJECT, 42, 'factory:plan')).toEqual({ id: app.id, name: app.uniqueName, displayName: 'Sigil Factory', kind: 'app' });
    });

    it('carries AuthorizedAs forward, since an update lists it only when it changes', async () => {
      // Created by the app, then tagged by the app again: the second update has no AuthorizedAs, as live.
      const app = { id: 'app-id', uniqueName: 'tenant\\object', displayName: 'Sigil Factory', descriptor: 'aadsp.QUJD' };
      const { gateway } = gatewayWith(() => ({
        json: {
          value: [
            { revisedBy: { displayName: 'Sigil Factory <object>' }, fields: { 'System.Title': { newValue: 'x' }, 'System.AuthorizedAs': { newValue: app } } },
            { revisedBy: { displayName: 'Sigil Factory <object>' }, fields: { 'System.Tags': { oldValue: '', newValue: 'factory:plan' } } },
          ],
        },
      }));

      expect(await gateway.whoAddedTag(PROJECT, 42, 'factory:plan')).toEqual({ id: 'app-id', name: 'tenant\\object', displayName: 'Sigil Factory', kind: 'app' });
    });

    it('prefers AuthorizedAs to revisedBy, and falls back to revisedBy when no AuthorizedAs with an identity ID has been seen', async () => {
      // The identity whose credential made the change wins over the name the history shows.
      const preferred = gatewayWith(() => ({
        json: {
          value: [
            {
              revisedBy: { id: 'shown', uniqueName: 'shown@example.com', displayName: 'Shown', descriptor: 'aad.MDA2' },
              fields: { 'System.Tags': { oldValue: '', newValue: 'factory:plan' }, 'System.AuthorizedAs': { newValue: { id: 'real', uniqueName: 'real@example.com', displayName: 'Real', descriptor: 'aad.MDA3' } } },
            },
          ],
        },
      }));
      // An AuthorizedAs without an identity ID is no identity, and revisedBy is used.
      const fallback = gatewayWith(() => ({
        json: {
          value: [
            {
              revisedBy: { id: 'p3', uniqueName: 'cy@example.com', displayName: 'Cy', descriptor: 'aad.MDA4' },
              fields: { 'System.Tags': { oldValue: '', newValue: 'factory:fix' }, 'System.AuthorizedAs': { newValue: { displayName: 'No ID' } } },
            },
          ],
        },
      }));

      expect(await preferred.gateway.whoAddedTag(PROJECT, 42, 'factory:plan')).toEqual({ id: 'real', name: 'real@example.com', displayName: 'Real', kind: 'person' });
      expect(await fallback.gateway.whoAddedTag(PROJECT, 42, 'factory:fix')).toEqual({ id: 'p3', name: 'cy@example.com', displayName: 'Cy', kind: 'person' });
    });

    it('returns null when the update that added the tag names nobody', async () => {
      const { gateway } = gatewayWith(() => ({
        json: {
          value: [
            { fields: { 'System.Tags': { oldValue: '', newValue: 'factory:plan' } } },
            { revisedBy: { id: 'x1' }, fields: { 'System.Tags': { oldValue: '', newValue: 'factory:fix' } } },
          ],
        },
      }));

      expect(await gateway.whoAddedTag(PROJECT, 42, 'factory:plan')).toBeNull();
      expect(await gateway.whoAddedTag(PROJECT, 42, 'factory:fix')).toBeNull();
    });

    it('returns null when the tag was never added', async () => {
      const { gateway } = gatewayWith(() => ({ json: { value: [update('a@example.com', '', 'mvp')] } }));

      expect(await gateway.whoAddedTag(PROJECT, 42, 'factory:plan')).toBeNull();
    });

    it('reads every page of a long history', async () => {
      const filler = Array.from({ length: 200 }, () => update('a@example.com', '', 'mvp'));
      const { gateway, requests } = gatewayWith((_request, index) => ({
        json: { value: index === 0 ? filler : [update('late@example.com', 'mvp', 'mvp; factory:fix')] },
      }));

      expect(await gateway.whoAddedTag(PROJECT, 42, 'factory:fix')).toMatchObject({ name: 'late@example.com' });
      expect(requests.map((r) => r.url.searchParams.get('$skip'))).toEqual(['0', '200']);
    });
  });

  describe('getContext', () => {
    // The parent keeps its Description as Markdown, with a bare & and < stored as entities, as
    // Azure DevOps stores them, and its Acceptance Criteria as HTML.
    const parentItem = {
      id: 7,
      rev: 3,
      multilineFieldsFormat: { 'System.Description': 'markdown' },
      fields: {
        'System.Title': 'Reports',
        'System.WorkItemType': 'Feature',
        'System.State': 'Active',
        'System.Description': '## Design\n\nUse `Map&lt;string, number&gt;` &amp; the tokens in `site.css`.\n',
        'Microsoft.VSTS.Common.AcceptanceCriteria': '<ul><li>Every page has the header</li></ul>',
      },
    };
    const respond = (request: RecordedRequest): CannedResponse => {
      if (request.url.pathname.endsWith('/comments')) {
        return {
          json: {
            totalCount: 37,
            comments: [
              { text: '<div>Newest</div>', createdDate: '2026-11-20T10:00:00Z', createdBy: { displayName: 'Ana' } },
              { text: 'Older', createdDate: '2026-11-19T10:00:00Z', createdBy: { displayName: 'Ben' } },
            ],
          },
        };
      }
      if (request.url.pathname.endsWith('/workitemsbatch')) {
        return {
          json: { value: [{ id: 7, rev: 1, fields: { 'System.Title': 'Reports', 'System.WorkItemType': 'Feature', 'System.State': 'Active' } }] },
        };
      }
      if (request.url.pathname.endsWith('/workitems/7')) {
        return { json: parentItem };
      }
      return {
        json: {
          id: 42,
          rev: 5,
          fields: {
            'System.Title': 'Add export',
            'System.WorkItemType': 'User Story',
            'System.State': 'New',
            'System.AssignedTo': { id: 'identity-ana', displayName: 'Ana Owner', uniqueName: 'ana@example.com' },
            'System.Tags': 'mvp; factory:planning',
            'System.Description': '<p>Export the plan as <b>PDF</b>.</p>',
            'Microsoft.VSTS.Common.AcceptanceCriteria': '<ul><li>Has a button</li></ul>',
          },
          relations: [
            { rel: 'System.LinkTypes.Hierarchy-Reverse', url: 'https://dev.azure.com/example/_apis/wit/workItems/7', attributes: { name: 'Parent' } },
            { rel: 'ArtifactLink', url: 'vstfs:///Git/Commit/abc', attributes: { name: 'Fixed in Commit' } },
          ],
        },
      };
    };

    it('gathers fields, recent comments and linked items as plain text', async () => {
      const { gateway, requests } = gatewayWith(respond);

      const context = await gateway.getContext(PROJECT, 42);

      expect(context).toEqual({
        workItem: {
          project: PROJECT,
          id: 42,
          rev: 5,
          title: 'Add export',
          type: 'User Story',
          tags: ['mvp', 'factory:planning'],
          description: 'Export the plan as PDF.',
          reproSteps: '',
          assignedTo: { id: 'identity-ana', name: 'Ana Owner', signIn: 'ana@example.com' },
        },
        state: 'New',
        assignedTo: { id: 'identity-ana', name: 'Ana Owner' },
        description: 'Export the plan as PDF.',
        acceptanceCriteria: '- Has a button',
        reproSteps: '',
        systemInfo: '',
        severity: '',
        priority: null,
        comments: [
          { author: 'Ben', createdAt: '2026-11-19T10:00:00Z', text: 'Older' },
          { author: 'Ana', createdAt: '2026-11-20T10:00:00Z', text: 'Newest' },
        ],
        totalComments: 37,
        links: [{ relation: 'Parent', id: 7, title: 'Reports', type: 'Feature', state: 'Active' }],
        parent: {
          id: 7,
          type: 'Feature',
          state: 'Active',
          title: 'Reports',
          description: '## Design\n\nUse `Map<string, number>` & the tokens in `site.css`.',
          acceptanceCriteria: '- Every page has the header',
        },
      });
      const itemRequest = requests.find((request) => request.url.pathname.endsWith('/workitems/42'))!;
      expect(itemRequest.url.searchParams.get('$expand')).toBe('relations');
      // The parent is read whole, every field and its relations, with no field list, so that the read says how each is kept: one call more.
      const parentRequest = requests.find((request) => request.url.pathname.endsWith('/workitems/7'))!;
      expect(parentRequest.method).toBe('GET');
      expect([...parentRequest.url.searchParams.keys()].sort()).toEqual(['$expand', 'api-version']);
      expect(parentRequest.url.searchParams.get('$expand')).toBe('relations');
      expect(requests).toHaveLength(4);
      const commentsRequest = requests.find((request) => request.url.pathname.endsWith('/comments'))!;
      expect(commentsRequest.url.searchParams.get('order')).toBe('desc');
      expect(commentsRequest.url.searchParams.get('$top')).toBe('20');
    });

    it("finds the work item's and its parent's attachments, images and Wiki pages, the item's first, and none for a work item with none", async () => {
      const org = 'https://dev.azure.com/example';
      const attachment = (id: string) => `${org}/3f2a9c4e-5b71-4d08-9e6a-1c7d2b8f0a45/_apis/wit/attachments/${id}-1111-2222-3333-444444444444`;
      const wiki = `vstfs:///Wiki/WikiPage/${encodeURIComponent('3f2a9c4e-5b71-4d08-9e6a-1c7d2b8f0a45/0b3f7a7e-1111-2222-3333-444455556666/Design/Header')}`;
      const { gateway } = gatewayWith((request) => {
        if (request.url.pathname.endsWith('/comments')) {
          return { json: { totalCount: 0, comments: [] } };
        }
        if (request.url.pathname.endsWith('/workitemsbatch')) {
          return { json: { value: [] } };
        }
        if (request.url.pathname.endsWith('/workitems/7')) {
          return {
            json: {
              id: 7,
              rev: 1,
              fields: { 'System.WorkItemType': 'Feature', 'System.Description': `<img src="${attachment('bbbbbbbb')}?fileName=design.png">` },
              relations: [{ rel: 'ArtifactLink', url: wiki, attributes: { name: 'Wiki Page' } }],
            },
          };
        }
        return {
          json: {
            id: 42,
            rev: 1,
            fields: { 'System.Title': 'Build the header' },
            relations: [
              { rel: 'System.LinkTypes.Hierarchy-Reverse', url: `${org}/_apis/wit/workItems/7` },
              { rel: 'AttachedFile', url: attachment('aaaaaaaa'), attributes: { name: 'mockup.png', resourceSize: 2048 } },
            ],
          },
        };
      });

      const context = await gateway.getContext(PROJECT, 42);

      expect(context.references).toEqual([
        { owner: 'item', ownerId: 42, kind: 'attachment', url: attachment('aaaaaaaa'), name: 'mockup.png', size: 2048 },
        { owner: 'parent', ownerId: 7, kind: 'image', url: `${attachment('bbbbbbbb')}?fileName=design.png`, name: 'design.png' },
        { owner: 'parent', ownerId: 7, kind: 'wiki', url: wiki, name: '/Design/Header' },
      ]);
      const plain = gatewayWith((request) => (request.url.pathname.endsWith('/comments') ? { json: { totalCount: 0, comments: [] } } : { json: rawItem(1, 1, '') }));
      expect(await plain.gateway.getContext(PROJECT, 1)).not.toHaveProperty('references');
    });

    it('handles a work item with no links and no comments', async () => {
      const { gateway, requests } = gatewayWith((request) =>
        request.url.pathname.endsWith('/comments') ? { json: { totalCount: 0, comments: [] } } : { json: rawItem(1, 1, '') },
      );

      const context = await gateway.getContext(PROJECT, 1);

      expect(context).toMatchObject({ acceptanceCriteria: '', reproSteps: '', systemInfo: '', severity: '', priority: null, comments: [], totalComments: 0, links: [] });
      expect(requests).toHaveLength(2);
    });

    it('gives a parent that cannot be read as none, with its ID and why, and keeps its line among the links', async () => {
      for (const status of [404, 403]) {
        const { gateway } = gatewayWith((request) => (request.url.pathname.endsWith('/workitems/7') ? { status, json: { message: `TF401232: Work item 7 does not exist, or you do not have permissions to read it.` } } : respond(request)));

        const context = await gateway.getContext(PROJECT, 42);

        expect(context.parent).toBeNull();
        expect(context.parentUnreadable).toMatchObject({ id: 7, error: expect.stringContaining('TF401232') });
        expect(context.links).toEqual([{ relation: 'Parent', id: 7, title: 'Reports', type: 'Feature', state: 'Active' }]);
      }
    });

    it('gives the work item its own Description and Acceptance Criteria as kept when they are Markdown, their entities decoded', async () => {
      const { gateway } = gatewayWith((request) =>
        request.url.pathname.endsWith('/comments')
          ? { json: { totalCount: 0, comments: [] } }
          : {
              json: {
                id: 45,
                rev: 1,
                multilineFieldsFormat: { 'System.Description': 'Markdown', 'Microsoft.VSTS.Common.AcceptanceCriteria': 'markdown' },
                fields: { 'System.Description': 'Keep `List&lt;int&gt;` as it is.', 'Microsoft.VSTS.Common.AcceptanceCriteria': '- [ ] a <b>bold</b> claim' },
              },
            },
      );

      expect(await gateway.getContext(PROJECT, 45)).toMatchObject({ description: 'Keep `List<int>` as it is.', acceptanceCriteria: '- [ ] a <b>bold</b> claim' });
    });

    it("reads a Bug's Repro Steps and System Info as text, and its Severity and Priority, from the same call", async () => {
      const { gateway, requests } = gatewayWith((request) =>
        request.url.pathname.endsWith('/comments')
          ? { json: { totalCount: 0, comments: [] } }
          : {
              json: {
                id: 43,
                rev: 2,
                fields: {
                  'System.Title': 'Export fails',
                  'System.WorkItemType': 'Bug',
                  'System.State': 'New',
                  'Microsoft.VSTS.TCM.ReproSteps': '<div>1. Open the orders page</div><div>2. Export &amp; save</div>',
                  'Microsoft.VSTS.TCM.SystemInfo': '<div>Windows 11, <b>Edge</b> 131</div>',
                  'Microsoft.VSTS.Common.Severity': '2 - High',
                  'Microsoft.VSTS.Common.Priority': 1,
                },
              },
            },
      );

      const context = await gateway.getContext(PROJECT, 43);

      expect(context).toMatchObject({
        workItem: { type: 'Bug' },
        reproSteps: '1. Open the orders page\n2. Export & save',
        systemInfo: 'Windows 11, Edge 131',
        severity: '2 - High',
        priority: 1,
      });
      expect(requests).toHaveLength(2);
    });

    it('reads a Severity or Priority of the wrong kind as none', async () => {
      const { gateway } = gatewayWith((request) =>
        request.url.pathname.endsWith('/comments')
          ? { json: { totalCount: 0, comments: [] } }
          : { json: { id: 44, rev: 1, fields: { 'System.WorkItemType': 'Bug', 'Microsoft.VSTS.Common.Severity': 3, 'Microsoft.VSTS.Common.Priority': '2' } } },
      );

      expect(await gateway.getContext(PROJECT, 44)).toMatchObject({ severity: '', priority: null });
    });

    describe('related work items', () => {
      interface Linked {
        id: number;
        rel?: string;
        name?: string;
        fields: Record<string, unknown>;
        multilineFieldsFormat?: Record<string, unknown>;
      }
      /** A work item 42 linked to `linked`, in a process of `types`; any call can be made to fail with a status. */
      function world(linked: Linked[], types: readonly TypeDefinition[], fail: { fields?: number; types?: number; items?: Record<number, number>; omitted?: number[] } = {}) {
        const respond = (request: RecordedRequest, _index: number): CannedResponse => {
          const path = decodeURIComponent(request.url.pathname);
          if (path.endsWith('/comments')) {
            return { json: { totalCount: 0, comments: [] } };
          }
          if (path.endsWith('/wit/fields')) {
            return fail.fields ? { status: fail.fields, json: { message: 'No fields for you' } } : { json: fieldsAnswer() };
          }
          const typeName = /\/wit\/workitemtypes\/(.+)$/.exec(path)?.[1];
          if (typeName !== undefined) {
            const found = typeAnswer(types, typeName);
            return fail.types || !found ? { status: fail.types ?? 404, json: { message: `VS402323: Work item type ${typeName} does not exist.` } } : { json: found };
          }
          if (path.endsWith('/workitemsbatch')) {
            const ids = (request.body as { ids: number[] }).ids;
            return {
              json: {
                value: ids.map((id) => {
                  const item = linked.find((each) => each.id === id);
                  return item && !fail.omitted?.includes(id) ? { id, fields: { 'System.Title': item.fields['System.Title'], 'System.WorkItemType': item.fields['System.WorkItemType'], 'System.State': item.fields['System.State'] } } : null;
                }),
              },
            };
          }
          const id = Number(/\/workitems\/(\d+)$/i.exec(path)?.[1]);
          if (id === 42) {
            return {
              json: {
                id: 42,
                rev: 1,
                fields: { 'System.Title': 'Check references', 'System.WorkItemType': 'User Story', 'System.State': 'Active', 'System.Description': 'Build the checker.' },
                relations: linked.map((each) => ({ rel: each.rel ?? 'System.LinkTypes.Related', url: `https://dev.azure.com/example/_apis/wit/workItems/${each.id}`, attributes: { name: each.name ?? 'Related' } })),
              },
            };
          }
          if (fail.items?.[id]) {
            return { status: fail.items[id], json: { message: `TF401232: Work item ${id} does not exist, or you do not have permissions to read it.` } };
          }
          const item = linked.find((each) => each.id === id)!;
          return { json: { id, rev: 1, fields: item.fields, multilineFieldsFormat: item.multilineFieldsFormat ?? {} } };
        };
        return { ...gatewayWith(respond), respond };
      }
      const sigilRequirement: Linked = {
        id: 564,
        fields: {
          'System.Title': 'ContosoApp 6.3 – Broken-reference checker',
          'System.WorkItemType': 'Requirement',
          'System.State': 'Agreed',
          'System.Description': '<p><b>Broken-reference checker</b> listing objects whose references point at missing files.</p>',
          'Microsoft.VSTS.Common.AcceptanceCriteria': '<pre><code>@req-6.3 Scenario: The broken-reference checker lists missing targets</code></pre>',
          'Custom.RequirementID': '6.3',
          'Custom.IntroducedIn': 'Contoso App Version 1',
        },
        multilineFieldsFormat: { 'System.Description': 'html', 'Microsoft.VSTS.Common.AcceptanceCriteria': 'html' },
      };
      const story: Linked = {
        id: 12,
        rel: 'System.LinkTypes.Dependency-Reverse',
        name: 'Predecessor',
        fields: { 'System.Title': 'Load references', 'System.WorkItemType': 'User Story', 'System.State': 'Closed', 'System.Description': '**Load** them', 'Microsoft.VSTS.Common.AcceptanceCriteria': '' },
        multilineFieldsFormat: { 'System.Description': 'markdown' },
      };

      it("reads a custom requirement and a stock story whole, from their types and the organization's fields, requirements first", async () => {
        const { gateway, requests } = world([story, sigilRequirement], [...PROCESS_TYPES.sigil, ...PROCESS_TYPES.agile]);

        const context = await gateway.getContext(PROJECT, 42);

        expect(context.related).toEqual([
          {
            relation: 'Related',
            id: 564,
            type: 'Requirement',
            state: 'Agreed',
            stateCategory: 'InProgress',
            title: 'ContosoApp 6.3 – Broken-reference checker',
            requirement: true,
            attributes: [
              { name: 'Requirement ID', value: '6.3' },
              { name: 'Introduced In', value: 'Contoso App Version 1' },
            ],
            fields: [
              { name: 'Description', text: 'Broken-reference checker listing objects whose references point at missing files.' },
              { name: 'Acceptance Criteria', text: '@req-6.3 Scenario: The broken-reference checker lists missing targets' },
            ],
          },
          { relation: 'Predecessor', id: 12, type: 'User Story', state: 'Closed', stateCategory: 'Completed', title: 'Load references', requirement: false, attributes: [], fields: [{ name: 'Description', text: '**Load** them' }] },
        ]);
        expect(context).not.toHaveProperty('relatedNotRead');
        expect(context).not.toHaveProperty('relatedWarnings');
        // The fields once, each type once, each item whole with no field list, so that the read says how each field is kept.
        const paths = requests.map((request) => decodeURIComponent(request.url.pathname));
        expect(paths.filter((path) => path.endsWith('/wit/fields'))).toHaveLength(1);
        expect(paths.filter((path) => path.includes('/wit/workitemtypes/')).map((path) => path.split('/').pop()).sort()).toEqual(['Requirement', 'User Story']);
        const itemRead = requests.find((request) => request.url.pathname.endsWith('/workitems/564'))!;
        expect([...itemRead.url.searchParams.keys()]).toEqual(['api-version']);
      });

      it('reads a CMMI Requirement as a requirement by default, with its Impact Assessment, and a custom Spec only once it is named', async () => {
        const cmmi: Linked = { id: 5, fields: { 'System.Title': 'Totals', 'System.WorkItemType': 'Requirement', 'System.State': 'Active', 'System.Description': 'Show totals', 'Microsoft.VSTS.CMMI.ImpactAssessmentHtml': '<p>Billing</p>' } };
        const spec: Linked = { id: 6, fields: { 'System.Title': 'Export format', 'System.WorkItemType': 'Spec', 'System.State': 'Open', 'Custom.Rationale': '<p>Auditors</p>', 'Custom.Clause': '4.2' } };
        const { gateway } = world([spec, cmmi], [...PROCESS_TYPES.cmmi, ...PROCESS_TYPES.custom]);

        const byDefault = await gateway.getContext(PROJECT, 42);
        expect(byDefault.related!.map((each) => [each.id, each.requirement])).toEqual([
          [5, true],
          [6, false],
        ]);
        expect(byDefault.related![0]!.fields).toEqual([
          { name: 'Description', text: 'Show totals' },
          { name: 'Impact Assessment', text: 'Billing' },
        ]);
        expect(byDefault.related![1]).toMatchObject({ stateCategory: 'Proposed', attributes: [{ name: 'Clause', value: '4.2' }], fields: [{ name: 'Rationale', text: 'Auditors' }] });

        const named = await gateway.getContext(PROJECT, 42, { limit: 10, requirementTypes: ['Spec'] });
        expect(named.related!.map((each) => [each.id, each.requirement])).toEqual([
          [6, true],
          [5, false],
        ]);
      });

      it('reads no more than the limit, none with a limit of 0, and leaves out an item in a removed state, saying why of each', async () => {
        const removed: Linked = { id: 7, fields: { 'System.Title': 'Dropped', 'System.WorkItemType': 'User Story', 'System.State': 'Removed', 'System.Description': 'No' } };
        const { gateway, requests } = world([story, removed, sigilRequirement], [...PROCESS_TYPES.sigil, ...PROCESS_TYPES.agile]);

        const one = await gateway.getContext(PROJECT, 42, { limit: 1, requirementTypes: ['*requirement*'] });
        expect(one.related!.map((each) => each.id)).toEqual([564]);
        expect(one.relatedNotRead).toEqual([
          { id: 7, reason: 'removed' },
          { id: 12, reason: 'limit' },
        ]);
        expect(requests.some((request) => request.url.pathname.endsWith('/workitems/7'))).toBe(false);

        requests.length = 0;
        const none = await gateway.getContext(PROJECT, 42, { limit: 0, requirementTypes: ['*requirement*'] });
        expect(none).not.toHaveProperty('related');
        expect(none.links).toHaveLength(3);
        // With nothing to read whole, nothing is asked of the types or the fields.
        expect(requests.map((request) => request.url.pathname).filter((path) => /wit\/(fields|workitemtypes)|workitems\/(7|12|564)$/i.test(path))).toEqual([]);
      });

      it('gives an item that could not be read, or was not returned, its link alone, and does not fail', async () => {
        const { gateway } = world([story, sigilRequirement], [...PROCESS_TYPES.sigil, ...PROCESS_TYPES.agile], { items: { 564: 403 }, omitted: [12] });

        const context = await gateway.getContext(PROJECT, 42);

        expect(context).not.toHaveProperty('related');
        expect(context.relatedNotRead).toEqual([
          { id: 12, reason: 'unreadable', error: 'Work item 12 was not returned: deleted, or not readable by the factory' },
          { id: 564, reason: 'unreadable', error: expect.stringContaining('TF401232') },
        ]);
      });

      it("falls back to the stock fields when the organization's fields cannot be read, and to no state category when a type cannot, with a warning for each", async () => {
        const { gateway } = world([sigilRequirement], PROCESS_TYPES.sigil, { fields: 500, types: 404 });

        const context = await gateway.getContext(PROJECT, 42);

        expect(context.related).toEqual([
          expect.objectContaining({
            id: 564,
            requirement: true,
            stateCategory: '',
            attributes: [],
            fields: [
              { name: 'Description', text: 'Broken-reference checker listing objects whose references point at missing files.' },
              { name: 'Acceptance Criteria', text: '@req-6.3 Scenario: The broken-reference checker lists missing targets' },
            ],
          }),
        ]);
        expect(context.relatedWarnings).toEqual([
          expect.stringContaining('The work item type "Requirement" could not be read'),
          expect.stringContaining("The organization's fields could not be read"),
        ]);
      });

      it('warns of a type read with nothing in it, and of fields read as none', async () => {
        const { gateway } = gatewayWith((request) => {
          const path = request.url.pathname;
          if (path.endsWith('/comments')) {
            return { json: { totalCount: 0, comments: [] } };
          }
          if (path.endsWith('/wit/fields')) {
            return { json: { value: [] } };
          }
          if (path.includes('/wit/workitemtypes/')) {
            return { json: { name: 'Requirement' } };
          }
          if (path.endsWith('/workitemsbatch')) {
            return { json: { value: [{ id: 564, fields: { 'System.WorkItemType': 'Requirement', 'System.State': 'Draft', 'System.Title': 'R' } }] } };
          }
          return path.endsWith('/workitems/564')
            ? { json: { id: 564, fields: { 'System.Description': 'Must' } } }
            : { json: { id: 42, rev: 1, fields: {}, relations: [{ rel: 'System.LinkTypes.Related', url: 'https://dev.azure.com/example/_apis/wit/workItems/564' }] } };
        });

        const context = await gateway.getContext(PROJECT, 42);

        expect(context.related).toEqual([expect.objectContaining({ id: 564, type: 'Requirement', state: 'Draft', title: 'R', fields: [{ name: 'Description', text: 'Must' }] })]);
        expect(context.relatedWarnings).toEqual([expect.stringContaining('was read with no fields or states'), expect.stringContaining("The organization's fields were read as none")]);
      });

      it('lets an error that is not an answer from Azure DevOps through, as for the parent', async () => {
        for (const failing of [/\/wit\/fields$/, /\/wit\/workitemtypes\//, /\/workitems\/564$/]) {
          const ok = world([sigilRequirement], PROCESS_TYPES.sigil);
          const { gateway } = gatewayWith((request, index) => {
            if (failing.test(request.url.pathname)) {
              throw new TypeError('fetch failed');
            }
            return ok.respond(request, index);
          });
          await expect(gateway.getContext(PROJECT, 42), String(failing)).rejects.toThrow(new TypeError('fetch failed'));
        }
      });
    });
  });

  describe('findTriggered', () => {
    it('queries for trigger tags and loads the matching work items', async () => {
      const { gateway, requests } = gatewayWith((request) =>
        request.url.pathname.endsWith('/wit/wiql')
          ? { json: { workItems: [{ id: 42 }, { id: 43 }] } }
          : { json: { value: [rawItem(42, 3, 'factory:plan'), null] } },
      );

      const items = await gateway.findTriggered(PROJECT);

      expect(items).toEqual([
        { project: PROJECT, id: 42, rev: 3, title: 'Item 42', type: 'User Story', tags: ['factory:plan'], description: 'Build it.\nRepo: Contoso Web', reproSteps: '', assignedTo: null },
      ]);
      const wiql = (requests[0]!.body as { query: string }).query;
      for (const tag of ['factory:triage', 'factory:refine', 'factory:plan', 'factory:implement', 'factory:review', 'factory:fix']) {
        expect(wiql).toContain(`[System.Tags] CONTAINS '${tag}'`);
      }
      // An item the factory is working on is left out: by each stage's running tag, and by the one older versions set.
      const running = ['factory:triaging', 'factory:refining', 'factory:planning', 'factory:implementing', 'factory:reviewing', 'factory:fixing', 'factory:addressing', 'factory:testing', 'factory:writing-release-notes', 'factory:running'];
      expect(wiql).toContain(`) AND ${running.map((tag) => `NOT [System.Tags] CONTAINS '${tag}'`).join(' AND ')} ORDER BY [System.ChangedDate] ASC`);
      expect(requests[1]!.body).toEqual({ ids: [42, 43], fields: ['System.Title', 'System.WorkItemType', 'System.Tags', 'System.Description', 'Microsoft.VSTS.TCM.ReproSteps', 'System.AssignedTo'], errorPolicy: 'omit' });
    });

    it('skips the batch call when nothing is tagged', async () => {
      const { gateway, requests } = gatewayWith(() => ({ json: { workItems: [] } }));

      expect(await gateway.findTriggered(PROJECT)).toEqual([]);
      expect(requests).toHaveLength(1);
    });
  });

  describe('findRunning', () => {
    it('queries for every running tag and loads the items with when they last changed', async () => {
      const changed = (id: number, tags: string, date: unknown) => ({ ...rawItem(id, 4, tags), fields: { ...rawItem(id, 4, tags).fields, 'System.ChangedDate': date } });
      const { gateway, requests } = gatewayWith((request) =>
        request.url.pathname.endsWith('/wit/wiql')
          ? { json: { workItems: [{ id: 42 }, { id: 43 }, { id: 44 }] } }
          : { json: { value: [changed(42, 'factory:implementing', '2026-11-25T10:00:00.000Z'), null, changed(44, 'factory:running', 'not a date')] } },
      );

      const items = await gateway.findRunning(PROJECT);

      expect(items).toEqual([
        { project: PROJECT, id: 42, rev: 4, title: 'Item 42', type: 'User Story', tags: ['factory:implementing'], description: 'Build it.\nRepo: Contoso Web', reproSteps: '', assignedTo: null, changedAt: Date.UTC(2026, 10, 25, 10) },
        { project: PROJECT, id: 44, rev: 4, title: 'Item 44', type: 'User Story', tags: ['factory:running'], description: 'Build it.\nRepo: Contoso Web', reproSteps: '', assignedTo: null, changedAt: null },
      ]);
      const running = ['factory:triaging', 'factory:refining', 'factory:planning', 'factory:implementing', 'factory:reviewing', 'factory:fixing', 'factory:addressing', 'factory:testing', 'factory:writing-release-notes', 'factory:running'];
      expect((requests[0]!.body as { query: string }).query).toBe(
        `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND (${running.map((tag) => `[System.Tags] CONTAINS '${tag}'`).join(' OR ')}) ORDER BY [System.ChangedDate] ASC`,
      );
      expect(requests[0]!.url.searchParams.get('$top')).toBe('200');
      expect(requests[1]!.body).toEqual({ ids: [42, 43, 44], fields: ['System.Title', 'System.WorkItemType', 'System.Tags', 'System.Description', 'Microsoft.VSTS.TCM.ReproSteps', 'System.AssignedTo', 'System.ChangedDate'], errorPolicy: 'omit' });
    });

    it('skips the batch call when no item carries a running tag', async () => {
      const { gateway, requests } = gatewayWith(() => ({ json: { workItems: [] } }));

      expect(await gateway.findRunning(PROJECT)).toEqual([]);
      expect(requests).toHaveLength(1);
    });
  });
});
