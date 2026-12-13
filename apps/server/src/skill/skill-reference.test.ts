// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  ADMIN_REFERENCE,
  ADMIN_SKILL_NAME,
  anchorOf,
  docHeadings,
  fencedLines,
  findSection,
  linkTarget,
  NOT_WRITTEN_YET,
  PLUGIN_SKILLS,
  SETUP_REFERENCE,
  SETUP_SKILL_NAME,
  SKILL_FOLDER,
  SKILL_NAME,
  SKILL_REFERENCE,
  staleReference,
  withSkillLinks,
  withTopLevel,
  writeSkillReference,
  type FoundSection,
  type ReferenceFile,
  type SectionPick,
} from './skill-reference.js';

const GUIDE = 'docs/guide.md';

const page = [
  '# The guide',
  '',
  'How it works.',
  '',
  '## Tags',
  '',
  'The tags people add. See [Approval](#approval) and [the settings](settings.md#limits).',
  '',
  '```',
  '## Not a heading',
  '```',
  '',
  '### Final tags',
  '',
  'Set at the end.',
  '',
  '#### In detail',
  '',
  'More.',
  '',
  '## Approval',
  '',
  'A person approves. See [Final tags](#final-tags).',
  '',
  '',
].join('\n');

const found = (markdown: string, heading: string, take?: 'opening'): FoundSection => {
  const section = findSection(markdown, { heading, take });
  if (section === 'missing' || 'ambiguous' in section) {
    throw new Error(`no section ${heading}`);
  }
  return section;
};

describe('a heading', () => {
  it('gets the anchor Markdown gives it', () => {
    expect(anchorOf("A work item's State")).toBe('a-work-items-state');
    expect(anchorOf('Who the factory acts as, and who reviews its pull requests')).toBe('who-the-factory-acts-as-and-who-reviews-its-pull-requests');
    expect(anchorOf('Warm-ups and `factory:auto`')).toBe('warm-ups-and-factoryauto');
  });

  it('is found with its level, its line and its anchor', () => {
    expect(docHeadings(['# One', 'text', '### Three  ', '#NoSpace', '####### seven'])).toEqual([
      { line: 0, level: 1, text: 'One', anchor: 'one' },
      { line: 2, level: 3, text: 'Three', anchor: 'three' },
    ]);
  });

  it('is not one inside a fenced code block', () => {
    expect(docHeadings(['```sh', '# a comment', '```', '## Real']).map((heading) => heading.text)).toEqual(['Real']);
  });
});

describe('fenced code blocks', () => {
  it('run from a fence to the next fence of the same kind, both lines included', () => {
    expect(fencedLines(['a', '```', 'b', '```', 'c'])).toEqual([false, true, true, true, false]);
    expect(fencedLines(['~~~', 'b', '~~~', 'c'])).toEqual([true, true, true, false]);
  });

  it('are closed only by a fence as long, of the same mark, with nothing after it', () => {
    expect(fencedLines(['````', '```', '~~~~', '```` js', '````', 'out'])).toEqual([true, true, true, true, true, false]);
  });

  it('may be indented, as in a list', () => {
    expect(fencedLines(['1. Step', '   ```sh', '   # not a heading', '   ```', 'after'])).toEqual([false, true, true, true, false]);
  });

  it('run to the end of the page when they are never closed', () => {
    expect(fencedLines(['```', 'a', 'b'])).toEqual([true, true, true]);
  });
});

