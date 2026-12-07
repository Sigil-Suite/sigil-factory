// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { literalText } from '../stages/feedback.js';
import { PLAN_STATES } from '../stages/plan-items.js';

/**
 * The fixed part of a Feature's Plan, which the factory reads, with no I/O. A Feature's Plan
 * is free text, except under two headings:
 *
 * - `## Build order`: a numbered list of the Feature's open child stories by work item ID, in
 *   the order to build them. Each line may carry the story's title after its ID.
 * - `## If a story gets stuck`: optional. One line, `stop` or `skip`, optionally followed by
 *   `retries: {n}`. Left out, the repo's setting applies.
 *
 * Every other heading is the plan's own and is not read, `## What refine changed` included, which
 * the factory adds under `factory:auto` (`feature-auto.ts`). The format is documented, with an
 * example, in docs/using-the-factory.md ("The Plan's fixed part").
 */

/** The heading of the Build order, as the factory reads it (in any letter case). */
export const BUILD_ORDER_HEADING = 'Build order';
/** The heading of what to do with a story that gets stuck. */
export const STUCK_HEADING = 'If a story gets stuck';

/** What the Plan says to do with a story that gets stuck, in place of the repo's setting: stop the run, or skip the story, after `retries` more tries (null: the repo's number). */
export interface StuckOverride {
  action: 'stop' | 'skip';
  retries: number | null;
}

/** A Predecessor link between two of the Feature's stories: `after` has a Predecessor link to `before`, so `before` is built first. */
export interface PredecessorLink {
  before: number;
  after: number;
}

/** A story the Build order must name: one of the Feature's open child stories. */
export interface OrderedStory {
  id: number;
  title: string;
}

/**
 * A Feature's Plan as it was approved, kept with the run (`feature_runs.approved_plan`) for
 * implement to build by: the Plan's work item, the revision it was approved at and the SHA-256 of
 * its text then, who approved it and when, the Build order by story ID, and the stuck override
 * (null: the repo's setting).
 */
export interface ApprovedFeaturePlan {
  planId: number;
  planType: string;
  approvedRev: number;
  sha256: string;
  approvedBy: string;
  approvedAt: string;
  order: number[];
  stuck: StuckOverride | null;
  /**
   * True when implement took the Plan as it was written, approved by nobody: the Feature carries
   * `factory:auto` and plan approval is off for the repo (`feature-auto.ts`). `approvedBy` is
   * empty then, and the Plan stands while it is under the Feature and not Superseded, whatever
   * its State. Left out for a Plan a person approved.
   */
  withoutApproval?: boolean;
}

/** What the fixed part of a Plan says, or each thing that is wrong with it, in plain words. */
export type BuildOrderReading = { ok: true; order: number[]; stuck: StuckOverride | null } | { ok: false; problems: string[] };

interface Section {
  heading: string;
  lines: string[];
}

const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const NUMBERED = /^\s*\d+[.)][ \t]+(.*)$/;
const BULLET = /^\s*[-*+][ \t]+/;
const STUCK_LINE = /^(stop|skip)(?:[ \t]*[,;]?[ \t]*retries[ \t]*:[ \t]*(\d+))?\.?$/i;

