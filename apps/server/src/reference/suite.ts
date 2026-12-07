// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AdoCredentialChoice, JobStatus, ReferenceFieldValue, Stage } from '@sigil-factory/shared';
import type { ConnectionIdentity } from '../ado/identity.js';
import type { AuditLog } from '../db/audit.js';
import type { Db } from '../db/client.js';
import type { JobRepository } from '../db/jobs.js';
import type { OperationalState } from '../db/operational-state.js';
import type { JobRow } from '../db/schema.js';
import type { SettingsRepository } from '../db/settings.js';
import { messageOf } from '../errors.js';
import { RevisionConflictError } from '../orchestrator/ports.js';
import type { FactoryVersion } from '../records/record.js';
import { answerOf, claudeCodeVersionOf } from '../records/record.js';
import { branchFor } from '../stages/definitions.js';
import { caseStages, FIXTURE_VERSION, NOT_COVERED, readsChangedFiles, REFERENCE_CASES, rootCase, type CaseWorkItem, type ReferenceCase } from './cases.js';
import { repoVerdict, type FileTree, type FoundRepo } from './fixture-check.js';
import { judgeStages, type ObservedJob, type StageResult } from './judge.js';
import { caseTypes, planApprovalInForce, planSuite, planText, type CasePlan, type SuiteOptions, type SuitePlan, type SuiteState, type TypeField } from './plan.js';
import { buildReport, caseStatus, failureReason, reportJson, reportMarkdown, type CaseReport, type ReferenceReport } from './report.js';
import { ReferenceRuns } from './store.js';
import { stepState } from './waiting.js';

/**
 * The reference suite's edge: it finds out where things stand, shows the plan, and with
 * `--yes` goes the way a person does. It prepares the dedicated repo's settings (and only
 * its), seeds the repo with the fixture when it is empty, creates the cases' work items and
 * adds their tags with the factory's own Azure DevOps credential (recording each work item as
 * the run's first, so that the factory marks its jobs as the suite's), waits on the factory's
 * database for each chain to finish, judges the outcomes, abandons the pull requests and
 * deletes their branches, writes the report, and records the run. What is decided is decided
 * in the pure modules beside this one; Azure DevOps, git, the clock and sleeping are passed in.
 */

/** What the suite asks of Azure DevOps, through the factory's own client and gateways. */
export interface SuiteAzureDevOps {
  /** The names of the work item types the project's process has. */
  workItemTypes(project: string): Promise<string[]>;
  /** The fields of a work item type, in its order, and which it requires with no default value. */
  typeFields(project: string, type: string): Promise<TypeField[]>;
  /** Creates a work item of `type` and returns its ID. Text fields are plain text; `fields` are set as they are given, besides. */
  createWorkItem(project: string, type: string, item: CaseWorkItem & { title: string }, fields: readonly ReferenceFieldValue[]): Promise<number>;
  getWorkItem(project: string, id: number): Promise<{ rev: number; tags: string[] }>;
  /** Replaces the tags if the work item is still at `rev`; otherwise throws `RevisionConflictError`. */
  setTags(project: string, id: number, rev: number, tags: string[]): Promise<void>;
  /** Posts a review comment on a pull request, as a reviewer does: an active thread. */
  addReviewComment(location: { project: string; repo: string; pullRequestId: number }, text: string): Promise<void>;
  abandonPullRequest(location: { project: string; repo: string; pullRequestId: number }): Promise<void>;
  /**
   * Closes a work item the run created, and the children the factory gave it (its plan, the
   * Tasks a plan proposed), children first, as a person tidying the backlog would: each with a
   * comment saying why (`note`, Markdown), then moved to the first state of its type in the
   * Completed category (Closed or Done, Superseded for a Plan). One already in a Completed or
   * Removed state is left as it is. Returns what it moved.
   */
  closeWorkItem(project: string, id: number, note: string): Promise<ClosedWorkItem[]>;
  /** Deletes a branch, if it still points at `commit`. */
  deleteBranch(project: string, repo: string, branch: string, commit: string): Promise<void>;
  /** Who the factory's credential is. */
  whoAmI(): Promise<ConnectionIdentity | null>;
  /**
   * Approves the work item's plan as a person does where plans are work items: moves its current
   * child of `type` to Approved, and says which. Null when the work item has none, where the plan
   * is approved by the tag instead.
   */
  approvePlan(project: string, workItemId: number, type: string): Promise<{ id: number } | null>;
  /**
   * The work item's current plan where plans are kept in work items: its child of the plan type
   * (`wanted`, as the settings name it) that is not Superseded, or, with `fallback`, the Task the
   * factory tagged as its plan where the process has no such type. Null when it has none.
   */
  planItem(project: string, workItemId: number, wanted: string, fallback: boolean): Promise<{ id: number; type: string; text: string } | null>;
}

