// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { htmlToText } from '../ado/html.js';
import { linkedWorkItemId, relatedContent, type FieldInfo, type RawItem, type TypeInfo } from '../ado/related-items.js';
import type {
  BuildIssue,
  CodeSearchAnswer,
  DiscoveredComments,
  DiscoveredLink,
  DiscoveredPullRequest,
  DiscoveredPullRequestDetail,
  DiscoveredRepo,
  DiscoveredRun,
  DiscoveredWorkItem,
  WikiSearchAnswer,
  WorkItemSearchAnswer,
} from '../orchestrator/ports.js';

/**
 * Azure DevOps's answers to the discovery tools' calls, read with no I/O (`ado-discovery.ts`
 * makes the calls): what is used of each, whatever else it holds, and nothing assumed of a field
 * that may be missing. The shapes are as seen live (docs/live-checks.md, story 897).
 */

type Raw = Record<string, unknown>;
const record = (value: unknown): Raw => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : {});
const records = (value: unknown): Raw[] => (Array.isArray(value) ? value.map(record) : []);
const text = (value: unknown) => (typeof value === 'string' ? value : '');
const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : 0);

/** A branch's name without `refs/heads/`. */
export const branchName = (ref: string) => ref.replace(/^refs\/heads\//i, '');

/** `POST search/codesearchresults`: each file with its project, repo, path, first version and how many matches its content holds. */
export function codeSearchAnswerOf(raw: unknown): CodeSearchAnswer {
  const answer = record(raw);
  return {
    total: number(answer.count),
    infoCode: number(answer.infoCode),
    hits: records(answer.results).map((hit) => {
      const version = records(hit.versions)[0] ?? {};
      return {
        project: text(record(hit.project).name),
        repo: text(record(hit.repository).name),
        path: text(hit.path),
        branch: text(version.branchName) || null,
        commit: text(version.changeId) || null,
        matches: records(record(hit.matches).content).length,
      };
    }),
  };
}

/** The search's highlighting, `<highlighthit>`, taken out of a passage. */
const unhighlighted = (passage: string) => passage.replace(/<\/?highlighthit>/gi, '');

/** `POST search/workitemsearchresults`: each work item's ID, project, type, state and title, and the passages that matched. */
export function workItemSearchAnswerOf(raw: unknown): WorkItemSearchAnswer {
  const answer = record(raw);
  return {
    total: number(answer.count),
    infoCode: number(answer.infoCode),
    hits: records(answer.results).map((hit) => {
      const fields = record(hit.fields);
      return {
        id: number(fields['system.id']),
        project: text(record(hit.project).name),
        type: text(fields['system.workitemtype']),
        state: text(fields['system.state']),
        title: text(fields['system.title']),
        highlights: [...new Set(records(hit.hits).flatMap((each) => (Array.isArray(each.highlights) ? each.highlights.map((passage) => unhighlighted(text(passage))) : [])))].filter((passage) => passage.trim() !== ''),
      };
    }),
  };
}

/** `GET git/repositories`: each repo's project, name and default branch, by project and then by name. */
export function reposOf(raw: unknown): DiscoveredRepo[] {
  return records(record(raw).value)
    .map((repo) => ({ project: text(record(repo.project).name), name: text(repo.name), defaultBranch: text(repo.defaultBranch) ? branchName(text(repo.defaultBranch)) : null }))
    .filter((repo) => repo.name !== '')
    .sort((a, b) => a.project.localeCompare(b.project) || a.name.localeCompare(b.name));
}

/** A full commit ID. A shorter one is not taken: Azure DevOps reads an item only at a whole one. */
export const isCommitId = (ref: string) => /^[0-9a-f]{40}$/i.test(ref);

/** Which refs a branch, tag or commit given to a tool may be, in the order they are looked for. */
export function refLookups(ref: string): ({ kind: 'commit'; commit: string } | { kind: 'branch' | 'tag'; name: string })[] {
  if (isCommitId(ref)) {
    return [{ kind: 'commit', commit: ref.toLowerCase() }];
  }
  const heads = /^refs\/heads\/(.+)$/i.exec(ref);
  if (heads) {
    return [{ kind: 'branch', name: heads[1]! }];
  }
  const tags = /^refs\/tags\/(.+)$/i.exec(ref);
  if (tags) {
    return [{ kind: 'tag', name: tags[1]! }];
  }
  return [
    { kind: 'branch', name: ref },
    { kind: 'tag', name: ref },
  ];
}

/**
 * The commit a branch or a tag is at, from `GET git/repositories/{repo}/refs?filter=…&peelTags=true`,
 * which lists every ref starting with the filter: only the one of exactly that name counts. An
 * annotated tag is at the commit it points to (`peeledObjectId`), a lightweight one at its object.
 */
export function refCommit(raw: unknown, kind: 'branch' | 'tag', name: string): string | null {
  const full = `refs/${kind === 'branch' ? 'heads' : 'tags'}/${name}`;
  const found = records(record(raw).value).find((each) => text(each.name) === full);
  return found ? text(found.peeledObjectId) || text(found.objectId) || null : null;
}

/** `GET git/repositories/{repo}/items?scopePath=…&recursionLevel=OneLevel`: the folder itself, and what is in it, one level down. */
export function folderOf(raw: unknown, path: string): { self: 'folder' | 'file' | null; entries: { path: string; folder: boolean }[] } {
  const items = records(record(raw).value).map((item) => ({ path: text(item.path), folder: item.isFolder === true || text(item.gitObjectType) === 'tree' }));
  const self = items.find((item) => item.path.toLowerCase() === path.toLowerCase());
  return {
    self: self ? (self.folder ? 'folder' : 'file') : null,
    entries: items.filter((item) => item !== self).sort((a, b) => Number(b.folder) - Number(a.folder) || a.path.localeCompare(b.path)),
  };
}

/**
 * A file's bytes as text, or null when they are not: UTF-8 with no NUL in it. A byte-order mark
 * is taken off; a line ending of `\r\n` is kept as `\n`, so lines are counted alike everywhere.
 */
export function textOf(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) {
    return null;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes).replace(/\r\n/g, '\n');
  } catch {
    return null;
  }
}

