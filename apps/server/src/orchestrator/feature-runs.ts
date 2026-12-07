// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { literalText } from '../stages/feedback.js';
import { notStartedLead } from './notices.js';
import type { TagAdder, WorkItemPerson, WorkItemTypeState, WorkItemWithState } from './ports.js';
import { findWorkItemRepo } from './repo-reference.js';
import { AUTO_TAG, STATUS_TAGS, TRIGGER_TAGS } from './tags.js';
import { isRunning, tagsOnCancel, tagsOnClaim, tagsOnFailure } from './transitions.js';
import type { TriggerPermission } from './trigger-permission.js';
import { categoryOf, isResolvedState, STATE_CATEGORIES } from './work-item-states.js';

/**
 * The decisions of a Feature run: which phase a tag on a Feature asks for, which of its
 * children the run is about, which repo it works in, who owns it, whether it may start, and
 * what the factory says and tags when it does not. Nothing here talks to Azure DevOps or the
 * database: `feature-run-intake.ts` reads, asks this module, and acts.
 *
 * A Feature run is the factory taking a whole Feature from tags on the Feature itself. The
 * stage tags a story takes are, on a Feature, the phases of its run.
 */

/**
 * The phases of a Feature run, in the order a run goes through them. Each is asked for with
 * the trigger tag of the stage it is named after (`TRIGGER_TAGS`), and carries that stage's
 * running tag while it runs. Triage and test are not phases: on a Feature their tags are
 * handled as on any other work item.
 */
export const FEATURE_PHASES = ['refine', 'plan', 'implement', 'review', 'address', 'fix', 'release-notes'] as const;
export type FeaturePhase = (typeof FEATURE_PHASES)[number];

/** Where a Feature run stands: a phase is running, it waits for a person, it stopped on a failure, or it is finished. */
export const FEATURE_RUN_STATES = ['running', 'waiting', 'stopped', 'finished'] as const;
export type FeatureRunState = (typeof FEATURE_RUN_STATES)[number];

/**
 * A child story or bug of a Feature, as a Feature run last read it: what the run decides by,
 * kept with the run (`feature_runs.children`) so that a later read can tell a child that was
 * added since.
 */
export interface FeatureRunChild {
  id: number;
  /** `System.WorkItemType`, as Azure DevOps spells it. */
  type: string;
  kind: ChildKind;
  title: string;
  /** `System.State`. */
  state: string;
  /** False for one that is finished or removed (its State's category is Completed or Removed), which the run leaves alone. */
  open: boolean;
  /** True for one whose State is its type's Resolved State or in the Resolved category (`isResolvedState`): built, and waiting to be closed. It is still open. Left out for any other. */
  resolved?: boolean;
  /** The repo it names, as written (`findWorkItemRepo`); null when it names none. */
  repo: string | null;
  /** The sign-in name of whoever it was assigned to when it was read; null for nobody. */
  assignedTo: string | null;
}

/** A job a phase of a run queued, with the work item it is for: the Feature itself, or one of its children (`feature_runs.phase_jobs`). */
export interface FeaturePhaseJob {
  workItemId: number;
  jobId: string;
}

/** Where a story's proposal from refine stands (`feature_proposals.status`): waiting to be applied, written to its story, left out, or taken back by a later refine. */
export const FEATURE_PROPOSAL_STATUSES = ['pending', 'applied', 'skipped', 'withdrawn'] as const;
export type FeatureProposalStatus = (typeof FEATURE_PROPOSAL_STATUSES)[number];

const lower = (text: string) => text.trim().toLowerCase();

/** True for a work item of the type Feature, which Agile, Scrum and CMMI all have under that name. */
export const isFeature = (type: string): boolean => lower(type) === 'feature';

/** What a tag on a Feature asks for. */
export interface FeatureTrigger {
  phase: FeaturePhase;
  /** The tag as written on the Feature, to take off when the phase is claimed. */
  tag: string;
  /** True when the Feature also carries `factory:auto`. */
  auto: boolean;
}

/**
 * The phase a Feature's tags ask for, or null when they ask for none or the factory is
 * already working on the Feature (it carries a running tag). With several phase tags, the
 * earliest phase of a run wins and the others stay for the next poll. `factory:auto` asks for
 * nothing by itself, as on a story: it goes beside a phase tag.
 */
