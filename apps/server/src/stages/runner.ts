// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { jobEnvironment, turnLimitOf, type Stage } from '@sigil-factory/shared';
import { DEFAULT_MODEL } from '../agent/models.js';
import type { AgentRunner, AgentRunRequest } from '../agent/runner.js';
import { refusedHostsNote, sandboxPlan, sandboxRuns, type ServiceFolders } from '../agent/sandbox.js';
import { jobPlaces } from '../agent/environment.js';
import type { JobSettings } from '../db/job-settings.js';
import type { JobRow } from '../db/schema.js';
import { offersDiscovery, withDiscovery } from '../discovery/rules.js';
import { sourceCheck, withSourceCheck, type SourceCheck } from '../discovery/source-check.js';
import type { PlanSources } from '../discovery/source-fetch.js';
import { beyondSourcesNote, capSkipped, defuseSources, parseSources, pinnedFromPlan, planSourcesRecord, recordedOnly, sourcesSectionOf, readsBeyond, sourceLine, sourcesSection, type DiscoveryCall, type GivenSourcesRecord, type PinnedSource, type PlanSourcesRecord, type SourcesManifest } from '../discovery/sources.js';
import type { DiscoveryTools } from '../discovery/tools.js';
import { messageOf } from '../errors.js';
import type { Logger } from '../logger.js';
import { blockedFeatureBranchMessage, featureBranchNote, missingFeatureBranchMessage, type FeatureBranches } from '../orchestrator/feature-branch.js';
import { factoryNameFrom, type FactoryName } from '../orchestrator/notices.js';
import type {
  BuildGateway,
  FeatureRunPart,
  OpenPullRequest,
  PlanItemGateway,
  PullRequestGateway,
  PullRequestLocation,
  StageOutcome,
  StageProgress,
  StageRunner,
  TagAdder,
  TaskCreator,
  WorkItemContext,
  WorkItemContextSource,
  WorkItemGateway,
  WorkItemSnapshot,
  WorkItemStateGateway,
  WorkItemText,
} from '../orchestrator/ports.js';
import { childKind } from '../orchestrator/feature-runs.js';
import { markStarted } from '../orchestrator/work-item-states.js';
import type { JobPlugins, PluginFetcher } from '../plugins/fetcher.js';
import { pluginsLogLine, pluginsWarn, type PluginsRecord } from '../plugins/record.js';
import type { HoldoutFiles } from '../workspace/holdout-files.js';
import { BranchInTheWayError, cacheBranches, featurePullRequestBranch, MissingTargetBranchError, worksFromTargetBranch } from '../workspace/target-branch.js';
import type { Workspace, WorkspaceManager } from '../workspace/workspaces.js';
import { withoutAttribution } from './attribution.js';
import { withoutLeadIn } from './lead-in.js';
import { branchFor, isStage, KIND_RULES, STAGE_DEFINITIONS, type StageKind } from './definitions.js';
import { MAX_SCANNED_COMMENTS, planRerun, rerunMessage, workItemChanges, type PreviousRun, type Rerun } from './feedback.js';
import { withGuidance } from './guidance.js';
import { holdoutRefusal } from './holdout.js';
import {
  authorsUnreadableError,
  changeAuthors,
  checksTheChange,
  independenceRefusal,
  MODEL_NOT_INDEPENDENT,
  modelsLine,
  NO_AUTHORS,
  withIndependentTest,
  type ChangeAuthors,
  type JobOnRecord,
} from './independence.js';
import { isOutcome, kindHandlers, NOTHING_GATHERED, type KindHandler, type StageRun } from './kind-handlers.js';
import { withFixConflicts } from './merge.js';
import { rerunFromPlan, type BuiltFrom, type SlackApproval } from './plan-items.js';
import { findPlan, gateImplement, planComments, type PlanRun } from './plan-run.js';
import { withRefineChanged } from '../orchestrator/feature-auto.js';
import { featurePlanTypeMissingError, readBuildOrder } from '../orchestrator/feature-plan.js';
import { addUsage, buildOrderCorrection, buildOrderFailedError, buildOrderInput } from './feature-planning.js';
import { withFactorySection } from './prompt-sections.js';
import { loadFeaturePlan, loadFeatureRefine, loadFeatureReview, loadFeatureStory, loadFeatureStoryStep, loadDiscovery, loadFixConflicts, loadSourceCheck, loadStoryPlanCheck, loadIndependentTest, loadSafetyImpact, loadStagePrompt, loadWarmCache, renderTask, type StagePrompt } from './prompts.js';
import { postBar, withReviewBar } from './review.js';
import { NO_RESULT_ERROR } from './publish.js';
import { commandSandboxOutcome, runCommands } from './publishing.js';
import { checkoutError, missingPullRequestError, modelNotExactRefusal, noSandboxError, notFactoryPullRequestError, setupFailedError, verificationRequiredRefusal } from './refusals.js';
import { hasSafetyImpactSection, SAFETY_IMPACT_MISSING, safetyImpactMissingError, withSafetyImpact } from './safety-impact.js';
import type { ReferenceFetcher } from './reference-fetch.js';
import type { ReferenceManifest } from './reference-files.js';
import { planCheckRefusal } from './story-build.js';
import { taskMessage } from './task.js';
import { describeFailure, type CommandRunner } from './verify.js';
import { coldForDependencies, DEPENDENCIES_COLD_NOTE, DEPENDENCIES_COLD_REASON, keyFilesColdNote, withWarmCache } from './warm-start.js';
import { jobCacheLog, type JobCacheRecord, type JobCaches } from '../warm-up/job-caches.js';
import type { JobCache } from '../warm-up/key.js';
import { stageFooter, withNoteBeforeFooter } from './wording.js';

