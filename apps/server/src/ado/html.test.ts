// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { decodeEntities, htmlToText } from './html.js';

describe('htmlToText', () => {
  it('returns an empty string for nothing', () => {
    expect(htmlToText(null)).toBe('');
    expect(htmlToText(undefined)).toBe('');
    expect(htmlToText('')).toBe('');
  });

  it('leaves plain text alone', () => {
    expect(htmlToText('As a planner I want exports.\nSo that I can share them.')).toBe(
      'As a planner I want exports.\nSo that I can share them.',
    );
  });

  it('turns paragraphs, breaks and lists into lines', () => {
    const html = '<div>Export the plan.</div><p>It must:</p><ul><li>include <b>dose</b></li><li>be a PDF</li></ul>Done<br>Really';

    expect(htmlToText(html)).toBe('Export the plan.\nIt must:\n\n- include dose\n- be a PDF\nDone\nReally');
  });

  it('decodes entities', () => {
    expect(htmlToText('a &lt; b &amp;&amp; c &gt; d&nbsp;&quot;x&quot; &#39;y&#39; &#x41; &unknown;')).toBe(
      'a < b && c > d "x" \'y\' A &unknown;',
    );
  });

  it('keeps the address of a link', () => {
    expect(htmlToText('See <a href="https://dev.azure.com/org/P/_git/Contoso%20Web">the <b>sandbox</b></a>.')).toBe(
      'See the sandbox (https://dev.azure.com/org/P/_git/Contoso%20Web).',
    );
    expect(htmlToText("<a href='https://example.com'>https://example.com</a>")).toBe('https://example.com');
  });

  it('drops scripts and styles with their contents', () => {
    expect(htmlToText('<style>p{color:red}</style><p>Visible</p><script>alert(1)</script>')).toBe('Visible');
  });
});

describe('decodeEntities', () => {
  it('decodes what Azure DevOps stores for a bare &, < and > in a Markdown field, and keeps the rest as written', () => {
    // As read back on 27 November 2026, from "Map&lt;string, number&gt; &amp; x" and "a < b > c" written as Markdown.
    expect(decodeEntities('Map&lt;string, number&gt; &amp; x, a &lt; b &gt; c')).toBe('Map<string, number> & x, a < b > c');
    expect(decodeEntities('## Plan\n\n- <b>bold</b> &#39;quoted&#x27; &unknown; &')).toBe("## Plan\n\n- <b>bold</b> 'quoted' &unknown; &");
  });
});