export function featureTrigger(tags: string[]): FeatureTrigger | null {
  if (isRunning(tags)) {
    return null;
  }
  for (const phase of FEATURE_PHASES) {
    const tag = tags.find((each) => lower(each) === TRIGGER_TAGS[phase]);
    if (tag !== undefined) {
      return { phase, tag, auto: tags.some((each) => lower(each) === AUTO_TAG) };
    }
  }
  return null;
}

/**
 * The names of the work item types a Feature run takes for a story, in the stock processes:
 * Agile's User Story, Scrum's Product Backlog Item, CMMI's Requirement and Basic's Issue.
 * Children of any other type (a Task, a Test Case, the factory's own Plan) are not the run's.
 */
export const STORY_TYPES: readonly string[] = ['User Story', 'Product Backlog Item', 'Requirement', 'Issue'];
/** The name of the type a Feature run takes for a bug. */
export const BUG_TYPES: readonly string[] = ['Bug'];

export type ChildKind = 'story' | 'bug';

/** Whether a child of this type is a story or a bug to a Feature run, or neither (null). */
export function childKind(type: string): ChildKind | null {
  const name = lower(type);
  return STORY_TYPES.some((each) => lower(each) === name) ? 'story' : BUG_TYPES.some((each) => lower(each) === name) ? 'bug' : null;
}

/**
 * A Feature's children as a run takes them: its stories and bugs, by ID, each with the repo it
 * names and whether it is still open. `statesOf` gives a type's States with their categories,
 * and none for a type whose States could not be read, which is then judged by Agile's
 * (`categoryOf`). A child whose State its type does not list is taken to be open.
 */
export function runChildren(children: readonly WorkItemWithState[], statesOf: (type: string) => readonly WorkItemTypeState[]): FeatureRunChild[] {
  return children
    .flatMap((child): FeatureRunChild[] => {
      const kind = childKind(child.type);
      if (kind === null) {
        return [];
      }
      const category = categoryOf(statesOf(child.type), child.state);
      return [
        {
          id: child.id,
          type: child.type,
          kind,
          title: child.title,
          state: child.state,
          open: category === null || ![STATE_CATEGORIES.completed, STATE_CATEGORIES.removed].some((done) => lower(done) === lower(category)),
          ...(isResolvedState(statesOf(child.type), child.state) ? { resolved: true } : {}),
          repo: findWorkItemRepo(child)?.name ?? null,
          assignedTo: child.assignedTo?.signIn ?? null,
        },
      ];
    })
    .sort((a, b) => a.id - b.id);
}

/** A repo's name as two spellings of it are told to be the same. */
export const repoKey = (name: string): string => lower(name);

/** The repos the open children name, each once, as first written. */
export function namedRepos(children: readonly FeatureRunChild[]): string[] {
  const seen = new Map<string, string>();
  for (const child of children) {
    if (child.open && child.repo !== null && !seen.has(repoKey(child.repo))) {
      seen.set(repoKey(child.repo), child.repo);
    }
  }
  return [...seen.values()];
}

/** The repos the children name, as the settings know them: by `repoKey`, the stored name of one that is switched on, and null for any other. */
export type ResolvedRepos = ReadonlyMap<string, string | null>;

/**
 * The repo of a run, by the one-repo rule: the one repo its open stories and bugs name, as the
 * settings store its name. Otherwise why there is none: they name none, they name more than
 * one, or the one they name is not switched on.
 */
export type RunRepo = { kind: 'one'; repo: string } | { kind: 'not-enabled'; named: string } | { kind: 'none' } | { kind: 'several' };

/** The repo a child names as the run knows it: the stored name when it is switched on, else as written. */
const repoOf = (child: FeatureRunChild, resolved: ResolvedRepos): string | null => (child.repo === null ? null : (resolved.get(repoKey(child.repo)) ?? child.repo));

/**
 * Applies the one-repo rule. Two spellings that the settings resolve to the same repo are one
 * repo; a name that is not switched on is told from another by `repoKey`. A child that names
 * no repo does not count against the rule: it is built in the run's repo.
 */
export function runRepo(children: readonly FeatureRunChild[], resolved: ResolvedRepos): RunRepo {
  const groups = childrenByRepo(children, resolved).filter((group) => group.repo !== null);
  if (groups.length === 0) {
    return { kind: 'none' };
  }
  if (groups.length > 1) {
    return { kind: 'several' };
  }
  const named = groups[0]!.children[0]!.repo!;
  const stored = resolved.get(repoKey(named)) ?? null;
  return stored === null ? { kind: 'not-enabled', named } : { kind: 'one', repo: stored };
}

