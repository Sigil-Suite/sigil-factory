// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { modelIdentity } from '@sigil-factory/shared';
import type { FeatureRunPart } from '../orchestrator/ports.js';
import type { Finding } from './findings.js';

/**
 * What a job of a story in implement on a Feature is given and what it answers, with no I/O
 * (`feature-implement.ts` decides by the answers): the sections of its task, the independent
 * check's verdict on the story's plan, the review's verdict on the acceptance criteria, and when
 * the check is refused for running on the model that wrote the plan.
 */

/** How much of the Feature's Plan and of the story's plan a job is given: the rest is on their work items. */
export const PLAN_TEXT_CAP = 16_000;

const shortened = (text: string) => (text.length > PLAN_TEXT_CAP ? `${text.slice(0, PLAN_TEXT_CAP)}\n\n(Cut to ${PLAN_TEXT_CAP.toLocaleString('en-US')} characters; the rest is on its work item.)` : text);

/**
 * The sections a story's job is given inside its `<work_item>` block: the Feature's Plan for its
 * plan and its check, and the story's plan for the check (to check) and implement (to build
 * from). Review, address and fix are given none: they work from the pull request.
 */
export function storyBuildSection(part: FeatureRunPart): string | null {
  const build = part.build;
  if (!build) {
    return null;
  }
  const sections: string[] = [];
  if (build.step === 'plan' || build.step === 'check') {
    sections.push(
      [
        "## The Feature's Plan",
        build.featurePlan
          ? `The approved Plan of Feature #${part.featureId} (${build.featurePlan.type} #${build.featurePlan.id}), which this story is built by, on the Feature branch \`${build.branch}\`:\n\n${shortened(build.featurePlan.text.trim()) || '(empty)'}`
          : `The Plan of Feature #${part.featureId} could not be read. Plan by the story and the Feature as its parent gives them, on the Feature branch \`${build.branch}\`.`,
      ].join('\n'),
    );
  }
  if (build.step === 'plan' && build.rejectedPlan) {
    sections.push(
      [
        '## The plan the check did not approve',
        `An earlier plan for this story was not approved by the independent check. Write the plan again so that it meets the check's reasons; do not repeat what it rejected.\n\nThe check's reasons:\n\n${shortened(build.rejectedPlan.reasons.trim()) || '(none given)'}\n\nThe plan it did not approve:\n\n${shortened(build.rejectedPlan.plan.trim()) || '(none)'}`,
      ].join('\n'),
    );
  }
  if (build.step === 'check' || build.step === 'implement') {
    const heading = build.step === 'check' ? "## The story's plan to check" : "## The story's plan";
    const lead =
      build.step === 'check'
        ? 'The plan another agent wrote for this story, which you check:'
        : 'The factory wrote this plan for the story, and an independent check approved it against the Feature\'s Plan and the story\'s acceptance criteria. Build from it, and say in your final message where you departed from it and why:';
    sections.push([heading, `${lead}\n\n${shortened((build.storyPlan ?? '').trim()) || '(none)'}`].join('\n'));
  }
  return sections.length > 0 ? sections.join('\n\n') : null;
}

/** The last fenced block labelled `label`, and the text without it; null when there is none. */
function lastBlock(text: string, label: string): { body: string; rest: string } | null {
  const opening = new RegExp('```' + label + '[ \\t]*\\r?\\n', 'g');
  const starts = [...text.matchAll(opening)];
  const start = starts.at(-1);
  if (!start || start.index === undefined) {
    return null;
  }
  const after = text.slice(start.index + start[0].length);
  const end = after.indexOf('```');
  if (end < 0) {
    return null;
  }
  return { body: after.slice(0, end), rest: `${text.slice(0, start.index).trimEnd()}\n\n${after.slice(end + 3).trimStart()}`.trim() };
}

