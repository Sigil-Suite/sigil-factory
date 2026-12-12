// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { PrOpenMode } from '@sigil-factory/shared';
import { commandEnvironment, jobPlaces } from '../agent/environment.js';
import { commandSandboxConfig, commandSandboxFailureMessage, commandsPlan, holdoutCommandSandboxConfig, networkRefused, runtimeWritableFolders, type CommandSandboxConfig } from '../agent/sandbox.js';
import { messageOf } from '../errors.js';
import { SHORTENED_NOTE, type OpenReviewThread, type StageOutcome, type StoryStageResult } from '../orchestrator/ports.js';
import { FACTORY_PULL_REQUEST_LABEL } from '../orchestrator/tags.js';
import type { FileChange } from '../workspace/changes.js';
import { holdoutFiles } from '../workspace/holdout-files.js';
import { worksFromTargetBranch } from '../workspace/target-branch.js';
import { runCommand } from '../workspace/sandboxed-shell.js';
import type { Workspace, WorkspaceManager, WorkspaceTarget } from '../workspace/workspaces.js';
import { addressedNote, answeredWithoutChangesLead, leftForPerson, planAddressReplies, type AddressPosted } from './address.js';
import type { Answered, StageRun } from './kind-handlers.js';
import {
  commitMessage,
  commitOutcome,
  NO_VERIFICATION_NOTE,
  nobodyToReview,
  nothingChangedError,
  publishedLead,
  publishFailedError,
  pullRequestDescription,
  reportForWorkItem,
  reviewerFor,
  reviewerModeFor,
  reviewerNote,
  verificationFailedError,
  verifiedNote,
  workItemLinkNote,
  type WriteOrigin,
} from './publish.js';
import {
  dependencyFilesToRead,
  dependencyNote,
  dependencyReport,
  hasDependencyChanges,
  NO_DEPENDENCY_CHANGES,
  newDependenciesError,
  otherDependencyFiles,
  refusedDependencies,
  type DependencyReport,
  type ReadDependencyFile,
} from './dependency-changes.js';
import { manifestsToRead, protectedHits, protectedPathsError, scriptsChanged, watchedHits, watchedNote, type ProtectedHit, type WatchedHit } from './path-checks.js';
import { failedStepSection, failedStepThread } from './pipeline.js';
import {
  HOLDOUT_ONLY_NOTE,
  HOLDOUT_PASSED_NOTE,
  hasHoldout,
  holdoutEnvironment,
  holdoutFailedError,
  holdoutFailure,
  holdoutOutputText,
  holdoutPaths,
  parseHoldoutReport,
  type HoldoutPaths,
  type HoldoutStepOutput,
} from './holdout.js';
import { builtFromLine } from './plan-items.js';
import { catchUpCommitMessage, catchUpPushedLead, catchUpResolvedLead } from './catch-up.js';
import { leftoverMarkers, markersLeftError, mergeCommitMessage, mergePushedLead, mergeVerificationFailedError, unmergedError, type MarkersLeft, type MergeDone } from './merge.js';
import type { FactoryStageRunnerDependencies } from './runner.js';
import { alreadyCoveredLead, noTestsAddedError, parseTestReport, testBlockedError, testsReply } from './test-report.js';
import { describeFailure, runVerification, type VerificationResult } from './verify.js';
import { stageComment, withCredit } from './wording.js';

/**
 * How a stage that changes code ends: the factory verifies the agent's work itself, commits
 * it, pushes it and opens or updates the pull request, and only then says anything on the
 * pull request. Each kind that changes code says how it differs (`Publishing`); the steps
 * are the same for all of them.
 */

/**
 * What the holdout commands are run with, beyond what the verification commands are: their
 * folder, the folders they may write (`holdoutPaths`: their own home, and their report's folder
 * with the report's path), and where what they print is kept for people.
 */
export interface HoldoutRun extends HoldoutPaths {
  folder: string;
  outputs: HoldoutStepOutput[];
}

/**
 * Runs setup, verification or holdout commands in the workspace, with the clean environment and
 * the time limit, in the sandbox where it runs (`commandsPlan`): what they may read, write and
 * reach is the job's (`commandSandboxConfig`), every repo's holdout folder closed to them, and
 * their `HOME` is the job's home folder. Holdout commands (`holdout` given) run with no network,
 * may write only their own home folder (their `HOME`, which holds their `TMPDIR`) and their
 * report's folder, and may read their own repo's holdout folder (`holdoutCommandSandboxConfig`);
 * they are told where it is and where to write their report (`holdoutEnvironment`), and have all
 * they print kept in `holdout.outputs`. A sandbox that cannot be set up for them is the result's
 * `sandboxFailure`, and nothing runs.
 */
