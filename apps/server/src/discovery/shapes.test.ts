// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { fieldInfoOf } from '../ado/related-items.js';
import { fieldsAnswer } from '../ado/process-shapes.js';
import {
  codeSearchAnswerOf,
  commentsOf,
  discoveredWorkItem,
  folderOf,
  isCommitId,
  isFolderAnswer,
  itemDetailsOf,
  pullRequestDetailOf,
  pullRequestsOf,
  refCommit,
  refLookups,
  refusedToStart,
  reposOf,
  runOf,
  runsOf,
  textOf,
  titleHasAnyWord,
  wikiPageOf,
  wikiPagePath,
  wikiSearchAnswerOf,
  wikisOf,
  workItemSearchAnswerOf,
} from './shapes.js';

const COMMIT = 'b'.repeat(40);
const bytes = (text: string) => new TextEncoder().encode(text);

describe("Code Search's answer", () => {
  it('gives each file with its project, repo, path, branch, commit and how many places match', () => {
    const answer = codeSearchAnswerOf({
      count: 41,
      infoCode: 0,
      results: [
        {
          fileName: 'widgets.md',
          path: '/docs/widgets.md',
          matches: { content: [{ charOffset: 2 }, { charOffset: 20 }], fileName: [{ charOffset: 0 }] },
          project: { name: 'Contoso Labs' },
          repository: { name: 'Contoso Docs' },
          versions: [{ branchName: 'main', changeId: COMMIT }],
        },
        { path: '/b.md', project: { name: 'Contoso Labs' }, repository: { name: 'Contoso Docs' } },
      ],
    });

    expect(answer).toEqual({
      total: 41,
      infoCode: 0,
      hits: [
        { project: 'Contoso Labs', repo: 'Contoso Docs', path: '/docs/widgets.md', branch: 'main', commit: COMMIT, matches: 2 },
        { project: 'Contoso Labs', repo: 'Contoso Docs', path: '/b.md', branch: null, commit: null, matches: 0 },
      ],
    });
  });

  it('reads an answer missing what it uses as an empty one', () => {
    expect(codeSearchAnswerOf(null)).toEqual({ total: 0, infoCode: 0, hits: [] });
    expect(codeSearchAnswerOf({ count: '3', infoCode: 15, results: 'none' })).toEqual({ total: 3, infoCode: 15, hits: [] });
  });
});

describe("work item search's answer", () => {
  it('gives each work item with its ID as a number and the passages that matched, unmarked and once each', () => {
    const answer = workItemSearchAnswerOf({
      count: 1,
      infoCode: 0,
      results: [
        {
          project: { name: 'Contoso Labs' },
          fields: { 'system.id': '7', 'system.workitemtype': 'Feature', 'system.title': 'Gizmo export', 'system.state': 'New' },
          hits: [
            { fieldReferenceName: 'system.title', highlights: ['<highlighthit>Gizmo</highlighthit> export'] },
            { fieldReferenceName: 'system.description', highlights: ['Every <HIGHLIGHTHIT>gizmo</HIGHLIGHTHIT>', ' ', 'Gizmo export'] },
            { fieldReferenceName: 'system.tags', highlights: 'not a list' },
          ],
        },
      ],
    });

    expect(answer).toEqual({ total: 1, infoCode: 0, hits: [{ id: 7, project: 'Contoso Labs', type: 'Feature', state: 'New', title: 'Gizmo export', highlights: ['Gizmo export', 'Every gizmo'] }] });
  });
});

describe('the repos listed', () => {
  it('gives each with its project and default branch by name, sorted, an empty one without a branch, and none without a name', () => {
    expect(
      reposOf({
        value: [
          { name: 'Web', project: { name: 'Contoso Labs' }, defaultBranch: 'refs/heads/main' },
          { name: 'Docs', project: { name: 'Contoso Labs' }, defaultBranch: 'refs/heads/develop' },
          { name: 'Empty', project: { name: 'Another' } },
          { project: { name: 'Contoso Labs' } },
        ],
      }),
    ).toEqual([
      { project: 'Another', name: 'Empty', defaultBranch: null },
      { project: 'Contoso Labs', name: 'Docs', defaultBranch: 'develop' },
      { project: 'Contoso Labs', name: 'Web', defaultBranch: 'main' },
    ]);
  });
});

