// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ReviewSeverity } from '@sigil-factory/shared';
import type { JobSettings } from '../db/job-settings.js';
import type { JobRow, JobWaitingFor } from '../db/schema.js';

/**
 * The orchestrator's view of the outside world. Azure DevOps and the Claude agent
 * runner implement these interfaces; tests use in-memory fakes.
 */

/** Azure DevOps rejects a pull request description longer than this. */
export const MAX_PULL_REQUEST_DESCRIPTION_CHARS = 4000;
/** What a pull request description shortened to fit says where its text was cut. */
export const SHORTENED_NOTE = '\n\n_(Shortened to fit; the full text is on the work item.)_';

export interface WorkItemSnapshot {
  project: string;
  id: number;
  rev: number;
  title: string;
  type: string;
  tags: string[];
  /** The description as plain text. Intake reads the target repo from it. */
  description: string;
  /**
   * The Repro Steps as plain text, empty when the work item has none (any type but a Bug, in the
   * common processes). Intake reads the target repo from them when the description names none.
   * A stand-in that does not keep them leaves them out.
   */
  reproSteps?: string;
  /** Who the work item is assigned to; null when nobody is. A stand-in that does not keep it leaves it out. */
  assignedTo?: WorkItemPerson | null;
}

/** A person in a field such as Assigned To: their Azure DevOps identity, display name and sign-in name, which for a person in Entra ID is their email address. */
export interface WorkItemPerson {
  id: string;
  name: string;
  signIn: string;
}

/** Thrown by `setTags` when the work item changed since `rev` was read. */
export class RevisionConflictError extends Error {
  constructor(project: string, id: number) {
    super(`Work item ${id} in ${project} changed since it was read`);
    this.name = 'RevisionConflictError';
  }
}

export interface WorkItemGateway {
  getWorkItem(project: string, id: number): Promise<WorkItemSnapshot>;
  /** Replaces the tags if the work item is still at `rev`; otherwise throws RevisionConflictError. */
  setTags(project: string, id: number, rev: number, tags: string[]): Promise<WorkItemSnapshot>;
  addComment(project: string, id: number, markdown: string): Promise<void>;
  /** Who most recently added `tag` to the work item, or null if that cannot be determined. */
  whoAddedTag(project: string, id: number, tag: string): Promise<TagAdder | null>;
}

/** A State of a work item type, with the category its process gives it: Proposed, InProgress, Resolved, Completed or Removed. */
export interface WorkItemTypeState {
  name: string;
  category: string;
}

/** A work item's State and owner, as a change the factory made to either left them. */
export interface StateAndOwner {
  project: string;
  id: number;
  rev: number;
  /** `System.WorkItemType`. */
  type: string;
  /** `System.State`. */
  state: string;
  /** Who it is assigned to; null when nobody is. */
  assignedTo: WorkItemPerson | null;
}

/**
 * The State and the owner (Assigned To) of a work item of any type, which the factory sets as
 * the work moves on: what to set is decided in `work-item-states.ts`. Neither change is held to
 * a revision, and each makes a new one.
 */
export interface WorkItemStateGateway {
  /** The States the work item type has, in the order its process lists them, each with its category. Fails for a type the project's process does not have. */
  typeStates(project: string, type: string): Promise<WorkItemTypeState[]>;
  /** Moves the work item to the State. Azure DevOps refuses one its type does not have, or its rules do not allow from where it is: the call then fails, and nothing is changed. */
  setWorkItemState(project: string, id: number, state: string): Promise<StateAndOwner>;
  /** Assigns the work item to the person, by their sign-in name, whoever it was assigned to; to nobody for null. */
  setAssignedTo(project: string, id: number, person: WorkItemPerson | null): Promise<StateAndOwner>;
}

/** A work item read with its State, as a Feature run reads a Feature and each of its children. */
export interface WorkItemWithState extends WorkItemSnapshot {
  /** `System.State`. */
  state: string;
  /** The Acceptance Criteria as plain text, empty when the work item has none. A stand-in that does not keep them leaves them out. */
  acceptanceCriteria?: string;
  /** The work items its Predecessor links name (`System.LinkTypes.Dependency-Reverse`), by ID: those to be done before it. Read for a work item's children (`withChildren`). */
  predecessors?: number[];
  /** The work items its Successor links name (`System.LinkTypes.Dependency-Forward`), by ID: the other end of their Predecessor links to it. */
  successors?: number[];
}

/** A work item and the work items under it. */
export interface WorkItemFamily {
  parent: WorkItemWithState;
  /** Its children of every type, by ID. */
  children: WorkItemWithState[];
}

/** A work item's children, which a Feature run takes its repo from and gives the Feature's owner to (`feature-runs.ts`). */
export interface ChildWorkItemSource {
  /**
   * The work item with its State, and every work item its child links name, whatever their
   * type, by ID: each with its State, its Description, Acceptance Criteria and Repro Steps as
   * text, who it is assigned to, and the work items its Predecessor and Successor links name. A
   * child that was deleted, or that the factory may not read, is left out.
   */
  withChildren(project: string, id: number): Promise<WorkItemFamily>;
}

/** The text of a story as a Feature run's refine proposes it: each as Markdown, or null to leave what the story has. */
export interface StoryText {
  description: string | null;
  acceptanceCriteria: string | null;
}

/** A story's Description and Acceptance Criteria, which starting plan on a Feature writes from what refine proposed (`feature-refiner.ts`). */
export interface StoryTextGateway {
  /**
   * Replaces the work item's Description, its Acceptance Criteria, or both, each kept as
   * Markdown, if the work item is still at `rev`; otherwise throws RevisionConflictError and
   * changes nothing. A text given as null is left as it is, in whatever format it is kept.
   */
  setStoryText(project: string, id: number, rev: number, text: StoryText): Promise<StateAndOwner>;
}

/** Who added a tag, as the work item's history records them. */
export interface TagAdder {
  /** Their Azure DevOps identity, which stays the same whatever they are called; empty when the history gives none. */
  id: string;
  /** The name the list of people allowed to start jobs is matched against: the sign-in name, or the display name when there is none. */
  name: string;
  /** Their name as people read it; empty when the history gives none. */
  displayName: string;
  /** What the history's descriptor says they are: an app (a service principal), a person, or neither. */
  kind: 'app' | 'person' | 'unknown';
}

/** Creates the child Tasks a plan proposes. */
export interface TaskCreator {
  /** Creates a Task under `parentId`, in the parent's area and iteration. Returns the new work item's ID. */
  createChildTask(project: string, parentId: number, title: string): Promise<number>;
}