export async function runCommands(
  deps: Pick<FactoryStageRunnerDependencies, 'platform' | 'serviceFolders' | 'verification'>,
  { settings, signal }: Pick<StageRun, 'settings' | 'signal'>,
  workspace: Pick<Workspace, 'path' | 'clone' | 'home' | 'cache'>,
  commands: string[],
  holdout?: HoldoutRun,
): Promise<VerificationResult> {
  const platform = deps.platform ?? process.platform;
  const plan = commandsPlan(platform, settings.values.allowUnsandboxedAgents);
  if (plan === 'refused') {
    return { passed: false, steps: [], sandboxFailure: `no sandbox runs on ${platform}, and the factory is not set to run commands without one (allow-unsandboxed-agents)` };
  }
  let sandbox: CommandSandboxConfig | undefined;
  if (plan === 'sandboxed') {
    if (!deps.serviceFolders) {
      return { passed: false, steps: [], sandboxFailure: "the factory was not told which of its folders to keep from the repo's commands" };
    }
    try {
      const confine = {
        platform,
        service: deps.serviceFolders,
        job: { workspace: workspace.path, clone: workspace.clone, home: workspace.home },
        allowedHosts: settings.values.allowedHosts,
        protectedPaths: settings.values.protectedPaths,
        holdoutFolders: settings.holdoutFolders,
        // The paths of the repo's warm cache the job reads: the setup, verification and holdout commands read them too, and write none.
        cacheReads: workspace.cache?.reads ?? [],
      };
      sandbox = holdout ? holdoutCommandSandboxConfig(confine, holdout.folder, { home: holdout.home, report: holdout.reportFolder }) : commandSandboxConfig(confine);
    } catch (error) {
      return { passed: false, steps: [], sandboxFailure: messageOf(error) };
    }
  }
  const inherited = deps.verification?.env ?? process.env;
  // In the sandbox the holdout commands' HOME and TMPDIR are in their own folder, which is all they may write.
  const job = { lines: settings.jobEnvironment, places: jobPlaces(workspace) };
  const env = commandEnvironment(inherited, sandbox ? { home: holdout ? holdout.home : workspace.home, job } : { job });
  const run = deps.verification?.run ?? runCommand;
  return runVerification(commands, {
    cwd: workspace.path,
    env: holdout ? holdoutEnvironment(env, holdout.folder, holdout.report) : env,
    // The repo's own limit (`commandMinutes`), unless a test fixes one.
    timeoutMs: deps.verification?.timeoutMs ?? settings.values.commandMinutes * 60_000,
    signal,
    run: holdout
      ? async (command, options) => {
          const result = await run(command, options);
          holdout.outputs.push({ command, output: result.output, exitCode: result.exitCode, timedOut: result.timedOut });
          return result;
        }
      : run,
    ...(sandbox ? { sandbox } : {}),
  });
}

/** What `checkHoldout` found: the note a published result adds, empty with no holdout, or the failure, with the output kept for people. */
type HoldoutChecked = { note: string } | Pick<Extract<StageOutcome, { status: 'failed' }>, 'status' | 'error' | 'reason' | 'holdoutOutput'>;

/**
 * Runs the repo's holdout commands on the change once it is committed, before it is pushed.
 * The folders they may write (`holdoutPaths`) are emptied first, and the folders the sandbox
 * runtime keeps writable are made, so that the sandbox can close them (`runtimeWritableFolders`).
 * Once they have ended, whether they passed, failed, were stopped or could not start, the
 * folders they wrote are removed, after the report is read: nothing they leave is there for a
 * later run. A failure is worded by `failed` from what `holdoutFailure` says (the exit code,
 * whether the sandbox refused the command the network, and the failing scenarios the report
 * names, never the output), and the whole output is kept as the outcome's `holdoutOutput` and
 * in the service's log, where only people read it. The stage runner has refused the job already
 * when the repo has holdout commands and no usable folder (`holdoutRefusal`).
 */
async function checkHoldout(deps: FactoryStageRunnerDependencies, run: StageRun, workspace: Workspace, failed: (failure: string) => string): Promise<HoldoutChecked> {
  const { settings, log } = run;
  if (!hasHoldout(settings)) {
    return { note: '' };
  }
  const files = deps.holdoutFiles ?? holdoutFiles;
  const platform = deps.platform ?? process.platform;
  const paths = holdoutPaths(workspace.home, platform);
  const written = [paths.home, paths.reportFolder];
  const sandboxed = commandsPlan(platform, settings.values.allowUnsandboxedAgents) === 'sandboxed';
  try {
    try {
      await files.prepare(written);
      await files.ensure(sandboxed && deps.serviceFolders ? runtimeWritableFolders(platform, deps.serviceFolders) : []);
    } catch (error) {
      log.warn({ err: error }, "could not make the holdout commands' folders ready; nothing is pushed");
      return { status: 'failed', error: publishFailedError(`the folders for the holdout suite could not be made ready (${messageOf(error)})`) };
    }
    const outputs: HoldoutStepOutput[] = [];
    const ran = await runCommands(deps, run, workspace, settings.holdoutCommands, { folder: settings.holdoutFolder!, ...paths, outputs });
    if (ran.sandboxFailure !== undefined) {
      log.warn({ reason: ran.sandboxFailure }, 'the sandbox for the holdout commands could not run; nothing is pushed');
      return commandSandboxOutcome(deps, ran.sandboxFailure);
    }
    if (ran.passed) {
      log.info('the holdout suite passed');
      return { note: HOLDOUT_PASSED_NOTE };
    }
    const said = parseHoldoutReport(await files.read(paths.report).catch(() => ''));
    const output = holdoutOutputText(outputs);
    const end = { ...ran.steps.at(-1)!, networkRefused: networkRefused(outputs.at(-1)!.output) };
    // The output is for people: the service's log and the job's page, never the job's error, which the work item and later runs are given.
    log.warn({ holdoutOutput: output, report: said.kind }, 'the holdout suite failed; nothing is pushed');
    return { status: 'failed', error: failed(holdoutFailure(end, said)), reason: 'holdout_failed', holdoutOutput: output };
  } finally {
    await files.discard(written).catch((error: unknown) => log.warn({ err: error }, "could not remove the holdout commands' folders; they go with the job's home folder"));
  }
}

