// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AdoReferenceFetcher } from '../../stages/reference-fetch.js';
import type { Check } from '../runner.js';
import { API, service, type AdoLiveContext } from './context.js';

/** A PNG of one transparent pixel: the smallest image Azure DevOps will keep as one. */
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

/**
 * A job's reference files, through the factory's own gateway and fetcher: a small PNG and a
 * Markdown file are attached to the test work item, and, where the project has a Wiki, a page
 * is made there and linked; the work item's context names them, and the fetcher puts them in a
 * folder with the bytes that were attached. The Wiki page is deleted again; the attachments go
 * with the work item.
 */
export const referenceFiles = ({ client, project, runId, gateway, found, quiet }: AdoLiveContext): Check => ({
  id: 'reference-files',
  service,
  title: "A work item's attachments, and a linked Wiki page where the project has a Wiki, are fetched into a job's reference folder as they were attached",
  creates: 'two attachments on the test work item, and a Wiki page where the project has a Wiki, deleted again by the check itself',
  needs: ['work-item'],
  run: async (context) => {
    const markdown = Buffer.from(`# Spec ${runId}\n\nThe header is 64 px high.\n`, 'utf8');
    const attach = async (fileName: string, bytes: Buffer) => {
      const uploaded = await client.post<{ url: string }>('wit/attachments', {
        project,
        query: { fileName, 'api-version': API },
        body: new Uint8Array(bytes),
        contentType: 'application/octet-stream',
      });
      return uploaded.url;
    };
    const pngUrl = await attach(`live-check-${runId}.png`, PIXEL);
    const mdUrl = await attach(`live-check-${runId}.md`, markdown);
    const relations: { op: string; path: string; value: unknown }[] = [
      { op: 'add', path: '/relations/-', value: { rel: 'AttachedFile', url: pngUrl, attributes: { comment: 'Sigil Factory live check' } } },
      { op: 'add', path: '/relations/-', value: { rel: 'AttachedFile', url: mdUrl, attributes: { comment: 'Sigil Factory live check' } } },
    ];

    // A page in the project's Wiki, where it has one: making a Wiki is the project's owners' to do.
    const wikis = await client.get<{ value?: { id: string; projectId?: string; type?: string }[] }>('wiki/wikis', { project, query: { 'api-version': API } });
    const wiki = (wikis.value ?? []).find((each) => each.type === 'projectWiki') ?? (wikis.value ?? [])[0];
    const pagePath = `/Sigil Factory live check ${runId}`;
    const pageText = `# Live check ${runId}\n\nA page linked from the test work item. Safe to delete.\n`;
    if (wiki?.projectId) {
      await client.request<unknown>('PUT', `wiki/wikis/${encodeURIComponent(wiki.id)}/pages`, { project, query: { path: pagePath, 'api-version': API }, body: { content: pageText } });
      context.cleanup(`the Wiki page ${pagePath}`, () =>
        client.request<unknown>('DELETE', `wiki/wikis/${encodeURIComponent(wiki.id)}/pages`, { project, query: { path: pagePath, 'api-version': API } }).then(() => undefined),
      );
      relations.push({
        op: 'add',
        path: '/relations/-',
        value: { rel: 'ArtifactLink', url: `vstfs:///Wiki/WikiPage/${encodeURIComponent(`${wiki.projectId}/${wiki.id}${pagePath}`)}`, attributes: { name: 'Wiki Page' } },
      });
    }
    await client.patch<unknown>(`wit/workitems/${found.itemId}`, { project, query: { 'api-version': API }, contentType: 'application/json-patch+json', body: relations });

    const read = await gateway.getContext(project, found.itemId);
    const kinds = (read.references ?? []).map((link) => `${link.kind}:${link.name}`);
    const wanted = [`attachment:live-check-${runId}.png`, `attachment:live-check-${runId}.md`, ...(wiki?.projectId ? [`wiki:${pagePath}`] : [])];
    for (const each of wanted) {
      if (!kinds.includes(each)) {
        throw new Error(`the work item's context does not name ${each} (it names ${kinds.join(', ') || 'none'})`);
      }
    }

    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-live-reference-'));
    try {
      const manifest = await new AdoReferenceFetcher(client).fetch({ project, jobId: `live-check-${runId}`, links: read.references ?? [], folder, log: quiet });
      const at = (name: string) => manifest.files.find((file) => file.name === name);
      const png = at(`live-check-${runId}.png`);
      const md = at(`live-check-${runId}.md`);
      if (!png || !fs.readFileSync(path.join(folder, ...png.path.split('/'))).equals(PIXEL)) {
        throw new Error(`the PNG did not arrive in the folder as it was attached (files: ${manifest.files.map((file) => file.path).join(', ') || 'none'}; skipped: ${manifest.skipped.map((skipped) => `${skipped.name} (${skipped.reason}${skipped.detail ? `: ${skipped.detail}` : ''})`).join(', ') || 'none'})`);
      }
      if (!md || !fs.readFileSync(path.join(folder, ...md.path.split('/'))).equals(markdown)) {
        throw new Error('the Markdown file did not arrive in the folder as it was attached');
      }
      if (wiki?.projectId) {
        const page = manifest.files.find((file) => file.source === 'wiki');
        if (!page || !fs.readFileSync(path.join(folder, ...page.path.split('/')), 'utf8').includes(`Live check ${runId}`)) {
          throw new Error(`the Wiki page did not arrive in the folder (skipped: ${manifest.skipped.map((skipped) => `${skipped.name} (${skipped.reason})`).join(', ') || 'none'})`);
        }
      }
      return `${manifest.files.length} files: ${manifest.files.map((file) => file.path).join(', ')}${wiki?.projectId ? '' : '; the project has no Wiki, so no page was linked'}`;
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  },
});