/**
 * Whether what `items?…&$format=octetStream` gave for a path is the path's metadata as JSON, as
 * Azure DevOps answers for a folder, rather than a file's bytes (seen live: a tree's `objectId`,
 * `gitObjectType` and `isFolder`).
 */
export function isFolderAnswer(contentType: string, bytes: Uint8Array): boolean {
  if (!contentType.toLowerCase().includes('json')) {
    return false;
  }
  try {
    const parsed = record(JSON.parse(new TextDecoder().decode(bytes)));
    return parsed.isFolder === true || parsed.gitObjectType === 'tree';
  } catch {
    return false;
  }
}

/** A work item as `GET wit/workitems/{id}?$expand=relations` gives it. */
export interface RawDiscoveredItem extends RawItem {
  id?: number;
  rev?: number;
  relations?: { rel?: string; url?: string; attributes?: Record<string, unknown> }[];
}

/**
 * A work item read whole, as a stage is given a related item (`relatedContent`), with its links:
 * each by the name it shows, the work item's ID and what `details` (the linked items, read in a
 * batch) say of it, or the address of what else it leads to.
 */
export function discoveredWorkItem(raw: RawDiscoveredItem, fieldInfo: ReadonlyMap<string, FieldInfo> | null, type: TypeInfo | null, details: ReadonlyMap<number, { title: string; type: string; state: string }>): DiscoveredWorkItem {
  const fields = raw.fields ?? {};
  const state = text(fields['System.State']);
  const links: DiscoveredLink[] = (raw.relations ?? []).map((relation) => {
    const id = linkedWorkItemId(relation.url);
    const detail = id === null ? undefined : details.get(id);
    // A link to a work item shows its name (Parent, Related); any other its kind, with the name it has, such as an attachment's file name.
    const name = text(relation.attributes?.name);
    const kind = text(relation.rel);
    const shown = id !== null ? name || kind || 'Related' : kind && name && name !== kind ? `${kind} (${name})` : name || kind || 'Link';
    return { relation: shown, id, url: text(relation.url), ...(detail ?? {}) };
  });
  return {
    id: raw.id ?? 0,
    rev: raw.rev ?? 0,
    project: text(fields['System.TeamProject']),
    type: text(fields['System.WorkItemType']),
    state,
    stateCategory: type?.states[state.toLowerCase()] ?? '',
    title: text(fields['System.Title']),
    ...relatedContent(raw, fieldInfo, type),
    links,
  };
}

