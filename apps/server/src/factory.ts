// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { brandName, startOfDay } from '@sigil-factory/shared';
import { AdoBuilds } from './ado/builds.js';
import { AdoClient } from './ado/client.js';
import { adoCredentialFrom, gitAuthHeader, MISSING_CHOSEN } from './ado/credential.js';
import { EntraTokens } from './ado/entra.js';
import { AdoDirectory } from './ado/directory.js';
import { askAsPrincipal, OwnIdentitySource } from './ado/own-identity.js';
import { AdoPullRequests } from './ado/pull-requests.js';
import { AdoWorkItemGateway } from './ado/work-items.js';
import { AdoReferenceFetcher } from './stages/reference-fetch.js';
import { AdoDiscovery, discoveryClients } from './discovery/ado-discovery.js';
import { readerCredentialFrom, type ReaderCredentialSource } from './ado/reader-credential.js';
import { PlanSources, sourcesOfLastImplement, sourcesOfLastPlan } from './discovery/source-fetch.js';
import type { DiscoveryCall } from './discovery/sources.js';
import { DiscoveryTools } from './discovery/tools.js';
import { claudeCredentialFrom } from './agent/environment.js';
import { AgentRunner, type QueryFunction } from './agent/runner.js';
import { sandboxRuns, type ServiceFolders } from './agent/sandbox.js';
import { ADO_CREDENTIAL_NAMES } from './credentials/choices.js';
import { CREDENTIAL_NAMES, type CredentialStore } from './credentials/store.js';
import type { Db } from './db/client.js';
import type { JobRow } from './db/schema.js';
import { FeatureProposalRepository } from './db/feature-proposals.js';
import { FeatureRunRepository } from './db/feature-runs.js';
import { FeatureRunStoryRepository } from './db/feature-run-stories.js';
import { JobRepository } from './db/jobs.js';
import { OperationalState } from './db/operational-state.js';
import { PullRequestRecords } from './db/pull-requests.js';
import { SettingsRepository } from './db/settings.js';
import { SlackStore } from './db/slack.js';
import { clearDrainAtStart, recordDrainDeadline } from './drain/actions.js';
import { jobMeterFor } from './host/job-meter.js';
import { currentCapacity } from './host/machine.js';
import type { Logger } from './logger.js';
import { Notifier } from './notify/notifier.js';
import { AuditLog, type AuditEntry } from './db/audit.js';
import { personName } from './notify/buttons.js';
import { JobActions } from './orchestrator/actions.js';
import { auditedBranchDeletes, auditedJobs, auditedPullRequests, auditedPushes, auditedWorkItems } from './orchestrator/audited.js';
import { ChatActions } from './orchestrator/chat-actions.js';
import type { TagAdder, WorkItemStateGateway } from './orchestrator/ports.js';
import { Discovery } from './orchestrator/discovery.js';
import { DirectoryRecords } from './db/renames.js';
import { FeatureBranches } from './orchestrator/feature-branch.js';
import { FeatureImplementer } from './orchestrator/feature-implementer.js';
import { FeatureRunWatch } from './orchestrator/feature-run-watch.js';
import { featurePhaseHandlers } from './orchestrator/feature-phases.js';
import { FeaturePlanner } from './orchestrator/feature-planner.js';
import { bugTriageReady, runTotals, withFeatureRunTotals } from './orchestrator/feature-progress.js';
import { FeatureRunJobRouter } from './orchestrator/feature-run-jobs.js';
import { FeatureRefiner } from './orchestrator/feature-refiner.js';
import { FeatureReviewer, featurePullRequestRoutes, guardCompletions } from './orchestrator/feature-reviewer.js';
import { Intake } from './orchestrator/intake.js';
import { Periodic } from './orchestrator/periodic.js';
import { PlanApprovals } from './orchestrator/plan-approvals.js';
import { PlanTypes } from './orchestrator/plan-types.js';
import { Poller } from './orchestrator/poller.js';
import { PullRequestWatcher } from './orchestrator/pull-request-watcher.js';
import { signedPullRequests, signedWorkItems } from './orchestrator/signed.js';
import { StuckTagRepair } from './orchestrator/stuck-tag-repair.js';
import { DEFAULT_REPAIR_INTERVAL_MS, DEFAULT_STUCK_AFTER_MS } from './orchestrator/stuck-tags.js';
import { finalTagAfter } from './orchestrator/transitions.js';
import { Worker } from './orchestrator/worker.js';
import { recordSource } from './records/azure-devops.js';
import type { RecordAzureDevOpsSource } from './records/export.js';
import { FactoryStageRunner } from './stages/runner.js';
import type { GitRunner } from './workspace/git.js';
import { priorityWords } from './workspace/priority.js';
import { jobPriorityTools } from './workspace/shell.js';
import { adoRemoteUrl, jobFolders, WorkspaceManager } from './workspace/workspaces.js';
import { PluginFetcher } from './plugins/fetcher.js';
import { WarmUpRepository } from './db/warm-ups.js';
import { CacheKeeper, CacheUse } from './warm-up/cache-keeper.js';
import { JobCaches } from './warm-up/job-caches.js';
import { WarmUps } from './warm-up/warm-ups.js';

