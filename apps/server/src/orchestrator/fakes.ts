// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { ALL_TYPES, fieldsAnswer, stateRefusal, statesTaken, typeAnswer } from '../ado/process-shapes.js';
import { typeStatesOf } from '../ado/type-states.js';
import { chooseRelated, DEFAULT_RELATED, fieldInfoOf, relatedContent, typeInfoOf } from '../ado/related-items.js';
import { repoPath } from '../discovery/rules.js';
import { discoveredWorkItem, refLookups, textOf, titleHasAnyWord } from '../discovery/shapes.js';
import { markFactoryComment } from '../stages/feedback.js';
import { stepCommand } from '../ado/step-command.js';
import {
  RevisionConflictError,
  type AccessGateway,
  type AccessIdentity,
  type WritePermission,
  type WriteScopeAnswer,
  type WriteScopes,
  type PermissionSearch,
  type BuildGateway,
  type CodeSearchAnswer,
  type DiscoveredComments,
  type DiscoveredFile,
  type DiscoveredFolder,
  type DiscoveredPullRequest,
  type DiscoveredPullRequestDetail,
  type DiscoveredRepo,
  type DiscoveredRun,
  type DiscoveredRunDetail,
  type DiscoveredWikiPage,
  type DiscoveredWorkItem,
  type DiscoveryGateway,
  type PullRequestStatusFilter,
  type WikiSearchAnswer,
  type NoRef,
  type ReadAt,
  type ResolvedRef,
  type WorkItemSearchAnswer,
  type FailedSteps,
  type ChildWorkItemSource,
  type NewPlanItem,
  type PlanItem,
  type PlanItemChange,
  type PlanItemGateway,
  type RelatedOptions,
  type RelatedWorkItem,
  type RunningTagSource,
  type RunningWorkItem,
  type StateAndOwner,
  type StoryText,
  type StoryTextGateway,
  type NewPullRequest,
  type OpenPullRequest,
  type OpenReviewThread,
  type PullRequestCompletion,
  type PullRequestGateway,
  type PullRequestLocation,
  type PullRequestRef,
  type PullRequestReviewer,
  type MergeStatus,
  type PullRequestState,
  type ReviewThread,
  type TagAdder,
  type ThreadReply,
  type ThreadStatus,
  type TriggerSource,
  type WorkItemContext,
  type WorkItemFamily,
  type WorkItemText,
  type WorkItemGateway,
  type WorkItemLinkOutcome,
  type WorkItemPerson,
  type WorkItemSnapshot,
  type WorkItemStateGateway,
  type WorkItemTypeState,
  type WorkItemWithState,
} from './ports.js';
import { isRunningTag, stageFromTag } from './tags.js';

/** A person as a work item's history names them: their sign-in name, an ID made from it, and the descriptor of a person. */
export const fakePerson = (name: string): TagAdder => ({ id: `id-${name}`, name, displayName: name, kind: 'person' });

/** An error as the Azure DevOps client throws one for a refused request: it carries the HTTP status. */
const httpError = (status: number, message: string, typeKey: string | null = null) => Object.assign(new Error(message), { status, typeKey });

/** A thread as the fake pull request holds it: every comment with its number and the comment it answers. */
export interface FakeReviewThread {
  id: number;
  status: ThreadStatus;
  filePath?: string;
  line?: number;
  comments: { id: number; parentCommentId: number; author: string; text: string }[];
}

/**
 * In-memory stand-in for one open pull request in Azure DevOps, with its comment threads.
 * It holds what the factory posts, so a test can read back where a reply landed and what
 * status a thread has, and a later job is given the threads as an earlier one left them.
 */
export class FakePullRequestGateway implements PullRequestGateway {
  readonly threads: FakeReviewThread[] = [];
  /** Threads in which a reply is refused, and threads whose status cannot be set. */
  readonly failRepliesIn = new Set<number>();
  readonly failStatusOf = new Set<number>();
  /** When set, starting a thread is refused. */
  failNewThreads = false;
  /** The labels put on the pull request, and whether adding one is refused. */
  readonly labels: string[] = [];
  failLabels = false;
  /** Whether the pull request is still open, as `getState` gives it, and how its reviewers have voted. */
  status: PullRequestState['status'] = 'active';
  /** Who completed or abandoned it, and when; read only once `status` is not active. */
  closedBy: NonNullable<PullRequestState['closed']> | null = null;
  readonly reviewers: PullRequestReviewer[] = [];
  /** When set, reading the pull request by its number fails as on a server error (500). */
  unreadable = false;
  /** When set, the pull request does not exist any more: reading it by its number answers 404. */
  missing = false;
  /** The pull requests `getState` was asked for, in order. */
  readonly stateReads: number[] = [];
  /**
   * What Azure DevOps last made of merging the pull request, as `getState` gives it. A pull
   * request starts `queued`, as one does while the service has not yet worked the merge out.
   */
  mergeStatus: MergeStatus = 'queued';
  /** The head of the branch when the merge was last tried; null until it has been. */
  sourceCommit: string | null = null;
  /** The head of the target branch when the merge was last tried, and the merge commit made then; null until there is one. */
  targetCommit: string | null = null;
  mergeCommit: string | null = null;
  /** The heads of the repo's branches, by name, as `branchHead` reads them; a branch not here is one the repo does not have. */
  readonly branchHeads = new Map<string, string>();
  /** How many times the merge was restarted, and whether a restart is refused, as on a server error (500). */
  restarts = 0;
  failRestart = false;
  /** How many reads after a restart give `queued`, before the merge is worked out. */
  queuedReadsAfterRestart = 0;
  private queuedReads = 0;
  /** What the next restart works out, once the target branch moved: the files it conflicts in, none when it merges. */
  private onRestart: string[] | null = null;
  /** The files the pull request conflicts in, listed by `listConflicts` while `mergeStatus` is `conflicts`. */
  conflicts: string[] = [];
  /** When set, reading the conflicts list fails as on a server error (500). */
  unreadableConflicts = false;
  /** Null for a branch with no open pull request. */
  open: OpenPullRequest | null = { id: 7, url: 'https://dev.azure.com/example/Contoso%20Labs/_git/Contoso%20Web/pullrequest/7', created: false, targetBranch: 'main' };
  /** Whether the pull request the factory created was a draft; null while it has created none. */
  openedAsDraft: boolean | null = null;
  /** Whether the pull request is a draft now, as `getState` gives it: as it was opened, until it is published. A draft cannot be completed. */
  isDraft = false;
  /** How many times the factory published the pull request. */
  publications = 0;
  /** The pull requests each work item has a Pull Request link to, by work item. */
  readonly linkedTo = new Map<number, number[]>();
  /** What the factory completed the pull request with, each time it did. */
  readonly completions: PullRequestCompletion[] = [];
  /** When set, completing the pull request is refused, as when a policy of the branch it targets is not met. */
  refusesCompletion = false;
  /** A push to the pull request's branch that Azure DevOps has not taken into it yet (`sourcePushed`): the branch's new head. */
  private pushedHead: string | null = null;
  /** When set, Azure DevOps creates the next pull request without its link to the work item, as it once did (pull request 224 in Contoso Web). */
  dropsLinks = false;
  /** When set, a Pull Request link written to a work item is refused. */
  refusesLinks = false;
  private nextThreadId = 1;

  /** A thread as a reviewer starts one: active, with one comment. */
  addReviewerThread(thread: { author: string; text: string; filePath?: string; line?: number }): FakeReviewThread {
    return this.start(thread.author, thread.text, 'active', thread.filePath, thread.line);
  }

  async findOpen(): Promise<OpenPullRequest | null> {
    return this.open;
  }

  async ensureOpen(request: NewPullRequest): Promise<PullRequestRef> {
    const created = this.open === null;
    if (created) {
      this.openedAsDraft = request.draft;
      this.isDraft = request.draft;
      this.description = request.description;
    }
    // As in Azure DevOps, a pull request created here merges into the branch asked for.
    this.open ??= { id: 7, url: 'https://dev.azure.com/example/Contoso%20Labs/_git/Contoso%20Web/pullrequest/7', created: false, targetBranch: request.targetBranch };
    // As the real gateway answers: a reviewer is added, and the link to the work item checked, only for a pull request that is created here.
    return {
      id: this.open.id,
      url: this.open.url,
      created,
      ...(created && request.reviewer ? { reviewer: 'added' as const } : {}),
      ...(created ? { workItemLink: this.link(request.workItemId, this.open.id) } : {}),
    };
  }

