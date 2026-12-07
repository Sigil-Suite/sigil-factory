// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { MAX_PLAN_TASKS, parsePlanTasks, plannedTasks, planWithTasks } from './tasks.js';

describe('parsePlanTasks', () => {
  it('takes the tasks block off the end of a plan', () => {
    const parsed = parsePlanTasks(['**Summary.** Add a due date.', '', '```ts', 'const x = 1;', '```', '', '```tasks', 'Add the field to the model', 'Show it in the form', '```'].join('\n'));

    expect(parsed.tasks).toEqual(['Add the field to the model', 'Show it in the form']);
    expect(parsed.plan).toBe('**Summary.** Add a due date.\n\n```ts\nconst x = 1;\n```');
  });

  it('drops list markers, numbering, blank lines and repeats', () => {
    const parsed = parsePlanTasks('Plan.\n\n```tasks\n- First   thing\n2. Second thing\n\n* first thing\n3) Third thing\n```\n');

    expect(parsed.tasks).toEqual(['First thing', 'Second thing', 'Third thing']);
  });

  it('keeps at most the limit, and shortens a very long title', () => {
    const lines = Array.from({ length: 20 }, (_, index) => `Task ${index + 1} ${'x'.repeat(300)}`);
    const parsed = parsePlanTasks(`Plan.\n\n\`\`\`tasks\n${lines.join('\n')}\n\`\`\``);

    expect(parsed.tasks).toHaveLength(MAX_PLAN_TASKS);
    expect(parsed.tasks[0]).toHaveLength(200);
  });

  it('leaves a plan without a usable block as it is', () => {
    for (const text of ['Just a plan.', 'Plan.\n\n```tasks\nNever closed', 'Plan.\n\n```\nNot labelled\n```']) {
      expect(parsePlanTasks(text)).toEqual({ plan: text, tasks: [] });
    }
    expect(parsePlanTasks('Plan.\n\n```tasks\n\n```')).toEqual({ plan: 'Plan.', tasks: [] });
  });
});

describe('child tasks from a plan', () => {
  const plan = 'Do it in two steps.\n\n```tasks\n- Add the endpoint\n- Add the button\n```';
  const child = (title: string) => ({ relation: 'Child', id: 9, title, type: 'Task', state: 'New' });

  it('proposes none when the plan has no tasks block', () => {
    expect(plannedTasks('Just do it.', [])).toBeNull();
  });

  it('marks the tasks the work item already has as children', () => {
    const planned = plannedTasks(plan, [child('  add the ENDPOINT '), { ...child('Add the button'), relation: 'Related' }]);

    expect(planned?.plan).toBe('Do it in two steps.');
    expect(planned?.tasks).toEqual([
      { title: 'Add the endpoint', exists: true },
      // Only a child counts; a related item of the same title does not.
      { title: 'Add the button', exists: false },
    ]);
  });

  it('replaces the proposal with what became of each task', () => {
    expect(
      planWithTasks('Do it in two steps.', [
        { title: 'Add the endpoint', outcome: 'exists' },
        { title: 'Add the button', outcome: 'created', id: 131 },
        { title: 'Write docs', outcome: 'failed', reason: 'forbidden' },
      ]),
    ).toBe('Do it in two steps.\n\n**Child tasks.**\n\n- Add the endpoint (already a child task)\n- #131 Add the button\n- Write docs (could not be created: forbidden)');
  });
});
