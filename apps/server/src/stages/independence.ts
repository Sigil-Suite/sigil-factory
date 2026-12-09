// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { CHECKING_STAGES, modelIdentity, type Stage } from '@sigil-factory/shared';
import type { StagePrompt } from './prompts.js';
import { withFactorySection } from './prompt-sections.js';

/**
 * Independent checking (`independentChecking` in the settings), with no I/O: who wrote the
 * change on a work item's pull request, by the factory's own records of its jobs; whether a
 * review or a test job would check it on a model that wrote it, and why it is then refused;
 * the line each comment carries naming the models; and the test stage's added instructions.
 */

/** What the factory's records hold of one job on the work item, in the repo, for finding who wrote its change. */
export interface JobOnRecord {
  id: string;
  stage: string;
  status: string;
  /** The model the job reported it ran on, from the agent's first message; null for a job that never said, such as one from before models were recorded. */
  model: string | null;
  /** The pull request the job opened or updated; null for one that did neither. */
  pullRequestId: number | null;
  /** Whether the factory's records hold a push by the job: its record of pushes, or the audit log. */
  pushRecorded: boolean;
  /**
   * False for a job that ran no agent: a fix that only merged the target branch in, cleanly,
   * and pushed the merge. It wrote nothing of its own, so it is nobody's change. Taken as true
   * when left out.
   */
  agentRan?: boolean;
  /** The commit the job checked out when it started; null or left out when none is on record. */
  repoCommit?: string | null;
}

/** A job that wrote code on the pull request, with the model it ran on, or null when none was recorded. */
export interface Writer {
  jobId: string;
  stage: Stage;
  model: string | null;
}

/** Who wrote the change on the work item's pull request. */
export interface ChangeAuthors {
  /** The pull request: the last one a job on record opened or updated for the work item. Null when none did. */
  pullRequestId: number | null;
  /** The implement, fix and address jobs that pushed code to it. */
  writers: Writer[];
  /** The test jobs that pushed tests to it. */
  testers: Writer[];
}

export const NO_AUTHORS: ChangeAuthors = { pullRequestId: null, writers: [], testers: [] };

/** The reason a job is refused with when it would check a change on a model that wrote it. */
export const MODEL_NOT_INDEPENDENT = 'model_not_independent';

/** The stages that write the change itself. */
const WRITING_STAGES: readonly Stage[] = ['implement', 'fix', 'address'];
/**
 * The stages whose success means that they pushed: implement and fix fail when the agent
 * changed nothing. An address job may succeed by answering the comments, and a test job by
 * finding the change covered, so those count only with a push on record.
 */
const PUSHED_WHEN_SUCCEEDED: readonly Stage[] = ['implement', 'fix'];

/** Whether a job on record pushed to its pull request: an implement or a fix job that succeeded always did, any other one when a push by it is on record. */
export const pushedChange = (job: JobOnRecord): boolean => job.status === 'succeeded' && (PUSHED_WHEN_SUCCEEDED.includes(job.stage as Stage) || job.pushRecorded);

/** Whether a stage checks a change, and so is refused on a model that wrote it (`CHECKING_STAGES` in the shared package). */
export const checksTheChange = (stage: Stage) => CHECKING_STAGES.includes(stage);

/**
 * Who wrote the change, from the jobs on record for the work item in the repo, oldest first,
 * leaving out the job that is asking. The pull request is the last one a job opened or
 * updated. A job wrote code on it when it succeeded with that pull request and pushed: an
 * implement or a fix job that succeeded always did, and an address or a test job did when a
 * push by it is on record. A job that failed counts for nothing, whatever it did, and so does
 * one that ran no agent (a fix that pushed a clean merge of the target branch).
 */
export function changeAuthors(jobs: readonly JobOnRecord[], exceptJobId: string): ChangeAuthors {
  const others = jobs.filter((job) => job.id !== exceptJobId);
  const pullRequestId = others.findLast((job) => job.pullRequestId !== null)?.pullRequestId ?? null;
  if (pullRequestId === null) {
    return NO_AUTHORS;
  }
  const pushedTo = (job: JobOnRecord): job is JobOnRecord & { stage: Stage } =>
    job.status === 'succeeded' && job.pullRequestId === pullRequestId && job.agentRan !== false && (PUSHED_WHEN_SUCCEEDED.includes(job.stage as Stage) || job.pushRecorded);
  const of = (stages: readonly Stage[]) =>
    others.filter((job) => stages.includes(job.stage as Stage) && pushedTo(job)).map((job): Writer => ({ jobId: job.id, stage: job.stage as Stage, model: job.model }));
  return { pullRequestId, writers: of(WRITING_STAGES), testers: of(['test']) };
}

/** The writers a check on `stage` is held against: for a review, the test jobs' too, since they also pushed code. */
const heldAgainst = (stage: Stage, authors: ChangeAuthors): Writer[] => (stage === 'review' ? [...authors.writers, ...authors.testers] : authors.writers);

/**
 * The models of some writers, each once by `modelIdentity` and as first recorded, in the
 * order the jobs ran, and how many of them ran on a model that was not recorded.
 */
function modelsOf(writers: readonly Writer[]): { known: string[]; unknown: number } {
  const known = new Map<string, string>();
  let unknown = 0;
  for (const { model } of writers) {
    if (model === null || model.trim() === '') {
      unknown += 1;
    } else if (!known.has(modelIdentity(model))) {
      known.set(modelIdentity(model), model);
    }
  }
  return { known: [...known.values()], unknown };
}

