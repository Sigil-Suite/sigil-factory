// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * Checks the hand-written files of each skill of the plugin (`SKILL.md`, and the work item
 * skill's templates) against what the skill teaches: the shape a skill must have, links that
 * lead somewhere, templates that name the repo where the factory reads it and write their
 * placeholders in braces, and no tag, admin command or option the docs do not name. `npm run
 * lint` runs it (`scripts/skill-reference.mjs --check`).
 *
 * Nothing here reads a file: the script gives the files' text.
 */
import { findWorkItemRepo } from '../orchestrator/repo-reference.js';
import { fencedLines, REFERENCE_FOLDER, SKILL_NAME } from './skill-reference.js';

export const SKILL_FILE = 'SKILL.md';
export const TEMPLATE_FOLDER = 'templates';

/** The templates, and where the factory must find the repo in each: a Feature for a Feature run names none. */
export const TEMPLATES: Readonly<Record<string, 'description' | 'Repro Steps' | null>> = {
  'feature.md': null,
  'story.md': 'description',
  'bug.md': 'Repro Steps',
};

/** The longest a skill's description may be, and its instructions in lines. */
const DESCRIPTION_LIMIT = 1024;
const BODY_LINE_LIMIT = 500;

/** The front matter of a skill file (`key: value` lines between two `---` lines) and what follows it. Null when it has none. */
export function frontMatter(text: string): { fields: Record<string, string>; body: string } | null {
  const lines = text.split('\n');
  const end = lines.indexOf('---', 1);
  if (lines[0] !== '---' || end < 0) {
    return null;
  }
  const fields: Record<string, string> = {};
  for (const line of lines.slice(1, end)) {
    const field = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (field) {
      fields[field[1]!] = field[2]!.trim();
    }
  }
  return { fields, body: lines.slice(end + 1).join('\n') };
}

/**
 * A template's fields: the text under each first-level heading, by the heading's words
 * before any bracket, so that `# Description (Markdown)` is the Description.
 */
export function templateFields(text: string): Record<string, string> {
  const fields: Record<string, string> = {};
  let name: string | null = null;
  for (const line of text.split('\n')) {
    const heading = /^#[ \t]+([^(]*[^(\s])/.exec(line);
    if (heading) {
      name = heading[1]!;
      fields[name] = '';
    } else if (name !== null) {
      fields[name] += `${line}\n`;
    }
  }
  return fields;
}

/** The files a Markdown text links to inside its own folder tree: no address, no anchor alone. */
export function linkedFiles(text: string): string[] {
  return [...text.matchAll(/\]\(([^()\s]+)\)/g)]
    .map((match) => match[1]!)
    .filter((target) => !/^[a-z][a-z0-9+.-]*:/i.test(target) && !target.startsWith('#'))
    .map((target) => target.replace(/#.*$/, '').replace(/^\.\//, ''));
}

/**
 * Why a front matter value, written plain (unquoted) on one line, is not valid YAML, or null
 * when it is. YAML reads `: ` as a new key and ` #` as a comment, and a value may not start
 * with one of its indicator characters.
 */
export function plainYamlBreak(value: string): string | null {
  if (value.includes(': ') || value.endsWith(':')) {
    return 'has a colon followed by a space';
  }
  if (value.includes(' #')) {
    return 'has a `#` after a space, which YAML reads as a comment';
  }
  if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(value)) {
    return value[0] === '`' ? 'starts with `` ` ``' : `starts with \`${value[0]}\``;
  }
  return null;
}

/** Every `factory:` tag a text names. */
export const tagsNamed = (text: string) => [...new Set([...text.matchAll(/\bfactory:[a-z]+(?:-[a-z]+)*/g)].map((match) => match[0]))];

