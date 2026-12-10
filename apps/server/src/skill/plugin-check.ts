// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * The Claude Code plugin: what its manifest must hold, and what the marketplace repository
 * that lists it is made of. The plugin is the `skills` folder, with its manifest in
 * `skills/.claude-plugin/plugin.json`. It is published to a small repository of its own, the
 * marketplace, so that adding the marketplace does not download the whole factory:
 * `scripts/publish-plugin.mjs` copies the folder there as `plugins/sigil-factory`, beside the
 * files `marketplaceFiles` writes. `npm run lint` runs `checkPluginManifest`
 * (`scripts/skill-reference.mjs --check`); `claude plugin validate` checks the rest of the
 * format, which this does not repeat. See docs/claude-plugin.md.
 *
 * Nothing here reads a file: the scripts give the files' text.
 */

export const PLUGIN_NAME = 'sigil-factory';
export const PLUGIN_FOLDER = 'skills';
export const PLUGIN_MANIFEST = `${PLUGIN_FOLDER}/.claude-plugin/plugin.json`;

/** The marketplace: its name, its GitHub repository, and where the plugin is in it. */
export const MARKETPLACE_NAME = 'sigil-suite';
export const MARKETPLACE_REPOSITORY = 'Sigil-Suite/sigil-plugins';
export const MARKETPLACE_MANIFEST = '.claude-plugin/marketplace.json';
export const PLUGIN_IN_MARKETPLACE = `plugins/${PLUGIN_NAME}`;

/** The plugin's manifest, parsed, or why it cannot be. */
function parseManifest(text: string | undefined): { manifest: Record<string, unknown> } | { problem: string } {
  if (text === undefined) {
    return { problem: `${PLUGIN_MANIFEST} is missing.` };
  }
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      return { manifest: value as Record<string, unknown> };
    }
    return { problem: `${PLUGIN_MANIFEST} must hold a JSON object.` };
  } catch {
    return { problem: `${PLUGIN_MANIFEST} is not valid JSON.` };
  }
}

/**
 * What is wrong with the plugin's manifest, one sentence a problem; empty when nothing is. It
 * carries the factory's version, so that each release's plugin is the one its docs describe.
 */
export function checkPluginManifest(packageVersion: string, text: string | undefined): string[] {
  const parsed = parseManifest(text);
  if ('problem' in parsed) {
    return [parsed.problem];
  }
  const { manifest } = parsed;
  const problems: string[] = [];
  if (manifest['name'] !== PLUGIN_NAME) {
    problems.push(`${PLUGIN_MANIFEST} must have "name": "${PLUGIN_NAME}".`);
  }
  if (manifest['version'] !== packageVersion) {
    problems.push(
      `${PLUGIN_MANIFEST} must have the factory's version, "${packageVersion}" as in package.json; it has ${JSON.stringify(manifest['version'] ?? null)}. Raise both together.`,
    );
  }
  if (manifest['skills'] !== './') {
    problems.push(`${PLUGIN_MANIFEST} must have "skills": "./": the skills are folders in the plugin's own folder, not in a skills folder inside it.`);
  }
  if (typeof manifest['description'] !== 'string' || manifest['description'] === '') {
    problems.push(`${PLUGIN_MANIFEST} must have a "description": the marketplace lists the plugin with it.`);
  }
  return problems;
}

/**
 * The files of the marketplace repository that are not the plugin's own: its manifest and
 * its README, by path. The plugin's manifest must pass `checkPluginManifest` first.
 */
export function marketplaceFiles(pluginManifest: string): Record<string, string> {
  const parsed = parseManifest(pluginManifest);
  if ('problem' in parsed) {
    throw new Error(parsed.problem);
  }
  const { manifest } = parsed;
  const description = String(manifest['description']);
  const version = String(manifest['version']);
  const owner = { name: 'Sigil Suite', url: 'https://www.sigil-suite.com' };
  const catalog = {
    name: MARKETPLACE_NAME,
    owner,
    description: 'Claude Code plugins from Sigil Suite.',
    plugins: [{ name: PLUGIN_NAME, source: `./${PLUGIN_IN_MARKETPLACE}`, description, category: 'development' }],
  };
  const readme = [
    '# Sigil Suite plugins for Claude Code',
    '',
    `A Claude Code marketplace, \`${MARKETPLACE_NAME}\`. It lists one plugin:`,
    '',
    `- **${PLUGIN_NAME}** ${version}: ${description}`,
    '',
    '## Installing',
    '',
    `The marketplace is this repository, [github.com/${MARKETPLACE_REPOSITORY}](https://github.com/${MARKETPLACE_REPOSITORY}).`,
    `Claude Code finds it on GitHub by its owner and name, \`${MARKETPLACE_REPOSITORY}\`:`,
    '',
    '```sh',
    `claude plugin marketplace add ${MARKETPLACE_REPOSITORY}`,
    `claude plugin install ${PLUGIN_NAME}@${MARKETPLACE_NAME}`,
    '```',
    '',
    `or, inside a session, \`/plugin marketplace add ${MARKETPLACE_REPOSITORY}\` and`,
    `\`/plugin install ${PLUGIN_NAME}@${MARKETPLACE_NAME}\`. Start a new session afterwards. To take a`,
    `new version: \`claude plugin marketplace update ${MARKETPLACE_NAME}\`, then`,
    `\`claude plugin update ${PLUGIN_NAME}@${MARKETPLACE_NAME}\`.`,
    '',
    '## Where it comes from',
    '',
    'This repository is written by a script at each release of',
    '[Sigil Factory](https://github.com/Sigil-Suite/sigil-factory), from its `skills` folder.',
    'Do not change it here: issues and changes go to Sigil Factory. How the plugin is made, and',
    'what it holds, is in',
    '[docs/claude-plugin.md](https://github.com/Sigil-Suite/sigil-factory/blob/main/docs/claude-plugin.md).',
    '',
    'Licensed under the [Apache License 2.0](LICENSE).',
    '',
  ].join('\n');
  return { [MARKETPLACE_MANIFEST]: `${JSON.stringify(catalog, null, 2)}\n`, 'README.md': readme };
}