/**
 * The work item a plan is written into: a child of the item it plans, of the type the settings
 * name (`Plan`), or a child Task where the project's process has no such type. Its state is the
 * plan's: Draft, Approved or Superseded for a Plan.
 */
export interface PlanItem {
  project: string;
  id: number;
  rev: number;
  /** `System.WorkItemType`. */
  type: string;
  title: string;
  /** `System.State`. */
  state: string;
  tags: string[];
  /** The Description: as Markdown when it is kept as Markdown, and as plain text read from its HTML when it is not. */
  description: string;
  /** Whether the Description is kept as Markdown (`multilineFieldsFormat`). */
  markdown: boolean;
  /** Its page in the browser. */
  url: string;
}

/** One change in a work item's history, as the plan's approval is read from it. */
export interface PlanItemChange {
  rev: number;
  /** When it was made (`System.ChangedDate`), as the history gives it; empty when it gives none. */
  at: string;
  /** Who made it, as for a tag (`whoAddedTag`); null when the history names nobody. */
  by: TagAdder | null;
  /** The state it moved the item to, and from; null for a change that left the state alone. */
  state: { from: string | null; to: string } | null;
  /** Whether it changed the plan's text: its Description or its Title. */
  edited: boolean;
  /** True when it changed the Acceptance Criteria, which a plan has none of: a story's history is read for it. Left out, it did not. */
  criteria?: boolean;
}

/** A plan's work item, as it is created. */
export interface NewPlanItem {
  type: string;
  title: string;
  /** The Description, kept as Markdown. */
  markdown: string;
  tags: string[];
  /** Who it is assigned to when it is created, by their sign-in name; left out or null, nobody. */
  assignedTo?: WorkItemPerson | null;
}

/** The work items plans are written into, and the history their approval is read from. */
export interface PlanItemGateway {
  /** The names of the work item types the project's process has. */
  workItemTypes(project: string): Promise<string[]>;
  /** The children of `parentId` of the type, oldest first. */
  childrenOfType(project: string, parentId: number, type: string): Promise<PlanItem[]>;
  /** Creates a child of `parentId` of the item's type, in the parent's area and iteration, with its Description kept as Markdown, in the type's first state. */
  createChild(project: string, parentId: number, item: NewPlanItem): Promise<PlanItem>;
  /** Replaces the Description, kept as Markdown. */
  setDescription(project: string, id: number, markdown: string): Promise<PlanItem>;
  /** Moves the work item to the state. */
  setState(project: string, id: number, state: string): Promise<PlanItem>;
  /** Every change in the work item's history, oldest first. */
  changes(project: string, id: number): Promise<PlanItemChange[]>;
  /** The work items in the project tagged `tag` that have a child of the type in the state, by ID. */
  parentsWithChildIn(project: string, tag: string, child: { type: string; state: string }): Promise<number[]>;
}

export interface TriggerSource {
  /**
   * Work items in `project` that carry a `factory:*` trigger tag. The result may include
   * items that should not start a job; Intake decides that.
   */
  findTriggered(project: string): Promise<WorkItemSnapshot[]>;
}

/** A work item that carries a running tag, with when it last changed. */
export interface RunningWorkItem extends WorkItemSnapshot {
  /** `System.ChangedDate`, in Unix milliseconds; null when Azure DevOps gave none that could be read. */
  changedAt: number | null;
}

export interface RunningTagSource {
  /**
   * Work items in `project` that carry any stage's running tag, or the one older versions
   * set, whether or not a job stands behind them: the stuck-tag repair decides that.
   */
  findRunning(project: string): Promise<RunningWorkItem[]>;
}

/** Everything about a work item that a stage needs to do its job. All text is plain text. */
export interface WorkItemContext {
  workItem: WorkItemSnapshot;
  state: string;
  description: string;
  acceptanceCriteria: string;
  /** A Bug's Repro Steps; empty for a work item type without them, or when none were written. */
  reproSteps: string;
  /** A Bug's System Info: the environment it was seen in. Empty as Repro Steps are. */
  systemInfo: string;
  /** A Bug's Severity as the process names it, such as "2 - High"; empty when it has none. */
  severity: string;
  /** The work item's Priority, a number (1 is the highest in the common processes); null when it has none. */
  priority: number | null;
  /** The person the work item is assigned to, when there is one. `id` is their Azure DevOps identity. */
  assignedTo?: { id: string; name: string } | null;
  /** The most recent comments, oldest first. */
  comments: { author: string; createdAt: string; text: string }[];
  /** How many comments the work item has in total; may exceed `comments.length`. */
  totalComments: number;
  links: { relation: string; id: number; title: string; type: string; state: string }[];
  /**
   * The work item's parent, by its parent link, read whole: shared context such as design and
   * scope is often written once there. Null or left out when it has none, or when the parent
   * could not be read, which `parentUnreadable` then says.
   */
  parent?: ParentWorkItem | null;
  /** The parent link is there but the parent could not be read (deleted, or no permission): its ID and why. */
  parentUnreadable?: { id: number; error: string };
  /**
   * The related work items read whole (`ado/related-items.ts`): those the work item links to
   * other than its parent and its children, requirements first, at most as many as the job's
   * settings say. Left out when there are none.
   */
  related?: RelatedWorkItem[];
  /** The related links that were not read whole, and why. Left out when there are none. */
  relatedNotRead?: RelatedNotRead[];
  /** What could not be learnt of the related items' types or fields, and so was done without, for the job's log. Left out when there is nothing. */
  relatedWarnings?: string[];
  /**
   * The files of the work item and of its parent that a stage is given in its reference
   * folder (`stages/reference-fetch.ts`): attached files, images in the Description and
   * Acceptance Criteria, and linked Wiki pages. Left out when there are none.
   */
  references?: ReferenceLink[];
  /** For a job of a Feature run: what the run adds to the work item, from the run's own record (`stages/feature-refinement.ts`). Left out for any other job. */
  featureRun?: FeatureRunPart;
}

/**
 * What a job of a Feature run is given beyond its work item. In refine, the Feature's own job
 * (`feature`) checks the breakdown, and is given every open story with its text; a story's job
 * refines that story, and is given the titles of the other stories under the Feature. The
 * Feature itself reaches a story's job as its parent. In plan, the Feature's job (`plan`)
 * writes the Feature's design and Build order, and is given every open story still to be
 * built with its text and the Predecessor links between them. In implement (`implement`), each
 * job is one step of one story (`build`): its plan, the independent check of that plan, its
 * implementation, its review, and an address or a fix round; the Feature's own stories are not
 * listed.
 */
