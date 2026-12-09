// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { OpenReviewThread } from '../orchestrator/ports.js';
import { literalText } from './feedback.js';
import { FAILED_STEP_HEADING } from './pipeline.js';
import { link, threadWord } from './wording.js';

/**
 * The address stage's answer, thread by thread, with no I/O: what the agent says it did with
 * each review comment, what is replied and resolved on the pull request, and what the work
 * item is told about it.
 */

/** The comment for an address job that found no open threads. Nothing to do is not a failure. */
export const noOpenThreadsComment = (heading: string, pullRequest: { id: number; url: string }) =>
  [`## ${heading}`, '', `Pull request ${link(pullRequest)} has no open review comments, so nothing was changed.`].join('\n');

export const answeredWithoutChangesLead = (pullRequest: { id: number; url: string }) =>
  `Answered the open review comments on pull request ${link(pullRequest)} without changing any files.`;

/**
 * What the agent says it did with a thread, as the address prompt asks for it:
 * - `changed`: it changed code for the comment. The thread is resolved once the change is pushed.
 * - `answered`: it answered, or disagreed, without changing code. The thread stays open.
 * - `left`: the comment needs a person. The thread stays open.
 */
export type ThreadOutcome = 'changed' | 'answered' | 'left';

/** What the agent's answer holds for one of the threads it was given. */
export interface ThreadEntry {
  thread: Pick<OpenReviewThread, 'id' | 'firstCommentId'>;
  /** Null when the answer has no entry for the thread, or an entry whose outcome cannot be read. */
  outcome: ThreadOutcome | null;
  /** The entry without its heading; empty when there is none. */
  text: string;
}

/**
 * The start of an entry: "Thread 12", after a list bullet, heading marks or emphasis marks
 * if there are any. The groups are the emphasis that opens it, an "s" when it names several
 * threads, the number, and the rest of the line.
 */
const THREAD_HEADING = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?(?:#{1,6}\s+)?([*_]{0,3})\s*thread(s?)\s+#?(\d+)(?!\d)(.*)$/i;
/** What follows the number in a heading. "Thread 3 was answered above" is a sentence, and stays in the entry it is in. */
const AFTER_NUMBER = /^[*_]{0,3}\s*(?:[(:,.–—-]|$)/;
/** Where the thread is, as the prompt shows it: "(`src/a.ts`, line 4)". A code span and one pair of brackets may be inside. */
const PLACE = /^\s*\((?:`[^`]*`|\([^()]*\)|[^()`])*\)/;
/** What stands between the thread and its outcome: a colon, or a dash with a space on each side. */
const SEPARATOR = /^\s*[*_]{0,3}(?:\s*:|\s+[–—-](?=\s))\s*[*_]{0,3}\s*/;
/** The outcome as written: the words up to the first mark that ends them. */
const OUTCOME_LABEL = /^([a-z][a-z ]*?)\s*(?=[.:,;!*_]|\s[–—-]\s|$)/i;
/** The marks that end the outcome and the heading, which are not part of the entry. */
const LABEL_ENDING = /^[.:,;!]?[*_]{0,3}[.:]?\s*(?:[–—-]\s+)?/;
/**
 * The outcomes the factory knows, by the whole of what was written as one. "Changed nothing"
 * is not `changed`: a thread is resolved on that word, so it has to stand alone.
 */