  /** The link Azure DevOps makes from the work item to the pull request it creates, and the gateway's check of it. */
  private link(workItemId: number, pullRequestId: number): WorkItemLinkOutcome {
    const dropped = this.dropsLinks;
    // As in Azure DevOps, the link was dropped for the one pull request, not for every one after it.
    this.dropsLinks = false;
    if (!dropped) {
      this.linkedTo.set(workItemId, [...(this.linkedTo.get(workItemId) ?? []), pullRequestId]);
      return 'linked';
    }
    if (this.refusesLinks) {
      return 'failed';
    }
    this.linkedTo.set(workItemId, [...(this.linkedTo.get(workItemId) ?? []), pullRequestId]);
    return 'added';
  }

  async addLabel(_location: PullRequestLocation, name: string): Promise<void> {
    if (this.failLabels) {
      throw new Error('Azure DevOps refused the label');
    }
    this.labels.push(name);
  }

  async getState(location: PullRequestLocation): Promise<PullRequestState> {
    this.stateReads.push(location.pullRequestId);
    if (this.missing) {
      throw httpError(404, `TF401180: The requested pull request was not found.`);
    }
    if (this.unreadable) {
      throw httpError(500, `Pull request ${location.pullRequestId} could not be read`);
    }
    if (this.queuedReads > 0) {
      this.queuedReads -= 1;
      return { ...this.read(), mergeStatus: 'queued' };
    }
    return this.read();
  }

  private read(): PullRequestState {
    return {
      status: this.status,
      reviewers: this.reviewers.map((reviewer) => ({ ...reviewer })),
      mergeStatus: this.mergeStatus,
      sourceCommit: this.sourceCommit,
      targetCommit: this.targetCommit,
      mergeCommit: this.mergeCommit,
      isDraft: this.isDraft,
      targetBranch: this.open?.targetBranch ?? 'main',
      closed: this.status === 'active' ? null : this.closedBy,
    };
  }

  /**
   * Completes the pull request, at once: it then reads as completed, by whoever `closedBy`
   * names. What Azure DevOps does to the linked work items is not modelled, since the factory
   * always completes with their transition off: no work item moves here.
   *
   * As Azure DevOps was seen to (bug 793): a completion at a commit other than `sourceCommit` is
   * refused (409, TF401192); and one at `sourceCommit` while a push it has not taken in waits
   * (`sourcePushed`) is answered `active` and never done, as the app had it. With a personal
   * access token it was refused instead.
   */
  async complete(location: PullRequestLocation, completion: PullRequestCompletion): Promise<PullRequestState> {
    if (this.missing) {
      throw httpError(404, `TF401180: The requested pull request was not found.`);
    }
    if (this.refusesCompletion) {
      throw httpError(409, `Pull request ${location.pullRequestId} could not be completed`);
    }
    if (this.isDraft) {
      throw httpError(400, `Pull request ${location.pullRequestId} is a draft, and a draft cannot be completed`);
    }
    if (this.sourceCommit !== null && completion.sourceCommit !== this.sourceCommit) {
      throw httpError(409, 'TF401192: The source branch has been modified since the last merge attempt.');
    }
    if (this.pushedHead !== null) {
      return this.read();
    }
    this.completions.push({ ...completion });
    this.status = 'completed';
    return this.read();
  }

  /** The description the pull request was given when it was created here, and each time it was written again. */
  description: string | null = null;

  /** Writes the pull request's description again. */
  async updateDescription(_location: PullRequestLocation, description: string): Promise<void> {
    if (this.missing) {
      throw httpError(404, `TF401180: The requested pull request was not found.`);
    }
    this.description = description;
  }

  /** Publishes the pull request: it is no longer a draft. */
  async publish(_location: PullRequestLocation): Promise<void> {
    if (this.missing) {
      throw httpError(404, `TF401180: The requested pull request was not found.`);
    }
    this.publications += 1;
    this.isDraft = false;
  }

  /**
   * A push moves the pull request's branch to `head`, and Azure DevOps has not taken it into the
   * pull request yet: it still reads the commit before, until the merge is worked out again
   * (`mergesCleanly`, `conflictIn`) with the branch at `head` (bug 793).
   */
  sourcePushed(head: string): void {
    this.pushedHead = head;
  }

  /** The branch it targets moved, and Azure DevOps found that the pull request now conflicts in these files, with its branch at `sourceCommit`. */
  conflictIn(files: string[], sourceCommit = 'source-1'): void {
    this.pushedHead = null;
    this.mergeStatus = 'conflicts';
    this.conflicts = [...files];
    this.sourceCommit = sourceCommit;
    this.targetCommit = this.branchHeads.get(this.targetBranch) ?? this.targetCommit;
  }

  /** Azure DevOps found that the pull request merges, with its branch at `sourceCommit`, and made the merge commit `merge-<sourceCommit>`. */
  mergesCleanly(sourceCommit = 'source-2'): void {
    this.pushedHead = null;
    this.mergeStatus = 'succeeded';
    this.conflicts = [];
    this.sourceCommit = sourceCommit;
    this.targetCommit = this.branchHeads.get(this.targetBranch) ?? this.targetCommit;
    this.mergeCommit = `merge-${sourceCommit}`;
  }

  /**
   * The branch the pull request targets moves to `head`, and Azure DevOps does not work the merge
   * out again: its merge status stays as it was until the merge is restarted, which then finds
   * conflicts in `conflicts`, or, with none, that it merges (bug 754).
   */
  targetMoves(head: string, conflicts: string[] = []): void {
    this.branchHeads.set(this.targetBranch, head);
    this.onRestart = [...conflicts];
  }

  private get targetBranch(): string {
    return this.open?.targetBranch ?? 'main';
  }

  /** Works the merge out again at once, with the target branch at its head; reads give `queued` first, `queuedReadsAfterRestart` times. */
  async restartMerge(location: PullRequestLocation): Promise<void> {
    if (this.missing) {
      throw httpError(404, `TF401180: The requested pull request was not found.`);
    }
    if (this.failRestart) {
      throw httpError(500, `The merge of pull request ${location.pullRequestId} could not be restarted`);
    }
    this.restarts += 1;
    const files = this.onRestart ?? (this.mergeStatus === 'conflicts' ? this.conflicts : []);
    this.onRestart = null;
    this.mergeStatus = files.length > 0 ? 'conflicts' : 'succeeded';
    this.conflicts = [...files];
    this.targetCommit = this.branchHeads.get(this.targetBranch) ?? this.targetCommit;
    this.mergeCommit = files.length > 0 ? this.mergeCommit : `merge-restart-${this.restarts}`;
    this.queuedReads = this.queuedReadsAfterRestart;
  }

  async branchHead(location: { branch: string }): Promise<string | null> {
    return this.branchHeads.get(location.branch) ?? null;
  }

  async listConflicts(): Promise<string[]> {
    if (this.unreadableConflicts) {
      throw httpError(500, 'The conflicts of the pull request could not be read');
    }
    return this.mergeStatus === 'conflicts' ? [...new Set(this.conflicts)] : [];
  }

  /** A reviewer's vote, as cast in Azure DevOps: -5 is "Waiting for author", 0 takes a vote back. */
  vote(reviewer: { id: string; name?: string; uniqueName?: string }, vote: number): void {
    const known = this.reviewers.find((entry) => entry.id === reviewer.id);
    if (known) {
      known.vote = vote;
    } else {
      this.reviewers.push({ id: reviewer.id, name: reviewer.name ?? reviewer.id, uniqueName: reviewer.uniqueName ?? `${reviewer.id}@example.com`, vote });
    }
  }

  async addThread(_location: PullRequestLocation, thread: ReviewThread): Promise<void> {
    if (this.failNewThreads) {
      throw new Error('Azure DevOps refused the thread');
    }
    this.start('Sigil Factory', thread.content, thread.status ?? 'active', thread.filePath, thread.line);
  }

  async replyToThread(_location: PullRequestLocation, reply: ThreadReply): Promise<void> {
    const thread = this.require(reply.threadId);
    const parentCommentId = reply.parentCommentId ?? 1;
    if (this.failRepliesIn.has(thread.id) || !thread.comments.some((comment) => comment.id === parentCommentId)) {
      throw new Error(`Azure DevOps refused the reply in thread ${thread.id}`);
    }
    thread.comments.push({ id: thread.comments.length + 1, parentCommentId, author: 'Sigil Factory', text: reply.content });
  }

  async setThreadStatus(_location: PullRequestLocation, threadId: number, status: ThreadStatus): Promise<void> {
    const thread = this.require(threadId);
    if (this.failStatusOf.has(thread.id)) {
      throw new Error(`Azure DevOps refused the status of thread ${thread.id}`);
    }
    thread.status = status;
  }

