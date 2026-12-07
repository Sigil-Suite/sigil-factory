// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AdoFileTooLargeError, AdoHttpError, type AdoClient, type AdoFile } from '../ado/client.js';
import type { AuditEntry } from '../db/audit.js';
import { createLogger } from '../logger.js';
import type { ReferenceLink } from '../orchestrator/ports.js';
import { AdoReferenceFetcher } from './reference-fetch.js';
import { REFERENCE_LIMITS } from './reference-files.js';

const ORG = 'https://dev.azure.com/example';
const PROJECT = 'Contoso Labs';
const PROJECT_ID = '3f2a9c4e-5b71-4d08-9e6a-1c7d2b8f0a45';
const WIKI = '0b3f7a7e-1111-2222-3333-444455556666';
const OTHER_WIKI = '99999999-1111-2222-3333-444455556666';
const address = (id: string) => `${ORG}/${PROJECT_ID}/_apis/wit/attachments/${id}`;
const wikiLink = (wiki: string, page: string) => `vstfs:///Wiki/WikiPage/${encodeURIComponent(`${PROJECT_ID}/${wiki}${page}`)}`;
const link = (over: Partial<ReferenceLink> & Pick<ReferenceLink, 'url' | 'name'>): ReferenceLink => ({ owner: 'item', ownerId: 42, kind: 'attachment', ...over });

/**
 * Azure DevOps as the fetcher reads it: files by their address, and one Wiki of the project,
 * whose repository holds the pages' attachments. A request for anything else is a 404.
 */
function fakeClient(files: Record<string, Buffer | Error>, pages: Record<string, string> = {}, wikiFiles: Record<string, Buffer> = {}) {
  const asked: string[] = [];
  const client: Pick<AdoClient, 'download' | 'get'> = {
    async download(target, options): Promise<AdoFile> {
      const key = target.startsWith('git/') ? `${target}:${String(options.query?.path)}` : target;
      asked.push(`download ${key}`);
      const found = target.startsWith('git/repositories/wiki-repo/items') ? wikiFiles[String(options.query?.path)] : files[target];
      if (found instanceof Error) {
        throw found;
      }
      if (!found) {
        throw new AdoHttpError(404, 'GET', target, 'not found');
      }
      if (found.length > options.maxBytes) {
        throw new AdoFileTooLargeError(target, options.maxBytes);
      }
      return { bytes: found, contentType: 'application/octet-stream' };
    },
    async get<T>(apiPath: string, options: Parameters<AdoClient['get']>[1] = {}): Promise<T> {
      asked.push(`get ${apiPath}${options.query?.path ? `:${String(options.query.path)}` : ''}`);
      expect(options.project).toBe(PROJECT);
      if (apiPath === `wiki/wikis/${WIKI}`) {
        return { repositoryId: 'wiki-repo' } as T;
      }
      if (apiPath === `wiki/wikis/${WIKI}/pages` && pages[String(options.query?.path)] !== undefined) {
        return { content: pages[String(options.query?.path)] } as T;
      }
      throw new AdoHttpError(404, 'GET', apiPath, 'not found');
    },
  };
  return { client, asked };
}

