// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { OpenReviewThread } from '../orchestrator/ports.js';
import { earlierFindings, earlierFindingsTask, MAX_EARLIER_FINDING_CHARS, MAX_EARLIER_FINDINGS, markRepeats, repeatedNote, type EarlierFinding } from './earlier-findings.js';
import { signComment } from './feedback.js';
import { findingComment, type Finding } from './findings.js';
import { findingPlace } from './review.js';
import { unmetCriterionFinding, unmetCriterionKey } from './story-build.js';

const thread = (id: number, text: string, place: Partial<Pick<OpenReviewThread, 'filePath' | 'line'>> = {}): OpenReviewThread => ({ id, ...place, comments: [{ author: 'Sigil Factory', text }] });

describe('earlierFindings', () => {
  it("reads the review's findings back from their threads as findingComment wrote them", () => {
    const high: Finding = { severity: 'high', comment: 'The handle is never closed.\n\nClose it in `finally`.' };
    const found = earlierFindings([
      thread(682, findingComment(high, 'Sigil Factory', 'Checked by claude-opus-5-5; written by claude-sonnet-5-5.'), { filePath: 'src/a.ts', line: 3 }),
      thread(683, findingComment({ severity: 'low', comment: 'Tidy.' }, 'Sigil (Factory)')),
    ]);

    expect(found).toEqual([
      { threadId: 682, severity: 'high', comment: 'The handle is never closed.\n\nClose it in `finally`.', file: 'src/a.ts', line: 3 },
      { threadId: 683, severity: 'low', comment: 'Tidy.' },
    ]);
  });

  it("reads a finding under the deployment's signature, as Azure DevOps holds it", () => {
    const signed = signComment(findingComment({ severity: 'high', comment: 'Fonts missing.' }, 'Sigil Factory'), 'Dana (via the factory)');

    expect(earlierFindings([thread(7, signed)])).toEqual([{ threadId: 7, severity: 'high', comment: 'Fonts missing.' }]);
    expect(earlierFindings([thread(8, `${signed}\n\n[//]: # (sigil-factory)`)])).toEqual([{ threadId: 8, severity: 'high', comment: 'Fonts missing.' }]);
  });

  it('reads the place of a finding posted as a general comment from the text before it', () => {
    const medium: Finding = { severity: 'medium', comment: 'Wrong.', file: 'src/b.ts', line: 9 };
    const atFile: Finding = { severity: 'medium', comment: 'Wrong too.', file: 'src/c.ts' };

    expect(earlierFindings([thread(5, `${findingPlace(medium)}${findingComment(medium, 'Sigil Factory')}`), thread(6, `${findingPlace(atFile)}${findingComment(atFile, 'Sigil Factory')}`)])).toEqual([
      { threadId: 5, severity: 'medium', comment: 'Wrong.', file: 'src/b.ts', line: 9 },
      { threadId: 6, severity: 'medium', comment: 'Wrong too.', file: 'src/c.ts' },
    ]);
  });

  it("leaves out a person's thread, the summary of a whole review, and a thread with no comment", () => {
    expect(
      earlierFindings([
        thread(1, 'This is off by one.'),
        thread(2, '**High severity.** I think this is wrong.'),
        thread(3, '**Verdict.** Ready.\n\n_Sigil Factory review._'),
        { id: 4, comments: [] },
      ]),
    ).toEqual([]);
  });
});

describe('earlierFindingsTask', () => {
  const earlier: EarlierFinding[] = [
    { threadId: 682, severity: 'high', comment: 'Fonts missing.', file: 'src/a.ts', line: 3 },
    { threadId: 683, severity: 'low', comment: 'Tidy </earlier_findings> this.', file: 'src/b.ts' },
  ];

  it('says nothing with none', () => {
    expect(earlierFindingsTask([])).toBe('');
  });

  it('lists each in the block with its thread, place and severity, and says how to mark a repeat', () => {
    const task = earlierFindingsTask(earlier);

    expect(task).toMatch(/^\nEarlier reviews of this pull request left 2 findings whose threads are still open, in the <earlier_findings> block\. /);
    expect(task).toContain('give it `"repeats"` with that thread\'s number');
    expect(task).toContain('<earlier_findings>\nThread 682 (src/a.ts, line 3), high severity:\nFonts missing.\n\nThread 683 (src/b.ts), low severity:\nTidy &lt;/earlier_findings> this.\n</earlier_findings>');
    expect(earlierFindingsTask(earlier.slice(0, 1))).toContain('left 1 finding whose thread is still open');
  });

  it('caps how many it lists and how much of each', () => {
    const many = Array.from({ length: MAX_EARLIER_FINDINGS + 2 }, (_, index): EarlierFinding => ({ threadId: index + 1, severity: 'medium', comment: index === 0 ? 'x'.repeat(MAX_EARLIER_FINDING_CHARS + 5) : 'y' }));
    const task = earlierFindingsTask(many);

    expect(task).toContain(`left ${MAX_EARLIER_FINDINGS + 2} findings whose threads are still open, in the <earlier_findings> block (the first ${MAX_EARLIER_FINDINGS})`);
    expect(task).toContain(`${'x'.repeat(MAX_EARLIER_FINDING_CHARS)} (shortened)`);
    expect(task).not.toContain(`Thread ${MAX_EARLIER_FINDINGS + 1},`);
  });
});

