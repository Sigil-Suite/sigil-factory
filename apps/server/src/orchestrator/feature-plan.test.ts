// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { featurePlanTypeMissingError, planBeforeFeatureRunsComment, planUnreadableComment, predecessorLinks, readBuildOrder, type PredecessorLink } from './feature-plan.js';

const stories = [
  { id: 671, title: 'State and owner' },
  { id: 672, title: 'A Feature run starts' },
  { id: 673, title: 'Refine on a Feature' },
];
const read = (text: string, links: PredecessorLink[] = []) => readBuildOrder(text, { stories, links });
const problemsOf = (text: string, links: PredecessorLink[] = []) => {
  const reading = read(text, links);
  return reading.ok ? [] : reading.problems;
};

const PLAN = [
  '## Summary',
  '',
  'Three stories, one design.',
  '',
  '## Design',
  '',
  '1. A numbered list in another section is not read.',
  '',
  '## Build order',
  '',
  'Built from the bottom up.',
  '',
  '1. #671 State and owner',
  '2. #672 A Feature run starts',
  '3. #673',
  '',
  '## What refine changed',
  '',
  '- #999 is not read here.',
].join('\n');

describe('readBuildOrder', () => {
  it('reads the documented format: the order by ID, free text around it, and no stuck override when the heading is left out', () => {
    expect(read(PLAN)).toEqual({ ok: true, order: [671, 672, 673], stuck: null });
  });

  it('takes an ID with or without its #, after emphasis or a link, and with any letter case and a colon in the heading', () => {
    expect(read(['### build order:', '1) 673', '2. **#671** State', '3. [#672](https://example) Starts'].join('\n'))).toEqual({ ok: true, order: [673, 671, 672], stuck: null });
  });

  it("does not end the section at a '#' line inside a code block", () => {
    const text = ['## Build order', '', '```sh', '# a comment, not a heading', '```', '', '1. #671', '2. #672', '3. #673'].join('\r\n');

    expect(read(text)).toEqual({ ok: true, order: [671, 672, 673], stuck: null });
  });

  it('ends the section at a heading of the same level or higher, and not at a lower one', () => {
    expect(read(['## Build order', '1. #671', '### Notes', '2. #672', '3. #673', '## Risks', '4. #999'].join('\n'))).toEqual({ ok: true, order: [671, 672, 673], stuck: null });
  });

  it('reads the stuck line: stop or skip, with or without retries', () => {
    const withStuck = (line: string) => read(`${PLAN}\n\n## If a story gets stuck\n\n${line}\n`);

    expect(withStuck('stop')).toMatchObject({ ok: true, stuck: { action: 'stop', retries: null } });
    expect(withStuck('Skip, retries: 2')).toMatchObject({ ok: true, stuck: { action: 'skip', retries: 2 } });
    expect(withStuck('- `stop retries:0`.')).toMatchObject({ ok: true, stuck: { action: 'stop', retries: 0 } });
    expect(withStuck('skip; retries: 1')).toMatchObject({ ok: true, stuck: { action: 'skip', retries: 1 } });
  });

  it('says there is no Build order', () => {
    expect(problemsOf('## Summary\n\nNothing else.')).toEqual([expect.stringMatching(/^The Plan has no "## Build order" heading\./)]);
  });

  it('says there are two Build orders, or one that lists no story', () => {
    expect(problemsOf('## Build order\n1. #671\n## Build order\n1. #672')).toEqual(['The Plan has 2 "## Build order" headings; it must have one.']);
    expect(problemsOf('## Build order\n\nTo be decided.\n')).toEqual([expect.stringMatching(/^The Build order lists no story\./)]);
  });

  it('names a numbered line with no ID, and a bullet', () => {
    expect(problemsOf('## Build order\n1. #671\n2. The rest\n- #672\n3. #673')).toEqual([
      'The Build order line "2. The rest" does not start with a work item ID, such as `1. #123 Its title`.',
      'The Build order line "- #672" is a bullet: the Build order is a numbered list, such as `1. #123 Its title`.',
      // A story given on a bullet is not in the order.
      '#672 A Feature run starts is an open child story of this Feature, and is not in the Build order.',
    ]);
  });

  it('shortens a long line it quotes', () => {
    const [problem] = problemsOf(`## Build order\n1. ${'x'.repeat(200)}`);
    expect(problem).toContain(`"1. ${'x'.repeat(76)}…"`);
  });

  it('names an ID that is not an open child story, a story left out, and a duplicate, each once', () => {
    expect(problemsOf('## Build order\n1. #671\n2. #999\n3. #671\n4. #671\n5. #999')).toEqual([
      '#999 is in the Build order, and is not one of this Feature\'s open child stories.',
      '#671 is in the Build order more than once.',
      '#672 A Feature run starts is an open child story of this Feature, and is not in the Build order.',
      '#673 Refine on a Feature is an open child story of this Feature, and is not in the Build order.',
    ]);
  });

  it('refuses an order that puts a story before one it has a Predecessor link to, and accepts one that keeps the link', () => {
    const links = [{ before: 671, after: 673 }];

    expect(problemsOf('## Build order\n1. #673\n2. #672\n3. #671', links)).toEqual(['#673 comes before #671 in the Build order, but #673 has a Predecessor link to #671: #671 must be built first.']);
    expect(read('## Build order\n1. #671\n2. #673\n3. #672', links)).toMatchObject({ ok: true });
    // A link to a story that is not in the order is no constraint of its own: the story left out is the problem.
    expect(problemsOf('## Build order\n1. #673\n2. #672', links)).toEqual([expect.stringContaining('#671 State and owner is an open child story')]);
  });

  it('says what is wrong with the stuck section: empty, more than one line, unreadable, or there twice', () => {
    const stuck = (body: string) => problemsOf(`${PLAN}\n\n## If a story gets stuck\n${body}`);

    expect(stuck('')).toEqual([expect.stringMatching(/^The "If a story gets stuck" section has no line under it\./)]);
    expect(stuck('skip\nbecause the stories are independent')).toEqual([expect.stringContaining('section has 2 lines; it must have one')]);
    expect(stuck('carry on regardless')).toEqual([expect.stringContaining('cannot be read: "carry on regardless"')]);
    expect(stuck('skip, retries: many')).toEqual([expect.stringContaining('cannot be read')]);
    expect(problemsOf(`${PLAN}\n## If a story gets stuck\nstop\n## If a story gets stuck\nskip`)).toEqual(['The Plan has 2 "## If a story gets stuck" headings; it may have one.']);
  });

  it('reports the stuck section beside a missing Build order', () => {
    expect(problemsOf('## If a story gets stuck\nmaybe')).toHaveLength(2);
  });

  it('closes a code block only with a fence like the one that opened it', () => {
    const text = ['## Build order', '````', '```', '## Not a heading', '````', '1. #671', '2. #672', '3. #673'].join('\n');
    expect(read(text)).toMatchObject({ ok: true, order: [671, 672, 673] });
  });
});