/** What a published result says of the factory's own checks: verification's note, and the holdout's when it ran, which in a repo with no verification commands says what did run. */
const checksNote = (verified: string, holdout: { note: string }) => (!holdout.note ? verified : verified === NO_VERIFICATION_NOTE ? HOLDOUT_ONLY_NOTE : `${verified} ${holdout.note}`);

/** The failure of a job whose setup or verification commands could not be run in the sandbox. */
export const commandSandboxOutcome = (deps: Pick<FactoryStageRunnerDependencies, 'platform'>, reason: string): Pick<Extract<StageOutcome, { status: 'failed' }>, 'status' | 'error' | 'reason'> => ({
  status: 'failed',
  error: commandSandboxFailureMessage(reason, deps.platform ?? process.platform),
  reason: 'sandbox_unavailable',
});

/** What the files a change touches amount to: the ones the repo protects, the ones it watches, and what it does to the repo's dependencies. */
export interface CheckedChange {
  /** Every file the change touches, as git lists them. */
  changes: FileChange[];
  protected: ProtectedHit[];
  watched: WatchedHit[];
  dependencies: DependencyReport;
}

/**
 * Lists the files the change in the workspace touches against `from`, the commit it is
 * measured from, and matches them to the job's protected and watched paths. A `package.json`
 * a watched pattern matches is read before and after, so that only a change of its `scripts`
 * flags it (`path-checks.ts` decides); every `package.json` and `package-lock.json` of the
 * change is read before and after for its dependencies, and the other dependency files are
 * matched to the job's list of them (`dependency-changes.ts` decides). Each text is read once.
 */
export async function checkChange(
  workspaces: Pick<WorkspaceManager, 'changedFiles' | 'fileAt'>,
  target: WorkspaceTarget,
  from: string,
  values: Pick<StageRun['settings']['values'], 'protectedPaths' | 'watchedPaths' | 'dependencyFiles'>,
): Promise<CheckedChange> {
  const changes = await workspaces.changedFiles(target, from);
  const texts = new Map<string, Promise<string | null>>();
  const read = (at: string | null, path: string) => {
    const key = `${at ?? 'staged'}:${path}`;
    const text = texts.get(key) ?? workspaces.fileAt(target, at, path);
    texts.set(key, text);
    return text;
  };
  const manifestsChanged = new Set<string>();
  for (const manifest of manifestsToRead(changes, values.watchedPaths)) {
    if (scriptsChanged(await read(from, manifest.from ?? manifest.path), await read(null, manifest.path))) {
      manifestsChanged.add(manifest.path);
    }
  }
  const files: ReadDependencyFile[] = [];
  for (const file of dependencyFilesToRead(changes)) {
    files.push({ ...file, before: file.was === null ? null : await read(from, file.was), after: file.is === null ? null : await read(null, file.is) });
  }
  return {
    changes,
    protected: protectedHits(changes, values.protectedPaths),
    watched: watchedHits(changes, values.watchedPaths, manifestsChanged),
    dependencies: dependencyReport(files, otherDependencyFiles(changes, values.dependencyFiles)),
  };
}

/** What a change is found to touch when it is not checked here: nothing. */
const NOTHING_CHECKED: CheckedChange = { changes: [], protected: [], watched: [], dependencies: NO_DEPENDENCY_CHANGES };

