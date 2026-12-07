// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { Logger } from '../logger.js';
import type { Intake } from './intake.js';
import { Periodic } from './periodic.js';
import type { RepairResult } from './stuck-tag-repair.js';
import type { TriggerSource } from './ports.js';

export interface PollerOptions {
  /** How often to look for trigger tags, in milliseconds. */
  intervalMs: number;
  /** The projects the factory is switched on for. Read on every poll, so changes apply at once. */
  enabledProjects(): Promise<string[]> | string[];
  /**
   * The stuck-tag repair, run by a poll once at least `intervalMs` has passed since it last
   * ran, so far less often than the poll itself; the first poll runs it.
   */
  repair?: { intervalMs: number; run(projects: string[]): Promise<RepairResult> };
  /**
   * Run by every poll, after the trigger tags: starts implement for a work item held for its
   * plan's approval once the plan is Approved (`PlanApprovals`). Returns how many it queued.
   */
  approvals?: (projects: string[]) => Promise<number>;
  /**
   * Run by every poll, after the approvals: looks at the children of the Features whose runs are in
   * implement or a later phase, for new bugs to triage and a Plan taken back from Approved, and
   * moves on the runs a paused factory held (`FeatureRunWatch.poll`).
   */
  featureRuns?: (projects: string[]) => Promise<void>;
}

export interface PollResult {
  /** Projects that were searched. */
  projects: number;
  /** Work items found with a trigger tag. */
  seen: number;
  queued: number;
  refused: number;
  /** Projects or work items that could not be processed; details are in the log. */
  errors: number;
  finishedAt: number;
}

/**
 * Looks for `factory:*` trigger tags in every enabled project and hands each tagged
 * work item to Intake, then for plans approved while their work item waited for that. A
 * failure in one project or work item never stops the others.
 */
export class Poller {
  private readonly polls = new Periodic(() => this.poll());
  private last: PollResult | null = null;
  /** When the stuck-tag repair last ran; null before it has. */
  private repairedAt: number | null = null;
  private lastRepair: RepairResult | null = null;

  constructor(
    private readonly source: TriggerSource,
    private readonly intake: Pick<Intake, 'consider'>,
    private readonly options: PollerOptions,
    private readonly logger: Logger,
    private readonly now: () => number = Date.now,
  ) {}

  /** The outcome of the most recent completed poll, for the health screen. */
  get lastResult(): PollResult | null {
    return this.last;
  }

  /** The outcome of the most recent run of the stuck-tag repair. */
  get lastRepairResult(): RepairResult | null {
    return this.lastRepair;
  }

  start(): void {
    this.polls.start(this.options.intervalMs);
  }

  /** Stops polling and waits for a poll that is under way. */
  async stop(): Promise<void> {
    await this.polls.stop();
  }

  /** Runs one poll. If one is already running, returns that poll instead of starting another. */
  pollOnce(): Promise<PollResult> {
    return this.polls.run();
  }

  /**
   * Asks for a poll now, without waiting for it. A change that arrives while a poll is
   * running may have been missed by it, so one more poll follows; any number of requests
   * during a poll lead to a single extra one.
   */
  requestPoll(): void {
    this.polls.request();
  }

  private async poll(): Promise<PollResult> {
    const result: PollResult = { projects: 0, seen: 0, queued: 0, refused: 0, errors: 0, finishedAt: 0 };
    let projects: string[] = [];
    try {
      projects = await this.options.enabledProjects();
    } catch (error) {
      result.errors += 1;
      this.logger.error({ err: error }, 'could not read the enabled projects');
    }

    for (const project of projects) {
      result.projects += 1;
      let items;
      try {
        items = await this.source.findTriggered(project);
      } catch (error) {
        result.errors += 1;
        this.logger.error({ err: error, project }, 'could not search the project for trigger tags');
        continue;
      }
      for (const item of items) {
        result.seen += 1;
        try {
          const decision = await this.intake.consider(item);
          if (decision.action === 'queued') {
            result.queued += 1;
          } else if (decision.action === 'refused') {
            result.refused += 1;
          }
        } catch (error) {
          result.errors += 1;
          this.logger.error({ err: error, project, workItemId: item.id }, 'could not process the tagged work item');
        }
      }
    }

    if (this.options.approvals) {
      try {
        result.queued += await this.options.approvals(projects);
      } catch (error) {
        result.errors += 1;
        this.logger.error({ err: error }, 'could not look for approved plans');
      }
    }

    if (this.options.featureRuns) {
      try {
        await this.options.featureRuns(projects);
      } catch (error) {
        result.errors += 1;
        this.logger.error({ err: error }, 'could not look at the Features of the running Feature runs');
      }
    }

    await this.repairIfDue(projects);

    result.finishedAt = this.now();
    this.last = result;
    this.logger.debug({ ...result }, 'poll finished');
    return result;
  }

  private async repairIfDue(projects: string[]): Promise<void> {
    const repair = this.options.repair;
    const now = this.now();
    if (!repair || (this.repairedAt !== null && now - this.repairedAt < repair.intervalMs)) {
      return;
    }
    this.repairedAt = now;
    try {
      this.lastRepair = await repair.run(projects);
      if (this.lastRepair.repaired > 0 || this.lastRepair.errors > 0) {
        this.logger.info({ ...this.lastRepair }, 'stuck-tag repair finished');
      }
    } catch (error) {
      this.logger.error({ err: error }, 'the stuck-tag repair failed');
    }
  }
}
