// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * The reference files of the plugin's skills (`skills/<skill>/reference`), written from
 * sections of the docs so that the skills and the docs cannot say different things. A section
 * is found by its heading, whatever its level, and taken with its subsections. `npm run
 * skill:docs` writes the files (`scripts/skill-reference.mjs`) and `npm run lint` fails when
 * they are not what would be written. See docs/work-item-skill.md and docs/claude-plugin.md.
 *
 * Nothing here reads a file: the script gives the docs' text and takes the files' text.
 */

export const SKILL_NAME = 'sigil-factory-work-items';
/** The skill's folder, from the root of the repo. */
export const SKILL_FOLDER = `skills/${SKILL_NAME}`;
/** The folder of the generated files, inside the skill's. */
export const REFERENCE_FOLDER = 'reference';
/** This module, as the messages name it. */
const THIS_FILE = 'apps/server/src/skill/skill-reference.ts';

const GUIDE = 'docs/using-the-factory.md';
const ADMIN = 'docs/admin-command.md';
const SETTING_UP = 'docs/playbooks/setting-up.md';
const LINUX = 'docs/playbooks/linux.md';
const MACOS = 'docs/playbooks/macos.md';
const WINDOWS = 'docs/playbooks/windows.md';
const DASHBOARD = 'docs/dashboard.md';
const SETTINGS = 'docs/settings.md';

/** One section of a docs page. */
export interface SectionPick {
  /** The page, as its path from the root of the repo. */
  doc: string;
  /** The heading's text, without its `#`s. It must be on the page once. */
  heading: string;
  /** `opening` takes only what comes before the section's first subheading. Left out, the section is taken whole. */
  take?: 'opening';
  /**
   * The heading the section has in the skill's file, where it differs from the page's: for a
   * heading that several pages have, such as each playbook's "First sign-in", so that the
   * file does not have two headings of the same words.
   */
  title?: string;
}

/** One generated file: a topic, and the sections it is written from, in order. */
export interface ReferenceFile {
  /** The file's name in the reference folder. */
  file: string;
  title: string;
  /** What the file answers, in a sentence or two, under its title. */
  about: string;
  sections: readonly SectionPick[];
}

/**
 * Headings about Feature runs that the docs do not have yet, each written by a later change. A
 * missing one is warned about and left out, where any other missing heading is an error. Take
 * a heading off this list once its section is written. Empty since story 683 wrote "Running a
 * whole Feature"; kept for a section still to come.
 */
export const NOT_WRITTEN_YET: readonly string[] = [];

/** What the skill's reference is written from. One topic a file, so that only what a question needs is read. */
export const SKILL_REFERENCE: readonly ReferenceFile[] = [
  {
    file: 'writing-work-items.md',
    title: 'Writing work items for the factory',
    about: 'What a Feature, a story and a bug have to say so that the factory can build from them, and how a work item names its repo. Read it before writing or checking a work item.',
    sections: [
      { doc: GUIDE, heading: 'Writing work items for the factory' },
      { doc: GUIDE, heading: 'Which repo a work item is for' },
    ],
  },
  {
    file: 'tags.md',
    title: 'The tags, and what each stage does',
    about: 'The tags people add and the stage each one starts, `factory:auto` and `factory:allow-dependencies`, the tags the factory sets in answer and what each means, and the State the factory changes.',
    sections: [
      { doc: GUIDE, heading: 'Stages and workspaces', take: 'opening' },
      { doc: GUIDE, heading: 'The tags the factory sets' },
      { doc: GUIDE, heading: 'Final tags' },
      { doc: GUIDE, heading: "A work item's State" },
    ],
  },
  {
    file: 'approvals.md',
    title: 'Approvals: the plan, the pull request, and who may start a job',
    about: 'How a plan is approved and what implement checks before it builds from one, how `factory:auto` changes that, who may start jobs and approve, who reviews the pull request the factory opens, and what a safety-critical repo adds to a plan and a review.',
    sections: [
      { doc: GUIDE, heading: 'Plan approval' },
      { doc: GUIDE, heading: 'Who may start jobs' },
      { doc: GUIDE, heading: 'Who the factory acts as, and who reviews its pull requests' },
      { doc: GUIDE, heading: 'Safety-critical repos' },
    ],
  },
  {
    file: 'stopped.md',
    title: 'When a stage has stopped, did not start, or gave the wrong result',
    about: 'What to do when a tag was refused, a stage failed, a work item waits, or a result is not what was wanted: what each sign means, how to have a result revised, and what the limits and a paused queue do.',
    sections: [
      { doc: GUIDE, heading: 'When a stage has stopped or did not start' },
      { doc: GUIDE, heading: 'Revising a result with feedback' },
      { doc: GUIDE, heading: 'Limits' },
      { doc: GUIDE, heading: 'Pausing' },
    ],
  },
  {
    file: 'what-a-stage-reads.md',
    title: 'What a stage is given, and what it writes back',
    about: 'What every stage reads beside the work item itself (its parent, its related work items, design files), and what refine, review, implement and triage post.',
    sections: [
      { doc: GUIDE, heading: 'What a stage is given from the parent' },
      { doc: GUIDE, heading: 'What a stage is given from related work items' },
      { doc: GUIDE, heading: 'Handing designs to the factory' },
      { doc: GUIDE, heading: 'What the factory writes' },
      { doc: GUIDE, heading: 'Triaging a bug' },
    ],
  },
  {
    file: 'feature-runs.md',
    title: 'Running a whole Feature',
    about: "The factory taking a whole Feature from tags on the Feature itself, from the first tag to the completed pull request: what each tag does on a Feature, the four points where a person decides, the Plan's Build order, the Feature branch, bugs and stuck stories during a run, a stopped run, `factory:auto`, States and owners, progress, cost, notifications and settings.",
    sections: [{ doc: GUIDE, heading: 'Running a whole Feature' }],
  },
];

