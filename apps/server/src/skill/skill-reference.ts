// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * The reference files of the work item skill (`skills/sigil-factory-work-items/reference`),
 * written from sections of the docs so that the skill and the docs cannot say different
 * things. A section is found by its heading, whatever its level, and taken with its
 * subsections. `npm run skill:docs` writes the files (`scripts/skill-reference.mjs`) and
 * `npm run lint` fails when they are not what would be written. See docs/work-item-skill.md.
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

/** One section of a docs page. */
export interface SectionPick {
  /** The page, as its path from the root of the repo. */
  doc: string;
  /** The heading's text, without its `#`s. It must be on the page once. */
  heading: string;
  /** `opening` takes only what comes before the section's first subheading. Left out, the section is taken whole. */
  take?: 'opening';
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
 * `placed` says which file has a section, by `page#anchor`.
 */
export function withSkillLinks(lines: readonly string[], doc: string, file: string, placed: ReadonlyMap<string, string>): string[] {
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
        return `[${words}](${inSkill === file ? '' : inSkill}#${to.anchor})`;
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
  /** Why the files cannot be written: a page or a heading that is not there, or is there twice. */
  problems: string[];
  /** Feature-run sections that are not written yet, and so are left out. */
  warnings: string[];
}

const quoted = (names: readonly string[]) => names.map((name) => `"${name}"`).join(', ');

/**
 * The skill's reference files, written from the docs' text (`docs`, by path from the root
 * of the repo, with `\n` line ends). Every heading in `reference` must be on its page once;
 * one of `notWrittenYet` may be missing.
 */
export function writeSkillReference(docs: Readonly<Record<string, string>>, reference: readonly ReferenceFile[] = SKILL_REFERENCE, notWrittenYet: readonly string[] = NOT_WRITTEN_YET): WrittenReference {
  const problems: string[] = [];
  const warnings: string[] = [];
  const found = new Map<SectionPick, FoundSection>();
  const placed = new Map<string, string>();
  for (const entry of reference) {
    const written = `${REFERENCE_FOLDER}/${entry.file}`;
    for (const pick of entry.sections) {
      const page = docs[pick.doc];
      if (page === undefined) {
        problems.push(`${pick.doc} is not there, and the skill's ${written} is written from it. Put the page back, or change SKILL_REFERENCE in ${THIS_FILE}.`);
        continue;
      }
      const section = findSection(page, pick);
      if (section === 'missing') {
        if (notWrittenYet.includes(pick.heading)) {
          warnings.push(`${pick.doc} has no heading "${pick.heading}" yet, so the skill's ${written} is written without it. It is on the list of Feature-run sections that are not written yet (NOT_WRITTEN_YET in ${THIS_FILE}).`);
        } else {
          problems.push(`${pick.doc} has no heading "${pick.heading}", which the skill's ${written} is written from. Put the heading back, or change SKILL_REFERENCE in ${THIS_FILE}.`);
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
          placed.set(key, entry.file);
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
    if (taken.length > 1) {
      lines.push('Contents:', '', ...taken.map(({ section }) => `- [${section.heading.text}](#${section.heading.anchor})`), '');
    }
    for (const { pick, section } of taken) {
      lines.push(...withSkillLinks(withTopLevel(section, 2), pick.doc, entry.file, placed), '');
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