  async listOpenThreads(): Promise<OpenReviewThread[]> {
    return this.threads
      .filter((thread) => thread.status === 'active')
      .map((thread) => ({
        id: thread.id,
        ...(thread.filePath ? { filePath: thread.filePath } : {}),
        ...(thread.line ? { line: thread.line } : {}),
        firstCommentId: thread.comments[0]!.id,
        comments: thread.comments.map((comment) => ({ author: comment.author, text: comment.text })),
      }));
  }

  private start(author: string, text: string, status: ThreadStatus, filePath?: string, line?: number): FakeReviewThread {
    const thread: FakeReviewThread = { id: this.nextThreadId, status, ...(filePath ? { filePath } : {}), ...(line ? { line } : {}), comments: [{ id: 1, parentCommentId: 0, author, text }] };
    this.nextThreadId += 1;
    this.threads.push(thread);
    return thread;
  }

  private require(threadId: number): FakeReviewThread {
    const thread = this.threads.find((entry) => entry.id === threadId);
    if (!thread) {
      throw new Error(`Thread ${threadId} not found on the pull request`);
    }
    return thread;
  }
}

/** A Bug's own fields, as a stage is given them: Repro Steps and System Info as plain text. */
export type FakeBugFields = Pick<WorkItemContext, 'reproSteps' | 'systemInfo' | 'severity' | 'priority'>;

/** The first state of each work item type a fake creates, as the common processes have them: a Plan starts as a Draft. */
export const FIRST_STATES: Record<string, string> = { Plan: 'Draft', Task: 'New', Bug: 'New', 'User Story': 'New' };

/** The types a fake project's process has, unless a test says otherwise: those of Agile, and Plan. */
export const FAKE_WORK_ITEM_TYPES = ['Bug', 'Epic', 'Feature', 'Task', 'Test Case', 'User Story', 'Plan'];

/** What the fake keeps of a work item beyond its snapshot: its parent, its state, how its Description is kept, and its history. */
interface FakeItemExtra {
  parent: number | null;
  state: string;
  markdown: boolean;
  changes: PlanItemChange[];
}

/** In-memory stand-in for Azure DevOps work items, for tests and local experiments. */
export class FakeWorkItemGateway implements WorkItemGateway, TriggerSource, RunningTagSource, PlanItemGateway, WorkItemStateGateway, ChildWorkItemSource, StoryTextGateway {
  /** Every comment, oldest first: the factory's, and people's, which carry their `author`. */
  readonly comments: { id: number; markdown: string; author?: string }[] = [];
  /** The types the project's process has, as `workItemTypes` lists them. */
  types: string[] = [...FAKE_WORK_ITEM_TYPES];
  /** When set, `workItemTypes` fails, as when the process cannot be read. */
  failWorkItemTypes = false;
  /** The clock a work item's last change is read from, as `System.ChangedDate`. A test may set it, or `changedAt` itself. */
  now: () => number = Date.now;
  /** When each work item last changed, by `project#id`. */
  readonly changedAt = new Map<string, number>();
  /** Projects whose `findTriggered` call fails, to test that one bad project does not stop a poll. */
  readonly failFindTriggeredFor = new Set<string>();
  /** When set, the next `setTags` call fails as if the work item had changed. */
  conflictOnNextSetTags = false;
  /** When set, a type's States cannot be read (`typeStates`), as on a server error (500). */
  failTypeStates = false;
  /** When set, a change of State is refused with this message, whatever the State, as a rule of the process refuses one. */
  refuseStateChanges: string | null = null;
  /**
   * Who the factory's own changes are recorded as, as Azure DevOps records the credential's
   * identity: when set, a tag that `setTags` adds is recorded as added by them. Unset, a tag
   * it adds has no one recorded.
   */
  actingAs: TagAdder | null = null;
  private readonly items = new Map<string, WorkItemSnapshot>();
  private readonly bugFields = new Map<string, FakeBugFields>();
  private readonly tagAuthors = new Map<string, TagAdder>();
  private readonly extras = new Map<string, FakeItemExtra>();
  /** Each work item's Acceptance Criteria, as text or as the Markdown the factory wrote, by `project#id`; none for one that has none. */
  private readonly criteria = new Map<string, string>();
  /** Each work item's other fields, as Azure DevOps keeps them (a multi-line one as HTML), by `project#id`. */
  private readonly otherFields = new Map<string, Record<string, unknown>>();
  /** Each work item's links other than to its parent and children, by `project#id`. */
  private readonly links = new Map<string, { rel: string; name: string; id: number }[]>();
  private nextChildId = 900;
  /** Each work item's Title, Description and Acceptance Criteria after each change to it, with when, by `project#id`: what `textAsOf` reads. */
  private readonly texts = new Map<string, { at: number; text: WorkItemText }[]>();
  /** Each work item whole, as discovery reads it, after each change to its text or State, by `project#id`: what `wholeItemAt` reads. */
  private readonly revisions = new Map<string, FakeWholeItem[]>();

  /**
   * A work item whose description names the repo `Contoso Web`, unless one is given. Its
   * tags were added by `addedBy`: a person with that sign-in name and the ID `id-<name>`,
   * unless the whole identity is given. `owner@example.com` when left out. A User Story
   * unless `type` says otherwise; a Bug's own fields are given in `bug`, as plain text. It is
   * New unless `state` says otherwise, and any other fields are given in `fields`, as Azure
   * DevOps keeps them. With `parent`, it is a child of that work item. It has no Acceptance
   * Criteria unless `acceptanceCriteria` gives them, as text.
   */
  add(
    item: Omit<WorkItemSnapshot, 'rev' | 'type' | 'description' | 'reproSteps'> & {
      addedBy?: string | TagAdder;
      description?: string;
      type?: string;
      bug?: Partial<FakeBugFields>;
      state?: string;
      fields?: Record<string, unknown>;
      parent?: number;
      acceptanceCriteria?: string;
    },
  ): WorkItemSnapshot {
    const snapshot: WorkItemSnapshot = {
      project: item.project,
      id: item.id,
      title: item.title,
      tags: item.tags,
      type: item.type ?? 'User Story',
      rev: 1,
      description: item.description ?? 'Repo: Contoso Web',
      reproSteps: item.bug?.reproSteps ?? '',
    };
    this.items.set(this.key(item.project, item.id), snapshot);
    this.bugFields.set(this.key(item.project, item.id), { reproSteps: '', systemInfo: '', severity: '', priority: null, ...item.bug });
    this.changedAt.set(this.key(item.project, item.id), this.now());
    if (item.state) {
      this.extraOf(item.project, item.id).state = item.state;
    }
    if (item.parent !== undefined) {
      this.extraOf(item.project, item.id).parent = item.parent;
    }
    if (item.fields) {
      this.otherFields.set(this.key(item.project, item.id), { ...item.fields });
    }
    if (item.acceptanceCriteria) {
      this.criteria.set(this.key(item.project, item.id), item.acceptanceCriteria);
    }
    this.recordText(item.project, item.id);
    const addedBy = typeof item.addedBy === 'object' ? item.addedBy : fakePerson(item.addedBy ?? 'owner@example.com');
    for (const tag of item.tags) {
      this.tagAuthors.set(`${this.key(item.project, item.id)}/${tag}`, addedBy);
    }
    return { ...snapshot };
  }

  /** A person writes a comment on a work item, a plan's included. */
  addPersonComment(id: number, author: string, text: string): void {
    this.comments.push({ id, markdown: text, author });
  }

  /** A person edits a plan's Description in Azure DevOps, which makes a new revision. */
  editPlan(project: string, id: number, markdown: string, by: TagAdder = fakePerson('owner@example.com')): void {
    const item = this.require(project, id);
    item.description = markdown;
    this.revise(project, id, { by, state: null, edited: true });
  }

  /** A person edits a story's Description, its Acceptance Criteria, or both, in Azure DevOps, which makes one new revision. */
  editStory(project: string, id: number, text: { description?: string; acceptanceCriteria?: string }, by: TagAdder = fakePerson('owner@example.com')): void {
    this.writeText(project, id, { description: text.description ?? null, acceptanceCriteria: text.acceptanceCriteria ?? null });
    this.revise(project, id, { by, state: null, edited: text.description !== undefined, criteria: text.acceptanceCriteria !== undefined });
  }

  /** A person moves a work item to a state, such as a Plan to Approved. */
  movePlan(project: string, id: number, state: string, by: TagAdder = fakePerson('owner@example.com')): void {
    const extra = this.extraOf(project, id);
    const from = extra.state;
    extra.state = state;
    this.revise(project, id, { by, state: { from, to: state }, edited: false });
  }

  /** A person links one work item to another, with a link of the type by its reference name and the name it shows: Related by default. */
  link(project: string, from: number, to: number, type: { rel: string; name: string } = { rel: 'System.LinkTypes.Related', name: 'Related' }): void {
    this.require(project, from);
    this.require(project, to);
    const key = this.key(project, from);
    this.links.set(key, [...(this.links.get(key) ?? []), { ...type, id: to }]);
  }