/** The setup skill's name: it walks a person through the first setup of an installed factory. */
export const SETUP_SKILL_NAME = 'sigil-factory-setup';

/** What the setup skill's reference is written from: installing, the first sign-in, what to configure, and the admin command. */
export const SETUP_REFERENCE: readonly ReferenceFile[] = [
  {
    file: 'install.md',
    title: 'Installing the factory',
    about: 'The ways to install the factory, which platform has which installer and how far each has been tried, and what to do once it is installed. Each platform has a playbook of its own: point to it rather than repeat it.',
    sections: [
      { doc: 'docs/installing.md', heading: 'Options', take: 'opening' },
      { doc: 'docs/installing.md', heading: 'After installing' },
    ],
  },
  {
    file: 'first-sign-in.md',
    title: 'The first sign-in',
    about: 'What the setup needs, the one-time setup code and where each platform writes it, the first account on the dashboard, and the accounts the admin command manages.',
    sections: [
      { doc: SETTING_UP, heading: 'What you need' },
      { doc: SETTING_UP, heading: 'First sign-in' },
      { doc: LINUX, heading: 'First sign-in', title: 'The setup code on Linux and WSL2' },
      { doc: MACOS, heading: 'First sign-in', title: 'The setup code on macOS' },
      { doc: WINDOWS, heading: 'First sign-in', title: 'The setup code on Windows' },
      { doc: DASHBOARD, heading: 'Dashboard accounts' },
    ],
  },
  {
    file: 'configure.md',
    title: 'Configuring a new factory',
    about: "What the factory needs before it starts jobs, in the order the dashboard's checklist gives it: the organization, the Azure DevOps credential (a token or a service principal), the Claude credential, who may start jobs, and the projects and repos it works in; then the reader that discovery uses.",
    sections: [
      { doc: SETTING_UP, heading: 'Configure' },
      { doc: SETTING_UP, heading: 'Signing in as a service principal' },
      { doc: GUIDE, heading: 'Setting up discovery' },
    ],
  },
  {
    file: 'admin-command.md',
    title: 'The admin command',
    about: "Configuring the factory from a terminal on the machine it runs on: the commands, what each credential command asks for, and what `status` shows; every command, as `help` prints it; and the settings, with each one's command.",
    sections: [
      { doc: ADMIN, heading: 'Configuring from the terminal' },
      { doc: ADMIN, heading: 'Every command' },
      { doc: SETTINGS, heading: 'The simple settings', take: 'opening' },
    ],
  },
  {
    file: 'troubleshoot.md',
    title: 'When the setup does not work',
    about: 'What a sign that something is wrong means, and what to do about it: a factory that does not run, a locked credential store, a refused sign-in, a tag that does nothing, Azure DevOps or Entra refusing the credential.',
    sections: [{ doc: SETTING_UP, heading: 'Troubleshoot' }],
  },
];

/** The admin skill's name: it runs the factory's admin command for common tasks. */
export const ADMIN_SKILL_NAME = 'sigil-factory-admin';

