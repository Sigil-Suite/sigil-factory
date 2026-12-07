// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { AuditEntry } from '../db/audit.js';
import type { Logger } from '../logger.js';
import type { PlanItemGateway, PullRequestGateway, StoryTextGateway, TaskCreator, WorkItemGateway, WorkItemStateGateway } from './ports.js';

/** The name the factory's own actions are recorded under in the audit log. */
export const FACTORY_ACTOR = 'factory';

/** What one call is recorded as, or null for a call that changed nothing. */
type Description = Omit<AuditEntry, 'actor'> | null;

/** The names of the methods of `P` that return a promise. */
type AsyncMethodsOf<P> = { [K in keyof P]-?: P[K] extends (...args: never[]) => Promise<unknown> ? K : never }[keyof P];

/**
 * How each recorded method of the port `P` is described, keyed by the method's name and
 * given its own arguments and result. A key that is not a method of the port is a type
 * error, so a method that is renamed cannot silently lose its audit entry.
 */
export type Describers<P> = {
  [K in AsyncMethodsOf<P>]?: P[K] extends (...args: infer A) => Promise<infer R> ? (args: A, result: R) => Description : never;
};

/**
 * Wraps an object so that the methods `describe` names leave an audit entry each time they
 * succeed. Everything else passes straight through. Writing the entry never changes the
 * outcome of the call: if it cannot be written, that is logged and the call still returns.
 * `describe` is checked against the port `P`; the object may have more, or leave out an
 * optional part of it, such as a fake without `createChildTask`.
 */
export function recordingCalls<T extends object, P>(target: T, describe: Describers<P>, record: (entry: AuditEntry) => Promise<void>, logger: Logger): T {
  const describers = new Map<string | symbol, (args: unknown[], result: unknown) => Description>(
    Object.entries(describe).map(([name, describer]) => [name, describer as (args: unknown[], result: unknown) => Description]),
  );
  return new Proxy(target, {
    get(object, property, receiver) {
      const value = Reflect.get(object, property, receiver) as unknown;
      const describer = describers.get(property);
      if (typeof value !== 'function') {
        return value;
      }
      if (!describer) {
        return (value as (...args: unknown[]) => unknown).bind(object);
      }
      return async (...args: unknown[]) => {
        const result = await (value as (...inner: unknown[]) => Promise<unknown>).apply(object, args);
        const entry = describer(args, result);
        if (entry) {
          await record({ actor: FACTORY_ACTOR, ...entry }).catch((error: unknown) => logger.warn({ err: error, action: entry.action }, 'could not write the audit entry'));
        }
        return result;
      };
    },
  });
}

const workItem = (project: string, id: number) => `${project}#${id}`;
const pullRequest = (location: { project: string; repo: string }, id: number) => `${location.project}/${location.repo}!${id}`;

/** Every change the factory makes to a work item: its tags, its comments, the child Tasks a plan creates, the work item it writes the plan into, the State and owner it sets, and a story's text it writes from a proposal. */
export const WORK_ITEM_CHANGES = {
  setTags: ([project, id, , tags]) => ({
    action: 'factory.tags',
    target: workItem(project, id),
    // Only the factory's own tags are worth keeping; the rest are the team's.
    detail: { tags: tags.filter((tag) => tag.toLowerCase().startsWith('factory:')) },
  }),
  createChildTask: ([project, parentId, title], created) => ({ action: 'factory.task', target: workItem(project, created), detail: { parent: parentId, title } }),
  addComment: ([project, id, markdown]) => ({ action: 'factory.comment', target: workItem(project, id), detail: { characters: markdown.length } }),
  createChild: ([project, parentId, item], created) => ({ action: 'factory.plan', target: workItem(project, created.id), detail: { did: 'created', parent: parentId, type: item.type, rev: created.rev, characters: item.markdown.length, ...(item.assignedTo ? { owner: item.assignedTo.signIn } : {}) } }),
  setDescription: ([project, id, markdown], written) => ({ action: 'factory.plan', target: workItem(project, id), detail: { did: 'revised', rev: written.rev, characters: markdown.length } }),
  setState: ([project, id, state], moved) => ({ action: 'factory.plan', target: workItem(project, id), detail: { did: 'state', state, rev: moved.rev } }),
  // A State the factory set on a work item of any type, as Azure DevOps gave it back; a refused one changed nothing and leaves no entry.
  setWorkItemState: ([project, id], moved) => ({ action: 'factory.state', target: workItem(project, id), detail: { state: moved.state, type: moved.type, rev: moved.rev } }),
  // The owner the factory set: who was asked for, by sign-in name, or null for nobody.
  setAssignedTo: ([project, id, person], set) => ({ action: 'factory.owner', target: workItem(project, id), detail: { owner: person?.signIn ?? null, type: set.type, rev: set.rev } }),
  // A story's text written from a proposal of a Feature run's refine: which fields, and how long each is; one refused for its revision changed nothing and leaves no entry.
  setStoryText: ([project, id, , text], written) => ({
    action: 'factory.story-text',
    target: workItem(project, id),
    detail: { rev: written.rev, ...(text.description !== null ? { description: text.description.length } : {}), ...(text.acceptanceCriteria !== null ? { acceptanceCriteria: text.acceptanceCriteria.length } : {}) },
  }),
} satisfies Describers<WorkItemGateway & TaskCreator & PlanItemGateway & WorkItemStateGateway & StoryTextGateway>;

