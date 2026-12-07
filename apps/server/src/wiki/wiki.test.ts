// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { buildWiki, darkTwin, DEVELOPER_GUIDES, documentationTable, headingAnchor, mapLinks, pageName, resolvePath, sections, WIKI_GROUPS, withDarkTwins } from './wiki.js';

const REPO = 'https://github.com/Sigil-Suite/sigil-factory';
const SOURCES = WIKI_GROUPS.flatMap((group) => group.pages.map((page) => page.source));

/** A guide for every page, saying only its name, and a README listing them all. */
function repository(changes: Record<string, string> = {}, extraFiles: string[] = []) {
  const guides: Record<string, string> = Object.fromEntries([...SOURCES, ...DEVELOPER_GUIDES].map((source) => [source, `# ${source}\n\nAbout ${source}.\n`]));
  guides['README.md'] = ['# Sigil Factory', '', '| Page | What is in it |', '|---|---|', ...SOURCES.map((source) => `| [${source}](${source}) | What ${source} says |`)].join('\n');
  Object.assign(guides, changes);
  const files = new Set([...Object.keys(guides), 'deploy/install.sh', 'deploy/systemd/sigil-factory.service', 'CLAUDE.md', 'docs/images/jobs.png', ...extraFiles]);
  // The screenshot is shown, so that it is not reported unless a test means it to be.
  guides['docs/dashboard.md'] ??= '';
  if (!changes['docs/dashboard.md']) {
    guides['docs/dashboard.md'] = '# The dashboard\n\n![Jobs](images/jobs.png)\n';
  }
  return { guides, files, commit: '0123456789abcdef0123456789abcdef01234567' };
}

describe('names and anchors', () => {
  it('names a page as GitHub shows it, without the characters a file name may not hold', () => {
    expect(pageName('Setting up and troubleshooting')).toBe('Setting-up-and-troubleshooting');
    expect(pageName('Playbook: Linux / WSL2?')).toBe('Playbook-Linux-WSL2');
  });

  it('gives a heading the anchor GitHub gives it, counting repeats', () => {
    const seen = new Map<string, number>();
    expect(headingAnchor('Plans as work items', seen)).toBe('plans-as-work-items');
    expect(headingAnchor('`factory:auto` on a Feature', seen)).toBe('factoryauto-on-a-feature');
    expect(headingAnchor('[Retention](x.md) **holds**', seen)).toBe('retention-holds');
    expect(headingAnchor('Plans as work items', seen)).toBe('plans-as-work-items-1');
    expect(headingAnchor('Plans as work items', seen)).toBe('plans-as-work-items-2');
  });

  it('resolves a relative link from the guide that holds it', () => {
    expect(resolvePath('docs/playbooks/linux.md', '../settings.md')).toBe('docs/settings.md');
    expect(resolvePath('docs/playbooks/linux.md', './setting-up.md')).toBe('docs/playbooks/setting-up.md');
    expect(resolvePath('docs/installing.md', '../deploy//install.sh')).toBe('deploy/install.sh');
    expect(resolvePath('docs/installing.md', '../../x.md')).toBeNull();
  });
});

describe('reading a guide', () => {
  it('changes the links outside code only', () => {
    const text = ['See [a](a.md) and ![b](images/b.png), not `[c](c.md)`.', '```', '[d](d.md)', '```', '[e](e.md)'].join('\n');
    expect(mapLinks(text, (target) => target.toUpperCase())).toBe(['See [a](A.MD) and ![b](IMAGES/B.PNG), not `[c](c.md)`.', '```', '[d](d.md)', '```', '[e](E.MD)'].join('\n'));
  });

  it('ends a fence only with a marker like its own', () => {
    const text = ['````', '```', '[x](x.md)', '````', '[y](y.md)'].join('\n');
    expect(mapLinks(text, () => 'Z')).toBe(['````', '```', '[x](x.md)', '````', '[y](Z)'].join('\n'));
  });

  it('lists the second-level headings outside code, anchored as GitHub anchors them', () => {
    const text = ['## First `step`', '### Inside', '```', '## Not a heading', '```', '## Inside'].join('\n');
    expect(sections(text)).toEqual([
      { title: 'First step', anchor: 'first-step' },
      { title: 'Inside', anchor: 'inside-1' },
    ]);
  });

  it('reads what the README says each guide holds', () => {
    expect(documentationTable('| Page | What |\n|---|---|\n| [docs/a.md](docs/a.md) | The a guide |\n| other | row |')).toEqual(new Map([['docs/a.md', 'The a guide']]));
  });
});

