// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { findWorkItemRepo } from '../orchestrator/repo-reference.js';
import { templateFields } from '../skill/skill-check.js';

/**
 * The reference Feature of the live check of a Feature run: a small Feature for Contoso Web
 * with three stories and one bug, written with the work item skill's templates
 * (`skills/sigil-factory-work-items/templates`) as Markdown files in `reference-feature/`. Each
 * first-level heading of a file is a field of the work item, as in the template it was written
 * from. The live check files them (`azure-devops/feature-run.ts`), and a person can file them by
 * hand from the same files to try a whole run (docs/live-checks.md).
 *
 * Nothing here reads a file: `main.ts` gives the files' text, and this module reads it and says
 * what is wrong with it.
 */

/** The files, in `reference-feature/` beside this module. A story is `story-{n}.md`, numbered as the Feature lists it. */
export const REFERENCE_FEATURE_FOLDER = 'reference-feature';
export const FEATURE_FILE = 'feature.md';
export const BUG_FILE = 'bug-1.md';
export const storyFile = (position: number) => `story-${position}.md`;

/** A work item as filed: its fields as Markdown, trimmed. */
export interface ReferenceItem {
  file: string;
  title: string;
  /** The Description; empty for a bug, whose text is in its Repro Steps. */
  description: string;
  acceptanceCriteria: string;
}

export interface ReferenceStory extends ReferenceItem {
  /** Its place in the Feature's list of stories, from 1. */
  position: number;
  /** The places of the stories it needs built first: each is filed as a Predecessor link to it. */
  needs: number[];
}

export interface ReferenceBug extends ReferenceItem {
  reproSteps: string;
  systemInfo: string;
  severity: string;
}

export interface ReferenceFeature {
  feature: ReferenceItem;
  stories: ReferenceStory[];
  bug: ReferenceBug;
}

/** One line of the Feature's list of stories: `1. {title}. Needs: {numbers, or "nothing"}`. */
const STORY_LINE = /^(\d+)\.\s+(.+?)\.\s+Needs:\s*(.+?)\s*$/;

const field = (fields: Record<string, string>, name: string) => (fields[name] ?? '').trim();

/**
 * The reference Feature from its files' text, by file name, or what is wrong with them: a file
 * or a field missing, a list of stories that cannot be read, a story that needs one that is not
 * listed or comes after it, a title that differs from the Feature's list, a repo named where the
 * factory does not read it (a story in its Description, the bug in its Repro Steps, the Feature
 * nowhere), a placeholder left in braces, or text in angle brackets, which Azure DevOps drops.
 */