export interface FactoryTimings {
  /** How often to look for trigger tags in Azure DevOps. */
  pollIntervalMs: number;
  /** How often the worker looks for queued jobs. */
  workerIntervalMs: number;
  /**
   * How many jobs may run at once. Given, it holds whatever the Jobs at once setting says, as
   * tests need; left out, the worker reads the setting each time it looks at the queue, and
   * this default only where the setting cannot be read.
   */
  concurrency: number;
  /** How often to refresh the list of projects and repos. */
  discoveryIntervalMs: number;
  /** How often the poller looks for work items left with a running tag and no job. */
  stuckTagRepairIntervalMs: number;
  /** How long such an item must have been quiet before its running tag is cleared. */
  stuckAfterMs: number;
  /** How often to look at the pull requests the factory opened, for a finished one and for a reviewer's vote. */
  pullRequestPollIntervalMs: number;
  /**
   * How often to ask the remote of each repo with a warm-up whether its default branch has moved,
   * and to fetch it when it has, outside any job (bug 708): a new key's warm-up then runs before
   * the next job, not when that job finds no cache.
   */
  warmUpLookIntervalMs: number;
}

export const DEFAULT_TIMINGS: FactoryTimings = {
  pollIntervalMs: 30_000,
  workerIntervalMs: 5_000,
  concurrency: 2,
  discoveryIntervalMs: 60 * 60_000,
  stuckTagRepairIntervalMs: DEFAULT_REPAIR_INTERVAL_MS,
  stuckAfterMs: DEFAULT_STUCK_AFTER_MS,
  pullRequestPollIntervalMs: 60_000,
  warmUpLookIntervalMs: 5 * 60_000,
};

export interface FactoryDependencies {
  db: Db;
  logger: Logger;
  /** The service's work folder, outside the data folder; clones and job workspaces live under it. */
  workDir: string;
  /** The permission rules that deny the agent's file tools the data folder and the master key (`Config.agentDeniedPaths`). */
  agentDeniedPaths: string[];
  /** The service's folders that the agent's sandbox keeps from the agent's commands (`Config.agentSandbox`). */
  agentSandbox: ServiceFolders;
  /** The platform the factory runs on, which decides whether the agent's sandbox runs. The running one's without it. */
  platform?: NodeJS.Platform;
  /** Null while no master key is available. */
  credentials: CredentialStore | null;
  timings?: Partial<FactoryTimings>;
  /** Replaceable for tests. */
  fetch?: typeof fetch;
  query?: QueryFunction;
  git?: GitRunner;
}

export interface Factory {
  poller: Poller;
  /** Watches the pull requests the factory opened. */
  pullRequestWatcher: PullRequestWatcher;
  worker: Worker;
  discovery: Discovery;
  /** Cancel and retry, for the dashboard. */
  actions: JobActions;
  /** Starts a stage on the word of a dashboard user. */
  intake: Pick<Intake, 'startStage'>;
  /** What a button pressed on one of the factory's Slack messages does. */
  chat: Pick<ChatActions, 'press'>;
  /** Whether each enabled project's process has the plan work item type, for the Health screen. */
  planTypes: Pick<PlanTypes, 'fresh' | 'current'>;
  /** What the record of a change reads from Azure DevOps: the plans' work items and history, and the pull requests' state. Reads only. */
  azureDevOps: RecordAzureDevOpsSource['gateway'];
  /** The States of a work item type, with their categories: a Feature run's page sorts its bugs by them. Reads only. */
  workItemStates: Pick<WorkItemStateGateway, 'typeStates'>;
  organizationUrl: string;
  timings: FactoryTimings;
  /** How many jobs may run at once now, as the worker reads it: the Jobs at once setting, or the timings' fixed number. */
  jobsAtOnce(): Promise<number>;
  /**
   * Removes a repo's warm caches for a person (story 654): no job is given one again, each goes once
   * no running job uses it, and a fresh warm-up is looked for. Answers the keys removed, and whether
   * the repo was looked at again (false until a job has fetched it since the factory started).
   */
  warmCaches: { remove(target: { project: string; repo: string }): Promise<{ keys: string[]; requeued: boolean }> };
  /** Stops polling and discovery, and cancels running jobs (see `Worker.stop`). */
  stop(): Promise<void>;
}

/**
 * How long a stop of the service may take in all. The worker gives the jobs it cancels
 * `DEFAULT_STOP_DEADLINE_MS` of it; the service definitions in `deploy/` give a stop 30
 * seconds before they kill the process, so both stay inside that.
 */
export const SHUTDOWN_DEADLINE_MS = 25_000;

export type FactoryStart ={ started: true; factory: Factory } | { started: false; reason: string };

/**
 * Holds the factory for the life of the service. When it could not start at first (no
 * Azure DevOps token yet, say), `ensureStarted` tries again, so storing what was missing
 * is enough and the service does not have to be restarted.
 */
export class FactoryHost {
  private pending: Promise<FactoryStart> | null = null;

  constructor(
    public current: FactoryStart = { started: false, reason: 'not started' },
    private readonly start?: () => Promise<FactoryStart>,
  ) {}

  /** The running factory, or null. */
  get factory(): Factory | null {
    return this.current.started ? this.current.factory : null;
  }

  async ensureStarted(): Promise<FactoryStart> {
    if (this.current.started || !this.start) {
      return this.current;
    }
    // Two requests at once must not start two factories.
    this.pending ??= this.start()
      .then((result) => {
        this.current = result;
        return result;
      })
      .finally(() => {
        this.pending = null;
      });
    return this.pending;
  }

  async stop(): Promise<void> {
    await this.pending?.catch(() => undefined);
    if (this.current.started) {
      await this.current.factory.stop();
    }
  }
}

/**
 * How many jobs may run at once, as the worker reads it each time it looks at the queue: the
 * Jobs at once setting, so that a change applies without a restart. None when the timings fix
 * the number (`fixed`), as tests do; the worker then holds to it.
 */