describe('building the wiki', () => {
  it('makes a page for each guide, with a home page, a sidebar and a footer', () => {
    const wiki = buildWiki(repository());
    expect(wiki.problems).toEqual([]);
    expect(Object.keys(wiki.pages).sort()).toEqual([...WIKI_GROUPS.flatMap((group) => group.pages.map((page) => `${pageName(page.title)}.md`)), 'Home.md', '_Footer.md', '_Sidebar.md'].sort());
    expect(wiki.pages['Installing.md']).toBe('About docs/installing.md.\n');
    expect(wiki.pages['Home.md']).toContain('- [Linux and WSL2](Linux-and-WSL2): What docs/playbooks/linux.md says');
    expect(wiki.pages['Home.md']).toContain(`[testing.md](${REPO}/blob/main/docs/testing.md)`);
    expect(wiki.pages['_Sidebar.md']).toContain('**Getting started**\n\n- [Installing](Installing)\n');
    expect(wiki.pages['_Footer.md']).toContain('at 0123456');
    expect(wiki.images).toEqual(['docs/images/jobs.png']);
    expect(wiki.pages['The-dashboard.md']).toBe('![Jobs](images/jobs.png)\n');
  });

  it('points each link where a reader of the wiki can follow it', () => {
    const guide = [
      '# Playbook',
      '',
      'See [settings](../settings.md#time-zone), [setting up](setting-up.md), [testing](../testing.md#tiers),',
      '[the installer](../../deploy/install.sh), [systemd](../../deploy/systemd), [rules](../../CLAUDE.md),',
      '[a heading](#upgrade), [the site](https://example.com) and ![a picture](../images/jobs.png).',
    ].join('\n');
    const wiki = buildWiki(repository({ 'docs/playbooks/linux.md': guide }));
    expect(wiki.problems).toEqual([]);
    expect(wiki.pages['Linux-and-WSL2.md']).toBe(
      [
        'See [settings](Settings#time-zone), [setting up](Setting-up-and-troubleshooting), [testing](' + REPO + '/blob/main/docs/testing.md#tiers),',
        `[the installer](${REPO}/blob/main/deploy/install.sh), [systemd](${REPO}/tree/main/deploy/systemd), [rules](${REPO}/blob/main/CLAUDE.md),`,
        '[a heading](#upgrade), [the site](https://example.com) and ![a picture](images/jobs.png).',
        '',
      ].join('\n'),
    );
  });

  it('opens a long page with a list of its sections', () => {
    const wiki = buildWiki(repository({ 'docs/api.md': '# Dashboard API\n\n## Jobs\n\n## Work items\n\n## Settings\n' }));
    expect(wiki.pages['Dashboard-API.md']).toBe('**On this page:** [Jobs](#jobs) · [Work items](#work-items) · [Settings](#settings)\n\n## Jobs\n\n## Work items\n\n## Settings\n');
  });

  it('reports a link that leads nowhere, in a wiki page or a guide left in the repository', () => {
    const wiki = buildWiki(repository({ 'docs/installing.md': '# Installing\n\n[gone](gone.md) and [out](../../../x.md)\n', 'docs/testing.md': '# Testing\n\n![old](images/old.png)\n' }));
    expect(wiki.problems).toEqual([
      'docs/testing.md links to images/old.png, which is not in the repository.',
      'docs/installing.md links to gone.md, which is not in the repository.',
      'docs/installing.md links to ../../../x.md, which is not in the repository.',
    ]);
  });

  it('reports a screenshot no guide shows', () => {
    const wiki = buildWiki(repository({}, ['docs/images/unused.png']));
    expect(wiki.problems).toEqual(['docs/images/unused.png is not shown by any guide. Show it, or remove it and its picture in e2e/screenshots.']);
  });

  it('counts a screenshot shown only by a guide left in the repository as shown, without copying its link', () => {
    const wiki = buildWiki(repository({ 'docs/dashboard.md': '# The dashboard\n', 'docs/internals.md': '# Internals\n\n![Jobs](images/jobs.png)\n' }));
    expect(wiki.problems).toEqual([]);
    expect(wiki.images).toEqual(['docs/images/jobs.png']);
  });

  it('reports a guide the README lists that is placed nowhere, and a page whose guide is missing', () => {
    const { guides, files, commit } = repository();
    guides['README.md'] += '\n| [docs/new.md](docs/new.md) | Something new |';
    delete guides['docs/api.md'];
    expect(buildWiki({ guides, files: new Set([...files, 'docs/new.md']), commit }).problems).toEqual([
      'README.md lists docs/new.md, which is neither a page of the wiki nor a developer\'s guide: add it to WIKI_GROUPS or DEVELOPER_GUIDES in apps/server/src/wiki/wiki.ts.',
      'docs/api.md is missing: the wiki\'s page "Dashboard API" is made from it.',
    ]);
  });

  it('lists every guide without a description when the README has no table', () => {
    const { guides, files, commit } = repository();
    delete guides['README.md'];
    const wiki = buildWiki({ guides, files, commit });
    expect(wiki.problems).toEqual([]);
    expect(wiki.pages['Home.md']).toContain('- [Installing](Installing)\n');
  });
});