export interface FactoryStageRunnerDependencies {
  context: WorkItemContextSource;
  /**
   * Fetches the work item's and its parent's attachments, images and linked Wiki pages into the
   * job's reference folder before the agent starts (`reference-fetch.ts`). Without it, none are.
   */
  references?: ReferenceFetcher;
  /**
   * Gives the job the plugins its repo's `.claude/settings.json` turns on, once its checkout is
   * there, copied into its plugins folder for the agent to load (`plugins/fetcher.ts`, story 848).
   * Without it, no job is given any.
   */
  plugins?: Pick<PluginFetcher, 'forJob'>;
  /** Told what the job was given of its repo's plugins, and what not and why, kept with the job's record. Its failure is logged and ignored. */
  recordPlugins?: (job: JobRow, record: PluginsRecord) => Promise<void> | void;
  workspaces: Pick<WorkspaceManager, 'prepare' | 'ensureBranch' | 'remove' | 'commitAll' | 'push' | 'changedFiles' | 'fileAt' | 'mergeBase' | 'holdsCommit' | 'mergeTarget' | 'stageAll' | 'unmergedPaths' | 'unstagedChanges' | 'workingText'>;
  /** A stage opens, reads and comments on pull requests. It publishes and completes none: that is the Feature run's, once a story clears the bar. */
  pullRequests: Omit<PullRequestGateway, 'complete' | 'publish' | 'updateDescription'>;
  /**
   * The factory's own record of the pull requests it opened and the branches it pushed. A
   * stage acts only on a pull request that is in it, and implement writes to it when it
   * creates one. Neither the branch's name nor the label on a pull request is consulted.
   */
  ownership: {
    /** Whether the factory opened this pull request. */
    isRecorded(location: PullRequestLocation): Promise<boolean> | boolean;
    /** Records a pull request the job has just created. */
    recordOpened(opened: PullRequestLocation & { workItemId: number; branch: string }): Promise<void> | void;
    /** Whether the factory's records account for a branch that already exists on the remote: it pushed it, or opened a pull request from it. */
    madeBranch(job: JobRow, branch: string): Promise<boolean> | boolean;
    /** Records a push the job has just made, so that a later job knows the branch is the factory's. */
    recordPush(push: { project: string; repo: string; branch: string; jobId: string }): Promise<void> | void;
  };
  builds: BuildGateway;
  agent: Pick<AgentRunner, 'run'>;
  logger: Logger;
  /** Where stage prompts come from; defaults to the files in `apps/server/prompts`. */
  prompts?: (stage: Stage) => StagePrompt | null;
  /**
   * Where the factory's safety impact instructions for a stage come from, given to a plan or a
   * review when the job's settings say the repo is safety-critical; null for a stage that has
   * none. Defaults to the files beside the stage prompts (`loadSafetyImpact`).
   */
  safetyImpact?: (stage: Stage) => string | null;
  /**
   * Where the factory's instructions for writing tests from the requirement first come from,
   * given to a test job when the job's settings switch on independent checking; null for a
   * stage that has none. Defaults to the file beside the stage prompts (`loadIndependentTest`).
   */
  independentTest?: (stage: Stage) => string | null;
  /**
   * Where the factory's instructions for resolving merge conflicts come from, given to a fix
   * job whose merge of the target branch stopped on conflicts; null for a stage that has none.
   * Defaults to the file beside the stage prompts (`loadFixConflicts`).
   */
  fixConflicts?: (stage: Stage) => string | null;
  /**
   * Where the factory's instructions for a job with a warm cache come from, given to implement,
   * fix, address and test when the job was given its repo's cache: what to do when it needs a
   * dependency the cache lacks. Null for a stage that has none. Defaults to the file beside the
   * stage prompts (`loadWarmCache`).
   */
  warmCache?: (stage: Stage) => string | null;
  /**
   * The discovery tools (`discovery/tools.ts`, story 897): read-only searches and reads of other
   * repos and work items, made by the factory as the reader identity. Plan, implement and review
   * are given them when the job's setting turns discovery on (`offersDiscovery`) and a reader
   * credential is stored, which `forJob` answers null without. Without it, no job is given them.
   */
  discovery?: Pick<DiscoveryTools, 'forJob'>;
  /**
   * Where the factory's instructions for the discovery tools come from, given to a job that has
   * them; null for a stage that has none. Defaults to the file beside the stage prompts (`loadDiscovery`).
   */
  discoveryPrompt?: (stage: Stage) => string | null;
  /**
   * Where a review's instructions for checking the documents its change writes against the plan's
   * sources come from, given when that check runs (story 899). Defaults to the file beside the
   * stage prompts (`loadSourceCheck`).
   */
  sourceCheckPrompt?: () => string;
  /**
   * The plan's sources (`discovery/source-fetch.ts`, story 898), read as the reader identity: a
   * plan job given the discovery tools pins the sources its `sources` block names, and implement
   * and review, while the setting is on, are given copies of the pinned sources in their reference
   * folder. Without it, a plan is written as its agent wrote it, and no job is given any.
   */
  sources?: Pick<PlanSources, 'pin' | 'fetch'>;
  /** Told what a job pinned or was given of the plan's sources, kept with the job's record (its `sources` event). Its failure is logged and ignored. */
  recordSources?: (job: JobRow, record: PlanSourcesRecord | GivenSourcesRecord) => Promise<void> | void;
  /** For a review: the sources the work item's last implement job was given, so that the review reads the same pinned copy; null for none, and `unrecorded` when the factory has no record of what that job was given. */
  pinnedSources?: (job: JobRow) => Promise<PinnedSource[] | 'unrecorded' | null> | PinnedSource[] | 'unrecorded' | null;
  /**
   * For implement: the lines recorded as pinned by the plan job that wrote the plan implement builds
   * from, `plan` (`sourcesOfLastPlan`), which the approved plan's block is held to; null for no
   * record, and then implement is given none of them.
   */
  plannedSources?: (job: JobRow, plan: { id: number; rev: number }) => Promise<string[] | null> | string[] | null;
  /** The job's calls of the discovery tools, as its `discovery` events record them: what implement read beyond the plan's sources is named on its pull request. */
  discoveryCalls?: (job: JobRow) => Promise<DiscoveryCall[]> | DiscoveryCall[];
  /**
   * The factory's records of the jobs on the job's work item in its repo, oldest first: each
   * one's stage, status, model, pull request, and whether a push by it is on record. A review
   * or a test job reads them before anything is fetched, to find who wrote the change it
   * checks (`changeAuthors`). Without it, nobody is on record.
   */
  changeHistory?: (job: JobRow) => Promise<JobOnRecord[]> | JobOnRecord[];
  /**
   * How many fix jobs have already finished for the work item since it was last
   * implemented, not counting the one that is running.
   */
  earlierFixAttempts?: (job: JobRow) => Promise<number> | number;
  /** After this many fix attempts the factory stops and asks for a person. Defaults to 3. */
  maxFixAttempts?: number;
  /**
   * Turns the tasks a plan proposes into child Tasks of the work item, while the job's
   * settings switch that on. Without it the plan is posted as written.
   */
  taskCreator?: TaskCreator;
  /**
   * The work items plans are kept in (`plan-items.ts`): the plan stage writes its plan into a
   * child of the type the job's settings name, or into a child Task where the project has no such
   * type, and implement builds from it once it is approved where approval is required. Its
   * `addComment` is the work item gateway's, signed. Without it a plan is posted as a comment, and
   * implement reads it from the comments, as before plans were work items.
   */
  plans?: PlanItemGateway & Pick<WorkItemGateway, 'addComment'>;
  /**
   * Sets a work item's State, and comments on it when Azure DevOps refuses
   * (`orchestrator/work-item-states.ts`): a stage where the work starts (implement) moves a work
   * item that is still proposed to its type's State in progress. Its `addComment` is the work
   * item gateway's, signed. Without it, no State is set.
   */
  workItemStates?: WorkItemStateGateway & Pick<WorkItemGateway, 'addComment'>;
  /**
   * Whether whoever moved a Plan to Approved may start jobs for the repo, by the rules for a
   * tag (`orchestrator/trigger-permission.ts`). Without it, nobody who approved a plan that way
   * may, and implement is refused.
   */
  mayApprove?: (approver: TagAdder, scope: { project: string; repo: string }) => Promise<boolean> | boolean;
  /**
   * The factory's own record of a plan approved from Slack, for the change that made revision
   * `approvedRev` of the plan: who pressed Approve, and the email they were matched by. Without
   * it, the factory has no such record.
   */
  slackApproval?: (project: string, planId: number, approvedRev: number) => Promise<(SlackApproval & { email: string }) | null>;
  /** Whether a change in a plan's history was made by the factory's own app. Without it, none is taken to be. */
  isFactoryApprover?: (by: TagAdder) => Promise<boolean>;
  /** Told the plan implement builds from, kept with the job's record. Its failure is logged and ignored. */
  recordPlan?: (job: JobRow, built: BuiltFrom) => Promise<void> | void;
  /**
   * Gives a job its repo's warm cache once its workspace is prepared (`JobCaches`, story 652).
   * Without it, every job starts cold. A job that changes code on a work item that allows new
   * dependencies is not given it, and starts cold (`coldForDependencies`, story 667).
   */
  jobCaches?: Pick<JobCaches, 'forJob' | 'release'>;
  /** Told which cache the job was given, or why it started cold, kept with the job's record. Its failure is logged and ignored. */
  recordCache?: (job: JobRow, record: JobCacheRecord) => Promise<void> | void;
  /**
   * The Feature branch a job works from (`orchestrator/feature-branch.ts`): that of the Feature
   * run its work item, a story or a bug, is built in, once the run is in implement. Asked once
   * for each job, with the parent its context carries. Without it, every job follows the
   * default branch.
   */
  featureBranches?: Pick<FeatureBranches, 'forJob' | 'seen' | 'missing' | 'blocked'>;
  /**
   * Told the branch the job worked from when it is a Feature branch, not the default branch,
   * with the Feature it is of and whether this job created it, kept with the job's record and
   * shown on its page. Its failure is logged and ignored.
   */
  recordTargetBranch?: (job: JobRow, record: TargetBranchRecord) => Promise<void> | void;
  /**
   * How the repo's setup and verification commands are run (the commands themselves are
   * the job's settings): the runner, the service's own environment, of which only an
   * allowlist reaches the commands, and the time limit of each, which tests fix in place of the
   * repo's `commandMinutes`.
   */
  verification?: {
    run?: CommandRunner;
    env?: Record<string, string | undefined>;
    timeoutMs?: number;
  };
  /**
   * Where the folders the holdout commands write are made ready and removed again, and their
   * JUnit report read back (`holdoutFiles`, on the file system, by default). The holdout
   * commands themselves are the job's settings, and run as the verification commands do, with
   * no network and only those folders writable.
   */
  holdoutFiles?: HoldoutFiles;
  /**
   * For a refine or plan job of a Feature run (`jobs.feature_run_id`): its part in the run, from
   * the run's own record. In refine, the Feature's own job is then given the prompt that checks
   * the breakdown (`featureRefine`) and the Feature's stories; a story's job the refine prompt
   * with the section for a story of a Feature (`featureStory`), and its siblings' titles. In
   * plan, the Feature's job is given the prompt that plans a Feature (`featurePlan`) and the
   * stories to build, and its Build order is read before the Plan is written. Without it, or
   * when it answers null, the job runs as any job of its stage does.
   */
  featureRun?: (job: JobRow) => Promise<FeatureRunPart | null> | FeatureRunPart | null;
  /** Where the prompt of a Feature's own refine job comes from. Defaults to the file beside the stage prompts (`loadFeatureRefine`). */
  featureRefine?: () => StagePrompt;
  /** Where the section a story's refine job is given in a Feature run comes from. Defaults to the file beside the stage prompts (`loadFeatureStory`). */
  featureStory?: () => string;
  /** Where the prompt of a Feature's plan job comes from. Defaults to the file beside the stage prompts (`loadFeaturePlan`). */
  featurePlan?: () => StagePrompt;
  /** Where the prompt of the independent check of a story's plan in implement on a Feature comes from. Defaults to the file beside the stage prompts (`loadStoryPlanCheck`). */
  storyPlanCheck?: () => StagePrompt;
  /** Where the section a story's plan or review job is given in implement on a Feature comes from. Defaults to the files beside the stage prompts (`loadFeatureStoryStep`). */
  featureStoryStep?: (step: 'plan' | 'review') => string;
  /** Where the section the review of a whole Feature is given beyond the review's prompt comes from. Defaults to the file beside the stage prompts (`loadFeatureReview`). */
  featureReview?: () => string;
  /**
   * The factory's own record of the last time the job's stage succeeded for its work item,
   * or null when it has none. With it, or with that result's comment on the work item, a
   * triage, refine, plan or release notes job is a rerun with feedback.
   */
  previousRun?: (job: JobRow) => Promise<PreviousRun | null> | PreviousRun | null;
  /**
   * The last pull request the factory opened or updated for the job's work item, from its
   * own records, or null. Release notes use it to find the merged change when no pull
   * request is open any more.
   */
  lastPullRequest?: (job: JobRow) => Promise<number | null> | number | null;
  /**
   * What the deployment calls the factory, read once for each job and put in everything the
   * job writes to Azure DevOps: its comments, its pull request's description, its commit's
   * message and author. Without it, Sigil Factory.
   */
  factoryName?: FactoryName;
  /** Told that a job is a rerun with feedback, so that it can be stored on the job. Its failure is logged and ignored. */
  recordRerun?: (job: JobRow, rerun: { feedbackComments: number; previousJobId: string | null }) => Promise<void> | void;
  /**
   * How a review, once its agent has answered, waits for a pipeline run that has not finished:
   * for how long in all from the review's start, how often it looks, and the clock (which also
   * marks the review's start) and the sleep it uses. Everything defaults: the job's setting
   * `pipelineWaitMinutes`, twenty seconds (`PIPELINE_WAIT_POLL_MS`), the system clock, and
   * a sleep that ends early when the job is cancelled (`sleepUnlessAborted`). Tests pass
   * their own so as not to wait.
   */
  pipelineWait?: { maxWaitMs?: number; pollMs?: number; now?: () => number; sleep?: (ms: number, signal: AbortSignal) => Promise<void> };
  /**
   * How a fix, having asked Azure DevOps to work the pull request's merge out again, waits for
   * it: for how long at most, how often it looks, and the clock and sleep it uses. Everything
   * defaults: a minute (`MERGE_RESTART_WAIT_MS`), three seconds (`MERGE_RESTART_POLL_MS`), the
   * system clock, and a sleep that ends early when the job is cancelled. Tests pass their own.
   */
  mergeRestart?: { maxWaitMs?: number; pollMs?: number; now?: () => number; sleep?: (ms: number, signal: AbortSignal) => Promise<void> };
  /**
   * The platform the factory runs on, which decides whether the agent's sandbox runs there
   * (`agent/sandbox.ts`). A stage that runs any shell command it chooses is refused, before
   * anything is fetched or checked out, where there is none and the job's settings do not
   * accept running it unconfined. The running one's without it. The same decides whether the
   * repo's setup and verification commands run in the sandbox (`commandsPlan`).
   */
  platform?: NodeJS.Platform;
  /**
   * The service's folders that the sandbox keeps from the repo's setup and verification
   * commands, as from the agent's (`Config.agentSandbox`). Where the sandbox runs and these are
   * not given, the commands are not run, and the job fails as `sandbox_unavailable`.
   */
  serviceFolders?: ServiceFolders;
}