  /** The children a work item has, of any type, by ID. */
  childrenOf(project: string, parentId: number): number[] {
    return [...this.extras.entries()].filter(([key, extra]) => key.startsWith(`${project}#`) && extra.parent === parentId).map(([key]) => Number(key.split('#')[1]));
  }

  /** Deletes a work item, as a person does in Azure DevOps. Reading it afterwards answers 404. */
  remove(project: string, id: number): void {
    this.items.delete(this.key(project, id));
    this.bugFields.delete(this.key(project, id));
  }

  tagsOf(project: string, id: number): string[] {
    return [...this.require(project, id).tags];
  }

  async getWorkItem(project: string, id: number): Promise<WorkItemSnapshot> {
    const item = this.require(project, id);
    return { ...item, tags: [...item.tags], reproSteps: item.reproSteps ?? '', assignedTo: item.assignedTo ?? null };
  }

  /** The work item with its State, and its children of every type that have not been deleted, by ID, each with its State and the work items its Predecessor and Successor links name. */
  async withChildren(project: string, id: number): Promise<WorkItemFamily> {
    const withState = async (each: number): Promise<WorkItemWithState> => ({ ...(await this.getWorkItem(project, each)), state: this.extraOf(project, each).state, acceptanceCriteria: this.criteria.get(this.key(project, each)) ?? '' });
    const linked = (each: number, rel: string) => [...new Set((this.links.get(this.key(project, each)) ?? []).filter((link) => link.rel === rel).map((link) => link.id))].sort((a, b) => a - b);
    const children = this.childrenOf(project, id)
      .filter((child) => this.items.has(this.key(project, child)))
      .sort((a, b) => a - b);
    return {
      parent: await withState(id),
      children: await Promise.all(
        children.map(async (child) => ({ ...(await withState(child)), predecessors: linked(child, 'System.LinkTypes.Dependency-Reverse'), successors: linked(child, 'System.LinkTypes.Dependency-Forward') })),
      ),
    };
  }

  /** A person assigns the work item to someone, or to nobody. */
  assign(project: string, id: number, person: WorkItemPerson | null): void {
    this.require(project, id).assignedTo = person;
  }

  /**
   * The work item as a stage is given it: its fields, a Bug's included, with the comments the
   * factory posted on it, its parent when it has one, and its related work items. Its links are
   * those to related work items, not to its parent or children; it has no owner, and is New
   * until it is moved. A parent that was deleted is read as one that cannot be read, and
   * so is a related work item. The related work items are read as the real gateway reads them
   * (`ado/related-items.ts`), with the types and fields of `ado/process-shapes.ts`.
   */
  async getContext(project: string, id: number, options: RelatedOptions = DEFAULT_RELATED): Promise<WorkItemContext> {
    const item = this.require(project, id);
    const posted = this.comments.filter((comment) => comment.id === id).map((comment) => ({ author: comment.author ?? 'Sigil Factory', createdAt: '', text: comment.markdown }));
    const parentId = this.extras.get(this.key(project, id))?.parent ?? null;
    const parent = parentId === null ? undefined : this.items.get(this.key(project, parentId));
    return {
      ...(parentId === null
        ? {}
        : parent
          ? { parent: { id: parentId, type: parent.type, state: this.extras.get(this.key(project, parentId))?.state ?? 'New', title: parent.title, description: parent.description, acceptanceCriteria: this.criteria.get(this.key(project, parentId)) ?? '' } }
          : { parent: null, parentUnreadable: { id: parentId, error: `Work item ${parentId} does not exist` } }),
      workItem: { ...item, tags: [...item.tags] },
      state: this.extras.get(this.key(project, id))?.state ?? 'New',
      description: item.description,
      acceptanceCriteria: this.criteria.get(this.key(project, id)) ?? '',
      ...this.bugFields.get(this.key(project, id))!,
      comments: posted,
      totalComments: posted.length,
      ...this.relatedOf(project, id, options),
    };
  }

  /** The links and related work items of a work item, as `getContext` gives them. */
  private relatedOf(project: string, id: number, options: RelatedOptions): Pick<WorkItemContext, 'links' | 'related' | 'relatedNotRead'> {
    const linked = (this.links.get(this.key(project, id)) ?? []).map((link) => {
      const target = this.items.get(this.key(project, link.id));
      return { relation: link.name, id: link.id, item: target ? { type: target.type, state: this.extras.get(this.key(project, link.id))?.state ?? 'New', title: target.title } : null };
    });
    const links = linked.map((link) => ({ relation: link.relation, id: link.id, title: link.item?.title ?? '', type: link.item?.type ?? '', state: link.item?.state ?? '' }));
    if (linked.length === 0 || options.limit <= 0) {
      return { links };
    }
    const types = new Map(ALL_TYPES.map((type) => [type.name.toLowerCase(), typeInfoOf(type)]));
    const { chosen, notRead } = chooseRelated(linked, types, options);
    const fieldInfo = fieldInfoOf(fieldsAnswer());
    const related = chosen.map((link): RelatedWorkItem => {
      const target = this.items.get(this.key(project, link.id))!;
      const fields = { 'System.Title': target.title, 'System.Description': target.description, ...this.otherFields.get(this.key(project, link.id)) };
      return { relation: link.relation, id: link.id, type: link.item.type, state: link.item.state, stateCategory: link.stateCategory, title: link.item.title, requirement: link.requirement, ...relatedContent({ fields }, fieldInfo, types.get(link.item.type.toLowerCase()) ?? null) };
    });
    return { links, ...(related.length > 0 ? { related } : {}), ...(notRead.length > 0 ? { relatedNotRead: notRead } : {}) };
  }

  async setTags(project: string, id: number, rev: number, tags: string[]): Promise<WorkItemSnapshot> {
    const item = this.require(project, id);
    if (this.conflictOnNextSetTags || item.rev !== rev) {
      this.conflictOnNextSetTags = false;
      item.rev += 1;
      throw new RevisionConflictError(project, id);
    }
    if (this.actingAs) {
      for (const tag of tags.filter((tag) => !item.tags.includes(tag))) {
        this.tagAuthors.set(`${this.key(project, id)}/${tag}`, this.actingAs);
      }
    }
    item.tags = [...tags];
    item.rev += 1;
    this.changedAt.set(this.key(project, id), this.now());
    // A work item whose history is kept, a plan's, has the change in it too.
    this.extras.get(this.key(project, id))?.changes.push({ rev: item.rev, at: new Date(this.now()).toISOString(), by: this.actingAs, state: null, edited: false });
    return { ...item, tags: [...item.tags] };
  }

  async findRunning(project: string): Promise<RunningWorkItem[]> {
    return [...this.items.values()]
      .filter((item) => item.project === project && item.tags.some(isRunningTag))
      .map((item) => ({ ...item, tags: [...item.tags], changedAt: this.changedAt.get(this.key(item.project, item.id)) ?? null }));
  }

  async addComment(_project: string, id: number, markdown: string): Promise<void> {
    this.comments.push({ id, markdown });
  }

  /** The newest comments, as `listComments` gives them: the factory's end with its marker, as the real gateway posts them. */
  async listComments(_project: string, id: number, max: number): Promise<{ comments: { author: string; createdAt: string; text: string }[]; totalComments: number }> {
    const all = this.comments
      .filter((comment) => comment.id === id)
      .map((comment) => ({ author: comment.author ?? 'Sigil Factory', createdAt: '', text: comment.author ? comment.markdown : markFactoryComment(comment.markdown) }));
    return { comments: all.slice(-Math.max(1, max)), totalComments: all.length };
  }

  async workItemTypes(): Promise<string[]> {
    if (this.failWorkItemTypes) {
      throw httpError(500, 'The process could not be read');
    }
    return [...this.types];
  }

  async childrenOfType(project: string, parentId: number, type: string): Promise<PlanItem[]> {
    this.require(project, parentId);
    return this.childrenOf(project, parentId)
      .filter((id) => this.items.get(this.key(project, id))?.type.toLowerCase() === type.toLowerCase())
      .sort((a, b) => a - b)
      .map((id) => this.planItem(project, id));
  }