/** Records every change the factory makes to a work item: its tags, its comments, its child Tasks, the plan's work item, its State and owner, and a story's text. */
export function auditedWorkItems<T extends WorkItemGateway & Partial<TaskCreator> & Partial<PlanItemGateway> & Partial<WorkItemStateGateway> & Partial<StoryTextGateway>>(gateway: T, record: (entry: AuditEntry) => Promise<void>, logger: Logger): T {
  return recordingCalls<T, WorkItemGateway & TaskCreator & PlanItemGateway & WorkItemStateGateway & StoryTextGateway>(gateway, WORK_ITEM_CHANGES, record, logger);
}

/** The pull requests the factory opens, the label it puts on them, the comments it posts on them, and the threads whose status it sets. */
export const PULL_REQUEST_CHANGES = {
  // Finding the pull request that is already open changes nothing.
  ensureOpen: ([draft], opened) =>
    opened.created
      ? {
          action: 'factory.pull-request',
          target: pullRequest(draft, opened.id),
          detail: {
            branch: draft.sourceBranch,
            workItemId: draft.workItemId,
            reviewer: opened.reviewer === 'added' ? `${draft.reviewer?.name} (${draft.reviewer?.required ? 'required' : 'optional'})` : undefined,
            // Only a link Azure DevOps did not make is worth a word: the factory added it, or it is missing.
            workItemLink: opened.workItemLink === 'added' || opened.workItemLink === 'failed' ? opened.workItemLink : undefined,
          },
        }
      : null,
  complete: ([where, completion]) => ({
    action: 'factory.pull-request-complete',
    target: pullRequest(where, where.pullRequestId),
    detail: { commit: completion.sourceCommit, transitionWorkItems: completion.transitionWorkItems, deleteSourceBranch: completion.deleteSourceBranch },
  }),
  publish: ([where]) => ({ action: 'factory.pull-request-publish', target: pullRequest(where, where.pullRequestId), detail: {} }),
  updateDescription: ([where, description]) => ({ action: 'factory.pull-request-description', target: pullRequest(where, where.pullRequestId), detail: { characters: description.length } }),
  addLabel: ([where, name]) => ({ action: 'factory.pull-request-label', target: pullRequest(where, where.pullRequestId), detail: { label: name } }),
  addThread: ([where, said]) => ({ action: 'factory.pull-request-comment', target: pullRequest(where, where.pullRequestId), detail: { file: said.filePath, line: said.line } }),
  replyToThread: ([where, reply]) => ({ action: 'factory.pull-request-comment', target: pullRequest(where, where.pullRequestId), detail: { thread: reply.threadId } }),
  setThreadStatus: ([where, threadId, status]) => ({ action: 'factory.pull-request-thread', target: pullRequest(where, where.pullRequestId), detail: { thread: threadId, status } }),
} satisfies Describers<PullRequestGateway>;