/** What the admin skill's reference is written from: the admin command's page, and the playbooks' day-to-day and upgrade sections. */
export const ADMIN_REFERENCE: readonly ReferenceFile[] = [
  {
    file: 'configuring.md',
    title: 'Configuring from the terminal',
    about: "The admin command's settings and credentials: storing and replacing the Azure DevOps credential and the reader, what `status` shows on each line, the settings of the whole factory, and `override` and `overrides` for one project or repo.",
    sections: [{ doc: ADMIN, heading: 'Configuring from the terminal' }],
  },
  {
    file: 'every-command.md',
    title: 'Every command',
    about: 'Every command of the admin command and its options, as `help` prints it. Read it before building a command: an option that is not here does not exist.',
    sections: [{ doc: ADMIN, heading: 'Every command' }],
  },
  {
    file: 'settings.md',
    title: 'The settings',
    about: "Every setting a level can set, with its values, its default, its command in the admin command (for the whole factory, and through `override` for a project or a repo) and whether a project or a repo may set it. Each setting's whole description is in `docs/settings.md` in the factory's repo.",
    sections: [{ doc: SETTINGS, heading: 'The simple settings', take: 'opening' }],
  },
  {
    file: 'credentials.md',
    title: 'The credentials',
    about: 'What each credential is and what it needs, how a service principal is set up and renewed, and how the reader that discovery uses is made and stored.',
    sections: [
      { doc: SETTING_UP, heading: 'What you need' },
      { doc: SETTING_UP, heading: 'Signing in as a service principal' },
      { doc: GUIDE, heading: 'Setting up discovery' },
    ],
  },
  {
    file: 'drain-and-upgrade.md',
    title: 'Draining, and upgrading',
    about: "Draining the factory before a stop or an upgrade, and what each platform's upgrade does, the drain it makes by itself included.",
    sections: [
      { doc: ADMIN, heading: 'Draining before a stop' },
      { doc: LINUX, heading: 'Upgrade', title: 'Upgrading on Linux and WSL2' },
      { doc: MACOS, heading: 'Upgrade', title: 'Upgrading on macOS' },
      { doc: WINDOWS, heading: 'Upgrade', title: 'Upgrading on Windows' },
    ],
  },
  {
    file: 'day-to-day.md',
    title: 'Day to day',
    about: "Each platform's commands for the service itself: whether it runs, its log, a restart, a stop, its health, and the admin command's `status` and `help`.",
    sections: [
      { doc: LINUX, heading: 'Day to day', title: 'Day to day on Linux and WSL2' },
      { doc: MACOS, heading: 'Day to day', title: 'Day to day on macOS' },
      { doc: WINDOWS, heading: 'Day to day', title: 'Day to day on Windows' },
    ],
  },
  {
    file: 'master-key.md',
    title: 'Rotating the master key',
    about: 'Making a new master key and sealing every stored credential with it: when, what the command checks, and what to do afterwards.',
    sections: [{ doc: ADMIN, heading: 'Rotating the master key' }],
  },
  {
    file: 'records.md',
    title: 'Records: retention, backups, the audit log and the record of a change',
    about: 'How long records are kept and purging them, backing up the database and giving disk space back, checking and exporting the audit log, and exporting the record of a work item or a pull request.',
    sections: [
      { doc: ADMIN, heading: 'Retention' },
      { doc: ADMIN, heading: 'Backups and disk space' },
      { doc: ADMIN, heading: 'Audit log tamper evidence' },
      { doc: ADMIN, heading: 'The record of a change' },
    ],
  },
  {
    file: 'accounts.md',
    title: 'Dashboard accounts and roles',
    about: 'Who may sign in to the dashboard and what each role may do, and the commands that add, change and remove an account.',
    sections: [
      { doc: DASHBOARD, heading: 'Dashboard accounts' },
      { doc: DASHBOARD, heading: 'Users and roles' },
    ],
  },
  {
    file: 'troubleshoot.md',
    title: 'When something does not work',
    about: 'What a sign that something is wrong means, and what to do about it: a factory that does not run, a locked credential store, a refused sign-in, a tag that does nothing, jobs that stay queued, Azure DevOps or Entra refusing the credential, a full disk.',
    sections: [{ doc: SETTING_UP, heading: 'Troubleshoot' }],
  },
];

/** A skill of the plugin whose reference is written from the docs. */
export interface SkillSource {
  /** The skill's name, which is its folder's under `skills`. */
  name: string;
  reference: readonly ReferenceFile[];
  notWrittenYet: readonly string[];
  /** The list's name in this module, for the messages. */
  list: string;
}