/** A work item `closeWorkItem` moved, and the state it moved it to. */
export interface ClosedWorkItem {
  id: number;
  type: string;
  state: string;
}

/** What the suite asks of git, through the factory's own workspaces. */
export interface SuiteGit {
  /** The repo's default branch and its files, or that it is empty. */
  inspect(project: string, repo: string): Promise<FoundRepo>;
  /** Pushes `files` as the first commit of `branch` in an empty repo. Refuses a repo that is not empty. */
  seed(project: string, repo: string, branch: string, files: FileTree, message: string): Promise<void>;
  /** Where a branch is on the remote, and where it left the default branch; null for a branch that is not there. */
  branchHead(project: string, repo: string, branch: string): Promise<{ head: string; mergeBase: string } | null>;
  /** The files the branch's head touches since `from`. */
  changedFiles(project: string, repo: string, branch: string, from: string): Promise<string[]>;
}

export interface SuiteDeps {
  db: Db;
  settings: SettingsRepository;
  jobs: JobRepository;
  state: OperationalState;
  audit: AuditLog;
  ado: SuiteAzureDevOps;
  git: SuiteGit;
  organizationUrl: string | null;
  credential: AdoCredentialChoice;
  credentialStored: boolean;
  /** Where the running factory answers; null when it does not. */
  serviceUrl(): Promise<string | null>;
  fixture: FileTree;
  factoryVersion: FactoryVersion;
  agentPackage: { agentSdk: string | null; claudeCode: string | null };
  /** Who is running the suite: the person at the terminal, or the dashboard user who started it. */
  ranBy: string;
  /** Whom the run's changes are recorded under in the audit log: `admin-command`, or the dashboard user. */
  actor: string;
  /**
   * Stops the run when it aborts: the case under way stops waiting, its jobs are cancelled
   * (`cancelJobs`), the cases after it are not attempted, and the run cleans up and is recorded
   * as any run is. `sleep` should end early when it aborts.
   */
  signal?: AbortSignal;
  /** Cancels the work item's jobs that are queued or running, as Cancel on the dashboard does. */
  cancelJobs?(project: string, workItemId: number): Promise<void>;
  out(line: string): void;
  now(): number;
  sleep(ms: number): Promise<void>;
  /** How long to wait between looks at the database and the work item. */
  pollMs: number;
  /** The folder relative report folders are under. */
  cwd: string;
  /** The cases; the suite's own without it. */
  cases?: readonly ReferenceCase[];
}

/** Seconds since 2026, in base 36: short, and different for every run. */
export const runIdAt = (at: number) => Math.floor((at - Date.UTC(2026, 0, 1)) / 1000).toString(36);

const FIXTURE_BRANCH = 'main';