describe('finding a section by its heading', () => {
  it('takes it with its subsections, to the next heading of its level', () => {
    const section = found(page, 'Tags');
    expect(section.heading).toEqual({ line: 4, level: 2, text: 'Tags', anchor: 'tags' });
    expect(section.lines[0]).toBe('## Tags');
    expect(section.lines.at(-1)).toBe('More.');
    expect(section.headings.map((heading) => [heading.line, heading.text])).toEqual([
      [0, 'Tags'],
      [8, 'Final tags'],
      [12, 'In detail'],
    ]);
  });

  it('takes a subsection whatever its level, and stops at a heading above it', () => {
    const section = found(page, 'Final tags');
    expect(section.lines).toEqual(['### Final tags', '', 'Set at the end.', '', '#### In detail', '', 'More.']);
  });

  it('takes only what comes before the first subheading when asked for the opening', () => {
    const section = found(page, 'Tags', 'opening');
    expect(section.lines.at(-1)).toBe('```');
    expect(section.lines).not.toContain('### Final tags');
    expect(section.headings).toHaveLength(1);
  });

  it('takes the last section to the end of the page, without the blank lines at its end', () => {
    expect(found(page, 'Approval').lines).toEqual(['## Approval', '', 'A person approves. See [Final tags](#final-tags).']);
    expect(found('## Only\n\n', 'Only').lines).toEqual(['## Only']);
  });

  it('says a heading is missing, and does not take one from a code block', () => {
    expect(findSection(page, { heading: 'Limits' })).toBe('missing');
    expect(findSection(page, { heading: 'Not a heading' })).toBe('missing');
  });

  it('says where a heading is when the page has it more than once', () => {
    expect(findSection('## Tags\n\na\n\n### Tags\n', { heading: 'Tags' })).toEqual({ ambiguous: [1, 5] });
  });
});

describe('moving a section to a level', () => {
  it('moves every heading by as much as its first', () => {
    expect(withTopLevel(found(page, 'Final tags'), 2)).toEqual(['## Final tags', '', 'Set at the end.', '', '### In detail', '', 'More.']);
    expect(withTopLevel(found(page, 'Tags'), 2)).toEqual(found(page, 'Tags').lines);
  });

  it('keeps to the six levels there are', () => {
    expect(withTopLevel(found('# A\n\n## B\n\n###### C', 'A'), 3)).toEqual(['### A', '', '#### B', '', '###### C']);
    expect(withTopLevel(found('### A\n\n#### B', 'A'), 1)).toEqual(['# A', '', '## B']);
  });
});

describe('where a link leads', () => {
  it('is the same page for an anchor alone', () => {
    expect(linkTarget(GUIDE, '#approval')).toEqual({ path: GUIDE, anchor: 'approval' });
  });

  it('is a path from the root of the repo for a page beside it, below it or above it', () => {
    expect(linkTarget(GUIDE, 'settings.md#limits')).toEqual({ path: 'docs/settings.md', anchor: 'limits' });
    expect(linkTarget(GUIDE, './playbooks/plans.md')).toEqual({ path: 'docs/playbooks/plans.md', anchor: '' });
    expect(linkTarget('docs/playbooks/plans.md', '../using-the-factory.md#plan-approval')).toEqual({ path: 'docs/using-the-factory.md', anchor: 'plan-approval' });
    expect(linkTarget(GUIDE, '../CLAUDE.md')).toEqual({ path: 'CLAUDE.md', anchor: '' });
  });

  it('is nowhere in the repo for an address', () => {
    expect(linkTarget(GUIDE, 'https://dev.azure.com/my-org')).toBeNull();
    expect(linkTarget(GUIDE, 'mailto:someone@example.com')).toBeNull();
    expect(linkTarget(GUIDE, '//example.com/page')).toBeNull();
  });
});

