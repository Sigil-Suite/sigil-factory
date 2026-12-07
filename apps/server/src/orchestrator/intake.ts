// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { AdoCredentialChoice, Stage } from '@sigil-factory/shared';
import type { JobRepository } from '../db/jobs.js';
import type { JobRow } from '../db/schema.js';
import type { Logger } from '../logger.js';
import type { BuiltFrom } from '../stages/plan-items.js';
import { FeatureRunIntake, type FeatureApprovalDecision, type FeatureRunDecision, type FeatureRunDependencies } from './feature-run-intake.js';
import { runRetry } from './feature-progress.js';
import { FEATURE_PHASES, featureTrigger, isFeature, type FeaturePhase, type FeatureRefusal } from './feature-runs.js';
import { factoryAutoRefusal, factoryNameFrom, notAllowedComment, notQueuedComment, notStartedLead, type FactoryName } from './notices.js';
import { RevisionConflictError, type TagAdder, type WorkItemGateway, type WorkItemSnapshot } from './ports.js';
import { findWorkItemRepo, namedIn } from './repo-reference.js';
import { AUTO_TAG, hasTag, RUNNING_TAGS, TRIGGER_TAGS } from './tags.js';
import { detectTrigger, isRunning, tagsOnClaim, tagsOnRefusal, tagsOnRelease } from './transitions.js';
import { isFactoryApp, needsFactoryIdentity, triggerPermission, type FactoryIdentity, type TriggerPermission } from './trigger-permission.js';

export interface IntakeOptions {
  /**
   * Whether this user's tags may start jobs for the project, or for the repo when the
   * work item names one that is switched on.
   */
  isAllowedUser(user: string, scope: { project: string; repo: string | null }): boolean | Promise<boolean>;
  /**
   * Checks the repo a work item names. Returns the repo's stored name if the project and
   * that repo are both switched on, and null otherwise.
   */
  resolveRepo(project: string, repo: string): string | null | Promise<string | null>;
  /** The repos switched on for a project, listed in a refusal so the author can pick one. */
  enabledRepos(project: string): string[] | Promise<string[]>;
  /**
   * Whether the repo's settings let a trigger on a work item tagged `factory:auto` run
   * (`allowFactoryAuto`). When they do not, such a trigger is refused with a comment.
   */
  allowsFactoryAuto(scope: { project: string; repo: string }): boolean | Promise<boolean>;
  /** What the deployment calls the factory, read for each refusal it posts. Without it, Sigil Factory. */
  factoryName?: FactoryName;
  /**
   * The credential the factory signs in with, and as the service principal who Azure DevOps
   * says it is. Asked only for a tag whose adder is not on the list, so a tag the factory
   * added itself as its app can be told. Without it the factory is taken to use a personal
   * access token, and the list alone decides.
   */
  factoryIdentity?: () => Promise<{ credential: AdoCredentialChoice; identity?: FactoryIdentity | null }>;
  /**
   * What a Feature run is recorded in and read with. With it, a phase tag on a work item of
   * the type Feature starts or continues a Feature run (`feature-run-intake.ts`). Without it,
   * as in a test that has no Features, a Feature is handled as any other work item.
   */
  featureRuns?: FeatureRunDependencies;
}

/** Why a work item that names no repo is not started, in a refusal comment and a StartError. */
const NO_REPO = 'neither the description nor, on a bug, the Repro Steps say which repo this work item is for.';

const capitalised = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** How many times intake tries to give a claimed work item its tags back when someone edits it meanwhile. */
const RELEASE_ATTEMPTS = 3;

/** `several-repos` is a Feature's alone: its children name more than one repo. */
type RefusalReason = 'not-allowed' | 'no-repo-reference' | 'repo-not-enabled' | 'auto-not-allowed' | FeatureRefusal;

export type IntakeDecision =
  | { action: 'queued'; job: JobRow }
  | { action: 'ignored'; reason: 'no-trigger' | 'active-job' | 'conflict' }
  | { action: 'refused'; reason: RefusalReason }
  /** A phase tag on a Feature was accepted: its run is on record (`FeatureRunDecision`). */
  | Extract<FeatureRunDecision, { action: 'feature-run' }>;

/** Why a stage could not be started from the dashboard. */
export class StartError extends Error {
  constructor(
    message: string,
    /** `conflict` when the work item is busy or changed underneath; `invalid` when it cannot be started as it is. */
    readonly kind: 'conflict' | 'invalid',
  ) {
    super(message);
    this.name = 'StartError';
  }
}

