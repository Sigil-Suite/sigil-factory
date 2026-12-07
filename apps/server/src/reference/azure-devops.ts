// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { AdoClient } from '../ado/client.js';
import { whoIsCalling } from '../ado/identity.js';
import { AdoPullRequests } from '../ado/pull-requests.js';
import { AdoWorkItemGateway } from '../ado/work-items.js';
import { currentPlan, PLAN_STATES, planTarget } from '../stages/plan-items.js';
import type { ClosedWorkItem, SuiteAzureDevOps } from './suite.js';

/**
 * What the reference suite does in Azure DevOps, through the factory's own client and
 * gateways: the tags and the review comment as the factory reads and writes them, and the few
 * calls of its own that a person makes by hand (creating a work item, abandoning a pull
 * request, deleting a branch), made as the live checks make them.
 */

const API = '7.1';

/** The tag every work item the suite creates carries, so that people can find them. */
export const REFERENCE_SUITE_TAG = 'reference-suite';

/** A link from a work item to one of its children. */
const CHILD_LINK = 'System.LinkTypes.Hierarchy-Forward';

/** A state of a work item type, as `GET …/workitemtypes/{type}/states` lists it. */
interface TypeState {
  name?: unknown;
  category?: unknown;
}

/**
 * The state a work item of a type is closed in: the first of its states in the Completed
 * category, as Azure DevOps lists them (Closed for an Agile story or Bug, Done for Scrum and
 * Basic, Superseded for the factory's Plan). Null when it has none.
 */
export function closingState(states: readonly TypeState[]): string | null {
  const found = states.find((state) => state.category === 'Completed' && typeof state.name === 'string' && state.name !== '');
  return found ? (found.name as string) : null;
}

/** Whether a work item in this state, of a type with these states, is already closed or removed. */
export function isClosed(state: string, states: readonly TypeState[]): boolean {
  const category = states.find((each) => each.name === state)?.category;
  return category === 'Completed' || category === 'Removed';
}

/** Plain text as the HTML a rich-text field holds: one `<div>` a line, with what HTML would read as markup escaped. */
export function textAsHtml(text: string): string {
  const escape = (line: string) => line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return text
    .split(/\r?\n/)
    .map((line) => `<div>${line.length > 0 ? escape(line) : '<br>'}</div>`)
    .join('');
}