export function jobsAtOnceLimit(settings: Pick<SettingsRepository, 'jobsAtOnce'>, fixed: number | undefined): (() => Promise<number>) | undefined {
  return fixed === undefined ? () => settings.jobsAtOnce() : undefined;
}

/**
 * Builds the factory from its parts and starts it: discovery, the poller that turns
 * tagged work items into jobs, and the worker that runs them. It starts only when it has
 * what it needs: an unlocked credential store, the organization URL and an Azure DevOps
 * credential. Even then it does nothing until a project, a repo and a user are enabled
 * in the settings.
 */
export async function startFactory(deps: FactoryDependencies): Promise<FactoryStart> {
  const { db, logger, credentials } = deps;
  const timings = { ...DEFAULT_TIMINGS, ...deps.timings };
  const settings = new SettingsRepository(db);

  if (!credentials) {
    return { started: false, reason: 'the credential store is locked (no master key)' };
  }
  const organizationUrl = await settings.getOrganizationUrl();
  if (!organizationUrl) {
    return { started: false, reason: 'no Azure DevOps organization URL is set' };
  }
  const adoChoice = await settings.getAdoCredentialChoice();
  if (!(await credentials.info(ADO_CREDENTIAL_NAMES[adoChoice]))) {
    return { started: false, reason: MISSING_CHOSEN[adoChoice] };
  }

  const jobs = new JobRepository(db);
  // One credential source for the REST client and for git, read on every request: the
  // choice, the token and the service principal can all change without a restart, and the
  // service principal's Entra token is cached once for both.
  const tokens = new EntraTokens({ fetch: deps.fetch });
  const adoCredential = adoCredentialFrom(credentials, { choice: () => settings.getAdoCredentialChoice(), tokens });
  const client = new AdoClient({ organizationUrl, credential: adoCredential, fetch: deps.fetch });
  // Who the factory is as the service principal, so that intake knows a trigger tag its own app added (factory:auto).
  const ownIdentity = new OwnIdentitySource({
    choice: () => settings.getAdoCredentialChoice(),
    storedPrincipal: () => credentials.get(CREDENTIAL_NAMES.azureDevOpsServicePrincipal),
    ask: askAsPrincipal({ organizationUrl, tokens, fetch: deps.fetch }),
    logger,
  });
  // Everything the factory changes in Azure DevOps goes through these three, so wrapping
  // them records every such change in the audit log.
  const audit = new AuditLog(db);
  const record = (entry: AuditEntry) => audit.record(entry);
  // What the deployment calls the factory and the line it signs its comments with are read where
  // they are used, so a change in the settings shows in the next comment without a restart.
  const factoryName = async () => brandName(await settings.getBrandName());
  const signature = () => settings.getBrandSignature();
  // The record of the Feature runs, which each job also asks for its Feature's branch.
  const featureRuns = new FeatureRunRepository(db);
  // Every comment on a Feature that has a run ends with the run's running total: its jobs so far and their estimated cost.
  const runTotalsOf = async (project: string, id: number) => {
    const run = await featureRuns.find(project, id);
    return run ? runTotals(await jobs.forFeatureRun(run.id)) : null;
  };
  const gateway = withFeatureRunTotals(signedWorkItems(auditedWorkItems(new AdoWorkItemGateway(client), record, logger), signature, logger), runTotalsOf, logger);
  // A Feature run that stops with no story to blame (a phase that could not start, a Feature branch gone) tells the Feature's owner.
  // The Feature's owner by name, as Azure DevOps shows them, whom the run's notices name; null when it cannot be read.
  const featureOwner = (project: string, featureId: number) => gateway.getWorkItem(project, featureId).then((item) => item.assignedTo?.name ?? null, () => null);
  const notifyRunStopped = async (stopped: { project: string; featureId: number; phase: string; reason: string }) => {
    const run = await featureRuns.find(stopped.project, stopped.featureId);
    if (!run) {
      return;
    }
    const owner = await featureOwner(stopped.project, stopped.featureId);
    await notifier.notifyFeatureRun({ kind: 'run-stopped', project: run.project, repo: run.repo, feature: { id: run.featureId, title: run.featureTitle }, owner, phase: stopped.phase, reason: stopped.reason });
  };
  // The triage of a bug a Feature run had triaged is notified as any job is, to the bug's thread; the Feature's owner is told in the Feature's too.
  const notifyBugTriaged = async (job: JobRow) => {
    const run = job.stage === 'triage' ? await featureRuns.triagedBug(job.project, job.workItemId) : undefined;
    if (!run || !bugTriageReady(job, run)) {
      return;
    }
    const owner = await featureOwner(run.project, run.featureId);
    const bug = { id: job.workItemId, title: job.workItemTitle ?? '', type: job.workItemType ?? 'Bug' };
    await notifier.notifyFeatureRun({ kind: 'bug-triaged', project: run.project, repo: run.repo, feature: { id: run.featureId, title: run.featureTitle }, owner, bug, jobId: job.id });
  };
  // Refine on a Feature: a job for the Feature and one for each of its stories, whose ends the worker tells it. The
  // notifier is made further down, and is asked only once a phase ends.
  const featureRefiner: FeatureRefiner = new FeatureRefiner({
    workItems: gateway,
    jobs,
    runs: featureRuns,
    proposals: new FeatureProposalRepository(db),
    organizationUrl,
    factoryName,
    notify: (job, after) => notifier.notifyJob(job, after),
    logger,
  });
  // Plan on a Feature: one plan job for the Feature, which writes the Feature's Plan; it starts by writing what refine proposed.
  const featurePlanner = new FeaturePlanner({
    workItems: gateway,
    jobs,
    runs: featureRuns,
    proposals: featureRefiner,
    planSettings: (scope) => settings.effective(scope),
    notify: (job, after) => notifier.notifyJob(job, after),
    logger,
  });
  // Implement on a Feature: the stories one at a time in the approved Plan's order, each through its steps as jobs of the run, and
  // merged into the Feature branch once it clears the bar. It completes the stories' pull requests: the one caller of `complete`.
  // `pullRequests` is made further down, and is used only once a job of the run has ended.
  const featureRunStories = new FeatureRunStoryRepository(db);
  const featureImplementer: FeatureImplementer = new FeatureImplementer({
    workItems: gateway,
    jobs,
    runs: featureRuns,
    stories: featureRunStories,
    // Every completion is guarded: one into the default branch is refused before it is sent, as the factory never completes one.
    pullRequests: {
      getState: (location) => pullRequests.getState(location),
      publish: (location) => pullRequests.publish(location),
      complete: (location, completion) => guardCompletions(pullRequests, async (project, repo, branch) => (await workspaceManager.remoteHeads(project, repo, branch)).defaultBranch).complete(location, completion),
    },
    branchHead: async ({ project, repo, branch }) => (await workspaceManager.remoteHeads(project, repo, branch)).head,
    rounds: async (scope) => (await settings.effective(scope)).fixAndAddressRounds,
    reviewPostSeverity: async (scope) => (await settings.effective(scope)).reviewPostSeverity,
    stuckSettings: async (scope) => {
      const { stuckRetries, stuckAction } = await settings.effective(scope);
      return { stuckRetries, stuckAction };
    },
    notify: (notice) => notifier.notifyFeatureRun(notice),
    factoryName,
    logger,
    // Between stories: new bugs triaged, stories added since the Plan was approved put last, bugs set to Active built next, and
    // the Plan's approval looked at. A paused factory (`state` is made further down, read only once a story ends) starts no story.
    changes: { between: (run, read) => featureRunWatch.between(run, read) },
    hold: () => state.queueHold(),
    // Between stories, a default branch that moved on is merged into the Feature branch first, where the factory may fix conflicts by itself.
    catchUp: {
      enabled: async (scope) => (await settings.effective(scope)).autoFixConflicts,
      remoteHeads: (project, repo, branch) => workspaceManager.remoteHeads(project, repo, branch),
    },
    // Once every story is merged, the run opens the Feature's pull request into the default branch and reviews the Feature.
    review: { fromImplement: (run, rows) => featureReviewer.fromImplement(run, rows) },
  });
  // The Feature's pull request into the default branch, and review, address, fix and release notes on it. The factory never completes it.
  const featureReviewer: FeatureReviewer = new FeatureReviewer({
    workItems: gateway,
    jobs,
    runs: featureRuns,
    stories: featureRunStories,
    pullRequests: { ensureOpen: (request) => pullRequests.ensureOpen(request), addLabel: (location, name) => pullRequests.addLabel(location, name), updateDescription: (location, text) => pullRequests.updateDescription(location, text) },
    ownership: { recordOpened: (opened) => pullRequestRecords.recordOpened(opened) },
    remote: {
      remoteHeads: (project, repo, branch) => workspaceManager.remoteHeads(project, repo, branch),
      deleteBranch: (project, repo, branch, commit) => branchDeletes.deleteBranch(project, repo, branch, commit),
    },
    reviewerMode: async (scope) => (await settings.effective(scope)).prReviewer,
    implement: featureImplementer,
    // factory:auto on the Feature: a failed pipeline run, or findings at or above the severity its review posted from, on its pull request start fix or address, up to the rounds.
    autoSettings: async (scope) => {
      const { allowFactoryAuto, fixAndAddressRounds } = await settings.effective(scope);
      return { allowFactoryAuto, fixAndAddressRounds };
    },
    notify: (notice) => notifier.notifyFeatureRun(notice),
    // The pull request into the default branch, open: one of the moments the Feature's owner is told of.
    notifyOpened: async (run, pullRequest) => {
      const owner = await featureOwner(run.project, run.featureId);
      await notifier.notifyFeatureRun({ kind: 'pull-request-open', project: run.project, repo: run.repo, feature: { id: run.featureId, title: run.featureTitle }, owner, pullRequest });
    },
    factoryName,
    logger,
  });
  // The changes under a running Feature, looked at by every poll as well as between stories, so that a bug filed while a long
  // story is built is triaged at once. Its triage is an ordinary job, notified as any job is.
  const featureRunWatch: FeatureRunWatch = new FeatureRunWatch({ workItems: gateway, jobs, runs: featureRuns, resumeHeld: () => featureImplementer.resumeHeld(), factoryName, logger });
  // Each job of a Feature run goes to its phase by its stage, and a plan job to the phase its run is in (the Feature's plan, or a
  // story's in implement); the stuck-tag repair asks the phase the run is in.
  const featureRunJobs = new FeatureRunJobRouter(
    [
      { phase: 'refine', stages: ['refine'], jobs: featureRefiner },
      { phase: 'plan', stages: ['plan'], jobs: featurePlanner },
      { phase: 'implement', stages: ['plan', 'implement', 'review', 'address', 'fix'], jobs: featureImplementer },
      ...featurePullRequestRoutes(featureReviewer),
    ],
    featureRuns,
    logger,
  );
  const intake = new Intake(
    jobs,
    gateway,
    {
      isAllowedUser: (user, scope) => settings.isAllowedUserFor(user, scope),
      resolveRepo: (project, repo) => settings.resolveRepo(project, repo),
      enabledRepos: (project) => settings.enabledRepos(project),
      // Read for each trigger that carries factory:auto, so a change applies to the next one.
      allowsFactoryAuto: async (scope) => (await settings.effective(scope)).allowFactoryAuto,
      factoryName,
      factoryIdentity: () => ownIdentity.current(),
      // A phase tag on a Feature starts or continues its run; the phases that are built are plugged in here.
      featureRuns: {
        runs: featureRuns,
        workItems: gateway,
        handlers: featurePhaseHandlers({ refine: featureRefiner.handler, plan: featurePlanner.handler, implement: featureImplementer.handler, pullRequest: featureReviewer.handler }),
        // A phase tag waits while a job of the run's last phase is still going.
        busy: (run) => jobs.hasActiveFeatureRunJob(run.id),
        // With factory:auto on the Feature and plan approval off for the repo, factory:implement builds from the Plan as written.
        planApproval: async (scope) => (await settings.effective(scope)).planApproval,
        writtenPlan: (run) => featurePlanner.asWritten(run),
        notifyStopped: notifyRunStopped,
      },
    },
    logger,
  );
  // Clears a running tag that no job stands behind; the poller runs it now and then. A Feature's run is asked about the Feature's.
  const stuckTags = new StuckTagRepair(gateway, gateway, jobs, record, { resolveRepo: (project, repo) => settings.resolveRepo(project, repo), featureRunOnRecord: async (project, id) => (await featureRuns.find(project, id)) !== undefined, stuckAfterMs: timings.stuckAfterMs, factoryName, featureRuns: featureRunJobs }, logger);
  // Where each project's plans go, by the settings read for it each time it is checked.
  const planSettings = async (project: string) => settings.effective({ project });
  const planTypes = new PlanTypes(gateway, { enabledProjects: () => settings.enabledProjects(), settingsFor: planSettings }, logger);
  // A plan approved from Slack is moved to Approved by the factory, and is the presser's approval by the factory's record of it.
  const slackStore = new SlackStore(db);
  const slackApproval = async (project: string, planId: number, approvedRev: number) => {
    const found = await slackStore.approvalAt(project, planId, approvedRev);
    return found ? { by: personName({ name: found.slackUserName, email: found.email }), rev: found.rev, at: new Date(found.approvedAt).toISOString(), email: found.email } : null;
  };
  const isFactoryApprover = (by: TagAdder) => intake.isFactoryApprover(by);
  // The plans a press of Approve is moving to Approved now, whose record is not written yet: a poll leaves them for the next.
  const approvingFromSlack = new Set<string>();
  // A plan that waits for approval and is moved to Approved starts implement, as if its approver had added factory:implement.
  const approvals = new PlanApprovals(
    gateway,
    jobs,
    intake,
    { settingsFor: planSettings, slackApproval, isFactoryApprover, approvingFromSlack: (project, planId) => approvingFromSlack.has(`${project}#${planId}`), factoryName },
    logger,
  );
  const poller = new Poller(
    gateway,
    intake,
    {
      intervalMs: timings.pollIntervalMs,
      enabledProjects: () => settings.enabledProjects(),
      repair: { intervalMs: timings.stuckTagRepairIntervalMs, run: (projects) => stuckTags.run(projects) },
      approvals: (projects) => approvals.run(projects),
      featureRuns: (projects) => featureRunWatch.poll(projects),
    },
    logger,
  );

  const warmUpRepository = new WarmUpRepository(db);
  // Which caches running jobs use, so that the keeper removes none of them; and the keeper, which removes what is not kept.
  const cacheUse = new CacheUse();
  const cacheKeeper = new CacheKeeper({
    workDir: deps.workDir,
    repository: warmUpRepository,
    use: cacheUse,
    keptRepos: () => settings.warmUpRepos(),
    // A Feature branch's cache is kept while its run has not finished (bug 708).
    keptBranches: async () => (await featureRuns.withFeatureBranch()).flatMap((run) => (run.branch === null ? [] : [{ project: run.project, repo: run.repo, branch: run.branch }])),
    logger,
    record,
  });
  const pruneCaches = () => void cacheKeeper.prune();
  const workspaceManager = new WorkspaceManager({
    workDir: deps.workDir,
    remoteUrl: (project, repo) => adoRemoteUrl(organizationUrl, project, repo),
    // Built again for every command that reaches Azure Repos, so a renewed Entra token is the one sent.
    authHeader: async () => gitAuthHeader(await adoCredential()),
    git: deps.git,
    // Each fetch is when the factory sees a repo's default branch move: its warm cache is looked at then, and the Feature branch of the job's run with it (bug 708).
    // `warmUps` is made below, from these workspaces, before any job can fetch.
    onFetched: (target, fetched) => void warmUps.consider(target, { baseBranch: fetched.defaultBranch, featureBranch: fetched.featureBranch }),
  });
  const workspaces = auditedPushes(workspaceManager, record, logger);
  const branchDeletes = auditedBranchDeletes(workspaceManager, record, logger);
  const platform = deps.platform ?? process.platform;
  const warmUps = new WarmUps({
    workDir: deps.workDir,
    repository: warmUpRepository,
    workspaces: workspaceManager,
    settingsFor: (scope) => settings.jobSettings(scope),
    warmUpOf: (target) => settings.warmUpOf(target.project, target.repo),
    logger,
    record,
    // A warm-up queued is looked at at once: it starts if there is room and no job to take it.
    onQueued: () => void worker.pump().catch((error: unknown) => logger.warn({ err: error }, 'could not look at the queue after queuing a warm-up')),
    // A new cache makes the repo's oldest one past those kept.
    onFilled: pruneCaches,
    platform,
    serviceFolders: deps.agentSandbox,
  });
  // Every few minutes, outside any job, each repo with a warm-up is asked whether its default branch moved, and fetched if it did (bug 708).
  const warmUpLooks = new Periodic(async () => {
    for (const target of await settings.warmUpRepos().catch(() => [])) {
      await workspaceManager.refresh(target.project, target.repo).catch((error: unknown) => logger.warn({ err: error, project: target.project, repo: target.repo }, "could not ask whether the repo's default branch moved, for its warm cache; the next look asks again"));
    }
  });
  // Looked for once, here: the agents' Claude Code processes and the repos' commands start at a job's priority on Linux (bug 699).
  const priority = jobPriorityTools();
  logger.info({ priority }, priorityWords(priority));
  const agent = new AgentRunner({
    jobs,
    credential: async () => claudeCredentialFrom(credentials, await settings.getClaudeChoice()),
    logger,
    query: deps.query,
    deniedPaths: deps.agentDeniedPaths,
    sandbox: { platform, service: deps.agentSandbox },
    priority,
  });
  if (!sandboxRuns(platform)) {
    logger.warn(
      { platform },
      "the agent's sandbox does not run on this platform: implement, fix, address and test are refused unless allow-unsandboxed-agents is on, and then run unconfined",
    );
  }
  const pullRequests = signedPullRequests(auditedPullRequests(new AdoPullRequests(client, organizationUrl), record, logger), signature, logger);
  // The record of the pull requests the factory opened. It alone says whose a pull request is.
  const pullRequestRecords = new PullRequestRecords(db);
  // The discovery tools sign in as the reader identity, never as the factory: the reader credential stored on the Credentials
  // screen or with `set-reader` (story 896), read afresh for each job and each call. With none stored, no job is given them.
  // A reader service principal's Entra tokens are kept by an `EntraTokens` of its own, apart from the factory's `tokens`.
  const readerCredential: ReaderCredentialSource = readerCredentialFrom(credentials, { tokens: new EntraTokens({ fetch: deps.fetch }) });
  const discoveryGateway = new AdoDiscovery(
    discoveryClients(
      organizationUrl,
      async () => {
        const reader = await readerCredential();
        if (!reader) {
          throw new Error('no reader credential is stored now, so the discovery tools cannot read Azure DevOps');
        }
        return reader;
      },
      deps.fetch,
    ),
  );
  const discoveryTools = new DiscoveryTools({
    gateway: discoveryGateway,
    readerCredential,
    record: (jobId, payload) => jobs.appendEvent(jobId, 'discovery', payload),
    logger,
  });
  const stages = new FactoryStageRunner({
    context: gateway,
    references: new AdoReferenceFetcher(client, record),
    // Plan, implement and review are given them where the setting turns discovery on for the repo and a reader credential is stored.
    discovery: discoveryTools,
    // A plan's sources are pinned and fetched as the reader identity too, and what each job pinned or was given is kept with it (story 898).
    sources: new PlanSources({ gateway: discoveryGateway, readerCredential }),
    recordSources: (job, sources) => jobs.appendEvent(job.id, 'sources', sources).then(() => undefined),
    // A review reads the copy its work item's last implement job was given; implement's pull request names what it read beyond it.
    pinnedSources: (job) => sourcesOfLastImplement(jobs, job),
    // Implement is given only what the plan job pinned, as its record holds it: the plan's text can add nothing.
    plannedSources: (job, plan) => sourcesOfLastPlan(jobs, job, plan),
    discoveryCalls: async (job) => (await jobs.listEvents(job.id)).filter((event) => event.type === 'discovery').map((event) => event.payload as DiscoveryCall),
    workspaces,
    pullRequests,
    ownership: pullRequestRecords,
    builds: new AdoBuilds(client),
    agent,
    logger,
    factoryName,
    earlierFixAttempts: (job) => jobs.countFixAttempts(job.project, job.workItemId, job.id),
    // A triage, refine, plan or release notes job that follows an earlier one for the same item revises its result.
    previousRun: (job) => jobs.previousRun(job),
    // Release notes written after the pull request was completed look for its merge by this number.
    lastPullRequest: (job) => jobs.lastPullRequest(job.project, job.workItemId),
    recordRerun: (job, rerun) => jobs.markRerun(job.id, rerun),
    // Each job is given its repo's warm cache, filled by the warm-ups above, once its workspace is prepared; the job's record says which.
    jobCaches: new JobCaches({
      workDir: deps.workDir,
      repository: warmUpRepository,
      // A cache is given only to a job whose branch's key files match those it was filled from (bug 701).
      fileAt: (target, commit, file) => workspaceManager.fileInClone(target.project, target.repo, commit, file),
      excludeCopies: (target, paths) => workspaceManager.excludeCacheCopies(target.project, target.repo, paths),
      use: cacheUse,
      // A cache a job let go of may be one no longer kept.
      onReleased: pruneCaches,
    }),
    recordCache: (job, record) => jobs.appendEvent(job.id, 'warm-cache', record).then(() => undefined),
    // A story or a bug of a Feature run in implement works from the run's Feature branch, which the run's first job creates; the job's record says so.
    featureBranches: new FeatureBranches(featureRuns, gateway, logger, notifyRunStopped),
    recordTargetBranch: (job, record) => jobs.appendEvent(job.id, 'target-branch', record).then(() => undefined),
    // Each job is given the plugins its repo's settings turn on, cloned by the factory: a repo in its own organization with its token, any other only anonymously.
    plugins: new PluginFetcher({ workDir: deps.workDir, organizationUrl: () => organizationUrl, authHeader: async () => gitAuthHeader(await adoCredential()), git: deps.git }),
    recordPlugins: (job, record) => jobs.appendEvent(job.id, 'plugins', record).then(() => undefined),
    // A job of a Feature run is given the Feature's stories: in refine, all of them for the Feature's own job and its siblings' titles
    // for a story's; in plan, those still to be built, with their text and the Predecessor links between them.
    featureRun: (job) => featureRunJobs.partOf(job),
    // A review or a test job names the models that wrote the change it checks, and with independent checking on is refused on one of them.
    changeHistory: (job) => pullRequestRecords.changeHistory(job),
    // Whether to create them is the job's setting; the stage runner is handed that with the rest.
    taskCreator: gateway,
    // The plan stage writes its plan into a work item of its own, and implement builds from it once it is approved.
    plans: gateway,
    workItemStates: gateway,
    // Whoever moved a Plan to Approved is held to the same rules as whoever adds a tag.
    mayApprove: (approver, scope) => intake.mayApprove(approver, scope),
    // A move to Approved the factory made for a press in Slack is the presser's approval; one its own app made otherwise is none.
    slackApproval,
    isFactoryApprover,
    // What implement built from is kept with the job, for its record.
    recordPlan: async (job, built) => {
      await jobs.appendEvent(job.id, 'plan', { id: built.id, type: built.type, rev: built.rev, state: built.state, sha256: built.sha256, approval: built.approval });
      await jobs.recordPlan(job.id, { role: 'built', id: built.id, type: built.type, rev: built.rev, state: built.state });
    },
    platform,
    // The repo's setup and verification commands run in the sandbox runtime, kept from the same folders as the agent's.
    serviceFolders: deps.agentSandbox,
  });
  const state = new OperationalState(db);
  const notifier = new Notifier({
    credentials,
    settings,
    state,
    slack: slackStore,
    logger,
    fetch: deps.fetch,
    // Who a work item is assigned to, read when a message in its Slack thread needs them.
    ownerOf: async (project, workItemId) => (await gateway.getWorkItem(project, workItemId)).assignedTo?.signIn ?? null,
  });
  // The worker queues an automatic review by itself, and the watcher an address job after a vote and a fix of a conflict; each is the factory's own action, so it is recorded.
  const recordedJobs = auditedJobs(jobs, record, logger);
  const pullRequestWatcher = new PullRequestWatcher(
    pullRequestRecords,
    recordedJobs,
    gateway,
    pullRequests,
    {
      intervalMs: timings.pullRequestPollIntervalMs,
      // A pull request in a project or repo that is switched off is left alone, like its work items.
      isWatched: async (project, repo) => (await settings.resolveRepo(project, repo)) !== null,
      autoAddress: async (scope) => (await settings.effective(scope)).autoAddress,
      autoFixConflicts: async (scope) => (await settings.effective(scope)).autoFixConflicts,
      // The same rule intake applies to whoever added a tag.
      isAllowedUser: (user, scope) => settings.isAllowedUserFor(user, scope),
      factoryName,
      // A story a Feature run is building has its jobs queued by the run alone.
      inFeatureRun: (project, workItemId) => featureRunStories.building(project, workItemId),
      // The Feature's pull request into the default branch is its run's to close, stop, fix a conflict of, or look at for a bug set to Active.
      featurePullRequests: featureReviewer,
    },
    logger,
  );
  const worker = new Worker(recordedJobs, gateway, stages, logger, {
    concurrency: timings.concurrency,
    limit: jobsAtOnceLimit(settings, deps.timings?.concurrency),
    // What each job's processes use, measured on Linux; the recommendation learns from it.
    meter: jobMeterFor(process.platform, { folders: (jobId) => Object.values(jobFolders(deps.workDir, jobId)), logger }),
    pollIntervalMs: timings.workerIntervalMs,
    jobUrl: async (job) => {
      const dashboardUrl = await settings.getDashboardUrl();
      return dashboardUrl ? `${dashboardUrl}/#/jobs/${job.id}` : null;
    },
    onFinished: async (job, after) => {
      await notifier.notifyJob(job, after);
      await (job ? notifyBugTriaged(job) : Promise.resolve()).catch((error: unknown) => logger.warn({ err: error, jobId: job?.id }, "could not tell the Feature's owner that a bug's triage is ready"));
    },
    // A stage run after the item's pull request was completed or abandoned, such as release notes, gives the item its final tag back.
    finalTagFor: async (job) => finalTagAfter(await pullRequestRecords.latestStatusForWorkItem(job.project, job.workItemId)),
    // On a Slack app channel a running job has a message in its work item's thread, with a Cancel button.
    onStarted: (job) => notifier.notifyStarted(job),
    // A job of a Feature run says nothing on its work item by itself: the run posts what belongs there, and ends its phase.
    featureRuns: featureRunJobs,
    factoryName,
    // A paused queue or a drain starts nothing; jobs already running carry on, until a drain's deadline. Read live, in one
    // statement, before every job, never from one's settings.
    hold: () => state.queueHold(),
    // The jobs a drain's deadline cancelled are the factory's own action, so it is recorded.
    onDrainDeadline: (jobIds) => recordDrainDeadline(audit, jobIds),
    // Everything a job runs with, read once when the worker considers it, in one batch: the job runs with this read to
    // the end, and a setting changed meanwhile applies from the next job. See "A job's settings" in docs/internals.md.
    settingsFor: (job) => settings.jobSettings(job),
    // Hold a job once today's jobs at its level have cost as much as that level's daily cap allows. The cap and the
    // factory's time zone come from the read just made for the job, so a change applies to the next job considered.
    canRun: async (job, { dailyCap, dayZone }) => dailyCap === null || (await jobs.costSince(startOfDay(Date.now(), dayZone), dailyCap.scope)) < dailyCap.usd,
    // Repos' warm caches are filled in the room the jobs leave.
    warmUps,
  });
  const discovery = new Discovery(new AdoDirectory(client), new DirectoryRecords(db, credentials), logger);
  // Retry on a job of a Feature run that stopped resumes the run, as putting the phase's tag back on the Feature does.
  const actions = new JobActions(jobs, gateway, worker, logger, Date.now, factoryName, featureRunJobs, (job, startedBy) => intake.retryFeatureRun(job, startedBy));
  // A button pressed in Slack does what the dashboard's actions and a trigger tag do, held to the list of who may start jobs.
  const chat = new ChatActions({
    jobs,
    settings,
    plans: gateway,
    actions,
    intake,
    recordApproval: (approval, entry) =>
      db.transaction(async (tx) => {
        await new SlackStore(tx).recordApproval(approval);
        await audit.record(entry, tx);
      }),
    audit: (entry) => audit.record(entry),
    approving: approvingFromSlack,
    poll: () => poller.requestPoll(),
    logger,
  });

  // A drain always ends in a stop, so one still in force is from before it: this start ends it, and the queue runs again.
  // Before anything here writes, since its transaction would hold up a write beside it in this process.
  const drain = await clearDrainAtStart(db, audit);
  if (drain) {
    logger.info({ startedBy: drain.by, startedAt: drain.startedAt, deadline: drain.deadline, reason: drain.reason }, 'cleared the drain that was in force before this start; queued jobs start again');
  }
  discovery.start(timings.discoveryIntervalMs);
  // Once a day, and shortly after starting, mention credentials that are about to expire.
  const checkExpiry = () => void notifier.checkCredentialExpiry().catch((error: unknown) => logger.warn({ err: error }, 'could not check credential expiry'));
  const expiryTimer = setInterval(checkExpiry, 24 * 60 * 60_000);
  expiryTimer.unref();
  const firstExpiryCheck = setTimeout(checkExpiry, 60_000);
  firstExpiryCheck.unref();
  // Jobs still marked as running were interrupted: a stop cancels its jobs, so the last run crashed or was killed.
  const interrupted = await worker.recoverInterrupted();
  if (interrupted.requeued + interrupted.failed > 0) {
    logger.warn(interrupted, 'found jobs left running by a run of the service that crashed or was killed');
  }
  // Warm-ups a stop or a crash cut short are recorded as cancelled, and what they left is removed, before any starts.
  await warmUps.cleanUp().catch((error: unknown) => logger.warn({ err: error }, 'could not clean up after the warm-ups a previous run left'));
  // No job runs yet: every cache past those kept, and of a repo switched off while the factory was stopped, goes now.
  await cacheKeeper.prune();
  worker.start();
  poller.start();
  warmUpLooks.start(timings.warmUpLookIntervalMs);
  // A Feature run that was building stories when the service stopped carries on from its record.
  void featureImplementer.resumeAll().catch((error: unknown) => logger.warn({ err: error }, 'could not carry on the Feature runs that were building'));
  pullRequestWatcher.start();
  // Says at once which projects' plans fall back to a Task, or are refused; the Health screen shows the same.
  void planTypes.check().catch((error: unknown) => logger.warn({ err: error }, "could not check the projects' plan work item types"));
  const capacity = await currentCapacity({ jobs, now: Date.now() }).catch((error: unknown) => {
    logger.warn({ err: error }, 'could not read what the machine offers the factory');
    return null;
  });
  logger.info({ organizationUrl, jobsAtOnce: await worker.limit(), ...(capacity ? { cpus: capacity.cpus, memoryMb: capacity.memoryMb, recommendedJobsAtOnce: capacity.recommended } : {}) }, 'factory started');

  return {
    started: true,
    factory: {
      poller,
      pullRequestWatcher,
      worker,
      discovery,
      actions,
      intake,
      chat,
      planTypes,
      azureDevOps: recordSource(new AdoWorkItemGateway(client), new AdoPullRequests(client, organizationUrl)),
      workItemStates: { typeStates: (project, type) => gateway.typeStates(project, type) },
      organizationUrl,
      timings,
      jobsAtOnce: () => worker.limit(),
      warmCaches: {
        remove: async (target) => {
          const removed = await cacheKeeper.removeRepo(target);
          return { keys: [...new Set(removed.map((row) => row.key))], requeued: await warmUps.requeue(target) };
        },
      },
      stop: async () => {
        // All at once: the worker cancels its jobs straight away instead of waiting behind a poll that is under way.
        clearInterval(expiryTimer);
        clearTimeout(firstExpiryCheck);
        await Promise.all([poller.stop(), pullRequestWatcher.stop(), discovery.stop(), worker.stop(), warmUpLooks.stop()]);
      },
    },
  };
}