/** Finds out where things stand, changing nothing. */
export async function gatherState(deps: SuiteDeps, options: SuiteOptions): Promise<SuiteState> {
  const { settings } = deps;
  const projects = await settings.listProjects();
  const project = projects.find((each) => each.name === options.project);
  const repo = project?.repos.find((each) => each.name === options.repo);
  const values = await settings.effective({ project: options.project, repo: options.repo });

  let tagger: SuiteState['tagger'] = null;
  let taggerProblem: string | undefined;
  try {
    const me = await deps.ado.whoAmI();
    if (!me) {
      taggerProblem = 'Azure DevOps named nobody for the credential';
    } else if (deps.credential === 'service-principal') {
      // A tag the factory's own app adds is the factory's, which intake lets through without a list entry.
      tagger = { name: `the factory's own app (${me.name})`, allowed: true };
    } else {
      const name = me.signIn || me.name;
      tagger = { name, allowed: await settings.isAllowedUserFor(name, { project: options.project, repo: options.repo }) };
    }
  } catch (error) {
    taggerProblem = messageOf(error);
  }

  const types = await deps.ado.workItemTypes(options.project).then(
    (available) => ({ available }),
    (error: unknown) => ({ error: messageOf(error) }),
  );
  // The fields of each type a case is created as, so that the plan can name a required one the run does not set.
  const typeFields: SuiteState['typeFields'] = {};
  if ('available' in types) {
    const found = caseTypes(types.available);
    for (const kind of ['requirement', 'bug'] as const) {
      const type = found[kind];
      if (type !== null) {
        typeFields[kind] = await deps.ado.typeFields(options.project, type).then(
          (fields) => ({ type, fields }),
          (error: unknown) => ({ type, error: messageOf(error) }),
        );
      }
    }
  }
  const found = await deps.git.inspect(options.project, options.repo).then(
    (repoFound) => repoVerdict(options.repo, deps.fixture, FIXTURE_VERSION, repoFound),
    (error: unknown) => ({ error: messageOf(error) }),
  );
  return {
    options,
    organizationUrl: deps.organizationUrl,
    credential: deps.credential,
    credentialStored: deps.credentialStored,
    serviceUrl: await deps.serviceUrl(),
    queuePaused: await deps.state.isQueuePaused(),
    project: { known: project !== undefined, enabled: project?.enabled ?? false },
    repo: { known: repo !== undefined, enabled: repo?.enabled ?? false, setupCommands: repo?.setupCommands ?? [], verifyCommands: repo?.verifyCommands ?? [] },
    inForce: { allowFactoryAuto: values.allowFactoryAuto, planApproval: values.planApproval },
    tagger,
    ...(taggerProblem ? { taggerProblem } : {}),
    types,
    typeFields,
    found,
  };
}

/** Runs the command: the plan, and with `--yes` the run. Returns the exit code. */
export async function runReferenceSuite(deps: SuiteDeps, options: SuiteOptions): Promise<number> {
  const cases = deps.cases ?? REFERENCE_CASES;
  const state = await gatherState(deps, options);
  const plan = planSuite(state, cases);
  deps.out(planText(state, plan, NOT_COVERED));
  if (plan.problems.length > 0) {
    deps.out('\nNothing was done.');
    return 1;
  }
  if (!options.yes) {
    deps.out('\nNothing was done. Run again with --yes to go ahead.');
    return 0;
  }
  return run(deps, options, state, plan, cases);
}

interface CaseRun {
  report: CaseReport;
  /** The work item the case acted on, when it had one. */
  workItemId: number | null;
}