export function adoForSuite(client: AdoClient, organizationUrl: string): SuiteAzureDevOps {
  const workItems = new AdoWorkItemGateway(client);
  const pullRequests = new AdoPullRequests(client, organizationUrl);
  const repoPath = (repo: string) => `git/repositories/${encodeURIComponent(repo)}`;
  return {
    // The factory's own lookup, which tells the plan stage whether a project has the Plan type.
    workItemTypes: (project) => workItems.workItemTypes(project),
    async typeFields(project, type) {
      const found = await client.get<{ fields?: { referenceName?: unknown; name?: unknown; alwaysRequired?: unknown; defaultValue?: unknown }[] }>(`wit/workitemtypes/${encodeURIComponent(type)}`, {
        project,
        query: { 'api-version': API },
      });
      return (found.fields ?? [])
        .filter((field) => typeof field.referenceName === 'string' && field.referenceName !== '')
        .map((field) => ({
          field: field.referenceName as string,
          name: typeof field.name === 'string' && field.name ? field.name : (field.referenceName as string),
          // Required with no default: Azure DevOps refuses a work item without it. One with a default is filled in.
          required: field.alwaysRequired === true && (field.defaultValue === null || field.defaultValue === undefined || field.defaultValue === ''),
        }));
    },
    async createWorkItem(project, type, item, fields) {
      const created = await client.post<{ id: number }>(`wit/workitems/$${encodeURIComponent(type)}`, {
        project,
        query: { 'api-version': API },
        contentType: 'application/json-patch+json',
        body: [
          { op: 'add', path: '/fields/System.Title', value: item.title },
          { op: 'add', path: '/fields/System.Description', value: textAsHtml(item.description) },
          { op: 'add', path: '/fields/System.Tags', value: REFERENCE_SUITE_TAG },
          ...(item.reproSteps ? [{ op: 'add', path: '/fields/Microsoft.VSTS.TCM.ReproSteps', value: textAsHtml(item.reproSteps) }] : []),
          // The fields the run was given, such as those the organization's process requires, as they were given.
          ...fields.map((each) => ({ op: 'add', path: `/fields/${each.field}`, value: each.value })),
        ],
      });
      return created.id;
    },
    async getWorkItem(project, id) {
      const item = await workItems.getWorkItem(project, id);
      return { rev: item.rev, tags: item.tags };
    },
    async setTags(project, id, rev, tags) {
      await workItems.setTags(project, id, rev, tags);
    },
    async addReviewComment(location, text) {
      await pullRequests.addThread(location, { content: text, status: 'active' });
    },
    async abandonPullRequest({ project, repo, pullRequestId }) {
      await client.patch<unknown>(`${repoPath(repo)}/pullrequests/${pullRequestId}`, { project, query: { 'api-version': API }, body: { status: 'abandoned' } });
    },
    async closeWorkItem(project, id, note) {
      const statesOf = new Map<string, TypeState[]>();
      const states = async (type: string) => {
        let known = statesOf.get(type);
        if (!known) {
          known = (await client.get<{ value?: TypeState[] }>(`wit/workitemtypes/${encodeURIComponent(type)}/states`, { project, query: { 'api-version': API } })).value ?? [];
          statesOf.set(type, known);
        }
        return known;
      };
      const read = (wanted: number) =>
        client.get<{ fields?: Record<string, unknown>; relations?: { rel?: string; url?: string }[] }>(`wit/workitems/${wanted}`, {
          project,
          query: { $expand: 'relations', 'api-version': API },
        });
      const closed: ClosedWorkItem[] = [];
      const close = async (wanted: number, item: Awaited<ReturnType<typeof read>>) => {
        const type = String(item.fields?.['System.WorkItemType'] ?? '');
        const listed = await states(type);
        if (isClosed(String(item.fields?.['System.State'] ?? ''), listed)) {
          return;
        }
        const state = closingState(listed);
        if (!state) {
          throw new Error(`the type ${type} has no state in the Completed category`);
        }
        await workItems.addComment(project, wanted, note);
        await client.patch<unknown>(`wit/workitems/${wanted}`, {
          project,
          query: { 'api-version': API },
          contentType: 'application/json-patch+json',
          body: [{ op: 'add', path: '/fields/System.State', value: state }],
        });
        closed.push({ id: wanted, type, state });
      };
      const item = await read(id);
      // Its children first: the plan and the Tasks the factory made for it, which are the run's as much as the item is.
      const children = (item.relations ?? []).filter((relation) => relation.rel === CHILD_LINK).map((relation) => Number(/\/(\d+)$/.exec(relation.url ?? '')?.[1]));
      for (const child of children.filter((each) => Number.isInteger(each))) {
        await close(child, await read(child));
      }
      await close(id, item);
      return closed;
    },
    async deleteBranch(project, repo, branch, commit) {
      await client.post<unknown>(`${repoPath(repo)}/refs`, {
        project,
        query: { 'api-version': API },
        body: [{ name: `refs/heads/${branch}`, oldObjectId: commit, newObjectId: '0'.repeat(40) }],
      });
    },
    whoAmI: () => whoIsCalling(client),
    async approvePlan(project, workItemId, type) {
      const plan = currentPlan(await workItems.childrenOfType(project, workItemId, type), { kind: 'type', type });
      if (!plan) {
        return null;
      }
      await workItems.setState(project, plan.id, PLAN_STATES.approved);
      return { id: plan.id };
    },
    async planItem(project, workItemId, wanted, fallback) {
      const target = planTarget(await workItems.workItemTypes(project), wanted, fallback);
      if (target.kind === 'refused') {
        return null;
      }
      const plan = currentPlan(await workItems.childrenOfType(project, workItemId, target.type), target);
      return plan ? { id: plan.id, type: plan.type, text: plan.description } : null;
    },
  };
}
