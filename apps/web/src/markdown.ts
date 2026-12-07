// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * The Markdown an agent writes, read into blocks and inline pieces that the dashboard draws
 * as React elements (`markdown-view.tsx`). Nothing here makes HTML: what the agent wrote stays
 * text, which React escapes, so a tag in a message is shown as written. Only `http` and
 * `https` addresses become links.
 *
 * It reads what the stage prompts ask the agent to write, the way GitHub and Azure DevOps
 * show a comment: ATX headings, paragraphs (a line break in one is kept), bulleted and
 * numbered lists, nested by indentation, fenced code blocks, block quotes, tables, rules, and
 * within a line code spans, bold, italics, links and bare web addresses. HTML, reference links,
 * images, setext headings and indented code blocks are not read; they show as their text.
 */

export type Inline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; children: Inline[] }
  | { type: 'em'; children: Inline[] }
  | { type: 'strike'; children: Inline[] }
  | { type: 'link'; href: string; children: Inline[] }
  | { type: 'break' };

export type Align = 'left' | 'center' | 'right' | null;

export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; children: Inline[] }
  | { type: 'paragraph'; children: Inline[] }
  | { type: 'list'; ordered: boolean; start: number; items: MarkdownBlock[][] }
  | { type: 'code'; language: string; text: string }
  | { type: 'quote'; blocks: MarkdownBlock[] }
  | { type: 'table'; align: Align[]; header: Inline[][]; rows: Inline[][][] }
  | { type: 'rule' };

const FENCE = /^( {0,3})(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}> ?/;
const ITEM = /^( *)([-*+]|\d{1,9}[.)])(?:([ \t]+)(.*))?$/;
const DELIMITER_ROW = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

const isBlank = (line: string) => line.trim() === '';
/** How far a line is indented, a tab counting as four spaces. */
const indentOf = (line: string) => {
  let width = 0;
  for (const character of line) {
    if (character === ' ') {
      width += 1;
    } else if (character === '\t') {
      width += 4 - (width % 4);
    } else {
      break;
    }
  }
  return width;
};
/** The line with `width` columns of its indentation taken off, or all of it where it has less. */
const outdent = (line: string, width: number) => {
  let taken = 0;
  let at = 0;
  while (at < line.length && taken < width && (line[at] === ' ' || line[at] === '\t')) {
    taken += line[at] === '\t' ? 4 - (taken % 4) : 1;
    at += 1;
  }
  return line.slice(at);
};

/** The cells of a table row, without the pipes around them; a pipe escaped with a backslash stays in its cell. */
function cellsOf(line: string): string[] {
  let text = line.trim();
  if (text.startsWith('|')) {
    text = text.slice(1);
  }
  if (text.endsWith('|') && !text.endsWith('\\|')) {
    text = text.slice(0, -1);
  }
  const cells: string[] = [];
  let cell = '';
  for (let at = 0; at < text.length; at += 1) {
    if (text[at] === '\\' && text[at + 1] === '|') {
      cell += '|';
      at += 1;
    } else if (text[at] === '|') {
      cells.push(cell.trim());
      cell = '';
    } else {
      cell += text[at];
    }
  }
  cells.push(cell.trim());
  return cells;
}

const alignOf = (cell: string): Align => {
  const left = cell.startsWith(':');
  const right = cell.endsWith(':');
  return left && right ? 'center' : right ? 'right' : left ? 'left' : null;
};

/** Whether a table starts at `at`: a row with a pipe, then a row of dashes with as many cells. */
const tableAt = (lines: string[], at: number) => {
  const head = lines[at]!;
  const delimiter = lines[at + 1];
  return head.includes('|') && delimiter !== undefined && DELIMITER_ROW.test(delimiter) && cellsOf(head).length === cellsOf(delimiter).length;
};

/** Whether a line starts a block other than a paragraph, and so ends the paragraph above it. */
const startsBlock = (lines: string[], at: number) => {
  const line = lines[at]!;
  return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || startsItem(line) || tableAt(lines, at);
};