export function readReferenceFeature(files: Readonly<Record<string, string>>): { feature: ReferenceFeature } | { problems: string[] } {
  const problems: string[] = [];
  const read = (file: string): Record<string, string> | null => {
    const text = files[file];
    if (text === undefined) {
      problems.push(`${file} is missing.`);
      return null;
    }
    const placeholder = /\{[^{}\n]*\}/.exec(text);
    if (placeholder) {
      problems.push(`${file} still has the placeholder ${placeholder[0]}: fill it in.`);
    }
    const angled = /<[A-Za-z][^<>\n]*>/.exec(text);
    if (angled) {
      problems.push(`${file} has \`${angled[0]}\`: Azure DevOps drops text in angle brackets from a work item's fields.`);
    }
    const fields = templateFields(text.replace(/\r\n/g, '\n'));
    for (const name of ['Title', ...(file === BUG_FILE ? ['Repro Steps'] : ['Description']), 'Acceptance Criteria']) {
      if (!field(fields, name)) {
        problems.push(`${file} has no ${name}.`);
      }
    }
    return fields;
  };

  const featureFields = read(FEATURE_FILE);
  const listed: { position: number; title: string; needs: number[] }[] = [];
  if (featureFields) {
    if (findWorkItemRepo({ description: field(featureFields, 'Description') })) {
      problems.push(`${FEATURE_FILE} names a repo: a Feature run reads the repo from the Feature's stories, not from the Feature.`);
    }
    for (const line of field(featureFields, 'Stories').split('\n').filter((each) => /^\d+\./.test(each))) {
      const match = STORY_LINE.exec(line);
      if (!match) {
        problems.push(`${FEATURE_FILE}: "${line}" is not "1. Title. Needs: nothing" or "2. Title. Needs: 1".`);
        continue;
      }
      const position = Number(match[1]);
      const needs = match[3]!.toLowerCase() === 'nothing' ? [] : match[3]!.split(/\s*,\s*/).map(Number);
      if (position !== listed.length + 1) {
        problems.push(`${FEATURE_FILE}: story ${position} is listed where story ${listed.length + 1} should be.`);
      }
      for (const need of needs) {
        if (!Number.isInteger(need) || need < 1 || need >= position) {
          problems.push(`${FEATURE_FILE}: story ${position} needs "${need}", which is not a story listed before it.`);
        }
      }
      listed.push({ position, title: match[2]!, needs });
    }
    if (listed.length === 0) {
      problems.push(`${FEATURE_FILE} lists no story under "Stories".`);
    }
  }

  const stories: ReferenceStory[] = [];
  for (const entry of listed) {
    const file = storyFile(entry.position);
    const fields = read(file);
    if (!fields) {
      continue;
    }
    const story: ReferenceStory = { file, title: field(fields, 'Title'), description: field(fields, 'Description'), acceptanceCriteria: field(fields, 'Acceptance Criteria'), position: entry.position, needs: entry.needs };
    if (story.title !== entry.title) {
      problems.push(`${file} is titled "${story.title}", and ${FEATURE_FILE} lists it as "${entry.title}".`);
    }
    if (findWorkItemRepo({ description: story.description })?.field !== 'description') {
      problems.push(`${file} names no repo in its Description, where the factory reads a story's: a line such as "Repo: Contoso Web".`);
    }
    stories.push(story);
  }

  const bugFields = read(BUG_FILE);
  const bug: ReferenceBug | null = bugFields
    ? {
        file: BUG_FILE,
        title: field(bugFields, 'Title'),
        description: '',
        acceptanceCriteria: field(bugFields, 'Acceptance Criteria'),
        reproSteps: field(bugFields, 'Repro Steps'),
        systemInfo: field(bugFields, 'System Info'),
        severity: field(bugFields, 'Severity'),
      }
    : null;
  if (bug && findWorkItemRepo({ description: '', reproSteps: bug.reproSteps }) === null) {
    problems.push(`${BUG_FILE} names no repo in its Repro Steps, where the factory reads a bug's.`);
  }
  if (problems.length > 0 || !featureFields || !bug) {
    return { problems };
  }
  return {
    feature: {
      feature: { file: FEATURE_FILE, title: field(featureFields, 'Title'), description: field(featureFields, 'Description'), acceptanceCriteria: field(featureFields, 'Acceptance Criteria') },
      stories,
      bug,
    },
  };
}

/** The repo every work item of the reference Feature names, as the factory reads it: the stories' Description, the bug's Repro Steps. */
export function namedRepo(reference: ReferenceFeature): string | null {
  const names = [...reference.stories.map((story) => findWorkItemRepo({ description: story.description })?.name ?? null), findWorkItemRepo({ description: '', reproSteps: reference.bug.reproSteps })?.name ?? null];
  return names.every((name) => name !== null && name.toLowerCase() === names[0]!.toLowerCase()) ? names[0]! : null;
}

/** The reference Feature for another repo than the one its files name: each `Repo:` line names `repo` instead. */
export function forRepo(reference: ReferenceFeature, repo: string): ReferenceFeature {
  const rename = (text: string) => text.replace(/^Repo:[^\n]*$/gm, `Repo: ${repo}`);
  return {
    feature: reference.feature,
    stories: reference.stories.map((story) => ({ ...story, description: rename(story.description) })),
    bug: { ...reference.bug, reproSteps: rename(reference.bug.reproSteps) },
  };
}

/** A title as the live check files it: with the run's mark after it, so that two runs never mix. */
export const filedTitle = (title: string, runId: string) => `${title} (live check ${runId})`;