describe('finding the commit a ref is', () => {
  it('takes a full commit ID as it is, and looks for a branch then a tag of any other name', () => {
    expect(isCommitId(COMMIT.toUpperCase())).toBe(true);
    expect(isCommitId('bbbbbbb')).toBe(false);
    expect(refLookups(COMMIT.toUpperCase())).toEqual([{ kind: 'commit', commit: COMMIT }]);
    expect(refLookups('refs/heads/release/1.0')).toEqual([{ kind: 'branch', name: 'release/1.0' }]);
    expect(refLookups('refs/tags/v1.0')).toEqual([{ kind: 'tag', name: 'v1.0' }]);
    expect(refLookups('v1.0')).toEqual([
      { kind: 'branch', name: 'v1.0' },
      { kind: 'tag', name: 'v1.0' },
    ]);
  });

  it('takes only the ref of exactly the name, and an annotated tag at the commit it points to', () => {
    const refs = {
      value: [
        { name: 'refs/heads/main-old', objectId: 'c'.repeat(40) },
        { name: 'refs/heads/main', objectId: COMMIT },
        { name: 'refs/tags/v1.0', objectId: 'd'.repeat(40), peeledObjectId: 'e'.repeat(40) },
        { name: 'refs/tags/v1.1', objectId: 'f'.repeat(40) },
      ],
    };

    expect(refCommit(refs, 'branch', 'main')).toBe(COMMIT);
    expect(refCommit(refs, 'tag', 'v1.0')).toBe('e'.repeat(40));
    expect(refCommit(refs, 'tag', 'v1.1')).toBe('f'.repeat(40));
    expect(refCommit(refs, 'branch', 'mai')).toBeNull();
    expect(refCommit({ value: [{ name: 'refs/heads/x' }] }, 'branch', 'x')).toBeNull();
  });
});

describe('a folder listed', () => {
  it('tells the folder itself from what is in it, folders first, and a file asked for as a folder', () => {
    const listed = {
      value: [
        { path: '/docs', gitObjectType: 'tree', isFolder: true },
        { path: '/docs/b.md', gitObjectType: 'blob' },
        { path: '/docs/api', gitObjectType: 'tree' },
        { path: '/docs/a.md', gitObjectType: 'blob' },
      ],
    };

    expect(folderOf(listed, '/DOCS')).toEqual({
      self: 'folder',
      entries: [
        { path: '/docs/api', folder: true },
        { path: '/docs/a.md', folder: false },
        { path: '/docs/b.md', folder: false },
      ],
    });
    expect(folderOf({ value: [{ path: '/a.md', gitObjectType: 'blob' }] }, '/a.md')).toEqual({ self: 'file', entries: [] });
    expect(folderOf({}, '/x')).toEqual({ self: null, entries: [] });
  });
});

describe("a file's bytes", () => {
  it('are text when they are UTF-8 with no NUL, with CRLF line endings and the byte-order mark taken off', () => {
    expect(textOf(bytes('﻿one\r\ntwo\n'))).toBe('one\ntwo\n');
    expect(textOf(bytes('café'))).toBe('café');
    expect(textOf(new Uint8Array([0x50, 0x4e, 0x47, 0x00, 0x01]))).toBeNull();
    expect(textOf(new Uint8Array([0xc3, 0x28]))).toBeNull();
  });

  it("are a folder's metadata when they are JSON saying it is a tree", () => {
    expect(isFolderAnswer('application/json; charset=utf-8', bytes(JSON.stringify({ gitObjectType: 'tree' })))).toBe(true);
    expect(isFolderAnswer('application/json', bytes(JSON.stringify({ isFolder: true })))).toBe(true);
    // A JSON file of the repo is a file, whatever its type says.
    expect(isFolderAnswer('application/octet-stream', bytes(JSON.stringify({ isFolder: true })))).toBe(false);
    expect(isFolderAnswer('application/json', bytes('{"name":"package"}'))).toBe(false);
    expect(isFolderAnswer('application/json', bytes('not json'))).toBe(false);
  });
});