/**
 * The open children by the repo each names, in the order the repos are first named, with those
 * that name none last: what a refusal lists.
 */
export function childrenByRepo(children: readonly FeatureRunChild[], resolved: ResolvedRepos): { repo: string | null; children: FeatureRunChild[] }[] {
  const groups = new Map<string, { repo: string | null; children: FeatureRunChild[] }>();
  for (const child of children.filter((each) => each.open)) {
    const repo = repoOf(child, resolved);
    const key = repo === null ? '' : `repo:${repoKey(repo)}`;
    const group = groups.get(key) ?? { repo, children: [] };
    group.children.push(child);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => Number(a.repo === null) - Number(b.repo === null));
}

/**
 * Why a phase tag on a Feature starts nothing. `plan-unreadable`: `factory:implement` would build
 * from the Plan as written (`takesWrittenPlan`), and its Build order cannot be read.
 */
export type FeatureRefusal = 'not-allowed' | 'no-repo-reference' | 'several-repos' | 'repo-not-enabled' | 'auto-not-allowed' | 'plan-unreadable';

/** A start that may go ahead: in which repo, under whose name, and what let it through, as `triggerPermission` says. */
export type StartDecision = { start: true; repo: string; startedBy: string; allowedBy: 'on-the-list' | 'the-factory-itself' } | { start: false; reason: FeatureRefusal };

/**
 * Whether a run may start, or carry on, from a phase tag. In this order: whoever added the tag
 * must be allowed to start jobs, as for a story (`permission`); the children must name one
 * repo that is switched on; and a Feature tagged `factory:auto` needs the repo's settings to
 * allow that (`autoAllowed`, which is not looked at otherwise).
 */
export function decideStart(input: { permission: TriggerPermission; repo: RunRepo; auto: boolean; autoAllowed: boolean }): StartDecision {
  const { permission, repo } = input;
  if (!permission.allowed) {
    return { start: false, reason: 'not-allowed' };
  }
  switch (repo.kind) {
    case 'none':
      return { start: false, reason: 'no-repo-reference' };
    case 'several':
      return { start: false, reason: 'several-repos' };
    case 'not-enabled':
      return { start: false, reason: 'repo-not-enabled' };
    case 'one':
      return input.auto && !input.autoAllowed ? { start: false, reason: 'auto-not-allowed' } : { start: true, repo: repo.repo, startedBy: permission.startedBy, allowedBy: permission.why };
  }
}

/**
 * Who owns a run: whoever the Feature is assigned to, and for a Feature assigned to nobody,
 * the person who started the run by adding the tag. Null when there is neither: the tag's
 * adder is not known, or is an app (the factory's own), which owns nothing.
 */
export function runOwner(feature: { assignedTo?: WorkItemPerson | null }, starter: TagAdder | null): WorkItemPerson | null {
  if (feature.assignedTo) {
    return feature.assignedTo;
  }
  return starter !== null && starter.kind !== 'app' ? { id: starter.id, name: starter.displayName || starter.name, signIn: starter.name } : null;
}

/**
 * The work items a run assigns to its owner, by ID: the Feature when it is assigned to nobody,
 * then every open child that is not the owner's already. At the start of a run (`known` null)
 * that is every such child, whoever it was assigned to. Afterwards it is only a child the run
 * has not read before (not among `known`, the children as last read): one a person assigned to
 * someone else during the run is left as they made it.
 */
export function ownerAssignments(input: { feature: { id: number; assignedTo?: WorkItemPerson | null }; children: readonly FeatureRunChild[]; owner: WorkItemPerson | null; known: readonly number[] | null }): number[] {
  const { owner, known } = input;
  if (owner === null) {
    return [];
  }
  const children = input.children.filter((child) => child.open && (child.assignedTo === null || lower(child.assignedTo) !== lower(owner.signIn)) && (known === null || !known.includes(child.id)));
  return [...(input.feature.assignedTo ? [] : [input.feature.id]), ...children.map((child) => child.id)];
}

/** A child as a comment lists it: its number, which Azure DevOps shows as a link, and its title. */
const listed = (child: FeatureRunChild) => `#${child.id} ${literalText(child.title)}`;

/** How a repo is fixed, as each refusal ends: where the line goes, and the tag to add again. */
const REPO_LINE = 'a line such as `Repo: <name>` in the description (on a bug, in the Repro Steps), or a link to the repo';