/** How one kind of stage that changes code publishes its work. */
interface Publishing {
  /** What people are shown of the agent's answer. */
  answer: string;
  /** What the commit and the comment say the change started from. */
  origin: WriteOrigin;
  /**
   * For a run that may end with no files changed: what it posts instead, which returns the
   * comment's lead. Null for one that may not.
   */
  answered: (() => Promise<string>) | null;
  /** Why the run failed when it changed no files and may not. */
  nothingChanged: string;
  /** For a run that may end with no files changed: what the run of a Feature is told of it then, beside the verification. */
  unchanged?: StoryStageResult['unchanged'];
  /** What is posted on the pull request once the push is through; returns what is added to the comment's lead. */
  afterPush: ((pullRequestId: number) => Promise<string>) | null;
  /**
   * For a fix that merged the target branch in: the commit the agent's own change is measured
   * from (the merge commit, for a clean merge committed before the agent ran), whether the
   * setup commands still have to run before verification (they were not run before the agent,
   * with conflicts in the working tree), and whether what the change touches is checked here
   * (not for a merge that holds the agent's resolution, whose change against either parent is
   * the other branch's work: `checkResolution` checked what the agent touched instead).
   */
  merged?: { from?: string; setupFirst: boolean; checkChange: boolean };
  /** The commit's message, in place of the one `commitMessage` gives the origin. */
  commitAs?: string;
  /** Notes said after what the change touches, on the pull request and in the comment: what implement read beyond the plan's sources (story 898). */
  notes?: string[];
  /**
   * For a push with no pull request (a Feature run's catch-up job): none is opened, nothing is
   * said on one, and this gives the comment's lead from the verification's note.
   */
  noPullRequest?: (verified: string) => string;
}

/** Implement: the work item's change, on its branch, put up as a pull request, which with its comment and its commit names the plan it was built from. */
export const publishImplementation = (deps: FactoryStageRunnerDependencies, run: StageRun, answered: Answered) =>
  publish(deps, run, answered, {
    answer: answered.written,
    origin: { implementing: { jobId: run.job.id, triggeredBy: run.job.triggeredBy, plan: run.plan?.built ?? null } },
    answered: null,
    nothingChanged: nothingChangedError(false, answered.written),
    afterPush: null,
    notes: answered.sourcesNote ? [answered.sourcesNote] : [],
  });

/**
 * A fix, pushed to the pull request: of the failed pipeline run, of the conflicts its merge of
 * the target branch stopped on, or both. A resolution of conflicts is checked before anything
 * else (`checkResolution`), and its account is posted on the pull request too, as a closed
 * thread. A fix that merged the target branch in says so, which takes the conflict tag off.
 */
export async function publishFix(deps: FactoryStageRunnerDependencies, run: StageRun, answered: Answered): Promise<StageOutcome> {
  const { written, gathered, checkedOut, credit } = answered;
  const merge = checkedOut.merge;
  const conflicts = merge?.state === 'conflicts';
  if (merge && conflicts) {
    const refused = await checkResolution(deps, run, merge, written);
    if (refused) {
      return { ...refused, ...answered.ran };
    }
  }
  // A catch-up of a Feature branch has no pull request: the merge is pushed to the Feature branch and said on the Feature.
  const catchUp = run.catchUp && merge
    ? { commitAs: catchUpCommitMessage(run.workItem, merge, run.name), noPullRequest: (verified: string) => catchUpResolvedLead(merge, run.branch!, verified) }
    : {};
  const outcome = await publish(deps, run, answered, {
    answer: written,
    origin: { ...(gathered.failure ? { failedRun: gathered.failure.build.number } : {}), ...(merge ? { merging: merge } : {}) },
    answered: null,
    nothingChanged: nothingChangedError(true, written),
    afterPush:
      conflicts && !run.catchUp
        ? async (pullRequestId) => {
            await postClosedThread(deps, run, pullRequestId, withCredit(written, credit));
            return '';
          }
        : gathered.failure && !run.catchUp
          ? async (pullRequestId) => {
              // Whether the fix ran the failed step before it pushed, said where people look first (bug 738).
              await postClosedThread(deps, run, pullRequestId, withCredit(failedStepThread('fix', failedStepSection(written)), credit));
              return '';
            }
          : null,
    ...(merge ? { merged: { from: merge.commit, setupFirst: conflicts, checkChange: !conflicts } } : {}),
    ...catchUp,
  });
  return outcome.status === 'succeeded' && merge && !run.catchUp ? { ...outcome, mergedTarget: true } : outcome;
}

/**
 * Before a resolution of conflicts is verified: every file the merge stopped on is read as the
 * agent left it, and any conflict marker git wrote that is still there fails the job, naming
 * the files and lines; a file the agent touched that a protected path matches fails it as for
 * any change; then the work is staged, and a path git still holds as unmerged fails it. Returns
 * the failure, or null when the resolution may go on to verification.
 */
