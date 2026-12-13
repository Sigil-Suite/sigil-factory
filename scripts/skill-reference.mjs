// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
// Writes the reference files of each skill of the Claude Code plugin (skills/<skill>/reference)
// from sections of the docs, and checks each skill's hand-written files against what the skill
// teaches. What is written from what is PLUGIN_SKILLS in apps/server/src/skill/skill-reference.ts;
// the checks are in skill-check.ts beside it. It also checks the Claude Code plugin's manifest,
// skills/.claude-plugin/plugin.json (plugin-check.ts). Run with tsx, which reads the TypeScript source.
//
//   npm run skill:docs                          writes the files
//   tsx scripts/skill-reference.mjs --check     fails when they are not what would be written,
//                                               or when a hand-written file or the plugin's manifest breaks a rule
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPluginManifest, PLUGIN_FOLDER, PLUGIN_MANIFEST } from '../apps/server/src/skill/plugin-check.ts';
import { checkSkill } from '../apps/server/src/skill/skill-check.ts';
import { PLUGIN_SKILLS, REFERENCE_FOLDER, staleReference, writeSkillReference } from '../apps/server/src/skill/skill-reference.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const check = process.argv.includes('--check');

const read = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

function fail(lines) {
  console.error(lines.join('\n'));
  process.exit(1);
}

// Every skill of the plugin is written and checked here: a folder of the plugin that is not on the list would be neither.
const listed = new Set(PLUGIN_SKILLS.map((skill) => skill.name));
const unlisted = fs
  .readdirSync(path.join(root, PLUGIN_FOLDER), { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !listed.has(entry.name))
  .map((entry) => entry.name);
if (unlisted.length > 0) {
  fail([`${PLUGIN_FOLDER} has a skill that is not in PLUGIN_SKILLS in apps/server/src/skill/skill-reference.ts, so nothing checks it: ${unlisted.join(', ')}. Add it to the list.`]);
}

for (const source of PLUGIN_SKILLS) {
  const folder = `${PLUGIN_FOLDER}/${source.name}`;
  const skill = path.join(root, folder);
  const reference = path.join(skill, REFERENCE_FOLDER);

  // The pages the skill is written from. One that is gone is reported with the headings wanted from it.
  const docs = {};
  for (const page of new Set(source.reference.flatMap((entry) => entry.sections.map((pick) => pick.doc)))) {
    if (fs.existsSync(path.join(root, page))) {
      docs[page] = read(path.join(root, page));
    }
  }

  const written = writeSkillReference(docs, source.reference, source.notWrittenYet, source.list);
  for (const warning of written.warnings) {
    console.warn(`skill:docs: ${warning}`);
  }
  if (written.problems.length > 0) {
    fail([`The reference of ${folder} cannot be written from the docs:`, ...written.problems.map((problem) => `  ${problem}`)]);
  }

  const onDisk = Object.fromEntries(
    (fs.existsSync(reference) ? fs.readdirSync(reference) : []).filter((file) => file.endsWith('.md')).map((file) => [file, read(path.join(reference, file))]),
  );

  if (check) {
    const stale = staleReference(written.files, onDisk);
    if (stale.length > 0) {
      fail([`${folder} does not match the docs it is written from. Run \`npm run skill:docs\` and commit the files.`, ...stale.map((line) => `  ${line}`)]);
    }
  } else {
    fs.mkdirSync(reference, { recursive: true });
    for (const [file, text] of Object.entries(written.files)) {
      fs.writeFileSync(path.join(reference, file), text);
    }
    for (const file of Object.keys(onDisk)) {
      if (written.files[file] === undefined) {
        fs.rmSync(path.join(reference, file));
      }
    }
    console.log(`${folder}/${REFERENCE_FOLDER}: ${Object.keys(written.files).length} files are written from the docs.`);
  }

  // The hand-written files, checked against the reference as it now is.
  const files = {};
  for (const entry of fs.readdirSync(skill, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      const full = path.join(entry.parentPath, entry.name);
      files[path.relative(skill, full).split(path.sep).join('/')] = read(full);
    }
  }
  const problems = checkSkill(files, source.name);
  if (problems.length > 0) {
    fail([`${folder} breaks the rules its files are held to:`, ...problems.map((problem) => `  ${problem}`)]);
  }
}

// The plugin that carries the skills to Claude Code.
const pluginManifest = path.join(root, PLUGIN_MANIFEST);
const pluginProblems = checkPluginManifest(
  JSON.parse(read(path.join(root, 'package.json'))).version,
  fs.existsSync(pluginManifest) ? read(pluginManifest) : undefined,
);
if (pluginProblems.length > 0) {
  fail(["The Claude Code plugin's manifest breaks the rules it is held to:", ...pluginProblems.map((problem) => `  ${problem}`)]);
}