export interface FeatureRunPart {
  role: 'feature' | 'story' | 'plan' | 'implement' | 'pull-request';
  /** The Feature's work item. */
  featureId: number;
  /** For the Feature's job, its open stories; for a story's job, the others. By ID. Empty in implement. For the review of the whole Feature, the stories and bugs it built, with their text. */
  stories: FeatureStory[];
  /** In implement: the step of the story the job is, and what it is given for it. Left out in every other phase. */
  build?: StoryBuildPart;
  /**
   * In plan, on a Feature tagged `factory:auto` that its run refined: the section on what refine
   * changed (`refineChangedSection`), which the factory adds at the end of the Plan as written.
   * Left out otherwise.
   */
  refineChanged?: string;
  /** For the Feature's own jobs once its pull request into the default branch is open (`pull-request`): that pull request, and for its review what it is given. */
  pullRequest?: FeaturePullRequestPart;
  /**
   * In implement, for the Feature's own catch-up job between two stories (a fix job,
   * `orchestrator/feature-catch-up.ts`): the Feature branch, which the job checks out, merges
   * the default branch into and pushes to. There is no pull request. Left out otherwise.
   */
  catchUp?: { branch: string };
}

/**
 * What a job of the Feature itself is given in review, address, fix and release notes on a
 * Feature: the Feature's pull request from the Feature branch into the default branch, which it
 * works on in place of the pull request of the work item's own branch (`factory/wi-{id}`). The
 * review of the whole Feature is also given the Feature's Plan and the lower-severity findings
 * each story's own review left (`feature_run_stories.lower_findings`).
 */
export interface FeaturePullRequestPart {
  /** The Feature branch: the pull request's source, which the job checks out and pushes to. */
  branch: string;
  pullRequestId: number;
  /** For the review: the Feature's Plan as approved, its text as it is now; null when there is none or it cannot be read. */
  featurePlan?: { id: number; type: string; text: string } | null;
  /** For the review: the lower-severity findings of each built story's or bug's last review, by work item, in the order they were built. */
  findings?: { id: number; title: string; findings: { severity: 'high' | 'medium' | 'low'; comment: string; file?: string; line?: number }[] }[];
}

/** The steps of a story that implement on a Feature runs as jobs, in the order they first come (`feature-implement.ts`). */
export const STORY_JOB_STEPS = ['plan', 'check', 'implement', 'review', 'address', 'fix'] as const;
export type StoryJobStep = (typeof STORY_JOB_STEPS)[number];

/**
 * What a job of a story in implement on a Feature is given beyond its work item. The story's
 * plan and its check are plan jobs (stage `plan`), told apart by `step`; the others are jobs of
 * their own stage.
 */
export interface StoryBuildPart {
  step: StoryJobStep;
  /** The Feature branch the story is built on and merged into. */
  branch: string;
  /** The Feature's Plan as it was approved: its work item and its text as it is now. Null when it could not be read. */
  featurePlan: { id: number; type: string; text: string } | null;
  /** For the check and implement: the story's plan, as its plan job wrote it. */
  storyPlan?: string;
  /** For the check: the model that wrote the story's plan, as its job recorded it; null when it was not recorded. */
  planModel?: string | null;
  /** For a plan written again because the independent check did not approve the last one (FR-07): that plan, and the check's reasons. */
  rejectedPlan?: { plan: string; reasons: string };
}

/** What a job of a story in implement on a Feature reports for the run to decide by, beside its comment (`feature-implement.ts`). */
export interface StoryStageResult {
  /** The story's plan, as written (Markdown), for its plan job. */
  plan?: string;
  /** The independent check of the story's plan: approved or not, and why. A check whose verdict could not be read is not approved. */
  check?: { approved: boolean; reasons: string };
  /**
   * A review: its findings as the agent listed them, the factory's own included (null when the
   * list could not be read), whether it found every acceptance criterion met (null when it gave
   * no readable verdict), and whether Azure DevOps reported a conflict with the branch the pull
   * request merges into. The commit reviewed is the outcome's `repoCommit`.
   */
  review?: {
    findings: { severity: 'high' | 'medium' | 'low'; comment: string; file?: string; line?: number }[] | null;
    criteriaMet: boolean | null;
    conflict: boolean;
    /** For the review of a whole Feature: what the pull request's pipeline made of the change (`pipelineVerdict`). Its findings are then the agent's alone. */
    pipeline?: 'failed' | 'passed' | 'unknown';
    /**
     * The lowest severity the review posted from (`reviewPostSeverity` as its job had it): the
     * findings at or above it send the pull request back for an address round. High when left out.
     */
    postFrom?: ReviewSeverity;
  };
  /** A stage that changes code: the repo's verification commands passed, or the repo has none. */
  verification?: 'passed' | 'none';
  /**
   * An address job that changed no file, so pushed nothing (it answered the threads, or found
   * none open): the pull request's page, and each thread its answer left for a person with what
   * it wrote there, which is the reply posted in the thread. Left out for a job that pushed.
   */
  unchanged?: { pullRequestUrl: string; left: { threadId: number; text: string }[] };
}

/** A story under a Feature as a job of the Feature's run is given it; its text only for the Feature's own job. */
export interface FeatureStory {
  id: number;
  type: string;
  state: string;
  title: string;
  /** The Description and the Acceptance Criteria as plain text; left out where only the title is given. */
  description?: string;
  acceptanceCriteria?: string;
  /** For plan: the other stories given that this one has a Predecessor link to, by ID, which are built before it. */
  predecessors?: number[];
}

/** A file in Azure DevOps that a stage may be given to read, found on a work item or its parent. */
export interface ReferenceLink {
  /** Whose it is: the work item's own, or its parent's. */
  owner: 'item' | 'parent';
  /** The work item it was found on. */
  ownerId: number;
  /** An attached file, an image placed in the Description or Acceptance Criteria, or a linked Wiki page. */
  kind: 'attachment' | 'image' | 'wiki';
  /** An attachment's or an image's address on the organization; a Wiki page's artifact link (`vstfs:///Wiki/WikiPage/…`). */
  url: string;
  /** The name it goes by: the attachment's name, the image's file name, or the Wiki page's path. */
  name: string;
  /** The size Azure DevOps gives for an attachment, in bytes, when it gives one. */
  size?: number;
}