async function checkResolution(deps: FactoryStageRunnerDependencies, run: StageRun, merge: MergeDone, answer: string): Promise<Pick<Extract<StageOutcome, { status: 'failed' }>, 'status' | 'error' | 'reason'> | null> {
  const { target, settings, log } = run;
  try {
    const left: MarkersLeft[] = [];
    for (const file of merge.files) {
      const text = await deps.workspaces.workingText(target, file);
      if (text === null) {
        continue;
      }
      const lines = leftoverMarkers(text, [await deps.workspaces.fileAt(target, 'HEAD', file), await deps.workspaces.fileAt(target, 'MERGE_HEAD', file)]);
      if (lines.length > 0) {
        left.push({ path: file, lines });
      }
    }
    if (left.length > 0) {
      log.warn({ files: left.map((file) => file.path) }, 'the agent left conflict markers; nothing is committed');
      return { status: 'failed', error: markersLeftError(left, answer), reason: 'conflict_markers' };
    }
    // What the agent touched is what differs from what the merge staged: the files in conflict, and any other it changed.
    const hits = protectedHits(await deps.workspaces.unstagedChanges(target), settings.values.protectedPaths);
    if (hits.length > 0) {
      log.warn({ files: hits.map((hit) => hit.path) }, 'the resolution touches protected paths; nothing is committed');
      return { status: 'failed', error: protectedPathsError(hits, answer), reason: 'protected_paths' };
    }
    await deps.workspaces.stageAll(target);
    const unmerged = await deps.workspaces.unmergedPaths(target);
    if (unmerged.length > 0) {
      log.warn({ files: unmerged }, 'git still holds paths as unmerged; nothing is committed');
      return { status: 'failed', error: unmergedError(unmerged, answer), reason: 'conflict_markers' };
    }
  } catch (error) {
    log.warn({ err: error }, 'could not check the resolution of the conflicts; nothing is published');
    return { status: 'failed', error: publishFailedError(messageOf(error)) };
  }
  return null;
}

/**
 * A fix whose merge of the target branch was clean, with no failed run to fix: no agent runs.
 * The setup and verification commands run on the merge, which is committed and pushed with a
 * plain push, and recorded like any push. Nothing is said on the pull request: the merge commit
 * is there to see. A catch-up of a Feature branch, which has no pull request, is pushed the same way.
 */
export async function pushMerge(deps: FactoryStageRunnerDependencies, run: StageRun, workspace: Workspace, merge: MergeDone, footer: string): Promise<StageOutcome> {
  const { job, workItem, target, name, log, signal, provenance, settings } = run;
  const branch = run.branch!;
  const pullRequest = run.pullRequest;
  const checked = await verifyWork(deps, run, workspace, settings.setupCommands, (failure) => mergeVerificationFailedError(merge.targetBranch, failure));
  if ('status' in checked) {
    return { ...checked, ...provenance };
  }
  let holdout: HoldoutChecked;
  try {
    await deps.workspaces.commitAll(target, workspace.baseBranch, run.catchUp ? catchUpCommitMessage(workItem, merge, name) : mergeCommitMessage(workItem, merge, name), name);
    holdout = await checkHoldout(deps, run, workspace, (failure) => mergeVerificationFailedError(merge.targetBranch, failure));
    if ('status' in holdout) {
      return { ...holdout, ...provenance };
    }
    await deps.workspaces.push(target, branch, signal);
  } catch (error) {
    log.warn({ err: error }, 'could not push the merge');
    return { status: 'failed', error: publishFailedError(messageOf(error)), ...provenance };
  }
  await Promise.resolve()
    .then(() => deps.ownership.recordPush({ project: job.project, repo: job.repo, branch, jobId: job.id }))
    .catch((error: unknown) => log.warn({ err: error, branch }, 'could not record the push'));
  log.info({ targetBranch: merge.targetBranch }, 'the target branch merged cleanly; the merge is pushed, and no agent was run');
  if (run.catchUp || !pullRequest) {
    return { status: 'succeeded', summary: stageComment(run.definition.heading, [catchUpPushedLead(merge, branch, checksNote(checked.verified, holdout))], footer), branch, ...provenance };
  }
  return {
    status: 'succeeded',
    summary: stageComment(run.definition.heading, [mergePushedLead(pullRequest, merge, branch, checksNote(checked.verified, holdout))], footer),
    branch,
    pullRequestId: pullRequest.id,
    mergedTarget: true,
    ...provenance,
  };
}

/**
 * Runs `setup` (none, or the repo's setup commands) and then the repo's verification commands
 * on the work in the workspace. Returns the note for the comment, or the failure: the
 * sandbox's, a setup's, or the verification's as `failed` words it.
 */
