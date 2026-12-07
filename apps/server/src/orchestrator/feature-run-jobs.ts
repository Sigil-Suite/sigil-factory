// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { Stage } from '@sigil-factory/shared';
import type { FeatureRunRepository } from '../db/feature-runs.js';
import type { FeatureRunRow, JobRow } from '../db/schema.js';
import type { Logger } from '../logger.js';
import { featureTagsAfter } from './feature-auto.js';
import { featureTags, type FeaturePhase, type FeatureRunState } from './feature-runs.js';
import { RevisionConflictError, type FeatureJobEnd, type FeatureRunJobs, type FeatureRunPart, type WorkItemGateway } from './ports.js';

/**
 * The jobs of Feature runs, sent to the phase they belong to. The worker, the job actions, the
 * stage runner and the stuck-tag repair each know one `FeatureRunJobs`; this is it, and each
 * built phase with jobs plugs in here as it plugs its handler into `feature-phases.ts`.
 */

/** A phase of a Feature run that queues jobs: what it is told and asked about them. */
export interface FeaturePhaseJobs extends FeatureRunJobs {
  /** What a job of the phase is given beyond its work item; null when it is given nothing more. */
  partOf?(job: JobRow): Promise<FeatureRunPart | null>;
  /** Whether the run, in this phase, stands behind the running tag its Feature carries (`StuckTagRepair`). */
  standsBehind(project: string, workItemId: number): Promise<boolean>;
}

/** A phase with jobs, and the stages its jobs run: refine's are refine jobs, plan's a plan job, implement's every stage of a story. */
export interface FeaturePhaseRoute {
  phase: FeaturePhase;
  stages: readonly Stage[];
  jobs: FeaturePhaseJobs;
}

/**
 * Sends each job of a Feature run to its phase, and the stuck-tag repair's question to the phase
 * the run is in. A stage may be more than one phase's (plan's own job, and the plan of each story
 * in implement): a job goes to the phase its run is in when that phase runs its stage, and
 * otherwise to the first phase that does, as listed.
 */
export class FeatureRunJobRouter implements FeatureRunJobs {
  private readonly byStage = new Map<string, FeaturePhaseRoute[]>();
  private readonly byPhase = new Map<string, FeaturePhaseJobs>();

  constructor(
    routes: readonly FeaturePhaseRoute[],
    private readonly runs: Pick<FeatureRunRepository, 'find' | 'get'>,
    private readonly logger: Logger,
  ) {
    for (const route of routes) {
      this.byPhase.set(route.phase, route.jobs);
      for (const stage of route.stages) {
        this.byStage.set(stage, [...(this.byStage.get(stage) ?? []), route]);
      }
    }
  }

  /** The phase a job of a run belongs to: by its stage, and the phase its run is in where the stage is more than one phase's. */
  private async phaseOf(job: JobRow): Promise<FeaturePhaseJobs | undefined> {
    const routes = this.byStage.get(job.stage) ?? [];
    if (routes.length <= 1) {
      return routes[0]?.jobs;
    }
    const run = job.featureRunId === null ? undefined : await this.runs.get(job.featureRunId);
    return (routes.find((route) => route.phase === run?.phase) ?? routes[0])!.jobs;
  }

  /** Tells the job's phase how the job ended. A job of a stage no phase runs is logged, and nothing is said. */
  async jobEnded(job: JobRow, end: FeatureJobEnd): Promise<void> {
    const phase = await this.phaseOf(job);
    if (!phase) {
      this.logger.error({ jobId: job.id, runId: job.featureRunId, stage: job.stage }, 'a job of a Feature run ended, and no phase of a run runs its stage; nothing is said on its work item');
      return;
    }
    await phase.jobEnded(job, end);
  }

  /** What the job is given by its phase beyond its work item, or null. */
  async partOf(job: JobRow): Promise<FeatureRunPart | null> {
    return (await (await this.phaseOf(job))?.partOf?.(job)) ?? null;
  }

  /** Whether the Feature's run stands behind its running tag, by the phase it is in; false for a Feature with no run, or a phase with no jobs. */
  async standsBehind(project: string, workItemId: number): Promise<boolean> {
    const run = await this.runs.find(project, workItemId);
    const phase = run ? this.byPhase.get(run.phase) : undefined;
    return phase ? phase.standsBehind(project, workItemId) : false;
  }
}

const TAG_UPDATE_ATTEMPTS = 3;

/**
 * Moves a Feature's tags to where its run stands in the phase, trying again when someone edited the
 * Feature in between. With `chain`, a phase that ends waiting for a person on a Feature tagged
 * `factory:auto` is followed by the next phase's tag (`featureTagsAfter`). Gives the tags the
 * Feature had just before they were moved; null when they could not be moved, which is logged.
 */
export async function moveFeatureTags(
  workItems: Pick<WorkItemGateway, 'getWorkItem' | 'setTags'>,
  run: Pick<FeatureRunRow, 'project' | 'featureId'>,
  phase: FeaturePhase,
  state: FeatureRunState,
  log: Logger,
  chain?: { planApproval: boolean },
): Promise<string[] | null> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const current = await workItems.getWorkItem(run.project, run.featureId);
      await workItems.setTags(run.project, run.featureId, current.rev, chain ? featureTagsAfter(current.tags, phase, state, chain) : featureTags(current.tags, phase, state));
      return current.tags;
    } catch (error) {
      if (error instanceof RevisionConflictError && attempt < TAG_UPDATE_ATTEMPTS) {
        continue;
      }
      log.error({ err: error }, "could not update the Feature's tags; the stuck-tag repair clears the running tag");
      return null;
    }
  }
}
