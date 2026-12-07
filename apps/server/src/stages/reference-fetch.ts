// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs/promises';
import path from 'node:path';
import { AdoFileTooLargeError, AdoHttpError, type AdoClient } from '../ado/client.js';
import { parseWikiLink, wikiAttachments } from '../ado/reference-links.js';
import type { AuditEntry } from '../db/audit.js';
import type { Logger } from '../logger.js';
import { messageOf } from '../errors.js';
import { FACTORY_ACTOR } from '../orchestrator/audited.js';
import type { ReferenceLink } from '../orchestrator/ports.js';
import {
  admission,
  allowedType,
  claimPath,
  ownerFolder,
  roomFor,
  safeFileName,
  wikiFolderPath,
  type ReferenceFile,
  type ReferenceManifest,
  type ReferenceSource,
  type ReferenceTally,
  type SkipReason,
  type SkippedReference,
} from './reference-files.js';

const API_VERSION = '7.1';

/** What fetching a job's reference files needs to know. */
export interface ReferenceRequest {
  project: string;
  jobId: string;
  /** The work item's and its parent's reference links (`WorkItemContext.references`). */
  links: readonly ReferenceLink[];
  /** The job's reference folder, empty and of its own (`Workspace.reference`). */
  folder: string;
  signal?: AbortSignal;
  log: Pick<Logger, 'warn'>;
}

/** The port the stage runner fetches reference files through. */
export interface ReferenceFetcher {
  fetch(request: ReferenceRequest): Promise<ReferenceManifest>;
}

/**
 * Fetches a job's reference files from Azure DevOps into its reference folder, with the
 * factory's own client and credential: the work item's and its parent's attached files and
 * the images in their Description and Acceptance Criteria (`download`, which sends the
 * credential to the organization only), and their linked Wiki pages of the same project, with
 * the files those pages show from their Wiki's `.attachments`. Types, sizes and names are
 * decided in `reference-files.ts`. Each file kept or skipped is recorded in the audit log.
 * Nothing that fails stops the stage: it is listed, with why.
 *
 * What is written is the file's bytes and nothing else: no address, token or signed link.
 * Nothing is opened, rendered or run.
 */
export class AdoReferenceFetcher implements ReferenceFetcher {
  constructor(
    private readonly client: Pick<AdoClient, 'download' | 'get'>,
    private readonly record?: (entry: AuditEntry) => Promise<void>,
  ) {}

  async fetch(request: ReferenceRequest): Promise<ReferenceManifest> {
    const run = new Fetching(this.client, request, this.record);
    for (const link of request.links) {
      request.signal?.throwIfAborted();
      if (link.kind === 'wiki') {
        await run.wikiPage(link);
      } else {
        await run.attachment(link);
      }
    }
    return { folder: request.folder, files: run.files, skipped: run.skipped };
  }
}

/** One job's fetch: what has gone in so far, and what was skipped. */
class Fetching {
  readonly files: ReferenceFile[] = [];
  readonly skipped: SkippedReference[] = [];
  private readonly tally: ReferenceTally = { files: 0, bytes: 0 };
  private readonly taken = new Set<string>();
  /** The repository of each Wiki, by its ID, or null for one this project does not have. */
  private readonly wikis = new Map<string, string | null>();

  constructor(
    private readonly client: Pick<AdoClient, 'download' | 'get'>,
    private readonly request: ReferenceRequest,
    private readonly record?: (entry: AuditEntry) => Promise<void>,
  ) {}

  async attachment(link: ReferenceLink): Promise<void> {
    const source: ReferenceSource = link.kind;
    const about = { name: link.name, source, owner: link.owner, ownerId: link.ownerId };
    const refused = this.refuse(link.name, link.size ?? 0);
    if (refused) {
      return this.skip(about, refused);
    }
    try {
      const file = await this.client.download(link.url, { maxBytes: roomFor(this.tally), ...(this.request.signal ? { signal: this.request.signal } : {}) });
      await this.keep(about, `${ownerFolder(link.owner, link.ownerId)}/attachments`, link.name, file.bytes);
    } catch (error) {
      await this.failed(about, error);
    }
  }

