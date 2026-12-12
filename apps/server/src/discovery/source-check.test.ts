// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { StagePrompt } from '../stages/prompts.js';
import { codeSpan, copyOf, documentsWritten, isDocument, MAX_NAMED_PATHS, MAX_NAMED_SOURCES, sourceCheck, sourceCheckNote, sourceWords, withSourceCheck, type SourceCheck } from './source-check.js';
import type { PinnedSource, SourcesManifest } from './sources.js';

const COMMIT = '3f2a9c1e0b7d4a6f8e5c2b1a0d9f8e7c6b5a4d3c';
const docs: PinnedSource = { kind: 'repo', project: 'Platform', repo: 'Contoso Docs', commit: COMMIT, paths: ['/docs/format.md', '/docs/columns'] };
const item: PinnedSource = { kind: 'work-item', id: 4211, rev: 7 };
const copied: SourcesManifest = { files: [{ path: 'sources/work-items/4211-rev7.md', size: 120, source: 'work item #4211 at revision 7' }], skipped: [] };
/** A copy as `source-fetch.ts` describes it: the path, then the repo, project and short commit. */
const docsFile = (path: string) => ({ path: `sources/Platform/Contoso Docs-3f2a9c1e0b7d${path}`, size: 10, source: `${path} of "Contoso Docs" in "Platform" at commit 3f2a9c1e0b7d` });

describe('isDocument', () => {
  it('takes prose files for documents by their extension, in any case, and code, data and a bare extension for none', () => {
    expect(['README.md', 'docs/Guide.MARKDOWN', 'site/page.mdx', 'docs/api.rst', 'docs/howto.adoc', 'docs/howto.asciidoc', 'plan.org'].filter(isDocument)).toHaveLength(7);
    expect(['src/app.ts', 'package.json', 'docs/diagram.svg', 'docs/.md', 'md', 'src/md/index.ts', 'docs/readme.md.bak'].filter(isDocument)).toEqual([]);
  });

  it('takes a README, a CHANGELOG or a CONTRIBUTING with no extension or .txt for a document, and no other text file', () => {
    expect(['README', 'docs/readme.txt', 'CHANGELOG', 'pkg/Contributing.TXT'].filter(isDocument)).toHaveLength(4);
    expect(['CMakeLists.txt', 'requirements.txt', 'requirements-dev.txt', 'public/robots.txt', 'tests/fixtures/input.txt', 'NOTES.txt', 'LICENSE', 'Makefile', 'readme.ts', 'src/readme/index.ts'].filter(isDocument)).toEqual([]);
  });
});

describe('documentsWritten', () => {
  it('lists the documents a change adds, changes, renames or copies, by their new paths, once each, and none it deletes or only moves', () => {
    expect(
      documentsWritten([
        { status: 'added', path: 'docs/new.md' },
        { status: 'modified', path: 'src/app.ts' },
        { status: 'deleted', path: 'docs/old.md' },
        { status: 'renamed', path: 'docs/moved.rst', from: 'docs/was.rst', similarity: 92 },
        { status: 'renamed', path: 'docs/only-moved.md', from: 'docs/was.md', similarity: 100 },
        { status: 'renamed', path: 'src/notes.ts', from: 'src/notes.md' },
        { status: 'copied', path: 'docs/copy.adoc', from: 'docs/new.md' },
        { status: 'type-changed', path: 'docs/new.md' },
      ]),
    ).toEqual(['docs/new.md', 'docs/moved.rst', 'docs/copy.adoc']);
  });

  it('lists none for a change of code alone', () => {
    expect(documentsWritten([{ status: 'modified', path: 'src/app.ts' }, { status: 'added', path: 'src/app.test.ts' }])).toEqual([]);
  });
});

