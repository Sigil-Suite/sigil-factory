// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { STAGES } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import type { StagePrompt } from './prompts.js';
import { asksForSafetyImpact, hasSafetyImpactSection, SAFETY_IMPACT_MISSING, SAFETY_IMPACT_STAGES, safetyImpactMissingError, withSafetyImpact } from './safety-impact.js';

const prompt: StagePrompt = { stage: 'plan', version: 'abc123def456', instructions: 'Write a plan.' };
const lines = (...text: string[]) => text.join('\n');

describe('the stages asked for a Safety impact section', () => {
  it('are the plan and the review, and no other', () => {
    expect(SAFETY_IMPACT_STAGES).toEqual(['plan', 'review']);
    expect(STAGES.filter(asksForSafetyImpact)).toEqual(['plan', 'review']);
  });
});

describe('withSafetyImpact', () => {
  it('returns the prompt as it was with the switch off, or with no text for the stage', () => {
    expect(withSafetyImpact(prompt, false, 'Add a Safety impact section.')).toBe(prompt);
    expect(withSafetyImpact(prompt, true, null)).toBe(prompt);
    expect(withSafetyImpact(prompt, true, '  \n ')).toBe(prompt);
  });

  it("appends the text after the stage's own instructions, and a hash of it to the version", () => {
    const asked = withSafetyImpact(prompt, true, '## Safety impact\n\nAdd the section.\n');

    expect(asked.stage).toBe('plan');
    expect(asked.instructions).toBe('Write a plan.\n\n## Safety impact\n\nAdd the section.');
    expect(asked.version).toMatch(/^abc123def456\+safety-[0-9a-f]{8}$/);
  });

  it('changes the version with the text, and not with its line endings or the spaces around it', () => {
    const version = (text: string) => withSafetyImpact(prompt, true, text).version;

    expect(version('One wording.')).not.toBe(version('Another wording.'));
    expect(version('Line one.\r\nLine two.')).toBe(version('Line one.\nLine two.'));
    expect(version('  One wording.\n')).toBe(version('One wording.'));
    expect(version('One wording.')).not.toBe(prompt.version);
    expect(withSafetyImpact(prompt, true, 'Line one.\r\nLine two.').instructions).toBe('Write a plan.\n\nLine one.\nLine two.');
  });
});