/**
 * Runs a stage for a job: gathers the work item's context, checks the repo out into a
 * workspace, runs the agent with the stage's prompt, and turns its answer into the
 * comment posted on the work item. For a stage that changes code it also commits and
 * pushes the result and opens a pull request, a draft unless the setting says ready. The workspace is deleted afterwards.
 *
 * `run` does the steps every stage shares, in order, and leaves what differs by kind of stage
 * to the kind's handler (`kind-handlers.ts`). What each kind does with the pull request and
 * the branches comes from `KIND_RULES`, and what each stage is from `STAGE_DEFINITIONS`
 * (`definitions.ts`); nothing here asks which stage or kind it is running. What to say, what
 * to commit and when to stop are decided in the pure modules beside it.
 *
 * Everything the job is configured with comes from the settings it is handed, read once
 * when the worker started it: the guidance, the setup and verification commands and whether
 * a stage that changes code requires the latter, the holdout commands, their folder and every
 * repo's holdout folder, which the agent is kept out of, the model, the cost limit, whether a plan's
 * tasks are created, how a pull request is opened, the protected and watched paths, and
 * whether the repo is safety-critical, which asks a plan and a review for a Safety impact
 * section and fails one without it, and whether checking is independent, which refuses a
 * review or a test job on a model that wrote the change and gives a test job its tests from
 * the requirement first.
 * Nothing here reads a setting itself.
 */
export class FactoryStageRunner implements StageRunner {
  private readonly prompts: (stage: Stage) => StagePrompt | null;
  private readonly safetyImpact: (stage: Stage) => string | null;
  private readonly independentTest: (stage: Stage) => string | null;
  private readonly fixConflicts: (stage: Stage) => string | null;
  private readonly warmCache: (stage: Stage) => string | null;
  private readonly discoveryPrompt: (stage: Stage) => string | null;
  private readonly sourceCheckPrompt: () => string;
  private readonly kinds: Record<StageKind, KindHandler>;

  constructor(private readonly deps: FactoryStageRunnerDependencies) {
    this.prompts = deps.prompts ?? ((stage) => loadStagePrompt(stage));
    this.safetyImpact = deps.safetyImpact ?? ((stage) => loadSafetyImpact(stage));
    this.independentTest = deps.independentTest ?? ((stage) => loadIndependentTest(stage));
    this.fixConflicts = deps.fixConflicts ?? ((stage) => loadFixConflicts(stage));
    this.warmCache = deps.warmCache ?? ((stage) => loadWarmCache(stage));
    this.discoveryPrompt = deps.discoveryPrompt ?? ((stage) => loadDiscovery(stage));
    this.sourceCheckPrompt = deps.sourceCheckPrompt ?? (() => loadSourceCheck());
    this.kinds = kindHandlers(deps);
  }

  async run(job: JobRow, workItem: WorkItemSnapshot, signal: AbortSignal, settings: JobSettings, progress?: StageProgress): Promise<StageOutcome> {
    // Set once the repo is checked out: a job that worked from a Feature branch, and one that started cold because its
    // work item allows new dependencies, says so in what it posts.
    const started: Started = {};
    const outcome = await this.runStage(job, workItem, signal, settings, started, progress);
    return [started.targetNote, started.coldNote].reduce((noted, note) => (note ? withNote(noted, note) : noted), outcome);
  }