async function run(deps: SuiteDeps, options: SuiteOptions, state: SuiteState, plan: SuitePlan, cases: readonly ReferenceCase[]): Promise<number> {
  const { project, repo } = options;
  const startedAt = deps.now();
  const runId = runIdAt(startedAt);
  // A run from the dashboard keeps its report with the run only; the command writes it to files as well.
  const outDir = options.out === null ? null : path.resolve(deps.cwd, options.out);
  const files = outDir === null ? null : { json: path.join(outDir, `reference-suite-${runId}.json`), markdown: path.join(outDir, `reference-suite-${runId}.md`) };
  if (outDir !== null && files !== null) {
    fs.mkdirSync(outDir, { recursive: true });
    for (const file of Object.values(files)) {
      if (fs.existsSync(file)) {
        deps.out(`${file} already exists; nothing was done.`);
        return 1;
      }
    }
  }

  deps.out(`\nRunning, as run ${runId}:\n`);
  await prepareRepo(deps, options, plan);
  if (plan.seed) {
    await deps.git.seed(project, repo, FIXTURE_BRANCH, deps.fixture, `Add the reference suite's fixture, version ${FIXTURE_VERSION}`);
    deps.out(`  Pushed the fixture to ${repo} as the first commit of ${FIXTURE_BRANCH}.`);
  }

  // What holds the chain now that the repo is prepared: plan approval, unless the suite switched it off for its repo.
  const prepared: SuiteState = { ...state, inForce: { ...state.inForce, planApproval: planApprovalInForce(state, plan) } };
  const done = new Map<string, CaseRun>();
  for (const each of cases) {
    const planned = plan.cases.find((entry) => entry.id === each.id)!;
    const result = deps.signal?.aborted
      ? { report: { id: each.id, title: each.title, workItem: null, pullRequestId: null, durationMs: 0, costUsd: 0, status: 'not attempted' as const, reason: CANCELLED, stages: caseStages(each).map(notRunStage) }, workItemId: null }
      : await runCase(deps, options, prepared, each, planned, cases, done, runId);
    done.set(each.id, result);
    deps.out(`  ${result.report.status === 'passed' ? 'ok   ' : result.report.status === 'failed' ? 'FAIL ' : '-    '} ${each.id}: ${result.report.status}${result.report.reason ? ` (${result.report.reason})` : ''}`);
  }

  const cleanup = await cleanUp(deps, options, [...done.values()], runId);
  const store = new ReferenceRuns(deps.db);
  const last = await store.last();
  const report = buildReport({
    runId,
    startedAt,
    finishedAt: deps.now(),
    ranBy: deps.ranBy,
    organizationUrl: state.organizationUrl ?? '',
    project,
    repo,
    fixtureVersion: FIXTURE_VERSION,
    factory: deps.factoryVersion,
    agentSdk: deps.agentPackage.agentSdk,
    bundledClaudeCode: deps.agentPackage.claudeCode,
    cases: [...done.values()].map((entry) => entry.report),
    neverCovered: NOT_COVERED,
    last: last?.report ?? null,
    cleanup,
  });
  const json = reportJson(report);
  const sha256 = createHash('sha256').update(json, 'utf8').digest('hex');
  if (files) {
    // `wx`: a report is never written over another.
    fs.writeFileSync(files.json, json, { encoding: 'utf8', flag: 'wx' });
    fs.writeFileSync(files.markdown, reportMarkdown(report), { encoding: 'utf8', flag: 'wx' });
  }
  // The run and its audit entry are written together, or neither is.
  await deps.db.transaction(async (tx) => {
    await new ReferenceRuns(tx).record(report, sha256);
    await deps.audit.record(
      {
        actor: deps.actor,
        action: 'reference-suite.run',
        target: `${project}/${repo}`,
        detail: { runId, ranBy: deps.ranBy, passed: report.passed, reportSha256: sha256, cases: report.totals.cases, costUsd: report.totals.costUsd },
      },
      tx,
    );
  });

  const { totals } = report;
  deps.out('');
  deps.out(`${totals.cases.passed} passed, ${totals.cases.failed} failed, ${totals.cases['not attempted']} not attempted, ${totals.cases['not covered']} not covered; ${totals.checks.failed} of ${totals.checks.passed + totals.checks.failed} checks failed. $${totals.costUsd.toFixed(2)}.`);
  deps.out(`Not covered: ${report.notCovered.map((entry) => `${entry.stage} (${entry.reason})`).join('; ') || 'nothing'}.`);
  if (files) {
    deps.out(`Report: ${files.markdown}`);
    deps.out(`        ${files.json}`);
  }
  if (deps.signal?.aborted) {
    deps.out('The run was cancelled: the case under way was stopped and its jobs cancelled, and the cases after it were not attempted.');
  }
  deps.out(`SHA-256 of the report (the JSON file): ${sha256}`);
  deps.out(
    report.passed
      ? `Recorded as run ${runId}. Every case passed, so its versions are now the validated versions.`
      : `Recorded as run ${runId}. Not every case passed, so the validated versions are unchanged.`,
  );
  if (cleanup.kept) {
    deps.out('Left open with --keep: the pull requests, their branches and the work items.');
  }
  for (const what of cleanup.removed) {
    deps.out(`Removed: ${what}`);
  }
  for (const left of cleanup.leftBehind) {
    deps.out(`LEFT BEHIND, remove by hand: ${left.what} (${left.reason})`);
  }
  return report.passed && cleanup.leftBehind.length === 0 ? 0 : 1;
}