async function verifyWork(
  deps: FactoryStageRunnerDependencies,
  run: StageRun,
  workspace: Workspace,
  setup: string[],
  failed: (failure: string) => string,
): Promise<{ verified: string } | Pick<Extract<StageOutcome, { status: 'failed' }>, 'status' | 'error' | 'reason'>> {
  const { settings, log } = run;
  if (setup.length > 0) {
    const ran = await runCommands(deps, run, workspace, setup);
    if (ran.sandboxFailure !== undefined) {
      log.warn({ reason: ran.sandboxFailure }, 'the sandbox for the setup commands could not run; nothing is published');
      return commandSandboxOutcome(deps, ran.sandboxFailure);
    }
    if (!ran.passed) {
      log.warn({ command: ran.steps.at(-1)?.command }, 'setup failed; nothing is published');
      return { status: 'failed', error: failed(describeFailure(ran)) };
    }
  }
  const commands = settings.verifyCommands;
  if (commands.length === 0) {
    return { verified: NO_VERIFICATION_NOTE };
  }
  const verification = await runCommands(deps, run, workspace, commands);
  if (verification.sandboxFailure !== undefined) {
    log.warn({ reason: verification.sandboxFailure }, 'the sandbox for the verification commands could not run; nothing is published');
    return commandSandboxOutcome(deps, verification.sandboxFailure);
  }
  if (!verification.passed) {
    log.warn({ command: verification.steps.at(-1)?.command }, 'verification failed; nothing is published');
    return { status: 'failed', error: failed(describeFailure(verification)) };
  }
  return { verified: verifiedNote(commands) };
}

/**
 * Changes for the open review threads, pushed to the pull request, then a reply in each
 * thread. Answering every comment without changing a file is a valid end: the replies are
 * posted, and no thread is resolved.
 */
export function publishAddressed(deps: FactoryStageRunnerDependencies, run: StageRun, answered: Answered): Promise<StageOutcome> {
  const pullRequest = run.pullRequest!;
  const { written, gathered, checkedOut } = answered;
  const threads = gathered.openThreads;
  const failedRun = (checkedOut.failedPipeline?.failed.steps.length ?? 0) > 0;
  return publish(deps, run, answered, {
    answer: written,
    origin: { addressing: { pullRequestId: pullRequest.id, threads: threads.length } },
    answered: async () => `${answeredWithoutChangesLead(pullRequest)} ${await replyInThreads(deps, run, pullRequest.id, written, threads, false, answered.credit)}`,
    nothingChanged: nothingChangedError(false, written),
    // A run of a Feature stops at a story whose address changed nothing while findings are left: what the agent left for a person is what it is told.
    unchanged: { pullRequestUrl: pullRequest.url, left: leftForPerson(written, threads) },
    afterPush: async (pullRequestId) => {
      if (failedRun) {
        // Whether the job ran the failed step before it pushed, said where people look first (bug 738).
        await postClosedThread(deps, run, pullRequestId, withCredit(failedStepThread('address', failedStepSection(written)), answered.credit));
      }
      return ` ${await replyInThreads(deps, run, pullRequestId, written, threads, true, answered.credit)}`;
    },
  });
}

/**
 * Tests for the pull request's change, pushed to it, then the agent's account of them on the
 * pull request. The test stage ends its answer with how the run went (`parseTestReport`), and
 * people are shown the rest. A test job whose agent could not write passing tests publishes
 * nothing, whatever it left in the workspace and whether or not the repo has verification
 * commands; one that found the change covered may end with no files changed.
 */
export async function publishTests(deps: FactoryStageRunnerDependencies, run: StageRun, answered: Answered): Promise<StageOutcome> {
  const pullRequest = run.pullRequest!;
  const { report, outcome } = parseTestReport(answered.written);
  if (outcome === 'blocked') {
    run.log.warn('the agent could not add passing tests; nothing is published');
    return { status: 'failed', error: testBlockedError(report), ...answered.ran };
  }
  return publish(deps, run, answered, {
    answer: report,
    origin: { testing: { pullRequestId: pullRequest.id } },
    answered: outcome === 'covered' ? async () => alreadyCoveredLead(pullRequest) : null,
    nothingChanged: noTestsAddedError(report),
    afterPush: async (pullRequestId) => {
      await postClosedThread(deps, run, pullRequestId, testsReply(report, run.name, answered.credit));
      return '';
    },
  });
}

/**
 * The agent is done. Before anything is published, the factory checks the result itself;
 * then it commits, pushes and opens or updates the pull request, and only once the push
 * succeeded is anything said on the pull request.
 */