/** Whether a line is a list item that may interrupt a paragraph: an empty item may not, nor a numbered one not starting at 1. */
const startsItem = (line: string) => {
  const match = ITEM.exec(line);
  if (!match || indentOf(line) > 3 || !match[4]?.trim()) {
    return false;
  }
  return !/^\d/.test(match[2]!) || /^1[.)]$/.test(match[2]!);
};

/** Reads Markdown into blocks. */
export function parseMarkdown(source: string): MarkdownBlock[] {
  return parseBlocks(source.replace(/\r\n?/g, '\n').split('\n'));
}

function parseBlocks(lines: string[]): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  let at = 0;
  while (at < lines.length) {
    const line = lines[at]!;
    if (isBlank(line)) {
      at += 1;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const [, indent, marker, language] = fence;
      const body: string[] = [];
      at += 1;
      while (at < lines.length && !new RegExp(`^ {0,3}${marker![0] === '`' ? '`' : '~'}{${marker!.length},}[ \\t]*$`).test(lines[at]!)) {
        body.push(outdent(lines[at]!, indent!.length));
        at += 1;
      }
      at += 1;
      blocks.push({ type: 'code', language: language ?? '', text: body.join('\n') });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1]!.length as 1 | 2 | 3 | 4 | 5 | 6, children: parseInline(heading[2] ?? '') });
      at += 1;
      continue;
    }
    if (RULE.test(line)) {
      blocks.push({ type: 'rule' });
      at += 1;
      continue;
    }
    if (QUOTE.test(line)) {
      const quoted: string[] = [];
      while (at < lines.length && QUOTE.test(lines[at]!)) {
        quoted.push(lines[at]!.replace(QUOTE, ''));
        at += 1;
      }
      blocks.push({ type: 'quote', blocks: parseBlocks(quoted) });
      continue;
    }
    if (ITEM.test(line) && indentOf(line) <= 3) {
      at = parseList(lines, at, blocks);
      continue;
    }
    if (tableAt(lines, at)) {
      const header = cellsOf(line);
      const align = cellsOf(lines[at + 1]!).map(alignOf);
      at += 2;
      const rows: Inline[][][] = [];
      while (at < lines.length && !isBlank(lines[at]!) && lines[at]!.includes('|')) {
        const cells = cellsOf(lines[at]!);
        rows.push(header.map((_, column) => parseInline(cells[column] ?? '')));
        at += 1;
      }
      blocks.push({ type: 'table', align, header: header.map((cell) => parseInline(cell)), rows });
      continue;
    }
    const paragraph = [line.trim()];
    at += 1;
    while (at < lines.length && !isBlank(lines[at]!) && !startsBlock(lines, at)) {
      paragraph.push(lines[at]!.trim());
      at += 1;
    }
    blocks.push({ type: 'paragraph', children: parseInline(paragraph.join('\n')) });
  }
  return blocks;
}

/**
 * Reads the list that starts at `at` into `blocks` and says where it ended. An item holds
 * the lines indented at least as far as its text, so a list indented under an item is nested
 * in it; a line indented less that is not a new item carries on the item's paragraph.
 */
