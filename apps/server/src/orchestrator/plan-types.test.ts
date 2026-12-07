// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { createLogger } from '../logger.js';
import { FakeWorkItemGateway } from './fakes.js';
import { PLAN_TYPES_MAX_AGE_MS, PlanTypes } from './plan-types.js';

const logger = createLogger('silent');

/** Plan types over a fake process, with a clock a test moves and the settings it gives each project. */
function planTypes(settings: Record<string, { planWorkItemType: string; planFallbackToTask: boolean }>, projects = Object.keys(settings)) {
  const gateway = new FakeWorkItemGateway();
  const clock = { now: 1_000 };
  let reads = 0;
  const checker = new PlanTypes(
    {
      workItemTypes: async (project) => {
        reads += 1;
        if (project === 'Broken') {
          throw new Error('Azure DevOps answered 401');
        }
        return gateway.workItemTypes();
      },
    },
    { enabledProjects: () => projects, settingsFor: (project) => settings[project]!, now: () => clock.now },
    logger,
  );
  return { gateway, clock, checker, reads: () => reads };
}

describe('the plan types of the enabled projects', () => {
  it('says, for each project, whether its plans go into its type, fall back to a Task, are refused, or could not be read', async () => {
    const { gateway, checker } = planTypes({
      'Contoso Labs': { planWorkItemType: 'plan', planFallbackToTask: true },
      Legacy: { planWorkItemType: 'Implementation Plan', planFallbackToTask: true },
      Locked: { planWorkItemType: 'Implementation Plan', planFallbackToTask: false },
      Broken: { planWorkItemType: 'Plan', planFallbackToTask: true },
    });
    gateway.types = ['Bug', 'Task', 'Plan'];

    expect(checker.current).toEqual({ checkedAt: null, projects: [] });
    expect(await checker.check()).toEqual({
      checkedAt: 1_000,
      projects: [
        { project: 'Contoso Labs', type: 'Plan', found: 'type', error: null },
        { project: 'Legacy', type: 'Implementation Plan', found: 'task', error: null },
        { project: 'Locked', type: 'Implementation Plan', found: 'refused', error: null },
        { project: 'Broken', type: 'Plan', found: 'unknown', error: 'Azure DevOps answered 401' },
      ],
    });
  });

  it('is checked again only once the last check is older than a few minutes, and two checks at once are one', async () => {
    const { clock, checker, reads } = planTypes({ 'Contoso Labs': { planWorkItemType: 'Plan', planFallbackToTask: true } });

    await Promise.all([checker.fresh(), checker.check()]);
    expect(reads()).toBe(1);
    clock.now += PLAN_TYPES_MAX_AGE_MS - 1;
    await checker.fresh();
    expect(reads()).toBe(1);
    clock.now += 1;
    expect((await checker.fresh()).checkedAt).toBe(clock.now);
    expect(reads()).toBe(2);
  });

  it('is checked again at once when a project is switched on or off since the last check, however recent', async () => {
    const enabled: string[] = [];
    const { clock, checker, reads } = planTypes({ 'Contoso Labs': { planWorkItemType: 'Plan', planFallbackToTask: true }, Other: { planWorkItemType: 'Plan', planFallbackToTask: true } }, enabled);

    // At start-up, before any project was switched on (seen on the server on 27 November 2026).
    expect((await checker.fresh()).projects).toEqual([]);
    clock.now += 1_000;
    enabled.push('Contoso Labs');
    expect((await checker.fresh()).projects.map((entry) => entry.project)).toEqual(['Contoso Labs']);
    expect(reads()).toBe(1);
    // The same projects in another order are the same.
    enabled.push('Other');
    await checker.fresh();
    enabled.reverse();
    await checker.fresh();
    expect(reads()).toBe(3);
    enabled.splice(0, 1);
    expect((await checker.fresh()).projects).toHaveLength(1);
  });

  it('reports a project whose settings cannot be read as unknown, and goes on to the next', async () => {
    const checker = new PlanTypes(
      { workItemTypes: async () => ['Plan'] },
      {
        enabledProjects: () => ['Gone', 'Contoso Labs'],
        settingsFor: (project) => {
          if (project === 'Gone') {
            throw new Error('The project "Gone" is not known to the factory');
          }
          return { planWorkItemType: 'Plan', planFallbackToTask: true };
        },
      },
      logger,
    );

    expect((await checker.check()).projects).toEqual([
      { project: 'Gone', type: '', found: 'unknown', error: 'The project "Gone" is not known to the factory' },
      { project: 'Contoso Labs', type: 'Plan', found: 'type', error: null },
    ]);
  });
});
