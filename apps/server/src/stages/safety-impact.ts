// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { Stage } from '@sigil-factory/shared';
import { withFactorySection } from './prompt-sections.js';
import type { StagePrompt } from './prompts.js';

/**
 * The safety impact section a safety-critical repo asks of its plans and reviews
 * (`safetyCritical` in the settings), with no I/O: which stages are asked for it, how their
 * instructions gain the factory's text for it, and whether an answer has it.
 */

/** The stages whose instructions ask for a Safety impact section when the repo is safety-critical. */
export const SAFETY_IMPACT_STAGES: readonly Stage[] = ['plan', 'review'];

export const asksForSafetyImpact = (stage: Stage) => SAFETY_IMPACT_STAGES.includes(stage);

/** The reason a job fails with when its answer has no Safety impact section. */
export const SAFETY_IMPACT_MISSING = 'safety_impact_missing';

/**
 * Adds the factory's safety impact instructions for the stage, `text`, to its prompt, when
 * the repo is safety-critical (`on`) and the stage has such instructions. They come after the
 * stage's own and before any guidance, which follows the rules above it. The version gains
 * `+safety-` and a hash of the text, so a job's record shows that its agent was asked for the
 * section, and which wording it was given (`withFactorySection`).
 */
export function withSafetyImpact(prompt: StagePrompt, on: boolean, text: string | null): StagePrompt {
  return on ? withFactorySection(prompt, 'safety', text) : prompt;
}

/**
 * A line that starts a section: its name in lower case, without a number before it or the
 * punctuation after it, the text after the lead on the same line, and its rank. A section runs
 * to the next lead of the same rank or a higher one (a lower number): a heading's is its level,
 * then a numbered bold lead's, then a bold lead's without a number. So the bold leads inside a
 * numbered section, or under a heading, are part of it.
 */
interface Lead {
  name: string;
  rest: string;
  rank: number;
}

const NUMBERED_RANK = 7;
const BOLD_RANK = 8;

// A heading of any level: `## Safety impact`, `### 5. Safety impact.`, with closing hashes or not.
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
// A bold lead at the start of a line, numbered or not: `**Safety impact.** Text`, `5. **Safety impact**: text`, `__Safety impact__`.
const BOLD_LEAD = /^ {0,3}(\d{1,3}[.)][ \t]+)?(\*\*|__)(.+?)\2(.*)$/;
// A fence that opens or closes a code block: three or more backticks or tildes.
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** A section's name as it is compared: in lower case, single-spaced, without bold, a number before it or the punctuation after it. */
const nameOf = (raw: string) =>
  raw
    .replace(/[*_]/g, '')
    .trim()
    .replace(/^\d{1,3}[.)][ \t]+/, '')
    .replace(/[\s.:;,–—-]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

function leadOf(line: string): Lead | null {
  const heading = HEADING.exec(line);
  if (heading) {
    return { name: nameOf(heading[2]!), rest: '', rank: heading[1]!.length };
  }
  const bold = BOLD_LEAD.exec(line);
  if (bold) {
    return { name: nameOf(bold[3]!), rest: bold[4]!, rank: bold[1] ? NUMBERED_RANK : BOLD_RANK };
  }
  return null;
}

/** The lines of an answer outside its code blocks; a line inside one is left empty, so that nothing in a block is read as a section or as its text. */
function outsideCode(answer: string): string[] {
  const lines = answer.replace(/\r\n/g, '\n').split('\n');
  let fence: string | null = null;
  return lines.map((line) => {
    const opened = FENCE.exec(line);
    if (fence === null) {
      if (opened) {
        fence = opened[1]!;
        return '';
      }
      return line;
    }
    if (opened && opened[1]![0] === fence[0] && opened[1]!.length >= fence.length && line.trim() === opened[1]) {
      fence = null;
    }
    return '';
  });
}

const SAFETY_IMPACT = 'safety impact';
const WHAT_CHANGED = 'what changed';

/** Whether text says something: it has a letter or a digit, not only Markdown's marks or punctuation. */
const saysSomething = (text: string) => /[\p{L}\p{N}]/u.test(text);

/** The text of the section that `lead`, on line `at`, starts: what follows the lead on its line, and every line up to the next lead of its rank or a higher one. */
function sectionText(lines: string[], at: number, lead: Lead): string {
  const body = [lead.rest];
  for (let next = at + 1; next < lines.length; next += 1) {
    const other = leadOf(lines[next]!);
    if (other && other.rank <= lead.rank) {
      break;
    }
    body.push(lines[next]!);
  }
  return body.join('\n');
}

/**
 * Whether an answer has a Safety impact section with something in it: a heading of any level
 * named Safety impact, or a line that starts with it in bold (`**Safety impact.**`,
 * `**Safety impact**:`, `5. **Safety impact**`, `__Safety impact__`), in any letter case,
 * followed by text before the next section of its rank starts (`Lead`). A section starts at a
 * heading or at a line that leads with bold text, not at a list item or a quote. The words in
 * a sentence do not count, nor anything in a code block, nor a Safety impact lead inside the
 * What changed section a rerun starts with: that section runs from its lead to the next lead,
 * of any rank, that is not Safety impact.
 */
export function hasSafetyImpactSection(answer: string): boolean {
  const lines = outsideCode(answer);
  let inWhatChanged = false;
  for (let at = 0; at < lines.length; at += 1) {
    const lead = leadOf(lines[at]!);
    if (!lead) {
      continue;
    }
    if (lead.name !== SAFETY_IMPACT) {
      inWhatChanged = lead.name === WHAT_CHANGED;
      continue;
    }
    if (inWhatChanged) {
      continue;
    }
    if (saysSomething(sectionText(lines, at, lead))) {
      return true;
    }
  }
  return false;
}

/** Why a plan or a review of a safety-critical repo failed when its answer has no Safety impact section, and how to try again. */
export const safetyImpactMissingError = (stage: Stage) =>
  [
    `The ${stage} stage's answer has no Safety impact section, which this repo's settings require (Safety-critical is on): a heading or a bold lead such as **Safety impact.**, with text after it. Nothing of the ${stage} was posted, and the agent's answer is kept in the job's transcript.`,
    '',
    `Retry the job to have the ${stage} written again with the section. Or an administrator can switch off "Safety-critical" for this repo, its project or the whole factory.`,
  ].join('\n');
