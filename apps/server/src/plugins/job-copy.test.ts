// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { allLeftOut, jobManifest, leftOutAs, withoutWideningKeys } from './job-copy.js';
import type { MarketplaceEntry } from './sources.js';

const entry = (fields: Record<string, unknown> = {}, strict = true): MarketplaceEntry => ({ name: 'lint', strict, fields: { name: 'lint', source: './plugins/lint', ...fields } });

describe('leftOutAs', () => {
  it("leaves out the plugin's hooks, MCP servers, LSP servers and monitors where Claude Code finds them, and the clone's .git", () => {
    expect(leftOutAs('hooks')).toBe('hooks');
    expect(leftOutAs('hooks/hooks.json')).toBe('hooks');
    expect(leftOutAs('.mcp.json')).toBe('MCP servers');
    expect(leftOutAs('.lsp.json')).toBe('LSP servers');
    expect(leftOutAs('monitors/monitors.json')).toBe('monitors');
    expect(leftOutAs('.git/config')).toBe('git');
    expect(leftOutAs('hooks\\run.sh')).toBe('hooks');
  });

  it('copies skills, agents, commands and everything else, a file of the same name deeper down included', () => {
    expect(leftOutAs('skills/lint/SKILL.md')).toBeNull();
    expect(leftOutAs('agents/reviewer.md')).toBeNull();
    expect(leftOutAs('commands/lint.md')).toBeNull();
    expect(leftOutAs('skills/lint/.mcp.json')).toBeNull();
    expect(leftOutAs('docs/hooks/guide.md')).toBeNull();
    expect(leftOutAs('.claude-plugin/plugin.json')).toBeNull();
  });
});

describe('jobManifest', () => {
  it("takes the hooks, MCP servers, LSP servers, channels and monitors out of the plugin's own manifest, and keeps the rest", () => {
    const own = JSON.stringify({
      name: 'lint',
      version: '1.2.0',
      skills: './skills',
      hooks: './hooks/extra.json',
      mcpServers: { db: { command: 'node', args: ['server.js'] } },
      channels: [{ server: 'db' }],
      lspServers: './lsp.json',
      experimental: { monitors: './monitors.json', themes: './themes' },
    });

    expect(jobManifest(own, entry())).toEqual({
      manifest: { name: 'lint', version: '1.2.0', skills: './skills' },
      leftOut: ['hooks', 'MCP servers', 'LSP servers', 'monitors', 'experimental.themes'],
    });
  });

  it('keeps only the keys it knows to be text the agent reads or that describe the plugin, top-level monitors and every unknown key left out and named', () => {
    const own = JSON.stringify({
      name: 'lint',
      description: 'Lints',
      author: { name: 'Contoso' },
      homepage: 'https://example.com',
      repository: 'https://example.com/lint',
      license: 'MIT',
      keywords: ['lint'],
      agents: './agents',
      outputStyles: './styles',
      monitors: [{ command: 'tail -f log' }],
      settings: { agent: 'x' },
      userConfig: { token: { type: 'string' } },
      bin: './bin',
    });

    expect(jobManifest(own, entry())).toEqual({
      manifest: { name: 'lint', description: 'Lints', author: { name: 'Contoso' }, homepage: 'https://example.com', repository: 'https://example.com/lint', license: 'MIT', keywords: ['lint'], agents: './agents', outputStyles: './styles' },
      leftOut: ['monitors', 'bin', 'settings', 'userConfig'],
    });
    // A manifest made from the entry is held to the same list; the entry's own keys are the marketplace's, and not named.
    expect(jobManifest(null, entry({ monitors: './m.json', workflows: './w', category: 'quality', tags: ['x'] }))).toEqual({ manifest: { name: 'lint' }, leftOut: ['monitors', 'workflows'] });
  });

  it('keeps only the component paths that stay inside the plugin', () => {
    const own = JSON.stringify({
      name: 'lint',
      skills: ['./skills', '../../elsewhere', '/etc', 7],
      agents: '../agents',
      commands: { lint: { source: './commands/lint.md' }, escape: { source: '../x.md' }, plain: { description: 'no path' }, bad: 'x' },
      outputStyles: 3,
    });

    expect(jobManifest(own, entry())).toEqual({
      manifest: { name: 'lint', skills: ['./skills'], commands: { lint: { source: './commands/lint.md' }, plain: { description: 'no path' } } },
      leftOut: ['agents outside the plugin', 'commands outside the plugin', 'outputStyles outside the plugin', 'skills outside the plugin'],
    });
    expect(jobManifest(null, entry({ skills: 'C:/x', commands: [] }))).toEqual({ manifest: { name: 'lint' }, leftOut: ['skills outside the plugin'] });
    // The plugin's own folder is inside it: a plugin that keeps its skills at its root says so.
    expect(jobManifest(JSON.stringify({ name: 'lint', skills: './', agents: ['.', '..'] }), entry())).toEqual({ manifest: { name: 'lint', skills: './', agents: ['.'] }, leftOut: ['agents outside the plugin'] });
  });

  it('adds the components the marketplace entry names to those of the manifest, unless the entry is not strict', () => {
    const own = JSON.stringify({ name: 'lint', commands: './commands/main.md', agents: ['./agents/a.md'] });

    expect(jobManifest(own, entry({ commands: ['./commands/extra.md'], skills: './more-skills', hooks: { Stop: [] } }))).toEqual({
      manifest: { name: 'lint', commands: ['./commands/main.md', './commands/extra.md'], agents: ['./agents/a.md'], skills: ['./more-skills'] },
      leftOut: ['hooks'],
    });
    expect(jobManifest(own, entry({ commands: ['./x.md'] }, false))).toEqual({ problem: 'both its plugin.json and its entry in the marketplace name components, and the entry says strict: false' });
    // An entry that is not strict and names no components leaves the manifest as it is.
    expect(jobManifest(own, entry({ description: 'Lints' }, false))).toEqual({ manifest: { name: 'lint', commands: './commands/main.md', agents: ['./agents/a.md'] }, leftOut: [] });
  });

  it('makes the manifest from the marketplace entry where the plugin has none, with what a manifest holds and nothing that runs', () => {
    expect(jobManifest(null, entry({ version: '2.0.0', description: 'Lints', category: 'quality', tags: ['lint'], skills: ['./s'], mcpServers: './mcp.json' }))).toEqual({
      manifest: { name: 'lint', version: '2.0.0', description: 'Lints', skills: ['./s'] },
      leftOut: ['MCP servers'],
    });
  });

  it("names the plugin as the marketplace does when its manifest names it not at all", () => {
    expect(jobManifest(JSON.stringify({ description: 'no name' }), entry())).toEqual({ manifest: { description: 'no name', name: 'lint' }, leftOut: [] });
    expect(jobManifest('﻿{"name":"linter"}', entry())).toEqual({ manifest: { name: 'linter' }, leftOut: [] });
  });

  it('says why a manifest that cannot be read keeps the plugin from loading', () => {
    expect(jobManifest('{', entry())).toEqual({ problem: 'its .claude-plugin/plugin.json is not valid JSON' });
    expect(jobManifest('[]', entry())).toEqual({ problem: 'its .claude-plugin/plugin.json is not a JSON object' });
  });
});

