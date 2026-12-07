// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { modelExactness } from '@sigil-factory/shared';
import type { BuildInfo } from '../orchestrator/ports.js';
import type { StageKind } from './definitions.js';
import { link } from './wording.js';

/**
 * Why a stage stops before its agent starts, as sentences with no I/O: no pull request to act
 * on, one or a branch that is not the factory's, no build to fix, a checkout or setup that
 * failed.
 */

export const DEFAULT_MAX_FIX_ATTEMPTS = 3;

/** Why a stage that needs the work item's pull request cannot run without one. `wantedFor` is the kind's, from `KIND_RULES`. */
export function missingPullRequestError(wantedFor: string, branch: string, repo: string): string {
  return `There is no open pull request for this work item ${wantedFor} (looked for the branch \`${branch}\` in "${repo}"). Run the implement stage first.`;
}

/** What each kind of stage leaves undone on a pull request the factory did not open. */
const NOT_DONE_TO_ANOTHERS: Record<StageKind, string> = {
  read: 'does nothing with it',
  write: 'pushes nothing to it',
  review: 'does not review it',
  fix: 'does not fix its build',
  address: 'does not address its review comments',
  test: 'adds no tests to it',
  notes: 'writes no release notes from it',
};

/**
 * Why a stage will not act on a pull request that is open on the work item's branch: the
 * factory has no record of opening it. The branch's name proves nothing, and neither does
 * the label the factory puts on its pull requests; only the record counts.
 */
export function notFactoryPullRequestError(kind: StageKind, pullRequest: { id: number; url: string }, branch: string, repo: string): string {
  return [
    `Pull request ${link(pullRequest)} is open on the branch \`${branch}\` in "${repo}", but the factory did not open it, so the factory ${NOT_DONE_TO_ANOTHERS[kind]}. The factory works only on pull requests it opened itself, whatever their branch is called.`,
    '',
    `To have the factory do this work, abandon pull request ${pullRequest.id} and delete or rename the branch \`${branch}\`, then run the implement stage so that the factory opens a pull request of its own.`,
  ].join('\n');
}

/**
 * Why implement will not push to a branch that already exists on the remote: nothing in the
 * factory's records says the factory made it, so it may be someone else's work.
 */
export const notFactoryBranchError = (branch: string, repo: string) =>
  [
    `The branch \`${branch}\` already exists in "${repo}", and the factory has no record of pushing it or of opening a pull request from it, so nothing was pushed onto it.`,
    '',
    `If the branch is not needed, delete or rename it. The factory then starts the branch afresh.`,
  ].join('\n');

/** Why no more fixes may be attempted, or null while one still may. */
export function fixAttemptsRefusal(earlier: number, limit: number, pullRequestId: number): string | null {
  return earlier >= limit
    ? `The factory has already tried to fix this build ${earlier} times since the work item was implemented, which is the limit. A person needs to look at pull request ${pullRequestId}.`
    : null;
}

/** Why the latest pipeline run gives nothing to fix, or null when it failed and can be worked from. */
export function buildRefusal(build: BuildInfo | null, pullRequestId: number, branch: string): string | null {
  if (!build) {
    return `No pipeline run was found for pull request ${pullRequestId} or its branch \`${branch}\`, so there is nothing to fix.`;
  }
  if (!build.finished) {
    return `Pipeline run ${build.number} for pull request ${pullRequestId} is still in progress. Re-add the tag when it has finished.`;
  }
  if (build.succeeded) {
    return `The latest pipeline run for pull request ${pullRequestId}, ${build.number}, succeeded, so there is nothing to fix.`;
  }
  return null;
}

export const checkoutError = (repo: string, reason: string) => `The repo "${repo}" could not be checked out: ${reason}`;

export const setupFailedError = (failure: string) => ["The repo's setup commands did not finish, so the agent was not started.", '', failure].join('\n');

/** A platform as a person calls it, in the refusal below. */
const platformName = (platform: NodeJS.Platform) => (platform === 'win32' ? 'native Windows' : platform);

/**
 * Why a stage that runs any shell command it chooses (implement, fix, address, test) is not
 * started on a machine where the agent's sandbox does not run, and what a person can do: run
 * the factory where it does, or accept running the stage unconfined.
 */
export const noSandboxError = (stage: string, platform: NodeJS.Platform) =>
  [
    `The ${stage} stage was not started. Its agent runs shell commands of its own choosing, and the sandbox that confines them does not run on ${platformName(platform)}, where this factory runs: they would run unconfined, as the service's account, with its network access.`,
    '',
    `To run it, move the factory to Linux or macOS, or run it under WSL2 on this machine, where the sandbox runs. Or, to accept running these stages unconfined here, an administrator can switch on "Agents on a machine with no sandbox" in the factory's settings (\`sigil-factory allow-unsandboxed-agents on\`), then retry the job.`,
  ].join('\n');

/**
 * Why a stage that changes code is refused before anything is checked out, when the job's
 * settings require verification commands (`requireVerification`) and the repo has none, or
 * null when it may run. Refused first, so that no agent works on a change that could not be
 * pushed.
 */
export function verificationRequiredRefusal(stage: string, repo: string, rule: { changesCode: boolean; required: boolean; commands: readonly string[] }): string | null {
  if (!rule.changesCode || !rule.required || rule.commands.length > 0) {
    return null;
  }
  return [
    `The ${stage} stage was not started: the repo "${repo}" has no verification commands, and the factory is set to change code only where it can check the result itself before pushing it.`,
    '',
    `Set the repo's verification commands in General settings, in the repo's Commands section, then retry the job. Or an administrator can switch off "A repo with no verification commands" for this repo, its project or the whole factory.`,
  ].join('\n');
}

/**
 * Why a stage is refused before anything is fetched or checked out, when the job's settings
 * require exact model versions (`requireExactModels`) and the model the stage would run on,
 * `model`, is not one (`modelExactness` in the shared package), or null when it may run. The
 * model is the one chosen for the stage, or the default when none is.
 */
export function modelNotExactRefusal(stage: string, model: string, required: boolean): string | null {
  const found = modelExactness(model);
  if (!required || found.exact) {
    return null;
  }
  return [
    `The ${stage} stage was not started: it would run on the model ${model}, which is not an exact version: ${found.why}. The factory is set to run only on exact model versions, so that a stage's model changes only when someone chooses it.`,
    '',
    `Choose an exact model ID for the ${stage} stage, for example claude-opus-5-5, on the Settings screen under Models, or with the admin command (\`sigil-factory set-model ${stage} claude-opus-5-5\`, or \`override\` for a project or a repo), then retry the job. Or an administrator can switch off "Require exact model versions" for this repo, its project or the whole factory.`,
  ].join('\n');
}
