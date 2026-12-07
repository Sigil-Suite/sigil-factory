// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { MAX_LEAD_IN_CHARS, MAX_LEAD_IN_LINES, withoutLeadIn } from './lead-in.js';

const PLAN = '## Summary\n\nAdd a due date.\n\n## Changes\n\n1. Add the field.';

describe("taking off the agent's lead-in before the first heading", () => {
  it('takes off a line about the agent’s own work, as seen in plans 633, 636 and 639', () => {
    for (const lead of [
      "I've read the code and the mockup and am now writing the plan.",
      "Plan's ready below. I read the pipeline, the build config, the theme code and the existing spec layout.",
      "I've planned work item #302 below. It leaves the colour tokens and the `azure-pipelines.yml` file alone, as both ask.",
    ]) {
      expect(withoutLeadIn(`${lead}\n\n${PLAN}`)).toEqual({ text: PLAN, dropped: lead });
    }
  });

  it('takes off up to three lines of prose, blank lines between them included', () => {
    const lead = 'One.\nTwo.\n\nThree.';

    expect(withoutLeadIn(`${lead}\n\n${PLAN}`)).toEqual({ text: PLAN, dropped: lead });
    expect(MAX_LEAD_IN_LINES).toBe(3);
  });

  it('leaves an answer that starts with its heading, or has none, as it is', () => {
    expect(withoutLeadIn(PLAN)).toEqual({ text: PLAN, dropped: null });
    expect(withoutLeadIn('No heading here.\n\nNone at all.')).toEqual({ text: 'No heading here.\n\nNone at all.', dropped: null });
    expect(withoutLeadIn('')).toEqual({ text: '', dropped: null });
  });

  it('leaves text before the heading that is more than a lead-in', () => {
    const four = `One.\nTwo.\nThree.\nFour.\n\n${PLAN}`;
    const long = `${'x'.repeat(MAX_LEAD_IN_CHARS + 1)}\n\n${PLAN}`;

    expect(withoutLeadIn(four)).toEqual({ text: four, dropped: null });
    expect(withoutLeadIn(long)).toEqual({ text: long, dropped: null });
    expect(withoutLeadIn(`${'x'.repeat(MAX_LEAD_IN_CHARS)}\n\n${PLAN}`).dropped).toHaveLength(MAX_LEAD_IN_CHARS);
  });

  it('leaves text before the heading that is part of the answer’s structure', () => {
    for (const before of ['- A list item.', '* Another.', '1. A step.', '2) Another step.', '| a | b |', '> A quote.', '**Summary.** Sections written as bold.', '__Summary__ too.']) {
      const answer = `${before}\n\n${PLAN}`;

      expect(withoutLeadIn(answer)).toEqual({ text: answer, dropped: null });
    }
  });

  it('does not count a heading inside a code block, and leaves a code block before the first heading', () => {
    const fenced = '```md\n# Not a heading\n```\n\n## Summary\n\nText.';
    const tilde = '~~~\n## Not one either\n~~~\n\n## Summary';

    expect(withoutLeadIn(fenced)).toEqual({ text: fenced, dropped: null });
    expect(withoutLeadIn(tilde)).toEqual({ text: tilde, dropped: null });
  });

  it('knows a heading of any level, and only a real one', () => {
    expect(withoutLeadIn('Lead.\n# Title\nText.')).toEqual({ text: '# Title\nText.', dropped: 'Lead.' });
    expect(withoutLeadIn('Lead.\n###### Deep\nText.')).toEqual({ text: '###### Deep\nText.', dropped: 'Lead.' });
    expect(withoutLeadIn('Lead.\n   ## Indented three\nText.').text).toBe('   ## Indented three\nText.');
    expect(withoutLeadIn('Lead.\n##\nText.').text).toBe('##\nText.');
    // Not headings: no space after the marks, seven of them, a tag, or an indent of four.
    for (const notHeading of ['#hashtag', '####### seven', '#302 is the item', '    ## code']) {
      const answer = `Lead.\n${notHeading}\nText.`;

      expect(withoutLeadIn(answer)).toEqual({ text: answer, dropped: null });
    }
  });

  it('keeps everything from the first heading on, a lead-in further down included', () => {
    const answer = "I've written it.\n\n## Summary\n\nI've read the code.\n\n## Changes";

    expect(withoutLeadIn(answer).text).toBe("## Summary\n\nI've read the code.\n\n## Changes");
  });
});