/** Every skill whose reference is written from the docs, the work item skill first. */
export const PLUGIN_SKILLS: readonly SkillSource[] = [
  { name: SKILL_NAME, reference: SKILL_REFERENCE, notWrittenYet: NOT_WRITTEN_YET, list: 'SKILL_REFERENCE' },
  { name: SETUP_SKILL_NAME, reference: SETUP_REFERENCE, notWrittenYet: [], list: 'SETUP_REFERENCE' },
  { name: ADMIN_SKILL_NAME, reference: ADMIN_REFERENCE, notWrittenYet: [], list: 'ADMIN_REFERENCE' },
];

/** A heading of a Markdown page. */
export interface DocHeading {
  /** The index of its line, from 0. */
  line: number;
  /** 1 for `#` to 6 for `######`. */
  level: number;
  text: string;
  anchor: string;
}

/** The anchor a Markdown heading gets: lower case, spaces as dashes, punctuation left out. */
export const anchorOf = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/[^a-z0-9 _-]/g, '')
    .replace(/ /g, '-');

/** For each line, whether it is inside a fenced code block, the fence's own lines included. */
export function fencedLines(lines: readonly string[]): boolean[] {
  let open: { mark: string; length: number } | null = null;
  return lines.map((line) => {
    const fence = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (open === null) {
      if (fence) {
        open = { mark: fence[1]![0]!, length: fence[1]!.length };
        return true;
      }
      return false;
    }
    if (fence && fence[1]![0] === open.mark && fence[1]!.length >= open.length && fence[2]!.trim() === '') {
      open = null;
    }
    return true;
  });
}

/** The headings of a page, in order. A `#` line inside a fenced code block is not one. */
export function docHeadings(lines: readonly string[]): DocHeading[] {
  const fenced = fencedLines(lines);
  return lines.flatMap((line, index) => {
    const heading = fenced[index] ? null : /^(#{1,6})[ \t]+(.*\S)\s*$/.exec(line);
    return heading ? [{ line: index, level: heading[1]!.length, text: heading[2]!, anchor: anchorOf(heading[2]!) }] : [];
  });
}

/** A section as it was found on its page. */
export interface FoundSection {
  heading: DocHeading;
  /** Its lines, the heading's first, with no blank lines at the end. */
  lines: string[];
  /** The headings inside it, its own first, with their lines counted from the section's start. */
  headings: DocHeading[];
}

/**
 * The section of a page under a heading: to the next heading of the same level or above, or
 * with `opening` to the next heading of any level. `missing` when the page has no such
 * heading, and the lines it is on (from 1) when it has it more than once.
 */
export function findSection(markdown: string, pick: Pick<SectionPick, 'heading' | 'take'>): FoundSection | 'missing' | { ambiguous: number[] } {
  const lines = markdown.split('\n');
  const all = docHeadings(lines);
  const matches = all.filter((heading) => heading.text === pick.heading);
  if (matches.length === 0) {
    return 'missing';
  }
  if (matches.length > 1) {
    return { ambiguous: matches.map((heading) => heading.line + 1) };
  }
  const heading = matches[0]!;
  const next = all.find((other) => other.line > heading.line && (pick.take === 'opening' || other.level <= heading.level));
  const taken = lines.slice(heading.line, next ? next.line : lines.length);
  while (taken.length > 1 && taken[taken.length - 1]!.trim() === '') {
    taken.pop();
  }
  return { heading, lines: taken, headings: docHeadings(taken) };
}

/** The lines with every heading moved by as many levels as put the first line's heading at `top`. */
export function withTopLevel(section: FoundSection, top: number): string[] {
  const by = top - section.heading.level;
  const lines = [...section.lines];
  for (const heading of section.headings) {
    lines[heading.line] = `${'#'.repeat(Math.min(6, Math.max(1, heading.level + by)))} ${heading.text}`;
  }
  return lines;
}

/** The page and the anchor a link in `doc` leads to, as a path from the root of the repo. Null for a link that leaves the repo. */
export function linkTarget(doc: string, target: string): { path: string; anchor: string } | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) {
    return null;
  }
  const at = target.indexOf('#');
  const file = at < 0 ? target : target.slice(0, at);
  const anchor = at < 0 ? '' : target.slice(at + 1);
  if (file === '') {
    return { path: doc, anchor };
  }
  const parts = doc.split('/').slice(0, -1);
  for (const part of file.split('/')) {
    if (part === '..') {
      parts.pop();
    } else if (part !== '.' && part !== '') {
      parts.push(part);
    }
  }
  return { path: parts.join('/'), anchor };
}