  private async runStage(job: JobRow, workItem: WorkItemSnapshot, signal: AbortSignal, settings: JobSettings, started: Started, progress: StageProgress | undefined): Promise<StageOutcome> {
    const stage = job.stage;
    // A job of a Feature run: in refine, the Feature's own job has a prompt of its own, and a story's is told it is one story of a
    // Feature; in plan, the Feature's job plans the Feature as a whole.
    // In implement, each job of a story is one step of it: its plan and the plan's independent check are plan jobs, told apart by the step.
    const part = job.featureRunId ? ((await this.deps.featureRun?.(job)) ?? null) : null;
    const build = part?.role === 'implement' ? (part.build ?? null) : null;
    // The Feature's catch-up job in implement: a fix with no pull request, which merges the default branch into the Feature branch.
    const catchUp = part?.role === 'implement' && stage === 'fix' ? (part.catchUp ?? null) : null;
    const stagePrompt = !isStage(stage)
      ? null
      : part?.role === 'feature'
        ? (this.deps.featureRefine ?? loadFeatureRefine)()
        : part?.role === 'plan'
          ? (this.deps.featurePlan ?? loadFeaturePlan)()
          : build?.step === 'check'
            ? (this.deps.storyPlanCheck ?? loadStoryPlanCheck)()
            : this.prompts(stage);
    const basePrompt = !stagePrompt
      ? stagePrompt
      : part?.role === 'pull-request' && stage === 'review'
        ? // The review of the whole Feature, on its pull request into the default branch: do the stories fit together, is the goal met.
          withFactorySection(stagePrompt, 'feature-review', withReviewBar((this.deps.featureReview ?? loadFeatureReview)(), postBar(settings.values)))
        : part?.role === 'story'
        ? withFactorySection(stagePrompt, 'feature', (this.deps.featureStory ?? loadFeatureStory)())
        : build?.step === 'plan' || build?.step === 'review'
          ? withFactorySection(stagePrompt, `feature-story-${build.step}`, withReviewBar((this.deps.featureStoryStep ?? loadFeatureStoryStep)(build.step), build.step === 'review' ? postBar(settings.values) : null))
          : stagePrompt;
    if (!isStage(stage) || !basePrompt) {
      return { status: 'failed', error: `The ${stage} stage is not available: it has no prompt.` };
    }
    // The factory's own sections come after the stage's prompt and before the guidance, always in this order: for a story of
    // a Feature run, what being one changes (above), then a
    // safety-critical repo's Safety impact section for a plan and a review, then independent checking's for a test job,
    // then, for a fix whose merge stopped on conflicts, how to resolve them, then, for a job given the repo's warm cache, what
    // to do when it needs a dependency the cache lacks. The last two are known only once the repo is checked out.
    const safetyText = settings.values.safetyCritical ? this.safetyImpact(stage) : null;
    const independent = settings.values.independentChecking;
    const independentText = independent ? this.independentTest(stage) : null;
    // Plan, implement and review are given the discovery tools while the setting is on and a reader credential is stored, and are told of them last.
    const discovery = offersDiscovery(stage, settings.values.discovery) && this.deps.discovery ? await this.deps.discovery.forJob({ jobId: job.id, project: job.project, logLines: settings.values.discoveryLogLines }, signal) : null;
    const discoveryText = discovery ? this.discoveryPrompt(stage) : null;
    // A review whose change writes documents is told, after the tools, to check them against the plan's sources when it was given copies of them (story 899).
    const promptWith = (conflicts: boolean, warm: boolean, check: SourceCheck | null = null) =>
      withGuidance(
        withSourceCheck(
          withDiscovery(
            withWarmCache(
              withFixConflicts(withIndependentTest(withSafetyImpact(basePrompt, settings.values.safetyCritical, safetyText), independent, independentText), conflicts, conflicts ? this.fixConflicts(stage) : null),
              warm,
              warm ? this.warmCache(stage) : null,
            ),
            discovery !== null,
            discoveryText,
          ),
          check,
          check?.ran ? this.sourceCheckPrompt() : null,
        ),
        settings.guidance,
      );
    let prompt = promptWith(false, false);
    const platform = this.deps.platform ?? process.platform;
    if (sandboxPlan(stage, platform, settings.values.allowUnsandboxedAgents) === 'refused') {
      this.deps.logger.warn({ jobId: job.id, stage, platform }, 'the stage runs any shell command and no sandbox runs here; the job is refused');
      return { status: 'failed', error: noSandboxError(stage, platform), reason: 'sandbox_unavailable', promptVersion: prompt.version };
    }
    const definition = STAGE_DEFINITIONS[stage];
    const { kind } = definition;
    const rules = KIND_RULES[kind];
    const handler = this.kinds[kind];
    const log = this.deps.logger.child({ jobId: job.id, workItemId: job.workItemId, stage });
    const unverifiable = verificationRequiredRefusal(stage, job.repo, { changesCode: rules.changesCode, required: settings.values.requireVerification, commands: settings.verifyCommands });
    if (unverifiable) {
      log.warn('the repo has no verification commands and the settings require them; the job is refused');
      return { status: 'failed', error: unverifiable, reason: 'verification_required', promptVersion: prompt.version };
    }
    // A holdout suite that could not be run, or not be kept from the agent, stops a stage that changes code before the agent is paid for.
    const holdout = rules.changesCode ? holdoutRefusal(job.repo, settings, { platform, service: this.deps.serviceFolders ?? null }) : null;
    if (holdout) {
      log.warn('the repo has holdout commands that cannot run; the job is refused');
      return { status: 'failed', error: holdout, reason: 'holdout_unusable', promptVersion: prompt.version };
    }
    // A variable stored before the factory refused its name is left out of the job, not run with: say which.
    const { skipped } = jobEnvironment(settings.jobEnvironment);
    if (skipped.length > 0) {
      log.warn({ skipped }, "the repo's environment has variables the factory no longer takes; the job runs without them");
    }
    // The model the stage would run on: the one chosen for it, or the default the agent runner falls back to. The independent check of a
    // story's plan runs on the model that checks changes: Review's.
    const chosenModel = build?.step === 'check' ? settings.values.models.review : settings.values.models[stage];
    const stageModel = chosenModel ?? DEFAULT_MODEL;
    const inexact = modelNotExactRefusal(stage, stageModel, settings.values.requireExactModels);
    if (inexact) {
      log.warn({ model: stageModel }, 'the model is not an exact version and the settings require one; the job is refused');
      return { status: 'failed', error: inexact, reason: 'model_not_exact', promptVersion: prompt.version };
    }
    // A review or a test job finds who wrote the change it checks, from the factory's records, before anything is fetched.
    const authors = checksTheChange(stage) ? await this.findAuthors(job, stage, independent, log) : NO_AUTHORS;
    if (typeof authors === 'string') {
      return { status: 'failed', error: authors, promptVersion: prompt.version };
    }
    const dependent = build?.step === 'check' ? planCheckRefusal(stageModel, independent, build.planModel) : independenceRefusal(stage, stageModel, independent, authors, job.automatic);
    if (dependent) {
      log.warn({ model: stageModel, pullRequestId: authors.pullRequestId }, 'the stage would check the change on a model that wrote it, and the settings require another; the job is refused');
      return { status: 'failed', error: dependent, reason: MODEL_NOT_INDEPENDENT, promptVersion: prompt.version };
    }
    const target = { jobId: job.id, project: job.project, repo: job.repo };
    const provenance: StageRun['provenance'] = { promptVersion: prompt.version };
    // The Feature's own jobs on its pull request into the default branch work on that pull request, from the Feature branch.
    const onFeatureBranch = featurePullRequestBranch(part);
    const itemBranch = catchUp ? catchUp.branch : (onFeatureBranch ?? branchFor(workItem.id));
    const name = await factoryNameFrom(this.deps.factoryName, (error) => log.warn({ err: error }, "could not read the factory's name; using the default"));

    let workspace: Workspace | null = null;
    try {
      const read = await this.deps.context.getContext(workItem.project, workItem.id, { limit: settings.values.relatedWorkItems, requirementTypes: settings.values.requirementTypes });
      const context: WorkItemContext = part ? { ...read, featureRun: part } : read;
      if (context.parentUnreadable) {
        log.warn({ parentId: context.parentUnreadable.id, error: context.parentUnreadable.error }, "the work item's parent could not be read; the stage runs without it");
      }
      for (const unread of (context.relatedNotRead ?? []).filter((each) => each.reason === 'unreadable')) {
        log.warn({ relatedId: unread.id, error: unread.error }, 'a related work item could not be read; the stage is given its link alone');
      }
      for (const warning of context.relatedWarnings ?? []) {
        log.warn({ warning }, "the related work items' type or fields could not be learnt; the stage is given what could be read");
      }
      // A story or a bug of a Feature run in implement works from the run's Feature branch, not the default branch: found once,
      // from the parent the context carries, read or not.
      const feature = (await this.deps.featureBranches?.forJob(job, workItem, context.parent?.id ?? context.parentUnreadable?.id ?? null)) ?? null;
      // The plan writes its result into the plan's own work item, and implement builds from it: both find it first.
      let plan: PlanRun | null = null;
      // A story's plan in a Feature run is no work item: it is kept with the run, and implement is given it (`build`).
      if (definition.planItem !== null && this.deps.plans && !build) {
        const found = await findPlan(this.deps, job, settings, definition.planItem === 'writes', log);
        if (found && 'error' in found) {
          return { status: 'failed', error: found.error, ...provenance };
        }
        plan = found;
      }
      // A Feature's Plan is a work item: implement reads its Build order from there, never from a Task or a comment.
      if (part?.role === 'plan' && plan?.target.kind !== 'type') {
        log.warn("the project's plans are not written into a Plan work item; the Feature's plan is refused");
        return { status: 'failed', error: featurePlanTypeMissingError(job.project, settings.values.planWorkItemType), ...provenance };
      }
      if (plan && definition.planItem === 'builds') {
        const gate = await gateImplement(this.deps, job, workItem, settings, plan, log);
        if ('error' in gate) {
          return { status: 'failed', error: gate.error, reason: 'plan_not_approved', ...provenance };
        }
        plan.built = gate.built;
      }
      // Refine, plan and release notes revise their earlier result when the factory has completed them for this item before.
      const rerun = definition.revisesWithFeedback && !build ? await this.findRerun(job, stage, context, log, plan) : null;

      // Review, fix, address and test all act on the pull request the implement stage opened.
      // Release notes read its branch while it is open, and the default branch otherwise.
      // Implement looks too, before anything is checked out: it does not adopt a pull request it did not open.
      const wanted = rules.pullRequest;
      let open: OpenPullRequest | null = null;
      if (wanted.use !== 'none' && !catchUp) {
        open = await this.deps.pullRequests.findOpen({ project: job.project, repo: job.repo, sourceBranch: itemBranch });
        // The factory's record decides whose pull request it is, never the branch's name or a label.
        if (open && !(await this.deps.ownership.isRecorded({ project: job.project, repo: job.repo, pullRequestId: open.id }))) {
          log.warn({ pullRequestId: open.id, branch: itemBranch }, 'the open pull request on the branch was not opened by the factory; the stage does not run');
          return { status: 'failed', error: notFactoryPullRequestError(kind, open, itemBranch, job.repo), ...provenance };
        }
        if (!open && wanted.use === 'required') {
          return { status: 'failed', error: missingPullRequestError(wanted.wantedFor, itemBranch, job.repo), ...provenance };
        }
      }
      const run: StageRun = {
        job,
        workItem,
        stage,
        definition,
        settings,
        signal,
        log,
        name,
        target,
        itemBranch,
        catchUp: catchUp !== null,
        context,
        rerun,
        pullRequest: wanted.use === 'checks' ? null : open,
        pullRequestOpen: open !== null,
        branch: rules.checksOut === 'default-branch' || (rules.checksOut === 'pull-request-branch' && !open) ? undefined : itemBranch,
        provenance,
        authors,
        plan,
        ...(progress ? { progress } : {}),
      };

      const found = await handler.gather(run);
      if (isOutcome(found)) {
        return found;
      }
      const gathered = { ...NOTHING_GATHERED, ...found };
      // The job is past every check made before the checkout: the work starts here. A refused move is commented, and the job goes on.
      // A bug of a Feature run is built only once a person set it to Active: the factory never moves it there.
      if (definition.startsWork && this.deps.workItemStates && !(job.featureRunId && childKind(workItem.type) === 'bug')) {
        await markStarted(this.deps.workItemStates, { project: job.project, id: workItem.id, type: workItem.type, state: context.state }, name, log);
      }

      let created = false;
      try {
        // The run's first job gives the remote the Feature branch, from the default branch, unless it is there already.
        if (feature && !feature.seen) {
          created = (await this.deps.workspaces.ensureBranch(target, feature.branch, signal)).created;
          await this.deps.featureBranches?.seen(feature);
        }
        // The Feature's jobs on its pull request name the Feature branch to the warm-ups, as a story's fetch does: after the last story nothing else would (bug 708).
        workspace = await this.deps.workspaces.prepare(target, { branch: run.branch, targetBranch: feature?.branch ?? null, featureBranch: onFeatureBranch, signal });
      } catch (error) {
        log.warn({ err: error }, 'could not prepare the workspace');
        if (feature && error instanceof MissingTargetBranchError) {
          // The remote had the Feature branch and has lost it: the run stops, and nothing falls back to the default branch.
          await this.deps.featureBranches?.missing(feature, { workItemId: workItem.id, stage }, name);
          return { status: 'failed', error: checkoutError(job.repo, missingFeatureBranchMessage(feature)), reason: FEATURE_BRANCH_MISSING, ...provenance };
        }
        if (feature && error instanceof BranchInTheWayError) {
          // Another branch stands where the Feature branch would go: no retry mends it, so the run stops once.
          await this.deps.featureBranches?.blocked(feature, error.inTheWay, { workItemId: workItem.id, stage }, name);
          return { status: 'failed', error: checkoutError(job.repo, blockedFeatureBranchMessage(feature, error.inTheWay)), reason: FEATURE_BRANCH_BLOCKED, ...provenance };
        }
        return { status: 'failed', error: checkoutError(job.repo, messageOf(error)), ...provenance };
      }
      provenance.repoCommit = workspace.commit;
      if (feature && worksFromTargetBranch(workspace.baseBranch, workspace.defaultBranch)) {
        started.targetNote = await this.recordTarget(job, { branch: workspace.baseBranch, defaultBranch: workspace.defaultBranch, featureId: feature.featureId, ...(created ? { created: true as const } : {}) }, log);
      }
      // A fix merges the target branch in before the cache is chosen: the merge can change a key file, such as the lock file, and the
      // cache is matched to the tree the job builds, not to the branch before the merge (bug 838).
      const merged = await handler.merge(run, workspace, gathered);
      if (isOutcome(merged)) {
        return merged;
      }
      const given = await this.giveCache(job, workItem, settings, workspace, rules.changesCode, log);
      workspace = { ...workspace, cache: given.cache };
      if (given.coldNote) {
        started.coldNote = given.coldNote;
      }
      // A job with the cache is told what to do when it needs a dependency the cache lacks.
      const warm = given.cache !== null;
      if (warm) {
        prompt = promptWith(false, true);
        provenance.promptVersion = prompt.version;
      }

      const checkedOut = await handler.checkedOut(run, workspace, gathered, merged);
      if (isOutcome(checkedOut)) {
        return checkedOut;
      }
      // A merge that stopped on conflicts leaves them to the agent, which is told how to resolve them.
      const conflicted = checkedOut.merge?.state === 'conflicts';
      if (conflicted) {
        prompt = promptWith(true, warm);
        provenance.promptVersion = prompt.version;
      }

      // With conflicts in the working tree the setup commands may need a file in conflict, such as a lockfile: they run once the agent has resolved them, before verification.
      if (rules.changesCode && settings.setupCommands.length > 0 && !conflicted) {
        const setup = await runCommands(this.deps, run, workspace, settings.setupCommands);
        if (setup.sandboxFailure !== undefined) {
          log.warn({ reason: setup.sandboxFailure }, 'the sandbox for the setup commands could not run; the agent was not started');
          return { ...commandSandboxOutcome(this.deps, setup.sandboxFailure), ...provenance };
        }
        if (!setup.passed) {
          log.warn({ command: setup.steps.at(-1)?.command }, 'setup failed; the agent was not started');
          return { status: 'failed', error: setupFailedError(describeFailure(setup)), ...provenance };
        }
      }

      // Fetched once the checkout is there, into the folder it made; a failure is listed in the section, not fatal.
      const references =
        this.deps.references && context.references && context.references.length > 0
          ? await this.deps.references.fetch({ project: job.project, jobId: job.id, links: context.references, folder: workspace.reference, signal, log })
          : null;
      // The plan's sources, pinned when it was written, copied for implement and review beside the reference files and within their limits.
      const sourcesGiven = await this.giveSources(job, settings, plan, workspace.reference, references, signal, log);
      // A review with the tools and sources from the plan, whose change writes documents, checks them against the sources, and its summary says so, or that
      // none could be copied; any other review, one with no reader credential among them, is as it was.
      const checked = stage === 'review' ? sourceCheck(discovery !== null, checkedOut.documents ?? [], sourcesGiven) : null;
      if (checked?.ran) {
        prompt = promptWith(conflicted, warm, checked);
        provenance.promptVersion = prompt.version;
        log.info({ sources: checked.checked.length, notCopied: checked.uncopied.length }, "the change writes documents; the review checks them against the plan's sources");
      }
      // The plugins the repo's settings turn on, fetched by the factory; one that cannot be is a warning on the job, which runs without it.
      const plugins = await this.givePlugins(job, workspace, signal, log);
      const task = taskMessage({
        base: renderTask(stage, context, name, references, sourcesGiven && sourcesSection(sourcesGiven.manifest, workspace.reference)),
        kind,
        branch: run.branch,
        resumed: workspace.resumed,
        pullRequest: run.pullRequest,
        failure: gathered.failure,
        openThreads: gathered.openThreads,
        earlierFindings: gathered.earlierFindings,
        rerun: rerun && rerunMessage(stage, rerun),
        plan: plan?.built ?? null,
        ...(catchUp ? { catchUp: catchUp.branch } : {}),
        ...checkedOut,
      });
      const maxCostUsd = settings.values.maxCostPerJobUsd ?? undefined;
      const model = chosenModel ?? undefined;
      const request: AgentRunRequest = {
          jobId: job.id,
          stage,
          cwd: workspace.path,
          clone: workspace.clone,
          home: workspace.home,
          reference: workspace.reference,
          allowedHosts: settings.values.allowedHosts,
          protectedPaths: settings.values.protectedPaths,
          holdoutFolders: settings.holdoutFolders,
          allowUnsandboxed: settings.values.allowUnsandboxedAgents,
          prompt: task,
          instructions: prompt.instructions,
          maxCostUsd,
          model,
          commandMinutes: settings.values.agentCommandMinutes,
          maxTurns: turnLimitOf(settings.values, stage),
          environment: { lines: settings.jobEnvironment, places: jobPlaces(workspace) },
          cacheReads: workspace.cache?.reads ?? [],
          ...(plugins.length > 0 ? { plugins: { folder: workspace.plugins, paths: plugins } } : {}),
          ...(discovery ? { discovery } : {}),
        };
      let result = await this.deps.agent.run(request, signal);
      let usage = result.usage;
      let ran = { ...provenance, sessionId: result.sessionId, model: result.model, usage };
      // Hosts the sandbox refused the agent's commands are named in what the stage says, with the setting that lets them through.
      const refused = refusedHostsNote(result.refusedHosts ?? [], 'agent');
      if (result.status === 'failed') {
        return { status: 'failed', error: refused ? `${result.error}\n\n${refused}` : result.error, reason: result.reason, ...ran };
      }
      // Every stage's answer passes through here: a credit to a tool or a model at its end is taken off before anything is posted.
      const attributed = withoutAttribution(result.text);
      // A plan starts at its first heading: a line or two the agent wrote about its own work before it is taken off, and the log says what.
      const leadIn = definition.startsAtHeading ? withoutLeadIn(attributed) : { text: attributed, dropped: null };
      if (leadIn.dropped) {
        log.warn({ dropped: leadIn.dropped }, "the agent wrote a lead-in before the answer's first heading, against its prompt; it is taken off");
      }
      let written = leadIn.text;
      if (written.length === 0) {
        return { status: 'failed', error: NO_RESULT_ERROR, ...ran };
      }
      // A Feature's plan has its Build order read before anything is written; the agent is asked once to correct one that cannot be.
      if (part?.role === 'plan') {
        const first = readBuildOrder(written, buildOrderInput(part));
        if (!first.ok) {
          log.warn({ problems: first.problems }, "the Feature's Build order cannot be read; the agent is asked to correct it");
          result = await this.deps.agent.run({ ...request, prompt: `${task}${buildOrderCorrection(written, first.problems)}` }, signal);
          usage = addUsage(usage, result.usage);
          ran = { ...provenance, sessionId: result.sessionId ?? ran.sessionId, model: result.model ?? ran.model, usage };
          if (result.status === 'failed') {
            return { status: 'failed', error: result.error, reason: result.reason, ...ran };
          }
          written = withoutLeadIn(withoutAttribution(result.text)).text;
          const second = readBuildOrder(written, buildOrderInput(part));
          if (!second.ok) {
            log.warn({ problems: second.problems }, "the Feature's Build order still cannot be read; nothing is written");
            return { status: 'failed', error: buildOrderFailedError(second.problems), ...ran };
          }
        }
        // Under factory:auto, the Plan says what refine changed of the stories with nobody looking; its parser does not read the section.
        written = withRefineChanged(written, part.refineChanged);
      }
      // A plan that used the discovery tools ends with its sources: each is pinned, and the plan is written with them as pinned.
      // Any other `sources` block, and every one of a plan without the tools, is defused: implement reads only the factory's own.
      // The section with the pinned sources is added by the handler, as the last thing done to the plan's text.
      let planSources: string | null = null;
      let pinnedRecord: PlanSourcesRecord | null = null;
      if (stage === 'plan') {
        const pinnedPlan = discovery && this.deps.sources ? await this.pinSources(job, written, signal, log) : { text: defuseSources(written), section: null, record: null };
        written = pinnedPlan.text;
        planSources = pinnedPlan.section;
        pinnedRecord = pinnedPlan.record;
      }
      // An answer that was asked for a Safety impact section and has none fails before anything of it is posted.
      if (safetyText && !hasSafetyImpactSection(written)) {
        log.warn('the answer has no Safety impact section and the repo is safety-critical; nothing is posted');
        return { status: 'failed', error: safetyImpactMissingError(stage), reason: SAFETY_IMPACT_MISSING, ...ran };
      }
      const footer = stageFooter(stage, prompt.version, workspace.commit, name);
      // The comment names the model that wrote or checked the change: the one the agent said it ran on, or the one it was asked for.
      const credit = modelsLine(stage, result.model ?? stageModel, authors);
      // What implement read with the discovery tools beyond the plan's sources is named on its pull request.
      const sourcesNote = discovery && stage === 'implement' ? await this.beyondSources(job, sourcesGiven?.pinned ?? [], log) : '';
      const outcome = await handler.finish(run, { workspace, gathered, checkedOut, written, footer, credit, ran, ...(sourcesNote ? { sourcesNote } : {}), ...(planSources ? { planSources } : {}), ...(checked ? { sourceCheck: checked } : {}) });
      if (pinnedRecord) {
        await this.recordPlanSources(job, pinnedRecord, outcome, log);
      }
      return refused ? withNote(outcome, refused) : outcome;
    } finally {
      if (workspace) {
        await this.deps.workspaces.remove(target).catch((error: unknown) => log.warn({ err: error }, 'could not remove the workspace'));
        // The job no longer reads its cache: one the repo no longer keeps may go.
        this.deps.jobCaches?.release(job.id);
      }
    }
  }

