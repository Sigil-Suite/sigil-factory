// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { gitSourceOf, githubUrl, readDeclaration } from './declaration.js';

const settings = (value: unknown) => JSON.stringify(value);

describe('readDeclaration', () => {
  it('reads each plugin turned on, in order, with its marketplace from GitHub or a git address, and leaves out those turned off', () => {
    const declared = readDeclaration(
      settings({
        extraKnownMarketplaces: {
          tools: { source: { source: 'github', repo: 'contoso/claude-tools', ref: 'v2' } },
          inhouse: { source: { source: 'git', url: 'https://dev.azure.com/contoso/Tools/_git/plugins', path: 'marketplace', sha: 'a'.repeat(40) } },
        },
        enabledPlugins: { 'lint@tools': true, 'old@tools': false, 'deploy@inhouse': true, 'odd@tools': 'yes' },
      }),
    );

    expect(declared).toEqual({
      problem: null,
      plugins: [
        { id: 'lint@tools', name: 'lint', marketplace: 'tools', source: { git: { url: 'https://github.com/contoso/claude-tools.git', ref: 'v2', sha: null, path: null } } },
        { id: 'deploy@inhouse', name: 'deploy', marketplace: 'inhouse', source: { git: { url: 'https://dev.azure.com/contoso/Tools/_git/plugins', ref: null, sha: 'a'.repeat(40), path: 'marketplace' } } },
      ],
    });
  });

  it('declares nothing for a repo with no settings file, or one that turns no plugin on', () => {
    expect(readDeclaration(null)).toEqual({ plugins: [], problem: null });
    expect(readDeclaration(settings({ permissions: { allow: ['Read'] } }))).toEqual({ plugins: [], problem: null });
    expect(readDeclaration(`\uFEFF${settings({ enabledPlugins: [] })}`)).toEqual({ plugins: [], problem: null });
  });

  it('says why a file that is not a JSON object declares nothing', () => {
    expect(readDeclaration('{ "enabledPlugins": ')).toEqual({ plugins: [], problem: "the repo's .claude/settings.json is not valid JSON, so no plugin was read from it" });
    expect(readDeclaration('["core@tools"]')).toEqual({ plugins: [], problem: "the repo's .claude/settings.json is not a JSON object, so no plugin was read from it" });
  });

  it('says why a plugin has no marketplace it can be fetched from', () => {
    const declared = readDeclaration(
      settings({
        extraKnownMarketplaces: { local: { source: { source: 'directory', path: '/home/dev/plugins' } }, broken: 'github', toString: { source: { source: 'github', repo: 'x/y' } } },
        enabledPlugins: { lonely: true, 'stray@nowhere': true, 'files@local': true, 'odd@broken': true, 'proto@constructor': true },
      }),
    );

    expect(declared.plugins.map(({ id, source }) => ({ id, source }))).toEqual([
      { id: 'lonely', source: { unusable: 'it names no marketplace (name@marketplace)' } },
      { id: 'stray@nowhere', source: { unusable: 'its marketplace "nowhere" is not declared in extraKnownMarketplaces' } },
      { id: 'files@local', source: { unusable: 'its marketplace "local": its source is of type "directory", which the factory does not fetch: only github and git sources are' } },
      { id: 'odd@broken', source: { unusable: 'its marketplace "broken" is not declared in extraKnownMarketplaces' } },
      // A name an object has of its own accord is not taken as a declared marketplace.
      { id: 'proto@constructor', source: { unusable: 'its marketplace "constructor" is not declared in extraKnownMarketplaces' } },
    ]);
  });
});

describe('gitSourceOf', () => {
  it('takes a github source, and the git address kinds it is told of, with their ref, commit and folder', () => {
    expect(gitSourceOf({ source: 'github', repo: 'contoso/tools.git', path: 'market' }, ['git'])).toEqual({ git: { url: 'https://github.com/contoso/tools.git', ref: null, sha: null, path: 'market' } });
    expect(gitSourceOf({ source: 'url', url: 'https://git.example.com/tools.git', ref: 'main' }, ['url', 'git-subdir'])).toEqual({ git: { url: 'https://git.example.com/tools.git', ref: 'main', sha: null, path: null } });
    expect(gitSourceOf({ source: 'git-subdir', url: 'contoso/monorepo', path: 'tools/lint' }, ['url', 'git-subdir'])).toEqual({ git: { url: 'https://github.com/contoso/monorepo.git', ref: null, sha: null, path: 'tools/lint' } });
  });

  it('says why it has no git source', () => {
    expect(gitSourceOf({ source: 'github', repo: 'just-a-name' }, ['git'])).toEqual({ unusable: 'its github source names no repo as owner/repo' });
    expect(gitSourceOf({ source: 'git' }, ['git'])).toEqual({ unusable: 'its git source names no address' });
    expect(gitSourceOf({ source: 'url', url: 'https://x.example.com/t.git' }, ['git'])).toEqual({ unusable: 'its source is of type "url", which the factory does not fetch: only github and git sources are' });
    expect(gitSourceOf({ source: 'archive', url: 'https://x.example.com/t.zip' }, ['url', 'git-subdir'])).toEqual({ unusable: 'its source is of type "archive", which the factory does not fetch: only github, url and git-subdir sources are' });
    expect(gitSourceOf({ repo: 'contoso/tools' }, ['git'])).toEqual({ unusable: 'its source has no type' });
  });
});

describe('githubUrl', () => {
  it('is the clone address of owner/repo, and null for anything else', () => {
    expect(githubUrl('contoso/tools')).toBe('https://github.com/contoso/tools.git');
    expect(githubUrl('https://github.com/contoso/tools')).toBeNull();
    expect(githubUrl('contoso/tools/more')).toBeNull();
  });
});
