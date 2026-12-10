// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { checkPluginManifest, marketplaceFiles } from './plugin-check.js';

const plugin = JSON.stringify({ name: 'sigil-factory', version: '1.0.1', description: 'Skills for the factory.', skills: './' });

describe("the plugin's manifest", () => {
  it("passes when it has the plugin's name, the factory's version, a description and the skills beside it", () => {
    expect(checkPluginManifest('1.0.1', plugin)).toEqual([]);
  });

  it('is wanted, as a JSON object', () => {
    expect(checkPluginManifest('1.0.1', undefined)).toEqual(['skills/.claude-plugin/plugin.json is missing.']);
    expect(checkPluginManifest('1.0.1', '{ "name": ')).toEqual(['skills/.claude-plugin/plugin.json is not valid JSON.']);
    expect(checkPluginManifest('1.0.1', '[]')).toEqual(['skills/.claude-plugin/plugin.json must hold a JSON object.']);
  });

  it("wants the factory's version", () => {
    expect(checkPluginManifest('1.0.2', plugin)).toEqual([
      `skills/.claude-plugin/plugin.json must have the factory's version, "1.0.2" as in package.json; it has "1.0.1". Raise both together.`,
    ]);
  });

  it("wants the plugin's name, a description and the skills in the plugin's own folder", () => {
    expect(checkPluginManifest('1.0.1', JSON.stringify({ name: 'factory', description: '' }))).toEqual([
      'skills/.claude-plugin/plugin.json must have "name": "sigil-factory".',
      `skills/.claude-plugin/plugin.json must have the factory's version, "1.0.1" as in package.json; it has null. Raise both together.`,
      `skills/.claude-plugin/plugin.json must have "skills": "./": the skills are folders in the plugin's own folder, not in a skills folder inside it.`,
      'skills/.claude-plugin/plugin.json must have a "description": the marketplace lists the plugin with it.',
    ]);
  });
});

describe('the marketplace repository', () => {
  it('lists the plugin from its folder, with its description and no version of its own', () => {
    const files = marketplaceFiles(plugin);
    expect(Object.keys(files)).toEqual(['.claude-plugin/marketplace.json', 'README.md']);
    expect(JSON.parse(files['.claude-plugin/marketplace.json']!)).toEqual({
      name: 'sigil-suite',
      owner: { name: 'Sigil Suite', url: 'https://www.sigil-suite.com' },
      description: 'Claude Code plugins from Sigil Suite.',
      plugins: [{ name: 'sigil-factory', source: './plugins/sigil-factory', description: 'Skills for the factory.', category: 'development' }],
    });
  });

  it('says how to install the plugin, and where it comes from', () => {
    const readme = marketplaceFiles(plugin)['README.md']!;
    expect(readme).toContain('- **sigil-factory** 1.0.1: Skills for the factory.');
    expect(readme).toContain(
      'The marketplace is this repository, [github.com/Sigil-Suite/sigil-plugins](https://github.com/Sigil-Suite/sigil-plugins).',
    );
    expect(readme).toContain('claude plugin marketplace add Sigil-Suite/sigil-plugins\nclaude plugin install sigil-factory@sigil-suite\n');
    expect(readme).toContain('Do not change it here');
  });

  it('is not made from a manifest that cannot be read', () => {
    expect(() => marketplaceFiles('nope')).toThrow('skills/.claude-plugin/plugin.json is not valid JSON.');
  });
});