  async createChild(project: string, parentId: number, item: NewPlanItem): Promise<PlanItem> {
    this.require(project, parentId);
    if (!this.types.some((type) => type.toLowerCase() === item.type.toLowerCase())) {
      throw httpError(400, `VS402323: Work item type ${item.type} does not exist in project ${project}.`);
    }
    const id = this.nextChildId++;
    this.items.set(this.key(project, id), { project, id, title: item.title, tags: [...item.tags], type: item.type, rev: 1, description: item.markdown, assignedTo: item.assignedTo ? { ...item.assignedTo } : null });
    this.changedAt.set(this.key(project, id), this.now());
    const state = FIRST_STATES[item.type] ?? 'New';
    this.extras.set(this.key(project, id), { parent: parentId, state, markdown: true, changes: [{ rev: 1, at: new Date(this.now()).toISOString(), by: this.actingAs, state: { from: null, to: state }, edited: true }] });
    this.recordText(project, id);
    return this.planItem(project, id);
  }

  async setDescription(project: string, id: number, markdown: string): Promise<PlanItem> {
    this.require(project, id).description = markdown;
    this.extraOf(project, id).markdown = true;
    this.revise(project, id, { by: this.actingAs, state: null, edited: true });
    return this.planItem(project, id);
  }

  async setState(project: string, id: number, state: string): Promise<PlanItem> {
    const extra = this.extraOf(project, id);
    const from = extra.state;
    extra.state = state;
    this.revise(project, id, { by: this.actingAs, state: { from, to: state }, edited: false });
    return this.planItem(project, id);
  }

  /** The States of a type of the processes in `ado/process-shapes.ts`, as the real gateway reads them; any other type is not there (404). */
  async typeStates(project: string, type: string): Promise<WorkItemTypeState[]> {
    if (this.failTypeStates) {
      throw httpError(500, `The work item type ${type} could not be read`);
    }
    const found = typeAnswer(ALL_TYPES, type);
    if (!found) {
      throw httpError(404, `VS402323: Work item type ${type} does not exist in project ${project} or you do not have permission to access it.`);
    }
    return typeStatesOf(found);
  }

  /** Moves a work item of any type to a State its type has (`statesTaken`); any other is refused (400) and changes nothing. */
  async setWorkItemState(project: string, id: number, state: string): Promise<StateAndOwner> {
    const item = this.require(project, id);
    if (this.refuseStateChanges !== null) {
      throw httpError(400, this.refuseStateChanges);
    }
    if (!statesTaken(item.type).includes(state)) {
      throw httpError(400, stateRefusal(state, item.type));
    }
    const extra = this.extraOf(project, id);
    const from = extra.state;
    extra.state = state;
    this.revise(project, id, { by: this.actingAs, state: { from, to: state }, edited: false });
    return this.stateAndOwner(project, id);
  }

  /** Assigns a work item to the person, or to nobody. */
  async setAssignedTo(project: string, id: number, person: WorkItemPerson | null): Promise<StateAndOwner> {
    this.require(project, id).assignedTo = person && { ...person };
    this.revise(project, id, { by: this.actingAs, state: null, edited: false });
    return this.stateAndOwner(project, id);
  }

  /** Writes a story's Description, its Acceptance Criteria, or both, as Markdown, if the work item is still at `rev`; a text given as null is left as it is. */
  async setStoryText(project: string, id: number, rev: number, text: StoryText): Promise<StateAndOwner> {
    if (this.require(project, id).rev !== rev) {
      throw new RevisionConflictError(project, id);
    }
    this.writeText(project, id, text);
    this.revise(project, id, { by: this.actingAs, state: null, edited: text.description !== null, criteria: text.acceptanceCriteria !== null });
    return this.stateAndOwner(project, id);
  }

  /** The Description and the Acceptance Criteria as they are kept, whichever is given. */
  private writeText(project: string, id: number, text: StoryText): void {
    if (text.description !== null) {
      this.require(project, id).description = text.description;
    }
    if (text.acceptanceCriteria !== null) {
      this.criteria.set(this.key(project, id), text.acceptanceCriteria);
    }
  }

  /** The State a work item is in: New until it is moved. */
  stateOf(project: string, id: number): string {
    return this.extraOf(project, id).state;
  }

  private stateAndOwner(project: string, id: number): StateAndOwner {
    const item = this.require(project, id);
    return { project, id, rev: item.rev, type: item.type, state: this.extraOf(project, id).state, assignedTo: item.assignedTo ? { ...item.assignedTo } : null };
  }

  async changes(project: string, id: number): Promise<PlanItemChange[]> {
    return this.extraOf(project, id).changes.map((change) => ({ ...change, by: change.by && { ...change.by } }));
  }

  async parentsWithChildIn(project: string, tag: string, child: { type: string; state: string }): Promise<number[]> {
    const wanted = tag.toLowerCase();
    return [...this.items.values()]
      .filter((item) => item.project === project && item.tags.some((each) => each.toLowerCase() === wanted))
      .filter((item) => this.childrenOf(project, item.id).some((id) => this.items.get(this.key(project, id))?.type === child.type && this.extraOf(project, id).state === child.state))
      .map((item) => item.id)
      .sort((a, b) => a - b);
  }

  /** A plan's work item as `childrenOfType` and the writes give it back. */
  private planItem(project: string, id: number): PlanItem {
    const item = this.require(project, id);
    const extra = this.extraOf(project, id);
    return {
      project,
      id,
      rev: item.rev,
      type: item.type,
      title: item.title,
      state: extra.state,
      tags: [...item.tags],
      description: item.description,
      markdown: extra.markdown,
      url: `https://dev.azure.com/example/${encodeURIComponent(project)}/_workitems/edit/${id}`,
    };
  }

  /** A new revision of a work item, with its change in the history. */
  private revise(project: string, id: number, change: Omit<PlanItemChange, 'rev' | 'at'>): void {
    const item = this.require(project, id);
    const extra = this.extraOf(project, id);
    item.rev += 1;
    this.changedAt.set(this.key(project, id), this.now());
    extra.changes.push({ ...change, rev: item.rev, at: new Date(this.now()).toISOString() });
    this.recordText(project, id);
  }

  /** The work item's text as it stands now, kept with the time, for `textAsOf`. */
  private recordText(project: string, id: number): void {
    const key = this.key(project, id);
    this.texts.set(key, [...(this.texts.get(key) ?? []), { at: this.now(), text: this.textOf(project, id) }]);
    this.revisions.set(key, [...(this.revisions.get(key) ?? []), this.wholeItem(key, this.require(project, id))]);
  }

  private textOf(project: string, id: number): WorkItemText {
    const item = this.require(project, id);
    return { title: item.title, description: item.description, acceptanceCriteria: this.criteria.get(this.key(project, id)) ?? '' };
  }

  /**
   * The work item's text as it was at `at`, as Azure DevOps' `asOf` gives the revision in force
   * then: the last change at or before it. A change made since is not in it.
   */
  async textAsOf(project: string, id: number, at: string): Promise<WorkItemText> {
    const wanted = Date.parse(at);
    const kept = this.texts.get(this.key(project, id)) ?? [];
    const then = kept.filter((entry) => entry.at <= wanted).at(-1) ?? kept[0];
    return { ...(then?.text ?? this.textOf(project, id)) };
  }

  /** What the fake keeps of a work item beyond its snapshot; a work item added with `add` is New, with no parent. */
  private extraOf(project: string, id: number): FakeItemExtra {
    const item = this.require(project, id);
    const key = this.key(project, id);
    let extra = this.extras.get(key);
    if (!extra) {
      extra = { parent: null, state: 'New', markdown: false, changes: [{ rev: 1, at: new Date(this.now()).toISOString(), by: null, state: { from: null, to: 'New' }, edited: true }] };
      for (let rev = 2; rev <= item.rev; rev += 1) {
        extra.changes.push({ rev, at: '', by: null, state: null, edited: false });
      }
      this.extras.set(key, extra);
    }
    return extra;
  }

  async findTriggered(project: string): Promise<WorkItemSnapshot[]> {
    if (this.failFindTriggeredFor.has(project)) {
      throw new Error(`Azure DevOps is unavailable for ${project}`);
    }
    return [...this.items.values()]
      .filter((item) => item.project === project && item.tags.some((tag) => stageFromTag(tag) !== null))
      .map((item) => ({ ...item, tags: [...item.tags] }));
  }

  async whoAddedTag(project: string, id: number, tag: string): Promise<TagAdder | null> {
    const adder = this.tagAuthors.get(`${this.key(project, id)}/${tag}`);
    return adder ? { ...adder } : null;
  }

  private key(project: string, id: number): string {
    return `${project}#${id}`;
  }

  /**
   * Every work item there is, as discovery reads one whole (`FakeDiscoveryGateway`): its fields
   * as Azure DevOps keeps them, its State, and its links in the order the service lists them,
   * the parent first, then the children, then the others.
   */
  wholeItems(): FakeWholeItem[] {
    return [...this.items.entries()].map(([key, item]) => this.wholeItem(key, item));
  }