function parseList(lines: string[], at: number, blocks: MarkdownBlock[]): number {
  const first = ITEM.exec(lines[at]!)!;
  const ordered = /^\d/.test(first[2]!);
  const marker = ordered ? first[2]!.slice(-1) : first[2]!;
  const items: MarkdownBlock[][] = [];
  while (at < lines.length) {
    const match = ITEM.exec(lines[at]!);
    if (!match || indentOf(lines[at]!) > 3 || /^\d/.test(match[2]!) !== ordered || (ordered ? match[2]!.slice(-1) : match[2]!) !== marker) {
      break;
    }
    // The item's text starts after the marker and one to four spaces; more, and the text is taken to start after one.
    const gap = match[3] ? indentOf(match[3]) : 1;
    const content = match[1]!.length + match[2]!.length + (gap > 4 ? 1 : gap);
    const body = [match[4] ? (gap > 4 ? `${' '.repeat(gap - 1)}${match[4]}` : match[4]) : ''];
    at += 1;
    while (at < lines.length) {
      const line = lines[at]!;
      if (isBlank(line)) {
        // A blank line keeps the item going only when an indented line follows it.
        const next = lines.slice(at + 1).find((candidate) => !isBlank(candidate));
        if (next === undefined || indentOf(next) < content) {
          break;
        }
        body.push('');
      } else if (indentOf(line) >= content) {
        body.push(outdent(line, content));
      } else if (!isBlank(body.at(-1)!) && !startsBlock(lines, at) && !ITEM.test(line)) {
        body.push(line.trim());
      } else {
        break;
      }
      at += 1;
    }
    items.push(parseBlocks(body));
    // Blank lines between items keep the list going.
    let after = at;
    while (after < lines.length && isBlank(lines[after]!)) {
      after += 1;
    }
    if (after > at && after < lines.length && ITEM.test(lines[after]!) && indentOf(lines[after]!) <= 3) {
      at = after;
    }
  }
  blocks.push({ type: 'list', ordered, start: ordered ? Number(first[2]!.slice(0, -1)) : 1, items });
  return at;
}

/** The characters a backslash makes literal. */
const ESCAPABLE = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;
/** A web address written out in the text, up to where it plainly ends. */
const BARE_URL = /^https?:\/\/[^\s<>]+/;
const isWordCharacter = (character: string | undefined) => character !== undefined && /[\p{L}\p{N}]/u.test(character);
const isSpace = (character: string | undefined) => character === undefined || /\s/.test(character);

/** Only a web address is made a link. */
export const isWebAddress = (href: string) => /^https?:\/\/[^\s]+$/i.test(href);