/** A work item's parent as a stage is given it: its Description and Acceptance Criteria as text, or as the Markdown they are kept in. */
export interface ParentWorkItem {
  id: number;
  type: string;
  state: string;
  title: string;
  description: string;
  acceptanceCriteria: string;
}

/**
 * A related work item as a stage is given it: one the work item links to, other than its parent
 * and its children. Its text is every multi-line field it has a value in, found from what Azure
 * DevOps reports about its type and its fields, as text or as the Markdown it is kept in.
 */
export interface RelatedWorkItem {
  /** The link's name, as Azure DevOps gives it: Related, Successor, Tested By and the like. */
  relation: string;
  id: number;
  type: string;
  state: string;
  /** The category of its state in its type (Proposed, InProgress, Resolved, Completed or Removed); empty when it is not known. */
  stateCategory: string;
  title: string;
  /** True when its type's name matches the job's requirement types: it is given as a requirement the change must satisfy. */
  requirement: boolean;
  /** Its short fields of the process's own (not Azure DevOps's), with a value: a requirement's number, its source, a version. */
  attributes: { name: string; value: string }[];
  /** Its multi-line fields with a value, Description and Acceptance Criteria first, then in its type's order. */
  fields: { name: string; text: string }[];
}

/** A related link not read whole: its work item could not be read, there were more than the limit, or its state is a removed one. */
export interface RelatedNotRead {
  id: number;
  reason: 'unreadable' | 'limit' | 'removed';
  /** Why it could not be read, for the job's log. */
  error?: string;
}

/** What `getContext` reads of the related work items: how many whole, and which types are requirements. */
export interface RelatedOptions {
  /** How many related work items are read whole; 0 reads none. */
  limit: number;
  /** Patterns of type names (`*` for any characters) whose work items are requirements. */
  requirementTypes: readonly string[];
}

export interface WorkItemContextSource {
  /** `related` defaults to the settings' built-in defaults. */
  getContext(project: string, id: number, related?: RelatedOptions): Promise<WorkItemContext>;
  /**
   * The work item's newest comments, at most `max` of them, oldest first, with how many it
   * has in all. A rerun with feedback uses it to read back further than `getContext` does.
   */
  listComments(project: string, id: number, max: number): Promise<Pick<WorkItemContext, 'comments' | 'totalComments'>>;
  /**
   * The work item's Title, Description and Acceptance Criteria as they were at `at`, an ISO
   * time, read from its history (`asOf`), each as `getContext` gives it now. A rerun with
   * feedback compares them with the work item as it is, to tell the agent what changed since
   * its earlier result was posted (bug 749).
   */
  textAsOf(project: string, id: number, at: string): Promise<WorkItemText>;
}

/** A work item's text that a rerun compares with what it was: its title, and its Description and Acceptance Criteria as text or Markdown. */
export interface WorkItemText {
  title: string;
  description: string;
  acceptanceCriteria: string;
}

export interface NewPullRequest {
  project: string;
  repo: string;
  /** Branch names without the `refs/heads/` prefix. */
  sourceBranch: string;
  targetBranch: string;
  title: string;
  /** Markdown, at most `MAX_PULL_REQUEST_DESCRIPTION_CHARS`; a gateway shortens a longer one from its end. */
  description: string;
  workItemId: number;
  /** Whether the pull request is created as a draft, or ready for review. One that already exists is not changed. */
  draft: boolean;
  /** Someone to add as a reviewer when the pull request is opened. */
  reviewer?: { id: string; name: string; required: boolean };
}

export interface PullRequestRef {
  id: number;
  /** Address of the pull request in the browser. */
  url: string;
  /** False when the branch already had an open pull request, which was reused. */
  created: boolean;
  /** What became of the reviewer that was asked for, when one was. */
  reviewer?: 'added' | 'failed';
  /**
   * Whether a pull request created here is linked to its work item: `linked` as Azure DevOps
   * linked it when it was created, `added` when it was not and the gateway added the link
   * itself, `failed` when the link is missing and could not be added. Absent for one that was
   * already open.
   */
  workItemLink?: WorkItemLinkOutcome;
}

/** What became of the link from a pull request the factory created to its work item (`PullRequestRef.workItemLink`). */
export type WorkItemLinkOutcome = 'linked' | 'added' | 'failed';

export interface OpenPullRequest extends PullRequestRef {
  /** The branch the pull request merges into, without the `refs/heads/` prefix. */
  targetBranch: string;
}

export interface PullRequestLocation {
  project: string;
  repo: string;
  pullRequestId: number;
}

/**
 * The states of a comment thread that the factory sets:
 * - `active`: open, waiting for someone. `listOpenThreads` returns it.
 * - `fixed`: resolved, because the code was changed for it.
 * - `closed`: nothing is asked. A report the factory posts is closed from the start, so
 *   that it is on the pull request for people to read and is never listed as open.
 */
export type ThreadStatus = 'active' | 'fixed' | 'closed';

export interface ReviewThread {
  /** Markdown. */
  content: string;
  /** Path of the file in the repo, when the comment is about a specific line. */
  filePath?: string;
  /** Line in the new version of the file. */
  line?: number;
  /** The state the thread starts in; active when left out. */
  status?: ThreadStatus;
}

/** A comment thread on a pull request that nobody has resolved yet. */
export interface OpenReviewThread {
  id: number;
  /** Path of the file in the repo, when the thread is attached to a line. */
  filePath?: string;
  line?: number;
  /** The thread's first comment, which a reply names as the comment it answers. */
  firstCommentId?: number;
  /** What was said, oldest first. */
  comments: { author: string; text: string }[];
}

/** A comment added to a thread that already exists. */
export interface ThreadReply {
  threadId: number;
  /** The comment that is answered: the thread's first. Left out, the gateway takes the first comment's usual number. */
  parentCommentId?: number;
  /** Markdown. */
  content: string;
}

/** Someone asked to review a pull request, with their vote as Azure DevOps holds it. */
export interface PullRequestReviewer {
  /** Their Azure DevOps identity, which stays the same whatever they are called. */
  id: string;
  /** Their name as people read it. */
  name: string;
  /** Their sign-in name, which the list of people allowed to start jobs is written in; empty when Azure DevOps gave none. */
  uniqueName: string;
  /** 10 approved, 5 approved with suggestions, 0 no vote, -5 waiting for author, -10 rejected. */
  vote: number;
}

/**
 * What Azure DevOps last made of merging a pull request into the branch it targets. It works
 * this out by itself, some time after either branch moves, so a pull request reads as `notSet`
 * or `queued` before it reads as `succeeded` or `conflicts`. Only `conflicts` says the branches
 * conflict, and only `succeeded` that they do not.
 */
