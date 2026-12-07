// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * Runs the live checks in order and keeps the books: what passed, what failed, what was
 * skipped and why, and what each check left behind that has to be cleaned up. It knows
 * nothing about Azure DevOps, Claude or chat; the checks themselves are in the files
 * beside this one. Everything here is plain logic, so it is unit-tested.
 */
import { messageOf } from '../errors.js';

export type Service = 'Azure DevOps' | 'Claude' | 'Slack' | 'Teams';

/** Thrown by a check that cannot run here, for a reason that is not a failure. */
export class Skip extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'Skip';
  }
}

export interface CheckContext {
  /**
   * Registers something to undo once every check has run, whatever happens after this
   * point. Cleanups run last-registered first.
   */
  cleanup(what: string, undo: () => Promise<void>): void;
}

export interface Check {
  /** A short name other checks can depend on. */
  id: string;
  service: Service;
  /** What the check proves, as a sentence without a full stop. */
  title: string;
  /** What it creates in the real service, if anything, for the plan shown before starting. */
  creates?: string;
  /** What it leaves in the real service that cannot be taken back, such as a chat message. */
  leaves?: string;
  /** Checks that must have passed first. If one did not, this one is not attempted. */
  needs?: string[];
  /** Does the check. May return a short note for the report. Throws to fail, or throws `Skip`. */
  run(context: CheckContext): Promise<string | void>;
}

export type Outcome = 'passed' | 'failed' | 'skipped' | 'not attempted';

export interface CheckResult {
  id: string;
  service: Service;
  title: string;
  outcome: Outcome;
  /** A note from a check that passed, or the reason it failed, was skipped or was not attempted. */
  detail: string;
  durationMs: number;
}

export interface RunResult {
  results: CheckResult[];
  /** What was created and could not be removed, with why. Each needs removing by hand. */
  leftovers: { what: string; reason: string }[];
  /** What was created and removed again. */
  cleaned: string[];
}

/**
 * What is wrong with a plan, as sentences; empty when nothing is. Checks run in the order
 * they are listed and a check is attempted only when what it needs has passed, so a `needs`
 * that names a check that is not in the plan, or one that runs later, would hold the check
 * back for good without saying why. Two checks with one name could not be told apart.
 */
export function planProblems(checks: Check[]): string[] {
  const problems: string[] = [];
  const position = new Map<string, number>();
  checks.forEach((check, index) => {
    if (position.has(check.id)) {
      problems.push(`Two checks are called "${check.id}".`);
    } else {
      position.set(check.id, index);
    }
  });
  checks.forEach((check, index) => {
    for (const need of check.needs ?? []) {
      const at = position.get(need);
      if (at === undefined) {
        problems.push(`"${check.id}" needs "${need}", which is not a check in the plan.`);
      } else if (at === index) {
        problems.push(`"${check.id}" needs itself.`);
      } else if (at > index) {
        problems.push(`"${check.id}" needs "${need}", which runs after it.`);
      }
    }
  });
  return problems;
}

/** Thrown by `runChecks` for a plan that `planProblems` finds fault with, before any check runs. */
export class PlanError extends Error {
  constructor(readonly problems: string[]) {
    super(`The plan of checks is not valid:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
    this.name = 'PlanError';
  }
}

export async function runChecks(checks: Check[], options: { log?: (line: string) => void; now?: () => number } = {}): Promise<RunResult> {
  const problems = planProblems(checks);
  if (problems.length > 0) {
    throw new PlanError(problems);
  }
  const log = options.log ?? (() => undefined);
  const now = options.now ?? Date.now;
  const results: CheckResult[] = [];
  const cleanups: { what: string; undo: () => Promise<void> }[] = [];
  const context: CheckContext = { cleanup: (what, undo) => void cleanups.push({ what, undo }) };

  for (const check of checks) {
    const base = { id: check.id, service: check.service, title: check.title };
    const missing = (check.needs ?? []).find((id) => results.find((result) => result.id === id)?.outcome !== 'passed');
    if (missing) {
      results.push({ ...base, outcome: 'not attempted', detail: `it needs "${missing}", which did not pass`, durationMs: 0 });
      log(`  -     ${check.title} (not attempted)`);
      continue;
    }
    const startedAt = now();
    try {
      const note = await check.run(context);
      results.push({ ...base, outcome: 'passed', detail: note ?? '', durationMs: now() - startedAt });
      // What a check found is part of its result: a check may pass by finding there was nothing to check.
      log(`  ok    ${check.title}${note ? `: ${note}` : ''}`);
    } catch (error) {
      const outcome: Outcome = error instanceof Skip ? 'skipped' : 'failed';
      results.push({ ...base, outcome, detail: messageOf(error), durationMs: now() - startedAt });
      log(`  ${outcome === 'skipped' ? 'skip ' : 'FAIL '} ${check.title}: ${messageOf(error)}`);
    }
  }

  const leftovers: RunResult['leftovers'] = [];
  const cleaned: string[] = [];
  for (const { what, undo } of cleanups.reverse()) {
    try {
      await undo();
      cleaned.push(what);
    } catch (error) {
      leftovers.push({ what, reason: messageOf(error) });
    }
  }
  return { results, leftovers, cleaned };
}

/** What will happen, shown before anything is touched. */
export function formatPlan(checks: Check[], spend: string): string {
  const services = [...new Set(checks.map((check) => check.service))];
  const lines = ['These checks use the real services, with the credentials in the local credential store.', ''];
  for (const service of services) {
    const own = checks.filter((check) => check.service === service);
    lines.push(`${service} (${own.length} ${own.length === 1 ? 'check' : 'checks'})`);
    for (const check of own) {
      lines.push(`  - ${check.title}`);
    }
    const created = own.filter((check) => check.creates).map((check) => check.creates!);
    lines.push(created.length > 0 ? `  Creates: ${created.join('; ')}. Each is removed again at the end.` : '  Creates nothing.');
    const left = own.filter((check) => check.leaves).map((check) => check.leaves!);
    lines.push(...(left.length > 0 ? [`  Leaves behind: ${left.join('; ')}.`] : []), '');
  }
  lines.push(`Spend: ${spend}`);
  return lines.join('\n');
}

export function formatReport(run: RunResult): string {
  const count = (outcome: Outcome) => run.results.filter((result) => result.outcome === outcome).length;
  const lines: string[] = [];
  for (const outcome of ['failed', 'not attempted', 'skipped'] as const) {
    const own = run.results.filter((result) => result.outcome === outcome);
    if (own.length > 0) {
      lines.push(`${outcome[0]!.toUpperCase()}${outcome.slice(1)}:`, ...own.map((result) => `  - [${result.service}] ${result.title}: ${result.detail}`), '');
    }
  }
  lines.push(`${count('passed')} passed, ${count('failed')} failed, ${count('skipped')} skipped, ${count('not attempted')} not attempted.`);
  if (run.cleaned.length > 0) {
    lines.push('', 'Removed again:', ...run.cleaned.map((what) => `  - ${what}`));
  }
  lines.push(
    '',
    run.leftovers.length === 0
      ? 'Nothing was left behind.'
      : ['LEFT BEHIND, remove by hand:', ...run.leftovers.map((left) => `  - ${left.what} (${left.reason})`)].join('\n'),
  );
  return lines.join('\n');
}

/** Zero only when nothing failed, nothing was held up by a failure, and nothing was left behind. */
export const exitCodeOf = (run: RunResult) => (run.results.some((result) => result.outcome === 'failed' || result.outcome === 'not attempted') || run.leftovers.length > 0 ? 1 : 0);
