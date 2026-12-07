// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { checkSkill, frontMatter, linkedFiles, plainYamlBreak, tagsNamed, templateFields, TEMPLATES } from './skill-check.js';

const skill = [
  '---',
  'name: sigil-factory-work-items',
  'description: Writes work items for Sigil Factory. Use when someone writes one.',
  '---',
  '',
  '# Work items',
  '',
  'Read [the tags](reference/tags.md) and fill in [a story](templates/story.md), [a bug](./templates/bug.md) or',
  '[a Feature](templates/feature.md#title). Add `factory:plan` only when asked. See [Azure DevOps](https://dev.azure.com)',
  'and [below](#changing-the-factory).',
  '',
  '## Changing the factory',
  '',
  'The rules are in `CLAUDE.md`.',
].join('\n');

const story = ['A story.', '', '# Title', '', '{The change}', '', '# Description (Markdown)', '', 'Repo: {the repo}', '', '## Why', '', '{Why}', '', '# Acceptance Criteria (Markdown)', '', '- {One thing}'].join('\n');
const bug = ['# Title', '', '{What goes wrong}', '', '# Repro Steps (Markdown)', '', 'Repo: {the repo}', '', '1. {A step}'].join('\n');
const feature = ['# Title', '', '{The Feature}', '', '# Description (Markdown)', '', '{What it is}'].join('\n');

const good = {
  'SKILL.md': skill,
  'templates/story.md': story,
  'templates/bug.md': bug,
  'templates/feature.md': feature,
  'reference/tags.md': '# Tags\n\n`factory:plan` starts the plan stage, and `factory:auto` chains.\n',
};
const withFile = (file: string, text: string) => ({ ...good, [file]: text });

describe('a plain YAML value', () => {
  it('is valid unless YAML would read part of it as something else', () => {
    expect(plainYamlBreak('Writes work items. Use with factory:plan and factory:auto.')).toBeNull();
    expect(plainYamlBreak('Says what a factory: tag does')).toBe('has a colon followed by a space');
    expect(plainYamlBreak('Ends with a colon:')).toBe('has a colon followed by a space');
    expect(plainYamlBreak('Issue #12 and the rest')).toBe('has a `#` after a space, which YAML reads as a comment');
    expect(plainYamlBreak('C# is fine')).toBeNull();
    expect(plainYamlBreak('- a list')).toBe('starts with `-`');
    expect(plainYamlBreak('"quoted"')).toBe('starts with `"`');
  });
});

describe('the front matter of a skill file', () => {
  it('is its name and description, and the instructions follow it', () => {
    expect(frontMatter(skill)).toEqual({
      fields: { name: 'sigil-factory-work-items', description: 'Writes work items for Sigil Factory. Use when someone writes one.' },
      body: skill.split('\n').slice(4).join('\n'),
    });
  });

  it('leaves out a line that is not a field', () => {
    expect(frontMatter('---\nname: a\n  more\n---\nbody')).toEqual({ fields: { name: 'a' }, body: 'body' });
  });

  it('is not there without its two lines', () => {
    expect(frontMatter('# Work items\n')).toBeNull();
    expect(frontMatter('---\nname: a\n')).toBeNull();
  });
});

describe('a template', () => {
  it('has a field for each first-level heading, named without what is in brackets', () => {
    expect(templateFields(story)).toEqual({
      Title: '\n{The change}\n\n',
      Description: '\nRepo: {the repo}\n\n## Why\n\n{Why}\n\n',
      'Acceptance Criteria': '\n- {One thing}\n',
    });
  });

  it('is one of three, and only a Feature names no repo', () => {
    expect(TEMPLATES).toEqual({ 'feature.md': null, 'story.md': 'description', 'bug.md': 'Repro Steps' });
  });
});

describe('what a text links to and names', () => {
  it('is the files of the skill, not addresses or anchors', () => {
    expect(linkedFiles(skill)).toEqual(['reference/tags.md', 'templates/story.md', 'templates/bug.md', 'templates/feature.md']);
  });

  it('is each `factory:` tag once', () => {
    expect(tagsNamed('`factory:plan`, factory:release-notes and `factory:plan` again; factory: tags; the factory/wi-1 branch')).toEqual(['factory:plan', 'factory:release-notes']);
  });
});