export const MERGE_STATUSES = ['notSet', 'queued', 'conflicts', 'succeeded', 'rejectedByPolicy', 'failure'] as const;
export type MergeStatus = (typeof MERGE_STATUSES)[number];

/** Where a pull request stands: whether it is still open, how its reviewers have voted, and whether it merges. */
export interface PullRequestState {
  status: 'active' | 'completed' | 'abandoned';
  /** The people asked to review it. Groups are left out: a group's vote is its members'. */
  reviewers: PullRequestReviewer[];
  /** What Azure DevOps last made of merging it; `notSet` when it gave nothing it knows. */
  mergeStatus: MergeStatus;
  /** The head of its branch when Azure DevOps last tried the merge; null when it gave none. */
  sourceCommit: string | null;
  /**
   * The head of the branch it targets when Azure DevOps last tried the merge, and the merge
   * commit it made then, which is what a pipeline run of `refs/pull/<id>/merge` builds. Null
   * when it gave none; left out where it is not known. Azure DevOps does not always try the
   * merge again when only the target branch moves, so both can be older than it (bug 754).
   */
  targetCommit?: string | null;
  mergeCommit?: string | null;
  /** True while it is a draft, which cannot be completed until it is published; left out where it is not known. */
  isDraft?: boolean;
  /** The branch it merges into, without the `refs/heads/` prefix. */
  targetBranch: string;
  /** Who completed or abandoned it, and when, as Azure DevOps records it; null while it is open, or when it names nobody. */
  closed?: { by: { id: string; name: string; uniqueName: string }; at: string } | null;
}

/**
 * How the factory completes a pull request: only one into a Feature branch, which it completes
 * itself once the story clears the bar. A pull request into the default branch is always a
 * person's to complete.
 */
export interface PullRequestCompletion {
  /**
   * The head of the pull request's branch that is merged, as `getState` gave it
   * (`sourceCommit`). Azure DevOps takes it as the commit the completion is for, so that a
   * branch that moved since is not merged unseen.
   */
  sourceCommit: string;
  /**
   * Always false: Azure DevOps is told not to move the linked work items on as it merges (its
   * "Complete associated work items after merging"). A story merged into its Feature's branch
   * is Resolved by the factory, and Closed only when the Feature's pull request into the default
   * branch is completed; left on, Azure DevOps would move it by itself.
   */
  transitionWorkItems: false;
  /** Whether Azure DevOps deletes the pull request's branch once it is merged. */
  deleteSourceBranch: boolean;
}

export interface PullRequestGateway {
  findOpen(location: { project: string; repo: string; sourceBranch: string }): Promise<OpenPullRequest | null>;
  /**
   * The open pull request of the branch: the one it already has, returned as it is, or a new
   * one, created as a draft or ready for review as the request says. `created` tells which.
   * A new one is linked to the work item; `workItemLink` says whether the link is there.
   */
  ensureOpen(request: NewPullRequest): Promise<PullRequestRef>;
  /** Puts a label on a pull request, for people to see. Nothing reads it back. */
  addLabel(location: PullRequestLocation, name: string): Promise<void>;
  /** Reads a pull request by its number, whether or not it is still open. */
  getState(location: PullRequestLocation): Promise<PullRequestState>;
  /**
   * Completes a pull request: asks Azure DevOps to merge it into the branch it targets, with
   * its work items left as they are. Gives back the pull request as Azure DevOps answered,
   * which may still read `active`: it merges after it answers, and `getState` says when it has.
   */
  complete(location: PullRequestLocation, completion: PullRequestCompletion): Promise<PullRequestState>;
  /** Publishes a draft pull request: it is then ready for review, and may be completed. One that is not a draft is left as it is. */
  publish(location: PullRequestLocation): Promise<void>;
  /**
   * Replaces a pull request's description, open or not, with Markdown of at most
   * `MAX_PULL_REQUEST_DESCRIPTION_CHARS` (a longer one is shortened from its end, as `ensureOpen`
   * does). The Feature's pull request has its list of stories and bugs written again this way.
   */
  updateDescription(location: PullRequestLocation, description: string): Promise<void>;
  addThread(location: PullRequestLocation, thread: ReviewThread): Promise<void>;
  /** Adds a comment to an existing thread, under what was already said there. */
  replyToThread(location: PullRequestLocation, reply: ThreadReply): Promise<void>;
  /** Changes the state of an existing thread, for example to `fixed` once its comment has been dealt with. */
  setThreadStatus(location: PullRequestLocation, threadId: number, status: ThreadStatus): Promise<void>;
  /** The comment threads still open on a pull request, oldest first. */
  listOpenThreads(location: PullRequestLocation): Promise<OpenReviewThread[]>;
  /**
   * The files a pull request conflicts in, as Azure DevOps lists them once it has found the
   * merge conflicts (`mergeStatus` is `conflicts`): paths from the root of the repo, without a
   * leading slash, each once. Empty while it lists none.
   */
  listConflicts(location: PullRequestLocation): Promise<string[]>;
  /**
   * Asks Azure DevOps to work the pull request's merge out again, with both branches as they are
   * now (its "Restart merge"). It answers at once; `getState` reads `queued` until the new merge
   * is worked out (bug 754).
   */
  restartMerge(location: PullRequestLocation): Promise<void>;
  /** The commit a branch of the repo is at now, or null when the repo has no such branch. */
  branchHead(location: { project: string; repo: string; branch: string }): Promise<string | null>;
}

export interface BuildInfo {
  id: number;
  /** The run's display number, e.g. `20261123.4`. */
  number: string;
  pipeline: string;
  finished: boolean;
  succeeded: boolean;
  /** Azure DevOps' own word for the outcome, e.g. `failed`, `canceled`, or `inProgress`. */
  result: string;
  /** The commit the run built. For a run on a pull request's merge ref this is the merge commit Azure DevOps made, not a commit of the branch. */
  commit: string;
  /** The full ref the run was queued on, when known: `refs/heads/<branch>`, or `refs/pull/<id>/merge`. */
  ref?: string;
  /** For a run of a pull request's merge commit: the head commit of the pull request's branch that was merged, when Azure DevOps says which. */
  sourceCommit?: string;
}

/** An error or a warning that Azure DevOps recorded on a step of a pipeline run. */
export interface BuildIssue {
  type: 'error' | 'warning';
  message: string;
}