  /**
   * A work item whole as it was at a revision (story 898): as the last change to its text or
   * State at or before that revision left it, its revision number the one asked for. Null for a
   * work item there is not, and a revision it never had.
   */
  wholeItemAt(id: number, rev: number): FakeWholeItem | null {
    const found = [...this.items.entries()].find(([, item]) => item.id === id);
    if (!found || rev < 1 || rev > found[1].rev) {
      return null;
    }
    const [key, item] = found;
    const then = (this.revisions.get(key) ?? []).filter((each) => each.rev <= rev).at(-1) ?? this.wholeItem(key, item);
    return { ...then, rev };
  }

  private wholeItem(key: string, item: WorkItemSnapshot): FakeWholeItem {
    const parent = this.extras.get(key)?.parent ?? null;
    const children = this.childrenOf(item.project, item.id).filter((child) => this.items.has(this.key(item.project, child)));
    const criteria = this.criteria.get(key);
    return {
      project: item.project,
      id: item.id,
      rev: item.rev,
      type: item.type,
      state: this.extras.get(key)?.state ?? 'New',
      title: item.title,
      fields: { 'System.Title': item.title, 'System.Description': item.description, ...(criteria ? { 'Microsoft.VSTS.Common.AcceptanceCriteria': criteria } : {}), ...this.otherFields.get(key) },
      links: [
        ...(parent === null ? [] : [{ rel: 'System.LinkTypes.Hierarchy-Reverse', name: 'Parent', id: parent }]),
        ...children.map((child) => ({ rel: 'System.LinkTypes.Hierarchy-Forward', name: 'Child', id: child })),
        ...(this.links.get(key) ?? []),
      ],
    };
  }

  private require(project: string, id: number): WorkItemSnapshot {
    const item = this.items.get(this.key(project, id));
    if (!item) {
      // As the real service is believed to answer for a work item that was deleted or never existed.
      throw httpError(404, `TF401232: Work item ${id} does not exist, or you do not have permissions to read it.`);
    }
    return item;
  }
}

/** A job of a pipeline run, as `FakeBuildGateway.addRun` takes it: its name, such as a platform of a matrix, and its steps in order. */
export interface FakeRunJob {
  name: string;
  steps: { name: string; result: 'succeeded' | 'failed' | 'skipped'; errors?: string[]; log?: string[] }[];
}

/** What a run is of, as `FakeBuildGateway.addRun` takes it: its pipeline, and the full ref it ran on. */
export interface FakeRunAbout {
  pipeline?: { id: number; name: string };
  branch?: string;
}

/** The pipeline a run is of when `addRun` names none. */
export const FAKE_PIPELINE = { id: 1, name: 'Contoso Web CI' };

/**
 * Pipeline runs kept in memory, for what the gateways' contract holds of them: a failed run's
 * failed steps (story 712), and the runs the discovery tools list and read (story 994). The
 * runner's tests give their own `BuildGateway` for the rest.
 */
export class FakeBuildGateway implements Pick<BuildGateway, 'failedSteps'> {
  private readonly runs = new Map<number, { jobs: FakeRunJob[]; run: DiscoveredRun }>();
  private nextId = 301;

  /** A run with these jobs, finished, queued a minute after the one before. Returns its ID. */
  addRun(jobs: FakeRunJob[], about: FakeRunAbout = {}): number {
    const id = this.nextId++;
    this.runs.set(id, { jobs, run: fakeRun(id, jobs, about) });
    return id;
  }

  /** Every run, as discovery lists them, newest queued first. */
  listed(): DiscoveredRun[] {
    return [...this.runs.values()].map((each) => each.run).sort((a, b) => (b.queued ?? '').localeCompare(a.queued ?? ''));
  }

  /** A run as discovery reads it by its ID; undefined for one that is not there. */
  runOf(id: number): DiscoveredRun | undefined {
    return this.runs.get(id)?.run;
  }

  async failedSteps(_project: string, buildId: number, limits: { steps: number; lines: number }): Promise<FailedSteps> {
    const failed = (this.runs.get(buildId)?.jobs ?? []).flatMap((job) => job.steps.filter((step) => step.result === 'failed').map((step) => ({ job: job.name, step })));
    // With no line asked for, no log is read, as `AdoBuilds` reads none.
    const logOf = (log: string[] | undefined) => (limits.lines > 0 ? (log ?? []) : []);
    return {
      total: failed.length,
      steps: failed.slice(0, limits.steps).map(({ job, step }) => ({
        step: step.name,
        job,
        errors: step.errors ?? [],
        logTail: limits.lines > 0 ? logOf(step.log).slice(-limits.lines) : [],
        logLines: logOf(step.log).length,
        command: stepCommand(logOf(step.log)),
      })),
    };
  }
}

/** A run as the HTTP fake gives one too: completed, failed when a step failed, numbered for its day, queued and finished a minute apart from the one before. */
export function fakeRun(id: number, jobs: FakeRunJob[], about: FakeRunAbout = {}): DiscoveredRun {
  const at = (minutes: number) => new Date(Date.UTC(2026, 11, 6, 10, 0, 0) + minutes * 60_000).toISOString();
  return {
    id,
    number: `20261206.${id}`,
    pipeline: about.pipeline ?? FAKE_PIPELINE,
    status: 'completed',
    result: jobs.some((job) => job.steps.some((step) => step.result === 'failed')) ? 'failed' : 'succeeded',
    branch: about.branch ?? null,
    commit: null,
    reason: 'manual',
    queued: at(id),
    finished: at(id + 1),
  };
}

/**
 * What the reader credential's check is answered with, kept in memory: the identity, and
 * either every write (a credential that can write, such as the factory's own) or none (a
 * reader). The project has a root area and one child area, `Team`, as the HTTP fake's has.
 * Held to the same contract as `AdoAccess` against the HTTP fake.
 */
export class FakeAccessGateway implements AccessGateway {
  constructor(private readonly given: { identity: AccessIdentity; canWrite: boolean; project: string; repos: string[] }) {}

  async whoAmI(): Promise<AccessIdentity | null> {
    return { ...this.given.identity };
  }

  /** An app signs in with an Entra token, which has no scopes: its probes go past the scope whatever it may do, as the HTTP fake's and the live service's do. */
  async writeScopes(): Promise<WriteScopes> {
    const answer: WriteScopeAnswer = this.given.canWrite || this.given.identity.kind === 'app' ? 'granted' : 'refused';
    return { workItems: answer, code: answer, pullRequestThreads: answer, wiki: answer, builds: answer };
  }

  /** The one project, checked in full; `search` is kept up as `AdoAccess` keeps it. */
  async writePermissions(search?: PermissionSearch): Promise<WritePermission[]> {
    const found = this.allowed();
    if (search) {
      Object.assign(search, { projects: 1, checked: 1 });
      search.found.push(...found);
    }
    return found;
  }

  private allowed(): WritePermission[] {
    if (!this.given.canWrite) {
      return [];
    }
    const { project, repos } = this.given;
    const onRepo = ['Contribute', 'Force push (rewrite history, delete branches and tags)', 'Create branch', 'Contribute to pull requests'];
    const at = (repo: string | null, area: string | null) => (permission: string) => ({ project, repo, area, permission });
    return [
      ...[...onRepo, 'Create repository'].map(at(null, null)),
      ...repos.flatMap((repo) => onRepo.map(at(repo, null))),
      ...['Edit work items in this node', 'Edit work item comments in this node'].flatMap((permission) => [at(null, null)(permission), at(null, 'Team')(permission)]),
      ...['Delete and restore work items', 'Start a build'].map(at(null, null)),
    ];
  }
}

/** A work item as `FakeWorkItemGateway.wholeItems` gives it to discovery. */
export interface FakeWholeItem {
  project: string;
  id: number;
  rev: number;
  type: string;
  state: string;
  title: string;
  fields: Record<string, unknown>;
  links: { rel: string; name: string; id: number }[];
}

/** A repo the discovery fake holds: its branches and tags, each at a commit, and each commit's files, by path from the root. */
interface FakeRepo {
  project: string;
  name: string;
  heads: Map<string, string>;
  tags: Map<string, string>;
  commits: Map<string, Record<string, string>>;
}

/** The address a work item's link leads to, as the service writes it. */
const FAKE_ORGANIZATION = 'https://dev.azure.com/example';

/** A wiki the discovery fake holds: its type, and its pages by page path, in the order they were written. */
interface FakeWiki {
  project: string;
  name: string;
  type: 'projectWiki' | 'codeWiki';
  pages: Map<string, string>;
}

/** A pull request as a person opened it, with its threads, as `FakeDiscoveryGateway.publishPullRequest` takes it. */
export interface FakePublishedPullRequest {
  title: string;
  description: string;
  status: 'active' | 'completed' | 'abandoned';
  author: string;
  source: string;
  target?: string;
  threads?: { status: string; filePath?: string; line?: number; comments: { author: string; text: string }[] }[];
}

