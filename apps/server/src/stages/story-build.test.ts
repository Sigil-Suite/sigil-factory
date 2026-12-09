// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { FeatureRunPart, StoryBuildPart } from '../orchestrator/ports.js';
import { PLAN_TEXT_CAP, planCheckRefusal, readCriteriaVerdict, readPlanCheck, storyBuildSection, unmetCriterionFinding, unmetCriterionKey } from './story-build.js';

const part = (build: Partial<StoryBuildPart> | null): FeatureRunPart => ({
  role: 'implement',
  featureId: 70,
  stories: [],
  ...(build ? { build: { step: 'plan', branch: 'feature/70-export', featurePlan: { id: 80, type: 'Plan', text: '## Build order\n\n1. #72' }, ...build } } : {}),
});

describe('storyBuildSection', () => {
  it("gives a story's plan the Feature's Plan, and none of the story's", () => {
    const section = storyBuildSection(part({ step: 'plan' }))!;
    expect(section).toBe("## The Feature's Plan\nThe approved Plan of Feature #70 (Plan #80), which this story is built by, on the Feature branch `feature/70-export`:\n\n## Build order\n\n1. #72");
  });

  it("gives a plan written again after the check rejected one that plan and the check's reasons", () => {
    const section = storyBuildSection(part({ step: 'plan', rejectedPlan: { plan: '1. Skip it.', reasons: 'It skips a criterion.' } }))!;
    expect(section).toContain("## The Feature's Plan\n");
    expect(section).toContain("## The plan the check did not approve\nAn earlier plan for this story was not approved by the independent check.");
    expect(section).toContain("The check's reasons:\n\nIt skips a criterion.\n\nThe plan it did not approve:\n\n1. Skip it.");
    expect(storyBuildSection(part({ step: 'plan', rejectedPlan: { plan: ' ', reasons: '' } }))).toContain("The check's reasons:\n\n(none given)\n\nThe plan it did not approve:\n\n(none)");
    // Only a plan is given it.
    expect(storyBuildSection(part({ step: 'check', storyPlan: '1. Add it.', rejectedPlan: { plan: 'x', reasons: 'y' } }))).not.toContain('did not approve');
  });

  it("gives the check the Feature's Plan and the story's plan to check", () => {
    const section = storyBuildSection(part({ step: 'check', storyPlan: '1. Add it.' }))!;
    expect(section).toContain("## The Feature's Plan\n");
    expect(section).toContain("## The story's plan to check\nThe plan another agent wrote for this story, which you check:\n\n1. Add it.");
  });

  it("gives implement the story's plan to build from", () => {
    const section = storyBuildSection(part({ step: 'implement', storyPlan: '1. Add it.' }))!;
    expect(section).not.toContain("## The Feature's Plan");
    expect(section).toMatch(/^## The story's plan\nThe factory wrote this plan for the story, and an independent check approved it[^\n]*\n\n1\. Add it\.$/);
    expect(storyBuildSection(part({ step: 'implement' }))).toContain('\n\n(none)');
  });

  it("says when the Feature's Plan could not be read, or is empty, and cuts a long one", () => {
    expect(storyBuildSection(part({ featurePlan: null }))).toContain('The Plan of Feature #70 could not be read. Plan by the story and the Feature as its parent gives them, on the Feature branch `feature/70-export`.');
    expect(storyBuildSection(part({ featurePlan: { id: 80, type: 'Plan', text: '  ' } }))).toMatch(/:\n\n\(empty\)$/);
    const long = storyBuildSection(part({ featurePlan: { id: 80, type: 'Plan', text: 'x'.repeat(PLAN_TEXT_CAP + 10) } }))!;
    expect(long).toContain(`${'x'.repeat(PLAN_TEXT_CAP)}\n\n(Cut to 16,000 characters; the rest is on its work item.)`);
  });

  it('gives review, address and fix nothing, and a part with no build nothing', () => {
    expect(['review', 'address', 'fix'].map((step) => storyBuildSection(part({ step: step as 'review' })))).toEqual([null, null, null]);
    expect(storyBuildSection(part(null))).toBeNull();
  });
});

describe('readPlanCheck', () => {
  it('reads an approval, and the answer without its block', () => {
    expect(readPlanCheck('**Verdict.** Good.\n\n```check\n{"approved": true, "reasons": " Fine. "}\n```\n')).toEqual({ approved: true, reasons: 'Fine.', summary: '**Verdict.** Good.' });
  });

  it('reads a refusal with its reasons, or says it gave none', () => {
    expect(readPlanCheck('No.\n```check\n{"approved": false, "reasons": "It skips a criterion."}\n```')).toEqual({ approved: false, reasons: 'It skips a criterion.', summary: 'No.' });
    expect(readPlanCheck('No.\n```check\n{"approved": false}\n```')).toMatchObject({ approved: false, reasons: 'The check did not approve the plan, and gave no reason.' });
  });

  it('takes the last block when there are several', () => {
    expect(readPlanCheck('```check\n{"approved": false}\n```\nThen:\n```check\n{"approved": true}\n```').approved).toBe(true);
  });

  it('is no approval when there is no block, the block is not closed, or it does not hold a verdict', () => {
    const none = 'The check gave no verdict that could be read (a `check` block with `approved` true or false).';
    expect(readPlanCheck(' Looks fine. ')).toEqual({ approved: false, reasons: none, summary: 'Looks fine.' });
    expect(readPlanCheck('Fine.\n```check\n{"approved": true}')).toMatchObject({ approved: false, reasons: none });
    expect(readPlanCheck('Fine.\n```check\nyes\n```')).toEqual({ approved: false, reasons: none, summary: 'Fine.' });
    expect(readPlanCheck('```check\n[true]\n```').approved).toBe(false);
    expect(readPlanCheck('```check\n{"approved": "yes"}\n```').approved).toBe(false);
  });
});

describe('readCriteriaVerdict', () => {
  it('reads every criterion met, leaving the findings block in the rest', () => {
    expect(readCriteriaVerdict('Good.\n\n```criteria\n{"met": true, "unmet": []}\n```\n\n```findings\n[]\n```')).toEqual({ met: true, unmet: [], rest: 'Good.\n\n```findings\n[]\n```' });
  });

  it('reads each criterion not met with what is missing, and the open thread that already says so (bugs 692, 693)', () => {
    const block = JSON.stringify({
      met: false,
      unmet: [
        { criterion: ' Fonts are bundled. ', missing: ' They are not in the bundle. ', repeats: 682 },
        { criterion: 'A PDF is downloaded.', missing: '', repeats: 0 },
        { criterion: '', missing: 'Nothing is exported.' },
        { criterion: ' ', missing: '' },
        null,
      ],
    });
    expect(readCriteriaVerdict(`\`\`\`criteria\n${block}\n\`\`\``).unmet).toEqual([
      { criterion: 'Fonts are bundled.', missing: 'They are not in the bundle.', repeats: 682 },
      { criterion: 'A PDF is downloaded.', missing: '' },
      { criterion: '', missing: 'Nothing is exported.' },
    ]);
  });

  it('reads the criteria not met, and takes a listed criterion as not met whatever `met` says', () => {
    expect(readCriteriaVerdict('```criteria\n{"met": false, "unmet": [" A PDF is downloaded. ", "", 3]}\n```')).toMatchObject({ met: false, unmet: [{ criterion: 'A PDF is downloaded.', missing: '' }] });
    expect(readCriteriaVerdict('```criteria\n{"met": true, "unmet": ["One."]}\n```')).toMatchObject({ met: false, unmet: [{ criterion: 'One.', missing: '' }] });
    expect(readCriteriaVerdict('```criteria\n{"met": false}\n```')).toMatchObject({ met: false, unmet: [] });
  });

  it('has no verdict without a readable block', () => {
    expect(readCriteriaVerdict('Good.')).toEqual({ met: null, unmet: [], rest: 'Good.' });
    expect(readCriteriaVerdict('Good.\n```criteria\nmet\n```')).toEqual({ met: null, unmet: [], rest: 'Good.' });
  });
});

describe('unmetCriterionFinding', () => {
  it('is a high-severity finding of the factory', () => {
    expect(unmetCriterionFinding({ criterion: 'A PDF is downloaded.', missing: '' })).toEqual({ severity: 'high', comment: 'This acceptance criterion is not met: "A PDF is downloaded."' });
  });

  it('names the criterion, quoted, and then what is missing, so that it never reads as met (bug 693)', () => {
    // The criterion as the story words it, as the review on pull request 260 quoted it three times out of five.
    expect(unmetCriterionFinding({ criterion: 'IBM Plex Sans and Mono are bundled with the app, and their licence ships with them.', missing: 'The fonts are not in the bundle' }).comment).toBe(
      'This acceptance criterion is not met: "IBM Plex Sans and Mono are bundled with the app, and their licence ships with them." What is missing: The fonts are not in the bundle.',
    );
    expect(unmetCriterionFinding({ criterion: 'Fonts are bundled', missing: 'They are not bundled!' }).comment).toBe('This acceptance criterion is not met: "Fonts are bundled". What is missing: They are not bundled!');
    // Without the criterion, it still says that one is not met.
    expect(unmetCriterionFinding({ criterion: '', missing: 'Nothing is exported.' }).comment).toBe('This acceptance criterion is not met: the review did not say which. What is missing: Nothing is exported.');
    expect(unmetCriterionFinding({ criterion: 'One.', missing: '', repeats: 682 })).toMatchObject({ repeats: 682 });
  });

  it('is keyed by its criterion alone', () => {
    expect(unmetCriterionKey({ criterion: 'Fonts are bundled.' })).toBe('This acceptance criterion is not met: "Fonts are bundled."');
    expect(unmetCriterionKey({ criterion: '' })).toBe('');
  });
});

describe('planCheckRefusal', () => {
  it('refuses a check on the model that wrote the plan, with independent checking on', () => {
    expect(planCheckRefusal('claude-opus-4-7', true, 'claude-opus-4-7')).toContain('it would run on the model claude-opus-4-7, which wrote the plan');
    // The same model with a longer context, or spelt in capitals, is the same model.
    expect(planCheckRefusal('claude-opus-4-7[1m]', true, 'Claude-Opus-4-7')).toContain('which wrote the plan');
  });

  it('lets the check run on another model, with independent checking off, or when the plan model is not known', () => {
    expect(planCheckRefusal('claude-opus-4-7', true, 'claude-sonnet-4-6')).toBeNull();
    expect(planCheckRefusal('claude-opus-4-7', false, 'claude-opus-4-7')).toBeNull();
    expect(planCheckRefusal('claude-opus-4-7', true, null)).toBeNull();
    expect(planCheckRefusal('claude-opus-4-7', true, undefined)).toBeNull();
  });
});