  /**
   * Who wrote the change a review or a test job checks, from the factory's records of the
   * work item's jobs (`changeAuthors`). Records that cannot be read fail the job while
   * independent checking is on (`on`), since the check cannot be made, and the error is
   * returned; with it off they are logged, and the comment says no writer is on record.
   */
  /**
   * The repo's warm cache for the job (`JobCaches`), recorded with the job, or null when it starts
   * cold. A cache that cannot be given is logged, and the job starts cold: it runs as it would have
   * without one. Where no sandbox runs, nothing keeps the read paths read-only, and the record says so.
   * A stage that changes code is given the warm-up's build output too (story 653). Such a stage on a
   * work item that allows new dependencies is given neither, and starts cold (story 667): no cache is looked
   * for or held, and the note its comment ends with comes back with it. So does the note of a job
   * whose branch's key files match no cache the repo has (bug 701). It is called once a fix has
   * merged the target branch in, so the key files are those of the tree the job builds (bug 838).
   */
  private async giveCache(job: JobRow, workItem: WorkItemSnapshot, settings: JobSettings, workspace: Workspace, changesCode: boolean, log: Logger): Promise<{ cache: JobCache | null; coldNote?: string }> {
    if (!this.deps.jobCaches) {
      return { cache: null };
    }
    const forDependencies = isStage(job.stage) && coldForDependencies(settings.warmUp, workItem.tags, job.stage);
    let given: { cache: JobCache | null; record: JobCacheRecord };
    if (forDependencies) {
      given = { cache: null, record: { key: null, cold: DEPENDENCIES_COLD_REASON } };
    } else {
      try {
        given = await this.deps.jobCaches.forJob(
          { project: job.project, repo: job.repo },
          settings.warmUp,
          { id: job.id, home: workspace.home, workspace: workspace.path, branches: cacheBranches(workspace) },
          { buildOutput: changesCode },
        );
      } catch (error) {
        log.warn({ err: error }, "could not give the job its repo's warm cache; it starts cold");
        given = { cache: null, record: { key: null, cold: `the cache could not be given: ${messageOf(error)}` } };
      }
    }
    const unconfined = given.cache !== null && given.cache.reads.length > 0 && !sandboxRuns(this.deps.platform ?? process.platform);
    const record: JobCacheRecord = unconfined ? { ...given.record, readOnly: false } : given.record;
    log.info(record, jobCacheLog(given.record));
    await Promise.resolve()
      .then(() => this.deps.recordCache?.(job, record))
      .catch((error: unknown) => log.warn({ err: error }, "could not record the job's cache with it"));
    if (forDependencies) {
      return { cache: null, coldNote: DEPENDENCIES_COLD_NOTE };
    }
    // A job whose branch's key files match no cache says so in its comment too (bug 701).
    return given.record.keyFiles ? { cache: null, coldNote: keyFilesColdNote(given.record.keyFiles) } : { cache: given.cache };
  }

