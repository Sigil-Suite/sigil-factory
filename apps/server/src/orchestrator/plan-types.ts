// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { PlanTypesView, PlanTypeView, ScopeValues } from '@sigil-factory/shared';
import { messageOf } from '../errors.js';
import type { Logger } from '../logger.js';
import { planTarget, planTypeFound } from '../stages/plan-items.js';
import type { PlanItemGateway } from './ports.js';

/** How long a check of the projects' plan types is shown before the Health screen asks for it again. */
export const PLAN_TYPES_MAX_AGE_MS = 10 * 60_000;

/** Whether a check covered exactly these projects, in any order. */
const sameProjects = (enabled: readonly string[], checked: readonly PlanTypeView[]) =>
  enabled.length === checked.length && enabled.every((project) => checked.some((entry) => entry.project === project));

export interface PlanTypesOptions {
  /** The projects the factory is switched on for. */
  enabledProjects(): Promise<string[]> | string[];
  /** The settings in force for a project: the plan type it names, and whether its plans fall back to a Task. */
  settingsFor(project: string): Promise<Pick<ScopeValues, 'planWorkItemType' | 'planFallbackToTask'>> | Pick<ScopeValues, 'planWorkItemType' | 'planFallbackToTask'>;
  now?: () => number;
}

/**
 * Whether each enabled project's process has the work item type its plans are written into,
 * and where its plans go when it has not (`planTarget`): checked when the factory starts, where
 * a project that falls back to a Task, or whose plan jobs are refused, is logged, and again for
 * the Health screen once the last check is older than `PLAN_TYPES_MAX_AGE_MS`. A project whose
 * types cannot be read is reported as unknown, with why, and does not stop the others.
 */
export class PlanTypes {
  private last: PlanTypesView = { checkedAt: null, projects: [] };
  private running: Promise<PlanTypesView> | null = null;

  constructor(
    private readonly plans: Pick<PlanItemGateway, 'workItemTypes'>,
    private readonly options: PlanTypesOptions,
    private readonly logger: Logger,
  ) {}

  /** What the last check found. */
  get current(): PlanTypesView {
    return this.last;
  }

  /**
   * What the last check found, or a new check when it is older than `maxAgeMs`, there has been
   * none, or the projects switched on are not the ones it checked: one switched on or off since
   * is shown at once, not after the check has aged.
   */
  async fresh(maxAgeMs = PLAN_TYPES_MAX_AGE_MS): Promise<PlanTypesView> {
    const now = (this.options.now ?? Date.now)();
    const recent = this.last.checkedAt !== null && now - this.last.checkedAt < maxAgeMs;
    return recent && sameProjects(await this.options.enabledProjects(), this.last.projects) ? this.last : this.check();
  }

  /** Checks every enabled project now; two checks asked for at once are one. */
  check(): Promise<PlanTypesView> {
    this.running ??= this.checkAll().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async checkAll(): Promise<PlanTypesView> {
    const projects: PlanTypeView[] = [];
    for (const project of await this.options.enabledProjects()) {
      projects.push(await this.checkOne(project));
    }
    this.last = { checkedAt: (this.options.now ?? Date.now)(), projects };
    return this.last;
  }

  private async checkOne(project: string): Promise<PlanTypeView> {
    let type = '';
    try {
      const settings = await this.options.settingsFor(project);
      type = settings.planWorkItemType;
      const target = planTarget(await this.plans.workItemTypes(project), type, settings.planFallbackToTask);
      if (target.kind === 'task') {
        this.logger.warn({ project, type }, "the project's process has no plan work item type; its plans are written into a child Task, approved by factory:implement");
      } else if (target.kind === 'refused') {
        this.logger.warn({ project, type }, "the project's process has no plan work item type and the fallback to a Task is off; its plan jobs are refused");
      }
      return { project, type: target.kind === 'type' ? target.type : type, found: planTypeFound(target), error: null };
    } catch (error) {
      this.logger.warn({ err: error, project }, "could not read the project's work item types");
      return { project, type, found: 'unknown', error: messageOf(error) };
    }
  }
}