describe('checking the skill', () => {
  it('finds nothing wrong with a skill that keeps to the rules', () => {
    expect(checkSkill(good)).toEqual([]);
  });

  it('wants SKILL.md', () => {
    expect(checkSkill({ 'templates/story.md': story })).toEqual(['SKILL.md is missing: a skill is a folder with that file in it.']);
  });

  it('wants the front matter', () => {
    expect(checkSkill(withFile('SKILL.md', skill.split('\n').slice(4).join('\n')))).toEqual(['SKILL.md must start with its front matter: a line `---`, `name:` and `description:`, and a line `---`.']);
  });

  it("wants the folder's name as the skill's name", () => {
    expect(checkSkill(withFile('SKILL.md', skill.replace('name: sigil-factory-work-items', 'name: work-items')))).toEqual(['SKILL.md must have `name: sigil-factory-work-items`, the name of its folder; it has `work-items`.']);
    expect(checkSkill(withFile('SKILL.md', skill.replace('name: sigil-factory-work-items\n', '')))).toEqual(['SKILL.md must have `name: sigil-factory-work-items`, the name of its folder.']);
  });

  it('wants a description that says when to use it, short and with no angle brackets', () => {
    expect(checkSkill(withFile('SKILL.md', skill.replace(/description: .*/, 'description:')))).toEqual(['SKILL.md must have a `description:` on one line, saying what the skill does and when to use it: Claude chooses the skill by it.']);
    expect(checkSkill(withFile('SKILL.md', skill.replace(/description: .*/, `description: ${'a'.repeat(1025)}`)))).toEqual(['SKILL.md: the description must be at most 1024 characters with no angle brackets; it has 1025 characters.']);
    expect(checkSkill(withFile('SKILL.md', skill.replace(/description: .*/, 'description: Use for <work items>.')))).toEqual(['SKILL.md: the description must be at most 1024 characters with no angle brackets; it has 21 characters.']);
  });

  it('wants front matter that is valid YAML, as Claude Code reads it', () => {
    expect(checkSkill(withFile('SKILL.md', skill.replace(/description: .*/, 'description: Explains what a factory: tag does.')))).toEqual([
      'SKILL.md: `description:` is not valid YAML, because its value has a colon followed by a space. Claude Code then loads the skill with no name or description. Reword it.',
    ]);
    expect(checkSkill(withFile('SKILL.md', skill.replace(/description: .*/, 'description: `factory:plan` and `factory:auto`, explained.')))).toEqual([
      'SKILL.md: `description:` is not valid YAML, because its value starts with `` ` ``. Claude Code then loads the skill with no name or description. Reword it.',
    ]);
  });

  it('wants short instructions', () => {
    expect(checkSkill(withFile('SKILL.md', `${skill}\n${'More.\n'.repeat(500)}`))).toEqual(['SKILL.md has 511 lines of instructions; keep it under 500 and move detail to a file it links to.']);
  });

  it('wants every link to lead to a file of the skill, and every file to be linked', () => {
    expect(checkSkill(withFile('SKILL.md', `${skill}\n\nSee [limits](reference/limits.md).`))).toEqual(['SKILL.md links to reference/limits.md, which is not in the skill.']);
    expect(checkSkill(withFile('reference/limits.md', '# Limits\n'))).toEqual(['SKILL.md does not link to reference/limits.md, so Claude would never read it. Link it, or remove the file.']);
  });

  it('wants the pointer to CLAUDE.md', () => {
    expect(checkSkill(withFile('SKILL.md', skill.replace('`CLAUDE.md`', 'the repo')))).toEqual(['SKILL.md must point to CLAUDE.md for the rules on changing the factory itself.']);
  });

  it('wants the three templates', () => {
    const rest = Object.fromEntries(Object.entries(good).filter(([file]) => file !== 'templates/bug.md'));
    expect(checkSkill(rest)).toEqual(['SKILL.md links to templates/bug.md, which is not in the skill.', 'templates/bug.md is missing.']);
  });

  it('wants placeholders in braces, not in angle brackets', () => {
    expect(checkSkill(withFile('templates/story.md', story.replace('{The change}', '<The change>')))).toEqual([
      'templates/story.md has `<The change>`: Azure DevOps drops text in angle brackets from a work item\'s fields. Write a placeholder in braces.',
    ]);
    expect(checkSkill(withFile('templates/feature.md', '# Title\n\nThe Feature\n'))).toEqual(["templates/feature.md has no placeholder in braces, such as `{the repo's name}`, for Claude to fill in."]);
  });

  it("wants a story's repo in its Description, where the factory reads it", () => {
    expect(checkSkill(withFile('templates/story.md', story.replace('Repo: {the repo}', 'For {the repo}')))).toEqual([
      "templates/story.md must name the repo in its Description, under a heading `# Description`, on a line the factory reads, such as `Repo: {the repo's name}`.",
    ]);
    expect(checkSkill(withFile('templates/story.md', '# Title\n\n{The change}\n\n# Repro Steps\n\nRepo: {the repo}\n'))).toEqual([
      "templates/story.md must name the repo in its Description, under a heading `# Description`, on a line the factory reads, such as `Repo: {the repo's name}`; it names one in its Repro Steps.",
    ]);
  });

  it("wants a bug's repo in its Repro Steps", () => {
    expect(checkSkill(withFile('templates/bug.md', bug.replace('# Repro Steps (Markdown)', '# Description (Markdown)')))).toEqual([
      "templates/bug.md must name the repo in its Repro Steps, under a heading `# Repro Steps`, on a line the factory reads, such as `Repo: {the repo's name}`; it names one in its Description.",
    ]);
  });

  it('wants no repo on a Feature for a Feature run', () => {
    expect(checkSkill(withFile('templates/feature.md', `${feature}\n\nRepo: {the repo}\n`))).toEqual([
      "templates/feature.md names a repo in its Description: a Feature run reads the repo from the Feature's stories, not from the Feature.",
    ]);
    expect(checkSkill(withFile('templates/feature.md', `${feature}\n\n# Repro Steps\n\nRepo: {the repo}\n`))).toEqual([
      "templates/feature.md names a repo in its Repro Steps: a Feature run reads the repo from the Feature's stories, not from the Feature.",
    ]);
  });

  it('wants only the tags the docs name', () => {
    expect(checkSkill(withFile('templates/story.md', `${story}\n\nTag it \`factory:build\` or \`factory:auto\`.`))).toEqual([
      'templates/story.md names `factory:build`, which the docs the skill is written from do not name. Use the tags the docs give.',
    ]);
    expect(checkSkill(withFile('reference/tags.md', '# Tags\n'))).toEqual(['SKILL.md names `factory:plan`, which the docs the skill is written from do not name. Use the tags the docs give.']);
  });
});