  /**
   * The folders of the plugins the job's repo turns on, as the factory copied them for it, with
   * what it was given and what not recorded with the job and logged: as a warning when a declared
   * plugin could not be given, as the job then runs without it. Nothing for a repo that declares
   * none. A failure the fetcher did not account for is recorded the same way, and the job runs
   * with no plugins.
   */
  private async givePlugins(job: JobRow, workspace: Workspace, signal: AbortSignal, log: Logger): Promise<string[]> {
    if (!this.deps.plugins) {
      return [];
    }
    let given: JobPlugins;
    try {
      given = await this.deps.plugins.forJob({ workspace: workspace.path, folder: workspace.plugins, signal });
    } catch (error) {
      given = { record: { loaded: [], notLoaded: [], problem: `the plugins could not be given: ${messageOf(error)}` }, paths: [] };
    }
    const record = given.record;
    if (record === null) {
      return [];
    }
    if (pluginsWarn(record)) {
      log.warn({ plugins: record }, pluginsLogLine(record));
    } else {
      log.info({ plugins: record }, pluginsLogLine(record));
    }
    await Promise.resolve()
      .then(() => this.deps.recordPlugins?.(job, record))
      .catch((error: unknown) => log.warn({ err: error }, "could not record the job's plugins with it"));
    return record.problem === undefined ? given.paths : [];
  }