/**
 * In-memory stand-in for what the discovery tools read of Azure DevOps (story 897), held to the
 * same contract as the real gateway against the HTTP fake (`gateways.contract.ts`): repos with
 * commits on branches and tags, Code Search over each repo's default branch, and work item
 * search and reads over the work items of a `FakeWorkItemGateway`. A search finds what was
 * committed at once, where the real service indexes it some time later.
 */
export class FakeDiscoveryGateway implements DiscoveryGateway {
  /** Every call made, by the method's name, for a test that checks what was asked. */
  readonly calls: { method: keyof DiscoveryGateway; args: unknown }[] = [];
  /** When set, every call is refused with this status and message, as Azure DevOps refuses a reader identity. */
  refuse: { status: number; message: string } | null = null;
  private readonly repos = new Map<string, FakeRepo>();
  /** The repos the reader identity is given no membership that lets it read, by `project#name` in lower case. */
  private readonly hidden = new Set<string>();
  private commitCount = 0;
  private readonly wikis: FakeWiki[] = [];
  private readonly pulls: DiscoveredPullRequestDetail[] = [];
  private nextPullRequest = 1;

  constructor(
    private readonly workItems: Pick<FakeWorkItemGateway, 'wholeItems' | 'wholeItemAt' | 'comments'> = new FakeWorkItemGateway(),
    repos: { project: string; name: string }[] = [],
    private readonly builds: Pick<FakeBuildGateway, 'listed' | 'runOf' | 'failedSteps'> = new FakeBuildGateway(),
  ) {
    for (const repo of repos) {
      this.repoOf(repo.project, repo.name);
    }
  }

  /** A person pushes a commit to `branch` holding exactly these files, text by path; the repo is made if it is not there. Returns the commit's ID. */
  commitFiles(project: string, repo: string, branch: string, files: Record<string, string>): string {
    const held = this.repoOf(project, repo);
    const commit = createHash('sha1').update(`${project}/${repo}/${(this.commitCount += 1)}`).digest('hex');
    held.commits.set(commit, Object.fromEntries(Object.entries(files).map(([path, text]) => [repoPath(path), text])));
    held.heads.set(branch, commit);
    return commit;
  }

  /** A person tags a commit. */
  tag(project: string, repo: string, name: string, commit: string): void {
    this.repoOf(project, repo).tags.set(name, commit);
  }

  /**
   * The reader identity is given no membership that lets it read this repo: it is not listed, a
   * read of it is refused as one of a repo that is not there (404), and Code Search finds nothing
   * in it, as Azure DevOps is believed to answer (not yet seen live).
   */
  hide(project: string, repo: string): void {
    this.hidden.add(`${project}#${repo}`.toLowerCase());
  }

  /** The repos the reader identity may read. */
  private visible(): FakeRepo[] {
    return [...this.repos.values()].filter((repo) => !this.hidden.has(`${repo.project}#${repo.name}`.toLowerCase()));
  }

  async searchCode(search: { text: string; project?: string; repo?: string; top: number }): Promise<CodeSearchAnswer> {
    this.called('searchCode', search);
    const wanted = search.text.toLowerCase();
    const hits = this.visible()
      .filter((repo) => (!search.project || repo.project === search.project) && (!search.repo || repo.name === search.repo))
      .flatMap((repo) => {
        const commit = repo.heads.get('main');
        const files = commit ? (repo.commits.get(commit) ?? {}) : {};
        return Object.entries(files)
          .map(([path, text]) => ({ project: repo.project, repo: repo.name, path, branch: 'main', commit: commit ?? null, matches: text.toLowerCase().split(wanted).length - 1 }))
          .filter((hit) => hit.matches > 0);
      })
      .sort((a, b) => a.path.localeCompare(b.path));
    return { total: hits.length, hits: hits.slice(0, search.top), infoCode: 0 };
  }

