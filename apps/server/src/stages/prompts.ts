// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_BRAND_NAME, type Stage } from '@sigil-factory/shared';
import { DISCOVERY_STAGES } from '../discovery/rules.js';
import type { WorkItemContext } from '../orchestrator/ports.js';
import { defuseBlocks, untrustedBlock } from './blocks.js';
import { featurePlanSection } from './feature-planning.js';
import { featurePullRequestSection } from './feature-pull-request.js';
import { featureRunSection } from './feature-refinement.js';
import { storyBuildSection } from './story-build.js';
import { commentSource } from './feedback.js';
import { asksForIndependentTest } from './independence.js';
import { asksForFixConflicts } from './merge.js';
import { parentSection } from './parent-section.js';
import { relatedSections } from './related-section.js';
import { referenceSection, type ReferenceManifest } from './reference-files.js';
import { asksForSafetyImpact } from './safety-impact.js';
import { asksForWarmCache } from './warm-start.js';

/** Folder holding one Markdown prompt per stage: `apps/server/prompts`, next to `src` and `dist`. */
export const PROMPTS_FOLDER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../prompts');

export interface StagePrompt {
  stage: Stage;
  /** Identifies the exact prompt text a job ran with; changes whenever the file changes. */
  version: string;
  /** The stage's standing instructions, given to the agent as part of its system prompt. */
  instructions: string;
}