  /**
   * Pins the sources a plan's `sources` block names (`PlanSources.pin`) and gives back the plan
   * without the block, defused, and the factory's Sources section with them as pinned, and those
   * that could not be, with why. The handler adds the section last, after anything else it does to
   * the plan's text (`withSourcesSection`): that is what is written into the plan's work item, so
   * that approving it approves them. The record of what was pinned is given back to be kept with
   * the job once the plan is written, naming the plan's work item and the revision written
   * (`recordPlanSources`). A plan with no block has no section, and a record that pins nothing, so
   * that implement does not take the sources of an earlier plan job that wrote the same Plan
   * (`sourcesOfLastPlan`); a failure to pin is said of every line, and the plan is written.
   */
  private async pinSources(job: JobRow, written: string, signal: AbortSignal, log: Logger): Promise<{ text: string; section: string | null; record: PlanSourcesRecord | null }> {
    const read = parseSources(written);
    if (!this.deps.sources) {
      return { text: defuseSources(written), section: null, record: null };
    }
    // A plan that names no sources is recorded too, as pinning none: the newest plan job that wrote a Plan is the one implement holds it to.
    if (!read.found) {
      return { text: defuseSources(written), section: null, record: planSourcesRecord([], []) };
    }
    let pinned: Awaited<ReturnType<PlanSources['pin']>>;
    try {
      pinned = await this.deps.sources.pin(job.project, read.requests, signal);
    } catch (error) {
      signal.throwIfAborted();
      log.warn({ err: error }, "could not pin the plan's sources; the plan is written with none pinned");
      pinned = { pinned: [], unpinned: read.requests.map(({ line }) => ({ line, why: `it could not be pinned: ${messageOf(error).slice(0, 200)}` })) };
    }
    const notPinned = [...read.problems, ...pinned.unpinned];
    const record = planSourcesRecord(pinned.pinned, notPinned);
    if (notPinned.length > 0) {
      log.warn({ sources: record }, "some of the plan's sources could not be pinned; the plan says which");
    } else {
      log.info({ sources: record }, "the plan's sources are pinned");
    }
    return { text: defuseSources(read.text), section: sourcesSectionOf(pinned.pinned, notPinned), record };
  }

  /**
   * Keeps with the plan job what it pinned, once its plan is written: with the plan's work item
   * and the revision written, when it was written into one, which is what implement finds the
   * record by (`sourcesOfLastPlan`). Its failure is logged.
   */
  private async recordPlanSources(job: JobRow, record: PlanSourcesRecord, outcome: StageOutcome, log: Logger): Promise<void> {
    const plan = outcome.status === 'succeeded' && outcome.plan ? { id: outcome.plan.id, rev: outcome.plan.rev } : null;
    await Promise.resolve()
      .then(() => this.deps.recordSources?.(job, plan ? { ...record, plan } : record))
      .catch((error: unknown) => log.warn({ err: error }, "could not record the plan's sources with the job"));
  }

