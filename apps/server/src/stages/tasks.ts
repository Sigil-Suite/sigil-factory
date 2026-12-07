// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { WorkItemContext } from '../orchestrator/ports.js';

/**
 * The child tasks a plan proposes, with no I/O: the list read from the plan, which of them the
 * work item already has, and the plan as posted with what became of each.
 */

/** The most child tasks one plan may create. */
export const MAX_PLAN_TASKS = 12;
const MAX_TITLE_CHARS = 200;

/** The last fenced block labelled `tasks`. */
const OPENING = /```tasks[ \t]*\r?\n/g;
const BLOCK = /^```tasks[ \t]*\r?\n([\s\S]*?)```[ \t]*(?:\r?\n|$)/;

export interface ParsedPlan {
  /** The plan with the `tasks` block removed. */
  plan: string;
  /** One title per separate piece of work; empty when the plan has no usable block. */
  tasks: string[];
}

/**
 * Splits a plan into its prose and the list of tasks the agent proposed. The agent is
 * asked to end with a fenced `tasks` block, one title per line. List markers and
 * numbering are dropped, as are blank and repeated lines, and anything past the limit.
 */
export function parsePlanTasks(text: string): ParsedPlan {
  const trimmed = text.trim();
  const openings = [...trimmed.matchAll(OPENING)];
  const start = openings.at(-1)?.index;
  const match = start === undefined ? null : BLOCK.exec(trimmed.slice(start));
  if (!match || start === undefined) {
    return { plan: trimmed, tasks: [] };
  }
  const seen = new Set<string>();
  const tasks: string[] = [];
  for (const line of match[1]!.split(/\r?\n/)) {
    const title = line
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_TITLE_CHARS);
    const key = title.toLowerCase();
    if (title.length > 0 && !seen.has(key) && tasks.length < MAX_PLAN_TASKS) {
      seen.add(key);
      tasks.push(title);
    }
  }
  const plan = `${trimmed.slice(0, start)}${trimmed.slice(start + match[0].length)}`.trim();
  return { plan, tasks };
}

export interface PlannedTasks {
  /** The plan with the task proposal taken out. */
  plan: string;
  tasks: { title: string; exists: boolean }[];
}

/**
 * The tasks a plan proposes, each marked when the work item already has a child of that
 * title, so planning again does not create it twice. Null when the plan proposes none.
 */
export function plannedTasks(answer: string, links: WorkItemContext['links']): PlannedTasks | null {
  const { plan, tasks } = parsePlanTasks(answer);
  if (tasks.length === 0) {
    return null;
  }
  const existing = new Set(links.filter((entry) => entry.relation.toLowerCase() === 'child').map((entry) => entry.title.trim().toLowerCase()));
  return { plan, tasks: tasks.map((title) => ({ title, exists: existing.has(title.toLowerCase()) })) };
}

export type TaskResult = { title: string } & ({ outcome: 'exists' } | { outcome: 'created'; id: number } | { outcome: 'failed'; reason: string });

/** The plan as posted, with the proposal replaced by what became of each task. */
export function planWithTasks(plan: string, results: TaskResult[]): string {
  const lines = results.map((result) =>
    result.outcome === 'exists'
      ? `- ${result.title} (already a child task)`
      : result.outcome === 'created'
        ? `- #${result.id} ${result.title}`
        : `- ${result.title} (could not be created: ${result.reason})`,
  );
  return [plan, '', '**Child tasks.**', '', ...lines].join('\n');
}
