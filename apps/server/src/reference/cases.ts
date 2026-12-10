// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { STAGES, type ReferenceWorkItemKind, type Stage } from '@sigil-factory/shared';
import { TRIGGER_TAGS, AUTO_TAG } from '../orchestrator/tags.js';

/**
 * The reference suite, as data: a few work items with known good outcomes, written against
 * the fixture that ships with the factory (`apps/server/reference/fixture`). Each case says
 * the work item it is about, the tags that start it, and the structural checks its outcome
 * must pass. Nothing an agent writes is compared word for word: a check asks whether a stage
 * succeeded, whether a pull request was opened, whether verification passed, which files the
 * change touched, and whether the comment posted has the sections its prompt asks for.
 *
 * Between them the cases run every stage that can be started without a person's judgement.
 * `NOT_COVERED` names the rest, with why; `casesProblems` holds the two lists to that.
 */

/** The fixture's version, which its `.sigil-reference` file holds. Raise it with every change to the fixture. */
export const FIXTURE_VERSION = '1';

/** What the fixture's marker file is called, and what its one line says. */
export const FIXTURE_MARKER = '.sigil-reference';
export const fixtureMarkerText = (version: string) => `sigil-factory-reference-fixture ${version}\n`;

/** The commands the fixture is set up and verified with, which the suite sets on its repo. */
export const FIXTURE_SETUP_COMMANDS: readonly string[] = ['npm ci'];
export const FIXTURE_VERIFY_COMMANDS: readonly string[] = ['npm test'];

/**
 * The kind of work item a case is about. A requirement is whatever the project's process
 * calls one (a User Story, a Product Backlog Item, a Requirement or an Issue); a bug is a Bug,
 * which not every process has.
 */
export type WorkItemKind = ReferenceWorkItemKind;

/** A work item a case creates. Every field is plain text; the description names the repo, as people's do. */
export interface CaseWorkItem {
  kind: WorkItemKind;
  title: string;
  description: string;
  /** A Bug's Repro Steps. */
  reproSteps?: string;
}

/**
 * One step of a case: what the suite does to the work item, as a person would, and the
 * stages it then waits for. `comment` is a review comment posted on the work item's pull
 * request first, as a reviewer posts one.
 */
export interface CaseStep {
  addTags: string[];
  comment?: string;
  /** The stages whose jobs must finish before the step is done, in the order they run. */
  stages: Stage[];
}

/** A structural check of one stage's outcome. */
export type Check =
  /** The stage's job succeeded. */
  | { kind: 'succeeded' }
  /** The job recorded the pull request it opened or worked on. */
  | { kind: 'pull-request' }
  /** The job's comment says the repo's verification commands passed before anything was pushed. */
  | { kind: 'verified' }
  /** The commits the step pushed touch each of these files. */
  | { kind: 'touches'; files: string[] }
  /** The commits the step pushed touch at least one file matching this pattern (`*` is any run of characters but `/`). */
  | { kind: 'touches-matching'; pattern: string }
  /**
   * The test stage either added tests (a file matching `pattern`, with verification passing
   * before the push) or said, in the factory's own words, that the change was already covered.
   * Both are what the test stage is for: seen live on 26 November 2026, when implement had
   * already written a test for each acceptance criterion and the test stage rightly added none.
   */
  | { kind: 'tests-added-or-covered'; pattern: string }
  /**
   * The comment the job posted has each of these sections, as a heading or in bold, and its
   * `lead` section (a summary the prompt opens with), if given, as a heading or as the opening
   * text before the others.
   */
  | {
      kind: 'sections';
      names: string[];
      lead?: string;
      /** `answer`: judged on the agent's own report, for a stage whose comment carries only part of it. The comment (or the plan) otherwise. */
      in?: 'answer';
    };