/** A step of a pipeline run that has issues recorded on it. */
export interface BuildStepIssues {
  /** The step's display name. */
  step: string;
  /** Azure DevOps' own word for how the step ended, e.g. `failed` or `succeededWithIssues`; empty when it gave none. */
  result: string;
  issues: BuildIssue[];
}

/** A step of a pipeline run that failed, with the job it ran in and the end of its log (story 712). */
export interface FailedBuildStep {
  /** The step's display name. */
  step: string;
  /** The display name of the job it ran in, such as one of a matrix's platforms; null when Azure DevOps names none. */
  job: string | null;
  /** The errors Azure DevOps recorded on the step. */
  errors: string[];
  /** The last lines of its log, oldest first, without their timestamps; none when it has no log. */
  logTail: string[];
  /** How many lines its log has in all; 0 when it has none, or when no line was asked for, and its log was not read. */
  logLines: number;
  /**
   * The command it ran, as the head of its log shows it (`stepCommand`); null when its log does
   * not show one, as the Bash task's does not (bug 738).
   */
  command: string | null;
}

/** The failed steps of a run that are read, and how many failed in all. */
export interface FailedSteps {
  steps: FailedBuildStep[];
  total: number;
}

export interface BuildGateway {
  /** The most recent pipeline run on any of the given full ref names, or null. */
  latest(project: string, refs: string[]): Promise<BuildInfo | null>;
  /** A text account of why a run failed, for the agent to read. */
  failureLog(project: string, buildId: number): Promise<string>;
  /**
   * The steps of a run that failed, in the order Azure DevOps lists them: at most `limits.steps`
   * of them, each with the job it ran in, its errors, and the last `limits.lines` lines of its
   * log; with no line asked for, no log is read, and a step's command is not known. A run with no
   * timeline (one that stopped before any step ran) has none.
   */
  failedSteps(project: string, buildId: number, limits: { steps: number; lines: number }, signal?: AbortSignal): Promise<FailedSteps>;
  /**
   * The errors and warnings recorded on the steps of a run, whatever its result, in the
   * order Azure DevOps lists the steps. A step with neither is left out. Nothing is
   * shortened here: the caller decides how much to pass on.
   */
  issues(project: string, buildId: number): Promise<BuildStepIssues[]>;
}

/** Who Azure DevOps says a credential belongs to, as `connectionData` names it. */
export interface AccessIdentity {
  id: string;
  name: string;
  /** The sign-in name, empty when Azure DevOps gives none. */
  signIn: string;
  kind: 'app' | 'person' | 'unknown';
}

/**
 * Whether a personal access token's scopes let it write, told by a request that would write
 * and cannot: `granted` when Azure DevOps went past the scope and refused the request itself
 * (400), `refused` when it refused the token for want of the scope (401).
 */
export type WriteScopeAnswer = 'granted' | 'refused';

/** What the scope probes ask a token may change: work items, code, pull request comments, wikis and builds. */
export interface WriteScopes {
  workItems: WriteScopeAnswer;
  code: WriteScopeAnswer;
  pullRequestThreads: WriteScopeAnswer;
  wiki: WriteScopeAnswer;
  builds: WriteScopeAnswer;
}

/** A write permission an identity has: in a project, or in one repo or area node of it. */
export interface WritePermission {
  project: string;
  /** The repo, for a permission on one repo; null otherwise. */
  repo: string | null;
  /** The area node's path below the project's root area (`Team\Web`), for a permission on a child area; null otherwise. */
  area: string | null;
  /** What it may do, as Azure DevOps names the permission: "Contribute", "Edit work items in this node". */
  permission: string;
}

/**
 * How far a search of write permissions has got, kept up as it goes, so a caller that runs out
 * of time can still say what was found, and how much was left.
 */
export interface PermissionSearch {
  /** The write permissions found so far. */
  found: WritePermission[];
  /** How many projects there are to check; null until they are listed. */
  projects: number | null;
  /** How many of them have been checked in full. */
  checked: number;
  /** What could not be looked at in full, each a sentence. */
  unchecked: string[];
}

/**
 * What the reader credential's check asks Azure DevOps about whoever the credential belongs
 * to (`credentials/reader-access.ts` decides from the answers). Every call reads or is refused:
 * none writes anything.
 */
export interface AccessGateway {
  /** Who the credential belongs to; null when Azure DevOps named nobody. */
  whoAmI(): Promise<AccessIdentity | null>;
  /** For a personal access token: whether its scopes let it change work items, code, pull request comments, wikis and builds. */
  writeScopes(): Promise<WriteScopes>;
  /**
   * The write permissions the identity has on the projects it can see, their repos and their
   * area nodes; none for a reader. It may stop once it has found some: it says whether the
   * identity can write, not everything it may do. `search` is kept up as it goes.
   */
  writePermissions(search?: PermissionSearch): Promise<WritePermission[]>;
}

export interface Usage {
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  numTurns: number;
}

export type StageOutcome =
  | {
      status: 'succeeded';
      /** Markdown posted to the work item as the stage's result. */
      summary: string;
      sessionId?: string;
      branch?: string;
      pullRequestId?: number;
      repoCommit?: string;
      promptVersion?: string;
      model?: string;
      usage?: Partial<Usage>;
      /**
       * True when a fix merged the branch the pull request targets into its branch and pushed
       * the merge, or found it already merged: the work item's `factory:conflict` tag goes.
       */
      mergedTarget?: boolean;
      /** For a plan written into a work item of its own: which, its revision once written and its page, and whether it is approved by its state or by the tag. */
      plan?: { id: number; type: string; rev: number; url: string; approval: 'state' | 'tag'; state?: string; superseded?: { id: number; type: string } | null };
      /**
       * For a story's refine job in a Feature run: what the job has for the story. `comment` is
       * false when it found the story ready as it is, and `summary` is then not posted;
       * `proposal` is the story's text as proposed, with the revision the job read the story
       * at, or null when it proposes none.
       */
      refinement?: { comment: boolean; proposal: (StoryText & { rev: number }) | null };
      /** For a job of a story in implement on a Feature, and the verification of any stage that changes code: what the run decides by. */
      story?: StoryStageResult;
    }
  | {
      status: 'failed';
      error: string;
      /**
       * Why it failed, when known, e.g. `rate_limit` or `error_max_turns`. The worker
       * puts a job back in the queue, instead of failing it, when a usage limit was hit.
       */
      reason?: string;
      sessionId?: string;
      repoCommit?: string;
      promptVersion?: string;
      model?: string;
      usage?: Partial<Usage>;
      /**
       * For a change that failed the repo's holdout suite: everything its commands printed,
       * which is kept with the job for operators and administrators alone. `error` says only
       * that the suite failed (`stages/holdout.ts`); this is never posted or given to an agent.
       */
      holdoutOutput?: string;
    };