/** Makes the repo's settings the suite's, and only the repo's, recorded in the audit log as from the dashboard. */
async function prepareRepo(deps: SuiteDeps, options: SuiteOptions, plan: SuitePlan): Promise<void> {
  const preparation = plan.preparation;
  if (!preparation) {
    return;
  }
  const { project, repo } = options;
  await deps.settings.transaction(async (changing, tx) => {
    if (preparation.add) {
      await changing.addRepo(project, repo);
    }
    if (preparation.enable) {
      await changing.setRepoEnabled(project, repo, true);
    }
    if (preparation.setupCommands) {
      await changing.setSetupCommands(project, repo, preparation.setupCommands);
    }
    if (preparation.verifyCommands) {
      await changing.setVerifyCommands(project, repo, preparation.verifyCommands);
    }
    if (preparation.planApprovalOff) {
      await changing.setOverrides({ project, repo }, { planApproval: false });
    }
    await deps.audit.record(
      {
        actor: deps.actor,
        action: 'settings.repo',
        target: `${project}/${repo}`,
        detail: {
          enabled: preparation.enable || preparation.add ? true : undefined,
          setupCommands: preparation.setupCommands ?? undefined,
          verifyCommands: preparation.verifyCommands ?? undefined,
          planApproval: preparation.planApprovalOff ? false : undefined,
          for: 'reference-suite',
        },
      },
      tx,
    );
  });
  deps.out(`  Set up ${repo} for the suite; the change is in the audit log.`);
}

/** Why a case stopped, or was not attempted, when the run was cancelled. */
const CANCELLED = 'the run was cancelled';

const notRunStage = (stage: Stage): StageResult => ({ stage, status: 'not run', jobId: null, durationMs: null, costUsd: 0, model: null, promptVersion: null, claudeCodeVersion: null, checks: [] });