describe('predecessorLinks', () => {
  it('reads a link from either end, each once, between the given stories only, and no link of a story to itself', () => {
    const children = [
      { id: 671, title: 'A', predecessors: [], successors: [673] },
      { id: 672, title: 'B', predecessors: [671, 999] },
      { id: 673, title: 'C', predecessors: [671, 673] },
      { id: 674, title: 'D' },
    ];

    expect(predecessorLinks(children, [671, 672, 673])).toEqual([
      { before: 671, after: 672 },
      { before: 671, after: 673 },
    ]);
  });
});

describe('the words around the Plan', () => {
  it('says why implement did not start from a Plan it cannot read, and how to approve it again', () => {
    expect(planUnreadableComment('Sigil *Factory*', { id: 901, type: 'Plan' }, ['One.', 'Two.'])).toBe(
      [
        'Sigil \\*Factory\\* did not start **implement**: the Build order in Plan #901 cannot be read.',
        '',
        '- One.',
        '- Two.',
        '',
        'Correct the Plan\'s Description, then approve it again: move Plan #901 to Draft, then back to Approved. The format is in "The Plan\'s fixed part" in docs/using-the-factory.md.',
      ].join('\n'),
    );
  });

  it('names the type, the project and the playbook when plan on a Feature is refused', () => {
    const error = featurePlanTypeMissingError('Contoso Labs', 'Plan');
    expect(error).toContain('"Plan"');
    expect(error).toContain('"Contoso Labs"');
    expect(error).toContain('docs/playbooks/plans.md');
  });
});

describe('a Plan written before Feature runs (review B1)', () => {
  it('says that a Feature is built by a run now, and how to have one', () => {
    expect(planBeforeFeatureRunsComment('Sigil Factory', { id: 91, type: 'Plan' })).toBe(
      [
        'Sigil Factory did not start **implement**: Plan #91 is Approved, but a Feature is now built by a Feature run, which builds its stories one at a time in the order of a Plan with a Build order, and this Feature has no run.',
        '',
        'Add `factory:plan` to the Feature to write its Plan with a Build order; once that Plan is approved, implement starts by itself. The format is in "The Plan\'s fixed part" in docs/using-the-factory.md.',
      ].join('\n'),
    );
  });
});