describe('links in a file of the skill', () => {
  const placed = new Map([
    [`${GUIDE}#approval`, 'approvals.md'],
    [`${GUIDE}#final-tags`, 'tags.md'],
    ['docs/settings.md#limits', 'limits.md'],
  ]);
  const links = (text: string) => withSkillLinks(text.split('\n'), GUIDE, 'tags.md', placed).join('\n');

  it('lead to the file that has the section, or stay in the file', () => {
    expect(links('See [Approval](#approval).')).toBe('See [Approval](approvals.md#approval).');
    expect(links('See [Final tags](#final-tags).')).toBe('See [Final tags](#final-tags).');
    expect(links('See [limits](settings.md#limits).')).toBe('See [limits](limits.md#limits).');
  });

  it('become text with the path of the page for what the skill does not have', () => {
    expect(links('See [Retention](#retention) and [the dashboard](dashboard.md).')).toBe('See Retention (`docs/guide.md#retention`) and the dashboard (`docs/dashboard.md`).');
    expect(links('The [plans playbook](playbooks/plans.md#settings).')).toBe('The plans playbook (`docs/playbooks/plans.md#settings`).');
  });

  it('are found when their words wrap onto the next line', () => {
    expect(links('A [rerun with\n  feedback](#approval) and a [rerun\n  again](#retention).')).toBe('A [rerun with\n  feedback](approvals.md#approval) and a rerun\n  again (`docs/guide.md#retention`).');
  });

  it('leave out a screenshot on a line of its own, with one blank line beside it, outside code', () => {
    expect(links('Open Health.\n\n![The Health screen](images/health.png)\n\nThen pause.')).toBe('Open Health.\n\nThen pause.');
    expect(links('1. Sign in.\n\n   ![Sign-in](../images/sign-in.png)\n2. Done.')).toBe('1. Sign in.\n2. Done.');
    expect(links('Open Health.\n\n![The Health screen](images/health.png)')).toBe('Open Health.');
    expect(links('![Alone](images/health.png)')).toBe('');
    expect(links('```\n![kept](images/x.png)\n```')).toBe('```\n![kept](images/x.png)\n```');
  });

  it('are left alone when they leave the repo, show an image or are in a code block', () => {
    expect(links('[Azure DevOps](https://dev.azure.com) ![a mockup](mockup.png)')).toBe('[Azure DevOps](https://dev.azure.com) ![a mockup](mockup.png)');
    expect(links('before [a](#retention)\n```\n[b](#retention)\n```\nafter [c](#approval)')).toBe('before a (`docs/guide.md#retention`)\n```\n[b](#retention)\n```\nafter [c](approvals.md#approval)');
  });
});