/**
 * Why a phase was not started for want of one repo that is switched on, with the open stories
 * and bugs listed by the repo each names, those that name none included. `reposSentence` says
 * which repos are switched on, as a story's refusal does. `name` is what the deployment calls
 * the factory.
 */
export function repoRefusalComment(input: { name: string; phase: FeaturePhase; tag: string; repo: Exclude<RunRepo, { kind: 'one' }>; children: readonly FeatureRunChild[]; resolved: ResolvedRepos; reposSentence: string }): string {
  const { repo, tag } = input;
  const lead = notStartedLead(input.name, input.phase);
  const groups = childrenByRepo(input.children, input.resolved);
  const list = groups.map((group) => `- ${group.repo === null ? 'No repo named' : `\`${group.repo}\``}: ${group.children.map(listed).join('; ')}`);
  if (groups.length === 0) {
    return [
      `${lead}: this Feature has no child story or bug that is still open, and a Feature run takes its repo from them.`,
      '',
      `Add the Feature's stories as its children, each with ${REPO_LINE}, then re-add the \`${tag}\` tag.`,
      input.reposSentence,
    ].join('\n');
  }
  switch (repo.kind) {
    case 'none':
      return [
        `${lead}: none of the stories and bugs under this Feature says which repo it is for, and a Feature run takes its repo from them.`,
        '',
        ...list,
        '',
        `Give each ${REPO_LINE}, then re-add the \`${tag}\` tag.`,
        input.reposSentence,
      ].join('\n');
    case 'several':
      return [
        `${lead}: the stories and bugs under this Feature name more than one repo, and a Feature run works in one repo.`,
        '',
        ...list,
        '',
        `Make them all name the same repo, or move the ones for another repo to a Feature of their own, then re-add the \`${tag}\` tag.`,
      ].join('\n');
    case 'not-enabled':
      return [
        `${lead}: the stories and bugs under this Feature name the repo "${repo.named}", which is not switched on in the factory's settings for this project.`,
        '',
        ...list,
        '',
        `Correct the name in their descriptions (on a bug, in the Repro Steps), or have the repo switched on, then re-add the \`${tag}\` tag.`,
        input.reposSentence,
      ].join('\n');
  }
}

/**
 * What a phase tag on a Feature is answered with while its phase is not built: the run is on
 * record, and the phase itself did nothing. Each phase's story takes this answer away for its
 * phase (`feature-phases.ts`).
 */
export const phaseNotAvailableComment = (name: string, phase: FeaturePhase, tag: string, repo: string) =>
  [
    `${notStartedLead(name, phase)}: on a Feature, this phase is not available yet.`,
    '',
    `The Feature's run is on record, for the repo "${repo}", and the \`${tag}\` tag was taken off. The phase itself did nothing: no job was started. On a story or a bug the tag works as before.`,
  ].join('\n');

/** The comment on a Feature that says which work items could not be assigned to the run's owner, with what Azure DevOps answered. */
export function ownerNotSetComment(name: string, owner: WorkItemPerson, failures: readonly { id: number; error: string }[]): string {
  const reasons = [...new Set(failures.map((failure) => failure.error))];
  return [
    `${literalText(name)} could not assign ${failures.map((failure) => `#${failure.id}`).join(', ')} to ${literalText(owner.name)}, and went on without that.`,
    '',
    ...reasons,
    '',
    `Assign ${failures.length === 1 ? 'it' : 'them'} by hand if ${literalText(owner.name)} should own ${failures.length === 1 ? 'it' : 'them'}.`,
  ].join('\n');
}

/** Tags once a phase tag was answered without its phase starting: the tag goes, and nothing else changes. */
export const tagsOnPhaseNotAvailable = (tags: string[], tag: string): string[] => tags.filter((each) => lower(each) !== lower(tag));

/**
 * The Feature's tags for where its run stands, which follow a story's: the phase's running tag
 * while it runs (as a claim leaves them, the phase's trigger gone), `factory:awaiting-review`
 * while it waits for a person, `factory:failed` when it stopped, and `factory:done` once it is
 * finished. Whatever the run's state was before, its status tags go.
 */
export function featureTags(tags: string[], phase: FeaturePhase, state: FeatureRunState): string[] {
  switch (state) {
    case 'running':
      return tagsOnClaim(tags, phase);
    case 'waiting':
      return [...tagsOnCancel(tags), STATUS_TAGS.awaitingReview];
    case 'stopped':
      return tagsOnFailure(tags);
    case 'finished':
      return [...tagsOnCancel(tags), STATUS_TAGS.done];
  }
}