/** Turns a tagged work item into a queued job, or explains on the work item why it won't. */
export class Intake {
  /** Feature runs, where the factory was given what they need (`IntakeOptions.featureRuns`). */
  private readonly features: FeatureRunIntake | null;

  constructor(
    private readonly jobs: JobRepository,
    private readonly gateway: WorkItemGateway,
    private readonly options: IntakeOptions,
    private readonly logger: Logger,
    private readonly now: () => number = Date.now,
  ) {
    this.features = options.featureRuns
      ? new FeatureRunIntake(
          gateway,
          options.featureRuns,
          {
            permission: (adder, scope) => this.permissionFor(adder, scope),
            refuse: async (workItem, reason, comment) => (await this.refuse(workItem, reason, comment)).action === 'refused',
            release: (before, claimed) => this.release(before, claimed),
            factoryName: (workItemId) => this.factoryNameFor(workItemId),
            enabledReposSentence: (project) => this.enabledReposSentence(project),
            resolveRepo: (project, repo) => options.resolveRepo(project, repo),
            allowsFactoryAuto: (scope) => options.allowsFactoryAuto(scope),
          },
          logger,
        )
      : null;
  }

  async consider(workItem: WorkItemSnapshot): Promise<IntakeDecision> {
    const { project, id } = workItem;
    // On a Feature the tags of refine to release notes are the phases of its run. Any other tag on it, and every tag on anything else, is a stage's.
    const phase = this.features && isFeature(workItem.type) ? featureTrigger(workItem.tags) : null;
    if (this.features && phase) {
      return (await this.jobs.hasActiveJob(project, id)) ? { action: 'ignored', reason: 'active-job' } : this.features.consider(workItem, phase);
    }
    const trigger = detectTrigger(workItem.tags);
    if (!trigger) {
      return { action: 'ignored', reason: 'no-trigger' };
    }
    if (await this.jobs.hasActiveJob(project, id)) {
      return { action: 'ignored', reason: 'active-job' };
    }

    const adder = await this.gateway.whoAddedTag(project, id, trigger.tag);
    // The description, or a bug's Repro Steps, must say which repo the work is for; the factory never guesses.
    const reference = findWorkItemRepo(workItem);
    const repo = reference ? await this.options.resolveRepo(project, reference.name) : null;
    // Who may start jobs can be set for a repo, so the repo is worked out before asking.
    const permission = await this.permissionFor(adder, { project, repo });
    if (!permission.allowed) {
      return this.refuse(workItem, 'not-allowed', (name) => notAllowedComment(name, trigger.stage, adder));
    }

    if (!reference) {
      return this.refuse(
        workItem,
        'no-repo-reference',
        async (name) =>
          [
            `${notStartedLead(name, trigger.stage)}: ${NO_REPO}`,
            '',
            `Add a line such as \`Repo: <name>\` to the description (on a bug, to the Repro Steps), or a link to the repo, then re-add the \`${trigger.tag}\` tag.`,
            await this.enabledReposSentence(project),
          ].join('\n'),
      );
    }
    if (!repo) {
      return this.refuse(
        workItem,
        'repo-not-enabled',
        async (name) =>
          [
            `${notStartedLead(name, trigger.stage)}: ${namedIn(reference.field)} the repo "${reference.name}", which is not switched on in the factory's settings for this project.`,
            '',
            `Correct the name in the ${reference.field}, or have the repo switched on, then re-add the \`${trigger.tag}\` tag.`,
            await this.enabledReposSentence(project),
          ].join('\n'),
      );
    }

    // A repo may be set to have every stage asked for by a person: then `factory:auto` starts nothing there.
    if (trigger.auto && !(await this.options.allowsFactoryAuto({ project, repo }))) {
      return this.refuse(workItem, 'auto-not-allowed', (name) => factoryAutoRefusal(name, trigger.stage, trigger.tag, repo));
    }

    const job = await this.claimAndQueue(workItem, trigger.stage, repo, { triggeredBy: permission.startedBy, triggerTag: trigger.tag });
    if (job === 'conflict') {
      // Someone edited the item between the read and the claim; the next poll retries.
      return { action: 'ignored', reason: 'conflict' };
    }
    // `allowedBy` says whether the list let the tag through, or the factory knew its own app.
    this.logger.info({ jobId: job.id, workItemId: id, stage: trigger.stage, repo, triggeredBy: permission.startedBy, allowedBy: permission.why }, 'job queued');
    return { action: 'queued', job };
  }