describe('sourceCheck', () => {
  it('runs on the sources of which a file or work item was copied, and names the rest as not copied', () => {
    expect(sourceCheck(true, ['docs/new.md'], { pinned: [docs, item], manifest: copied })).toEqual({ ran: true, checked: [item], uncopied: [docs] });
    expect(sourceCheck(true, ['docs/new.md'], { pinned: [docs, item], manifest: { files: [...copied.files, docsFile('/docs/columns/a.md')], skipped: [{ source: 'x', reason: 'subfolder' }] } })).toEqual({ ran: true, checked: [docs, item], uncopied: [] });
  });

  it('says nothing for a review without the discovery tools, or of a change that writes no document, sources or not', () => {
    expect(sourceCheck(false, ['docs/new.md'], { pinned: [docs], manifest: copied })).toBeNull();
    expect(sourceCheck(true, [], { pinned: [docs], manifest: copied })).toBeNull();
    expect(sourceCheck(false, [], null)).toBeNull();
  });

  it('says nothing for a review given no sources from the plan, as before the check', () => {
    expect(sourceCheck(true, ['docs/new.md'], null)).toBeNull();
    expect(sourceCheck(true, ['docs/new.md'], { pinned: [], manifest: { files: [], skipped: [{ source: 'Contoso Docs@main', reason: 'not-pinned' }] } })).toBeNull();
  });

  it('does not run, saying so, when none of the sources it was given could be copied', () => {
    expect(sourceCheck(true, ['docs/new.md'], { pinned: [docs], manifest: { files: [], skipped: [{ source: 'x', reason: 'failed' }] } })).toEqual({ ran: false, why: 'not-copied' });
    // A copy of another source is no copy of this one.
    expect(sourceCheck(true, ['docs/new.md'], { pinned: [docs], manifest: copied })).toEqual({ ran: false, why: 'not-copied' });
  });
});

describe('copyOf', () => {
  it('takes a copy for a repo source by its repo, project, commit and a path the source names or a folder holds, in any case', () => {
    expect(copyOf(docsFile('/docs/format.md'), docs)).toBe(true);
    expect(copyOf(docsFile('/docs/columns/a.md'), docs)).toBe(true);
    expect(copyOf(docsFile('/DOCS/Columns/b.md'), docs)).toBe(true);
    expect(copyOf(docsFile('/docs/a.md'), { ...docs, paths: ['/'] })).toBe(true);
  });

  it('takes no copy of another path, repo, project or commit for one, nor a path that only starts like a folder', () => {
    expect(copyOf(docsFile('/docs/other.md'), docs)).toBe(false);
    expect(copyOf(docsFile('/docs/columns-old/a.md'), docs)).toBe(false);
    expect(copyOf(docsFile('/docs/format.md'), { ...docs, repo: 'Contoso Api' })).toBe(false);
    expect(copyOf(docsFile('/docs/format.md'), { ...docs, project: 'Contoso' })).toBe(false);
    expect(copyOf(docsFile('/docs/format.md'), { ...docs, commit: 'a'.repeat(40) })).toBe(false);
  });

  it('takes a copy for a work item by its ID and revision', () => {
    expect(copyOf(copied.files[0]!, item)).toBe(true);
    expect(copyOf(copied.files[0]!, { ...item, rev: 8 })).toBe(false);
    expect(copyOf(copied.files[0]!, { ...item, id: 42 })).toBe(false);
  });
});

describe('withSourceCheck', () => {
  const prompt: StagePrompt = { stage: 'review', version: 'v1-review', instructions: 'Review the change.' };

  it("adds the check's instructions to the prompt only when the check runs, marking its version", () => {
    const ran = withSourceCheck(prompt, { ran: true, checked: [docs], uncopied: [] }, '## Claims checked\n\nCheck them.');

    expect(ran.instructions).toBe('Review the change.\n\n## Claims checked\n\nCheck them.');
    expect(ran.version).toMatch(/^v1-review\+source-check-[0-9a-f]{8}$/);
    expect(withSourceCheck(prompt, { ran: false, why: 'not-copied' }, 'Check them.')).toBe(prompt);
    expect(withSourceCheck(prompt, null, 'Check them.')).toBe(prompt);
  });
});

