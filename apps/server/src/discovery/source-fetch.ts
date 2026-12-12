// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs/promises';
import path from 'node:path';
import type { JobRepository } from '../db/jobs.js';
import type { JobRow } from '../db/schema.js';
import { messageOf } from '../errors.js';
import type { Logger } from '../logger.js';
import type { DiscoveryGateway } from '../orchestrator/ports.js';
import { admission, claimPath, REFERENCE_LIMITS, roomFor, safeFileName, type ReferenceTally } from '../stages/reference-files.js';
import type { ReaderCredentialSource } from '../ado/reader-credential.js';
import { workItemDraft } from './rules.js';
import {
  MAX_LISTED_PER_PATH,
  notListed,
  pinnedFromLines,
  repoFileWords,
  sourceLine,
  SOURCES_FOLDER,
  taskHadSources,
  workItemWords,
  type PinnedSource,
  type SkippedSource,
  type SourceFile,
  type SourceRequest,
  type SourcesManifest,
  type SourceSkipReason,
  type Unpinned,
} from './sources.js';

/** How much of a work item's text its copy holds: far more than a tool's answer gives, as it is read from a file. */
const WORK_ITEM_CHARS = 200_000;

/** What pinning a plan's sources came to: each source pinned, and each line that could not be, with why. */
export interface Pinned {
  pinned: PinnedSource[];
  unpinned: Unpinned[];
}

/** What fetching a job's sources needs: the job's project, the sources, its reference folder and what is in it already. */
export interface SourceFetchRequest {
  project: string;
  sources: readonly PinnedSource[];
  /** The job's reference folder (`Workspace.reference`): the copies go under its `sources/`. */
  folder: string;
  /** What the job's reference files took of its limits: the sources share them. */
  tally: ReferenceTally;
  signal?: AbortSignal;
  log: Pick<Logger, 'warn'>;
}

/** Why a refusal, by its HTTP status, keeps a line from being pinned. */
const refusedWhy = (error: unknown) => {
  const status = (error as { status?: unknown } | null)?.status;
  return status === 404
    ? 'it does not exist, or the reader identity may not see it'
    : status === 401 || status === 403
      ? 'the reader identity may not read it'
      : `it could not be read: ${messageOf(error).slice(0, 200)}`;
};

/** A refusal or failure as the reason a copy was not made. */
function skipFor(error: unknown): { reason: SourceSkipReason; detail?: string } {
  const status = (error as { status?: unknown } | null)?.status;
  return status === 404 ? { reason: 'not-found' } : status === 401 || status === 403 ? { reason: 'no-permission' } : { reason: 'failed', detail: messageOf(error).slice(0, 200) };
}

/**
 * The plan's sources as the factory pins and fetches them (story 898), through what the
 * discovery tools read with, as the reader identity: never the factory's own credential. The
 * plan job pins each source its `sources` block names, finding the commit a branch or a tag is
 * and checking each path is there at it; implement and review copy the pinned sources into the
 * job's reference folder. Nothing that fails stops a stage: it is listed, with why.
 */
export class PlanSources {
  constructor(private readonly deps: { gateway: DiscoveryGateway; readerCredential: ReaderCredentialSource }) {}

  /** Each source pinned, or why not: a ref that is none, a path not there at the commit, a work item's revision it never had. */
  async pin(project: string, requests: readonly { line: string; source: SourceRequest }[], signal?: AbortSignal): Promise<Pinned> {
    if (!(await this.hasCredential())) {
      return { pinned: [], unpinned: requests.map(({ line }) => ({ line, why: 'no reader credential is stored, so the factory could not read it' })) };
    }
    const pinned: PinnedSource[] = [];
    const unpinned: Unpinned[] = [];
    for (const { line, source } of requests) {
      signal?.throwIfAborted();
      if (source.kind === 'work-item') {
        try {
          const item = await this.deps.gateway.readWorkItem(source.id, signal);
          if (source.rev !== null && source.rev > item.rev) {
            unpinned.push({ line, why: `work item #${source.id} has no revision ${source.rev}: it is at revision ${item.rev}` });
          } else {
            pinned.push({ kind: 'work-item', id: source.id, rev: source.rev ?? item.rev });
          }
        } catch (error) {
          unpinned.push({ line, why: refusedWhy(error) });
        }
        continue;
      }
      const sourceProject = source.project ?? project;
      let commit: string | null = null;
      const kept: string[] = [];
      try {
        for (const wanted of source.paths) {
          const found = await this.deps.gateway.listFolder({ project: sourceProject, repo: source.repo, path: wanted, ref: commit ?? source.ref }, signal);
          if (found.kind === 'no-ref') {
            throw new NoRefError(`"${source.ref}" is no branch, tag or commit of the repo "${source.repo}" of "${sourceProject}"`);
          }
          commit = found.ref.commit;
          if (found.kind === 'missing') {
            unpinned.push({ line: `${sourceProject}/${source.repo}@${commit} ${found.path}`, why: `there is no ${found.path} at that commit` });
          } else {
            kept.push(found.path);
          }
        }
      } catch (error) {
        unpinned.push({ line, why: error instanceof NoRefError ? error.message : refusedWhy(error) });
        continue;
      }
      if (commit && kept.length > 0) {
        pinned.push({ kind: 'repo', project: sourceProject, repo: source.repo, commit, paths: kept });
      }
    }
    return { pinned, unpinned };
  }