describe('writing the reference', () => {
  const reference: ReferenceFile[] = [
    { file: 'tags.md', title: 'The tags', about: 'What each tag does.', sections: [{ doc: GUIDE, heading: 'Tags', take: 'opening' }, { doc: GUIDE, heading: 'Final tags' }] },
    { file: 'approvals.md', title: 'Approvals', about: 'How a plan is approved.', sections: [{ doc: GUIDE, heading: 'Approval' }] },
  ];
  const docs = { [GUIDE]: page };

  it('writes one file a topic, from the sections named, in order', () => {
    const { files, problems, warnings } = writeSkillReference(docs, reference, []);
    expect(problems).toEqual([]);
    expect(warnings).toEqual([]);
    expect(Object.keys(files)).toEqual(['tags.md', 'approvals.md']);
    expect(files['tags.md']).toBe(
      [
        '<!-- Generated by `npm run skill:docs` from docs/guide.md in the Sigil Factory repo. Do not edit this file: change the docs and run the command again. -->',
        '',
        '# The tags',
        '',
        'What each tag does.',
        '',
        "This file is written from the factory's docs (`docs/guide.md`), section by section. A path in round brackets, such as `docs/settings.md#safety-critical`, names a page of those docs that is not part of this skill: it is in the factory's repo.",
        '',
        'Contents:',
        '',
        '- [Tags](#tags)',
        '- [Final tags](#final-tags)',
        '',
        '## Tags',
        '',
        'The tags people add. See [Approval](approvals.md#approval) and the settings (`docs/settings.md#limits`).',
        '',
        '```',
        '## Not a heading',
        '```',
        '',
        '## Final tags',
        '',
        'Set at the end.',
        '',
        '### In detail',
        '',
        'More.',
        '',
      ].join('\n'),
    );
  });

  it('gives a file of one section no list of contents, and links it to the file that has the section it names', () => {
    const { files } = writeSkillReference(docs, reference, []);
    expect(files['approvals.md']).not.toContain('Contents:');
    expect(files['approvals.md']).toContain('See [Final tags](tags.md#final-tags).');
    expect(files['approvals.md']!.endsWith('tags).\n')).toBe(true);
  });

  it('names every page a file is written from', () => {
    const two: ReferenceFile[] = [{ file: 'both.md', title: 'Both', about: 'Two pages.', sections: [{ doc: GUIDE, heading: 'Approval' }, { doc: 'docs/settings.md', heading: 'Limits' }] }];
    const { files, problems } = writeSkillReference({ ...docs, 'docs/settings.md': '# Settings\n\n## Limits\n\nSee [Approval](using.md#approval) and [the guide](guide.md#approval).\n' }, two, []);
    expect(problems).toEqual([]);
    expect(files['both.md']).toContain('from docs/guide.md, docs/settings.md in the Sigil Factory repo');
    expect(files['both.md']).toContain("the factory's docs (`docs/guide.md`, `docs/settings.md`)");
    expect(files['both.md']).toContain('See Approval (`docs/using.md#approval`) and [the guide](#approval).');
  });

  it('fails, naming the heading and the file, when a heading is not on the page', () => {
    const { problems, warnings } = writeSkillReference(docs, [{ file: 'limits.md', title: 'Limits', about: 'The limits.', sections: [{ doc: GUIDE, heading: 'Limits' }] }], ['Something else']);
    expect(warnings).toEqual([]);
    expect(problems).toEqual([
      "docs/guide.md has no heading \"Limits\", which the skill's reference/limits.md is written from. Put the heading back, or change SKILL_REFERENCE in apps/server/src/skill/skill-reference.ts.",
    ]);
  });

  it('fails when a page is not there, and when a heading is on its page twice', () => {
    const { problems } = writeSkillReference({ [GUIDE]: `${page}\n### Approval\n` }, [
      { file: 'a.md', title: 'A', about: 'A.', sections: [{ doc: 'docs/gone.md', heading: 'Limits' }, { doc: GUIDE, heading: 'Approval' }] },
    ]);
    expect(problems).toEqual([
      "docs/gone.md is not there, and the skill's reference/a.md is written from it. Put the page back, or change SKILL_REFERENCE in apps/server/src/skill/skill-reference.ts.",
      "docs/guide.md has the heading \"Approval\" 2 times, on lines 21 and 26. The skill's reference/a.md takes the section by its heading, so it must be there once.",
    ]);
  });

  it('only warns about a Feature-run heading that is not written yet, and says so in the file', () => {
    const pending: ReferenceFile[] = [{ file: 'feature-runs.md', title: 'Feature runs', about: 'A whole Feature.', sections: [{ doc: GUIDE, heading: 'Approval' }, { doc: GUIDE, heading: 'Running a whole Feature' }] }];
    const { files, problems, warnings } = writeSkillReference(docs, pending, ['Running a whole Feature']);
    expect(problems).toEqual([]);
    expect(warnings).toEqual([
      "docs/guide.md has no heading \"Running a whole Feature\" yet, so the skill's reference/feature-runs.md is written without it. It is on the list of Feature-run sections that are not written yet (NOT_WRITTEN_YET in apps/server/src/skill/skill-reference.ts).",
    ]);
    expect(files['feature-runs.md']).toContain("**Not in the docs yet:** \"Running a whole Feature\". The factory's docs do not cover this yet. Say so when asked about it, and do not guess.");
    expect(files['feature-runs.md']).toContain('## Approval');
    expect(files['feature-runs.md']).not.toContain('Contents:');
  });

  it('names several that are not written yet together', () => {
    const pending: ReferenceFile[] = [{ file: 'feature-runs.md', title: 'Feature runs', about: 'A whole Feature.', sections: [{ doc: GUIDE, heading: 'One' }, { doc: GUIDE, heading: 'Two' }] }];
    const { files, warnings } = writeSkillReference(docs, pending, ['One', 'Two']);
    expect(warnings).toHaveLength(2);
    expect(files['feature-runs.md']).toContain("**Not in the docs yet:** \"One\", \"Two\". The factory's docs do not cover these yet. Say so when asked about them, and do not guess.");
  });

  it('gives a section the title it is given, in its heading, in the contents and in the links that lead to it', () => {
    const linux = '# Linux\n\n## First sign-in\n\nPrint the code.\n\n## Day to day\n\nSee [the first sign-in](#first-sign-in).\n';
    const macos = '# macOS\n\n## First sign-in\n\nPrint it here.\n';
    const titled: ReferenceFile[] = [
      {
        file: 'sign-in.md',
        title: 'Signing in',
        about: 'Each platform.',
        sections: [
          { doc: 'docs/linux.md', heading: 'First sign-in', title: 'On Linux' },
          { doc: 'docs/macos.md', heading: 'First sign-in', title: 'On macOS' },
        ],
      },
      { file: 'daily.md', title: 'Daily', about: 'Day to day.', sections: [{ doc: 'docs/linux.md', heading: 'Day to day' }] },
    ];
    const { files, problems } = writeSkillReference({ 'docs/linux.md': linux, 'docs/macos.md': macos }, titled, []);
    expect(problems).toEqual([]);
    expect(files['sign-in.md']).toContain('- [On Linux](#on-linux)\n- [On macOS](#on-macos)\n');
    expect(files['sign-in.md']).toContain('## On Linux\n\nPrint the code.\n\n## On macOS\n\nPrint it here.\n');
    expect(files['sign-in.md']).not.toContain('First sign-in');
    expect(files['daily.md']).toContain('See [the first sign-in](sign-in.md#on-linux).');
  });

  it('fails, naming the list, when one file would have the same heading twice', () => {
    const pages = { 'docs/linux.md': '## First sign-in\n\nOne.\n', 'docs/macos.md': '## First sign-in\n\nTwo.\n' };
    const linux: SectionPick = { doc: 'docs/linux.md', heading: 'First sign-in' };
    const macos: SectionPick = { doc: 'docs/macos.md', heading: 'First sign-in' };
    const twice = (sections: SectionPick[]): ReferenceFile[] => [{ file: 'sign-in.md', title: 'Signing in', about: 'Each platform.', sections }];
    expect(writeSkillReference(pages, twice([linux, macos]), [], 'SETUP_REFERENCE').problems).toEqual([
      'The skill\'s reference/sign-in.md would have the heading "First sign-in" twice, from docs/linux.md and docs/macos.md, and a link leads only to the first. Give one a title of its own in SETUP_REFERENCE in apps/server/src/skill/skill-reference.ts.',
    ]);
    expect(writeSkillReference(pages, twice([linux, { ...macos, title: 'On macOS' }]), []).problems).toEqual([]);
  });

  it('names the list a missing heading is wanted by', () => {
    const { problems } = writeSkillReference(docs, [{ file: 'limits.md', title: 'Limits', about: 'The limits.', sections: [{ doc: GUIDE, heading: 'Limits' }] }], [], 'ADMIN_REFERENCE');
    expect(problems).toEqual([
      "docs/guide.md has no heading \"Limits\", which the skill's reference/limits.md is written from. Put the heading back, or change ADMIN_REFERENCE in apps/server/src/skill/skill-reference.ts.",
    ]);
  });

  it('takes in a section that was not written yet once the page has its heading', () => {
    const pending: ReferenceFile[] = [{ file: 'feature-runs.md', title: 'Feature runs', about: 'A whole Feature.', sections: [{ doc: GUIDE, heading: 'Approval' }, { doc: GUIDE, heading: 'Running a whole Feature' }] }];
    const { files, warnings } = writeSkillReference({ [GUIDE]: `${page}\n### Running a whole Feature\n\nFrom the first tag.\n` }, pending, ['Running a whole Feature']);
    expect(warnings).toEqual([]);
    expect(files['feature-runs.md']).not.toContain('Not in the docs yet');
    expect(files['feature-runs.md']).toContain('- [Running a whole Feature](#running-a-whole-feature)');
    expect(files['feature-runs.md']).toContain('## Running a whole Feature\n\nFrom the first tag.\n');
  });
});

