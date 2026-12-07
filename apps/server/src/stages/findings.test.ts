// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { findingComment, parseReview } from './findings.js';

const block = (json: string, label = 'findings') => `Summary text.\n\n\`\`\`${label}\n${json}\n\`\`\``;

describe('parseReview', () => {
  it('splits the prose from the findings', () => {
    const review = parseReview(block('[{"severity":"high","file":"src/a.ts","line":3,"comment":" Wrong. "}]'));

    expect(review).toEqual({ summary: 'Summary text.', findings: [{ severity: 'high', file: 'src/a.ts', line: 3, comment: 'Wrong.' }] });
  });

  it('accepts an empty list', () => {
    expect(parseReview(block('[]'))).toEqual({ summary: 'Summary text.', findings: [] });
  });

  it('accepts a block labelled json', () => {
    expect(parseReview(block('[{"comment":"x"}]', 'json')).findings).toEqual([{ severity: 'medium', comment: 'x' }]);
  });

  it('keeps what is usable in a finding and drops the rest', () => {
    const review = parseReview(
      block(JSON.stringify([{ severity: 'critical', file: '', line: 0, comment: 'Kept.' }, { severity: 'low' }, 'nonsense', null, { comment: '   ' }])),
    );

    expect(review.findings).toEqual([{ severity: 'medium', comment: 'Kept.' }]);
  });

  it('reads the open thread a finding repeats, and drops a number that is not one (bug 692)', () => {
    const review = parseReview(block(JSON.stringify([{ severity: 'high', comment: 'Fonts missing.', repeats: 682 }, { comment: 'A.', repeats: 0 }, { comment: 'B.', repeats: '682' }, { comment: 'C.', repeats: 1.5 }])));

    expect(review.findings).toEqual([
      { severity: 'high', comment: 'Fonts missing.', repeats: 682 },
      { severity: 'medium', comment: 'A.' },
      { severity: 'medium', comment: 'B.' },
      { severity: 'medium', comment: 'C.' },
    ]);
  });

  it.each([
    ['no block', 'Just prose.'],
    ['invalid JSON', block('[{"comment": ]')],
    ['JSON that is not a list', block('{"comment":"x"}')],
    ['a block that is not last', `${block('[]')}\n\nMore prose after it.`],
  ])('reports no findings list for %s, keeping the text', (_name, text) => {
    expect(parseReview(text)).toEqual({ summary: text.trim(), findings: null });
  });

  it('uses the last block when the prose contains another', () => {
    const text = 'Example:\n\n```json\n{"not":"it"}\n```\n\nReal:\n\n```findings\n[{"comment":"x"}]\n```';

    expect(parseReview(text).findings).toEqual([{ severity: 'medium', comment: 'x' }]);
  });
});

describe('findingComment', () => {
  it('leads with the severity', () => {
    expect(findingComment({ severity: 'low', comment: 'Rename it.' }, 'Sigil Factory')).toBe('**Low severity.** Rename it.\n\n_Sigil Factory review._');
    // Under the deployment's own name, written so that it cannot end the italics it sits in.
    expect(findingComment({ severity: 'high', comment: 'Never closed.' }, 'Acme_Forge [QA]')).toBe('**High severity.** Never closed.\n\n_Acme\\_Forge \\[QA\\] review._');
    expect(findingComment({ severity: 'medium', comment: 'x' }, '_</b>')).toBe('**Medium severity.** x\n\n_\\_\\<\\/b\\> review._');
  });
});