async function publish(deps: FactoryStageRunnerDependencies, run: StageRun, { workspace, footer, credit, ran }: Answered, publishing: Publishing): Promise<StageOutcome> {
  const { job, workItem, settings, target, name, log, signal, context } = run;
  const { answer, origin } = publishing;
  // Every stage that changes code works on the work item's branch.
  const branch = run.branch!;
  const heading = run.definition.heading;

  const merged = publishing.merged;
  // A resolution of conflicts has its setup run now: it could not run with conflicts in the working tree.
  const verifiedWork = await verifyWork(deps, run, workspace, merged?.setupFirst ? settings.setupCommands : [], (failure) => verificationFailedError(failure, answer));
  if ('status' in verifiedWork) {
    return { ...verifiedWork, ...ran };
  }
  const verified = verifiedWork.verified;
  // The agent's own change starts where it started work: the merge commit, for a clean merge committed before it ran.
  const start = merged?.from ?? workspace.commit;

  // What the change touches, from git, before anything is committed: a protected path stops it here, on every platform.
  let checked: CheckedChange;
  try {
    checked = merged?.checkChange === false ? NOTHING_CHECKED : await checkChange(deps.workspaces, target, start, settings.values);
  } catch (error) {
    log.warn({ err: error }, 'could not list the files the change touches; nothing is published');
    return { status: 'failed', error: publishFailedError(messageOf(error)), ...ran };
  }
  if (checked.protected.length > 0) {
    log.warn({ files: checked.protected.map((hit) => hit.path) }, 'the change touches protected paths; nothing is committed');
    return { status: 'failed', error: protectedPathsError(checked.protected, answer), reason: 'protected_paths', ...ran };
  }
  const refused = refusedDependencies(checked.dependencies, { refuse: settings.values.refuseNewDependencies, tags: workItem.tags });
  if (refused) {
    log.warn({ packages: refused.packages.map((change) => change.name), files: refused.files.map((file) => file.path) }, 'the change adds or upgrades dependencies, which the settings refuse; nothing is committed');
    return { status: 'failed', error: newDependenciesError(refused, answer), reason: 'new_dependencies', ...ran };
  }
  if (checked.watched.length > 0) {
    log.info({ files: checked.watched.map((hit) => hit.path) }, 'the change touches watched paths; the pull request and the comment say so');
  }
  if (hasDependencyChanges(checked.dependencies)) {
    log.info({ files: [...checked.dependencies.files, ...checked.dependencies.unread].map((file) => file.path) }, "the change touches the repo's dependencies; the pull request and the comment say so");
  }
  // What the change touches is said first, the watched files before the dependencies.
  const notes = [watchedNote(checked.watched), dependencyNote(checked.dependencies), ...(publishing.notes ?? [])].filter((note) => note !== '').join('\n\n');
  // Which plan implement built from, said on the pull request and in the comment.
  const plan = builtFromLine(origin.implementing?.plan ?? null);

  let pullRequest;
  let shortened: boolean;
  let reviewNote: string;
  let openAs: PrOpenMode;
  let holdout: HoldoutChecked;
  try {
    const committed = await deps.workspaces.commitAll(target, workspace.baseBranch, publishing.commitAs ?? commitMessage(workItem, origin, name), name);
    const outcome = commitOutcome(committed, start, publishing.answered !== null);
    if (outcome === 'answered') {
      // Nothing was pushed, so what the run posts instead is posted now, and no thread is resolved.
      const lead = await publishing.answered!();
      return {
        status: 'succeeded',
        summary: stageComment(heading, [lead, '', answer], footer, credit),
        branch,
        pullRequestId: run.pullRequest!.id,
        story: { verification: verificationOf(verified), ...(publishing.unchanged ? { unchanged: publishing.unchanged } : {}) },
        ...ran,
      };
    }
    if (outcome === 'nothing') {
      return { status: 'failed', error: publishing.nothingChanged, ...ran };
    }
    // The holdout runs on what was committed: whatever its commands leave in the workspace is not pushed.
    holdout = await checkHoldout(deps, run, workspace, (failure) => holdoutFailedError(failure, answer));
    if ('status' in holdout) {
      return { ...holdout, ...ran };
    }
    await deps.workspaces.push(target, branch, signal);
    // The branch is the factory's from here on, whatever happens next. A record that cannot be written leaves the audit entry of the push.
    await Promise.resolve()
      .then(() => deps.ownership.recordPush({ project: job.project, repo: job.repo, branch, jobId: job.id }))
      .catch((error: unknown) => log.warn({ err: error, branch }, 'could not record the push'));
    if (publishing.noPullRequest) {
      return { status: 'succeeded', summary: stageComment(heading, [publishing.noPullRequest(checksNote(verified, holdout)), '', answer], footer, credit), branch, ...ran };
    }
    // A pull request into the Feature branch is the run's to complete: its reviewer is never required.
    const reviewerMode = reviewerModeFor(settings.values.prReviewer, worksFromTargetBranch(workspace.baseBranch, workspace.defaultBranch));
    const reviewer = reviewerFor(reviewerMode, context.assignedTo);
    openAs = settings.values.prOpenAs;
    const description = pullRequestDescription(answer, workItem.id, footer, notes, credit, plan);
    shortened = description.includes(SHORTENED_NOTE);
    pullRequest = await deps.pullRequests.ensureOpen({
      project: job.project,
      repo: job.repo,
      sourceBranch: branch,
      targetBranch: workspace.baseBranch,
      title: workItem.title,
      description,
      workItemId: workItem.id,
      // Only a pull request that is created here is a draft or not; one that is already open stays as it is.
      draft: openAs === 'draft',
      reviewer,
    });
    reviewNote = reviewerNote(pullRequest.reviewer, reviewer, nobodyToReview(reviewerMode, context.assignedTo, pullRequest.created)) + workItemLinkNote(pullRequest.workItemLink);
    if (pullRequest.workItemLink === 'added' || pullRequest.workItemLink === 'failed') {
      log.warn(
        { pullRequestId: pullRequest.id, workItemId: workItem.id },
        pullRequest.workItemLink === 'added' ? 'Azure DevOps opened the pull request without its link to the work item; the factory added it' : 'the pull request is not linked to its work item, and the link could not be added',
      );
    }
    if (pullRequest.created) {
      // From here on the pull request is the factory's: later stages act on it because of this record.
      await deps.ownership.recordOpened({ project: job.project, repo: job.repo, pullRequestId: pullRequest.id, workItemId: workItem.id, branch });
    }
  } catch (error) {
    log.warn({ err: error }, 'could not publish the changes');
    return { status: 'failed', error: publishFailedError(messageOf(error)), ...ran };
  }

  if (pullRequest.created) {
    // The label is for people to see. Nothing reads it back, so one that cannot be added changes nothing.
    const id = pullRequest.id;
    await deps.pullRequests
      .addLabel({ project: job.project, repo: job.repo, pullRequestId: id }, FACTORY_PULL_REQUEST_LABEL)
      .catch((error: unknown) => log.warn({ err: error, pullRequestId: id }, 'could not add the label to the pull request'));
  }

  // The push succeeded: only now is anything said on the pull request, and a thread resolved.
  if (notes && !pullRequest.created) {
    // A pull request that was already open keeps its description, so the notes are posted on it instead, closed so that no address job takes them for a review comment.
    // They end with the line naming the model that wrote the change, as the description would.
    await postClosedThread(deps, run, pullRequest.id, withCredit(notes, credit));
  }
  const said = publishing.afterPush ? await publishing.afterPush(pullRequest.id) : '';
  return {
    status: 'succeeded',
    summary: stageComment(heading, [...(notes ? [notes, ''] : []), `${publishedLead(pullRequest, branch, origin, reviewNote, openAs)}${said} ${checksNote(verified, holdout)}`, ...(plan ? ['', plan] : []), '', reportForWorkItem(answer, origin, pullRequest.created, shortened)], footer, credit),
    branch,
    pullRequestId: pullRequest.id,
    story: { verification: verificationOf(verified) },
    ...ran,
  };
}