describe('a work item read whole', () => {
  it('gives its fields as a related item has them, each link to a work item by its name with what the batch read says of it, and any other link by its kind and name', () => {
    const read = discoveredWorkItem(
      {
        id: 12,
        rev: 4,
        fields: {
          'System.TeamProject': 'Contoso Labs',
          'System.WorkItemType': 'User Story',
          'System.State': 'Active',
          'System.Title': 'Export',
          'System.Description': '<div>Rows are comma separated</div>',
        },
        relations: [
          { rel: 'System.LinkTypes.Hierarchy-Reverse', url: 'https://dev.azure.com/example/_apis/wit/workItems/3', attributes: { name: 'Parent' } },
          { rel: 'System.LinkTypes.Related', url: 'https://dev.azure.com/example/_apis/wit/workItems/9' },
          { rel: 'Hyperlink', url: 'https://example.com/spec', attributes: {} },
          { rel: 'AttachedFile', url: 'https://dev.azure.com/example/_apis/wit/attachments/1', attributes: { name: 'spec.md' } },
          {},
        ],
      },
      fieldInfoOf(fieldsAnswer()),
      { fields: [], states: { active: 'InProgress' } },
      new Map([[3, { title: 'Exports', type: 'Feature', state: 'New' }]]),
    );

    expect(read).toMatchObject({ id: 12, rev: 4, project: 'Contoso Labs', type: 'User Story', state: 'Active', stateCategory: 'InProgress', title: 'Export' });
    expect(read.fields).toEqual([{ name: 'Description', text: 'Rows are comma separated' }]);
    expect(read.links).toEqual([
      { relation: 'Parent', id: 3, url: 'https://dev.azure.com/example/_apis/wit/workItems/3', title: 'Exports', type: 'Feature', state: 'New' },
      { relation: 'System.LinkTypes.Related', id: 9, url: 'https://dev.azure.com/example/_apis/wit/workItems/9' },
      { relation: 'Hyperlink', id: null, url: 'https://example.com/spec' },
      { relation: 'AttachedFile (spec.md)', id: null, url: 'https://dev.azure.com/example/_apis/wit/attachments/1' },
      { relation: 'Link', id: null, url: '' },
    ]);
  });

  it('reads one with nothing it uses as empty, its state of no known category', () => {
    expect(discoveredWorkItem({}, null, null, new Map())).toMatchObject({ id: 0, rev: 0, project: '', type: '', state: '', stateCategory: '', title: '', links: [] });
  });

  it("reads a batch's work items by ID, leaving out one without an ID", () => {
    expect(itemDetailsOf({ value: [{ id: 3, fields: { 'System.Title': 'Exports', 'System.WorkItemType': 'Feature', 'System.State': 'New' } }, { fields: {} }] })).toEqual(new Map([[3, { title: 'Exports', type: 'Feature', state: 'New' }]]));
  });
});