/** The code of a Markdown text: each inline code span, and each line of a fenced code block. */
export function codeOf(text: string): string[] {
  const lines = text.split('\n');
  const fenced = fencedLines(lines);
  return lines.flatMap((line, index) => (fenced[index] ? [line] : [...line.matchAll(/`([^`]+)`/g)].map((match) => match[1]!)));
}

/**
 * Every admin command a text's code runs, once: the word after `sigil-factory` or
 * `sigil-factory.cmd` (or its full path, in quotes), as in `sudo -n sigil-factory status`.
 */
export const commandsNamed = (text: string) =>
  [...new Set(codeOf(text).flatMap((code) => [...code.matchAll(/sigil-factory(?:\.cmd)?["']?[ \t]+([a-z][a-z0-9]*(?:-[a-z0-9]+)*)/g)].map((match) => match[1]!)))];

/** Every long option a text's code gives, once, as in `drain --deadline 60`. */
export const optionsNamed = (text: string) => [...new Set(codeOf(text).flatMap((code) => [...code.matchAll(/(?<![\w-])--[a-z][a-z0-9]*(?:-[a-z0-9]+)*/g)].map((match) => match[0])))];

/**
 * What is wrong with a skill's hand-written files, in words for whoever ran lint. Empty
 * when nothing is. `files` is every file of the skill by its path inside the skill's
 * folder, with `\n` line ends, and `name` the skill's, which is its folder's. Only the work
 * item skill has templates.
 */
export function checkSkill(files: Readonly<Record<string, string>>, name: string = SKILL_NAME): string[] {
  const problems: string[] = [];
  const skill = files[SKILL_FILE];
  if (skill === undefined) {
    return [`${SKILL_FILE} is missing: a skill is a folder with that file in it.`];
  }

  const front = frontMatter(skill);
  if (front === null) {
    problems.push(`${SKILL_FILE} must start with its front matter: a line \`---\`, \`name:\` and \`description:\`, and a line \`---\`.`);
  } else {
    const { name: named, description } = front.fields;
    if (named !== name) {
      problems.push(`${SKILL_FILE} must have \`name: ${name}\`, the name of its folder${named === undefined ? '' : `; it has \`${named}\``}.`);
    }
    if (!description) {
      problems.push(`${SKILL_FILE} must have a \`description:\` on one line, saying what the skill does and when to use it: Claude chooses the skill by it.`);
    } else if (description.length > DESCRIPTION_LIMIT || /[<>]/.test(description)) {
      problems.push(`${SKILL_FILE}: the description must be at most ${DESCRIPTION_LIMIT} characters with no angle brackets; it has ${description.length} characters.`);
    }
    for (const [field, value] of Object.entries(front.fields)) {
      const breaks = plainYamlBreak(value);
      if (breaks !== null) {
        problems.push(`${SKILL_FILE}: \`${field}:\` is not valid YAML, because its value ${breaks}. Claude Code then loads the skill with no name or description. Reword it.`);
      }
    }
    const bodyLines = front.body.split('\n').length;
    if (bodyLines > BODY_LINE_LIMIT) {
      problems.push(`${SKILL_FILE} has ${bodyLines} lines of instructions; keep it under ${BODY_LINE_LIMIT} and move detail to a file it links to.`);
    }
  }

  // Claude finds a file of the skill only through a link in SKILL.md.
  const linked = new Set(linkedFiles(skill));
  for (const target of linked) {
    if (files[target] === undefined) {
      problems.push(`${SKILL_FILE} links to ${target}, which is not in the skill.`);
    }
  }
  for (const file of Object.keys(files).sort()) {
    if (file !== SKILL_FILE && !linked.has(file)) {
      problems.push(`${SKILL_FILE} does not link to ${file}, so Claude would never read it. Link it, or remove the file.`);
    }
  }
  if (!skill.includes('CLAUDE.md')) {
    problems.push(`${SKILL_FILE} must point to CLAUDE.md for the rules on changing the factory itself.`);
  }

  for (const [template, repoIn] of Object.entries(name === SKILL_NAME ? TEMPLATES : {})) {
    const path = `${TEMPLATE_FOLDER}/${template}`;
    const text = files[path];
    if (text === undefined) {
      problems.push(`${path} is missing.`);
      continue;
    }
    const angled = /<[A-Za-z][^<>\n]*>/.exec(text);
    if (angled) {
      problems.push(`${path} has \`${angled[0]}\`: Azure DevOps drops text in angle brackets from a work item's fields. Write a placeholder in braces.`);
    }
    if (!/\{[^{}\n]+\}/.test(text)) {
      problems.push(`${path} has no placeholder in braces, such as \`{the repo's name}\`, for Claude to fill in.`);
    }
    const fields = templateFields(text);
    const repo = findWorkItemRepo({ description: fields['Description'] ?? '', reproSteps: fields['Repro Steps'] ?? '' });
    if (repoIn === null && repo !== null) {
      problems.push(`${path} names a repo in its ${repo.field === 'description' ? 'Description' : repo.field}: a Feature run reads the repo from the Feature's stories, not from the Feature.`);
    } else if (repoIn !== null && repo?.field !== repoIn) {
      const where = repoIn === 'description' ? 'Description' : repoIn;
      problems.push(`${path} must name the repo in its ${where}, under a heading \`# ${where}\`, on a line the factory reads, such as \`Repo: {the repo's name}\`${repo === null ? '' : `; it names one in its ${repo.field === 'description' ? 'Description' : repo.field}`}.`);
    }
  }

  // The hand-written files may name only the tags, admin commands and options the generated reference explains.
  const reference = Object.entries(files)
    .filter(([file]) => file.startsWith(`${REFERENCE_FOLDER}/`))
    .map(([, text]) => text)
    .join('\n');
  const explained = new Set(tagsNamed(reference));
  // A command or an option is in the docs' code: a command line, `help`'s list, or a name in backticks.
  const code = codeOf(reference).join('\n');
  const words = new Set(code.match(/[a-z][a-z0-9]*(?:-[a-z0-9]+)*/g) ?? []);
  const options = new Set(optionsNamed(reference));
  const listed = (names: readonly string[]) => names.map((named) => `\`${named}\``).join(', ');
  for (const [file, text] of Object.entries(files)) {
    if (file.startsWith(`${REFERENCE_FOLDER}/`)) {
      continue;
    }
    const unknown = tagsNamed(text).filter((tag) => !explained.has(tag));
    if (unknown.length > 0) {
      problems.push(`${file} names ${listed(unknown)}, which the docs the skill is written from do not name. Use the tags the docs give.`);
    }
    const commands = commandsNamed(text).filter((command) => !words.has(command));
    if (commands.length > 0) {
      problems.push(`${file} runs the admin command ${listed(commands)}, which the docs the skill is written from do not name. Use the commands the docs give.`);
    }
    const unnamed = optionsNamed(text).filter((option) => !options.has(option));
    if (unnamed.length > 0) {
      problems.push(`${file} gives the option ${listed(unnamed)}, which the docs the skill is written from do not name. Use the options the docs give.`);
    }
  }
  return problems;
}
