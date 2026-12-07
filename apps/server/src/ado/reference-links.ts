// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ReferenceLink } from '../orchestrator/ports.js';
import { onOrganization } from './addresses.js';

/**
 * Finds the files a work item points at that a stage may be given to read: its attached files
 * (`AttachedFile` relations), the images placed in its Description and Acceptance Criteria (an
 * attachment's address on the organization, in Markdown or HTML), and its linked Wiki pages
 * (artifact links to `vstfs:///Wiki/WikiPage/…`). Only finds them: nothing is read here.
 */

/** A relation as `$expand=relations` gives it. */
export interface RawRelation {
  rel?: string;
  url?: string;
  attributes?: { name?: unknown; resourceSize?: unknown };
}

/** An attachment's address: `…/_apis/wit/attachments/<id>`, perhaps with `?fileName=…`. */
const ATTACHMENT_ADDRESS = /https?:\/\/[^\s"'<>()]+?\/_apis\/wit\/attachments\/[0-9a-f-]{32,36}(?:\?[^\s"'<>()]*)?/gi;
const WIKI_PAGE = /^vstfs:\/\/\/Wiki\/WikiPage\//i;

/** The reference links on one work item, attachments first, each address once. */
export function referenceLinks(
  owner: ReferenceLink['owner'],
  ownerId: number,
  relations: readonly RawRelation[],
  fields: readonly string[],
  organizationUrl: string,
): ReferenceLink[] {
  const links: ReferenceLink[] = [];
  const seen = new Set<string>();
  const add = (link: ReferenceLink) => {
    const key = link.url.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      links.push(link);
    }
  };
  for (const relation of relations) {
    const url = relation.url ?? '';
    if (relation.rel === 'AttachedFile' && onOrganization(url, organizationUrl)) {
      const size = relation.attributes?.resourceSize;
      add({ owner, ownerId, kind: 'attachment', url, name: nameOf(relation.attributes?.name) || lastSegment(url), ...(typeof size === 'number' && Number.isFinite(size) ? { size } : {}) });
    }
  }
  for (const field of fields) {
    for (const match of field.matchAll(ATTACHMENT_ADDRESS)) {
      // An address in HTML has its `&` written as `&amp;`.
      const url = match[0].replace(/&amp;/gi, '&');
      if (onOrganization(url, organizationUrl)) {
        add({ owner, ownerId, kind: 'image', url, name: fileNameOf(url) });
      }
    }
  }
  for (const relation of relations) {
    const url = relation.url ?? '';
    const page = relation.rel === 'ArtifactLink' ? parseWikiLink(url) : null;
    if (page) {
      add({ owner, ownerId, kind: 'wiki', url, name: page.path });
    }
  }
  return links;
}

/** A Wiki page an artifact link names: the project and the Wiki by their IDs, and the page's path from the Wiki's root, starting with `/`. */
export interface WikiPageRef {
  projectId: string;
  wikiId: string;
  path: string;
}

/**
 * Reads `vstfs:///Wiki/WikiPage/<project>%2F<wiki>%2F<path>`, the link Azure DevOps makes from
 * a work item to a Wiki page: its last part is the project's ID, the Wiki's ID and the page's
 * path, joined with `/` and encoded together. Null for anything else.
 */
export function parseWikiLink(url: string): WikiPageRef | null {
  if (!WIKI_PAGE.test(url)) {
    return null;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(url.replace(WIKI_PAGE, ''));
  } catch {
    return null;
  }
  const match = /^([^/]+)\/([^/]+)\/(.+)$/.exec(decoded);
  if (!match) {
    return null;
  }
  const path = `/${match[3]!.replace(/^\/+/, '')}`;
  return path === '/' ? null : { projectId: match[1]!, wikiId: match[2]!, path };
}

/**
 * The files a Wiki page shows from its Wiki's `.attachments` folder, as the page names them,
 * each once: `![alt](/.attachments/mockup-1a2b.png)`, a link to one, or an HTML `src`. The
 * name is from the Wiki's root, without the leading `/`: `.attachments/mockup-1a2b.png`.
 */
export function wikiAttachments(content: string): string[] {
  const names = new Set<string>();
  for (const match of content.matchAll(/(?:\]\(|src=["']|href=["'])\s*<?((?:\/|\.\.\/|\.\/)*\.attachments\/[^\s)"'<>?#]+)/gi)) {
    let name = match[1]!.replace(/^(?:\.\.\/|\.\/|\/)+/, '');
    try {
      name = decodeURIComponent(name);
    } catch {
      // Left as written: a name that is not valid percent-encoding is taken literally.
    }
    if (!name.split('/').includes('..')) {
      names.add(name);
    }
  }
  return [...names];
}

const nameOf = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

function lastSegment(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).at(-1) ?? 'attachment');
  } catch {
    return 'attachment';
  }
}

/** An image's file name: its `fileName` in the address, or the attachment's ID. */
function fileNameOf(url: string): string {
  const parsed = new URL(url);
  return nameOf(parsed.searchParams.get('fileName')) || lastSegment(url);
}