/**
 * The lines with their links made right for a file of the skill. A link to a section the
 * skill has becomes a link to the file it is in. A link to anything else in the repo is
 * written as text with the page's path, since the rest of the docs is not in the skill. Links
 * that leave the repo and code blocks are left as they are. A screenshot on a line of its own
 * is left out, with the blank line after it: the skill holds no images, and Claude reads the
 * words beside it.
 *
 * `placed` says which file has a section, by `page#anchor`, with the section's anchor there
 * when its heading was given a title.
 */
export function withSkillLinks(lines: readonly string[], doc: string, file: string, placed: ReadonlyMap<string, SkillPlace>): string[] {
  const fenced = fencedLines(lines);
  const picture = /^\s*!\[[^\]]*\]\([^()\s]+\)\s*$/;
  const rewrite = (text: string) =>
    text.replace(/(?<!!)\[([^\]\n]+(?:\n[^\]\n]+)?)\]\(([^()\s]+)\)/g, (whole, words: string, target: string) => {
      const to = linkTarget(doc, target);
      if (to === null) {
        return whole;
      }
      const inSkill = to.anchor === '' ? undefined : placed.get(`${to.path}#${to.anchor}`);
      if (inSkill !== undefined) {
        const there = typeof inSkill === 'string' ? { file: inSkill, anchor: to.anchor } : inSkill;
        return `[${words}](${there.file === file ? '' : there.file}#${there.anchor})`;
      }
      return `${words} (\`${to.path}${to.anchor === '' ? '' : `#${to.anchor}`}\`)`;
    });
  // Prose is rewritten a run of lines at a time, so that a link whose words wrap onto the next line is seen whole.
  const out: string[] = [];
  let prose: string[] = [];
  const flush = () => {
    if (prose.length > 0) {
      out.push(...rewrite(prose.join('\n')).split('\n'));
      prose = [];
    }
  };
  let afterPicture = false;
  lines.forEach((line, index) => {
    if (fenced[index]) {
      flush();
      out.push(line);
    } else if (picture.test(line)) {
      // One blank line goes with it: the one after it, or the one before it when it ends the text.
      if (lines[index + 1] === '') {
        afterPicture = true;
        return;
      }
      if (prose.at(-1) === '') {
        prose.pop();
      }
    } else if (!(afterPicture && line === '')) {
      prose.push(line);
    }
    afterPicture = false;
  });
  flush();
  return out;
}

/** What `npm run skill:docs` would write, and what stands in its way. */
export interface WrittenReference {
  /** Each file's text, by its name in the reference folder. Not to be written when there are problems. */
  files: Record<string, string>;
  /** Why the files cannot be written: a page or a heading that is not there, or is there twice, or two headings of one file alike. */
  problems: string[];
  /** Feature-run sections that are not written yet, and so are left out. */
  warnings: string[];
}

/** The file of the skill a section is in: its name, or its name and the section's anchor there when the heading was given a title. */
export type SkillPlace = string | { file: string; anchor: string };

const quoted = (names: readonly string[]) => names.map((name) => `"${name}"`).join(', ');

/**
 * A skill's reference files, written from the docs' text (`docs`, by path from the root
 * of the repo, with `\n` line ends). Every heading in `reference` must be on its page once;
 * one of `notWrittenYet` may be missing. `list` is the name of `reference` in this module,
 * which the messages give.
 */