  /**
   * The plan's sources a job is given, copied into its reference folder: for implement, those of
   * the plan as approved; for review, those its work item's last implement job was given. Only
   * while the setting gives the stage the discovery tools. Null for a job that has none; a copy
   * that cannot be made is listed in its task, never fatal. Kept with the job's record.
   */
  private async giveSources(
    job: JobRow,
    settings: JobSettings,
    plan: PlanRun | null,
    folder: string,
    references: ReferenceManifest | null,
    signal: AbortSignal,
    log: Logger,
  ): Promise<{ pinned: PinnedSource[]; manifest: SourcesManifest } | null> {
    const stage = job.stage;
    if (!this.deps.sources || !(stage === 'implement' || stage === 'review') || !offersDiscovery(stage, settings.values.discovery)) {
      return null;
    }
    let pinned: PinnedSource[];
    let notPinned: SourcesManifest['skipped'] = [];
    if (stage === 'implement') {
      const built = plan?.built ?? null;
      const fromPlan = built ? pinnedFromPlan(built.text, job.project) : { pinned: [], unpinned: [] };
      // The factory's record of what the plan job that wrote the plan pinned is the authority: the plan's text can name no source beyond it.
      let recorded: string[] | null = null;
      if (built && fromPlan.pinned.length > 0) {
        try {
          recorded = (await this.deps.plannedSources?.(job, { id: built.id, rev: built.rev })) ?? null;
        } catch (error) {
          log.warn({ err: error }, "could not read what the plan job pinned; implement is given none of the plan's sources");
        }
      }
      const held = recordedOnly(fromPlan.pinned, recorded, job.project);
      pinned = held.pinned;
      notPinned = [...fromPlan.unpinned.map((each) => ({ source: each.line, reason: 'not-pinned' as const, detail: each.why })), ...held.skipped];
    } else {
      try {
        const given = (await this.deps.pinnedSources?.(job)) ?? [];
        // No record of what implement was given, though its task shows it was given some: the review is told, not left to think there were none.
        pinned = given === 'unrecorded' ? [] : given;
        notPinned = given === 'unrecorded' ? [{ source: 'the copies of the plan’s sources implement was given', reason: 'unrecorded' }] : [];
      } catch (error) {
        log.warn({ err: error }, 'could not read the sources implement was given; the review runs without them');
        pinned = [];
      }
    }
    if (pinned.length === 0 && notPinned.length === 0) {
      return null;
    }
    const tally = { files: references?.files.length ?? 0, bytes: (references?.files ?? []).reduce((sum, file) => sum + file.size, 0) };
    let fetched: SourcesManifest;
    try {
      fetched = pinned.length > 0 ? await this.deps.sources.fetch({ project: job.project, sources: pinned, folder, tally, signal, log }) : { files: [], skipped: [] };
    } catch (error) {
      signal.throwIfAborted();
      log.warn({ err: error }, "could not copy the plan's sources; the job runs without them");
      fetched = { files: [], skipped: pinned.map((source) => ({ source: sourceLine(source), reason: 'failed' as const, detail: messageOf(error).slice(0, 200) })) };
    }
    const manifest: SourcesManifest = { files: fetched.files, skipped: capSkipped([...notPinned, ...fetched.skipped]) };
    const record: GivenSourcesRecord = { stage, pinned: pinned.map(sourceLine), ...manifest };
    if (manifest.skipped.length > 0) {
      log.warn({ files: manifest.files.length, skipped: manifest.skipped }, "some of the plan's sources could not be copied for the job; its task says which");
    } else {
      log.info({ files: manifest.files.length }, "the plan's sources are copied for the job");
    }
    await Promise.resolve()
      .then(() => this.deps.recordSources?.(job, record))
      .catch((error: unknown) => log.warn({ err: error }, "could not record the job's sources with it"));
    return { pinned, manifest };
  }

  /** What the job read with the discovery tools beyond its sources, as the pull request says it; nothing when its calls cannot be read, which is logged. */
  private async beyondSources(job: JobRow, pinned: PinnedSource[], log: Logger): Promise<string> {
    try {
      return beyondSourcesNote(readsBeyond((await this.deps.discoveryCalls?.(job)) ?? [], pinned, job.project), pinned.length > 0);
    } catch (error) {
      log.warn({ err: error }, "could not read the job's discovery calls; the pull request does not say what it read beyond the plan's sources");
      return '';
    }
  }

  /**
   * Records that the job worked from its Feature's branch in place of the default branch, with
   * the job and in the log, and gives back the note its comment ends with.
   */
  private async recordTarget(job: JobRow, record: TargetBranchRecord, log: Logger): Promise<string> {
    log.info(record, record.created ? 'the job works from the Feature branch, which it created from the default branch' : 'the job works from the Feature branch, not the default branch');
    await Promise.resolve()
      .then(() => this.deps.recordTargetBranch?.(job, record))
      .catch((error: unknown) => log.warn({ err: error }, "could not record the job's Feature branch with it"));
    return featureBranchNote(record.branch, record.featureId, record.defaultBranch);
  }

  private async findAuthors(job: JobRow, stage: Stage, on: boolean, log: Logger): Promise<ChangeAuthors | string> {
    try {
      return changeAuthors((await this.deps.changeHistory?.(job)) ?? [], job.id);
    } catch (error) {
      log.warn({ err: error }, 'could not read the records of who wrote the change');
      return on ? authorsUnreadableError(stage, messageOf(error)) : NO_AUTHORS;
    }
  }

  /**
   * Finds out whether the stage has been completed for the work item before, and what
   * people wrote since. Null for a first run. A work item with more comments than its
   * context holds is read further back, up to the cap, so that feedback is not cut off. A
   * plan kept in a work item of its own is the previous result as it stands there now, with
   * people's comments on it among the feedback (`rerunFromPlan`).
   */
  private async findRerun(job: JobRow, stage: Stage, context: WorkItemContext, log: Logger, plan: PlanRun | null): Promise<Rerun | null> {
    const previous = (await this.deps.previousRun?.(job)) ?? null;
    const { comments, totalComments } =
      context.totalComments > context.comments.length ? await this.deps.context.listComments(job.project, job.workItemId, MAX_SCANNED_COMMENTS) : context;
    const found = planRerun({ stage, previous, comments, totalComments });
    const current = plan?.current ?? null;
    const fromPlan = current ? rerunFromPlan(found, current, await planComments(this.deps, job, current, log)) : found;
    // What changed in the work item itself since the previous result was posted (bug 749); a plan kept in a work item of its own has no time of its own here.
    const postedAt = found?.postedAt;
    const rerun = fromPlan && { ...fromPlan, workItem: workItemChanges(await this.textWhenPosted(job, postedAt, log), workItemTextOf(context)) };
    if (rerun) {
      if (rerun.workItem.known) {
        log.info({ changed: rerun.workItem.changed.map((each) => each.field), since: postedAt }, "the work item's text was compared with what it was when the previous result was posted");
      }
      log.info({ previousJobId: rerun.previousJobId, feedbackComments: rerun.feedback.length, leftOut: rerun.olderLeftOut + rerun.unread }, 'the stage is rerun with feedback');
      await Promise.resolve()
        .then(() => this.deps.recordRerun?.(job, { feedbackComments: rerun.feedback.length, previousJobId: rerun.previousJobId }))
        .catch((error: unknown) => log.warn({ err: error }, 'could not record the rerun on the job'));
    }
    return rerun;
  }

  /**
   * The work item's text as it was when the previous result was posted, from its history; null
   * when that time is not known or the history cannot be read, which is logged: the agent is
   * then told that the factory could not tell what changed.
   */
  private async textWhenPosted(job: JobRow, postedAt: string | undefined, log: Logger): Promise<WorkItemText | null> {
    if (postedAt === undefined) {
      return null;
    }
    try {
      return await this.deps.context.textAsOf(job.project, job.workItemId, postedAt);
    } catch (error) {
      log.warn({ err: error, postedAt }, 'could not read the work item as it was when the previous result was posted; the agent is told the factory could not tell what changed');
      return null;
    }
  }
}

/** The work item's text as a stage is given it now, to compare with what it was. */
const workItemTextOf = (context: WorkItemContext): WorkItemText => ({ title: context.workItem.title, description: context.description, acceptanceCriteria: context.acceptanceCriteria });

/** What the runner learns of a job once its repo is checked out that the job's comment ends with. */
interface Started {
  /** That the job worked from its Feature's branch, not the default branch. */
  targetNote?: string;
  /** That the job started cold because its work item allows new dependencies (story 667), or because its branch's key files match no cache (bug 701). */
  coldNote?: string;
}

/** What a job's record keeps of the Feature branch it worked from (the `target-branch` event). */
export interface TargetBranchRecord {
  branch: string;
  defaultBranch: string;
  /** The Feature the branch is of. */
  featureId: number;
  /** True when this job gave the remote the branch, from the default branch. */
  created?: true;
}

/** Why a job failed when its Feature's branch is not in the remote any more: the job's record keeps it. */
export const FEATURE_BRANCH_MISSING = 'feature_branch_missing';
/** The reason a job fails when another branch stands where its Feature branch would go: not retried, as a person must rename or delete that branch. */
export const FEATURE_BRANCH_BLOCKED = 'feature_branch_blocked';

/**
 * A stage's outcome with a note at the end of the comment's body, or after the error: the hosts
 * the sandbox refused its agent, that the job worked from its Feature's branch, or that the job
 * started cold because its work item allows new dependencies.
 */
function withNote(outcome: StageOutcome, note: string): StageOutcome {
  if (outcome.status === 'succeeded') {
    return { ...outcome, summary: withNoteBeforeFooter(outcome.summary, note) };
  }
  if (outcome.status === 'failed') {
    return { ...outcome, error: `${outcome.error}\n\n${note}` };
  }
  return outcome;
}