describe('pictures in the dark theme', () => {
  it('names a dark twin beside its light picture', () => {
    expect(darkTwin('images/jobs.png')).toBe('images/jobs-dark.png');
  });

  it('shows the twin of the reader\'s theme where there is one, outside code', () => {
    const text = ['   ![The "Jobs" screen](images/jobs.png)', '![Users](images/users.png)', '```', '![Jobs](images/jobs.png)', '```'].join('\n');
    expect(withDarkTwins(text, (image) => image === 'images/jobs.png')).toBe(
      [
        '   <picture><source media="(prefers-color-scheme: dark)" srcset="https://github.com/Sigil-Suite/sigil-factory/wiki/images/jobs-dark.png"><img alt="The &quot;Jobs&quot; screen" src="images/jobs.png"></picture>',
        '![Users](images/users.png)',
        '```',
        '![Jobs](images/jobs.png)',
        '```',
      ].join('\n'),
    );
  });

  it('copies a dark twin into the wiki with its light picture, and counts it as shown', () => {
    const wiki = buildWiki(repository({}, ['docs/images/jobs-dark.png']));
    expect(wiki.problems).toEqual([]);
    expect(wiki.images).toEqual(['docs/images/jobs-dark.png', 'docs/images/jobs.png']);
    expect(wiki.pages['The-dashboard.md']).toBe('<picture><source media="(prefers-color-scheme: dark)" srcset="https://github.com/Sigil-Suite/sigil-factory/wiki/images/jobs-dark.png"><img alt="Jobs" src="images/jobs.png"></picture>\n');
  });

  it('counts a dark twin as shown where only a guide left in the repository shows its light picture', () => {
    const wiki = buildWiki(repository({ 'docs/dashboard.md': '# The dashboard\n', 'docs/internals.md': '# Internals\n\n![Jobs](images/jobs.png)\n' }, ['docs/images/jobs-dark.png']));
    expect(wiki.problems).toEqual([]);
  });

  it('still reports a dark picture whose light one is shown nowhere', () => {
    const wiki = buildWiki(repository({}, ['docs/images/old-dark.png']));
    expect(wiki.problems).toEqual(['docs/images/old-dark.png is not shown by any guide. Show it, or remove it and its picture in e2e/screenshots.']);
  });
});

describe('the home page', () => {
  it('opens with the Jobs screen in the reader\'s theme, when there is a picture of it', () => {
    const wiki = buildWiki(repository({}, ['docs/images/jobs-dark.png']));
    expect(wiki.pages['Home.md']).toContain(`\n\n<picture><source media="(prefers-color-scheme: dark)" srcset="https://github.com/Sigil-Suite/sigil-factory/wiki/images/jobs-dark.png"><img alt="The dashboard's Jobs screen`);
  });

  it('has no picture when there is none of the Jobs screen', () => {
    const { guides, files, commit } = repository({ 'docs/dashboard.md': '# The dashboard\n' });
    files.delete('docs/images/jobs.png');
    const wiki = buildWiki({ guides, files, commit });
    expect(wiki.problems).toEqual([]);
    expect(wiki.pages['Home.md']).not.toContain('images/');
    expect(wiki.images).toEqual([]);
  });
});

describe('the Sigil branding', () => {
  it('opens the home page with the banner and the sidebar with the icon, and copies both', () => {
    const wiki = buildWiki(repository({}, ['docs/wiki/banner.png', 'docs/wiki/icon.png']));
    expect(wiki.pages['Home.md']!.startsWith('![Sigil Factory: tag a work item, get a pull request](images/banner.png)\n\n')).toBe(true);
    expect(wiki.pages['_Sidebar.md']!.startsWith('<p align="center"><a href="Home"><img src="images/icon.png" alt="Sigil Factory" width="72"></a></p>\n\n**[Home](Home)**')).toBe(true);
    expect(wiki.images).toEqual(['docs/images/jobs.png', 'docs/wiki/banner.png', 'docs/wiki/icon.png']);
  });

  it('leaves them out when they have not been drawn', () => {
    const wiki = buildWiki(repository());
    expect(wiki.pages['Home.md']!.startsWith('Sigil Factory is')).toBe(true);
    expect(wiki.pages['_Sidebar.md']!.startsWith('**[Home](Home)**')).toBe(true);
  });
});