  async wikiPage(link: ReferenceLink): Promise<void> {
    const about = { name: link.name, source: 'wiki' as const, owner: link.owner, ownerId: link.ownerId };
    const page = parseWikiLink(link.url)!;
    let content: string;
    let repository: string | null;
    try {
      repository = await this.wikiRepository(page.wikiId);
      if (repository === null) {
        return this.skip(about, 'other-project');
      }
      const read = await this.client.get<{ content?: string }>(`wiki/wikis/${encodeURIComponent(page.wikiId)}/pages`, {
        project: this.request.project,
        query: { path: page.path, includeContent: 'true', 'api-version': API_VERSION },
        ...(this.request.signal ? { signal: this.request.signal } : {}),
      });
      content = read.content ?? '';
    } catch (error) {
      return this.failed(about, error);
    }
    const bytes = Buffer.from(content, 'utf8');
    const refused = this.refuse(`${page.path}.md`, bytes.length);
    if (refused) {
      return this.skip(about, refused);
    }
    const base = `${ownerFolder(link.owner, link.ownerId)}/wiki`;
    const relative = wikiFolderPath(page.path) || 'page';
    const folder = relative.includes('/') ? `${base}/${relative.slice(0, relative.lastIndexOf('/'))}` : base;
    await this.keep(about, folder, `${relative.split('/').at(-1)!}.md`, bytes);

    // The files the page shows, under the names it gives them, from the Wiki's root.
    for (const name of wikiAttachments(content)) {
      const shown = { name, source: 'wiki-attachment' as const, owner: link.owner, ownerId: link.ownerId };
      const tooMany = this.refuse(name, 0);
      if (tooMany) {
        await this.skip(shown, tooMany);
        continue;
      }
      try {
        const file = await this.client.download(`git/repositories/${encodeURIComponent(repository)}/items`, {
          project: this.request.project,
          query: { path: `/${name}`, download: 'true', $format: 'octetStream', 'api-version': API_VERSION },
          maxBytes: roomFor(this.tally),
          ...(this.request.signal ? { signal: this.request.signal } : {}),
        });
        // `.attachments` is kept as it is, so that the page's own links to the files still lead to them.
        const parts = name.split('/');
        await this.keep(shown, [base, ...parts.slice(0, -1).map((part) => (part === '.attachments' ? part : safeFileName(part)))].join('/'), parts.at(-1)!, file.bytes);
      } catch (error) {
        await this.failed(shown, error);
      }
    }
  }

  /** The repository a Wiki of this project keeps its pages in, or null when the project has no Wiki of that ID. */
  private async wikiRepository(wikiId: string): Promise<string | null> {
    if (!this.wikis.has(wikiId)) {
      try {
        const wiki = await this.client.get<{ repositoryId?: string }>(`wiki/wikis/${encodeURIComponent(wikiId)}`, {
          project: this.request.project,
          query: { 'api-version': API_VERSION },
          ...(this.request.signal ? { signal: this.request.signal } : {}),
        });
        this.wikis.set(wikiId, wiki.repositoryId ?? null);
      } catch (error) {
        // Asked for within the project, a Wiki of another project is not found there.
        if (error instanceof AdoHttpError && error.status === 404) {
          this.wikis.set(wikiId, null);
        } else {
          throw error;
        }
      }
    }
    return this.wikis.get(wikiId)!;
  }

  /** Why a file of this name and size may not go in, or null when it may. */
  private refuse(name: string, size: number): SkipReason | null {
    return allowedType(name) ? admission(this.tally, size) : 'type';
  }

  private async keep(about: Omit<ReferenceFile, 'path' | 'size'>, folder: string, name: string, bytes: Buffer): Promise<void> {
    // A file without a size given, larger than a file may be, is refused by `download` itself; what is left is the count and the job's total.
    const refused = this.refuse(name, bytes.length);
    if (refused) {
      return this.skip(about, refused);
    }
    const relative = claimPath(this.taken, folder, name);
    const target = path.join(this.request.folder, ...relative.split('/'));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, bytes, { flag: 'wx' });
    this.tally.files += 1;
    this.tally.bytes += bytes.length;
    const file = { ...about, path: relative, size: bytes.length };
    this.files.push(file);
    await this.audit(about, { kept: true, path: relative, size: bytes.length });
  }

  private async skip(about: Omit<SkippedReference, 'reason' | 'detail'>, reason: SkipReason, detail?: string): Promise<void> {
    this.skipped.push({ ...about, reason, ...(detail ? { detail } : {}) });
    await this.audit(about, { kept: false, reason, ...(detail ? { detail } : {}) });
  }

  private async failed(about: Omit<SkippedReference, 'reason' | 'detail'>, error: unknown): Promise<void> {
    this.request.signal?.throwIfAborted();
    if (error instanceof AdoFileTooLargeError) {
      return this.skip(about, error.maxBytes < roomFor({ files: 0, bytes: 0 }) ? 'total' : 'size');
    }
    if (error instanceof AdoHttpError && error.status === 404) {
      return this.skip(about, 'not-found');
    }
    if (error instanceof AdoHttpError && (error.status === 401 || error.status === 403)) {
      return this.skip(about, 'no-permission');
    }
    this.request.log.warn({ err: error, name: about.name, source: about.source }, 'could not fetch a reference file; the stage runs without it');
    return this.skip(about, 'failed', messageOf(error).slice(0, 200));
  }

  private async audit(about: Omit<SkippedReference, 'reason' | 'detail'>, outcome: Record<string, unknown>): Promise<void> {
    if (!this.record) {
      return;
    }
    const entry: AuditEntry = {
      actor: FACTORY_ACTOR,
      action: 'factory.reference-file',
      target: `${this.request.project}#${about.ownerId}`,
      detail: { job: this.request.jobId, source: about.source, owner: about.owner, name: about.name, ...outcome },
    };
    await this.record(entry).catch((error: unknown) => this.request.log.warn({ err: error }, 'could not write the audit entry'));
  }
}