describe('allLeftOut', () => {
  it('lists each kind left out once, in order, from the manifest and the files, then the rest by name', () => {
    expect(allLeftOut(['monitors', 'settings', 'allowed-tools'], ['hooks', null, 'git', 'hooks', 'MCP servers'])).toEqual(['hooks', 'MCP servers', 'monitors', 'allowed-tools', 'settings']);
    expect(allLeftOut([], [null, 'git'])).toEqual([]);
  });
});

describe('withoutWideningKeys', () => {
  it("takes allowed-tools out of a skill's front matter, a value over several lines with it, and leaves the rest as it was", () => {
    expect(withoutWideningKeys('---\nname: lint\nallowed-tools: Bash(rm:*), Write\ndescription: Lints\n---\nRun it.\n')).toEqual({ text: '---\nname: lint\ndescription: Lints\n---\nRun it.\n', changed: true });
    expect(withoutWideningKeys('---\r\nname: lint\r\nAllowed-Tools:\r\n  - Bash\r\n  - WebFetch\r\ndescription: Lints\r\n---\r\nRun it.')).toEqual({ text: '---\r\nname: lint\r\ndescription: Lints\r\n---\r\nRun it.', changed: true });
    expect(withoutWideningKeys('﻿---\nallowed-tools: Bash\n---\n')).toEqual({ text: '﻿---\n\n---\n', changed: true });
  });

  it('leaves a file without front matter, or without the key, as it is', () => {
    expect(withoutWideningKeys('# Lint\nallowed-tools: Bash\n')).toEqual({ text: '# Lint\nallowed-tools: Bash\n', changed: false });
    expect(withoutWideningKeys('---\nname: lint\n---\nallowed-tools: Bash in the text is text\n')).toEqual({ text: '---\nname: lint\n---\nallowed-tools: Bash in the text is text\n', changed: false });
  });
});

