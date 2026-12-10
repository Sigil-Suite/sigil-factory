// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { fakeAdo, type CannedResponse, type RecordedRequest } from '../ado/testing.js';
import { adoForSuite, closingState, isClosed, textAsHtml } from './azure-devops.js';

const path = (request: RecordedRequest) => decodeURIComponent(request.url.pathname);

/** The suite's calls, answered as Azure DevOps is believed to answer them. Only the calls of its own are new; the rest go through the factory's gateways. */
const ado = (respond: (request: RecordedRequest) => CannedResponse = () => ({ json: {} })) => {
  const fake = fakeAdo(respond);
  return { ...fake, suite: adoForSuite(fake.client, 'https://dev.azure.com/example') };
};

describe('textAsHtml', () => {
  it('writes each line as a div, with what HTML would read as markup escaped, and an empty line kept', () => {
    expect(textAsHtml('Repo: Reference\n\n1 < 2 & <b>')).toBe('<div>Repo: Reference</div><div><br></div><div>1 &lt; 2 &amp; &lt;b&gt;</div>');
  });
});

describe("the suite's Azure DevOps", () => {
  it("reads the names of the project's work item types", async () => {
    const { suite, requests } = ado(() => ({ json: { value: [{ name: 'Bug' }, { name: 'User Story' }, { referenceName: 'odd' }] } }));
    expect(await suite.workItemTypes('Contoso Labs')).toEqual(['Bug', 'User Story']);
    expect(path(requests[0]!)).toBe('/example/Contoso Labs/_apis/wit/workitemtypes');
    expect(requests[0]!.url.searchParams.get('api-version')).toBe('7.1');
    const empty = ado(() => ({ json: {} }));
    expect(await empty.suite.workItemTypes('Contoso Labs')).toEqual([]);
  });

  it('creates a work item of the type given, with its text as HTML and the suite tag, and Repro Steps for a Bug', async () => {
    const { suite, requests } = ado(() => ({ json: { id: 41 } }));
    expect(await suite.createWorkItem('Contoso Labs', 'Product Backlog Item', { kind: 'requirement', title: 'Count the tasks', description: 'Repo: Reference\nAdd it.' }, [])).toBe(41);
    expect(requests[0]!.method).toBe('POST');
    expect(requests[0]!.url.pathname).toBe('/example/Contoso%20Labs/_apis/wit/workitems/$Product%20Backlog%20Item');
    expect(requests[0]!.headers['Content-Type'] ?? requests[0]!.headers['content-type']).toBe('application/json-patch+json');
    expect(requests[0]!.body).toEqual([
      { op: 'add', path: '/fields/System.Title', value: 'Count the tasks' },
      { op: 'add', path: '/fields/System.Description', value: '<div>Repo: Reference</div><div>Add it.</div>' },
      { op: 'add', path: '/fields/System.Tags', value: 'reference-suite' },
    ]);
    await suite.createWorkItem('Contoso Labs', 'Bug', { kind: 'bug', title: 'It breaks', description: 'Repo: Reference', reproSteps: '1. Call it.' }, []);
    expect((requests[1]!.body as unknown[]).at(-1)).toEqual({ op: 'add', path: '/fields/Microsoft.VSTS.TCM.ReproSteps', value: '<div>1. Call it.</div>' });
  });

  it('sets the fields the run was given on the work item it creates, after its own, as they were given', async () => {
    const { suite, requests } = ado(() => ({ json: { id: 42 } }));
    await suite.createWorkItem('Contoso Labs', 'Bug', { kind: 'bug', title: 'It breaks', description: 'Repo: Reference', reproSteps: '1. Call it.' }, [
      { field: 'Custom.Team', value: 'Platform' },
      { field: 'Microsoft.VSTS.Common.Severity', value: '2 - High' },
      { field: 'Custom.Ticket#', value: '4711' },
    ]);
    expect((requests[0]!.body as unknown[]).slice(-3)).toEqual([
      { op: 'add', path: '/fields/Custom.Team', value: 'Platform' },
      { op: 'add', path: '/fields/Microsoft.VSTS.Common.Severity', value: '2 - High' },
      // A name ending in # goes in the body as it is, never into the request's address (bug 755).
      { op: 'add', path: '/fields/Custom.Ticket#', value: '4711' },
    ]);
    expect(requests[0]!.url.href).not.toContain('Ticket');
  });

  it("reads a type's fields in its order, required where Azure DevOps fills in no value", async () => {
    const { suite, requests } = ado(() => ({
      json: {
        fields: [
          { referenceName: 'System.Title', name: 'Title', alwaysRequired: true, defaultValue: null },
          { referenceName: 'Custom.Team', name: 'Team', alwaysRequired: true, defaultValue: null },
          { referenceName: 'Custom.Found', name: 'Found In', alwaysRequired: true, defaultValue: 'Production' },
          { referenceName: 'Custom.Blank', alwaysRequired: true, defaultValue: '' },
          { referenceName: 'Microsoft.VSTS.Common.Severity', name: 'Severity', alwaysRequired: false },
          { name: 'No reference name' },
        ],
      },
    }));
    expect(await suite.typeFields('Contoso Labs', 'Bug')).toEqual([
      { field: 'System.Title', name: 'Title', required: true },
      { field: 'Custom.Team', name: 'Team', required: true },
      { field: 'Custom.Found', name: 'Found In', required: false },
      { field: 'Custom.Blank', name: 'Custom.Blank', required: true },
      { field: 'Microsoft.VSTS.Common.Severity', name: 'Severity', required: false },
    ]);
    expect(path(requests[0]!)).toBe('/example/Contoso Labs/_apis/wit/workitemtypes/Bug');
    expect(await ado(() => ({ json: {} })).suite.typeFields('Contoso Labs', 'Bug')).toEqual([]);
  });

  it("reads and sets the tags through the factory's gateway", async () => {
    const { suite, requests } = ado(() => ({ json: { id: 41, rev: 3, fields: { 'System.Title': 'T', 'System.WorkItemType': 'User Story', 'System.Tags': 'factory:auto; reference-suite' } } }));
    expect(await suite.getWorkItem('Contoso Labs', 41)).toEqual({ rev: 3, tags: ['factory:auto', 'reference-suite'] });
    await suite.setTags('Contoso Labs', 41, 3, ['factory:auto', 'factory:refine']);
    expect(requests[1]!.method).toBe('PATCH');
    expect(requests[1]!.body).toEqual([
      { op: 'test', path: '/rev', value: 3 },
      { op: 'replace', path: '/fields/System.Tags', value: 'factory:auto; factory:refine' },
    ]);
  });

  it("posts a reviewer's comment as an active thread, abandons a pull request and deletes a branch at the commit it is at", async () => {
    const { suite, requests } = ado();
    const location = { project: 'Contoso Labs', repo: 'Reference', pullRequestId: 7 };
    await suite.addReviewComment(location, 'Please add a comment.');
    await suite.abandonPullRequest(location);
    await suite.deleteBranch('Contoso Labs', 'Reference', 'factory/wi-41', 'c'.repeat(40));
    expect(requests.map((request) => `${request.method} ${path(request)}`)).toEqual([
      'POST /example/Contoso Labs/_apis/git/repositories/Reference/pullrequests/7/threads',
      'PATCH /example/Contoso Labs/_apis/git/repositories/Reference/pullrequests/7',
      'POST /example/Contoso Labs/_apis/git/repositories/Reference/refs',
    ]);
    expect(requests[0]!.body).toMatchObject({ comments: [{ content: 'Please add a comment.' }], status: 1 });
    expect(requests[1]!.body).toEqual({ status: 'abandoned' });
    expect(requests[2]!.body).toEqual([{ name: 'refs/heads/factory/wi-41', oldObjectId: 'c'.repeat(40), newObjectId: '0'.repeat(40) }]);
  });

  describe('closing what a run created', () => {
    const STATES: Record<string, { name: string; category: string }[]> = {
      'User Story': [
        { name: 'New', category: 'Proposed' },
        { name: 'Active', category: 'InProgress' },
        { name: 'Resolved', category: 'Resolved' },
        { name: 'Closed', category: 'Completed' },
        { name: 'Removed', category: 'Removed' },
      ],
      Plan: [
        { name: 'Draft', category: 'Proposed' },
        { name: 'Approved', category: 'InProgress' },
        { name: 'Superseded', category: 'Completed' },
      ],
      Task: [
        { name: 'New', category: 'Proposed' },
        { name: 'Closed', category: 'Completed' },
      ],
      Odd: [{ name: 'Open', category: 'Proposed' }],
    };
    /** Work item 41, a story with a Draft Plan (76) and a Task already Closed (77), as Azure DevOps answers for them. */
    const items: Record<number, { type: string; state: string; children?: number[] }> = {
      41: { type: 'User Story', state: 'New', children: [76, 77] },
      76: { type: 'Plan', state: 'Draft' },
      77: { type: 'Task', state: 'Closed' },
      90: { type: 'Odd', state: 'Open' },
    };
    const azureDevOps = () =>
      ado((request) => {
        const at = path(request);
        const states = /\/wit\/workitemtypes\/([^/]+)\/states$/.exec(at);
        if (states) {
          return { json: { count: STATES[states[1]!]!.length, value: STATES[states[1]!] } };
        }
        const read = /\/wit\/workitems\/(\d+)$/.exec(at);
        if (read && request.method === 'GET') {
          const item = items[Number(read[1])]!;
          return {
            json: {
              id: Number(read[1]),
              rev: 3,
              fields: { 'System.WorkItemType': item.type, 'System.State': item.state },
              relations: (item.children ?? []).map((id) => ({ rel: 'System.LinkTypes.Hierarchy-Forward', url: `https://dev.azure.com/example/_apis/wit/workItems/${id}` })),
            },
          };
        }
        return { json: { id: 1 } };
      });

    it('closes the work item and the children the factory gave it, children first, each with a comment, and leaves one already closed', async () => {
      const { suite, requests } = azureDevOps();

      expect(await suite.closeWorkItem('Contoso Labs', 41, 'Closed by the suite.')).toEqual([
        { id: 76, type: 'Plan', state: 'Superseded' },
        { id: 41, type: 'User Story', state: 'Closed' },
      ]);
      const changes = requests.filter((request) => request.method !== 'GET');
      expect(changes.map((request) => `${request.method} ${path(request)}`)).toEqual([
        'POST /example/Contoso Labs/_apis/wit/workItems/76/comments',
        'PATCH /example/Contoso Labs/_apis/wit/workitems/76',
        'POST /example/Contoso Labs/_apis/wit/workItems/41/comments',
        'PATCH /example/Contoso Labs/_apis/wit/workitems/41',
      ]);
      expect(changes[1]!.body).toEqual([{ op: 'add', path: '/fields/System.State', value: 'Superseded' }]);
      expect(changes[3]!.body).toEqual([{ op: 'add', path: '/fields/System.State', value: 'Closed' }]);
      expect((changes[0]!.body as { text: string }).text).toContain('Closed by the suite.');
      // Each type's states are read once.
      expect(requests.filter((request) => path(request).endsWith('/states')).map(path)).toEqual([
        '/example/Contoso Labs/_apis/wit/workitemtypes/Plan/states',
        '/example/Contoso Labs/_apis/wit/workitemtypes/Task/states',
        '/example/Contoso Labs/_apis/wit/workitemtypes/User Story/states',
      ]);
    });

    it('refuses a type with no state in the Completed category, and changes nothing', async () => {
      const { suite, requests } = azureDevOps();

      await expect(suite.closeWorkItem('Contoso Labs', 90, 'Closed by the suite.')).rejects.toThrow('the type Odd has no state in the Completed category');
      expect(requests.filter((request) => request.method !== 'GET')).toEqual([]);
    });

    it("picks a type's first Completed state, and knows a Completed or Removed one as closed", () => {
      expect(closingState(STATES['User Story']!)).toBe('Closed');
      expect(closingState([{ name: 'Done', category: 'Completed' }, { name: 'Closed', category: 'Completed' }])).toBe('Done');
      expect(closingState([{ name: '', category: 'Completed' }])).toBeNull();
      expect(closingState([])).toBeNull();
      expect(isClosed('Closed', STATES['User Story']!)).toBe(true);
      expect(isClosed('Removed', STATES['User Story']!)).toBe(true);
      expect(isClosed('Resolved', STATES['User Story']!)).toBe(false);
      expect(isClosed('Unknown', STATES['User Story']!)).toBe(false);
    });
  });

  it('asks Azure DevOps who the credential is', async () => {
    const { suite } = ado(() => ({ json: { authenticatedUser: { id: 'id-ana', providerDisplayName: 'Ana', descriptor: 'Microsoft.IdentityModel.Claims.ClaimsIdentity;ana', subjectDescriptor: 'aad.x', properties: { Account: { $value: 'ana@example.com' } } } } }));
    expect(await suite.whoAmI()).toMatchObject({ id: 'id-ana', signIn: 'ana@example.com', kind: 'person' });
  });

  it("approves a case's plan by moving its current Plan to Approved, and says there is none where it has no child of the type", async () => {
    const plan = (id: number, state: string) => ({ id, rev: 1, fields: { 'System.WorkItemType': 'Plan', 'System.Title': 'Plan: Count', 'System.State': state, 'System.Description': '1. Count.' } });
    const { suite, requests } = ado((request) => {
      const at = path(request);
      if (at.endsWith('/wit/workitems/41')) {
        return { json: { id: 41, rev: 2, fields: {}, relations: [76, 77].map((id) => ({ rel: 'System.LinkTypes.Hierarchy-Forward', url: `https://dev.azure.com/example/_apis/wit/workItems/${id}` })) } };
      }
      if (at.endsWith('/wit/workitemsbatch')) {
        return { json: { value: [76, 77].map((id) => ({ id, fields: { 'System.WorkItemType': 'Plan' } })) } };
      }
      return { json: request.method === 'PATCH' ? plan(77, 'Approved') : plan(Number(at.split('/').at(-1)), at.endsWith('/76') ? 'Superseded' : 'Draft') };
    });

    expect(await suite.approvePlan('Contoso Labs', 41, 'Plan')).toEqual({ id: 77 });
    const patch = requests.find((request) => request.method === 'PATCH')!;
    expect(path(patch)).toBe('/example/Contoso Labs/_apis/wit/workitems/77');
    expect(patch.body).toEqual([{ op: 'add', path: '/fields/System.State', value: 'Approved' }]);

    const none = ado(() => ({ json: { id: 41, rev: 2, fields: {}, relations: [] } }));
    expect(await none.suite.approvePlan('Contoso Labs', 41, 'Plan')).toBeNull();
    expect(none.requests.filter((request) => request.method === 'PATCH')).toEqual([]);
  });

  /** Azure DevOps for one work item, 41, with children of `type` in `states`, numbered from 76, in a process with `types`. */
  const withPlans = (types: string[], type: string, states: string[]) => {
    const ids = states.map((_, index) => 76 + index);
    return ado((request) => {
      const at = path(request);
      if (at.endsWith('/wit/workitemtypes')) {
        return { json: { value: types.map((name) => ({ name })) } };
      }
      if (at.endsWith('/wit/workitems/41')) {
        return { json: { id: 41, rev: 2, fields: {}, relations: ids.map((id) => ({ rel: 'System.LinkTypes.Hierarchy-Forward', url: `https://dev.azure.com/example/_apis/wit/workItems/${id}` })) } };
      }
      if (at.endsWith('/wit/workitemsbatch')) {
        return { json: { value: ids.map((id) => ({ id, fields: { 'System.WorkItemType': type } })) } };
      }
      const id = Number(at.split('/').at(-1));
      const fields = { 'System.WorkItemType': type, 'System.Title': 'Plan: Count', 'System.State': states[id - 76], 'System.Description': `Plan ${id}.\n\n## Changes\nlib/tasks.js`, 'System.Tags': 'factory:plan-item' };
      return { json: { id, rev: 3, fields, multilineFieldsFormat: { 'System.Description': 'markdown' } } };
    });
  };

  it('reads the current plan of a case from its Plan work item, leaving out one that was superseded', async () => {
    const { suite } = withPlans(['Bug', 'Plan', 'User Story'], 'Plan', ['Superseded', 'Approved']);
    expect(await suite.planItem('Contoso Labs', 41, 'Plan', true)).toEqual({ id: 77, type: 'Plan', text: 'Plan 77.\n\n## Changes\nlib/tasks.js' });
  });

  it("reads the Task the factory fell back to where the process has no Plan type, and nothing where the fallback is off", async () => {
    const { suite } = withPlans(['Bug', 'Task', 'User Story'], 'Task', ['New']);
    expect(await suite.planItem('Contoso Labs', 41, 'Plan', true)).toEqual({ id: 76, type: 'Task', text: 'Plan 76.\n\n## Changes\nlib/tasks.js' });
    expect(await suite.planItem('Contoso Labs', 41, 'Plan', false)).toBeNull();
  });

  it('says there is none where the work item has no plan of its own', async () => {
    const { suite } = withPlans(['Plan', 'User Story'], 'Plan', []);
    expect(await suite.planItem('Contoso Labs', 41, 'Plan', true)).toBeNull();
  });
});