async function runCase(
  deps: SuiteDeps,
  options: SuiteOptions,
  state: SuiteState,
  each: ReferenceCase,
  planned: CasePlan,
  cases: readonly ReferenceCase[],
  done: ReadonlyMap<string, CaseRun>,
  runId: string,
): Promise<CaseRun> {
  const { project, repo } = options;
  const startedAt = deps.now();
  const base = { id: each.id, title: each.title, workItem: null, pullRequestId: null, durationMs: 0, costUsd: 0 };
  if (planned.notCovered) {
    return { report: { ...base, status: 'not covered', reason: planned.notCovered, stages: caseStages(each).map(notRunStage) }, workItemId: null };
  }
  const root = rootCase(cases, each);
  let workItemId: number;
  let type: string;
  if (root !== each) {
    const before = done.get(root.id);
    if (!before || before.report.status !== 'passed' || before.workItemId === null) {
      return { report: { ...base, status: 'not attempted', reason: `it carries on from "${root.id}", which did not pass`, stages: caseStages(each).map(notRunStage) }, workItemId: null };
    }
    workItemId = before.workItemId;
    type = before.report.workItem!.type;
  } else {
    const item = each.workItem as CaseWorkItem;
    type = planned.type!;
    try {
      workItemId = await deps.ado.createWorkItem(
        project,
        type,
        {
          ...item,
          title: `${item.title} (reference suite ${runId})`,
          description: `Repo: ${repo}\n\n${item.description}\n\nCreated by the factory's reference suite, run ${runId}.`,
        },
        options.fields[planned.kind],
      );
    } catch (error) {
      return { report: { ...base, status: 'failed', reason: `its work item could not be created: ${messageOf(error)}`, stages: caseStages(each).map(notRunStage) }, workItemId: null };
    }
    // Before the first tag: every job the factory creates for the work item takes the run's ID from here.
    await new ReferenceRuns(deps.db).addItem({ runId, project, repo, workItemId, at: deps.now() });
  }

  const branch = branchFor(workItemId);
  const wantsFiles = Object.values(each.checks).some((checks) => checks.some(readsChangedFiles));
  const seenBefore = new Set((await deps.jobs.listForWorkItem(project, workItemId)).map((job) => job.id));
  const headBefore = wantsFiles ? ((await deps.git.branchHead(project, repo, branch).catch(() => null))?.head ?? null) : null;
  const deadline = startedAt + options.timeoutMinutes * 60_000;

  let stopped: string | null = null;
  try {
    for (const step of each.steps) {
      if (step.comment !== undefined) {
        const pullRequestId = lastPullRequest(await deps.jobs.listForWorkItem(project, workItemId));
        if (pullRequestId === null) {
          stopped = 'there is no pull request to post the review comment on';
          break;
        }
        await deps.ado.addReviewComment({ project, repo, pullRequestId }, step.comment);
      }
      const stepSeen = new Set((await deps.jobs.listForWorkItem(project, workItemId)).map((job) => job.id));
      await addTags(deps, project, workItemId, step.addTags);
      let approved = false;
      for (;;) {
        // The tags first: a job that has ended is in the database before the factory moves the tags on, so tags with no
        // trigger and no running tag, read before the jobs, never hide a job that ran.
        const { tags } = await deps.ado.getWorkItem(project, workItemId);
        const jobs = (await deps.jobs.listForWorkItem(project, workItemId)).filter((job) => !stepSeen.has(job.id));
        const found = stepState({ jobs: jobs.map((job) => ({ stage: job.stage as Stage, status: job.status as JobStatus })), stages: step.stages, tags, planApproval: state.inForce.planApproval, approved, timedOut: deps.now() >= deadline });
        if (found.state === 'waiting' && deps.signal?.aborted) {
          stopped = CANCELLED;
          await deps.cancelJobs?.(project, workItemId).catch((error: unknown) => deps.out(`  ${each.id}: its jobs could not all be cancelled: ${messageOf(error)}`));
          break;
        } else if (found.state === 'waiting') {
          await deps.sleep(deps.pollMs);
        } else if (found.state === 'approve') {
          // Where the plan is a work item of its own, it is approved by its state, and the factory starts implement itself; otherwise by the tag.
          const plan = await deps.ado.approvePlan(project, workItemId, (await deps.settings.effective({ project, repo })).planWorkItemType);
          if (!plan) {
            await addTags(deps, project, workItemId, [found.tag]);
          }
          approved = true;
          deps.out(plan ? `  ${each.id}: approved the plan by moving work item ${plan.id} to Approved, as a person would` : `  ${each.id}: approved the plan by adding ${found.tag}, as a person would`);
        } else {
          stopped = found.state === 'stopped' ? found.why : null;
          break;
        }
      }
      if (stopped) {
        break;
      }
    }
  } catch (error) {
    stopped = `the suite could not go on: ${messageOf(error)}`;
  }

  const rows = (await deps.jobs.listForWorkItem(project, workItemId)).filter((job) => !seenBefore.has(job.id));
  const jobs: ObservedJob[] = [];
  for (const row of rows) {
    const events = await deps.jobs.listEvents(row.id);
    jobs.push(observedJob(row, claudeCodeVersionOf(events), answerOf(events)));
  }
  // Where plans are kept in work items, the plan's comment only links to the plan: its sections are judged on the plan itself.
  const planJob = jobs.filter((job) => job.stage === 'plan').at(-1);
  if (planJob) {
    try {
      const settings = await deps.settings.effective({ project, repo });
      planJob.planItem = await deps.ado.planItem(project, workItemId, settings.planWorkItemType, settings.planFallbackToTask);
    } catch {
      planJob.planItem = null;
    }
  }
  let changedFiles: string[] | null = null;
  if (wantsFiles) {
    try {
      const after = await deps.git.branchHead(project, repo, branch);
      changedFiles = after === null ? [] : await deps.git.changedFiles(project, repo, branch, headBefore ?? after.mergeBase);
    } catch {
      changedFiles = null;
    }
  }
  const stages = judgeStages(each, { jobs, changedFiles, stopped });
  const status = stopped ? 'failed' : caseStatus(stages);
  return {
    report: {
      ...base,
      status,
      reason: status === 'passed' ? null : failureReason(stages, stopped),
      workItem: { id: workItemId, type },
      pullRequestId: lastPullRequest(rows),
      durationMs: deps.now() - startedAt,
      costUsd: jobs.reduce((sum, job) => sum + job.costUsd, 0),
      stages,
    },
    workItemId,
  };
}