/** The work items in a batch read, by ID, with their title, type and state. */
export function itemDetailsOf(raw: unknown): Map<number, { title: string; type: string; state: string }> {
  return new Map(
    records(record(raw).value)
      .filter((item) => typeof item.id === 'number')
      .map((item) => {
        const fields = record(item.fields);
        return [item.id as number, { title: text(fields['System.Title']), type: text(fields['System.WorkItemType']), state: text(fields['System.State']) }];
      }),
  );
}

/**
 * The page path of a wiki page from the path of its file, as wiki search gives it (seen live on 12
 * December 2026, story 994: `/Design/Contoso-export-format.md` for the page
 * `/Design/Contoso export format`). Azure DevOps writes a page's file under the wiki's
 * mapped folder (`/` for a project wiki), with `.md` after its name, a dash for each space, and a
 * character a file name may not hold, a dash among them, as `%` and its code.
 */
export function wikiPagePath(file: string, mappedPath = '/'): string {
  const folder = mappedPath.replace(/\/+$/, '');
  const inWiki = folder !== '' && file.toLowerCase().startsWith(`${folder.toLowerCase()}/`) ? file.slice(folder.length) : file;
  const parts = inWiki
    .replace(/\.md$/i, '')
    .split('/')
    .filter((part) => part !== '')
    .map((part) => {
      const spaced = part.replace(/-/g, ' ');
      try {
        return decodeURIComponent(spaced);
      } catch {
        return spaced;
      }
    });
  return `/${parts.join('/')}`;
}

/** `POST search/wikisearchresults`: each page with its project, its wiki, its page path (`wikiPagePath`) and the passages that matched. */
export function wikiSearchAnswerOf(raw: unknown): WikiSearchAnswer {
  const answer = record(raw);
  return {
    total: number(answer.count),
    infoCode: number(answer.infoCode),
    hits: records(answer.results).map((hit) => {
      const wiki = record(hit.wiki);
      return {
        project: text(record(hit.project).name),
        wiki: text(wiki.name),
        path: wikiPagePath(text(hit.path), text(wiki.mappedPath) || '/'),
        // The file name matched is the page's name, already given: only what its text holds is a passage.
        highlights: [...new Set(records(hit.hits).filter((each) => text(each.fieldReferenceName) !== 'fileNames').flatMap((each) => (Array.isArray(each.highlights) ? each.highlights.map((passage) => unhighlighted(text(passage))) : [])))].filter((passage) => passage.trim() !== ''),
      };
    }),
  };
}

/** `GET wiki/wikis`: each wiki's name and type (`projectWiki` or `codeWiki`). */
export function wikisOf(raw: unknown): { name: string; type: string }[] {
  return records(record(raw).value)
    .map((wiki) => ({ name: text(wiki.name), type: text(wiki.type) }))
    .filter((wiki) => wiki.name !== '');
}

/** `GET wiki/wikis/{wiki}/pages?path=…&recursionLevel=oneLevel&includeContent=true`: the page's path, its Markdown, and the paths of the pages under it. The root of a wiki is no page of its own, and has no content. */
export function wikiPageOf(raw: unknown): { path: string; content: string; subPages: string[] } {
  const page = record(raw);
  return { path: text(page.path) || '/', content: text(page.content), subPages: records(page.subPages).map((sub) => text(sub.path)).filter((path) => path !== '') };
}

const orNull = (value: unknown) => text(value) || null;

/** One of `GET build/builds`, or `GET build/builds/{id}`: a run's number, pipeline, status, result, branch, commit, reason and times. */
export function runOf(raw: unknown): DiscoveredRun {
  const run = record(raw);
  const definition = record(run.definition);
  return {
    id: number(run.id),
    number: text(run.buildNumber) || String(number(run.id)),
    pipeline: { id: number(definition.id), name: text(definition.name) },
    status: text(run.status),
    result: orNull(run.result),
    branch: orNull(run.sourceBranch),
    commit: orNull(run.sourceVersion),
    reason: orNull(run.reason),
    queued: orNull(run.queueTime),
    finished: orNull(run.finishTime),
  };
}