describe("the skill's own reference", () => {
  it('is in the skill folder, one topic a Markdown file, each under a name of its own', () => {
    expect(SKILL_FOLDER).toBe('skills/sigil-factory-work-items');
    // What a skill's name may be: lower-case letters, digits and hyphens, 64 characters at most.
    expect(SKILL_NAME).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(SKILL_NAME.length).toBeLessThanOrEqual(64);
    const names = SKILL_REFERENCE.map((entry) => entry.file);
    expect(new Set(names).size).toBe(names.length);
    for (const entry of SKILL_REFERENCE) {
      expect(entry.file).toMatch(/^[a-z][a-z-]*\.md$/);
      expect(entry.title).not.toBe('');
      expect(entry.about).not.toBe('');
    }
  });

  it('takes each section once', () => {
    const picks = SKILL_REFERENCE.flatMap((entry) => entry.sections.map((pick) => `${pick.doc}#${pick.heading}`));
    expect(new Set(picks).size).toBe(picks.length);
  });

  it('has a section that is written in every file, and uses every heading on the not-written-yet list', () => {
    for (const entry of SKILL_REFERENCE) {
      expect(entry.sections.some((pick) => !NOT_WRITTEN_YET.includes(pick.heading))).toBe(true);
    }
    const headings = SKILL_REFERENCE.flatMap((entry) => entry.sections.map((pick) => pick.heading));
    for (const heading of NOT_WRITTEN_YET) {
      expect(headings).toContain(heading);
    }
  });

  it('is written from pages that have the headings, and fails for one that is gone', () => {
    const everything = SKILL_REFERENCE.flatMap((entry) => entry.sections.filter((pick) => !NOT_WRITTEN_YET.includes(pick.heading)));
    const guide = (without: string) => everything.filter((pick) => pick.heading !== without).map((pick) => `## ${pick.heading}\n\nText.\n`).join('\n');
    const whole = writeSkillReference({ 'docs/using-the-factory.md': guide('') });
    expect(whole.problems).toEqual([]);
    expect(whole.warnings).toHaveLength(NOT_WRITTEN_YET.length);
    expect(Object.keys(whole.files)).toEqual(SKILL_REFERENCE.map((entry) => entry.file));
    expect(writeSkillReference({ 'docs/using-the-factory.md': guide('Plan approval') }).problems).toEqual([
      "docs/using-the-factory.md has no heading \"Plan approval\", which the skill's reference/approvals.md is written from. Put the heading back, or change SKILL_REFERENCE in apps/server/src/skill/skill-reference.ts.",
    ]);
  });
});

