// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { ParentWorkItem } from '../orchestrator/ports.js';
import { PARENT_TEXT_CAP, parentSection, shares } from './parent-section.js';

const parent = (overrides: Partial<ParentWorkItem> = {}): ParentWorkItem => ({
  id: 289,
  type: 'Feature',
  state: 'Active',
  title: 'Contoso Web site',
  description: '## Design\n\nUse the tokens in `site.css`.',
  acceptanceCriteria: '- Every page has the header',
  ...overrides,
});

describe('parentSection', () => {
  it("names the parent, says it is background that the work item's own fields win over, and gives its two fields", () => {
    const section = parentSection(parent());

    expect(section).toBe(
      [
        '## Parent work item',
        '#289 [Feature, Active] Contoso Web site',
        "Background for this work item: the design, constraints and scope it shares with its siblings. Where the two disagree, this work item's own Description and Acceptance criteria decide what to build.",
        '',
        "### Parent's description\n## Design\n\nUse the tokens in `site.css`.",
        '',
        "### Parent's acceptance criteria\n- Every page has the header",
      ].join('\n'),
    );
  });

  it('says so when a field is empty, and says nothing of a cut when nothing was cut', () => {
    const section = parentSection(parent({ description: '  ', acceptanceCriteria: '' }));

    expect(section).toContain("### Parent's description\n(none)");
    expect(section).toContain("### Parent's acceptance criteria\n(none)");
    expect(section).not.toContain('cut');
  });

  it('cuts the two fields to the cap together, marks where, and gives the ID where the rest is', () => {
    const section = parentSection(parent({ description: 'd'.repeat(9_000), acceptanceCriteria: 'a'.repeat(500) }));

    expect(PARENT_TEXT_CAP).toBe(8_000);
    expect(section).toContain(`### Parent's description\n${'d'.repeat(7_500)}…\n`);
    expect(section).toContain(`### Parent's acceptance criteria\n${'a'.repeat(500)}\n`);
    expect(section.endsWith("(The parent's Description and Acceptance criteria are cut to 8,000 characters together; the rest is on work item #289.)")).toBe(true);
  });

  it('keeps text that fits exactly whole, and takes the cap it is given', () => {
    expect(parentSection(parent({ description: 'd'.repeat(6_000), acceptanceCriteria: 'a'.repeat(2_000) }))).not.toContain('cut to');

    const small = parentSection(parent({ description: 'one two three', acceptanceCriteria: 'four five six' }), 10);

    expect(small).toContain("### Parent's description\none t…");
    expect(small).toContain("### Parent's acceptance criteria\nfour…");
    expect(small).toContain('cut to 10 characters together; the rest is on work item #289.');
  });
});

describe('shares', () => {
  it('gives both whole when they fit', () => {
    expect(shares(3_000, 5_000, 8_000)).toEqual([3_000, 5_000]);
  });

  it('gives the shorter all of itself and the longer the rest, when the shorter is under half', () => {
    expect(shares(9_000, 500, 8_000)).toEqual([7_500, 500]);
    expect(shares(500, 9_000, 8_000)).toEqual([500, 7_500]);
  });

  it('gives each half when both are over half', () => {
    expect(shares(9_000, 9_000, 8_000)).toEqual([4_000, 4_000]);
    expect(shares(4_001, 4_000, 8_000)).toEqual([4_000, 4_000]);
  });

  it('gives an odd cap its whole, the extra character to the second', () => {
    expect(shares(10, 10, 9)).toEqual([4, 5]);
  });
});