describe("a wiki's answers (story 994)", () => {
  it("reads a page's path from its file's: spaces from dashes, a dash from %2D, under the wiki's mapped folder, without .md", () => {
    expect(wikiPagePath('/Design/Contoso-export-format.md')).toBe('/Design/Contoso export format');
    expect(wikiPagePath('/Export-format-%2D-v2.md')).toBe('/Export format - v2');
    expect(wikiPagePath('/docs/wiki/API/Gizmos.md', '/docs/wiki')).toBe('/API/Gizmos');
    expect(wikiPagePath('/docs/wiki/API.md', '/docs/wiki/')).toBe('/API');
    expect(wikiPagePath('/Odd-%ZZ.md')).toBe('/Odd %ZZ');
    expect(wikiPagePath('/')).toBe('/');
  });

  it("gives each page search found by its page path, with its wiki and project and the passages of its text, not of its file's name", () => {
    const answer = wikiSearchAnswerOf({
      count: 18,
      infoCode: 0,
      results: [
        {
          fileName: 'Design.md',
          path: '/Design.md',
          project: { name: 'Contoso Labs' },
          wiki: { name: 'Contoso-Old.wiki', mappedPath: '/' },
          hits: [
            { fieldReferenceName: 'fileNames', highlights: ['<highlighthit>Design</highlighthit>'] },
            { fieldReferenceName: 'content', highlights: ['Each <highlighthit>design</highlighthit> page.', 'Each <highlighthit>design</highlighthit> page.'] },
          ],
        },
        { path: '/Odd.md', wiki: {} },
      ],
    });

    expect(answer).toEqual({
      total: 18,
      infoCode: 0,
      hits: [
        { project: 'Contoso Labs', wiki: 'Contoso-Old.wiki', path: '/Design', highlights: ['Each design page.'] },
        { project: '', wiki: '', path: '/Odd', highlights: [] },
      ],
    });
    expect(wikiSearchAnswerOf(null)).toEqual({ total: 0, infoCode: 0, hits: [] });
  });

  it("reads the wikis with their types, and a page with its text and the paths of the pages under it; the root has none of its own", () => {
    expect(wikisOf({ count: 2, value: [{ name: 'Contoso-Old.wiki', type: 'projectWiki' }, { name: 'API', type: 'codeWiki' }, { type: 'codeWiki' }] })).toEqual([
      { name: 'Contoso-Old.wiki', type: 'projectWiki' },
      { name: 'API', type: 'codeWiki' },
    ]);
    expect(wikiPageOf({ path: '/Design', content: '# Design', subPages: [{ path: '/Design/A', subPages: [] }, { order: 1 }] })).toEqual({ path: '/Design', content: '# Design', subPages: ['/Design/A'] });
    expect(wikiPageOf({ path: '/', content: '', subPages: [{ path: '/Design' }] })).toEqual({ path: '/', content: '', subPages: ['/Design'] });
    expect(wikiPageOf(undefined)).toEqual({ path: '/', content: '', subPages: [] });
  });
});

describe("a pipeline run's answers (story 994)", () => {
  it('reads a run with its pipeline, result, branch, commit and times, and one not finished without a result or an end', () => {
    expect(runOf({ id: 773, buildNumber: '20261212.15', status: 'completed', result: 'failed', definition: { id: 3, name: 'Contoso Web CI' }, sourceBranch: 'refs/heads/main', sourceVersion: COMMIT, reason: 'manual', queueTime: 'q', finishTime: 'f' })).toEqual({
      id: 773,
      number: '20261212.15',
      pipeline: { id: 3, name: 'Contoso Web CI' },
      status: 'completed',
      result: 'failed',
      branch: 'refs/heads/main',
      commit: COMMIT,
      reason: 'manual',
      queued: 'q',
      finished: 'f',
    });
    expect(runOf({ id: 778, status: 'inProgress', result: null, finishTime: null })).toMatchObject({ number: '778', result: null, finished: null, branch: null, pipeline: { id: 0, name: '' } });
    expect(runsOf({ count: 1, value: [{ id: 1 }] }).map((run) => run.id)).toEqual([1]);
  });

  it("reads why Azure DevOps refused to start a run: its errors and warnings, nothing else", () => {
    expect(refusedToStart({ validationResults: [{ result: 'error', message: 'Not valid.' }, { result: 'warning', message: 'Old.' }, { result: 'ok', message: 'Fine.' }, { result: 'error' }] })).toEqual([
      { type: 'error', message: 'Not valid.' },
      { type: 'warning', message: 'Old.' },
    ]);
    expect(refusedToStart({ validationResults: [] })).toEqual([]);
  });
});