/** Reads the inline pieces of a block's text. */
export function parseInline(text: string): Inline[] {
  const pieces: Inline[] = [];
  let plain = '';
  const flush = () => {
    if (plain !== '') {
      pieces.push({ type: 'text', text: plain });
      plain = '';
    }
  };
  let at = 0;
  while (at < text.length) {
    const character = text[at]!;
    const rest = text.slice(at);
    if (character === '\\' && at + 1 < text.length && ESCAPABLE.test(text[at + 1]!)) {
      plain += text[at + 1];
      at += 2;
      continue;
    }
    if (character === '\n') {
      flush();
      pieces.push({ type: 'break' });
      at += 1;
      continue;
    }
    if (character === '`') {
      const run = /^`+/.exec(rest)![0];
      const close = findRun(text, at + run.length, run);
      if (close === -1) {
        plain += run;
        at += run.length;
        continue;
      }
      flush();
      let code = text.slice(at + run.length, close).replace(/\n/g, ' ');
      if (code.length > 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim() !== '') {
        code = code.slice(1, -1);
      }
      pieces.push({ type: 'code', text: code });
      at = close + run.length;
      continue;
    }
    if (character === '*' || character === '_' || character === '~') {
      const emphasis = readEmphasis(text, at);
      if (emphasis) {
        flush();
        pieces.push(emphasis.piece);
        at = emphasis.end;
        continue;
      }
    }
    if (character === '[') {
      const link = readLink(text, at);
      if (link) {
        flush();
        pieces.push(link.piece);
        at = link.end;
        continue;
      }
    }
    if (character === '<') {
      const auto = /^<(https?:\/\/[^\s<>]+)>/i.exec(rest);
      if (auto) {
        flush();
        pieces.push({ type: 'link', href: auto[1]!, children: [{ type: 'text', text: auto[1]! }] });
        at += auto[0].length;
        continue;
      }
    }
    if ((character === 'h' || character === 'H') && !isWordCharacter(text[at - 1])) {
      const bare = BARE_URL.exec(rest);
      if (bare) {
        // Punctuation at the end belongs to the sentence, and a closing bracket with no opening one in the address.
        let href = bare[0].replace(/[.,:;!?'"*_~]+$/, '');
        while (href.endsWith(')') && (href.match(/\(/g) ?? []).length < (href.match(/\)/g) ?? []).length) {
          href = href.slice(0, -1);
        }
        flush();
        pieces.push({ type: 'link', href, children: [{ type: 'text', text: href }] });
        at += href.length;
        continue;
      }
    }
    plain += character;
    at += 1;
  }
  flush();
  return pieces;
}

/** Where the next run of exactly `run` backticks starts after `from`, or -1. */
function findRun(text: string, from: number, run: string): number {
  for (let at = from; at < text.length; at += 1) {
    if (text[at] === '`') {
      const found = /^`+/.exec(text.slice(at))![0];
      if (found === run) {
        return at;
      }
      at += found.length - 1;
    }
  }
  return -1;
}

/**
 * Bold (`**` or `__`), italics (`*` or `_`) or struck through (`~~`) starting at `at`, when it
 * opens and closes: the mark is followed by text, the closing one preceded by it, and an
 * underscore does not open or close inside a word, so that `snake_case_names` stay as they are.
 */
function readEmphasis(text: string, at: number): { piece: Inline; end: number } | null {
  const character = text[at]!;
  const run = /^([*_~])\1*/.exec(text.slice(at))![0];
  const width = character === '~' ? (run.length === 2 ? 2 : 0) : Math.min(run.length, 2);
  if (width === 0 || isSpace(text[at + width]) || (character === '_' && isWordCharacter(text[at - 1]))) {
    return null;
  }
  const mark = character.repeat(width);
  for (let close = text.indexOf(mark, at + width + 1); close !== -1; close = text.indexOf(mark, close + 1)) {
    const before = text[close - 1];
    const after = text[close + width];
    const closes = !isSpace(before) && !(character === '_' && isWordCharacter(after)) && after !== character;
    // A code span between the marks is read as code, so a mark inside it cannot close them.
    if (closes && !insideCode(text, at + width, close)) {
      const children = parseInline(text.slice(at + width, close));
      const piece: Inline = character === '~' ? { type: 'strike', children } : width === 2 ? { type: 'strong', children } : { type: 'em', children };
      return { piece, end: close + width };
    }
  }
  return null;
}

/** Whether `position` falls inside a code span of the text between `from` and it. */
function insideCode(text: string, from: number, position: number): boolean {
  for (let at = from; at < position; at += 1) {
    if (text[at] === '\\') {
      at += 1;
    } else if (text[at] === '`') {
      const run = /^`+/.exec(text.slice(at))![0];
      const close = findRun(text, at + run.length, run);
      if (close === -1) {
        at += run.length - 1;
      } else if (close + run.length > position) {
        return true;
      } else {
        at = close + run.length - 1;
      }
    }
  }
  return false;
}

/** `[text](address)` at `at`: a link when the address is a web address, otherwise null, so the whole is shown as written. */
function readLink(text: string, at: number): { piece: Inline; end: number } | null {
  let depth = 0;
  let close = -1;
  for (let position = at; position < text.length; position += 1) {
    if (text[position] === '\\') {
      position += 1;
    } else if (text[position] === '[') {
      depth += 1;
    } else if (text[position] === ']') {
      depth -= 1;
      if (depth === 0) {
        close = position;
        break;
      }
    }
  }
  if (close === -1 || text[close + 1] !== '(') {
    return null;
  }
  const end = text.indexOf(')', close + 2);
  if (end === -1) {
    return null;
  }
  const target = text.slice(close + 2, end).trim();
  const href = target.startsWith('<') && target.endsWith('>') ? target.slice(1, -1) : target.split(/\s+/)[0]!;
  if (!isWebAddress(href)) {
    return null;
  }
  return { piece: { type: 'link', href, children: parseInline(text.slice(at + 1, close)) }, end: end + 1 };
}