/** A heading's text as it is compared: its emphasis, trailing colon and letter case left out. */
const headingKey = (text: string) =>
  text
    .replace(/[*_`]/g, '')
    .replace(/:\s*$/, '')
    .trim()
    .toLowerCase();

/**
 * The text's sections by heading, each with the lines under it until the next heading of the
 * same level or higher. A line inside a fenced code block is never a heading, so a `#` comment in
 * code does not end a section.
 */
function sections(text: string): Section[] {
  const found: (Section & { level: number; open: boolean })[] = [];
  let fence: string | null = null;
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    const fenced = FENCE.exec(line);
    if (fenced) {
      const marker = fenced[1]!;
      if (fence === null) {
        fence = marker;
      } else if (marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) {
        fence = null;
      }
    }
    const heading = fence === null && !fenced ? HEADING.exec(line) : null;
    if (heading) {
      const level = heading[1]!.length;
      for (const each of found) {
        each.open &&= each.level < level;
      }
      found.push({ heading: headingKey(heading[2]!), lines: [], level, open: true });
      continue;
    }
    for (const each of found) {
      if (each.open) {
        each.lines.push(line);
      }
    }
  }
  return found.map(({ heading, lines }) => ({ heading, lines }));
}

/** A line as a person wrote it, shortened for a message. */
const quoted = (line: string) => {
  const trimmed = line.trim();
  return `"${trimmed.length > 80 ? `${trimmed.slice(0, 79)}…` : trimmed}"`;
};

/** The ID a Build order item starts with, after any emphasis, a link's bracket or a backtick: `#681`, `681`, `[#681](…)`. */
const itemId = (rest: string): number | null => {
  const match = /^[*_[`\s]*#?(\d+)\b/.exec(rest);
  return match ? Number(match[1]) : null;
};

/** Reads the stuck line, or says why it cannot. */
function readStuck(section: Section): { stuck: StuckOverride } | { problem: string } {
  const lines = section.lines.map((line) => line.trim()).filter((line) => line.length > 0);
  if (lines.length === 0) {
    return { problem: `The "${STUCK_HEADING}" section has no line under it. Write \`stop\` or \`skip\` there, optionally with \`retries: {n}\`, or leave the heading out for the repo's setting.` };
  }
  const line = lines[0]!.replace(BULLET, '').replace(/[*_`]/g, '').trim();
  const match = STUCK_LINE.exec(line);
  if (!match || lines.length > 1) {
    return {
      problem: `The "${STUCK_HEADING}" section ${lines.length > 1 ? `has ${lines.length} lines; it must have one` : `cannot be read: ${quoted(lines[0]!)}`}. Write one line: \`stop\` or \`skip\`, optionally followed by \`retries: {n}\`, such as \`skip, retries: 1\`.`,
    };
  }
  return { stuck: { action: match[1]!.toLowerCase() as StuckOverride['action'], retries: match[2] === undefined ? null : Number(match[2]) } };
}

/**
 * Reads the fixed part of a Feature's Plan against the Feature's open child stories (`stories`)
 * and the Predecessor links between them (`links`). It reports every problem it finds, each in
 * plain words:
 *
 * - there is no Build order, there are two, or it lists no story;
 * - a numbered line names no work item ID, or an item is a bullet and not numbered;
 * - an ID that is not one of the open child stories (a closed story, a bug, a work item that is
 *   not the Feature's child);
 * - an open child story that is left out;
 * - a story listed twice;
 * - a story listed before one it has a Predecessor link to;
 * - a stuck section that is empty, has more than one line, or cannot be read, or that appears twice.
 *
 * `built` names the stories a run has built already, when its Plan is approved again during
 * implement: they may be listed, and need not be.
 *
 * Lines under the Build order that are neither numbered nor bullets are free text, and are not read.
 */
export function readBuildOrder(text: string, input: { stories: readonly OrderedStory[]; links: readonly PredecessorLink[]; built?: readonly number[] }): BuildOrderReading {
  const all = sections(text);
  const problems: string[] = [];
  const orders = all.filter((section) => section.heading === headingKey(BUILD_ORDER_HEADING));
  const stucks = all.filter((section) => section.heading === headingKey(STUCK_HEADING));
  const order: number[] = [];
  if (orders.length === 0) {
    problems.push(`The Plan has no "## ${BUILD_ORDER_HEADING}" heading. Under it, list the Feature's open child stories by work item ID, one numbered line each, in the order to build them.`);
  } else if (orders.length > 1) {
    problems.push(`The Plan has ${orders.length} "## ${BUILD_ORDER_HEADING}" headings; it must have one.`);
  } else {
    for (const line of orders[0]!.lines) {
      const numbered = NUMBERED.exec(line);
      if (numbered) {
        const id = itemId(numbered[1]!);
        if (id === null) {
          problems.push(`The Build order line ${quoted(line)} does not start with a work item ID, such as \`1. #123 Its title\`.`);
        } else {
          order.push(id);
        }
      } else if (BULLET.test(line)) {
        problems.push(`The Build order line ${quoted(line)} is a bullet: the Build order is a numbered list, such as \`1. #123 Its title\`.`);
      }
    }
    if (order.length === 0 && problems.length === 0) {
      problems.push(`The Build order lists no story. List the Feature's open child stories under "## ${BUILD_ORDER_HEADING}", one numbered line each.`);
    }
  }
  // Stories the run has built already (a Plan approved again during implement) may stay in the order, and need not.
  const known = new Set([...input.stories.map((story) => story.id), ...(input.built ?? [])]);
  const seen = new Set<number>();
  const twice = new Set<number>();
  for (const id of order) {
    if (seen.has(id)) {
      if (known.has(id) && !twice.has(id)) {
        twice.add(id);
        problems.push(`#${id} is in the Build order more than once.`);
      }
      continue;
    }
    seen.add(id);
    if (!known.has(id)) {
      problems.push(`#${id} is in the Build order, and is not one of this Feature's open child stories.`);
    }
  }
  for (const story of input.stories) {
    if (orders.length === 1 && order.length > 0 && !seen.has(story.id)) {
      problems.push(`#${story.id} ${literalText(story.title)} is an open child story of this Feature, and is not in the Build order.`);
    }
  }
  const position = new Map<number, number>();
  order.forEach((id, index) => {
    if (!position.has(id)) {
      position.set(id, index);
    }
  });
  for (const link of input.links) {
    const before = position.get(link.before);
    const after = position.get(link.after);
    if (before !== undefined && after !== undefined && after < before) {
      problems.push(`#${link.after} comes before #${link.before} in the Build order, but #${link.after} has a Predecessor link to #${link.before}: #${link.before} must be built first.`);
    }
  }
  let stuck: StuckOverride | null = null;
  if (stucks.length > 1) {
    problems.push(`The Plan has ${stucks.length} "## ${STUCK_HEADING}" headings; it may have one.`);
  } else if (stucks.length === 1) {
    const read = readStuck(stucks[0]!);
    if ('problem' in read) {
      problems.push(read.problem);
    } else {
      stuck = read.stuck;
    }
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, order, stuck };
}

/** A child as the Build order is checked against: its ID, its title, and the IDs its Predecessor and Successor links name. */
export interface LinkedChild {
  id: number;
  title: string;
  predecessors?: readonly number[];
  successors?: readonly number[];
}

/**
 * The Predecessor links between the given stories, each once, by the IDs of the two. A link is
 * seen from either end: A's Predecessor link to B, or B's Successor link to A, which Azure
 * DevOps keeps as the two ends of one link. A link to a work item that is not one of `storyIds`
 * is left out: the Build order holds only the open stories.
 */
export function predecessorLinks(children: readonly LinkedChild[], storyIds: readonly number[]): PredecessorLink[] {
  const stories = new Set(storyIds);
  const links = new Map<string, PredecessorLink>();
  const add = (before: number, after: number) => {
    if (before !== after && stories.has(before) && stories.has(after)) {
      links.set(`${before}>${after}`, { before, after });
    }
  };
  for (const child of children) {
    for (const before of child.predecessors ?? []) {
      add(before, child.id);
    }
    for (const after of child.successors ?? []) {
      add(child.id, after);
    }
  }
  return [...links.values()].sort((a, b) => a.after - b.after || a.before - b.before);
}

/** The problems as a list, one item each. */
export const problemList = (problems: readonly string[]) => problems.map((problem) => `- ${problem}`).join('\n');

/**
 * The comment on a Feature whose Plan was approved and cannot be read: implement did not start,
 * what is wrong, and what to do. The Feature waits for the Plan to be corrected and approved again.
 */
export function planUnreadableComment(name: string, plan: { id: number; type: string }, problems: readonly string[]): string {
  return [
    `${literalText(name)} did not start **implement**: the Build order in ${plan.type} #${plan.id} cannot be read.`,
    '',
    problemList(problems),
    '',
    `Correct the Plan's Description, then approve it again: move ${plan.type} #${plan.id} to ${PLAN_STATES.draft}, then back to ${PLAN_STATES.approved}. The format is in "The Plan's fixed part" in docs/using-the-factory.md.`,
  ].join('\n');
}

/**
 * What a Feature is told when a Plan written for it before Feature runs (an ordinary plan, with no
 * Build order, and no run) is approved: nothing starts, as a Feature is now built by a Feature run,
 * and how to have one. Said once for each approval.
 */
export const planBeforeFeatureRunsComment = (name: string, plan: { id: number; type: string }) =>
  [
    `${literalText(name)} did not start **implement**: ${literalText(plan.type)} #${plan.id} is ${PLAN_STATES.approved}, but a Feature is now built by a Feature run, which builds its stories one at a time in the order of a Plan with a Build order, and this Feature has no run.`,
    '',
    `Add \`factory:plan\` to the Feature to write its Plan with a Build order; once that Plan is approved, implement starts by itself. The format is in "The Plan's fixed part" in docs/using-the-factory.md.`,
  ].join('\n');

/** Why plan on a Feature was not started where the project's plans do not go into a Plan work item. */
export const featurePlanTypeMissingError = (project: string, type: string) =>
  `Plan on a Feature needs the work item type "${type}" in the process of the project "${project}": the Feature's Plan is a work item under the Feature, and implement reads its Build order from there. Without the type, the plan of a story falls back to a child Task or to a comment, which a Feature run cannot build from. Have an organization administrator add the type, as the playbook docs/playbooks/plans.md says (or factory create-plan-type), or name the project's own type in the setting plan-work-item-type, then re-add the \`factory:plan\` tag.`;
