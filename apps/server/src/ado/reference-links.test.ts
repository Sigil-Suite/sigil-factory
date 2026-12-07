// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { parseWikiLink, referenceLinks, wikiAttachments } from './reference-links.js';

const ORG = 'https://dev.azure.com/example';
const PROJECT_ID = '3f2a9c4e-5b71-4d08-9e6a-1c7d2b8f0a45';
const WIKI_ID = '0b3f7a7e-1111-2222-3333-444455556666';
const attachment = (id: string, file?: string) => `${ORG}/${PROJECT_ID}/_apis/wit/attachments/${id}${file ? `?fileName=${file}` : ''}`;
const GUID_A = 'aaaaaaaa-1111-2222-3333-444444444444';
const GUID_B = 'bbbbbbbb-1111-2222-3333-444444444444';
const wikiLink = (path: string) => `vstfs:///Wiki/WikiPage/${encodeURIComponent(`${PROJECT_ID}/${WIKI_ID}${path}`)}`;

describe('referenceLinks', () => {
  it('finds attached files with their names and sizes, images in the fields, and Wiki pages, in that order, each once', () => {
    const relations = [
      { rel: 'System.LinkTypes.Hierarchy-Reverse', url: `${ORG}/_apis/wit/workItems/7`, attributes: { name: 'Parent' } },
      { rel: 'ArtifactLink', url: wikiLink('/Design/Header'), attributes: { name: 'Wiki Page' } },
      { rel: 'AttachedFile', url: attachment(GUID_A), attributes: { name: 'Mockup.PNG', resourceSize: 2048 } },
      { rel: 'ArtifactLink', url: 'vstfs:///Git/Commit/abc', attributes: { name: 'Fixed in Commit' } },
    ];
    const description = `<div><img src="${attachment(GUID_B, 'image.png').replace('?', '?a=1&amp;')}" alt="x"></div><img src="${attachment(GUID_A)}">`;
    const criteria = `![shot](${attachment(GUID_B, 'image.png').replace('?', '?a=1&')}) and https://elsewhere.example/_apis/wit/attachments/${GUID_A}`;

    const links = referenceLinks('item', 42, relations, [description, criteria], ORG);

    expect(links).toEqual([
      { owner: 'item', ownerId: 42, kind: 'attachment', url: attachment(GUID_A), name: 'Mockup.PNG', size: 2048 },
      { owner: 'item', ownerId: 42, kind: 'image', url: attachment(GUID_B, 'image.png').replace('?', '?a=1&'), name: 'image.png' },
      { owner: 'item', ownerId: 42, kind: 'wiki', url: wikiLink('/Design/Header'), name: '/Design/Header' },
    ]);
  });

  it('names an attachment with no name, or an image with no file name, after its ID, and gives no size it was not given', () => {
    const links = referenceLinks('parent', 7, [{ rel: 'AttachedFile', url: attachment(GUID_A), attributes: { resourceSize: 'big' } }], [`![](${attachment(GUID_B)})`], ORG);

    expect(links).toEqual([
      { owner: 'parent', ownerId: 7, kind: 'attachment', url: attachment(GUID_A), name: GUID_A },
      { owner: 'parent', ownerId: 7, kind: 'image', url: attachment(GUID_B), name: GUID_B },
    ]);
  });

  it('leaves out an attachment on another host, and finds nothing in a work item with none', () => {
    expect(referenceLinks('item', 1, [{ rel: 'AttachedFile', url: `https://evil.example/_apis/wit/attachments/${GUID_A}` }, { rel: 'AttachedFile' }], [''], ORG)).toEqual([]);
    expect(referenceLinks('item', 1, [], [], ORG)).toEqual([]);
  });
});

describe('parseWikiLink', () => {
  it('reads the project, the Wiki and the page path of a Wiki page link', () => {
    expect(parseWikiLink(wikiLink('/Design/Header page'))).toEqual({ projectId: PROJECT_ID, wikiId: WIKI_ID, path: '/Design/Header page' });
    expect(parseWikiLink(`vstfs:///Wiki/WikiPage/${PROJECT_ID}%2F${WIKI_ID}%2FDesign`)).toEqual({ projectId: PROJECT_ID, wikiId: WIKI_ID, path: '/Design' });
  });

  it('is null for another link, a broken encoding, a missing part or the Wiki root', () => {
    expect(parseWikiLink('vstfs:///Git/Commit/abc')).toBeNull();
    expect(parseWikiLink('vstfs:///Wiki/WikiPage/%E0%A4%A')).toBeNull();
    expect(parseWikiLink(`vstfs:///Wiki/WikiPage/${PROJECT_ID}`)).toBeNull();
    expect(parseWikiLink(`vstfs:///Wiki/WikiPage/${PROJECT_ID}%2F${WIKI_ID}%2F%2F`)).toBeNull();
  });
});

describe('wikiAttachments', () => {
  it("finds the files a page shows or links from its Wiki's .attachments, each once, by their name from the root", () => {
    const content = [
      '![Header](/.attachments/header-1a2b.png)',
      '![again](/.attachments/header-1a2b.png =300x)',
      '[the spec](.attachments/spec%20v2.md)',
      '<img src="../.attachments/tokens.json">',
      '<a href="/.attachments/tokens.json">tokens</a>',
      '![away](https://example.com/.attachments/other.png)',
      '![climb](/.attachments/../secrets.txt)',
    ].join('\n');

    expect(wikiAttachments(content)).toEqual(['.attachments/header-1a2b.png', '.attachments/spec v2.md', '.attachments/tokens.json']);
  });

  it('keeps a name that is not valid percent-encoding as written, and finds none in a page with none', () => {
    expect(wikiAttachments('![x](/.attachments/100%.png)')).toEqual(['.attachments/100%.png']);
    expect(wikiAttachments('# Just text')).toEqual([]);
  });
});