/** `GET build/builds`: each run, as Azure DevOps orders them. */
export const runsOf = (raw: unknown): DiscoveredRun[] => records(record(raw).value).map(runOf);

/** Why Azure DevOps refused to start a run, from its `validationResults`: its errors and warnings. */
export function refusedToStart(raw: unknown): BuildIssue[] {
  return records(record(raw).validationResults)
    .filter((check) => (check.result === 'error' || check.result === 'warning') && text(check.message) !== '')
    .map((check) => ({ type: check.result as BuildIssue['type'], message: text(check.message) }));
}

/** One of `GET git/repositories/{repo}/pullrequests`, or `…/pullrequests/{id}`: its title, status, author, branches and times. A list gives only the start of each description (400 characters, seen live), so the description is read from the pull request alone. */
export function pullRequestOf(raw: unknown): DiscoveredPullRequest {
  const pull = record(raw);
  const repository = record(pull.repository);
  return {
    id: number(pull.pullRequestId),
    project: text(record(repository.project).name),
    repo: text(repository.name),
    title: text(pull.title),
    status: text(pull.status),
    isDraft: pull.isDraft === true,
    author: text(record(pull.createdBy).displayName),
    source: branchName(text(pull.sourceRefName)),
    target: branchName(text(pull.targetRefName)),
    created: orNull(pull.creationDate),
    closed: orNull(pull.closedDate),
  };
}

/** `GET git/repositories/{repo}/pullrequests`: each pull request. */
export const pullRequestsOf = (raw: unknown): DiscoveredPullRequest[] => records(record(raw).value).map(pullRequestOf);

/** The words of a text, in lower case: its runs of letters and digits. */
const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * Whether a pull request's title is found by a search of the titles for `words`, as Azure DevOps
 * finds it (`searchCriteria.title`, seen live 12 December 2026): when any one of the words is a
 * whole word of the title, in any case and order. A part of a word finds nothing.
 */
export function titleHasAnyWord(title: string, words: string): boolean {
  const held = new Set(wordsOf(title));
  return wordsOf(words).some((word) => held.has(word));
}

/**
 * A pull request read whole from its answer and its threads' (`GET …/pullrequests/{id}/threads`):
 * its description, its reviewers who are people, with their votes, and each thread that holds a
 * comment a person wrote. What Azure DevOps writes itself (a push, a vote, auto-complete set) is a
 * thread of `system` comments with no status, and is left out, as a comment that was deleted is.
 */
export function pullRequestDetailOf(raw: unknown, threads: unknown): DiscoveredPullRequestDetail {
  const pull = record(raw);
  return {
    ...pullRequestOf(raw),
    description: text(pull.description),
    reviewers: records(pull.reviewers)
      .filter((reviewer) => reviewer.isContainer !== true)
      .map((reviewer) => ({ name: text(reviewer.displayName), vote: number(reviewer.vote) })),
    threads: records(record(threads).value)
      .filter((thread) => thread.isDeleted !== true)
      .map((thread) => {
        const context = record(thread.threadContext);
        const line = number(record(context.rightFileStart).line) || number(record(context.leftFileStart).line);
        return {
          id: number(thread.id),
          status: orNull(thread.status),
          filePath: orNull(context.filePath),
          line: line > 0 ? line : null,
          comments: records(thread.comments)
            .filter((comment) => comment.isDeleted !== true && text(comment.commentType) !== 'system' && text(comment.content).trim() !== '')
            .map((comment) => ({ author: text(record(comment.author).displayName), text: text(comment.content) })),
        };
      })
      .filter((thread) => thread.comments.length > 0),
  };
}

/** `GET wit/workItems/{id}/comments?order=desc`: each comment newest first, as text: Markdown as written, HTML as text (`htmlToText`). */
export function commentsOf(raw: unknown, id: number, project: string): DiscoveredComments {
  const page = record(raw);
  const comments = records(page.comments)
    .filter((comment) => comment.isDeleted !== true)
    .map((comment) => ({ author: text(record(comment.createdBy).displayName), created: text(comment.createdDate), text: text(comment.format).toLowerCase() === 'markdown' ? text(comment.text) : htmlToText(text(comment.text)) }));
  return { id, project, total: Math.max(number(page.totalCount), comments.length), comments };
}