const OUTCOME_WORDS: [RegExp, ThreadOutcome][] = [
  [/^(?:code )?(?:changed|fixed)(?: (?:the )?code)?$/, 'changed'],
  [/^(?:answered|not changed|unchanged|no change)$/, 'answered'],
  [/^left(?: |$)/, 'left'],
];
/** The heading of the section that ends the answer, in bold, as a heading, or followed by a colon. */
const VERIFICATION_HEADING = /^\s*(?:[-*+]\s+)?(?:#{1,6}\s+)?[*_]{0,3}verification(?:[*_]{1,3}|\s*[:.]|\s*$)/i;
/** The heading of the section on the failed pipeline steps (`RUN_FAILED_STEPS`), which ends a thread's entry as Verification does (bug 738). */
const FAILED_STEP_SECTION = new RegExp(`^\\s*(?:[-*+]\\s+)?(?:#{1,6}\\s+)?[*_]{0,3}${FAILED_STEP_HEADING}(?:[*_]{1,3}|\\s*[:.]|\\s*$)`, 'i');
const CODE_FENCE = /^\s*(?:```|~~~)/;

/** Reads a line as the heading of an entry. Null for a line that is not one. */
function threadHeading(line: string): { id: number; outcome: ThreadOutcome | null; rest: string } | null {
  const heading = THREAD_HEADING.exec(line);
  // A line that names several threads is a heading when it goes on to a colon: "Threads 3 and 5: changed."
  if (!heading || !(heading[2] ? heading[4]!.includes(':') : AFTER_NUMBER.test(heading[4]!))) {
    return null;
  }
  const opener = heading[1]!;
  const several = heading[2]!;
  const number = heading[3]!;
  const after = heading[4]!;
  const unread = { id: Number(number), outcome: null, rest: '' };
  const closedEarly = /^[*_]{1,3}/.exec(after)?.[0] ?? '';
  const afterPlace = after.slice(closedEarly.length).replace(PLACE, '');
  const separator = SEPARATOR.exec(afterPlace)?.[0];
  // "Threads 3 and 5: changed." names more than one, and which got what cannot be told.
  const said = separator === undefined || several ? '' : afterPlace.slice(separator.length);
  const label = OUTCOME_LABEL.exec(said);
  if (!label) {
    return unread;
  }
  const words = label[1]!.toLowerCase().replace(/\s+/g, ' ');
  const outcome = OUTCOME_WORDS.find(([pattern]) => pattern.test(words))?.[1];
  if (!outcome) {
    return unread;
  }
  const ending = LABEL_ENDING.exec(said.slice(label[0].length))![0];
  const rest = said.slice(label[0].length + ending.length);
  // Emphasis that opened the heading and was not closed by here closes further on: "**Thread 5: answered. The answer.**"
  const closed = /[*_]/.test(`${closedEarly}${separator}${ending}`);
  return { id: Number(number), outcome, rest: opener && !closed ? rest.replace(opener, '') : rest };
}

/** An entry's lines as one text: without the indentation its lines share, as under a list bullet. */
function entryText([first, ...more]: string[]): string {
  const indents = more.filter((line) => line.trim() !== '').map((line) => /^[ \t]*/.exec(line)![0].length);
  const shared = Math.min(...indents);
  return [first, ...more.map((line) => line.slice(shared))].join('\n').trim();
}

/**
 * Reads the address agent's answer as one entry for each thread it was given. An entry
 * starts at a heading that names the thread ("**Thread 3 (`src/a.ts`, line 4): changed.**")
 * and runs to the next such heading, to the Verification heading or the one on the failed
 * pipeline steps, or to the end; whatever
 * comes before the first heading belongs to none. The heading may be in bold or not, a list
 * item, or a Markdown heading, and the place in brackets may be missing. A line inside a
 * fenced code block is never a heading.
 *
 * Agents do not always write what they were asked to, so nothing here guesses:
 * - a thread with no entry, or with a heading whose outcome is not one of the known words,
 *   comes back with a null outcome;
 * - a heading for a thread that was not given is skipped, with its text;
 * - of two entries for one thread the first is taken.
 */
export function parseAddressAnswer(answer: string, threads: Pick<OpenReviewThread, 'id' | 'firstCommentId'>[]): ThreadEntry[] {
  const entries = new Map<number, { outcome: ThreadOutcome | null; lines: string[] }>();
  let current: { outcome: ThreadOutcome | null; lines: string[] } | null = null;
  let fenced = false;
  for (const line of answer.split(/\r?\n/)) {
    if (CODE_FENCE.test(line)) {
      fenced = !fenced;
    }
    const heading = fenced ? null : threadHeading(line);
    if (heading) {
      current = { outcome: heading.outcome, lines: [heading.rest] };
      if (!entries.has(heading.id)) {
        entries.set(heading.id, current);
      }
    } else if (!fenced && (VERIFICATION_HEADING.test(line) || FAILED_STEP_SECTION.test(line))) {
      current = null;
    } else {
      current?.lines.push(line);
    }
  }
  return threads.map((thread) => {
    const entry = entries.get(thread.id);
    return { thread, outcome: entry?.outcome ?? null, text: entry ? entryText(entry.lines) : '' };
  });
}

/** The threads the answer left for a person, in the order given, each with what the agent wrote for it (empty when it wrote nothing more). */
export const leftForPerson = (answer: string, threads: Pick<OpenReviewThread, 'id' | 'firstCommentId'>[]): { threadId: number; text: string }[] =>
  parseAddressAnswer(answer, threads)
    .filter((entry) => entry.outcome === 'left')
    .map((entry) => ({ threadId: entry.thread.id, text: entry.text }));

const OUTCOME_SAID: Record<ThreadOutcome, string> = { changed: 'Changed.', answered: 'Answered.', left: 'Left for a person.' };
/** What ends each post of the address stage on the pull request: the line naming the model that wrote the change (`modelsLine`), when given, then the stage's own line. */
const addressFooter = (name: string, credit: string | null) => [...(credit ? [credit] : []), `_${literalText(name)}, address stage._`].join('\n\n');

/**
 * The reply posted in a thread: what became of the comment, the agent's entry for it, the
 * line naming the model that wrote the change, and the line that says who posted it. The
 * entry is the agent's Markdown, posted as it is.
 */
export const threadReply = (entry: Pick<ThreadEntry, 'text'> & { outcome: ThreadOutcome }, name: string, credit: string | null = null) =>
  [`**${OUTCOME_SAID[entry.outcome]}**`, ...(entry.text ? [entry.text] : []), addressFooter(name, credit)].join('\n\n');

/**
 * The agent's whole account of what it did with the review comments. It goes on the pull
 * request only when no entry in it could be matched to a thread, as one closed thread.
 */
export const addressReply = (answer: string, name: string, credit: string | null = null) => `${answer}\n\n${addressFooter(name, credit)}`;

/** What an address job posts on the pull request once its work is published, or needed no push. */
export interface AddressPlan {
  /** One reply for each thread whose entry could be read, in the order the threads were given. */
  replies: { threadId: number; parentCommentId?: number; content: string; /** Whether the thread is then set to resolved. */ resolve: boolean }[];
  /** Threads with no entry that could be read. Nothing is posted in them and they stay open. */
  unmatched: number;
  /** The whole answer, for one closed general thread, when no thread at all could be matched. Null otherwise. */
  whole: string | null;
}

/**
 * Decides what is posted where. Every thread with a readable entry gets that entry as a
 * reply. A thread is resolved only when the agent says it changed code for it and that
 * change was pushed: an answer, something left for a person, and a "changed" from a run
 * that pushed nothing all leave the thread open for the reviewer.
 */
export function planAddressReplies(answer: string, threads: Pick<OpenReviewThread, 'id' | 'firstCommentId'>[], name: string, pushed: boolean, credit: string | null = null): AddressPlan {
  const replies = parseAddressAnswer(answer, threads).flatMap(({ thread, outcome, text }) =>
    outcome === null
      ? []
      : [
          {
            threadId: thread.id,
            ...(thread.firstCommentId ? { parentCommentId: thread.firstCommentId } : {}),
            content: threadReply({ outcome, text }, name, credit),
            resolve: pushed && outcome === 'changed',
          },
        ],
  );
  return { replies, unmatched: threads.length - replies.length, whole: replies.length === 0 ? addressReply(answer, name, credit) : null };
}

/** What became of an `AddressPlan`: posting a reply or resolving a thread may fail, and neither fails the job. */
export interface AddressPosted {
  replied: number;
  resolved: number;
  failedReplies: number;
  /** Threads that got their reply and could not be resolved after it. */
  failedResolves: number;
  /** What became of the whole answer, when the plan had one to post. */
  whole: 'posted' | 'failed' | null;
}

/**
 * What the work item comment says about the threads, after its lead: how many were replied
 * to and how many resolved, and everything that did not go as it should.
 */
export function addressedNote(threads: number, plan: Pick<AddressPlan, 'unmatched'>, posted: AddressPosted): string {
  const stay = (count: number) => (count === 1 ? 'it stays' : 'they stay');
  if (posted.whole) {
    return [
      `The agent's answer could not be matched to the ${threadWord(threads)}, so nothing was posted in ${threads === 1 ? 'it' : 'them'} and ${stay(threads)} open.`,
      posted.whole === 'posted' ? 'The whole answer is on the pull request as one closed comment.' : 'The whole answer could not be posted on the pull request either; it is below.',
    ].join(' ');
  }
  const { replied, resolved, failedReplies, failedResolves } = posted;
  return [
    `Replied in ${replied} of ${threads} ${threadWord(threads)} and resolved ${resolved}.`,
    ...(replied > resolved + failedResolves ? ['A thread that was answered or left for a person stays open.'] : []),
    ...(plan.unmatched > 0
      ? [`${plan.unmatched} ${threadWord(plan.unmatched)} had no entry in the agent's answer that could be read, so nothing was posted there and ${stay(plan.unmatched)} open.`]
      : []),
    ...(failedReplies > 0 ? [`${failedReplies} ${failedReplies === 1 ? 'reply' : 'replies'} could not be posted; what the agent wrote is below.`] : []),
    ...(failedResolves > 0 ? [`${failedResolves} ${threadWord(failedResolves)} with a change could not be resolved, so ${stay(failedResolves)} open.`] : []),
  ].join(' ');
}