/** Parses a block's JSON object, or null when it is not one. */
function objectIn(body: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(body);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * The independent check's verdict, from the `check` block its answer ends with, and the answer
 * without the block, to post. A missing or unreadable block is no approval, and says so.
 */
export function readPlanCheck(answer: string): { approved: boolean; reasons: string; summary: string } {
  const block = lastBlock(answer.trim(), 'check');
  const verdict = block ? objectIn(block.body) : null;
  if (!block || !verdict || typeof verdict.approved !== 'boolean') {
    return { approved: false, reasons: 'The check gave no verdict that could be read (a `check` block with `approved` true or false).', summary: block?.rest ?? answer.trim() };
  }
  const reasons = typeof verdict.reasons === 'string' ? verdict.reasons.trim() : '';
  return { approved: verdict.approved, reasons: verdict.approved ? reasons : reasons || 'The check did not approve the plan, and gave no reason.', summary: block.rest };
}

/** An acceptance criterion the review found unmet: the criterion as the story words it, what the change lacks for it, and the open thread of an earlier review that already says so, when the review named one. */
export interface UnmetCriterion {
  criterion: string;
  missing: string;
  repeats?: number;
}

/** One entry of `unmet`: an object with the criterion and what is missing, or, as the review used to write it, a string, taken as the criterion. */
function unmetCriterion(item: unknown): UnmetCriterion | null {
  if (typeof item === 'string') {
    return item.trim() ? { criterion: item.trim(), missing: '' } : null;
  }
  if (item === null || typeof item !== 'object') {
    return null;
  }
  const { criterion, missing, repeats } = item as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  if (!text(criterion) && !text(missing)) {
    return null;
  }
  return {
    criterion: text(criterion),
    missing: text(missing),
    ...(typeof repeats === 'number' && Number.isInteger(repeats) && repeats > 0 ? { repeats } : {}),
  };
}

/**
 * The review's verdict on the story's acceptance criteria, from its `criteria` block, and the
 * answer without that block (the `findings` block left in it, for `parseReview`). `met` is null
 * when there is no readable block.
 */
export function readCriteriaVerdict(answer: string): { met: boolean | null; unmet: UnmetCriterion[]; rest: string } {
  const block = lastBlock(answer.trim(), 'criteria');
  const verdict = block ? objectIn(block.body) : null;
  if (!block || !verdict || typeof verdict.met !== 'boolean') {
    return { met: null, unmet: [], rest: block?.rest ?? answer.trim() };
  }
  const unmet = Array.isArray(verdict.unmet) ? verdict.unmet.map(unmetCriterion).filter((item): item is UnmetCriterion => item !== null) : [];
  return { met: verdict.met && unmet.length === 0, unmet, rest: block.rest };
}

/** A sentence as it is put in a finding: with a full stop at its end when it has no ending of its own. */
const ended = (text: string) => /[.!?]["')\u201d]?$/.test(text);
const sentence = (text: string) => (ended(text) ? text : `${text}.`);

/** What a finding for an unmet criterion begins with, before the criterion. */
export const UNMET_CRITERION_LEAD = 'This acceptance criterion is not met:';

/**
 * The start of the finding for an unmet criterion that names the criterion, quoted, and nothing
 * else: what an earlier finding for the same criterion begins with too (`markRepeats`).
 */
export const unmetCriterionKey = ({ criterion }: Pick<UnmetCriterion, 'criterion'>) => (criterion ? `${UNMET_CRITERION_LEAD} "${criterion}"` : '');

/**
 * The factory's own high-severity finding for an acceptance criterion the review found unmet,
 * posted with the review's for an address round to take on. It reads the same whatever the review
 * wrote: the criterion, quoted after "This acceptance criterion is not met:", then what is missing
 * after "What is missing:", so that the criterion is never read as something the change does.
 */
export function unmetCriterionFinding(unmet: UnmetCriterion): Finding {
  const said = unmet.criterion ? `${unmetCriterionKey(unmet)}${ended(unmet.criterion) ? '' : '.'}` : `${UNMET_CRITERION_LEAD} the review did not say which.`;
  const missing = unmet.missing ? ` What is missing: ${sentence(unmet.missing)}` : '';
  return { severity: 'high', comment: `${said}${missing}`, ...(unmet.repeats ? { repeats: unmet.repeats } : {}) };
}

/**
 * Why the independent check of a story's plan is refused, with independent checking on (`on`),
 * when it would run on the model that wrote the plan, as models are compared for a review
 * (`modelIdentity`); null when it may run. A plan whose model was not recorded is not a match.
 */
export function planCheckRefusal(model: string, on: boolean, planModel: string | null | undefined): string | null {
  if (!on || !planModel || modelIdentity(planModel) !== modelIdentity(model)) {
    return null;
  }
  return [
    `The independent check of the story's plan was not started: it would run on the model ${model}, which wrote the plan. The factory is set to have work checked by a different model from the one that wrote it (Independent checking is on).`,
    '',
    "The check runs on the model chosen for the Review stage. Choose another model for Review on the Settings screen under Models, or with the admin command, then put `factory:implement` back on the Feature. Or an administrator can switch off \"Independent checking\" for this repo, its project or the whole factory.",
  ].join('\n');
}