describe('AdoReferenceFetcher', () => {
  let folder: string;
  let audit: AuditEntry[];
  const log = createLogger('silent');
  const record = async (entry: AuditEntry) => {
    audit.push(entry);
  };
  const read = (relative: string) => fs.readFileSync(path.join(folder, ...relative.split('/')));

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-reference-'));
    audit = [];
  });

  afterEach(() => {
    fs.rmSync(folder, { recursive: true, force: true });
  });

  it("puts the work item's and its parent's attachments and images, and a linked Wiki page with the images it shows, in their folders, and lists each", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const { client } = fakeClient(
      { [address('a')]: png, [address('b')]: Buffer.from('# Spec'), [address('c')]: Buffer.from('{"blue":"#00f"}') },
      { '/Design/Header': '# Header\n\n![Header](/.attachments/header-1a2b.png)\n[tokens](/.attachments/tokens.json)' },
      { '/.attachments/header-1a2b.png': png, '/.attachments/tokens.json': Buffer.from('{}') },
    );
    const links = [
      link({ url: address('a'), name: 'Mockup.PNG', size: 4 }),
      link({ kind: 'image', url: address('b'), name: 'spec.md' }),
      link({ owner: 'parent', ownerId: 7, url: address('c'), name: 'tokens.json' }),
      link({ owner: 'parent', ownerId: 7, kind: 'wiki', url: wikiLink(WIKI, '/Design/Header'), name: '/Design/Header' }),
    ];

    const manifest = await new AdoReferenceFetcher(client, record).fetch({ project: PROJECT, jobId: 'job-1', links, folder, log });

    expect(manifest.skipped).toEqual([]);
    expect(manifest.files.map((file) => [file.path, file.size, file.source, file.name])).toEqual([
      ['item-42/attachments/Mockup.PNG', 4, 'attachment', 'Mockup.PNG'],
      ['item-42/attachments/spec.md', 6, 'image', 'spec.md'],
      ['parent-7/attachments/tokens.json', 15, 'attachment', 'tokens.json'],
      ['parent-7/wiki/Design/Header.md', 86, 'wiki', '/Design/Header'],
      ['parent-7/wiki/.attachments/header-1a2b.png', 4, 'wiki-attachment', '.attachments/header-1a2b.png'],
      ['parent-7/wiki/.attachments/tokens.json', 2, 'wiki-attachment', '.attachments/tokens.json'],
    ]);
    expect(read('item-42/attachments/Mockup.PNG').equals(png)).toBe(true);
    expect(read('parent-7/wiki/Design/Header.md').toString()).toContain('![Header](/.attachments/header-1a2b.png)');
    expect(audit).toHaveLength(6);
    expect(audit[0]).toEqual({
      actor: 'factory',
      action: 'factory.reference-file',
      target: 'Contoso Labs#42',
      detail: { job: 'job-1', source: 'attachment', owner: 'item', name: 'Mockup.PNG', kept: true, path: 'item-42/attachments/Mockup.PNG', size: 4 },
    });
    // What was written is the files' bytes: no address and no credential.
    const everything = fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => fs.readFileSync(path.join(entry.parentPath, entry.name), 'utf8')).join('\n');
    expect(everything).not.toContain(ORG);
  });

  it('skips a type it does not take, a file too large, and a link it cannot read, and goes on', async () => {
    const { client, asked } = fakeClient({
      [address('big')]: Buffer.alloc(16),
      [address('gone')]: new AdoHttpError(404, 'GET', 'x', 'gone'),
      [address('secret')]: new AdoHttpError(403, 'GET', 'x', 'refused'),
      [address('broken')]: new AdoHttpError(500, 'GET', 'x', 'the server failed'),
      [address('ok')]: Buffer.from('fine'),
    });
    const links = [
      link({ url: address('video'), name: 'demo.mp4' }),
      link({ url: address('huge'), name: 'huge.png', size: REFERENCE_LIMITS.fileBytes + 1 }),
      link({ url: address('gone'), name: 'gone.png' }),
      link({ url: address('secret'), name: 'secret.png' }),
      link({ url: address('broken'), name: 'broken.png' }),
      link({ kind: 'wiki', url: wikiLink(OTHER_WIKI, '/Elsewhere'), name: '/Elsewhere' }),
      link({ kind: 'wiki', url: wikiLink(WIKI, '/Missing'), name: '/Missing' }),
      link({ url: address('ok'), name: 'ok.txt' }),
    ];

    const manifest = await new AdoReferenceFetcher(client, record).fetch({ project: PROJECT, jobId: 'job-1', links, folder, log });

    expect(manifest.files.map((file) => file.path)).toEqual(['item-42/attachments/ok.txt']);
    expect(manifest.skipped.map((skipped) => [skipped.name, skipped.reason])).toEqual([
      ['demo.mp4', 'type'],
      ['huge.png', 'size'],
      ['gone.png', 'not-found'],
      ['secret.png', 'no-permission'],
      ['broken.png', 'failed'],
      ['/Elsewhere', 'other-project'],
      ['/Missing', 'not-found'],
    ]);
    expect(manifest.skipped[4]!.detail).toContain('the server failed');
    // A type it does not take, or a size it was told of, is not even downloaded.
    expect(asked.some((call) => call.includes('video') || call.includes('huge'))).toBe(false);
    expect(audit.filter((entry) => entry.detail?.kept === false)).toHaveLength(7);
  });

  it('skips a file once the job has as many as it may, or as much in all, and one that turns out too large', async () => {
    const files: Record<string, Buffer> = {};
    const links: ReferenceLink[] = [];
    for (let index = 0; index < REFERENCE_LIMITS.files + 1; index += 1) {
      files[address(`n${index}`)] = Buffer.from('x');
      links.push(link({ url: address(`n${index}`), name: `note-${index}.txt` }));
    }
    const counted = await new AdoReferenceFetcher(fakeClient(files).client).fetch({ project: PROJECT, jobId: 'job-1', links, folder, log });
    expect(counted.files).toHaveLength(REFERENCE_LIMITS.files);
    expect(counted.skipped).toEqual([expect.objectContaining({ name: `note-${REFERENCE_LIMITS.files}.txt`, reason: 'count' })]);

    // Five files of 10 MB fill the job's 50 MB; a sixth, of a size not given, is too large for what is left.
    const tenMb = Buffer.alloc(REFERENCE_LIMITS.fileBytes);
    const heavy: Record<string, Buffer> = { [address('over')]: Buffer.alloc(REFERENCE_LIMITS.fileBytes + 1) };
    const heavyLinks = [link({ url: address('over'), name: 'over.png' })];
    for (let index = 0; index < 6; index += 1) {
      heavy[address(`h${index}`)] = tenMb;
      heavyLinks.push(link({ url: address(`h${index}`), name: `h-${index}.png` }));
    }
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-reference-'));
    try {
      const totalled = await new AdoReferenceFetcher(fakeClient(heavy).client).fetch({ project: PROJECT, jobId: 'job-1', links: heavyLinks, folder: other, log });
      expect(totalled.files).toHaveLength(5);
      expect(totalled.skipped.map((skipped) => [skipped.name, skipped.reason])).toEqual([
        ['over.png', 'size'],
        ['h-5.png', 'total'],
      ]);
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it('gives two files of one name, and an unsafe name, names of their own in the folder', async () => {
    const { client } = fakeClient({ [address('1')]: Buffer.from('a'), [address('2')]: Buffer.from('b'), [address('3')]: Buffer.from('c') });
    const links = [link({ url: address('1'), name: 'notes.md' }), link({ url: address('2'), name: 'Notes.md' }), link({ url: address('3'), name: '../../escape.md' })];

    const manifest = await new AdoReferenceFetcher(client).fetch({ project: PROJECT, jobId: 'job-1', links, folder, log });

    expect(manifest.files.map((file) => file.path)).toEqual(['item-42/attachments/notes.md', 'item-42/attachments/Notes-2.md', 'item-42/attachments/__.._escape.md']);
    expect(read('item-42/attachments/Notes-2.md').toString()).toBe('b');
    expect(fs.readdirSync(path.dirname(folder)).some((name) => name.includes('escape'))).toBe(false);
  });

  it('reads Wiki pages of every shape: at the root, in a folder, empty, too large, of a Wiki with no repository, and of one that fails', async () => {
    const asked: string[] = [];
    const client: Pick<AdoClient, 'download' | 'get'> = {
      async download(target, options) {
        asked.push(`download ${String(options.query?.path ?? target)}`);
        // A client that gives more than it was asked to take: what is written is still checked.
        return { bytes: Buffer.alloc(String(options.query?.path).includes('huge') ? options.maxBytes + 1 : 3), contentType: '' };
      },
      async get<T>(apiPath: string, options: Parameters<AdoClient['get']>[1] = {}): Promise<T> {
        asked.push(`get ${apiPath}${options.query?.path ? `:${String(options.query.path)}` : ''}`);
        if (apiPath === `wiki/wikis/${WIKI}`) {
          return { repositoryId: 'wiki-repo' } as T;
        }
        if (apiPath === `wiki/wikis/${OTHER_WIKI}`) {
          return {} as T;
        }
        if (apiPath === 'wiki/wikis/broken-wiki') {
          throw new AdoHttpError(500, 'GET', apiPath, 'the server failed');
        }
        const pages: Record<string, string | undefined> = {
          '/Home': '![a](/.attachments/sub/a.png)\n![huge](/.attachments/huge.png)',
          '/..': 'odd',
          '/Empty': undefined,
          '/Big': 'x'.repeat(REFERENCE_LIMITS.fileBytes + 1),
        };
        return { content: pages[String(options.query?.path)] } as T;
      },
    };
    const page = (wiki: string, name: string) => link({ kind: 'wiki', url: wikiLink(wiki, name), name });
    const links = [page(WIKI, '/Home'), page(WIKI, '/Empty'), page(WIKI, '/Big'), page(OTHER_WIKI, '/Somewhere'), link({ kind: 'wiki', url: `vstfs:///Wiki/WikiPage/${encodeURIComponent(`${PROJECT_ID}/broken-wiki/Page`)}`, name: '/Page' })];
    // A page whose path is nothing but `..` is named `page`.
    links.push(link({ kind: 'wiki', url: `vstfs:///Wiki/WikiPage/${PROJECT_ID}%2F${WIKI}%2F..`, name: '/..' }));

    const manifest = await new AdoReferenceFetcher(client).fetch({ project: PROJECT, jobId: 'job-1', links, folder, log });

    expect(manifest.files.map((file) => file.path)).toEqual(['item-42/wiki/Home.md', 'item-42/wiki/.attachments/sub/a.png', 'item-42/wiki/Empty.md', 'item-42/wiki/page.md']);
    expect(manifest.skipped.map((skipped) => [skipped.name, skipped.reason])).toEqual([
      ['.attachments/huge.png', 'size'],
      ['/Big', 'size'],
      ['/Somewhere', 'other-project'],
      ['/Page', 'failed'],
    ]);
    expect(read('item-42/wiki/Empty.md').toString()).toBe('');
    // The Wiki is looked up once, however many of its pages are linked.
    expect(asked.filter((call) => call === `get wiki/wikis/${WIKI}`)).toHaveLength(1);
  });

  it("skips a Wiki page's files once the job has as many as it may", async () => {
    const files: Record<string, Buffer> = {};
    const links: ReferenceLink[] = [];
    for (let index = 0; index < REFERENCE_LIMITS.files - 1; index += 1) {
      files[address(`n${index}`)] = Buffer.from('x');
      links.push(link({ url: address(`n${index}`), name: `note-${index}.txt` }));
    }
    links.push(link({ kind: 'wiki', url: wikiLink(WIKI, '/Design'), name: '/Design' }));
    const { client } = fakeClient(files, { '/Design': '![x](/.attachments/x.png)' }, { '/.attachments/x.png': Buffer.from('png') });

    const manifest = await new AdoReferenceFetcher(client).fetch({ project: PROJECT, jobId: 'job-1', links, folder, log });

    expect(manifest.files).toHaveLength(REFERENCE_LIMITS.files);
    expect(manifest.skipped).toEqual([expect.objectContaining({ name: '.attachments/x.png', source: 'wiki-attachment', reason: 'count' })]);
  });

  it('stops when the job is cancelled, without listing the file as failed', async () => {
    const controller = new AbortController();
    const { client } = fakeClient({});
    client.download = async () => {
      controller.abort();
      throw new Error('aborted');
    };

    await expect(new AdoReferenceFetcher(client, record).fetch({ project: PROJECT, jobId: 'job-1', links: [link({ url: address('x'), name: 'x.png' })], folder, log, signal: controller.signal })).rejects.toThrow();
    expect(audit).toEqual([]);
  });
});