describe('sourceWords', () => {
  it("names a repo source's paths, repo, project and short commit, and a work item by its ID and revision, a path with a backtick exactly", () => {
    expect(sourceWords(docs)).toBe('`/docs/format.md`, `/docs/columns` of "Contoso Docs" in "Platform" at commit `3f2a9c1e0b7d`');
    expect(sourceWords({ ...docs, paths: ['/docs/a`b.md'] })).toBe('``/docs/a`b.md`` of "Contoso Docs" in "Platform" at commit `3f2a9c1e0b7d`');
    expect(sourceWords(item)).toBe('work item #4211 at revision 7');
  });

  it(`names the first ${MAX_NAMED_PATHS} paths of a source and counts the rest`, () => {
    const paths = ['/a.md', '/b.md', '/c.md', '/d.md', '/e.md'];

    expect(sourceWords({ ...docs, paths })).toBe('`/a.md`, `/b.md`, `/c.md`, and 2 more of "Contoso Docs" in "Platform" at commit `3f2a9c1e0b7d`');
    expect(sourceWords({ ...docs, paths: paths.slice(0, MAX_NAMED_PATHS) })).toBe('`/a.md`, `/b.md`, `/c.md` of "Contoso Docs" in "Platform" at commit `3f2a9c1e0b7d`');
  });
});

describe('codeSpan', () => {
  it('fences text one backtick longer than its longest run of them', () => {
    expect(codeSpan('/docs/a.md')).toBe('`/docs/a.md`');
    expect(codeSpan('/docs/a`b.md')).toBe('``/docs/a`b.md``');
    expect(codeSpan('/a``b`c')).toBe('```/a``b`c```');
  });

  it('pads text that starts or ends with a backtick or a space, which Markdown takes off again', () => {
    expect(codeSpan('`a')).toBe('`` `a ``');
    expect(codeSpan('a`')).toBe('`` a` ``');
    expect(codeSpan(' a ')).toBe('`  a  `');
  });
});

describe('sourceCheckNote', () => {
  it('says the check ran and names each source it ran on', () => {
    expect(sourceCheckNote({ ran: true, checked: [docs, item], uncopied: [] })).toBe(
      [
        "**Checked against the plan's sources.** This change writes documents, so the review checked what they say about other repos and work items against the 2 sources from the plan that it was given and could be copied:",
        '',
        `- ${sourceWords(docs)}`,
        '- work item #4211 at revision 7',
      ].join('\n'),
    );
    expect(sourceCheckNote({ ran: true, checked: [item], uncopied: [] })).toContain('against the source from the plan that it was given and could be copied:\n\n- work item #4211 at revision 7');
  });

  it('names the sources that could not be copied apart, as not checked against', () => {
    const note = sourceCheckNote({ ran: true, checked: [item], uncopied: [docs] });

    expect(note).toBe(
      [
        "**Checked against the plan's sources.** This change writes documents, so the review checked what they say about other repos and work items against the source from the plan that it was given and could be copied:",
        '',
        '- work item #4211 at revision 7',
        '',
        "One source from the plan had nothing copied, so nothing was checked against it; the job's record says why:",
        '',
        `- ${sourceWords(docs)}`,
      ].join('\n'),
    );
    expect(sourceCheckNote({ ran: true, checked: [item], uncopied: [docs, { ...docs, repo: 'Contoso Api' }] })).toContain('2 sources from the plan had nothing copied, so nothing was checked against them;');
  });

  it('names the first sources of each list one by one and counts the rest', () => {
    const many = Array.from({ length: MAX_NAMED_SOURCES + 3 }, (_, at): PinnedSource => ({ kind: 'work-item', id: 100 + at, rev: 1 }));
    const note = sourceCheckNote({ ran: true, checked: many, uncopied: many.map((each) => ({ ...each, rev: 2 })) });

    expect(note).toContain(`against the ${MAX_NAMED_SOURCES + 3} sources from the plan that it was given and could be copied:`);
    expect(note).toContain(`- work item #${100 + MAX_NAMED_SOURCES - 1} at revision 1\n- and 3 more, which the job's record lists`);
    expect(note).toContain(`- work item #${100 + MAX_NAMED_SOURCES - 1} at revision 2\n- and 3 more, which the job's record lists`);
    expect(note).not.toContain(`#${100 + MAX_NAMED_SOURCES} at`);
  });

  it('says why the check did not run, and nothing when nothing is to be said', () => {
    const check: SourceCheck = { ran: false, why: 'not-copied' };

    expect(sourceCheckNote(check)).toMatch(/^\*\*Not checked against sources\.\*\* This change writes documents, but /);
    expect(sourceCheckNote(check)).toContain('none of the sources from the plan that the review was given could be copied');
    expect(sourceCheckNote(null)).toBe('');
  });
});