/** What the worker knows of what follows a finished job, for its message in chat. */
export interface FinishedAfter {
  /** True when the item is left for a person to move on (`factory:awaiting-review`); false when the factory carries on by itself, or the job did not succeed. */
  awaitingPerson: boolean;
  /** For a plan job that kept its plan in a work item of its own: as the stage's outcome gives it. */
  plan: { id: number; type: string; rev: number; url: string; approval: 'state' | 'tag' } | null;
  /** True when `factory:auto` carries a Feature's run on from this job's phase by itself (story 680): its message says so, not that a person is needed. */
  chained?: boolean;
}

/**
 * How a job of a Feature run ended, as the worker tells the run. `comment` is what the worker
 * would have posted on the job's work item: the stage's result with the link to the job, or
 * the notice that it failed or was cancelled. Null for a story's job that has nothing to say.
 */
export type FeatureJobEnd =
  | {
      status: 'succeeded';
      comment: string | null;
      proposal: (StoryText & { rev: number }) | null;
      /** For a plan written into a work item of its own (the Feature's Plan): which, as `FinishedAfter.plan` gives it. Left out for any other job. */
      plan?: FinishedAfter['plan'];
      /** For a job of a story in implement: what the stage reports for the run to decide by. Left out when it reports nothing. */
      story?: StoryStageResult;
      /** The pull request the job opened, updated or acted on, when there is one. */
      pullRequestId?: number;
      /** The commit the job checked out (for a review, the commit reviewed). */
      repoCommit?: string;
    }
  | { status: 'failed' | 'cancelled'; comment: string; /** Why it failed, when the stage said (`StageOutcome.reason`). */ reason?: string };

/** The Feature runs' part in a job of theirs (`jobs.feature_run_id`): what the job says, the Feature's tags and what follows are the run's (`feature-refiner.ts`). */
export interface FeatureRunJobs {
  /** Told that a job of a Feature run ended, once its record is stored. It posts what belongs on the job's work item, keeps a story's proposal, and ends the phase when this was its last job. */
  jobEnded(job: JobRow, end: FeatureJobEnd): Promise<void>;
}

/**
 * What a stage tells the worker while it runs. A stage tells it only of a wait after which
 * nothing heavy follows: no agent run, and none of the repo's commands. The worker gives the
 * job's place to another job from the first such wait, and the job takes none back.
 */
export interface StageProgress {
  /**
   * Told that the job now waits for something outside the factory, and for what, and told again
   * when what it waits for changes; told null when the wait is over, however it ended. It never
   * rejects.
   */
  waiting(waitingFor: JobWaitingFor | null): Promise<void>;
}

export interface StageRunner {
  /**
   * Runs one stage for one job, with the settings the worker read for it when it started
   * (`settings`), which hold for the whole run. Must stop promptly when `signal` aborts.
   * `progress` is the worker's, for a stage that waits (`StageProgress`); without it nothing is told.
   */
  run(job: JobRow, workItem: WorkItemSnapshot, signal: AbortSignal, settings: JobSettings, progress?: StageProgress): Promise<StageOutcome>;
}

/**
 * What the discovery tools read of Azure DevOps (story 897), with the reader identity's
 * credential: searches across the organization, a work item, the repos, and a file or a folder
 * at a commit. Only reads: nothing here changes anything. A refusal (401, 403, 404 and the like)
 * is thrown with its `status`, as every gateway's is; what is merely not there once the commit
 * is found is an answer of its own (`DiscoveredFile`, `DiscoveredFolder`).
 */
export interface DiscoveryGateway {
  /** Code Search, in the whole organization or in one project, and in one repo of it. */
  searchCode(search: { text: string; project?: string; repo?: string; top: number }, signal?: AbortSignal): Promise<CodeSearchAnswer>;
  /** Work item search, in the whole organization or in one project. */
  searchWorkItems(search: { text: string; project?: string; top: number }, signal?: AbortSignal): Promise<WorkItemSearchAnswer>;
  /** A work item read whole, wherever its project is, with its links. */
  readWorkItem(id: number, signal?: AbortSignal): Promise<DiscoveredWorkItem>;
  /**
   * A work item as it was at a revision, read whole as `readWorkItem` reads it now, with its links
   * (story 898: the revision a plan's source pins). A revision it never had is refused (404).
   */
  readWorkItemAt(id: number, rev: number, signal?: AbortSignal): Promise<DiscoveredWorkItem>;
  /** The repos of one project, or of every project the identity may read. */
  listRepos(project: string | null, signal?: AbortSignal): Promise<DiscoveredRepo[]>;
  /** A file of a repo at a branch, a tag or a commit (its default branch without `ref`), at most `maxBytes` of it. */
  readFile(at: { project: string; repo: string; path: string; ref: string | null; maxBytes: number }, signal?: AbortSignal): Promise<DiscoveredFile>;
  /** The files and folders in a folder of a repo, one level down, at a branch, a tag or a commit (its default branch without `ref`). */
  listFolder(at: { project: string; repo: string; path: string; ref: string | null }, signal?: AbortSignal): Promise<DiscoveredFolder>;
  /** Wiki search, in the whole organization or in one project: project wikis and code wikis alike (story 994). */
  searchWiki(search: { text: string; project?: string; top: number }, signal?: AbortSignal): Promise<WikiSearchAnswer>;
  /**
   * A page of a wiki of a project, by its page path, with the paths of the pages under it; the
   * project's own wiki when `wiki` is null. A page that is not there, or a project with no wiki of
   * its own, is an answer; a wiki that is not there is refused (404).
   */
  readWikiPage(at: { project: string; wiki: string | null; path: string }, signal?: AbortSignal): Promise<DiscoveredWikiPage>;
  /** A project's pipeline runs, newest queued first: of one pipeline by its ID, or of all; on one branch (a full ref), or any; of one result, or any. */
  listPipelineRuns(query: { project: string; pipeline: number | null; branch: string | null; result: string | null; top: number }, signal?: AbortSignal): Promise<DiscoveredRun[]>;
  /**
   * A pipeline run of a project by its ID, with its failed steps as `BuildGateway.failedSteps` reads
   * them (at most `steps`, each with the last `lines` lines of its log, and no log read at all for
   * 0), and why Azure DevOps refused to start it, if it did. A run that is not there is refused (404).
   */
  readPipelineRun(at: { project: string; run: number; steps: number; lines: number }, signal?: AbortSignal): Promise<DiscoveredRunDetail>;
  /** A repo's pull requests, newest first: of one status or all, and only those whose title holds `title`, any case, when it is given. */
  listPullRequests(query: { project: string; repo: string; status: PullRequestStatusFilter; title: string | null; top: number }, signal?: AbortSignal): Promise<DiscoveredPullRequest[]>;
  /** A pull request of a repo by its ID, with its whole description, its reviewers and the threads people wrote, as Azure DevOps lists them. */
  readPullRequest(at: { project: string; repo: string; id: number }, signal?: AbortSignal): Promise<DiscoveredPullRequestDetail>;
  /** A work item's comments, wherever its project is, newest first: at most `top` of them, and how many it has in all. */
  readWorkItemComments(id: number, top: number, signal?: AbortSignal): Promise<DiscoveredComments>;
}

