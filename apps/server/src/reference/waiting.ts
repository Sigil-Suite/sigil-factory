// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { JobStatus, Stage } from '@sigil-factory/shared';
import { isRunningTag, stageFromTag, TRIGGER_TAGS } from '../orchestrator/tags.js';

/**
 * Whether a step of a case is done, from what the factory's database and the work item say:
 * the jobs the step's tags started, and the tags the work item carries now. The suite reads
 * both, asks this, and waits again while the answer is to wait.
 */

/** A job of the work item that started after the step's tags were added. */
export interface StepJob {
  stage: Stage;
  status: JobStatus;
}

export interface StepProgress {
  /** The jobs of the work item that were not there before the step, oldest first. */
  jobs: StepJob[];
  /** The stages the step waits for. */
  stages: Stage[];
  /** The work item's tags now. */
  tags: string[];
  /** Whether plan approval is in force for the repo: then the chain waits after plan for a person to add `factory:implement`. */
  planApproval: boolean;
  /** Whether the suite has already approved the plan in this step. */
  approved: boolean;
  /** Whether the step's time is up. */
  timedOut: boolean;
}

export type StepState =
  | { state: 'waiting' }
  | { state: 'done' }
  /** Plan approval holds the chain after plan: add `factory:implement`, as a person approving the plan would. */
  | { state: 'approve'; tag: string }
  | { state: 'stopped'; why: string };

const ACTIVE: readonly JobStatus[] = ['queued', 'running'];

/** The last job of a stage among the step's jobs, or undefined when none ran. */
const lastOf = (jobs: StepJob[], stage: Stage) => jobs.filter((job) => job.stage === stage).at(-1);

export function stepState(progress: StepProgress): StepState {
  const { jobs, stages, tags } = progress;
  const busy = jobs.some((job) => ACTIVE.includes(job.status)) || tags.some((tag) => isRunningTag(tag) || stageFromTag(tag) !== null);
  if (busy) {
    return progress.timedOut ? { state: 'stopped', why: `it did not finish in time (${describe(jobs)})` } : { state: 'waiting' };
  }
  if (stages.every((stage) => lastOf(jobs, stage)?.status === 'succeeded')) {
    return { state: 'done' };
  }
  const ended = stages.map((stage) => ({ stage, job: lastOf(jobs, stage) })).find(({ job }) => job !== undefined && job.status !== 'succeeded');
  if (ended) {
    return { state: 'stopped', why: `${ended.stage} ${ended.job!.status}` };
  }
  if (jobs.length === 0) {
    return { state: 'stopped', why: 'the factory took the tag off without starting a job, so it refused the trigger: its comment on the work item says why' };
  }
  const missing = stages.find((stage) => lastOf(jobs, stage) === undefined)!;
  if (missing === 'implement' && progress.planApproval && !progress.approved && lastOf(jobs, 'plan')?.status === 'succeeded') {
    return { state: 'approve', tag: TRIGGER_TAGS.implement };
  }
  return { state: 'stopped', why: `the chain stopped before ${missing} (${describe(jobs)})` };
}

const describe = (jobs: StepJob[]) => (jobs.length === 0 ? 'no job started' : jobs.map((job) => `${job.stage} ${job.status}`).join(', '));