export function writeSkillReference(
  docs: Readonly<Record<string, string>>,
  reference: readonly ReferenceFile[] = SKILL_REFERENCE,
  notWrittenYet: readonly string[] = NOT_WRITTEN_YET,
  list = 'SKILL_REFERENCE',
): WrittenReference {
  const problems: string[] = [];
  const warnings: string[] = [];
  const found = new Map<SectionPick, FoundSection>();
  const placed = new Map<string, SkillPlace>();
  for (const entry of reference) {
    const written = `${REFERENCE_FOLDER}/${entry.file}`;
    for (const pick of entry.sections) {
      const page = docs[pick.doc];
      if (page === undefined) {
        problems.push(`${pick.doc} is not there, and the skill's ${written} is written from it. Put the page back, or change ${list} in ${THIS_FILE}.`);
        continue;
      }
      const section = findSection(page, pick);
      if (section === 'missing') {
        if (notWrittenYet.includes(pick.heading)) {
          warnings.push(`${pick.doc} has no heading "${pick.heading}" yet, so the skill's ${written} is written without it. It is on the list of Feature-run sections that are not written yet (NOT_WRITTEN_YET in ${THIS_FILE}).`);
        } else {
          problems.push(`${pick.doc} has no heading "${pick.heading}", which the skill's ${written} is written from. Put the heading back, or change ${list} in ${THIS_FILE}.`);
        }
        continue;
      }
      if ('ambiguous' in section) {
        problems.push(`${pick.doc} has the heading "${pick.heading}" ${section.ambiguous.length} times, on lines ${section.ambiguous.join(' and ')}. The skill's ${written} takes the section by its heading, so it must be there once.`);
        continue;
      }
      found.set(pick, section);
      for (const heading of section.headings) {
        const key = `${pick.doc}#${heading.anchor}`;
        if (!placed.has(key)) {
          placed.set(key, heading === section.headings[0] && pick.title !== undefined ? { file: entry.file, anchor: anchorOf(pick.title) } : entry.file);
        }
      }
    }
  }

  const files: Record<string, string> = {};
  for (const entry of reference) {
    const taken = entry.sections.flatMap((pick) => {
      const section = found.get(pick);
      return section ? [{ pick, section }] : [];
    });
    const missing = entry.sections.filter((pick) => !found.has(pick)).map((pick) => pick.heading);
    const pages = [...new Set(entry.sections.map((pick) => pick.doc))];
    const lines = [
      `<!-- Generated by \`npm run skill:docs\` from ${pages.join(', ')} in the Sigil Factory repo. Do not edit this file: change the docs and run the command again. -->`,
      '',
      `# ${entry.title}`,
      '',
      entry.about,
      '',
      `This file is written from the factory's docs (${pages.map((page) => `\`${page}\``).join(', ')}), section by section. A path in round brackets, such as \`docs/settings.md#safety-critical\`, names a page of those docs that is not part of this skill: it is in the factory's repo.`,
      '',
    ];
    if (missing.length > 0) {
      lines.push(`**Not in the docs yet:** ${quoted(missing)}. The factory's docs do not cover ${missing.length === 1 ? 'this' : 'these'} yet. Say so when asked about ${missing.length === 1 ? 'it' : 'them'}, and do not guess.`, '');
    }
    const headingOf = (pick: SectionPick, section: FoundSection) => pick.title ?? section.heading.text;
    if (taken.length > 1) {
      lines.push('Contents:', '', ...taken.map(({ pick, section }) => `- [${headingOf(pick, section)}](#${anchorOf(headingOf(pick, section))})`), '');
    }
    // A link to a heading leads to the first heading of those words, so no two headings of one file may be alike.
    const seen = new Map<string, string>();
    for (const { pick, section } of taken) {
      for (const heading of section.headings) {
        const text = heading === section.headings[0] ? headingOf(pick, section) : heading.text;
        const before = seen.get(anchorOf(text));
        if (before !== undefined) {
          problems.push(`The skill's ${REFERENCE_FOLDER}/${entry.file} would have the heading "${text}" twice, from ${before} and ${pick.doc}, and a link leads only to the first. Give one a title of its own in ${list} in ${THIS_FILE}.`);
        }
        seen.set(anchorOf(text), pick.doc);
      }
    }
    for (const { pick, section } of taken) {
      const retitled = withTopLevel(section, 2);
      retitled[0] = `## ${headingOf(pick, section)}`;
      lines.push(...withSkillLinks(retitled, pick.doc, entry.file, placed), '');
    }
    files[entry.file] = `${lines.join('\n').trimEnd()}\n`;
  }
  return { files, problems, warnings };
}

/**
 * Why the reference folder is not what would be written: a file that differs or is missing,
 * and a Markdown file there that is not one of the written ones. Empty when it is in step.
 */
export function staleReference(written: Readonly<Record<string, string>>, onDisk: Readonly<Record<string, string>>): string[] {
  const stale: string[] = [];
  for (const [file, text] of Object.entries(written)) {
    if (onDisk[file] === undefined) {
      stale.push(`${REFERENCE_FOLDER}/${file} is missing`);
    } else if (onDisk[file] !== text) {
      stale.push(`${REFERENCE_FOLDER}/${file} does not match the docs`);
    }
  }
  for (const file of Object.keys(onDisk)) {
    if (written[file] === undefined) {
      stale.push(`${REFERENCE_FOLDER}/${file} is not written from the docs any more`);
    }
  }
  return stale;
}