/** A page of a wiki that wiki search found, by the page path `readWikiPage` takes, with the passages that matched, without the search's highlighting. */
export interface WikiSearchHit {
  project: string;
  wiki: string;
  path: string;
  highlights: string[];
}
export type WikiSearchAnswer = SearchAnswer<WikiSearchHit>;

/** A wiki page read, or why it was not: no such page in the wiki, or no wiki of the project's own. */
export type DiscoveredWikiPage =
  | { kind: 'page'; project: string; wiki: string; path: string; content: string; subPages: string[] }
  | { kind: 'missing'; project: string; wiki: string; path: string }
  | { kind: 'no-wiki'; project: string; wikis: string[] };

/** A pipeline run as discovery lists it. Times are as Azure DevOps gives them (ISO, UTC); `result` is null until it finishes. */
export interface DiscoveredRun {
  id: number;
  number: string;
  pipeline: { id: number; name: string };
  status: string;
  result: string | null;
  /** The full ref it ran on, such as `refs/heads/main` or `refs/pull/7/merge`. */
  branch: string | null;
  commit: string | null;
  reason: string | null;
  queued: string | null;
  finished: string | null;
}

/** A pipeline run read by its ID: what it is, its failed steps, and what Azure DevOps refused to start it for. */
export interface DiscoveredRunDetail extends DiscoveredRun {
  failed: FailedSteps;
  refused: BuildIssue[];
}

/** Which pull requests a list gives, by their status. */
export type PullRequestStatusFilter = 'active' | 'completed' | 'abandoned' | 'all';

/** A pull request as discovery lists it. */
export interface DiscoveredPullRequest {
  id: number;
  project: string;
  repo: string;
  title: string;
  /** `active`, `completed` or `abandoned`. */
  status: string;
  isDraft: boolean;
  author: string;
  /** The branches, without `refs/heads/`. */
  source: string;
  target: string;
  created: string | null;
  closed: string | null;
}

/** A comment of a pull request's thread, as discovery reads it: who wrote it, by display name, and its text. */
export interface DiscoveredThreadComment {
  author: string;
  text: string;
}

/** A pull request read by its ID: its whole description, its reviewers' votes, and the threads people wrote, each with its status and where it is. */
export interface DiscoveredPullRequestDetail extends DiscoveredPullRequest {
  description: string;
  reviewers: { name: string; vote: number }[];
  threads: { id: number; status: string | null; filePath: string | null; line: number | null; comments: DiscoveredThreadComment[] }[];
}

/** A work item's comments as discovery reads them, newest first, as text; `total` is how many it has in all. */
export interface DiscoveredComments {
  id: number;
  project: string;
  total: number;
  comments: { author: string; created: string; text: string }[];
}

/** A search's answer: how many there are in all, those given, and the service's information code (0 for a full answer). */
interface SearchAnswer<T> {
  total: number;
  hits: T[];
  infoCode: number;
}

/** A file Code Search found: where it is, on which branch at which commit, and how many matches it holds. */
export interface CodeSearchHit {
  project: string;
  repo: string;
  path: string;
  branch: string | null;
  commit: string | null;
  matches: number;
}
export type CodeSearchAnswer = SearchAnswer<CodeSearchHit>;

/** A work item that work item search found, with the passages that matched, without the search's highlighting. */
export interface WorkItemSearchHit {
  id: number;
  project: string;
  type: string;
  state: string;
  title: string;
  highlights: string[];
}
export type WorkItemSearchAnswer = SearchAnswer<WorkItemSearchHit>;

/** A work item as discovery reads it: what a stage is given of a related work item (`relatedContent`), and its links. */
export interface DiscoveredWorkItem extends Pick<RelatedWorkItem, 'id' | 'type' | 'state' | 'stateCategory' | 'title' | 'attributes' | 'fields'> {
  project: string;
  rev: number;
  /** Its links: to a work item by its ID, with what that item is where it could be read, and to anything else by its address. */
  links: DiscoveredLink[];
}

/** A link of a work item discovery read: its name, and the work item it leads to or the address of what else it leads to. */
export interface DiscoveredLink {
  relation: string;
  id: number | null;
  url: string;
  title?: string;
  type?: string;
  state?: string;
}

/** A repo as discovery lists it. */
export interface DiscoveredRepo {
  project: string;
  name: string;
  /** Its default branch, without `refs/heads/`; null for an empty repo. */
  defaultBranch: string | null;
}

/** What a branch, a tag or a commit was found to be: its kind, its name (the default branch's for none given), and the commit. */
export interface ResolvedRef {
  kind: 'branch' | 'tag' | 'commit';
  name: string;
  commit: string;
}

/** Where discovery read, once the ref was found: the repo, the path, and the commit. */
export interface ReadAt {
  project: string;
  repo: string;
  path: string;
  ref: ResolvedRef;
}

/** A ref that is no branch, tag or commit of the repo, or a repo with no default branch. */
export interface NoRef {
  kind: 'no-ref';
  project: string;
  repo: string;
  /** The ref as given; null for the default branch of a repo that has none. */
  ref: string | null;
}

/** A file read at a commit, or why it was not. `text` is null for a file that is not text. */
export type DiscoveredFile = (ReadAt & { kind: 'file'; bytes: number; text: string | null }) | (ReadAt & { kind: 'folder' | 'missing' }) | (ReadAt & { kind: 'too-large'; maxBytes: number }) | NoRef;

/** A folder listed at a commit, or why it was not. */
export type DiscoveredFolder = (ReadAt & { kind: 'folder'; entries: { path: string; folder: boolean }[] }) | (ReadAt & { kind: 'file' | 'missing' }) | NoRef;
