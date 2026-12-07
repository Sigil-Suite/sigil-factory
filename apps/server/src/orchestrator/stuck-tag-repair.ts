// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { AuditEntry } from '../db/audit.js';
import type { JobRepository } from '../db/jobs.js';
import type { Logger } from '../logger.js';
import { FACTORY_ACTOR } from './audited.js';
import { factoryNameFrom, type FactoryName } from './notices.js';
import { RevisionConflictError, type RunningTagSource, type RunningWorkItem, type WorkItemGateway } from './ports.js';
import { findWorkItemRepo } from './repo-reference.js';
import { decideStuckTag, DEFAULT_STUCK_AFTER_MS, stuckTagComment } from './stuck-tags.js';

export interface StuckTagRepairOptions {
  /**
   * Checks the repo a work item names, as intake does: the repo's stored name if the project
   * and that repo are both switched on, and null otherwise. An item in a repo that is not
   * switched on is left alone, since another factory may be working on it.
   */
  resolveRepo(project: string, repo: string): string | null | Promise<string | null>;
  /** How long an item must have been quiet before its running tag is taken for stuck; `DEFAULT_STUCK_AFTER_MS` without it. */
  stuckAfterMs?: number;
  /** What the deployment calls the factory, for the comment. Without it, Sigil Factory. */
  factoryName?: FactoryName;
  /**
   * The Feature runs, asked about a work item whose running tag would be cleared: whether a
   * run stands behind the tag. A Feature's tag is known here by the Feature's own job, which
   * may have ended long before the jobs of its stories have (`FeatureRefiner.standsBehind`).
   * Without it, no run is asked.
   */
  featureRuns?: { standsBehind(project: string, workItemId: number): Promise<boolean> };
  /**
   * Whether this factory has a Feature run on record for a work item, which makes a Feature that
   * names no repo of its own this factory's (`decideStuckTag`). Without it, none is.
   */
  featureRunOnRecord?(project: string, workItemId: number): Promise<boolean>;
}

export interface RepairResult {
  /** Work items found with a running tag. */
  found: number;
  /** Of those, the ones whose tag was cleared. */
  repaired: number;
  /** Projects or work items that could not be dealt with; details are in the log. */
  errors: number;
}

/**
 * Finds work items left with a running tag and no job behind it, and clears the tag, as
 * `decideStuckTag` says. The poller runs it on an interval of its own. For each item it
 * clears the tag first, so that a comment that cannot be posted is not tried again on the
 * next run, then says once on the item what it found and did, and records that in the
 * audit log. An item whose job is queued or running is never touched: that is checked
 * from the job records again just before the change, and the change is made only to the
 * revision that was read. Nor is a Feature whose run still has a job going, which the Feature
 * runs are asked (`featureRuns`), nor an item another factory may own: one that names a repo
 * not switched on here, or names none and has no job here on record (`decideStuckTag`).
 */
export class StuckTagRepair {
  constructor(
    private readonly source: RunningTagSource,
    private readonly workItems: Pick<WorkItemGateway, 'setTags' | 'addComment'>,
    private readonly jobs: Pick<JobRepository, 'latestForWorkItems' | 'hasActiveJob'>,
    private readonly record: (entry: AuditEntry) => Promise<void>,
    private readonly options: StuckTagRepairOptions,
    private readonly logger: Logger,
    private readonly now: () => number = Date.now,
  ) {}

  async run(projects: string[]): Promise<RepairResult> {
    const result: RepairResult = { found: 0, repaired: 0, errors: 0 };
    for (const project of projects) {
      let items;
      let latest;
      try {
        items = await this.source.findRunning(project);
        latest = await this.jobs.latestForWorkItems(items.map((item) => ({ project, workItemId: item.id })));
      } catch (error) {
        result.errors += 1;
        this.logger.error({ err: error, project }, 'could not look for work items left with a running tag');
        continue;
      }
      for (const item of items) {
        result.found += 1;
        const known = latest.get(`${project}#${item.id}`);
        let repo;
        let featureRun;
        try {
          repo = await this.repoOf(project, item);
          featureRun = repo === 'none' && !known?.latest ? ((await this.options.featureRunOnRecord?.(project, item.id)) ?? false) : false;
        } catch (error) {
          result.errors += 1;
          this.logger.error({ err: error, project, workItemId: item.id }, "could not check the work item's repo");
          continue;
        }
        const decision = decideStuckTag({
          tags: item.tags,
          changedAt: item.changedAt,
          latest: known?.latest ?? null,
          active: known?.active ?? false,
          repo,
          featureRun,
          now: this.now(),
          stuckAfterMs: this.options.stuckAfterMs ?? DEFAULT_STUCK_AFTER_MS,
        });
        if (decision.action !== 'repair') {
          continue;
        }
        const log = this.logger.child({ project, workItemId: item.id });
        try {
          // A job may have been queued since the records were read.
          if (await this.jobs.hasActiveJob(project, item.id)) {
            continue;
          }
          // A Feature whose run still has a job going is not stuck, whatever its own job came to.
          if (await this.options.featureRuns?.standsBehind(project, item.id)) {
            continue;
          }
          await this.workItems.setTags(project, item.id, item.rev, decision.tags);
        } catch (error) {
          if (!(error instanceof RevisionConflictError)) {
            result.errors += 1;
            log.error({ err: error }, 'could not clear the running tag left on the work item');
          }
          // Someone edited the item meanwhile: it is looked at again on the next run.
          continue;
        }
        result.repaired += 1;
        log.warn({ cleared: decision.cleared, lastJob: decision.latest?.id ?? null, lastStatus: decision.latest?.status ?? null }, 'cleared a running tag left with no job behind it');
        const name = await factoryNameFrom(this.options.factoryName, (error) => log.warn({ err: error }, "could not read the factory's name; using the default"));
        await this.workItems.addComment(project, item.id, stuckTagComment(name, decision)).catch((error: unknown) => log.error({ err: error }, 'could not post the comment about the running tag'));
        await this.record({
          actor: FACTORY_ACTOR,
          action: 'factory.stuck-tag',
          target: `${project}#${item.id}`,
          detail: { cleared: decision.cleared, tags: decision.tags.filter((tag) => tag.toLowerCase().startsWith('factory:')), job: decision.latest?.id ?? null, status: decision.latest?.status ?? null },
        }).catch((error: unknown) => log.warn({ err: error }, 'could not write the audit entry'));
      }
    }
    return result;
  }

  /** Whether the repo the item names is switched on here, or it names none. */
  private async repoOf(project: string, item: RunningWorkItem): Promise<'on' | 'off' | 'none'> {
    const reference = findWorkItemRepo(item);
    if (!reference) {
      return 'none';
    }
    return (await this.options.resolveRepo(project, reference.name)) === null ? 'off' : 'on';
  }
}