  /**
   * Whether whoever added a trigger tag may start jobs in the scope (`triggerPermission`): on
   * the list for the repo, or for the project when the work names none; or the factory's own
   * app while it signs in as the service principal.
   */
  private async permissionFor(adder: TagAdder | null, scope: { project: string; repo: string | null }): Promise<TriggerPermission> {
    const onList = adder !== null && (await this.options.isAllowedUser(adder.name, scope));
    const own = needsFactoryIdentity(adder, onList) ? await this.factoryIdentity() : null;
    return triggerPermission({ adder, onList, credential: own?.credential ?? null, factory: own?.identity ?? null });
  }

  /**
   * Whether whoever moved a work item's plan to Approved may start jobs for the repo, by the
   * same rules as whoever adds a tag (`triggerPermission`): on the list, or the factory's own
   * app while it signs in as the service principal.
   */
  async mayApprove(approver: TagAdder, scope: { project: string; repo: string }): Promise<boolean> {
    const onList = await this.options.isAllowedUser(approver.name, scope);
    const own = needsFactoryIdentity(approver, onList) ? await this.factoryIdentity() : null;
    return triggerPermission({ adder: approver, onList, credential: own?.credential ?? null, factory: own?.identity ?? null }).allowed;
  }

  /**
   * `mayApprove` for the repo the work item names (`findWorkItemRepo`); false when it names none
   * that is switched on. For a Feature with a run, the repo is the run's.
   */
  async isAllowedApprover(approver: TagAdder, workItem: WorkItemSnapshot): Promise<boolean> {
    if (this.features && isFeature(workItem.type)) {
      const repo = await this.features.runRepo(workItem.project, workItem.id);
      return repo !== null && (await this.mayApprove(approver, { project: workItem.project, repo }));
    }
    const reference = findWorkItemRepo(workItem);
    const repo = reference ? await this.options.resolveRepo(workItem.project, reference.name) : null;
    return repo !== null && (await this.mayApprove(approver, { project: workItem.project, repo }));
  }

  /**
   * Starts implement for a work item whose plan was moved to Approved while it waited for that
   * approval, as if the approver had added `factory:implement`: the work item is claimed and the
   * job queued under the approver's name. The caller has checked the approval (`planGate`), which
   * the job checks again when it starts. An item that is busy, changed meanwhile, or that no
   * longer names a repo that is switched on (`findWorkItemRepo`) is left as it is.
   */
  async startOnApproval(workItem: WorkItemSnapshot, approver: TagAdder, startedBy: string = approver.name): Promise<IntakeDecision> {
    const { project, id } = workItem;
    if (this.features && isFeature(workItem.type)) {
      // A Feature's Plan is approved through its run (`startFeatureOnApproval`), never by queuing a job of the Feature's own.
      return { action: 'ignored', reason: 'active-job' };
    }
    if ((await this.jobs.hasActiveJob(project, id)) || isRunning(workItem.tags)) {
      return { action: 'ignored', reason: 'active-job' };
    }
    const reference = findWorkItemRepo(workItem);
    const repo = reference ? await this.options.resolveRepo(project, reference.name) : null;
    if (!repo) {
      this.logger.warn({ workItemId: id }, 'the plan was approved, but the work item names no repo that is switched on; implement was not started');
      return { action: 'refused', reason: reference ? 'repo-not-enabled' : 'no-repo-reference' };
    }
    const job = await this.claimAndQueue(workItem, 'implement', repo, { triggeredBy: startedBy, triggerTag: TRIGGER_TAGS.implement });
    if (job === 'conflict') {
      return { action: 'ignored', reason: 'conflict' };
    }
    this.logger.info({ jobId: job.id, workItemId: id, repo, approvedBy: startedBy }, 'job queued on the approval of the plan');
    return { action: 'queued', job };
  }

  /**
   * Whether the work item is a Feature whose run is held for its Plan's approval: true or false
   * for a Feature with Feature runs on, null for anything else, whose plan is approved as a
   * story's (`startOnApproval`).
   */
  async featureWaitsForPlan(workItem: WorkItemSnapshot): Promise<boolean | null> {
    return this.features && isFeature(workItem.type) ? this.features.waitsForPlan(workItem.project, workItem.id) : null;
  }