/** What the run of a Feature is told of the verification of a change that was published: it passed, or the repo has no verification commands. */
const verificationOf = (verified: string): 'passed' | 'none' => (verified === NO_VERIFICATION_NOTE ? 'none' : 'passed');

/**
 * Posts a report on the pull request: the agent's account of the tests it added, or the notes
 * of the watched files and the dependencies a push to a pull request that was already open
 * touches. It asks nothing, so its thread is closed from the start: an open one would be
 * handed to the next address job as a review comment. One that cannot be posted is logged.
 */
async function postClosedThread(deps: FactoryStageRunnerDependencies, { job, log }: StageRun, pullRequestId: number, content: string): Promise<void> {
  await deps.pullRequests
    .addThread({ project: job.project, repo: job.repo, pullRequestId }, { content, status: 'closed' })
    .catch((error: unknown) => log.warn({ err: error }, 'could not post the report on the pull request'));
}

/**
 * Posts what an address job did in the threads it was given, as `planAddressReplies`
 * decides: the agent's entry for a thread as a reply in that thread, and the thread
 * resolved after it when code was changed for it and pushed. A reply that cannot be
 * posted, or a thread that cannot be resolved, is logged and does not stop the others or
 * fail the job; a thread whose reply failed is not resolved. Returns what to say about it
 * on the work item.
 */
async function replyInThreads(
  deps: FactoryStageRunnerDependencies,
  { job, name, log }: StageRun,
  pullRequestId: number,
  answer: string,
  threads: OpenReviewThread[],
  pushed: boolean,
  credit: string | null,
): Promise<string> {
  const location = { project: job.project, repo: job.repo, pullRequestId };
  const plan = planAddressReplies(answer, threads, name, pushed, credit);
  const posted: AddressPosted = { replied: 0, resolved: 0, failedReplies: 0, failedResolves: 0, whole: null };
  for (const { threadId, parentCommentId, content, resolve } of plan.replies) {
    try {
      await deps.pullRequests.replyToThread(location, { threadId, parentCommentId, content });
      posted.replied += 1;
    } catch (error) {
      log.warn({ err: error, threadId }, 'could not post the reply in the thread');
      posted.failedReplies += 1;
      continue;
    }
    if (resolve) {
      try {
        await deps.pullRequests.setThreadStatus(location, threadId, 'fixed');
        posted.resolved += 1;
      } catch (error) {
        log.warn({ err: error, threadId }, 'could not resolve the thread');
        posted.failedResolves += 1;
      }
    }
  }
  if (plan.whole !== null) {
    posted.whole = await deps.pullRequests.addThread(location, { content: plan.whole, status: 'closed' }).then(
      () => 'posted' as const,
      (error: unknown) => {
        log.warn({ err: error }, 'could not post the answer on the pull request');
        return 'failed' as const;
      },
    );
  }
  return addressedNote(threads.length, plan, posted);
}