  /**
   * Copies the job's sources into `sources/` of its reference folder, each repo's files under
   * its project, its name and its commit, and each work item as a Markdown file of its revision.
   * A folder a source names gives the files in it, not its subfolders. Only text is copied, and the
   * reference files' limits hold for the copies and the reference files together.
   */
  async fetch(request: SourceFetchRequest): Promise<SourcesManifest> {
    const run = new Copying(this.deps.gateway, request);
    if (!(await this.hasCredential())) {
      return { files: [], skipped: request.sources.map((source) => ({ source: sourceLine(source), reason: 'no-credential' as const })) };
    }
    for (const source of request.sources) {
      request.signal?.throwIfAborted();
      if (source.kind === 'work-item') {
        await run.workItem(source);
      } else {
        for (const wanted of source.paths) {
          await run.repoPath(source, wanted);
        }
      }
    }
    return { files: run.files, skipped: run.skipped };
  }

  private async hasCredential(): Promise<boolean> {
    try {
      return (await this.deps.readerCredential()) !== null;
    } catch {
      return false;
    }
  }
}

class NoRefError extends Error {}

/** One job's copies: what has gone in so far, and what was skipped. */
class Copying {
  readonly files: SourceFile[] = [];
  readonly skipped: SkippedSource[] = [];
  private readonly taken = new Set<string>();

  constructor(
    private readonly gateway: DiscoveryGateway,
    private readonly request: SourceFetchRequest,
  ) {}

  async workItem(source: Extract<PinnedSource, { kind: 'work-item' }>): Promise<void> {
    const words = workItemWords(source);
    if (this.full(words)) {
      return;
    }
    try {
      const item = await this.gateway.readWorkItemAt(source.id, source.rev, this.request.signal);
      const draft = workItemDraft(item, WORK_ITEM_CHARS);
      await this.keep(words, `${SOURCES_FOLDER}/work-items`, `${source.id}-rev${source.rev}.md`, `${draft.headline}\n\n${draft.body ?? ''}\n`);
    } catch (error) {
      this.failed(words, error);
    }
  }

  async repoPath(source: Extract<PinnedSource, { kind: 'repo' }>, wanted: string): Promise<void> {
    const at = { project: source.project, repo: source.repo, ref: source.commit };
    const words = repoFileWords(source, wanted);
    if (this.full(words)) {
      return;
    }
    try {
      const read = await this.gateway.readFile({ ...at, path: wanted, maxBytes: roomFor(this.tally) }, this.request.signal);
      if (read.kind !== 'folder') {
        return await this.file(source, wanted, read);
      }
      const listed = await this.gateway.listFolder({ ...at, path: wanted }, this.request.signal);
      if (listed.kind !== 'folder') {
        return this.skip(words, 'not-found');
      }
      // Once the job has as many files as it may, the rest of the folder is counted, not read.
      const before = this.skipped.length;
      const more = { files: 0, folders: 0 };
      for (const entry of listed.entries) {
        if (entry.folder) {
          this.skip(repoFileWords(source, entry.path), 'subfolder');
          continue;
        }
        if (admission(this.tally, 0) === 'count') {
          more.files += 1;
          continue;
        }
        try {
          await this.file(source, entry.path, await this.gateway.readFile({ ...at, path: entry.path, maxBytes: roomFor(this.tally) }, this.request.signal));
        } catch (error) {
          this.failed(repoFileWords(source, entry.path), error);
        }
      }
      // What was not copied of it is listed one by one only so far, and one line says how much more there was.
      const unlisted = this.skipped.splice(before + MAX_LISTED_PER_PATH);
      const counting = more.files > 0;
      for (const each of unlisted) {
        more[each.reason === 'subfolder' ? 'folders' : 'files'] += 1;
      }
      if (counting) {
        this.skip(words, 'count');
      }
      if (more.files + more.folders > 0) {
        this.skipped.push(notListed(words, more.files, more.folders));
      }
    } catch (error) {
      this.failed(words, error);
    }
  }

  private get tally(): ReferenceTally {
    return { files: this.request.tally.files + this.files.length, bytes: this.request.tally.bytes + this.files.reduce((sum, file) => sum + file.size, 0) };
  }

  /** True, with the copy skipped, when the job already has as many files as it may. */
  private full(words: string): boolean {
    if (admission(this.tally, 0) === 'count') {
      this.skip(words, 'count');
      return true;
    }
    return false;
  }