/** The pull request the jobs last recorded, or null when none did. */
const lastPullRequest = (jobs: Pick<JobRow, 'pullRequestId'>[]) => jobs.map((job) => job.pullRequestId).filter((id): id is number => id !== null).at(-1) ?? null;

/** A job as the judging reads it. */
export function observedJob(row: JobRow, claudeCodeVersion: string | null, answer: string | null = null): ObservedJob {
  const settings = row.settings as { verifyCommands?: unknown } | null;
  const verifyCommands = Array.isArray(settings?.verifyCommands) ? settings.verifyCommands.filter((command): command is string => typeof command === 'string') : [];
  return {
    id: row.id,
    stage: row.stage as Stage,
    status: row.status as JobStatus,
    model: row.model,
    promptVersion: row.promptVersion,
    claudeCodeVersion,
    pullRequestId: row.pullRequestId,
    costUsd: row.costUsd,
    durationMs: row.durationMs ?? (row.startedAt !== null && row.finishedAt !== null ? row.finishedAt - row.startedAt : null),
    error: row.error,
    resultComment: row.resultComment,
    answer,
    verifyCommands,
  };
}

/** Adds tags to the work item as a person does, reading it again when the factory changed it in between. */
async function addTags(deps: SuiteDeps, project: string, id: number, tags: string[]): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    const item = await deps.ado.getWorkItem(project, id);
    const wanted = [...item.tags, ...tags.filter((tag) => !item.tags.some((each) => each.trim().toLowerCase() === tag))];
    try {
      await deps.ado.setTags(project, id, item.rev, wanted);
      return;
    } catch (error) {
      if (!(error instanceof RevisionConflictError) || attempt >= 5) {
        throw error;
      }
    }
  }
}

/**
 * Abandons the pull requests, deletes their branches and closes the work items the run created,
 * unless `--keep`; says what it removed and what it could not.
 */
async function cleanUp(deps: SuiteDeps, options: SuiteOptions, runs: CaseRun[], runId: string): Promise<ReferenceReport['cleanup']> {
  const { project, repo } = options;
  const cleanup: ReferenceReport['cleanup'] = { kept: options.keep, removed: [], leftBehind: [] };
  if (options.keep) {
    return cleanup;
  }
  const items = [...new Set(runs.map((entry) => entry.workItemId).filter((id): id is number => id !== null))];
  for (const id of items) {
    const pullRequestId = lastPullRequest(await deps.jobs.listForWorkItem(project, id));
    if (pullRequestId !== null) {
      const what = `pull request ${pullRequestId} in ${repo}`;
      await deps.ado.abandonPullRequest({ project, repo, pullRequestId }).then(
        () => cleanup.removed.push(`${what} (abandoned)`),
        (error: unknown) => cleanup.leftBehind.push({ what, reason: messageOf(error) }),
      );
    }
    const branch = branchFor(id);
    try {
      const head = await deps.git.branchHead(project, repo, branch);
      if (head) {
        await deps.ado.deleteBranch(project, repo, branch, head.head);
        cleanup.removed.push(`the branch ${branch} in ${repo}`);
      }
    } catch (error) {
      cleanup.leftBehind.push({ what: `the branch ${branch} in ${repo}`, reason: messageOf(error) });
    }
    // Last, so that nothing the factory still does for the item can open it again: left open, the run's items sat in the backlog as real work.
    try {
      const closed = await deps.ado.closeWorkItem(project, id, `Closed by the factory's reference suite at the end of run ${runId}.`);
      for (const each of closed) {
        cleanup.removed.push(`work item ${each.id} (${each.type}, moved to ${each.state})`);
      }
    } catch (error) {
      cleanup.leftBehind.push({ what: `work item ${id}, which is still open`, reason: messageOf(error) });
    }
  }
  return cleanup;
}