describe('hasSafetyImpactSection', () => {
  describe('takes', () => {
    it.each([
      ['a level-two heading', lines('## Summary', 'Add it.', '', '## Safety impact', 'None: the change only renames a label.')],
      ['a heading of any level', lines('# Safety impact', 'None.')],
      ['a level-six heading', lines('###### Safety impact', 'None.')],
      ['a numbered heading with a full stop', lines('### 5. Safety impact.', 'The motor limits are read in rpm.')],
      ['a heading with closing hashes', lines('## Safety impact ##', 'None.')],
      ['a heading in bold', lines('## **Safety impact**', 'None.')],
      ['a bold lead with a full stop inside', '**Safety impact.** None: documentation only.'],
      ['a bold lead without one', '**Safety impact** None: documentation only.'],
      ['a bold lead with a colon after it', '**Safety impact**: none, the change is to the docs.'],
      ['a bold lead with a colon inside', '**Safety impact:** none, the change is to the docs.'],
      ['a numbered bold lead', lines('4. **Risks and open questions.** None.', '5. **Safety impact.** The interlock is not touched.', '6. **Tasks.**')],
      ['a bold lead numbered with a bracket', '5) **Safety impact.** None.'],
      ['a bold lead with underscores', '__Safety impact.__ None.'],
      ['a bold lead indented by up to three spaces', '   **Safety impact.** None.'],
      ['any letter case', lines('## SAFETY IMPACT', 'None.')],
      ['mixed case in bold', '**Safety Impact.** None.'],
      ['extra spaces in the name', '**Safety   impact.** None.'],
      ['a lead with its text on the lines after it', lines('5. **Safety impact.**', '', 'This is a draft for a person to judge.', '', '6. **Tasks.**')],
      ['a lead whose text is a list', lines('**Safety impact.**', '- Units: metres.', '- Timing: unchanged.')],
      ['bold leads of its parts inside a numbered section', lines('5. **Safety impact.**', '**Units and conventions:** metres, x forward.', '6. **Tasks.**')],
      ['sub-headings inside a heading', lines('## Safety impact', '### Units', 'Metres.', '## Tasks')],
      ['a section at the very end', lines('1. **Summary.** Add it.', '', '5. **Safety impact.** None.')],
      ['Windows line endings', '## Summary\r\nAdd it.\r\n\r\n## Safety impact\r\nNone.\r\n'],
      ['a number as its only text', '**Safety impact.** 0'],
      ['the section after a code block', lines('```ts', 'const x = 1;', '```', '**Safety impact.** None.')],
      ['the section after an empty one', lines('**Safety impact.**', '## Safety impact', 'None.')],
      ['the section after the What changed section of a rerun', lines('**What changed**', '- Added the units.', '', '1. **Summary.** Add it.', '', '5. **Safety impact.** Speeds are in m/s.')],
      ['a What changed heading followed by the numbered plan', lines('## What changed', 'Shortened it.', '1. **Summary.** Add it.', '5. **Safety impact.** None.')],
      ['a review with the section before its findings block', lines('1. **Verdict.** Ready.', '3. **Safety impact.** Matches the plan.', '```findings', '[]', '```')],
    ])('%s', (_name, answer) => {
      expect(hasSafetyImpactSection(answer)).toBe(true);
    });
  });

  describe('refuses', () => {
    it.each([
      ['an empty answer', ''],
      ['an answer with no such section', lines('1. **Summary.** Add it.', '2. **Changes.** In export.ts.', '3. **Tests.** One.')],
      ['the words in a sentence', 'The safety impact of this change is none.'],
      ['the words in bold within a sentence', 'There is no **Safety impact** to speak of.'],
      ['the words in a sentence under another lead', '4. **Risks and open questions.** **Safety impact** is low.'],
      ['a list item that leads with them', lines('**Risks.**', '- **Safety impact.** None.')],
      ['a numbered list item inside a bullet', '- 5. **Safety impact.** None.'],
      ['a quote', '> **Safety impact.** None.'],
      ['an indented code block', '    **Safety impact.** None.'],
      ['a lead in inline code', '`**Safety impact.**` None.'],
      ['a heading with no space after its hashes', '##Safety impact\nNone.'],
      ['a heading with another name', lines('## Safety impact assessment', 'Done elsewhere.')],
      ['a lead with another name', '**Safety** impact is none.'],
      ['a section in a code block', lines('```', '**Safety impact.** None.', '```')],
      ['a heading in a code block', lines('```markdown', '## Safety impact', 'None.', '```', 'Done.')],
      ['a section in a tilde code block', lines('~~~', '**Safety impact.** None.', '~~~')],
      ['a section in a code block whose fence is longer', lines('````', '```', '**Safety impact.** None.', '```', '````')],
      ['a section in a code block left open', lines('```', '**Safety impact.** None.')],
      ['a section in the findings block', lines('**Verdict.** Ready.', '```findings', '[{"comment": "**Safety impact.** missing"}]', '```')],
      ['a lead with nothing after it', '**Safety impact.**'],
      ['a lead with only spaces and blank lines after it', '5. **Safety impact.**   \n\n   \n6. **Tasks.** None.'],
      ['a lead with only punctuation after it', '**Safety impact.** —'],
      ['a heading followed at once by the next heading', lines('## Safety impact', '## Tasks', 'One.')],
      ['a numbered lead followed at once by the next numbered lead', lines('5. **Safety impact.**', '6. **Tasks.** One.')],
      ['a bold lead followed at once by the next bold lead', lines('**Safety impact.**', '', '**Tasks.** One.')],
      ['a section whose only text is in a code block', lines('**Safety impact.**', '```', 'none', '```', '**Tasks.** One.')],
      ['a lead inside the What changed section of a rerun', lines('**What changed**', '**Safety impact.** Revised as Ana asked.', '', '1. **Summary.** Add it.', '4. **Risks and open questions.** None.')],
      ['a sub-heading of What changed', lines('## What changed', '### Safety impact', 'Revised.', '## Summary', 'Add it.')],
      ['a numbered lead inside What changed', lines('**What changed.**', '5. **Safety impact.** Now covers the interlock.', '1. **Summary.** Add it.')],
    ])('%s', (_name, answer) => {
      expect(hasSafetyImpactSection(answer)).toBe(false);
    });
  });
});

describe('safetyImpactMissingError', () => {
  it('names the stage, says what was missing and that nothing was posted, and how to retry', () => {
    expect(safetyImpactMissingError('plan')).toBe(
      [
        "The plan stage's answer has no Safety impact section, which this repo's settings require (Safety-critical is on): a heading or a bold lead such as **Safety impact.**, with text after it. Nothing of the plan was posted, and the agent's answer is kept in the job's transcript.",
        '',
        'Retry the job to have the plan written again with the section. Or an administrator can switch off "Safety-critical" for this repo, its project or the whole factory.',
      ].join('\n'),
    );
    expect(safetyImpactMissingError('review')).toContain("The review stage's answer has no Safety impact section");
    expect(SAFETY_IMPACT_MISSING).toBe('safety_impact_missing');
  });
});