  /** Whether the work item is a Feature with no run, where Feature runs are on: a plan written for it before Feature runs starts nothing. */
  async featureWithoutRun(workItem: WorkItemSnapshot): Promise<boolean> {
    return this.features !== null && isFeature(workItem.type) && (await this.features.runRepo(workItem.project, workItem.id)) === null;
  }

  /**
   * Starts implement on a Feature whose Plan was moved to Approved while its run waited for it,
   * from the Plan as approved (`FeatureRunIntake.startOnApproval`): the Build order is read and
   * kept with the run, and implement asked for under the approver's name.
   */
  async startFeatureOnApproval(workItem: WorkItemSnapshot, approver: TagAdder, built: BuiltFrom, startedBy?: string): Promise<FeatureApprovalDecision> {
    if (!this.features || !isFeature(workItem.type)) {
      return { action: 'ignored', reason: 'not-waiting' };
    }
    return this.features.startOnApproval(workItem, approver, built, startedBy);
  }

  /**
   * Whether a change in a work item's history was made by the factory's own app: the identity
   * it signs in as while it uses the service principal. With a personal access token the
   * factory is the token's owner, a person, and no change is told apart as its own.
   */
  async isFactoryApprover(by: TagAdder): Promise<boolean> {
    const own = await this.factoryIdentity();
    return own.credential === 'service-principal' && !!own.identity && isFactoryApp(by, own.identity);
  }

  /**
   * Starts a stage for a work item on the press of a button in Slack, as if the person who
   * pressed had added the stage's tag: they must be on the list of people allowed to start
   * jobs for the repo the work item names, by the email their Slack account was matched by,
   * and everything else a start checks applies as it does for the dashboard (`startStage`).
   * The job records them as `<email> (Slack)`.
   */
  async startFromChat(project: string, id: number, stage: Stage, email: string): Promise<JobRow> {
    return this.startFor(project, id, stage, {
      triggeredBy: `${email} (Slack)`,
      allowed: async (repo) => {
        if (!(await this.options.isAllowedUser(email, { project, repo }))) {
          throw new StartError(`${email} is not on the list of people allowed to start jobs for ${repo}.`, 'invalid');
        }
      },
      log: { user: email, said: 'job queued from Slack' },
    });
  }

  /** The credential and, as the service principal, who the factory is. A personal access token when intake was not told. */
  private async factoryIdentity(): Promise<{ credential: AdoCredentialChoice; identity?: FactoryIdentity | null }> {
    return this.options.factoryIdentity ? this.options.factoryIdentity() : { credential: 'pat' };
  }

  /**
   * Starts a stage for a work item on the word of a signed-in dashboard user, without a
   * tag having been added in Azure DevOps. The list of people allowed to tag does not
   * apply, because the dashboard has already checked who this is. Everything else does:
   * the work item must name a repo that is switched on, and the item must be free.
   */
  async startStage(project: string, id: number, stage: Stage, actor: string): Promise<JobRow> {
    return this.startFor(project, id, stage, { triggeredBy: `${actor} (dashboard)`, log: { user: actor, said: 'job queued from the dashboard' } });
  }

  /**
   * A start on someone's word, from the dashboard or from Slack: the item must be free and name
   * a repo that is switched on (`findWorkItemRepo`), which `allowed`, when given, is then asked
   * about; then the item is claimed and the job queued as `triggeredBy`.
   */
  private async startFor(project: string, id: number, stage: Stage, start: { triggeredBy: string; allowed?: (repo: string) => Promise<void>; log: { user: string; said: string } }): Promise<JobRow> {
    const workItem = await this.gateway.getWorkItem(project, id);
    if ((await this.jobs.hasActiveJob(project, id)) || isRunning(workItem.tags)) {
      throw new StartError('The factory is already working on this work item. Wait for that job to finish, or cancel it.', 'conflict');
    }
    if (this.features && isFeature(workItem.type) && (FEATURE_PHASES as readonly string[]).includes(stage)) {
      // A phase of a Feature's run: Start Plan after its refine, say, as the phase's tag would start it.
      return this.startFeatureRun(workItem, stage as FeaturePhase, start.triggeredBy, async (repo) => {
        // One who may not start jobs for the run's repo is refused here, with why.
        await start.allowed?.(repo);
        return true;
      });
    }
    const reference = findWorkItemRepo(workItem);
    if (!reference) {
      throw new StartError(`${capitalised(NO_REPO)} Add a line such as "Repo: <name>" to the description in Azure DevOps, or on a bug to the Repro Steps.`, 'invalid');
    }
    const repo = await this.options.resolveRepo(project, reference.name);
    if (!repo) {
      throw new StartError(`${capitalised(namedIn(reference.field))} the repo "${reference.name}", which is not switched on in the factory's settings for this project.`, 'invalid');
    }
    await start.allowed?.(repo);
    const job = await this.claimAndQueue(workItem, stage, repo, { triggeredBy: start.triggeredBy, triggerTag: TRIGGER_TAGS[stage] });
    if (job === 'conflict') {
      throw new StartError('The work item was changed in Azure DevOps just now. Try again.', 'conflict');
    }
    this.logger.info({ jobId: job.id, workItemId: id, stage, repo, user: start.log.user }, start.log.said);
    return job;
  }