describe("a pull request's answers (story 994)", () => {
  const raw = {
    pullRequestId: 479,
    title: 'Export gizmos',
    description: 'Exports rows.',
    status: 'completed',
    isDraft: false,
    createdBy: { displayName: 'Ana Author' },
    creationDate: 'c',
    closedDate: 'd',
    sourceRefName: 'refs/heads/feature/export',
    targetRefName: 'refs/heads/main',
    repository: { name: 'Contoso Web', project: { name: 'Contoso Labs' } },
    reviewers: [
      { displayName: 'Ben Reviewer', vote: 10 },
      { displayName: '[Contoso Labs]\\Contributors', vote: 10, isContainer: true },
    ],
  };

  it('reads a pull request in a list with its branches without refs/heads/, and one still open with no close', () => {
    expect(pullRequestsOf({ value: [raw, { pullRequestId: 480, status: 'active', closedDate: null }] })).toEqual([
      { id: 479, project: 'Contoso Labs', repo: 'Contoso Web', title: 'Export gizmos', status: 'completed', isDraft: false, author: 'Ana Author', source: 'feature/export', target: 'main', created: 'c', closed: 'd' },
      { id: 480, project: '', repo: '', title: '', status: 'active', isDraft: false, author: '', source: '', target: '', created: null, closed: null },
    ]);
  });

  it("keeps the threads people wrote and their comments, leaving out what Azure DevOps wrote itself, what was deleted, and a group's vote", () => {
    const read = pullRequestDetailOf(raw, {
      value: [
        { id: 1549, comments: [{ commentType: 'system', content: 'The reference refs/heads/feature/export was updated.', author: { displayName: 'Microsoft.VisualStudio.Services.TFS' } }] },
        { id: 1550, status: 'closed', comments: [{ commentType: 'text', content: 'Addressed.', author: { displayName: 'Ana Author' } }, { commentType: 'text', content: 'Gone.', isDeleted: true }] },
        { id: 1551, status: 'active', threadContext: { filePath: '/src/export.ts', rightFileStart: { line: 12 } }, comments: [{ commentType: 'text', content: 'Quote the fields.', author: { displayName: 'Ben Reviewer' } }] },
        { id: 1552, status: 'active', threadContext: { filePath: '/src/old.ts', leftFileStart: { line: 4 } }, comments: [{ content: 'Why removed?', author: { displayName: 'Ben Reviewer' } }] },
        { id: 1553, status: 'active', isDeleted: true, comments: [{ commentType: 'text', content: 'Deleted thread.' }] },
      ],
    });

    expect(read.description).toBe('Exports rows.');
    expect(read.reviewers).toEqual([{ name: 'Ben Reviewer', vote: 10 }]);
    expect(read.threads).toEqual([
      { id: 1550, status: 'closed', filePath: null, line: null, comments: [{ author: 'Ana Author', text: 'Addressed.' }] },
      { id: 1551, status: 'active', filePath: '/src/export.ts', line: 12, comments: [{ author: 'Ben Reviewer', text: 'Quote the fields.' }] },
      { id: 1552, status: 'active', filePath: '/src/old.ts', line: 4, comments: [{ author: 'Ben Reviewer', text: 'Why removed?' }] },
    ]);
  });
});

describe('a search of pull request titles (story 994)', () => {
  it('finds a title by any one of the words, whole, in any case and order, as Azure DevOps does, and not by a part of one', () => {
    const title = 'Contoso live check hs30h: merge restart';

    expect(titleHasAnyWord(title, 'HS30H')).toBe(true);
    expect(titleHasAnyWord(title, 'restart merge')).toBe(true);
    expect(titleHasAnyWord(title, 'zzqqxx hs30h')).toBe(true);
    expect(titleHasAnyWord(title, 'hs30')).toBe(false);
    expect(titleHasAnyWord(title, 'zzqqxx')).toBe(false);
    expect(titleHasAnyWord(title, ': -')).toBe(false);
  });
});

describe("a work item's comments (story 994)", () => {
  it('reads each comment newest first as text: Markdown as written, HTML as text, a deleted one left out, with how many there are', () => {
    const read = commentsOf(
      {
        totalCount: 14,
        count: 3,
        comments: [
          { text: 'Pull request 279 was **completed**.', format: 'markdown', createdBy: { displayName: 'Sigil Factory' }, createdDate: '2026-12-06T06:58:46Z' },
          { text: '<div>Completing <b>Pull Request</b> 279 &amp; its work items.</div>', format: 'html', createdBy: { displayName: 'Ana Author' }, createdDate: '2026-12-06T06:58:36Z' },
          { text: 'Gone.', isDeleted: true },
        ],
      },
      417,
      'Contoso Labs',
    );

    expect(read).toEqual({
      id: 417,
      project: 'Contoso Labs',
      total: 14,
      comments: [
        { author: 'Sigil Factory', created: '2026-12-06T06:58:46Z', text: 'Pull request 279 was **completed**.' },
        { author: 'Ana Author', created: '2026-12-06T06:58:36Z', text: 'Completing Pull Request 279 & its work items.' },
      ],
    });
    expect(commentsOf({ comments: [{ text: 'x', format: 'markdown' }] }, 1, 'P').total).toBe(1);
  });
});