  async searchWorkItems(search: { text: string; project?: string; top: number }): Promise<WorkItemSearchAnswer> {
    this.called('searchWorkItems', search);
    const wanted = search.text.toLowerCase();
    const hits = this.workItems
      .wholeItems()
      .filter((item) => !search.project || item.project === search.project)
      .map((item) => {
        const passages = [item.title, String(item.fields['System.Description'] ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()];
        return { item, highlights: passages.filter((passage) => passage.toLowerCase().includes(wanted)) };
      })
      .filter((found) => found.highlights.length > 0)
      .map(({ item, highlights }) => ({ id: item.id, project: item.project, type: item.type, state: item.state, title: item.title, highlights }));
    return { total: hits.length, hits: hits.slice(0, search.top), infoCode: 0 };
  }

  async readWorkItem(id: number): Promise<DiscoveredWorkItem> {
    this.called('readWorkItem', { id });
    const item = this.workItems.wholeItems().find((each) => each.id === id);
    if (!item) {
      throw httpError(404, `TF401232: Work item ${id} does not exist, or you do not have permissions to read it.`);
    }
    return this.whole(item);
  }

  async readWorkItemAt(id: number, rev: number): Promise<DiscoveredWorkItem> {
    this.called('readWorkItemAt', { id, rev });
    const item = this.workItems.wholeItemAt(id, rev);
    if (!item) {
      throw httpError(404, `TF401232: Work item ${id} does not exist, or you do not have permissions to read it.`);
    }
    return this.whole(item);
  }

  /** A work item whole, as `AdoDiscovery` reads one: its fields, its type's states, and what its links lead to now. */
  private whole(item: FakeWholeItem): DiscoveredWorkItem {
    const all = this.workItems.wholeItems();
    const types = new Map(ALL_TYPES.map((type) => [type.name.toLowerCase(), typeInfoOf(type)]));
    const details = new Map(all.map((each) => [each.id, { title: each.title, type: each.type, state: each.state }]));
    return discoveredWorkItem(
      {
        id: item.id,
        rev: item.rev,
        fields: { ...item.fields, 'System.TeamProject': item.project, 'System.WorkItemType': item.type, 'System.State': item.state },
        relations: item.links.map((link) => ({ rel: link.rel, url: `${FAKE_ORGANIZATION}/_apis/wit/workItems/${link.id}`, attributes: { name: link.name } })),
      },
      fieldInfoOf(fieldsAnswer()),
      types.get(item.type.toLowerCase()) ?? null,
      details,
    );
  }

  async listRepos(project: string | null): Promise<DiscoveredRepo[]> {
    this.called('listRepos', { project });
    return this.visible()
      .filter((repo) => project === null || repo.project === project)
      .map((repo) => ({ project: repo.project, name: repo.name, defaultBranch: 'main' }))
      .sort((a, b) => a.project.localeCompare(b.project) || a.name.localeCompare(b.name));
  }

  async readFile(at: { project: string; repo: string; path: string; ref: string | null; maxBytes: number }): Promise<DiscoveredFile> {
    this.called('readFile', at);
    const found = this.resolve(at.project, at.repo, at.ref);
    if ('kind' in found) {
      return found;
    }
    const { read, files } = found.at(at.path);
    const text = files[read.path];
    if (text !== undefined) {
      const bytes = Buffer.from(text, 'utf8');
      return bytes.byteLength > at.maxBytes ? { ...read, kind: 'too-large', maxBytes: at.maxBytes } : { ...read, kind: 'file', bytes: bytes.byteLength, text: textOf(bytes) };
    }
    return { ...read, kind: isFolderIn(files, read.path) ? 'folder' : 'missing' };
  }

  async listFolder(at: { project: string; repo: string; path: string; ref: string | null }): Promise<DiscoveredFolder> {
    this.called('listFolder', at);
    const found = this.resolve(at.project, at.repo, at.ref);
    if ('kind' in found) {
      return found;
    }
    const { read, files } = found.at(at.path);
    if (files[read.path] !== undefined) {
      return { ...read, kind: 'file' };
    }
    if (!isFolderIn(files, read.path)) {
      return { ...read, kind: 'missing' };
    }
    return { ...read, kind: 'folder', entries: entriesIn(files, read.path) };
  }

  /** A person writes a page of a wiki of a project, made if it is not there: the project's own wiki, or a code wiki. */
  writeWikiPage(project: string, wiki: { name: string; type: 'projectWiki' | 'codeWiki' }, path: string, content: string): void {
    let held = this.wikis.find((each) => each.project === project && each.name.toLowerCase() === wiki.name.toLowerCase());
    if (!held) {
      held = { project, name: wiki.name, type: wiki.type, pages: new Map() };
      this.wikis.push(held);
    }
    held.pages.set(repoPath(path), content);
  }

  /** A person opens a pull request in a repo of a project, and people write threads on it. Returns its ID. */
  publishPullRequest(project: string, repo: string, pull: FakePublishedPullRequest): number {
    const id = this.nextPullRequest++;
    this.pulls.push({
      id,
      project,
      repo,
      title: pull.title,
      status: pull.status,
      isDraft: false,
      author: pull.author,
      source: pull.source,
      target: pull.target ?? 'main',
      created: new Date(Date.UTC(2026, 11, 6, 9, id)).toISOString(),
      closed: pull.status === 'active' ? null : new Date(Date.UTC(2026, 11, 6, 9, id + 30)).toISOString(),
      description: pull.description,
      reviewers: [],
      threads: (pull.threads ?? []).map((thread, index) => ({ id: index + 1, status: thread.status, filePath: thread.filePath ? `/${thread.filePath.replace(/^\/+/, '')}` : null, line: thread.line ?? null, comments: thread.comments })),
    });
    return id;
  }

  async searchWiki(search: { text: string; project?: string; top: number }): Promise<WikiSearchAnswer> {
    this.called('searchWiki', search);
    const wanted = search.text.toLowerCase();
    const hits = this.wikis
      .filter((wiki) => !search.project || wiki.project === search.project)
      .flatMap((wiki) =>
        [...wiki.pages]
          .map(([path, content]) => ({ project: wiki.project, wiki: wiki.name, path, highlights: content.split('\n').filter((line) => line.toLowerCase().includes(wanted)) }))
          .filter((hit) => hit.highlights.length > 0),
      );
    return { total: hits.length, hits: hits.slice(0, search.top), infoCode: 0 };
  }

  async readWikiPage(at: { project: string; wiki: string | null; path: string }): Promise<DiscoveredWikiPage> {
    this.called('readWikiPage', at);
    const inProject = this.wikis.filter((each) => each.project === at.project);
    const wiki = at.wiki === null ? inProject.find((each) => each.type === 'projectWiki') : inProject.find((each) => each.name.toLowerCase() === at.wiki!.toLowerCase());
    if (!wiki) {
      if (at.wiki === null) {
        return { kind: 'no-wiki', project: at.project, wikis: inProject.map((each) => each.name) };
      }
      throw httpError(404, 'Could not find a Wiki with the provided Wiki Id.', 'WikiNotFoundException');
    }
    const path = repoPath(at.path);
    const content = path === '/' ? '' : wiki.pages.get(path);
    if (content === undefined) {
      return { kind: 'missing', project: at.project, wiki: wiki.name, path };
    }
    const under = (page: string) => page !== path && page.startsWith(path === '/' ? '/' : `${path}/`) && !page.slice(path === '/' ? 1 : path.length + 1).includes('/');
    return { kind: 'page', project: at.project, wiki: wiki.name, path, content, subPages: [...wiki.pages.keys()].filter(under) };
  }

  async listPipelineRuns(query: { project: string; pipeline: number | null; branch: string | null; result: string | null; top: number }): Promise<DiscoveredRun[]> {
    this.called('listPipelineRuns', query);
    return this.builds
      .listed()
      .filter((run) => (query.pipeline === null || run.pipeline.id === query.pipeline) && (query.branch === null || run.branch === query.branch) && (query.result === null || run.result === query.result))
      .slice(0, query.top);
  }

  async readPipelineRun(at: { project: string; run: number; steps: number; lines: number }): Promise<DiscoveredRunDetail> {
    this.called('readPipelineRun', at);
    const run = this.builds.runOf(at.run);
    if (!run) {
      throw httpError(404, `The requested build ${at.run} could not be found.`, 'BuildNotFoundException');
    }
    return { ...run, failed: await this.builds.failedSteps(at.project, at.run, { steps: at.steps, lines: at.lines }), refused: [] };
  }

  async listPullRequests(query: { project: string; repo: string; status: PullRequestStatusFilter; title: string | null; top: number }): Promise<DiscoveredPullRequest[]> {
    this.called('listPullRequests', query);
    this.resolve(query.project, query.repo, null);
    return this.pulls
      .filter((pull) => pull.project === query.project && pull.repo.toLowerCase() === query.repo.toLowerCase() && (query.status === 'all' || pull.status === query.status) && (query.title === null || titleHasAnyWord(pull.title, query.title)))
      .reverse()
      .slice(0, query.top)
      .map(({ description: _description, reviewers: _reviewers, threads: _threads, ...listed }) => listed);
  }

  async readPullRequest(at: { project: string; repo: string; id: number }): Promise<DiscoveredPullRequestDetail> {
    this.called('readPullRequest', at);
    this.resolve(at.project, at.repo, null);
    const pull = this.pulls.find((each) => each.id === at.id && each.repo.toLowerCase() === at.repo.toLowerCase());
    if (!pull) {
      throw httpError(404, 'TF401180: The requested pull request was not found.', 'GitPullRequestNotFoundException');
    }
    return structuredClone(pull);
  }

  async readWorkItemComments(id: number, top: number): Promise<DiscoveredComments> {
    this.called('readWorkItemComments', { id, top });
    const item = this.workItems.wholeItems().find((each) => each.id === id);
    if (!item) {
      throw httpError(404, `TF401232: Work item ${id} does not exist, or you do not have permissions to read it.`);
    }
    // The factory's own comments end with its marker, as the real gateway posts them.
    const all = this.workItems.comments.filter((comment) => comment.id === id).map((comment) => ({ author: comment.author ?? 'Sigil Factory', created: '', text: comment.author ? comment.markdown : markFactoryComment(comment.markdown) }));
    return { id, project: item.project, total: all.length, comments: all.reverse().slice(0, top) };
  }

  private called(method: keyof DiscoveryGateway, args: unknown): void {
    this.calls.push({ method, args });
    if (this.refuse) {
      throw httpError(this.refuse.status, this.refuse.message);
    }
  }

  /** The commit a ref is in a repo, and where a path is read at it; or that it is none, as `AdoDiscovery` finds it. A repo that is not there is refused (404). */
  private resolve(project: string, name: string, ref: string | null): NoRef | { at(path: string): { read: ReadAt; files: Record<string, string> } } {
    // A project the organization does not have is refused as such, whatever the ref, as Azure DevOps refuses one named in the address (seen live).
    if (![...this.repos.values()].some((each) => each.project.toLowerCase() === project.toLowerCase())) {
      throw httpError(404, `TF200016: The following project does not exist: ${project}. Verify that the name of the project is correct and that the project exists on the specified Azure DevOps Server.`, 'ProjectDoesNotExistWithNameException');
    }
    const repo = this.repos.get(`${project}#${name.toLowerCase()}`);
    if (!repo || this.hidden.has(`${project}#${name}`.toLowerCase())) {
      throw httpError(404, `TF401019: The Git repository with name or identifier ${name} does not exist or you do not have permissions for the operation you are attempting.`);
    }
    for (const lookup of refLookups(ref ?? 'refs/heads/main')) {
      const commit = lookup.kind === 'commit' ? lookup.commit : (lookup.kind === 'branch' ? repo.heads : repo.tags).get(lookup.name);
      if (commit && repo.commits.has(commit)) {
        const resolved: ResolvedRef = { kind: lookup.kind, name: lookup.kind === 'commit' ? commit : lookup.name, commit };
        return { at: (path) => ({ read: { project, repo: repo.name, path: repoPath(path), ref: resolved }, files: repo.commits.get(commit) ?? {} }) };
      }
    }
    return { kind: 'no-ref', project, repo: repo.name, ref };
  }

  private repoOf(project: string, name: string): FakeRepo {
    const key = `${project}#${name.toLowerCase()}`;
    const found = this.repos.get(key) ?? { project, name, heads: new Map(), tags: new Map(), commits: new Map() };
    this.repos.set(key, found);
    return found;
  }
}

/** Whether a path is a folder of these files: the root, or a folder some file is under. */
const isFolderIn = (files: Record<string, string>, path: string) => path === '/' || Object.keys(files).some((file) => file.startsWith(`${path}/`));

/** What is in a folder of these files, one level down, folders first, each by its path from the root. */
function entriesIn(files: Record<string, string>, path: string): { path: string; folder: boolean }[] {
  const prefix = path === '/' ? '/' : `${path}/`;
  const entries = new Map<string, boolean>();
  for (const file of Object.keys(files).filter((each) => each.startsWith(prefix))) {
    const [first, ...rest] = file.slice(prefix.length).split('/');
    entries.set(`${prefix}${first}`, rest.length > 0 || entries.get(`${prefix}${first}`) === true);
  }
  return [...entries].map(([entry, folder]) => ({ path: entry, folder })).sort((a, b) => Number(b.folder) - Number(a.folder) || a.path.localeCompare(b.path));
}
