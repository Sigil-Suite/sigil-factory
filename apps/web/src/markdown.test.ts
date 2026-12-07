// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { isWebAddress, parseInline, parseMarkdown, type Inline } from './markdown.js';

const text = (value: string): Inline => ({ type: 'text', text: value });
const paragraph = (...children: Inline[]) => ({ type: 'paragraph', children });

describe('the blocks of an agent’s Markdown', () => {
  it('reads what implement wrote in reference suite run h059r: a paragraph, headings and a list with a list nested in it', () => {
    const blocks = parseMarkdown(
      [
        'I added `remaining()` to `TaskList`.',
        '',
        '## Changes',
        '',
        '- **`lib/tasks.js`**: added `remaining()`.',
        '- **`lib/tasks.test.js`**: added five tests:',
        '  - `counts no tasks remaining on an empty list`',
        '  - `counts a task completed twice only once`.',
        '',
        '## Verification',
        '',
        '- `npm test`: 10 tests, 10 passed.',
      ].join('\n'),
    );

    expect(blocks.map((block) => block.type)).toEqual(['paragraph', 'heading', 'list', 'heading', 'list']);
    expect(blocks[1]).toEqual({ type: 'heading', level: 2, children: [text('Changes')] });
    const changes = blocks[2]!;
    expect(changes).toMatchObject({ type: 'list', ordered: false, start: 1 });
    if (changes.type !== 'list') throw new Error('not a list');
    expect(changes.items).toHaveLength(2);
    expect(changes.items[0]).toEqual([paragraph({ type: 'strong', children: [{ type: 'code', text: 'lib/tasks.js' }] }, text(': added '), { type: 'code', text: 'remaining()' }, text('.'))]);
    expect(changes.items[1]!.map((block) => block.type)).toEqual(['paragraph', 'list']);
    expect(changes.items[1]![1]).toMatchObject({ type: 'list', items: [[paragraph({ type: 'code', text: 'counts no tasks remaining on an empty list' })], [{ type: 'paragraph' }]] });
  });

  it('reads headings of every level, with closing marks dropped, and a lone mark as an empty heading', () => {
    expect(parseMarkdown('# One\n### Three ###\n###### Six\n#')).toEqual([
      { type: 'heading', level: 1, children: [text('One')] },
      { type: 'heading', level: 3, children: [text('Three')] },
      { type: 'heading', level: 6, children: [text('Six')] },
      { type: 'heading', level: 1, children: [] },
    ]);
    // Seven marks, or none followed by a space, is not a heading.
    expect(parseMarkdown('####### Seven\n#hashtag')).toEqual([paragraph(text('####### Seven'), { type: 'break' }, text('#hashtag'))]);
  });

  it('keeps a line break inside a paragraph, and starts a new paragraph after a blank line', () => {
    expect(parseMarkdown('First line\nsecond line\n\nNext')).toEqual([paragraph(text('First line'), { type: 'break' }, text('second line')), paragraph(text('Next'))]);
  });

  it('reads a fenced code block as written, with its language, and with no closing fence to the end', () => {
    expect(parseMarkdown('```ts\nconst a = 1;\n\n  **not bold**\n```\nAfter')).toEqual([
      { type: 'code', language: 'ts', text: 'const a = 1;\n\n  **not bold**' },
      paragraph(text('After')),
    ]);
    expect(parseMarkdown('~~~~\nopen\n~~~')).toEqual([{ type: 'code', language: '', text: 'open\n~~~' }]);
    // An indented fence takes as much indentation off its lines.
    expect(parseMarkdown('  ```\n    two more\n  ```')).toEqual([{ type: 'code', language: '', text: '  two more' }]);
  });

  it('reads rules, and block quotes with blocks of their own', () => {
    expect(parseMarkdown('Above\n\n---\n* * *\n> Quoted **text**\n> - an item')).toEqual([
      paragraph(text('Above')),
      { type: 'rule' },
      { type: 'rule' },
      { type: 'quote', blocks: [paragraph(text('Quoted '), { type: 'strong', children: [text('text')] }), { type: 'list', ordered: false, start: 1, items: [[paragraph(text('an item'))]] }] },
    ]);
  });

  it('reads numbered lists, from the number they start at, and tells them from bulleted ones', () => {
    expect(parseMarkdown('3. three\n4. four\n- a bullet')).toEqual([
      { type: 'list', ordered: true, start: 3, items: [[paragraph(text('three'))], [paragraph(text('four'))]] },
      { type: 'list', ordered: false, start: 1, items: [[paragraph(text('a bullet'))]] },
    ]);
    // A different bullet starts another list, as does a different number mark.
    expect(parseMarkdown('- a\n* b\n1) c\n2. d').map((block) => block.type === 'list' && block.items.length)).toEqual([1, 1, 1, 1]);
  });

  it('keeps a list going over blank lines between its items, and an item over a blank line before an indented paragraph', () => {
    const [list] = parseMarkdown('- one\n\n- two\n\n  more of two\n- three');
    expect(list).toEqual({
      type: 'list',
      ordered: false,
      start: 1,
      items: [[paragraph(text('one'))], [paragraph(text('two')), paragraph(text('more of two'))], [paragraph(text('three'))]],
    });
  });

  it('ends a list at a blank line followed by a line indented less than its text', () => {
    expect(parseMarkdown('- one\n\nAfter the list').map((block) => block.type)).toEqual(['list', 'paragraph']);
    expect(parseMarkdown('- one\n')).toEqual([{ type: 'list', ordered: false, start: 1, items: [[paragraph(text('one'))]] }]);
  });

  it('carries an item’s paragraph on to a line indented less, and ends the item at a new block', () => {
    expect(parseMarkdown('- one\ncarried on\n# Heading')).toEqual([
      { type: 'list', ordered: false, start: 1, items: [[paragraph(text('one'), { type: 'break' }, text('carried on'))]] },
      { type: 'heading', level: 1, children: [text('Heading')] },
    ]);
  });

  it('reads an empty item, a tab after the mark, and text five spaces after it as indented', () => {
    expect(parseMarkdown('-\n-\tTabbed\n-      Far')).toEqual([
      {
        type: 'list',
        ordered: false,
        start: 1,
        items: [[], [paragraph(text('Tabbed'))], [paragraph(text('Far'))]],
      },
    ]);
  });

  it('nests a list indented with a tab', () => {
    const [list] = parseMarkdown('- outer\n\t- inner');
    expect(list).toMatchObject({ type: 'list', items: [[{ type: 'paragraph' }, { type: 'list', items: [[paragraph(text('inner'))]] }]] });
  });

  it('does not let a paragraph be cut by a numbered line that does not start at 1, or by an empty item', () => {
    expect(parseMarkdown('In 2024\n2. was a year\n-').map((block) => block.type)).toEqual(['paragraph']);
    expect(parseMarkdown('Steps:\n1. first').map((block) => block.type)).toEqual(['paragraph', 'list']);
  });

  it('reads a table with its alignment, a missing cell as empty and an escaped pipe in a cell', () => {
    expect(parseMarkdown('| Check | Result | Count |\n|:---|:---:|---:|\n| `a` | **ok** | 1 |\n| b \\| c | | \n\nAfter')).toEqual([
      {
        type: 'table',
        align: ['left', 'center', 'right'],
        header: [[text('Check')], [text('Result')], [text('Count')]],
        rows: [
          [[{ type: 'code', text: 'a' }], [{ type: 'strong', children: [text('ok')] }], [text('1')]],
          [[text('b | c')], [], []],
        ],
      },
      paragraph(text('After')),
    ]);
    // Without the pipes at the ends, and with no alignment.
    expect(parseMarkdown('a | b\n--|--\n1 | 2')).toMatchObject([{ type: 'table', align: [null, null], rows: [[[text('1')], [text('2')]]] }]);
  });

  it('does not read a table whose dash row has another number of cells, or a pipe in a paragraph', () => {
    expect(parseMarkdown('a | b\n---\n').map((block) => block.type)).toEqual(['paragraph', 'rule']);
    expect(parseMarkdown('x | y')).toEqual([paragraph(text('x | y'))]);
  });

  it('reads Windows line breaks as any other', () => {
    expect(parseMarkdown('# A\r\n\r\nB\rC')).toEqual([{ type: 'heading', level: 1, children: [text('A')] }, paragraph(text('B'), { type: 'break' }, text('C'))]);
  });

  it('shows HTML as the text it is', () => {
    expect(parseMarkdown('<script>alert(1)</script>')).toEqual([paragraph(text('<script>alert(1)</script>'))]);
  });
});

