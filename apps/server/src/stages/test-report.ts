// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { literalText } from './feedback.js';
import { link, withCredit } from './wording.js';

/**
 * The test stage's answer, with no I/O: how its agent says the run ended, and what the work
 * item and the pull request are told about it.
 */

/**
 * How the agent of the test stage says its run ended, in the last block of its answer:
 * - `added`: it added or extended tests, and they pass.
 * - `covered`: the change is already covered, so it added nothing.
 * - `blocked`: tests that pass could not be written without changing the code under test,
 *   because that code has a bug or cannot be tested as it is.
 */
export type TestOutcome = 'added' | 'covered' | 'blocked';
const TEST_OUTCOMES: readonly string[] = ['added', 'covered', 'blocked'];
/** A fenced block labelled `outcome` that ends the answer. */
const OUTCOME_BLOCK = /```outcome[ \t]*\r?\n([\s\S]*?)```\s*$/;

/**
 * Splits the test stage's answer into the report people read and the outcome the agent
 * declared. The outcome is null when the block is missing or holds another word; the run
 * is then judged by what it changed, like any other that changes code.
 */
export function parseTestReport(text: string): { report: string; outcome: TestOutcome | null } {
  const trimmed = text.trim();
  const match = OUTCOME_BLOCK.exec(trimmed);
  if (!match) {
    return { report: trimmed, outcome: null };
  }
  const word = match[1]!.trim().toLowerCase();
  // An answer that is only the block is kept whole, so the comment is never empty.
  const report = trimmed.slice(0, match.index).trim() || trimmed;
  return { report, outcome: TEST_OUTCOMES.includes(word) ? (word as TestOutcome) : null };
}

/**
 * Why a test job that could not write passing tests failed. The stage never changes the
 * code under test to make a test pass, and never pushes a failing test: a bug it finds is
 * reported for a person to fix.
 */
export const testBlockedError = (answer: string) =>
  `The agent could not add tests that pass without changing the code under test, so nothing was pushed. It may have found a bug. Its report:\n\n${answer}`;

export const noTestsAddedError = (answer: string) =>
  `The agent finished without adding any tests, and did not say that the change is already covered. Its report:\n\n${answer}`;

/** Why a test job added no tests and still succeeded; the reference suite reads it in the comment. */
export const ALREADY_COVERED = 'the agent found its change already covered by the tests that are there.';

export const alreadyCoveredLead = (pullRequest: { id: number; url: string }) => `No tests were added to pull request ${link(pullRequest)}: ${ALREADY_COVERED}`;

/** The agent's account of the tests it added, as posted on the pull request, with the line naming the models (`modelsLine`) before the stage's own line. */
export const testsReply = (answer: string, name: string, credit: string | null = null) => `${withCredit(answer, credit)}\n\n_${literalText(name)}, test stage._`;