/** Reads a stage's prompt from the repository. Returns null if the stage has no prompt yet. */
export function loadStagePrompt(stage: Stage, folder: string = PROMPTS_FOLDER): StagePrompt | null {
  let raw: string;
  try {
    raw = fs.readFileSync(path.join(folder, `${stage}.md`), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw error;
  }
  // Line endings differ between checkouts; the version must not.
  const instructions = raw.replace(/\r\n/g, '\n').trim();
  return { stage, version: createHash('sha256').update(instructions).digest('hex').slice(0, 12), instructions };
}

/**
 * Reads the factory's safety impact instructions for a stage, `safety-impact-<stage>.md` beside
 * the stage prompts, which a safety-critical repo's plans and reviews are given
 * (`withSafetyImpact` in `safety-impact.ts`). Null for a stage that is not asked for the section.
 * The file of a stage that is must be there: a missing one is an error, not a silent omission.
 */
export function loadSafetyImpact(stage: Stage, folder: string = PROMPTS_FOLDER): string | null {
  if (!asksForSafetyImpact(stage)) {
    return null;
  }
  return fs.readFileSync(path.join(folder, `safety-impact-${stage}.md`), 'utf8').replace(/\r\n/g, '\n').trim();
}

/**
 * Reads the factory's instructions for writing tests from the requirement first,
 * `independent-test.md` beside the stage prompts, which the test stage is given with
 * independent checking on (`withIndependentTest` in `independence.ts`). Null for any other
 * stage. The file must be there: a missing one is an error, not a silent omission.
 */
export function loadIndependentTest(stage: Stage, folder: string = PROMPTS_FOLDER): string | null {
  if (!asksForIndependentTest(stage)) {
    return null;
  }
  return fs.readFileSync(path.join(folder, 'independent-test.md'), 'utf8').replace(/\r\n/g, '\n').trim();
}

/**
 * Reads the factory's instructions for resolving merge conflicts, `fix-conflicts.md` beside the
 * stage prompts, which a fix job is given when its merge of the target branch stopped on
 * conflicts (`withFixConflicts` in `merge.ts`). Null for any other stage. The file must be
 * there: a missing one is an error, not a silent omission.
 */
export function loadFixConflicts(stage: Stage, folder: string = PROMPTS_FOLDER): string | null {
  if (!asksForFixConflicts(stage)) {
    return null;
  }
  return fs.readFileSync(path.join(folder, 'fix-conflicts.md'), 'utf8').replace(/\r\n/g, '\n').trim();
}

/**
 * Reads the factory's instructions for a job with a warm cache, `warm-cache.md` beside the stage
 * prompts, which implement, fix, address and test are given when the job was given its repo's
 * cache (`withWarmCache` in `warm-start.ts`): what to do when it needs a dependency the cache
 * lacks. Null for any other stage. The file must be there: a missing one is an error, not a
 * silent omission.
 */
export function loadWarmCache(stage: Stage, folder: string = PROMPTS_FOLDER): string | null {
  if (!asksForWarmCache(stage)) {
    return null;
  }
  return fs.readFileSync(path.join(folder, 'warm-cache.md'), 'utf8').replace(/\r\n/g, '\n').trim();
}

/**
 * Reads the factory's instructions for the discovery tools, `discovery.md` beside the stage
 * prompts, which plan, implement and review are given when the job has the tools
 * (`withDiscovery` in `discovery/rules.ts`), and for a plan `discovery-sources.md` after it, on
 * how to end with its sources. Null for any other stage. The files must be there: a missing one is
 * an error, not a silent omission.
 */
export function loadDiscovery(stage: Stage, folder: string = PROMPTS_FOLDER): string | null {
  if (!DISCOVERY_STAGES.includes(stage)) {
    return null;
  }
  const read = (file: string) => fs.readFileSync(path.join(folder, file), 'utf8').replace(/\r\n/g, '\n').trim();
  // A plan is told how to end with its sources (story 898), which implement and review are given copies of.
  return stage === 'plan' ? `${read('discovery.md')}\n\n${read('discovery-sources.md')}` : read('discovery.md');
}

/**
 * Reads the review's instructions for checking the documents a change writes against the plan's
 * sources, `review-sources.md` beside the stage prompts, which a review is given when that check
 * runs (`withSourceCheck` in `discovery/source-check.ts`, story 899). The file must be there: a
 * missing one is an error, not a silent omission.
 */
export function loadSourceCheck(folder: string = PROMPTS_FOLDER): string {
  return fs.readFileSync(path.join(folder, 'review-sources.md'), 'utf8').replace(/\r\n/g, '\n').trim();
}

/**
 * Reads the prompt of the refine job a Feature run gives the Feature itself,
 * `refine-feature.md` beside the stage prompts: it checks how the Feature is broken down into
 * stories, where the refine stage's own prompt refines one work item. Its version is its own.
 * The file must be there: a missing one is an error, not a silent omission.
 */
export function loadFeatureRefine(folder: string = PROMPTS_FOLDER): StagePrompt {
  const instructions = fs.readFileSync(path.join(folder, 'refine-feature.md'), 'utf8').replace(/\r\n/g, '\n').trim();
  return { stage: 'refine', version: createHash('sha256').update(instructions).digest('hex').slice(0, 12), instructions };
}

/**
 * Reads the prompt of the plan job a Feature run gives the Feature, `plan-feature.md` beside
 * the stage prompts: the Feature's design, risks and Build order, where the plan stage's own
 * prompt plans one work item. Its version is its own. The file must be there: a missing one is
 * an error, not a silent omission.
 */
export function loadFeaturePlan(folder: string = PROMPTS_FOLDER): StagePrompt {
  const instructions = fs.readFileSync(path.join(folder, 'plan-feature.md'), 'utf8').replace(/\r\n/g, '\n').trim();
  return { stage: 'plan', version: createHash('sha256').update(instructions).digest('hex').slice(0, 12), instructions };
}

/**
 * Reads what a story's refine job is told beyond the refine stage's prompt when it is part of
 * a Feature run, `refine-feature-story.md` beside the stage prompts: to keep to its own story,
 * and to give the text it proposes in a form the factory can write (`storyRefinement` in
 * `feature-refinement.ts`). The file must be there: a missing one is an error, not a silent
 * omission.
 */
export function loadFeatureStory(folder: string = PROMPTS_FOLDER): string {
  return fs.readFileSync(path.join(folder, 'refine-feature-story.md'), 'utf8').replace(/\r\n/g, '\n').trim();
}

/**
 * Reads the prompt of the independent check of a story's plan in implement on a Feature,
 * `check-story-plan.md` beside the stage prompts: it decides whether implement may build the
 * story from the plan another agent wrote. Its version is its own, under the plan stage, whose
 * jobs the check is. The file must be there: a missing one is an error, not a silent omission.
 */
export function loadStoryPlanCheck(folder: string = PROMPTS_FOLDER): StagePrompt {
  const instructions = fs.readFileSync(path.join(folder, 'check-story-plan.md'), 'utf8').replace(/\r\n/g, '\n').trim();
  return { stage: 'plan', version: createHash('sha256').update(instructions).digest('hex').slice(0, 12), instructions };
}

/**
 * Reads what a story's plan or review job is told beyond its stage's prompt in implement on a
 * Feature, `plan-feature-story.md` or `review-feature-story.md` beside the stage prompts. The
 * file must be there: a missing one is an error, not a silent omission.
 */
export function loadFeatureStoryStep(step: 'plan' | 'review', folder: string = PROMPTS_FOLDER): string {
  return fs.readFileSync(path.join(folder, `${step}-feature-story.md`), 'utf8').replace(/\r\n/g, '\n').trim();
}

/**
 * Reads what the review of a whole Feature is told beyond the review stage's prompt,
 * `review-feature.md` beside the stage prompts: the pull request is the Feature's, from its
 * Feature branch into the default branch, and the review judges the stories together, the
 * Feature's goal, and which of the lower-severity findings its stories' reviews left still
 * matter. The file must be there: a missing one is an error, not a silent omission.
 */
export function loadFeatureReview(folder: string = PROMPTS_FOLDER): string {
  return fs.readFileSync(path.join(folder, 'review-feature.md'), 'utf8').replace(/\r\n/g, '\n').trim();
}

/**
 * The task message for one job: the work item, wrapped in `<work_item>` tags so the
 * agent can tell tracker content, which is untrusted, from its instructions. A comment the
 * factory posted itself is headed as the factory's own, under `name`, what the deployment
 * calls the factory, and not by the person whose token posted it: see `commentSource`.
 */
export function renderTask(stage: Stage, context: WorkItemContext, name: string = DEFAULT_BRAND_NAME, references: ReferenceManifest | null = null, sources: string | null = null): string {
  const { workItem } = context;
  const related = relatedSections(context);
  // A Bug's own fields are shown only when it has them, so a User Story's task reads as it always has.
  const header = [
    `Title: ${workItem.title}`,
    `Type: ${workItem.type}`,
    `State: ${context.state}`,
    context.severity ? `Severity: ${context.severity}` : null,
    context.priority !== null ? `Priority: ${context.priority}` : null,
    `Tags: ${workItem.tags.join(', ') || '(none)'}`,
  ];
  const sections = [
    header.filter((line): line is string => line !== null).join('\n'),
    section('Description', context.description),
    section('Acceptance criteria', context.acceptanceCriteria),
    context.reproSteps ? section('Repro steps', context.reproSteps) : null,
    context.systemInfo ? section('System info', context.systemInfo) : null,
    context.parent ? parentSection(context.parent) : null,
    // For a job of a Feature run: the Feature's stories (to build, for its plan). Inside the block: their titles and texts are people's.
    context.featureRun
      ? context.featureRun.role === 'plan'
        ? featurePlanSection(context.featureRun)
        : context.featureRun.role === 'implement'
          ? storyBuildSection(context.featureRun)
          : context.featureRun.role === 'pull-request'
            ? featurePullRequestSection(context.featureRun)
            : featureRunSection(context.featureRun)
      : null,
    related.requirements,
    related.related,
    // Inside the block: the files' names and the pages' paths are other people's text too.
    references ? referenceSection(references) : null,
    // The plan's sources copied for implement and review (story 898): their repos' names and paths are other people's text too.
    sources,
    section('Linked work items', related.links),
    section(
      context.totalComments > context.comments.length
        ? `Comments (the ${context.comments.length} most recent of ${context.totalComments}, oldest first)`
        : 'Comments (oldest first)',
      context.comments.map((comment) => `### ${commentSource(comment, name)}, ${comment.createdAt}\n${comment.text}`).join('\n\n'),
    ),
  ].filter((part): part is string => part !== null);

  // The project's name is an administrator's, but defused all the same: nothing untrusted sits outside a block either.
  return [`Work item ${workItem.id} in the project "${defuseBlocks(workItem.project)}" is ready for the ${stage} stage.`, '', untrustedBlock('work_item', sections.join('\n\n'))].join('\n');
}

const section = (heading: string, body: string) => `## ${heading}\n${body.trim() || '(none)'}`;