describe('the inline pieces of a line', () => {
  it('reads code spans, keeping what is in them as written, and a run of backticks with no match as text', () => {
    expect(parseInline('run `npm *test*` now')).toEqual([text('run '), { type: 'code', text: 'npm *test*' }, text(' now')]);
    expect(parseInline('`` a ` b ``')).toEqual([{ type: 'code', text: 'a ` b' }]);
    expect(parseInline('`  `')).toEqual([{ type: 'code', text: '  ' }]);
    expect(parseInline('a ``` b')).toEqual([text('a ``` b')]);
    expect(parseInline('`a\nb`')).toEqual([{ type: 'code', text: 'a b' }]);
    // A longer run inside is skipped over while the closing run is looked for.
    expect(parseInline('`a ``` b`')).toEqual([{ type: 'code', text: 'a ``` b' }]);
  });

  it('reads bold, italics and struck-through text, nested', () => {
    expect(parseInline('**bold** and *it* and __b__ and _i_ and ~~gone~~')).toEqual([
      { type: 'strong', children: [text('bold')] },
      text(' and '),
      { type: 'em', children: [text('it')] },
      text(' and '),
      { type: 'strong', children: [text('b')] },
      text(' and '),
      { type: 'em', children: [text('i')] },
      text(' and '),
      { type: 'strike', children: [text('gone')] },
    ]);
    expect(parseInline('**bold *and* more**')).toEqual([{ type: 'strong', children: [text('bold '), { type: 'em', children: [text('and')] }, text(' more')] }]);
  });

  it('leaves underscores inside words, a mark followed by a space, an unclosed mark and a single tilde as text', () => {
    expect(parseInline('snake_case_name')).toEqual([text('snake_case_name')]);
    expect(parseInline('2 * 3 * 4')).toEqual([text('2 * 3 * 4')]);
    expect(parseInline('**open')).toEqual([text('**open')]);
    expect(parseInline('~a~')).toEqual([text('~a~')]);
    // A closing mark preceded by a space does not close; the next one does.
    expect(parseInline('*a * b*')).toEqual([{ type: 'em', children: [text('a * b')] }]);
  });

  it('does not close emphasis on a mark inside a code span', () => {
    expect(parseInline('*see `a*b` here*')).toEqual([{ type: 'em', children: [text('see '), { type: 'code', text: 'a*b' }, text(' here')] }]);
    expect(parseInline('*a `b` c*')).toEqual([{ type: 'em', children: [text('a '), { type: 'code', text: 'b' }, text(' c')] }]);
    // An escaped mark and an unclosed backtick between the marks are passed over.
    expect(parseInline('*a \\` b*')).toEqual([{ type: 'em', children: [text('a ` b')] }]);
    expect(parseInline('*a ` b*')).toEqual([{ type: 'em', children: [text('a ` b')] }]);
  });

  it('makes links of web addresses only, written as links, between angle brackets or bare', () => {
    expect(parseInline('see [the **docs**](https://example.com/a "Title") now')).toEqual([
      text('see '),
      { type: 'link', href: 'https://example.com/a', children: [text('the '), { type: 'strong', children: [text('docs')] }] },
      text(' now'),
    ]);
    expect(parseInline('[a [nested] b](<http://example.com>)')).toEqual([{ type: 'link', href: 'http://example.com', children: [text('a [nested] b')] }]);
    expect(parseInline('<https://example.com/x>')).toEqual([{ type: 'link', href: 'https://example.com/x', children: [text('https://example.com/x')] }]);
    expect(parseInline('Open https://example.com/x?y=1. Then')).toEqual([text('Open '), { type: 'link', href: 'https://example.com/x?y=1', children: [text('https://example.com/x?y=1')] }, text('. Then')]);
    expect(parseInline('(see https://en.wikipedia.org/wiki/A_(b))')).toEqual([text('(see '), { type: 'link', href: 'https://en.wikipedia.org/wiki/A_(b)', children: [text('https://en.wikipedia.org/wiki/A_(b)')] }, text(')')]);
  });

  it('shows a link to anything but a web address as written, and a broken link as text', () => {
    expect(parseInline('[click](javascript:alert(1))')).toEqual([text('[click](javascript:alert(1))')]);
    expect(parseInline('[mail](mailto:a@example.com)')).toEqual([text('[mail](mailto:a@example.com)')]);
    expect(parseInline('[open')).toEqual([text('[open')]);
    expect(parseInline('[label] alone')).toEqual([text('[label] alone')]);
    // With no closing bracket, the address is still one written out.
    expect(parseInline('[label](https://example.com')).toEqual([text('[label]('), { type: 'link', href: 'https://example.com', children: [text('https://example.com')] }]);
    expect(parseInline('[a \\] b](https://example.com)')).toEqual([{ type: 'link', href: 'https://example.com', children: [text('a ] b')] }]);
    expect(parseInline('<javascript:alert(1)>')).toEqual([text('<javascript:alert(1)>')]);
    // A web address inside a word is not one.
    expect(parseInline('xhttps://example.com')).toEqual([text('xhttps://example.com')]);
    expect(parseInline('hello')).toEqual([text('hello')]);
  });

  it('takes a backslash before punctuation as making it literal, and keeps one before anything else', () => {
    expect(parseInline('\\*not em\\* and \\a')).toEqual([text('*not em* and \\a')]);
    expect(parseInline('end\\')).toEqual([text('end\\')]);
  });

  it('tells a web address by its scheme', () => {
    expect(isWebAddress('HTTPS://example.com')).toBe(true);
    expect(isWebAddress('ftp://example.com')).toBe(false);
    expect(isWebAddress('https://exa mple.com')).toBe(false);
  });
});