export interface ReferenceCase {
  /** A short name, used in the report and by later cases. */
  id: string;
  /** What the case shows, as a sentence without a full stop. */
  title: string;
  /** The work item the case creates, or the earlier case whose work item it carries on with. */
  workItem: CaseWorkItem | { from: string };
  steps: CaseStep[];
  /** The checks of each stage the case runs. */
  checks: Partial<Record<Stage, Check[]>>;
}

/** Whether judging a check needs the files the step changed, which the suite then reads from git. */
export const readsChangedFiles = (check: Check): boolean => check.kind === 'touches' || check.kind === 'touches-matching' || check.kind === 'tests-added-or-covered';

const succeeded: Check = { kind: 'succeeded' };
const sections = (...names: string[]): Check => ({ kind: 'sections', names });
/** Sections after a summary the prompt asks for first, which may be the answer's opening text without its heading. */
const summaryThen = (...names: string[]): Check => ({ kind: 'sections', lead: 'Summary', names });
/** The same, in the agent's own report: implement's comment carries its summary, and the pull request the rest. */
const reportedSummaryThen = (...names: string[]): Check => ({ kind: 'sections', lead: 'Summary', names, in: 'answer' });

const tagsFor = (stage: Stage, auto = false) => [TRIGGER_TAGS[stage], ...(auto ? [AUTO_TAG] : [])];

/** The suite, in the order it runs. A case that carries on with another's work item comes after it. */
export const REFERENCE_CASES: readonly ReferenceCase[] = [
  {
    id: 'chain',
    title: 'A story is refined, planned, implemented with a pull request, and reviewed, chained by factory:auto',
    workItem: {
      kind: 'requirement',
      title: 'Count the tasks still to do',
      description: [
        'A TaskList (lib/tasks.js) can list its tasks, but nothing says how many are still to do.',
        'Add a method remaining() to TaskList that returns how many tasks are not done, with tests in lib/tasks.test.js.',
      ].join('\n'),
    },
    steps: [{ addTags: tagsFor('refine', true), stages: ['refine', 'plan', 'implement', 'review'] }],
    checks: {
      // The story has no acceptance criteria, so refine proposes them whole; its description may stand as it is.
      refine: [succeeded, sections('Proposed acceptance criteria')],
      plan: [succeeded, summaryThen('Changes')],
      implement: [succeeded, { kind: 'pull-request' }, { kind: 'verified' }, { kind: 'touches', files: ['lib/tasks.js', 'lib/tasks.test.js'] }, reportedSummaryThen('Changes', 'Verification')],
      // review.md asks for the verdict as its opening sentences, not under a heading (bug 755).
      review: [succeeded, { kind: 'pull-request' }, { kind: 'sections', lead: 'Verdict', names: [] }],
    },
  },
  {
    id: 'tests',
    title: "Tests are added on the story's pull request",
    workItem: { from: 'chain' },
    steps: [{ addTags: tagsFor('test'), stages: ['test'] }],
    checks: {
      test: [succeeded, { kind: 'pull-request' }, { kind: 'tests-added-or-covered', pattern: 'lib/*.test.js' }, summaryThen('Tests added', 'Verification')],
    },
  },
  {
    id: 'address',
    title: "A reviewer's comment on the pull request is addressed",
    workItem: { from: 'chain' },
    steps: [
      {
        comment: 'Please add a one-line comment above remaining() in lib/tasks.js that says what it counts.',
        addTags: tagsFor('address'),
        stages: ['address'],
      },
    ],
    checks: {
      address: [succeeded, { kind: 'pull-request' }, sections('Thread')],
    },
  },
  {
    id: 'release-notes',
    title: 'Release notes are written for the change',
    workItem: { from: 'chain' },
    steps: [{ addTags: tagsFor('release-notes'), stages: ['release-notes'] }],
    checks: {
      'release-notes': [succeeded, summaryThen('What changed for users')],
    },
  },
  {
    id: 'triage',
    title: 'A bug report is triaged',
    workItem: {
      kind: 'bug',
      title: 'truncate() returns more characters than it was asked for',
      description: 'truncate() in lib/text.js is meant to cut text to at most max characters, but a cut title is one character too long.',
      reproSteps: [
        '1. Call truncate("Write the release notes", 10).',
        '2. Count the characters of the answer.',
        'Expected: at most 10. Actual: 11, the ten characters and the ellipsis.',
      ].join('\n'),
    },
    steps: [{ addTags: tagsFor('triage'), stages: ['triage'] }],
    checks: {
      triage: [succeeded, sections('Verdict', 'Likely cause')],
    },
  },
];