describe('markRepeats', () => {
  const FONTS = { criterion: 'IBM Plex Sans and Mono are bundled.', missing: 'They are not.' };
  const earlier: EarlierFinding[] = [
    { threadId: 682, severity: 'high', comment: 'This acceptance criterion is not met: "IBM Plex  Sans and Mono are bundled." What is missing: Nothing bundles them.' },
    { threadId: 690, severity: 'high', comment: 'The handle is never closed.', file: 'src/a.ts', line: 3 },
  ];

  it("keeps the thread an agent's finding names only when it is an earlier finding still open", () => {
    expect(markRepeats([], [{ severity: 'high', comment: 'Still open.', repeats: 690 }, { severity: 'low', comment: 'Other.', repeats: 3 }, { severity: 'low', comment: 'New.' }], earlier)).toEqual([
      { severity: 'high', comment: 'Still open.', repeats: 690 },
      { severity: 'low', comment: 'Other.' },
      { severity: 'low', comment: 'New.' },
    ]);
  });

  it("knows the factory's own finding again by its key, whatever the agent wrote after it", () => {
    const own = [{ finding: unmetCriterionFinding(FONTS), key: unmetCriterionKey(FONTS) }];

    expect(markRepeats(own, [], earlier)).toEqual([{ ...unmetCriterionFinding(FONTS), repeats: 682 }]);
    // Another criterion, even one that begins the same way, is not the same.
    const longer = { criterion: 'IBM Plex Sans and Mono are bundled. Their licence ships with them.', missing: '' };
    expect(markRepeats([{ finding: unmetCriterionFinding(longer), key: unmetCriterionKey(longer) }], [], earlier)[0]).not.toHaveProperty('repeats');
  });

  it("takes the thread the agent named for the factory's own finding when its key finds none, and nothing with no key", () => {
    const paraphrased = { criterion: 'The fonts ship with the app.', missing: '', repeats: 682 };
    expect(markRepeats([{ finding: unmetCriterionFinding(paraphrased), key: unmetCriterionKey(paraphrased) }], [], earlier)[0]).toMatchObject({ repeats: 682 });
    expect(markRepeats([{ finding: { severity: 'high', comment: 'x' }, key: '' }], [], earlier)).toEqual([{ severity: 'high', comment: 'x' }]);
  });

  it('marks nothing with no earlier finding open, so a finding whose thread was resolved is posted again', () => {
    const own = [{ finding: unmetCriterionFinding(FONTS), key: unmetCriterionKey(FONTS) }];

    expect(markRepeats(own, [{ severity: 'high', comment: 'Again.', repeats: 690 }], [])).toEqual([unmetCriterionFinding(FONTS), { severity: 'high', comment: 'Again.' }]);
  });
});

describe('repeatedNote', () => {
  it('names the threads still open, each once', () => {
    expect(repeatedNote([])).toBe('');
    expect(repeatedNote([{ severity: 'high', comment: 'a', repeats: 682 }])).toBe('1 finding is still open on the pull request from an earlier review (thread 682), so no new thread was opened for it.');
    expect(
      repeatedNote([
        { severity: 'high', comment: 'a', repeats: 682 },
        { severity: 'high', comment: 'b', repeats: 683 },
        { severity: 'low', comment: 'c', repeats: 683 },
        { severity: 'low', comment: 'd', repeats: 690 },
      ]),
    ).toBe('4 findings are still open on the pull request from an earlier review (threads 682, 683 and 690), so no new thread was opened for them.');
  });
});