  private async file(source: Extract<PinnedSource, { kind: 'repo' }>, wanted: string, read: Awaited<ReturnType<DiscoveryGateway['readFile']>>): Promise<void> {
    const words = repoFileWords(source, wanted);
    switch (read.kind) {
      case 'file':
        if (read.text === null) {
          return this.skip(words, 'not-text');
        }
        return this.keep(words, [SOURCES_FOLDER, safeFileName(source.project), `${safeFileName(source.repo)}-${source.commit.slice(0, 12)}`, ...read.path.split('/').filter(Boolean).slice(0, -1).map(safeFileName)].join('/'), read.path.split('/').at(-1)!, read.text);
      case 'too-large':
        // Larger than what was left: than a file may be, or than the job has left of its total.
        return this.skip(words, roomFor(this.tally) < REFERENCE_LIMITS.fileBytes ? 'total' : 'size');
      default:
        return this.skip(words, 'not-found');
    }
  }

  private async keep(words: string, folder: string, name: string, text: string): Promise<void> {
    const bytes = Buffer.from(text, 'utf8');
    const refused = admission(this.tally, bytes.length);
    if (refused) {
      return this.skip(words, refused === 'count' || refused === 'total' ? refused : 'size');
    }
    const relative = claimPath(this.taken, folder, name);
    const target = path.join(this.request.folder, ...relative.split('/'));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, bytes, { flag: 'wx' });
    this.files.push({ path: relative, size: bytes.length, source: words });
  }

  private skip(source: string, reason: SourceSkipReason, detail?: string): void {
    this.skipped.push({ source, reason, ...(detail ? { detail } : {}) });
  }

  private failed(source: string, error: unknown): void {
    this.request.signal?.throwIfAborted();
    const why = skipFor(error);
    if (why.reason === 'failed') {
      this.request.log.warn({ err: error, source }, "could not copy one of the plan's sources; the stage runs without it");
    }
    this.skip(source, why.reason, why.detail);
  }
}

/**
 * The sources a review is given: those the work item's last implement job in the repo was given,
 * from its `sources` event, so that the review reads the same pinned copy. Null when that job
 * was given none, or there is no such job; `unrecorded` when the factory has no record of what
 * that job was given (its `sources` event could not be written, say) though its task shows it was
 * given the factory's Sources section, so that the review is told, not left to think there were
 * none. An implement given none has no event either.
 */
export async function sourcesOfLastImplement(jobs: Pick<JobRepository, 'listForWorkItem' | 'listEvents' | 'texts'>, job: Pick<JobRow, 'id' | 'project' | 'workItemId' | 'repo'>): Promise<PinnedSource[] | 'unrecorded' | null> {
  const implement = (await jobs.listForWorkItem(job.project, job.workItemId)).filter((each) => each.id !== job.id && each.stage === 'implement' && each.status === 'succeeded' && each.repo.toLowerCase() === job.repo.toLowerCase()).at(-1);
  if (!implement) {
    return null;
  }
  const event = (await jobs.listEvents(implement.id)).findLast((each) => each.type === 'sources');
  const lines = (event?.payload as { pinned?: unknown } | undefined)?.pinned;
  if (!Array.isArray(lines)) {
    if (event || implement.taskSha256 === null) {
      return null;
    }
    const task = (await jobs.texts([implement.taskSha256])).get(implement.taskSha256);
    return task !== undefined && taskHadSources(task, implement.id) ? 'unrecorded' : null;
  }
  const { pinned } = pinnedFromLines(lines.filter((line): line is string => typeof line === 'string'), job.project);
  return pinned.length > 0 ? pinned : null;
}

/**
 * The lines recorded as pinned, in its `sources` event, by the plan job that wrote the plan
 * implement builds from: the work item's last succeeded plan job whose record names that plan's
 * work item, `plan.id`, at a revision no later than the one built from, `plan.rev` (a person's
 * approval, or an edit, comes after the factory's write). A plan job given the discovery tools
 * records every plan it writes, one naming no sources as pinning none, so an earlier job's record
 * of the same Plan is never taken for a later write's. It is the factory's own record, which
 * implement holds the approved plan's block to, so that no text in the plan can add a source the
 * factory did not pin for that plan. Null when there is no such record.
 */
export async function sourcesOfLastPlan(jobs: Pick<JobRepository, 'listForWorkItem' | 'listEvents'>, job: Pick<JobRow, 'id' | 'project' | 'workItemId'>, plan: { id: number; rev: number }): Promise<string[] | null> {
  const planJobs = (await jobs.listForWorkItem(job.project, job.workItemId)).filter((each) => each.id !== job.id && each.stage === 'plan' && each.status === 'succeeded');
  for (const planJob of planJobs.reverse()) {
    const event = (await jobs.listEvents(planJob.id)).findLast((each) => each.type === 'sources' && (each.payload as { stage?: unknown } | null)?.stage === 'plan');
    const record = event?.payload as { pinned?: unknown; plan?: { id?: unknown; rev?: unknown } } | undefined;
    const wrote = record?.plan?.id === plan.id && typeof record.plan.rev === 'number' && record.plan.rev <= plan.rev;
    if (wrote) {
      return Array.isArray(record.pinned) ? record.pinned.filter((line): line is string => typeof line === 'string') : null;
    }
  }
  return null;
}