/** The stages no case runs, and why: each needs something the suite cannot honestly set up. */
export const NOT_COVERED: readonly { stage: Stage; reason: string }[] = [
  {
    stage: 'fix',
    reason:
      "it starts from a failed pipeline run of the pull request. The fixture's repo has no pipeline, and the suite could only make one fail by pushing a broken change itself, which would test the suite's change and not the factory's",
  },
];

/** The stages a case runs, in the order of its steps. */
export const caseStages = (each: ReferenceCase): Stage[] => each.steps.flatMap((step) => step.stages);

/** The work item a case acts on: its own, or the one of the case it carries on from, followed back. */
export function rootCase(cases: readonly ReferenceCase[], each: ReferenceCase): ReferenceCase {
  let current = each;
  const seen = new Set<string>();
  while ('from' in current.workItem && !seen.has(current.id)) {
    seen.add(current.id);
    const from = current.workItem.from;
    const found = cases.find((other) => other.id === from);
    if (!found) {
      return current;
    }
    current = found;
  }
  return current;
}

/**
 * What is wrong with the cases, as sentences; empty when nothing is. Every stage is run by a
 * case or listed as not covered, and not both; a stage has checks only in a case that runs
 * it, and each stage it runs has at least the check that it succeeded; a case carries on only
 * from one listed before it; and every tag a step adds is a trigger tag or `factory:auto`.
 */
export function casesProblems(cases: readonly ReferenceCase[], notCovered: readonly { stage: Stage; reason: string }[]): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  const known = new Set<string>([...Object.values(TRIGGER_TAGS), AUTO_TAG]);
  for (const each of cases) {
    if (ids.has(each.id)) {
      problems.push(`Two cases are called "${each.id}".`);
    }
    if ('from' in each.workItem && !ids.has(each.workItem.from)) {
      problems.push(`"${each.id}" carries on from "${each.workItem.from}", which is not a case before it.`);
    }
    ids.add(each.id);
    if (each.steps.length === 0) {
      problems.push(`"${each.id}" has no steps.`);
    }
    for (const step of each.steps) {
      if (step.addTags.length === 0 || step.stages.length === 0) {
        problems.push(`A step of "${each.id}" adds no tag or waits for no stage.`);
      }
      for (const tag of step.addTags.filter((tag) => !known.has(tag))) {
        problems.push(`A step of "${each.id}" adds "${tag}", which is not a tag the factory reads.`);
      }
    }
    const stages = caseStages(each);
    for (const stage of stages) {
      if (!(each.checks[stage] ?? []).some((check) => check.kind === 'succeeded')) {
        problems.push(`"${each.id}" does not check that ${stage} succeeded.`);
      }
    }
    for (const stage of Object.keys(each.checks) as Stage[]) {
      if (!stages.includes(stage)) {
        problems.push(`"${each.id}" checks ${stage}, which it does not run.`);
      }
    }
  }
  const run = cases.flatMap(caseStages);
  for (const stage of STAGES) {
    const left = notCovered.some((entry) => entry.stage === stage);
    if (run.includes(stage) && left) {
      problems.push(`${stage} is run by a case and also listed as not covered.`);
    } else if (!run.includes(stage) && !left) {
      problems.push(`No case runs ${stage}, and it is not listed as not covered.`);
    }
  }
  return problems;
}