  /**
   * Retry on a failed or cancelled job of a Feature run, from the dashboard or Slack: resumes the
   * run in the phase it stopped in, as putting the phase's tag back on the Feature does
   * (`runRetry`). A run that is running, waits for a person or has finished, or a job of a phase
   * the run has left, is refused with why. `startedBy` is who the run records as asking.
   */
  async retryFeatureRun(job: JobRow, startedBy: string): Promise<JobRow> {
    const run = this.features && job.featureRunId !== null ? await this.features.runOf(job.featureRunId) : undefined;
    const retry = runRetry(run, job);
    if (!retry.resume) {
      throw new StartError(retry.reason, 'conflict');
    }
    const feature = await this.gateway.getWorkItem(run!.project, run!.featureId);
    return this.startFeatureRun(feature, retry.phase, startedBy, () => true);
  }

  /**
   * A phase of a Feature's run started on a person's word (`FeatureRunIntake.startOnWord`), and
   * the job it queued: the run's newest. What keeps it from starting is a `StartError`, with why.
   */
  private async startFeatureRun(feature: WorkItemSnapshot, phase: FeaturePhase, startedBy: string, allows: (repo: string) => boolean | Promise<boolean>): Promise<JobRow> {
    let decision: FeatureRunDecision;
    try {
      decision = await this.features!.startOnWord(feature, { phase, tag: TRIGGER_TAGS[phase], auto: hasTag(feature.tags, AUTO_TAG) }, startedBy, allows);
    } catch (error) {
      if (error instanceof StartError) {
        throw error;
      }
      // The phase's handler failed: the run is stopped and the Feature says why.
      throw new StartError(`The Feature run's ${phase} could not be started, and the run is stopped: ${error instanceof Error ? error.message : String(error)}`, 'invalid');
    }
    switch (decision.action) {
      case 'ignored':
        throw new StartError(
          decision.reason === 'active-job' ? 'A job of the Feature run is still queued or running. Wait for it to finish, or cancel it.' : 'The Feature was changed in Azure DevOps just now. Try again.',
          'conflict',
        );
      case 'refused':
        throw new StartError(
          decision.reason === 'not-allowed' ? `${startedBy} is not on the list of people allowed to start jobs for the Feature's repo.` : 'The Feature run cannot start as the Feature is now; the comment on the Feature says why.',
          'invalid',
        );
      case 'feature-run':
        break;
    }
    if (!decision.started) {
      throw new StartError(`${capitalised(phase)} on a Feature is not available yet; the comment on the Feature says so.`, 'invalid');
    }
    const queued = (await this.jobs.forFeatureRun(decision.run.id)).at(-1);
    if (!queued) {
      throw new StartError(`The Feature run's ${phase} started and has queued no job yet; see the Feature for where it stands.`, 'conflict');
    }
    this.logger.info({ runId: decision.run.id, workItemId: feature.id, phase, jobId: queued.id, user: startedBy }, 'a phase of a Feature run started on a person\'s word');
    return queued;
  }