/** Records the pull requests the factory opens, publishes and completes, the descriptions it writes again, the label it puts on them, the comments it posts on them, and the threads whose status it sets. */
export function auditedPullRequests<T extends PullRequestGateway>(gateway: T, record: (entry: AuditEntry) => Promise<void>, logger: Logger): T {
  return recordingCalls<T, PullRequestGateway>(gateway, PULL_REQUEST_CHANGES, record, logger);
}

/** What `auditedJobs` needs to see of a job that is being queued, and of the job that was. */
interface QueuedJob {
  project: string;
  workItemId: number;
  stage: string;
  automatic?: boolean | null;
  triggeredBy?: string;
}

/** The part of the job queue `auditedJobs` records. */
interface JobQueue {
  create(input: QueuedJob): Promise<{ id: string }>;
}

/**
 * The jobs the factory queues by itself: an automatic review, an address job after a "Waiting
 * for author" vote, with whose vote it was, and a fix of a pull request found in conflict.
 */
export const QUEUED_JOBS = {
  create: ([queued], created) => {
    if (!queued.automatic) {
      return null;
    }
    const target = workItem(queued.project, queued.workItemId);
    if (queued.stage === 'address') {
      return { action: 'factory.auto-address', target, detail: { job: created.id, stage: queued.stage, vote: queued.triggeredBy } };
    }
    if (queued.stage === 'fix') {
      return { action: 'factory.auto-fix', target, detail: { job: created.id, stage: queued.stage } };
    }
    return { action: 'factory.auto-review', target, detail: { job: created.id, stage: queued.stage } };
  },
} satisfies Describers<JobQueue>;

/**
 * Records the jobs the factory queues by itself: an automatic review, an address job after a
 * "Waiting for author" vote, with whose vote it was, and a fix of a conflicted pull request. A
 * job a person started is recorded where they started it, not here.
 */
export function auditedJobs<T extends JobQueue>(jobs: T, record: (entry: AuditEntry) => Promise<void>, logger: Logger): T {
  return recordingCalls<T, JobQueue>(jobs, QUEUED_JOBS, record, logger);
}

/** The part of the workspace manager `auditedPushes` records. */
interface Pushes {
  push(target: { project: string; repo: string; jobId: string }, branch: string, signal?: AbortSignal): Promise<void>;
  ensureBranch(target: { project: string; repo: string; jobId: string }, branch: string, signal?: AbortSignal): Promise<{ created: false } | { created: true; from: string; commit: string }>;
}

/**
 * Every branch the factory pushes: a job's own, and a Feature branch it created from the
 * default branch (`from`). The second names the job as `forJob`, not as `job`: the job pushed
 * none of its own work, and is not taken for one that wrote a change (`changeHistory`).
 */
export const PUSHES = {
  push: ([to, branch]) => ({ action: 'factory.push', target: `${to.project}/${to.repo}`, detail: { branch, job: to.jobId } }),
  ensureBranch: ([to, branch], made) => (made.created ? { action: 'factory.push', target: `${to.project}/${to.repo}`, detail: { branch, from: made.from, commit: made.commit, forJob: to.jobId } } : null),
} satisfies Describers<Pushes>;

/** Records every branch the factory pushes. */
export function auditedPushes<T extends Pushes>(workspaces: T, record: (entry: AuditEntry) => Promise<void>, logger: Logger): T {
  return recordingCalls<T, Pushes>(workspaces, PUSHES, record, logger);
}

/** The part of the workspace manager `auditedBranchDeletes` records. */
interface BranchDeletes {
  deleteBranch(project: string, repo: string, branch: string, commit: string, signal?: AbortSignal): Promise<boolean>;
}

/** A branch the factory deleted from the remote: a Feature branch, once its pull request into the default branch was completed. One it left is not recorded. */
export const BRANCH_DELETES = {
  deleteBranch: ([project, repo, branch, commit], deleted) => (deleted ? { action: 'factory.branch-delete', target: `${project}/${repo}`, detail: { branch, commit } } : null),
} satisfies Describers<BranchDeletes>;

/** Records every branch the factory deletes. */
export function auditedBranchDeletes<T extends BranchDeletes>(workspaces: T, record: (entry: AuditEntry) => Promise<void>, logger: Logger): T {
  return recordingCalls<T, BranchDeletes>(workspaces, BRANCH_DELETES, record, logger);
}