describe("the plugin's skills", () => {
  it('are the work item skill first, then setup and admin, each under a name a skill may have', () => {
    expect(PLUGIN_SKILLS.map((skill) => skill.name)).toEqual([SKILL_NAME, SETUP_SKILL_NAME, ADMIN_SKILL_NAME]);
    expect(PLUGIN_SKILLS[0]!.reference).toBe(SKILL_REFERENCE);
    for (const skill of PLUGIN_SKILLS) {
      expect(skill.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(skill.name.length).toBeLessThanOrEqual(64);
    }
  });

  it('have each a topic a file, under a name of its own, taking each section once', () => {
    for (const reference of [SETUP_REFERENCE, ADMIN_REFERENCE]) {
      const names = reference.map((entry) => entry.file);
      expect(new Set(names).size).toBe(names.length);
      for (const entry of reference) {
        expect(entry.file).toMatch(/^[a-z][a-z-]*\.md$/);
      }
      const picks = reference.flatMap((entry) => entry.sections.map((pick) => `${pick.doc}#${pick.heading}`));
      expect(new Set(picks).size).toBe(picks.length);
    }
  });

  it('are written from the pages their lists name, and fail naming their own list when a heading is gone', () => {
    for (const { reference, list } of PLUGIN_SKILLS.slice(1)) {
      const pages = (without: string) => {
        const docs: Record<string, string> = {};
        for (const pick of reference.flatMap((entry) => entry.sections)) {
          if (pick.heading !== without) {
            docs[pick.doc] = `${docs[pick.doc] ?? ''}## ${pick.heading}\n\nText.\n\n`;
          }
        }
        return docs;
      };
      const whole = writeSkillReference(pages(''), reference, [], list);
      expect(whole.problems).toEqual([]);
      expect(Object.keys(whole.files)).toEqual(reference.map((entry) => entry.file));
      const gone = reference[0]!.sections[0]!;
      expect(writeSkillReference(pages(gone.heading), reference, [], list).problems[0]).toContain(`change ${list} in`);
    }
  });
});

describe('the reference folder', () => {
  const written = { 'tags.md': 'tags\n', 'approvals.md': 'approvals\n' };

  it('is in step when it holds what would be written', () => {
    expect(staleReference(written, { ...written })).toEqual([]);
  });

  it('is stale for a file that differs, one that is missing and one that is no longer written', () => {
    expect(staleReference(written, { 'tags.md': 'old\n', 'limits.md': 'limits\n' })).toEqual([
      'reference/tags.md does not match the docs',
      'reference/approvals.md is missing',
      'reference/limits.md is not written from the docs any more',
    ]);
  });
});