/** Words joined as a list is said: "a", "a and b", "a, b and c". */
const listed = (words: readonly string[]) => (words.length <= 1 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);

const UNRECORDED = 'a model that was not recorded';

/** Who wrote something, as said after "written by": the models, and the jobs whose model was not recorded. Null for no writer at all. */
function writtenBy(writers: readonly Writer[]): string | null {
  const { known, unknown } = modelsOf(writers);
  if (known.length === 0 && unknown === 0) {
    return null;
  }
  return listed([...known, ...(unknown > 0 ? [UNRECORDED] : [])]);
}

/** Models to suggest for a check, the ones that wrote the change left out. */
const SUGGESTED = ['claude-sonnet-5-5', 'claude-fable-5-2', 'claude-opus-5-5', 'claude-haiku-5-5'];

/**
 * Why a review or a test job is refused before anything is fetched or checked out, with
 * independent checking on (`on`), when `model`, the one it would run on, is one that wrote
 * the change (`changeAuthors`); null when it may run. A review is held against the implement,
 * fix and address jobs that pushed to the pull request, and the test jobs that did; a test
 * job against the first three. Models are compared by `modelIdentity`, without a bracketed
 * suffix. A writer whose model was not recorded is not a match, and is named as unknown; with
 * every writer unknown, or none on record, the job runs. `automatic` says the review is the
 * one the factory started by itself after implement.
 */
export function independenceRefusal(stage: Stage, model: string, on: boolean, authors: ChangeAuthors, automatic = false): string | null {
  if (!on || !checksTheChange(stage)) {
    return null;
  }
  const against = heldAgainst(stage, authors);
  if (!against.some((writer) => writer.model !== null && modelIdentity(writer.model) === modelIdentity(model))) {
    return null;
  }
  const taken = new Set(against.map((writer) => (writer.model === null ? '' : modelIdentity(writer.model))));
  const [first, ...others] = SUGGESTED.filter((suggestion) => !taken.has(suggestion) && suggestion !== modelIdentity(model));
  const examples = first === undefined ? 'one that did not write the change' : others.length === 0 ? first : `${first} or ${others[0]}`;
  const what = automatic ? 'The automatic review was not started' : `The ${stage} stage was not started`;
  return [
    `${what}: it would run on the model ${model}, which wrote the change it would check on pull request ${authors.pullRequestId}. ${whoWrote(stage, authors)} The factory is set to have a change reviewed and tested by a different model from the one that wrote it (Independent checking is on), so that the check is not the same model agreeing with itself.`,
    '',
    `Choose another model for the ${stage} stage, for example ${examples}, on the Settings screen under Models, or with the admin command (\`sigil-factory set-model ${stage} ${first ?? '<model>'}\`, or \`override\` for a project or a repo), then ${automatic ? 'ask for the review again' : 'retry the job'}. Or an administrator can switch off "Independent checking" for this repo, its project or the whole factory.`,
  ].join('\n');
}

/** Why a review or a test job failed, with independent checking on, when the factory's records of who wrote the change could not be read. */
export const authorsUnreadableError = (stage: Stage, reason: string) =>
  [
    `The ${stage} stage was not started: the factory could not read its records of the jobs that wrote the change, so it cannot tell whether the ${stage} would run on a model that wrote it (Independent checking is on): ${reason}`,
    '',
    'Retry the job. Or an administrator can switch off "Independent checking" for this repo, its project or the whole factory.',
  ].join('\n');

/** The sentence of a refusal that says who wrote the change: the writers, and for a review the test jobs. */
function whoWrote(stage: Stage, authors: ChangeAuthors): string {
  const code = writtenBy(authors.writers);
  const tests = stage === 'review' ? writtenBy(authors.testers) : null;
  const parts = [code === null ? null : `the change was written by ${code}`, tests === null ? null : `its tests by ${tests}`].filter((part): part is string => part !== null);
  const sentence = parts.join(', and ');
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`;
}

/**
 * The line a stage's comment on the work item carries naming the models, whether or not
 * independent checking is on. A stage that writes the change (implement, fix, address) names
 * the model it ran on, `ran`; a review or a test job names the model that checked the change
 * and the models that wrote it, a review the test jobs' too. Null for any other stage.
 */
export function modelsLine(stage: Stage, ran: string, authors: ChangeAuthors): string | null {
  if (WRITING_STAGES.includes(stage)) {
    return `Written by ${ran}.`;
  }
  if (!checksTheChange(stage)) {
    return null;
  }
  const code = writtenBy(authors.writers);
  const tests = stage === 'review' ? writtenBy(authors.testers) : null;
  const wrote =
    code === null
      ? 'the factory has no record of the model that wrote the change'
      : modelsOf(authors.writers).known.length === 0
        ? 'the model that wrote the change was not recorded'
        : `written by ${code}`;
  return `Checked by ${ran}; ${wrote}${tests === null ? '' : `; tests written by ${tests}`}.`;
}

/**
 * Adds the factory's instructions for writing tests from the requirement first, `text`, to
 * the test stage's prompt, with independent checking on (`on`). They come after the stage's
 * own and any other section of the factory's, and before the guidance. The version gains
 * `+independent-` and a hash of the text, so a job's record shows it was given them.
 */
export function withIndependentTest(prompt: StagePrompt, on: boolean, text: string | null): StagePrompt {
  return on ? withFactorySection(prompt, 'independent', text) : prompt;
}

/** The stages given the factory's instructions for writing tests from the requirement first. */
export const asksForIndependentTest = (stage: Stage) => stage === 'test';