  /**
   * Claims the work item for the stage (its trigger goes, its running tag comes) and queues
   * the job, or answers `conflict` when the item changed since it was read. The claim comes
   * first because it is what keeps two pollers, or a poll and the dashboard, from both
   * starting the stage: it is made at the revision that was read, and only one can win.
   *
   * What can fail after that, and what is done:
   * - The claim itself, other than by a conflict: nothing was changed, the trigger is still on
   *   the item, and the next poll tries again.
   * - Storing the job: the item is given its tags back (`release`), as the pull request
   *   watcher does, so that it is not left with a running tag and no job, skipped by every
   *   poll and refused by the dashboard. With the trigger back, the next poll tries again.
   * - Giving the tags back as well: the trigger is gone and no job exists, so the factory says
   *   so on the work item (`notQueuedComment`), with what to do. If even that cannot be
   *   posted, the stuck-tag repair takes the running tag off later and comments then.
   * The error that stopped the job is passed on in every case.
   */
  private async claimAndQueue(workItem: WorkItemSnapshot, stage: Stage, repo: string, started: { triggeredBy: string; triggerTag: string }): Promise<JobRow | 'conflict'> {
    const { project, id } = workItem;
    let claimed: WorkItemSnapshot;
    try {
      claimed = await this.gateway.setTags(project, id, workItem.rev, tagsOnClaim(workItem.tags, stage));
    } catch (error) {
      if (error instanceof RevisionConflictError) {
        return 'conflict';
      }
      throw error;
    }
    try {
      return await this.jobs.create({ project, workItemId: id, workItemTitle: workItem.title, workItemType: workItem.type, repo, stage, ...started, triggeredAt: this.now() });
    } catch (error) {
      this.logger.error({ err: error, workItemId: id, stage }, 'the job could not be stored after the work item was claimed; giving the work item its tags back');
      if (!(await this.release(workItem, claimed))) {
        await this.sayNotQueued(workItem, stage);
      }
      throw error;
    }
  }

  /**
   * Undoes a claim (`tagsOnRelease`), first at the revision the claim made and, when someone
   * edited the item since, at the revision read again, up to `RELEASE_ATTEMPTS` times in all.
   * True when the tags were given back; a failure is logged.
   */
  private async release(before: WorkItemSnapshot, claimed: WorkItemSnapshot): Promise<boolean> {
    const { project, id } = before;
    for (let attempt = 1; ; attempt += 1) {
      try {
        const current = attempt === 1 ? claimed : await this.gateway.getWorkItem(project, id);
        await this.gateway.setTags(project, id, current.rev, tagsOnRelease(before.tags, claimed.tags, current.tags));
        return true;
      } catch (error) {
        if (!(error instanceof RevisionConflictError) || attempt >= RELEASE_ATTEMPTS) {
          this.logger.error({ err: error, workItemId: id }, 'could not release the work item after its job could not be queued');
          return false;
        }
      }
    }
  }

  /** Says on a work item whose trigger is gone, with no job behind it, that the stage was not queued and how to try again. A failure is logged. */
  private async sayNotQueued(workItem: WorkItemSnapshot, stage: Stage): Promise<void> {
    const { project, id } = workItem;
    try {
      const name = await this.factoryNameFor(id);
      await this.gateway.addComment(project, id, notQueuedComment(name, stage, TRIGGER_TAGS[stage], RUNNING_TAGS[stage]));
    } catch (error) {
      this.logger.error({ err: error, workItemId: id }, 'could not say on the work item that its job could not be queued; the stuck-tag repair will');
    }
  }

  private async enabledReposSentence(project: string): Promise<string> {
    const repos = await this.options.enabledRepos(project);
    return repos.length > 0
      ? `Repos switched on for this project: ${repos.map((repo) => `\`${repo}\``).join(', ')}.`
      : 'No repo is switched on for this project yet.';
  }

  /** Takes the trigger off and says why on the work item. `comment` is given what the deployment calls the factory. */
  private async refuse(workItem: WorkItemSnapshot, reason: RefusalReason, comment: (name: string) => string | Promise<string>): Promise<IntakeDecision> {
    const { project, id } = workItem;
    try {
      // Remove the trigger first so a failed comment cannot cause a refusal on every poll.
      await this.gateway.setTags(project, id, workItem.rev, tagsOnRefusal(workItem.tags));
    } catch (error) {
      if (error instanceof RevisionConflictError) {
        return { action: 'ignored', reason: 'conflict' };
      }
      throw error;
    }
    const name = await this.factoryNameFor(id);
    await this.gateway.addComment(project, id, await comment(name));
    this.logger.warn({ workItemId: id, reason }, 'trigger refused');
    return { action: 'refused', reason };
  }

  /** What the deployment calls the factory, for a comment on the work item; the default when it cannot be read. */
  private factoryNameFor(workItemId: number): Promise<string> {
    return factoryNameFrom(this.options.factoryName, (error) => this.logger.warn({ err: error, workItemId }, "could not read the factory's name; using the default"));
  }
}
