// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * A stand-in for Azure DevOps: one project, its repos and any number of work items,
 * answering the REST calls the factory makes through a `fetch` it is handed. Nothing here
 * touches the network. Used by the factory's own end-to-end test and by the browser tests'
 * harness.
 *
 * It encodes assumptions about the real service (see docs/testing.md, "Fakes of outside
 * services"): a wrong one passes every test and fails live.
 */
import { createHash } from 'node:crypto';
import { ALL_TYPES, fieldsAnswer, stateRefusal, statesTaken, typeAnswer } from '../../apps/server/src/ado/process-shapes.js';
import { titleHasAnyWord } from '../../apps/server/src/discovery/shapes.js';

export interface FakeWorkItem {
  id: number;
  rev: number;
  title: string;
  /** Tags as Azure DevOps stores them: one string, separated by semicolons. */
  tags: string;
  /** `System.WorkItemType`: a User Story unless a test files something else, such as a Bug. */
  type: string;
  description: string;
  /**
   * A Bug's own fields, as the service stores them: Repro Steps and System Info as HTML,
   * Severity as the process names it ("2 - High"), Priority as a number. An empty one, or a
   * null Priority, is left out of the work item's fields, as the service leaves out a field
   * with no value.
   */
  reproSteps: string;
  systemInfo: string;
  severity: string;
  priority: number | null;
  /** `System.State`: New for a work item filed by a person, the type's first state for one the factory creates (Draft for a Plan). */
  state: string;
  /** The work item it is a child of, by its parent link; null for none. */
  parent: number | null;
  /**
   * Its other fields, as Azure DevOps keeps them: a multi-line field as HTML, a short one as its
   * value. Left out for most: a Bug's own fields have their own properties above.
   */
  fields?: Record<string, unknown>;
  /** Its links to other work items other than its parent and children: the link type's reference name, the name it shows, and the work item. */
  links?: { rel: string; name: string; id: number }[];
  /** The pull requests it has a Pull Request link to (an `ArtifactLink`), by number. */
  pullRequests?: number[];
  /** Whether its Description is kept as Markdown (`multilineFieldsFormat`), as the factory writes a plan's. */
  markdown: boolean;
  /** Whether its Acceptance Criteria, which are among `fields`, are kept as Markdown, as the factory writes a story's from a proposal. Left out, they are HTML. */
  criteriaMarkdown?: boolean;
  /** `System.AssignedTo`: who it is assigned to; null for nobody, when the field is left out. */
  assignedTo: FakeIdentity | null;
  /** The text of every comment posted to the work item, oldest first. */
  comments: string[];
  /** Who wrote each comment a person wrote, by its place in `comments`; the factory's have none. */
  commentAuthors: (string | undefined)[];
  /**
   * When each comment was posted, in step with `comments`. A comment a test adds to
   * `comments` by hand, as a person writing on the work item, has no entry here and reads
   * as written at the moment it is asked for.
   */
  commentDates: string[];
  /**
   * Every change, oldest first, with who made it: the creation, then every change. A change of
   * tags says what they were and became; any other field it changed is in `fields`.
   */
  updates: { by: FakeIdentity; oldTags: string; newTags: string; at?: string; fields?: Record<string, { oldValue?: unknown; newValue?: unknown }>; text?: FakeItemText }[];
  /** `System.ChangedDate`, as the service gives it: when the work item was created or its tags last changed. A test may set it back. */
  changedDate: string;
}

/** A work item's Title, Description and Acceptance Criteria, and how each is kept, as a change left them: what `asOf` reads back. */
export interface FakeItemText {
  title: string;
  description: string;
  markdown: boolean;
  criteria?: unknown;
  criteriaMarkdown?: boolean;
}

/** The text of a work item as it stands, to keep with a change. */
const textOf = (item: FakeWorkItem): FakeItemText => ({
  title: item.title,
  description: item.description,
  markdown: item.markdown,
  ...(item.fields?.[ACCEPTANCE_CRITERIA] !== undefined ? { criteria: item.fields[ACCEPTANCE_CRITERIA] } : {}),
  ...(item.criteriaMarkdown !== undefined ? { criteriaMarkdown: item.criteriaMarkdown } : {}),
});

/**
 * Someone Azure DevOps knows, as it names them in a change's `System.AuthorizedAs` and in
 * `connectionData`. The descriptor is a subject descriptor: `aad.…` for a person, `aadsp.…`
 * for an app (a service principal).
 */
export interface FakeIdentity {
  id: string;
  /** The sign-in name. For an app it is `<tenant>\<object id>`, as the history gives it. */
  uniqueName: string;
  displayName: string;
  descriptor: string;
}

/** A comment in a thread on a pull request. Comments are numbered within their thread, from 1. */
export interface FakeThreadComment {
  id: number;
  /** The comment this one answers; 0 for the comment that starts the thread. */
  parentCommentId: number;
  author: string;
  content: string;
}

export interface FakeThread {
  id: number;
  /** The status by its name, as the service gives it back: `active`, `fixed`, `closed` and so on. */
  status: string;
  filePath?: string;
  line?: number;
  comments: FakeThreadComment[];
}

export interface FakePullRequest {
  id: number;
  repo: string;
  /** Full ref names, as the service holds them. */
  sourceRefName: string;
  targetRefName: string;
  title: string;
  description: string;
  isDraft: boolean;
  /** `active` while it is open; `completed` or `abandoned` once it is finished. */
  status: 'active' | 'completed' | 'abandoned';
  /** The labels put on it, by name. */
  labels: string[];
  /** The people asked to review it, each with their vote: -5 is "Waiting for author", 0 no vote. */
  reviewers: FakeReviewer[];
  threads: FakeThread[];
  /**
   * What the service last made of merging it, by name: a new pull request is `queued`, as the
   * service works the merge out some time after either branch moves, and is then `succeeded` or
   * `conflicts`. A test sets it with `setMerge`.
   */
  mergeStatus: string;
  /** The head of the branch when the merge was last tried, as `lastMergeSourceCommit` gives it; null until then. */
  lastMergeSourceCommit: string | null;
  /** The files it conflicts in, by path from the root, listed by its conflicts list while it is `conflicts`. */
  conflicts: string[];
  /** The head of the target branch when the merge was last tried, and the merge commit made then; null until then. */
  lastMergeTargetCommit: string | null;
  lastMergeCommit: string | null;
  /**
   * What the service works out when the merge is restarted, once the target branch moved
   * (`moveTarget`): the files it conflicts in, none when it merges. Until then the merge status
   * stays as it was, as the service was seen to leave it (bug 754).
   */
  onRestart?: string[];
  /**
   * A push to its branch the service has not taken into it yet (`pushSource`): the branch's new
   * head. It reads the commit before until `setMerge` gives it the new one (bug 793).
   */
  pushedHead?: string;
  /**
   * What it was completed with, when the request that completed it gave any: the commit of its
   * branch the completion was for, and its options as sent. A person who completes it in a test
   * (`finishPullRequest`) gives none.
   */
  completion?: { sourceCommit: string | null; options: Record<string, unknown> };
  /** Who opened it, by display name, and when, for one a person opened (`publishPullRequest`); the factory's are by `Sigil Factory`. */
  author?: string;
  createdAt?: string;
  closedAt?: string;
}

/** A reviewer of a pull request, as the service gives one back. */
export interface FakeReviewer {
  id: string;
  displayName: string;
  /** The sign-in name. */
  uniqueName: string;
  vote: number;
  /** True for a group, whose vote repeats a member's. */
  isContainer?: boolean;
}

/**
 * The statuses of a comment thread: what the service takes in a request as a number, and
 * gives back as a name. A request may also carry the name.
 */
const THREAD_STATUSES = ['unknown', 'active', 'fixed', 'wontFix', 'closed', 'byDesign', 'pending'];

/** What a request about a pull request, a thread or a comment may carry. */
interface PullRequestBody {
  sourceRefName?: string;
  targetRefName?: string;
  title?: string;
  description?: string;
  isDraft?: boolean;
  status?: unknown;
  /** With a status of completed: the head of the branch the completion is for, and how to complete. */
  lastMergeSourceCommit?: { commitId?: unknown };
  /** `queued` alone: the merge is to be worked out again (its "Restart merge"). */
  mergeStatus?: unknown;
  completionOptions?: Record<string, unknown>;
  comments?: { content?: unknown }[];
  name?: unknown;
  vote?: unknown;
  /** The work items a new pull request is to be linked to. */
  workItemRefs?: { id?: unknown }[];
  threadContext?: { filePath?: string; rightFileStart?: { line?: number } } | null;
  content?: unknown;
  parentCommentId?: number;
}

/** A job of a pipeline run, as `addRun` takes it: its name, such as a platform of a matrix, and its steps in order, each log as lines without timestamps. */
export interface FakeRunJob {
  name: string;
  steps: { name: string; result: 'succeeded' | 'failed' | 'skipped'; errors?: string[]; log?: string[] }[];
}

/** What a run is of, as `addRun` takes it: its pipeline, and the full ref it ran on. A run of none is on no branch, as a review's wait finds none. */
export interface FakeRunAbout {
  pipeline?: { id: number; name: string };
  branch?: string;
}

/** A wiki of the project (story 994): a project wiki at the root of its repo, or a code wiki published from a folder of one; its pages by page path, in the order written. */
interface FakeWikiHeld {
  name: string;
  type: 'projectWiki' | 'codeWiki';
  mappedPath: string;
  pages: Map<string, string>;
}

export interface FakeAzureDevOpsOptions {
  organizationUrl?: string;
  project?: string;
  repos?: string[];
  /** The work item types the project's process has. Those of Agile and a Plan type, as Contoso Labs's, unless given. */
  workItemTypes?: string[];
}

/** The types of the fake project's process unless a test says otherwise: Agile's, and the Plan type the factory writes its plans into. */
export const FAKE_WORK_ITEM_TYPES = ['Bug', 'Epic', 'Feature', 'Task', 'Test Case', 'User Story', 'Plan'];

/** The state each type a work item is created as starts in, as the processes have them: a Plan starts as a Draft. */
const FIRST_STATES: Record<string, string> = { Plan: 'Draft' };

/** The link a parent's relation to its child has, and the child's to its parent. */
const CHILD_LINK = 'System.LinkTypes.Hierarchy-Forward';
const PARENT_LINK = 'System.LinkTypes.Hierarchy-Reverse';
/** A story's Acceptance Criteria: a multi-line field of the process, kept among a work item's other fields. */
const ACCEPTANCE_CRITERIA = 'Microsoft.VSTS.Common.AcceptanceCriteria';

/** The tags kept in a field kept as Markdown. `<b>` was seen kept; the rest are the common ones, assumed. */
const KEPT_TAGS = /^<\/?(a|b|blockquote|br|code|del|div|em|h[1-6]|i|li|ol|p|pre|s|small|span|strong|sub|sup|table|td|th|tr|u|ul)\b[^<>]*>$/i;

/**
 * A Description kept as Markdown as Azure DevOps stores it when it is written through the API:
 * sanitised as HTML. Something that looks like a tag (`<` and a letter) is dropped unless it is
 * a tag the sanitiser allows; a bare `&`, `<` and `>` are stored as entities; text written
 * already escaped is kept as written. Seen live on 27 November 2026, from `Map<string, number> &`
 * stored as `Map &amp;`, `a < b > c` as `a &lt; b &gt; c`, and `<b>bold</b>` kept.
 */
export function sanitiseMarkdown(markdown: string): string {
  const escape = (text: string) => text.replace(/&(?!(#\d+|#x[0-9a-f]+|[a-z]+);)/gi, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  let stored = '';
  let from = 0;
  for (const tag of markdown.matchAll(/<\/?[a-z][^<>]*>/gi)) {
    stored += escape(markdown.slice(from, tag.index)) + (KEPT_TAGS.test(tag[0]) ? tag[0] : '');
    from = tag.index + tag[0].length;
  }
  return stored + escape(markdown.slice(from));
}

export interface NewFakeWorkItem {
  id?: number;
  title?: string;
  tags?: string;
  /** Who added the tags. Defaults to `owner@example.com`. */
  taggedBy?: string;
  /** The repo the description names. Defaults to the first repo. */
  repo?: string;
  /** Replaces the default description, which names `repo`. */
  description?: string;
  /** The work item type. Defaults to `User Story`. */
  type?: string;
  /** Its state. Defaults to `New`. */
  state?: string;
  /** The work item it is a child of, by its parent link. Defaults to none. */
  parent?: number;
  /** Other fields, as `FakeWorkItem` holds them. */
  fields?: Record<string, unknown>;
  /** A Bug's fields, as `FakeWorkItem` holds them. Each is left out unless given. */
  reproSteps?: string;
  systemInfo?: string;
  severity?: string;
  priority?: number;
}

/** The name the fake records for changes the factory itself makes with a personal access token: the token's owner. */
export const FAKE_SERVICE_IDENTITY = 'factory-service@example.com';
export const FAKE_OWNER = 'owner@example.com';
/**
 * Who the factory is when it sends an Entra token: the service principal's app. Its changes
 * are recorded under this identity, and `connectionData` names it for such a token. Its
 * sign-in name is `<tenant>\<object id>`, as a change's `System.AuthorizedAs` gave it live.
 */
export const FAKE_APP: FakeIdentity = {
  id: '5f1c6a2e-7b3d-4c8e-9a10-2b3c4d5e6f70',
  uniqueName: '11111111-2222-4333-8444-555555555555\\9a4c2e7b-1d58-4b36-b0f2-5e8a3c6d7f21',
  displayName: 'Sigil Factory app',
  descriptor: 'aadsp.NWYxYzZhMmU',
};

/** The owner of a reader token (`addReader`): a person who may only read. */
export const FAKE_READER = 'reader@example.com';
/** The reader service principal's app (`addReader` with an Entra token), which may only read. */
export const FAKE_READER_APP: FakeIdentity = {
  id: '7a2d4c1e-3b5f-4a6d-8e9f-0a1b2c3d4e5f',
  uniqueName: '11111111-2222-4333-8444-555555555555\\3c5e7a9b-2d4f-4618-8a0c-1e3f5a7b9d02',
  displayName: 'Sigil Factory reader',
  descriptor: 'aadsp.N2EyZDRjMWU',
};

/** A person with this sign-in name, with an ID and a descriptor made from it. */
export const fakePerson = (uniqueName: string): FakeIdentity => ({ id: `id-${uniqueName}`, uniqueName, displayName: uniqueName, descriptor: `aad.${uniqueName}` });

const isApp = (identity: FakeIdentity) => identity.descriptor.startsWith('aadsp.');

/**
 * An identity as a field of a change holds it, such as `System.AuthorizedAs`: with its ID,
 * sign-in name and descriptor. An app's display name there is its sign-in name, its tenant and
 * object IDs, not the name `connectionData` gives it (seen live on 27 November 2026).
 */
const identityRef = (identity: FakeIdentity) => ({ id: identity.id, uniqueName: identity.uniqueName, displayName: isApp(identity) ? identity.uniqueName : identity.displayName, descriptor: identity.descriptor });

/**
 * Who made a change, as the history's `revisedBy` names them. For a person that is the whole
 * identity. For an app it is only a name, "<display name> <object id>", with no ID or
 * descriptor: seen live on 25 November 2026, which is why the factory reads `AuthorizedAs`.
 */
const revisedBy = (identity: FakeIdentity) => {
  if (!isApp(identity)) {
    return identityRef(identity);
  }
  const name = `${identity.displayName} <${identity.uniqueName.split('\\').pop()}>`;
  return { name, displayName: name };
};

/** The sign-in name `connectionData` gives: an app's object ID alone, without the tenant the history puts before it (seen live). */
const signInName = (identity: FakeIdentity) => (isApp(identity) ? identity.uniqueName.split('\\').pop()! : identity.uniqueName);

const splitTags = (tags: string) =>
  tags
    .split(';')
    .map((tag) => tag.trim().toLowerCase())
    .filter(Boolean);

export function fakeAzureDevOps(options: FakeAzureDevOpsOptions = {}) {
  const organizationUrl = (options.organizationUrl ?? 'https://dev.azure.com/example').replace(/\/+$/, '');
  const project = options.project ?? 'Contoso Labs';
  const repos = options.repos ?? ['Contoso Web'];
  const workItemTypes = [...(options.workItemTypes ?? FAKE_WORK_ITEM_TYPES)];
  const items = new Map<number, FakeWorkItem>();
  const authorizations = new Set<string>();
  /** The `Authorization` headers of readers: identities that may only read (`addReader`). */
  const readers = new Set<string>();
  /**
   * Makes the credential sent with this `Authorization` header a reader's: a token with only
   * read scopes, owned by `FAKE_READER`, or a service principal's app (`FAKE_READER_APP`) with
   * no write permission anywhere.
   */
  const addReader = (authorization: string) => void readers.add(authorization);
  /** Calls the fake had no answer for, as `METHOD route`. A test can assert it stays empty. */
  const unexpected: string[] = [];
  /** Every request of the organization, as `<method> <route>`, in the order asked: for a test of what a call asks, and what it does not. */
  const requested: string[] = [];
  let nextId = 101;
  /** Pipeline runs by ID, each with its jobs and their steps, as `addRun` made them. */
  const runs = new Map<number, FakeRunJob[]>();
  let nextRunId = 301;

  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  /** What each run is of, by its ID, as `addRun` was told. */
  const runsAbout = new Map<number, FakeRunAbout>();
  /** A finished pipeline run with these jobs, of a pipeline and on a branch when told. Returns its ID. */
  const addRun = (jobs: FakeRunJob[], about: FakeRunAbout = {}) => {
    const id = nextRunId++;
    runs.set(id, jobs);
    runsAbout.set(id, about);
    return id;
  };

  /**
   * A run as `GET build/builds` and `GET build/builds/{id}` give it (seen live on 12 December
   * 2026, story 994): its number, its pipeline under `definition`, completed with a result of
   * `failed` when a step failed, the ref and commit it ran on, why it ran, and its times, queued a
   * minute after the one before; no validation results, as a run that started has none.
   */
  const rawRun = (id: number) => {
    const jobs = runs.get(id) ?? [];
    const about = runsAbout.get(id) ?? {};
    const at = (minutes: number) => new Date(Date.UTC(2026, 11, 6, 10, 0, 0) + minutes * 60_000).toISOString();
    return {
      id,
      buildNumber: `20261206.${id}`,
      status: 'completed',
      result: jobs.some((job) => job.steps.some((step) => step.result === 'failed')) ? 'failed' : 'succeeded',
      definition: { id: about.pipeline?.id ?? 1, name: about.pipeline?.name ?? 'Contoso Web CI', path: '\\', type: 'build' },
      ...(about.branch ? { sourceBranch: about.branch } : {}),
      reason: 'manual',
      queueTime: at(id),
      startTime: at(id),
      finishTime: at(id + 1),
      validationResults: [],
      project: { id: fakeGuid(`project/${project}`), name: project },
    };
  };

  /** The project's wikis, by name in lower case: none until a page is written (`writeWikiPage`). */
  const wikis = new Map<string, FakeWikiHeld>();
  /** A person writes a page of a wiki of the project, made if it is not there. A code wiki is published from `mappedPath` of a repo. */
  const writeWikiPage = (wiki: { name: string; type: 'projectWiki' | 'codeWiki'; mappedPath?: string }, path: string, content: string) => {
    const held = wikis.get(wiki.name.toLowerCase()) ?? { name: wiki.name, type: wiki.type, mappedPath: wiki.mappedPath ?? '/', pages: new Map<string, string>() };
    wikis.set(wiki.name.toLowerCase(), held);
    held.pages.set(`/${path.split('/').filter(Boolean).join('/')}`, content);
  };
  /**
   * The file a page is kept in, as wiki search gives its path (seen live on 12 December 2026,
   * story 994): under the wiki's mapped folder, `.md` after its name, a dash for each space; a
   * dash of its name is written `%2D` (as Azure DevOps documents it, not yet seen live).
   */
  const wikiFileOf = (wiki: FakeWikiHeld, page: string) =>
    `${wiki.mappedPath === '/' ? '' : wiki.mappedPath.replace(/\/+$/, '')}${page
      .split('/')
      .map((part) => part.replace(/-/g, '%2D').replace(/ /g, '-'))
      .join('/')}.md`;
  /** A wiki as `GET wiki/wikis` gives it. */
  const rawWiki = (wiki: FakeWikiHeld) => ({ id: fakeGuid(`wiki/${wiki.name}`), name: wiki.name, type: wiki.type, mappedPath: wiki.mappedPath, projectId: fakeGuid(`project/${project}`), versions: [{ version: wiki.type === 'projectWiki' ? 'wikiMaster' : 'main' }] });
  /**
   * A wiki's page, as `GET wiki/wikis/{wiki}/pages?path=…&recursionLevel=oneLevel&includeContent=true`
   * gives it (seen live on 12 December 2026, story 994): its path, its Markdown, and each page one
   * level under it by its path. The root is no page of its own: it has no content, and no ID.
   */
  const answerWikiPages = (wikiName: string, url: URL) => {
    const wiki = wikis.get(wikiName.toLowerCase());
    if (!wiki) {
      return json({ message: 'Could not find a Wiki with the provided Wiki Id.', typeKey: 'WikiNotFoundException' }, 404);
    }
    const path = `/${(url.searchParams.get('path') ?? '/').split('/').filter(Boolean).join('/')}`;
    const content = path === '/' ? '' : wiki.pages.get(path);
    if (content === undefined) {
      return json({ message: `Wiki page \u2018${path}\u2019 could not be found. Ensure that the path of the page is correct and the page exists.`, typeKey: 'WikiPageNotFoundException' }, 404);
    }
    const prefix = path === '/' ? '/' : `${path}/`;
    const under = [...wiki.pages.keys()].filter((page) => page.startsWith(prefix) && page !== path && !page.slice(prefix.length).includes('/'));
    return json({
      path,
      gitItemPath: path === '/' ? '/' : wikiFileOf(wiki, path),
      ...(url.searchParams.get('includeContent') === 'true' ? { content } : {}),
      isParentPage: under.length > 0,
      subPages: under.map((page, order) => ({ path: page, gitItemPath: wikiFileOf(wiki, page), order, subPages: [] })),
    });
  };

  /**
   * A run's timeline, as the real service is believed to give it (seen live on 6 December 2026,
   * story 712): a Stage, a Phase under it for each job, the Job under its Phase, and each step
   * a Task under its Job, with the ID of its log and the errors recorded on it.
   */
  const timelineOf = (runId: number, jobs: FakeRunJob[]) => {
    const stage = fakeGuid(`run/${runId}/stage`);
    const records: Record<string, unknown>[] = [{ id: stage, parentId: null, type: 'Stage', name: '__default', result: jobs.some((job) => job.steps.some((step) => step.result === 'failed')) ? 'failed' : 'succeeded' }];
    let logId = 1;
    jobs.forEach((job, jobIndex) => {
      const phase = fakeGuid(`run/${runId}/phase/${jobIndex}`);
      const jobRecord = fakeGuid(`run/${runId}/job/${jobIndex}`);
      const result = job.steps.some((step) => step.result === 'failed') ? 'failed' : 'succeeded';
      records.push({ id: phase, parentId: stage, type: 'Phase', name: job.name, result }, { id: jobRecord, parentId: phase, type: 'Job', name: job.name, result });
      job.steps.forEach((step, stepIndex) => {
        records.push({
          id: fakeGuid(`run/${runId}/job/${jobIndex}/step/${stepIndex}`),
          parentId: jobRecord,
          type: 'Task',
          name: step.name,
          result: step.result,
          ...(step.log ? { log: { id: logId++ } } : {}),
          issues: (step.errors ?? []).map((message) => ({ type: 'error', category: 'General', message })),
        });
      });
    });
    return records;
  };

  /** A run's logs by ID, numbered as `timelineOf` numbers them; each line starts with a timestamp, as the real service writes it. */
  const logOf = (jobs: FakeRunJob[], logId: number) => {
    const logs = jobs.flatMap((job) => job.steps.filter((step) => step.log).map((step) => step.log!));
    const lines = logs[logId - 1];
    return lines ? lines.map((line, index) => `2026-12-06T10:00:${String(index % 60).padStart(2, '0')}.0000000Z ${line}`) : null;
  };
  const itemUrl = (id: number) => `${organizationUrl}/_apis/wit/workItems/${id}`;
  /** A work item's links, as `$expand=relations` gives them: to its parent, to each child, and its other links. */
  const relations = (item: FakeWorkItem) => [
    ...(item.parent !== null ? [{ rel: PARENT_LINK, url: itemUrl(item.parent), attributes: { name: 'Parent' } }] : []),
    ...[...items.values()].filter((child) => child.parent === item.id).map((child) => ({ rel: CHILD_LINK, url: itemUrl(child.id), attributes: { name: 'Child' } })),
    ...(item.links ?? []).map((link) => ({ rel: link.rel, url: itemUrl(link.id), attributes: { name: link.name } })),
    ...(item.pullRequests ?? []).map((id) => ({ rel: 'ArtifactLink', url: pullRequestArtifact(id), attributes: { name: 'Pull Request' } })),
  ];
  const raw = (item: FakeWorkItem, expand = false) => ({
    id: item.id,
    rev: item.rev,
    url: itemUrl(item.id),
    ...(item.markdown || item.criteriaMarkdown ? { multilineFieldsFormat: { ...(item.markdown ? { 'System.Description': 'markdown' } : {}), ...(item.criteriaMarkdown ? { [ACCEPTANCE_CRITERIA]: 'markdown' } : {}) } } : {}),
    ...(expand ? { relations: relations(item) } : {}),
    fields: {
      'System.TeamProject': project,
      'System.Title': item.title,
      'System.WorkItemType': item.type,
      'System.State': item.state,
      'System.Tags': item.tags,
      'System.Description': item.description,
      'System.ChangedDate': item.changedDate,
      ...item.fields,
      ...(item.reproSteps ? { 'Microsoft.VSTS.TCM.ReproSteps': item.reproSteps } : {}),
      ...(item.systemInfo ? { 'Microsoft.VSTS.TCM.SystemInfo': item.systemInfo } : {}),
      ...(item.severity ? { 'Microsoft.VSTS.Common.Severity': item.severity } : {}),
      ...(item.priority !== null ? { 'Microsoft.VSTS.Common.Priority': item.priority } : {}),
      ...(item.assignedTo ? { 'System.AssignedTo': identityRef(item.assignedTo) } : {}),
    },
  });

  /**
   * Whoever a sign-in name written into Assigned To is: someone a work item is already assigned
   * to, with the identity and display name they have there, as the service finds a person in its
   * directory; anyone else is a person made from the name. The real service refuses a name its
   * directory does not have, which the fake, having no directory, does not.
   */
  const personNamed = (uniqueName: string): FakeIdentity =>
    [...items.values()].map((each) => each.assignedTo).find((known) => known?.uniqueName.toLowerCase() === uniqueName.toLowerCase()) ?? fakePerson(uniqueName);

  /** A person assigns a work item to someone. */
  const assign = (id: number, person: FakeIdentity): FakeWorkItem => {
    const item = items.get(id);
    if (!item) {
      throw new Error(`The fake Azure DevOps has no work item ${id}`);
    }
    item.assignedTo = person;
    return item;
  };

  /** Changes a work item's tags the way an edit in Azure DevOps does: a new revision and an update record. */
  const setTags = (id: number, tags: string, by: string | FakeIdentity = FAKE_OWNER): FakeWorkItem => change(id, { tags }, by);

  /**
   * Changes a work item the way an edit in Azure DevOps does, by a person or by the factory: a
   * new revision, and an update that names who made it, when, and each field it changed.
   */
  const change = (
    id: number,
    to: { tags?: string; description?: string; markdown?: boolean; criteria?: string; criteriaMarkdown?: boolean; state?: string; assignedTo?: FakeIdentity | null },
    by: string | FakeIdentity = FAKE_OWNER,
  ): FakeWorkItem => {
    const item = items.get(id);
    if (!item) {
      throw new Error(`The fake Azure DevOps has no work item ${id}`);
    }
    const at = new Date().toISOString();
    const fields: Record<string, { oldValue?: unknown; newValue?: unknown }> = { 'System.ChangedDate': { oldValue: item.changedDate, newValue: at } };
    if (to.description !== undefined && to.description !== item.description) {
      fields['System.Description'] = { oldValue: item.description, newValue: to.description };
      item.description = to.description;
    }
    const criteria = item.fields?.[ACCEPTANCE_CRITERIA];
    if (to.criteria !== undefined && to.criteria !== criteria) {
      fields[ACCEPTANCE_CRITERIA] = { ...(criteria !== undefined ? { oldValue: criteria } : {}), newValue: to.criteria };
      item.fields = { ...item.fields, [ACCEPTANCE_CRITERIA]: to.criteria };
    }
    item.criteriaMarkdown = to.criteriaMarkdown ?? item.criteriaMarkdown;
    if (to.state !== undefined && to.state !== item.state) {
      fields['System.State'] = { oldValue: item.state, newValue: to.state };
      item.state = to.state;
    }
    if (to.assignedTo !== undefined && to.assignedTo?.id !== item.assignedTo?.id) {
      fields['System.AssignedTo'] = { ...(item.assignedTo ? { oldValue: identityRef(item.assignedTo) } : {}), ...(to.assignedTo ? { newValue: identityRef(to.assignedTo) } : {}) };
      item.assignedTo = to.assignedTo;
    }
    item.markdown = to.markdown ?? item.markdown;
    const tags = to.tags ?? item.tags;
    item.updates.push({ by: typeof by === 'string' ? fakePerson(by) : by, oldTags: item.tags, newTags: tags, at, fields, text: textOf(item) });
    item.tags = tags;
    item.rev += 1;
    item.changedDate = at;
    return item;
  };

  /** A person edits a plan's Description in the web page, which keeps it as Markdown. */
  const editPlan = (id: number, markdown: string, by: string | FakeIdentity = FAKE_OWNER): FakeWorkItem => change(id, { description: markdown }, by);

  /** A person edits a story's Description, its Acceptance Criteria, or both, in the web page: one change, each as the HTML its editor stores. */
  const editStory = (id: number, text: { description?: string; acceptanceCriteria?: string }, by: string | FakeIdentity = FAKE_OWNER): FakeWorkItem =>
    change(id, { ...(text.description !== undefined ? { description: text.description } : {}), ...(text.acceptanceCriteria !== undefined ? { criteria: text.acceptanceCriteria } : {}) }, by);

  /** A person moves a work item to a state, such as a Plan to Approved. */
  const moveTo = (id: number, state: string, by: string | FakeIdentity = FAKE_OWNER): FakeWorkItem => change(id, { state }, by);

  /** A person writes a comment on a work item, a plan's included. */
  const addPersonComment = (id: number, author: string, text: string): void => {
    const item = items.get(id);
    if (!item) {
      throw new Error(`The fake Azure DevOps has no work item ${id}`);
    }
    item.comments.push(text);
    item.commentAuthors[item.comments.length - 1] = author;
    item.commentDates[item.comments.length - 1] = new Date().toISOString();
  };

  /**
   * A person links one work item to another, with a link of the type by its reference name and
   * the name it shows: Related by default. Azure DevOps keeps the link's reverse on the other
   * end; the factory reads only the work item it starts from, so the fake keeps one end.
   */
  const link = (from: number, to: number, type: { rel: string; name: string } = { rel: 'System.LinkTypes.Related', name: 'Related' }): void => {
    const item = items.get(from);
    if (!item || !items.has(to)) {
      throw new Error(`The fake Azure DevOps has no work item ${item ? to : from}`);
    }
    item.links = [...(item.links ?? []), { ...type, id: to }];
  };

  /** The children a work item has of the type, oldest first. */
  const childrenOf = (id: number, type?: string): FakeWorkItem[] => [...items.values()].filter((child) => child.parent === id && (type === undefined || child.type === type)).sort((a, b) => a.id - b.id);

  const addWorkItem = (fields: NewFakeWorkItem = {}): FakeWorkItem => {
    const id = fields.id ?? nextId;
    nextId = Math.max(nextId, id) + 1;
    const title = fields.title ?? `Work item ${id}`;
    const repo = fields.repo ?? repos[0]!;
    const item: FakeWorkItem = {
      id,
      rev: 1,
      title,
      tags: '',
      type: fields.type ?? 'User Story',
      description: fields.description ?? `<div>${title}.</div><div>Repo: <a href="${organizationUrl}/${encodeURIComponent(project)}/_git/${encodeURIComponent(repo)}">${repo}</a></div>`,
      reproSteps: fields.reproSteps ?? '',
      systemInfo: fields.systemInfo ?? '',
      severity: fields.severity ?? '',
      priority: fields.priority ?? null,
      state: fields.state ?? 'New',
      parent: fields.parent ?? null,
      ...(fields.fields ? { fields: { ...fields.fields } } : {}),
      markdown: false,
      assignedTo: null,
      comments: [],
      commentAuthors: [],
      commentDates: [],
      updates: [],
      changedDate: new Date().toISOString(),
    };
    items.set(id, item);
    // Creating the work item is its first change, made by whoever tagged it.
    item.tags = fields.tags ?? '';
    item.updates.push({ by: fakePerson(fields.taggedBy ?? FAKE_OWNER), oldTags: '', newTags: item.tags, at: item.changedDate, fields: { 'System.State': { newValue: 'New' }, 'System.Title': { newValue: title }, 'System.ChangedDate': { newValue: item.changedDate } }, text: textOf(item) });
    return item;
  };

  /**
   * Creates a work item as the factory does, from the operations of a JSON patch: its fields, a
   * Description kept as Markdown when the patch says so, and its parent link. It starts in its
   * type's first state. A type the project's process does not have is refused.
   */
  const createFromPatch = (type: string, operations: { op: string; path: string; value: unknown }[], by: FakeIdentity): Response => {
    if (!workItemTypes.includes(type)) {
      return json({ message: `VS402323: Work item type ${type} does not exist in project ${project} or you do not have permission to access it.` }, 400);
    }
    const field = (name: string) => operations.find((operation) => operation.path === `/fields/${name}`)?.value;
    const parentLink = operations.find((operation) => operation.path === '/relations/-')?.value as { rel?: string; url?: string } | undefined;
    const parent = parentLink?.rel === PARENT_LINK ? Number(/\/(\d+)$/.exec(parentLink.url ?? '')?.[1]) : null;
    const id = nextId;
    nextId += 1;
    const at = new Date().toISOString();
    const markdown = operations.some((operation) => operation.path === '/multilineFieldsFormat/System.Description' && String(operation.value).toLowerCase() === 'markdown');
    const description = String(field('System.Description') ?? '');
    // Assigned To is given as a sign-in name, as on a change; left out or empty, nobody.
    const owner = field('System.AssignedTo');
    const item: FakeWorkItem = {
      id,
      rev: 1,
      title: String(field('System.Title') ?? ''),
      tags: String(field('System.Tags') ?? ''),
      type,
      description: markdown ? sanitiseMarkdown(description) : description,
      reproSteps: '',
      systemInfo: '',
      severity: '',
      priority: null,
      state: FIRST_STATES[type] ?? 'New',
      parent: parent !== null && Number.isFinite(parent) ? parent : null,
      markdown,
      assignedTo: owner !== undefined && String(owner) !== '' ? personNamed(String(owner)) : null,
      comments: [],
      commentAuthors: [],
      commentDates: [],
      updates: [],
      changedDate: at,
    };
    item.updates.push({
      by,
      oldTags: '',
      newTags: item.tags,
      at,
      fields: { 'System.State': { newValue: item.state }, 'System.Title': { newValue: item.title }, 'System.Description': { newValue: item.description }, ...(item.assignedTo ? { 'System.AssignedTo': { newValue: identityRef(item.assignedTo) } } : {}), 'System.ChangedDate': { newValue: at } },
      text: textOf(item),
    });
    items.set(id, item);
    return json(raw(item));
  };

  /** Deletes a work item, as a person does in Azure DevOps. Reading it afterwards answers 404. */
  const removeWorkItem = (id: number): void => {
    if (!items.delete(id)) {
      throw new Error(`The fake Azure DevOps has no work item ${id}`);
    }
  };

  const pullRequests = new Map<number, FakePullRequest>();
  let nextPullRequestId = 7;
  let nextThreadId = 1;
  /** How many of the next pull requests are created without the links to work items asked for, as Azure DevOps once did (pull request 224 in Contoso Web). */
  let linksToDrop = 0;
  /** Whether a Pull Request link written to a work item is refused. */
  let linksRefused = false;
  const projectId = fakeGuid(`project/${project}`);
  const repoId = (name: string) => fakeGuid(`repo/${project}/${repos.find((repo) => repo.toLowerCase() === name.toLowerCase()) ?? name}`);
  /** The address a work item's Pull Request link names a pull request by. */
  const pullRequestArtifact = (id: number) => `vstfs:///Git/PullRequestId/${projectId}%2F${repoId(pullRequests.get(id)?.repo ?? repos[0]!)}%2F${id}`;

  /** Azure DevOps creates the next `count` pull requests without their links to work items. */
  const dropPullRequestLinks = (count = 1): void => {
    linksToDrop = count;
  };
  /** Azure DevOps refuses (or stops refusing) a Pull Request link written to a work item. */
  const refusePullRequestLinks = (refused = true): void => {
    linksRefused = refused;
  };
  /** The pull requests a work item has a Pull Request link to, by number, as its Development section shows them. */
  const pullRequestsLinkedTo = (id: number): number[] => [...(items.get(id)?.pullRequests ?? [])];

  /** An open pull request, as if a stage had opened it earlier. Branch names are given without `refs/heads/`. */
  const addPullRequest = (fields: { repo?: string; sourceBranch: string; targetBranch?: string; title?: string }): FakePullRequest => {
    const opened: FakePullRequest = {
      id: nextPullRequestId,
      repo: fields.repo ?? repos[0]!,
      sourceRefName: `refs/heads/${fields.sourceBranch}`,
      targetRefName: `refs/heads/${fields.targetBranch ?? 'main'}`,
      title: fields.title ?? `Pull request ${nextPullRequestId}`,
      description: '',
      isDraft: true,
      status: 'active',
      labels: [],
      reviewers: [],
      threads: [],
      mergeStatus: 'queued',
      lastMergeSourceCommit: null,
      conflicts: [],
      lastMergeTargetCommit: null,
      lastMergeCommit: null,
    };
    nextPullRequestId += 1;
    pullRequests.set(opened.id, opened);
    return opened;
  };

  const requirePullRequest = (pullRequestId: number): FakePullRequest => {
    const pullRequest = pullRequests.get(pullRequestId);
    if (!pullRequest) {
      throw new Error(`The fake Azure DevOps has no pull request ${pullRequestId}`);
    }
    return pullRequest;
  };

  /**
   * A reviewer casts a vote on a pull request, as in Azure DevOps: -5 is "Waiting for author",
   * 10 approves, 0 takes the vote back. Someone who was not a reviewer becomes one by voting.
   */
  const vote = (pullRequestId: number, reviewer: { id: string; displayName?: string; uniqueName?: string; isContainer?: boolean }, value: number): FakeReviewer => {
    const pullRequest = requirePullRequest(pullRequestId);
    let known = pullRequest.reviewers.find((entry) => entry.id === reviewer.id);
    if (!known) {
      known = { id: reviewer.id, displayName: reviewer.displayName ?? reviewer.id, uniqueName: reviewer.uniqueName ?? FAKE_OWNER, vote: 0, ...(reviewer.isContainer ? { isContainer: true } : {}) };
      pullRequest.reviewers.push(known);
    }
    known.vote = value;
    return known;
  };

  /** A person completes (merges) or abandons a pull request. It is then no longer found as open. */
  const finishPullRequest = (pullRequestId: number, status: 'completed' | 'abandoned'): FakePullRequest => {
    const pullRequest = requirePullRequest(pullRequestId);
    pullRequest.status = status;
    return pullRequest;
  };

  /**
   * The service works out the merge of a pull request: it conflicts in `conflicts`, or, with
   * none given, merges. `sourceCommit` is the head of its branch at the time.
   */
  const setMerge = (pullRequestId: number, merge: { conflicts?: string[]; sourceCommit?: string; status?: string }): FakePullRequest => {
    const pullRequest = requirePullRequest(pullRequestId);
    const conflicts = merge.conflicts ?? [];
    delete pullRequest.pushedHead;
    pullRequest.mergeStatus = merge.status ?? (conflicts.length > 0 ? 'conflicts' : 'succeeded');
    pullRequest.conflicts = [...conflicts];
    pullRequest.lastMergeSourceCommit = merge.sourceCommit ?? pullRequest.lastMergeSourceCommit ?? 'source-1';
    pullRequest.lastMergeTargetCommit = branchHeads.get(branchKey(pullRequest.repo, pullRequest.targetRefName)) ?? pullRequest.lastMergeTargetCommit;
    if (pullRequest.mergeStatus === 'succeeded') {
      pullRequest.lastMergeCommit = `merge-${pullRequest.lastMergeSourceCommit}`;
    }
    return pullRequest;
  };

  /** The heads of branches, by repo and full ref name, as the refs list gives them; a branch not here is one the repo does not have. A tag is here too, under `refs/tags/`. */
  const branchHeads = new Map<string, string>();
  const branchKey = (repo: string, ref: string) => `${repo.toLowerCase()}\n${ref}`;

  /** Each commit a test pushed with `commitFiles`, by its ID: the repo it is in and its files, text by path from the root. */
  const commits = new Map<string, { repo: string; files: Record<string, string> }>();
  let commitCount = 0;
  /**
   * A person pushes a commit to `branch` of a repo, holding exactly these files, text by path
   * from the root; the repo is made if the project does not have it. Returns the commit's ID.
   */
  const commitFiles = (repo: string, branch: string, files: Record<string, string>): string => {
    if (!repos.some((name) => name.toLowerCase() === repo.toLowerCase())) {
      repos.push(repo);
    }
    const commit = createHash('sha1').update(`${project}/${repo}/${(commitCount += 1)}`).digest('hex');
    commits.set(commit, { repo, files: Object.fromEntries(Object.entries(files).map(([path, text]) => [`/${path.split('/').filter(Boolean).join('/')}`, text])) });
    branchHeads.set(branchKey(repo, `refs/heads/${branch}`), commit);
    return commit;
  };
  /** A person tags a commit, with a lightweight tag. */
  const tagCommit = (repo: string, tag: string, commit: string) => void branchHeads.set(branchKey(repo, `refs/tags/${tag}`), commit);
  /** The repos the readers (`addReader`) are given no membership that lets them read, by name in lower case. */
  const hiddenFromReaders = new Set<string>();
  /**
   * The readers are given no membership that lets them read this repo, as when the reader account
   * is in the Readers group of a project but denied the repo. Believed, not yet seen live: Azure
   * DevOps lists the repo to them as if it were not there, refuses it as one that is not there
   * (404), and Code Search finds nothing in it.
   */
  const hideFromReaders = (repo: string) => void hiddenFromReaders.add(repo.toLowerCase());

  /**
   * The branch a pull request targets moves to `head`, and the service does not work its merge
   * out again: the merge status stays as it was until the merge is restarted, which then finds
   * conflicts in `conflicts`, or, with none, that it merges (bug 754).
   */
  const moveTarget = (pullRequestId: number, head: string, conflicts: string[] = []): FakePullRequest => {
    const pullRequest = requirePullRequest(pullRequestId);
    branchHeads.set(branchKey(pullRequest.repo, pullRequest.targetRefName), head);
    pullRequest.onRestart = [...conflicts];
    return pullRequest;
  };

  /** A push moves a pull request's branch to `head`, and the service has not taken it into the pull request yet (bug 793). */
  const pushSource = (pullRequestId: number, head: string): FakePullRequest => {
    const pullRequest = requirePullRequest(pullRequestId);
    pullRequest.pushedHead = head;
    return pullRequest;
  };

  let restarts = 0;
  /** The merge worked out again, with the target branch at its head: at once here, where the service takes a moment and reads `queued` meanwhile. */
  const restartMerge = (pullRequest: FakePullRequest): void => {
    const conflicts = pullRequest.onRestart ?? (pullRequest.mergeStatus === 'conflicts' ? pullRequest.conflicts : []);
    delete pullRequest.onRestart;
    pullRequest.mergeStatus = conflicts.length > 0 ? 'conflicts' : 'succeeded';
    pullRequest.conflicts = [...conflicts];
    pullRequest.lastMergeTargetCommit = branchHeads.get(branchKey(pullRequest.repo, pullRequest.targetRefName)) ?? pullRequest.lastMergeTargetCommit;
    restarts += 1;
    if (conflicts.length === 0) {
      pullRequest.lastMergeCommit = `merge-restart-${restarts}`;
    }
  };

  /** A pull request as the service gives one back. */
  /**
   * A pull request as the service gives it. A list gives only the first 400 characters of each
   * description (`listed`), and the pull request read alone the whole of it (seen live on 12
   * December 2026, story 994).
   */
  const rawPullRequest = (entry: FakePullRequest, listed = false) => ({
    pullRequestId: entry.id,
    title: entry.title,
    description: listed ? entry.description.slice(0, 400) : entry.description,
    createdBy: { displayName: entry.author ?? 'Sigil Factory' },
    creationDate: entry.createdAt ?? new Date(Date.UTC(2026, 11, 6, 9, entry.id)).toISOString(),
    ...(entry.closedAt ? { closedDate: entry.closedAt } : {}),
    sourceRefName: entry.sourceRefName,
    targetRefName: entry.targetRefName,
    isDraft: entry.isDraft,
    status: entry.status,
    reviewers: entry.reviewers.map((reviewer) => ({ ...reviewer })),
    mergeStatus: entry.mergeStatus,
    ...(entry.lastMergeSourceCommit ? { lastMergeSourceCommit: { commitId: entry.lastMergeSourceCommit } } : {}),
    ...(entry.lastMergeTargetCommit ? { lastMergeTargetCommit: { commitId: entry.lastMergeTargetCommit } } : {}),
    ...(entry.lastMergeCommit ? { lastMergeCommit: { commitId: entry.lastMergeCommit } } : {}),
    repository: { id: repoId(entry.repo), name: entry.repo, project: { id: projectId, name: project } },
  });

  /** A pull request's conflicts list, as the service is believed to give it: each file by a path that starts with a slash, while it conflicts. */
  const rawConflicts = (entry: FakePullRequest) => {
    const listed = entry.mergeStatus === 'conflicts' ? entry.conflicts : [];
    return { count: listed.length, value: listed.map((path, index) => ({ conflictId: index + 1, conflictType: 'editEdit', conflictPath: `/${path}`, resolutionStatus: 'unresolved' })) };
  };

  /** A person opens a pull request in a repo of the project, and people write threads on it, each comment after the first answering the one before. */
  const publishPullRequest = (
    repo: string,
    pull: { title: string; description: string; status: 'active' | 'completed' | 'abandoned'; author: string; source: string; target?: string; threads?: { status: string; filePath?: string; line?: number; comments: { author: string; text: string }[] }[] },
  ): FakePullRequest => {
    const opened = addPullRequest({ repo, sourceBranch: pull.source, ...(pull.target ? { targetBranch: pull.target } : {}), title: pull.title });
    Object.assign(opened, { description: pull.description, isDraft: false, status: pull.status, author: pull.author, ...(pull.status === 'active' ? {} : { closedAt: new Date(Date.UTC(2026, 11, 6, 9, opened.id + 30)).toISOString() }) });
    for (const written of pull.threads ?? []) {
      const [first, ...rest] = written.comments;
      const thread = addThread(opened.id, { content: first!.text, author: first!.author, status: written.status, ...(written.filePath ? { filePath: written.filePath } : {}), ...(written.line ? { line: written.line } : {}) });
      rest.forEach((comment, index) => thread.comments.push({ id: index + 2, parentCommentId: index + 1, author: comment.author, content: comment.text }));
    }
    return opened;
  };

  /** A comment thread on a pull request, as a reviewer starts one: active, with one comment. */
  const addThread = (pullRequestId: number, fields: { content: string; author?: string; filePath?: string; line?: number; status?: string }): FakeThread => {
    const pullRequest = pullRequests.get(pullRequestId);
    if (!pullRequest) {
      throw new Error(`The fake Azure DevOps has no pull request ${pullRequestId}`);
    }
    const thread: FakeThread = {
      id: nextThreadId,
      status: fields.status ?? 'active',
      ...(fields.filePath ? { filePath: fields.filePath } : {}),
      ...(fields.line ? { line: fields.line } : {}),
      comments: [{ id: 1, parentCommentId: 0, author: fields.author ?? 'A reviewer', content: fields.content }],
    };
    nextThreadId += 1;
    pullRequest.threads.push(thread);
    return thread;
  };

  /** The name of a status a request carries, as a number or as a name; null for one the service does not have. */
  const statusName = (status: unknown): string | null => {
    const name = typeof status === 'number' ? THREAD_STATUSES[status] : THREAD_STATUSES.find((known) => known.toLowerCase() === String(status).toLowerCase());
    return name && name !== 'unknown' ? name : null;
  };
  const rawThread = (thread: FakeThread) => ({
    id: thread.id,
    status: thread.status,
    isDeleted: false,
    threadContext: thread.filePath ? { filePath: `/${thread.filePath}`, ...(thread.line ? { rightFileStart: { line: thread.line, offset: 1 }, rightFileEnd: { line: thread.line, offset: 1 } } : {}) } : null,
    comments: thread.comments.map((comment) => ({ id: comment.id, parentCommentId: comment.parentCommentId, content: comment.content, commentType: 'text', isDeleted: false, author: { displayName: comment.author } })),
  });

  /** Answers a call about pull requests, or returns null for a route that is not one. */
  const answerPullRequests = (route: string, method: string, url: URL, sent: PullRequestBody | undefined): Response | null => {
    const body = sent ?? {};
    const match = new RegExp(`^${project}/_apis/git/repositories/([^/]+)/pullrequests(?:/(\\d+)(/reviewers/[^/]+|/labels|/conflicts|/workitems|/threads(?:/(\\d+)(/comments)?)?)?)?$`, 'i').exec(route);
    if (!match) {
      return null;
    }
    const [, repo, id, under = '', threadId, comments] = match;
    if (!id) {
      if (method === 'POST') {
        const opened = addPullRequest({ repo, sourceBranch: String(body.sourceRefName).replace('refs/heads/', ''), targetBranch: String(body.targetRefName).replace('refs/heads/', ''), title: body.title });
        opened.description = body.description ?? '';
        opened.isDraft = body.isDraft === true;
        if (linksToDrop > 0) {
          linksToDrop -= 1;
        } else {
          for (const ref of body.workItemRefs ?? []) {
            const item = items.get(Number(ref.id));
            if (item && !(item.pullRequests ?? []).includes(opened.id)) {
              item.pullRequests = [...(item.pullRequests ?? []), opened.id];
            }
          }
        }
        return json(rawPullRequest(opened));
      }
      const source = url.searchParams.get('searchCriteria.sourceRefName');
      // Without a status the service lists the active ones; `all` lists every one. A title is found as words in it, any case (seen live, story 994). Newest first.
      const wanted = (url.searchParams.get('searchCriteria.status') ?? 'active').toLowerCase();
      const title = url.searchParams.get('searchCriteria.title') ?? null;
      const found = [...pullRequests.values()]
        .filter((entry) => entry.repo.toLowerCase() === repo!.toLowerCase() && (!source || entry.sourceRefName === source) && (wanted === 'all' || entry.status === wanted) && (title === null || titleHasAnyWord(entry.title, title)))
        .sort((a, b) => b.id - a.id)
        .slice(0, Number(url.searchParams.get('$top') ?? 1000));
      return json({ value: found.map((entry) => rawPullRequest(entry, true)) });
    }
    const pullRequest = pullRequests.get(Number(id));
    if (!pullRequest) {
      return json({ message: `TF401180: The requested pull request was not found.` }, 404);
    }
    if (!under) {
      // The pull request itself: read by its number whatever its status, or completed or abandoned by a change of status.
      if (method === 'PATCH') {
        // Its description written again, alone, as the factory does to the Feature's pull request (not checked live).
        if (body.status === undefined && typeof body.description === 'string') {
          pullRequest.description = body.description;
          return json(rawPullRequest(pullRequest));
        }
        // The merge restarted with `mergeStatus: queued` alone, as the factory does before a fix decides and when a target branch moved.
        if (body.status === undefined && String(body.mergeStatus ?? '').toLowerCase() === 'queued') {
          restartMerge(pullRequest);
          return json(rawPullRequest(pullRequest));
        }
        // Published with `isDraft: false` alone, as the factory does before it completes a draft.
        if (body.status === undefined && typeof body.isDraft === 'boolean') {
          pullRequest.isDraft = body.isDraft;
          return json(rawPullRequest(pullRequest));
        }
        const status = String(body.status ?? '').toLowerCase();
        if (status !== 'active' && status !== 'completed' && status !== 'abandoned') {
          return json({ message: 'The status is not valid.' }, 400);
        }
        // As the service does (not checked live): a draft is published before it can be completed.
        if (status === 'completed' && pullRequest.isDraft) {
          return json({ message: `TF401181: Pull request ${pullRequest.id} is a draft, and a draft cannot be completed.` }, 400);
        }
        // As the service was seen to (bug 793): a completion at a commit other than the one its branch was last merged at is refused
        // with either credential; one sent before a push is taken in was answered active and never done as the app (refused with a token).
        const completedAt = typeof body.lastMergeSourceCommit?.commitId === 'string' ? body.lastMergeSourceCommit.commitId : null;
        if (status === 'completed' && completedAt !== null && pullRequest.lastMergeSourceCommit !== null && completedAt !== pullRequest.lastMergeSourceCommit) {
          return json({ message: 'TF401192: The source branch has been modified since the last merge attempt.' }, 409);
        }
        if (status === 'completed' && pullRequest.pushedHead !== undefined) {
          return json(rawPullRequest(pullRequest));
        }
        pullRequest.status = status;
        // Completed at once, with what it was asked with kept. No linked work item is moved, whatever the options say: what the
        // service does with `transitionWorkItems` on is not modelled, since the factory always sends it off.
        if (status === 'completed' && (body.completionOptions || body.lastMergeSourceCommit)) {
          pullRequest.completion = { sourceCommit: typeof body.lastMergeSourceCommit?.commitId === 'string' ? body.lastMergeSourceCommit.commitId : null, options: { ...body.completionOptions } };
        }
      }
      return json(rawPullRequest(pullRequest));
    }
    if (under.startsWith('/reviewers/')) {
      // Adding a reviewer, as the factory does for the work item's owner. A vote is cast with `vote`.
      const reviewerId = decodeURIComponent(under.slice('/reviewers/'.length));
      return json(vote(pullRequest.id, { id: reviewerId }, typeof body.vote === 'number' ? body.vote : 0));
    }
    if (under === '/conflicts' && method === 'GET') {
      return json(rawConflicts(pullRequest));
    }
    if (under === '/workitems' && method === 'GET') {
      // The work items with a Pull Request link to it, each as a reference whose ID is a string.
      const linked = [...items.values()].filter((item) => (item.pullRequests ?? []).includes(pullRequest.id));
      return json({ count: linked.length, value: linked.map((item) => ({ id: String(item.id), url: itemUrl(item.id) })) });
    }
    if (under === '/labels') {
      if (method === 'POST') {
        const name = body.name;
        if (typeof name !== 'string' || name.trim().length === 0) {
          return json({ message: 'The label has no name.' }, 400);
        }
        // Adding a label the pull request already has changes nothing.
        if (!pullRequest.labels.some((label) => label.toLowerCase() === name.toLowerCase())) {
          pullRequest.labels.push(name);
        }
        return json({ id: `label-${pullRequest.labels.length}`, name, active: true });
      }
      return json({ count: pullRequest.labels.length, value: pullRequest.labels.map((name, index) => ({ id: `label-${index + 1}`, name, active: true })) });
    }
    if (!threadId) {
      if (method === 'POST') {
        const status = statusName(body.status ?? 1);
        const first = body.comments?.[0];
        if (!status || typeof first?.content !== 'string') {
          return json({ message: 'The thread is not valid.' }, 400);
        }
        const context = body.threadContext;
        const thread = addThread(pullRequest.id, { content: first.content, author: 'Sigil Factory', filePath: context?.filePath?.replace(/^\/+/, ''), line: context?.rightFileStart?.line, status });
        return json(rawThread(thread));
      }
      return json({ value: pullRequest.threads.map(rawThread) });
    }
    const thread = pullRequest.threads.find((entry) => entry.id === Number(threadId));
    if (!thread) {
      return json({ message: `The thread ${threadId} was not found on pull request ${pullRequest.id}.` }, 404);
    }
    if (comments && method === 'POST') {
      // A reply names the comment it answers, which has to be one of the thread's.
      if (typeof body.content !== 'string' || !thread.comments.some((comment) => comment.id === body.parentCommentId)) {
        return json({ message: 'The comment is not valid: it has no text, or its parent is not a comment of this thread.' }, 400);
      }
      const comment: FakeThreadComment = { id: thread.comments.length + 1, parentCommentId: body.parentCommentId ?? 0, author: 'Sigil Factory', content: body.content };
      thread.comments.push(comment);
      return json({ id: comment.id, parentCommentId: comment.parentCommentId, content: comment.content, commentType: 'text' });
    }
    if (!comments && method === 'PATCH') {
      const status = statusName(body.status);
      if (!status) {
        return json({ message: 'The status is not valid.' }, 400);
      }
      thread.status = status;
      return json(rawThread(thread));
    }
    return null;
  };

  /**
   * The calls of the reader credential's check (`ado/access.ts`), or null for another call.
   * The project's area tree, a root and one child area, `Team`, each with an ID of its own.
   * The scope probes, each a change with nothing in it of something that cannot exist: refused
   * with 400 for the change itself, with the messages the live service gave a token with every
   * scope (seen 11 December 2026), and with 401 for a reader's token, believed and not yet seen
   * live. An Entra token has no scopes, so a reader app's probes pass as any app's. And the
   * evaluation of permissions: every bit on the project's Git, area and project tokens allowed,
   * but none for a reader.
   */
  const answerAccess = (route: string, method: string, body: unknown, reader: boolean, bearer: boolean): Response | null => {
    const rootArea = `vstfs:///Classification/Node/${fakeGuid(`area/${project}`)}`;
    const teamArea = `${rootArea}:vstfs:///Classification/Node/${fakeGuid(`area/${project}/Team`)}`;
    if (route === `${project}/_apis/wit/classificationnodes/areas` && method === 'GET') {
      return json({
        id: 1,
        identifier: fakeGuid(`area/${project}`),
        name: project,
        structureType: 'area',
        hasChildren: true,
        path: `\\${project}\\Area`,
        children: [{ id: 2, identifier: fakeGuid(`area/${project}/Team`), name: 'Team', structureType: 'area', hasChildren: false, path: `\\${project}\\Area\\Team` }],
      });
    }
    const zero = '00000000-0000-0000-0000-000000000000';
    const probes: Record<string, { status: number; message: string; typeKey: string }> = {
      'PATCH _apis/wit/workitems/2147483647': { status: 400, message: 'At least one operation is required for Apply.', typeKey: 'VssPropertyValidationException' },
      [`POST _apis/git/repositories/${zero}/refs`]: { status: 400, message: 'The collection must contain at least one element.\r\nParameter name: refUpdates', typeKey: 'ArgumentException' },
      [`POST _apis/git/repositories/${zero}/pullRequests/1/threads`]: { status: 400, message: 'Value cannot be null.\r\nParameter name: comments', typeKey: 'ArgumentNullException' },
      'POST _apis/wiki/wikis': { status: 400, message: 'A team project Id or name is required in the URL or request body.\r\nParameter name: ProjectId', typeKey: 'ArgumentException' },
      [`POST ${zero}/_apis/build/builds`]: { status: 400, message: 'The guid specified for parameter projectId must not be Guid.Empty.\r\nParameter name: projectId', typeKey: 'ArgumentException' },
    };
    const probe = probes[`${method} ${route}`];
    if (probe) {
      if (reader && !bearer) {
        return json({ message: 'TF400813: The user is not authorized to access this resource.', typeKey: 'UnauthorizedRequestException' }, 401);
      }
      return json({ message: probe.message, typeKey: probe.typeKey }, probe.status);
    }
    if (route === '_apis/security/permissionevaluationbatch' && method === 'POST') {
      const projectId = fakeGuid(`project/${project}`);
      const known = new Set([
        `repoV2/${projectId}`,
        ...repos.map((name) => `repoV2/${projectId}/${fakeGuid(`repo/${project}/${name}`)}`),
        rootArea,
        teamArea,
        `$PROJECT:vstfs:///Classification/TeamProject/${projectId}`,
      ]);
      const asked = ((body as { evaluations?: { securityNamespaceId: string; token: string; permissions: number }[] } | undefined)?.evaluations ?? []).map((evaluation) => ({
        ...evaluation,
        value: !reader && known.has(evaluation.token),
      }));
      return json({ alwaysAllowAdministrators: false, evaluations: asked });
    }
    return null;
  };

  /** A repo of the project by its name, any case, as the service finds one; undefined for one it does not have. */
  const repoNamed = (name: string) => repos.find((each) => each.toLowerCase() === name.toLowerCase());
  /** A repo as `git/repositories` gives it: its ID, its name, its project and its default branch. */
  const repoAnswer = (name: string) => ({ id: fakeGuid(`repo/${project}/${name}`), name, project: { id: fakeGuid(`project/${project}`), name: project }, defaultBranch: 'refs/heads/main' });
  const repoMissing = (name: string) => json({ message: `TF401019: The Git repository with name or identifier ${name} does not exist or you do not have permissions for the operation you are attempting.`, typeKey: 'GitRepositoryNotFoundException' }, 404);

  /** The organization's search service, where Code Search and work item search answer (`searchOrganizationUrl`). */
  const searchUrl = organizationUrl.replace(/^https:\/\/dev\.azure\.com\//, 'https://almsearch.dev.azure.com/');
  /**
   * A search, as the service answers it (seen live on 11 December 2026, story 897): Code Search
   * finds each file on a repo's default branch whose text holds the words, any case, with one
   * entry under `matches.content` for each place, and its branch and commit under `versions`;
   * work item search finds each work item whose title or description holds them, with the
   * passages, the words marked `<highlighthit>`. Both give the count and an `infoCode` of 0. The
   * real service indexes a push some time after it; here it is found at once.
   */
  const answerSearch = (route: string, body: { searchText?: string; $top?: number; filters?: Record<string, string[]> }, reader: boolean) => {
    const wanted = String(body.searchText ?? '').toLowerCase();
    const top = Number(body.$top ?? 100);
    const inProject = (name: string) => !body.filters?.Project && !body.filters?.['System.TeamProject'] ? true : [...(body.filters?.Project ?? []), ...(body.filters?.['System.TeamProject'] ?? [])].includes(name);
    if (route === '_apis/search/codesearchresults') {
      const results = repos
        .filter((repo) => inProject(project) && (!body.filters?.Repository || body.filters.Repository.includes(repo)) && !(reader && hiddenFromReaders.has(repo.toLowerCase())))
        .flatMap((repo) => {
          const head = branchHeads.get(branchKey(repo, 'refs/heads/main'));
          const files = head ? (commits.get(head)?.files ?? {}) : {};
          return Object.entries(files).flatMap(([path, text]) => {
            const places = text.toLowerCase().split(wanted).length - 1;
            return places > 0
              ? [{ fileName: path.split('/').pop(), path, matches: { content: Array.from({ length: places }, () => ({ charOffset: 0, length: wanted.length, line: 0, column: 0, codeSnippet: null, type: 'content' })) }, collection: { name: 'DefaultCollection' }, project: { id: fakeGuid(`project/${project}`), name: project }, repository: { id: fakeGuid(`repo/${project}/${repo}`), name: repo, type: 'git' }, versions: [{ branchName: 'main', changeId: head }], contentId: fakeGuid(`${head}${path}`) }]
              : [];
          });
        });
      return json({ count: results.length, results: results.slice(0, top), infoCode: 0, facets: {} });
    }
    const mark = (passage: string) => passage.replace(new RegExp(wanted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), (found) => `<highlighthit>${found}</highlighthit>`);
    if (route === '_apis/search/wikisearchresults') {
      // As seen live on 12 December 2026 (story 994): each page by the path of its file, with its wiki, its project and the passages of its content that matched.
      const found = [...wikis.values()]
        .filter(() => inProject(project))
        .flatMap((wiki) =>
          [...wiki.pages]
            .filter(([, content]) => content.toLowerCase().includes(wanted))
            .map(([page, content]) => ({
              fileName: wikiFileOf(wiki, page).split('/').pop(),
              path: wikiFileOf(wiki, page),
              collection: { name: 'DefaultCollection' },
              project: { id: fakeGuid(`project/${project}`), name: project, visibility: 'Private' },
              wiki: { id: fakeGuid(`wiki/${wiki.name}`), mappedPath: wiki.mappedPath, name: wiki.name, version: wiki.type === 'projectWiki' ? 'wikiMaster' : 'main' },
              hits: [{ fieldReferenceName: 'content', highlights: content.split('\n').filter((line) => line.toLowerCase().includes(wanted)).map(mark) }],
              contentId: fakeGuid(`${wiki.name}${page}`),
            })),
        );
      return json({ count: found.length, results: found.slice(0, top), infoCode: 0, facets: {} });
    }
    const results = [...items.values()]
      .filter(() => inProject(project))
      .map((item) => ({ item, passages: [['system.title', item.title], ['system.description', item.description.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()]].filter(([, passage]) => passage!.toLowerCase().includes(wanted)) }))
      .filter((found) => found.passages.length > 0)
      .map(({ item, passages }) => ({
        project: { id: fakeGuid(`project/${project}`), name: project },
        fields: { 'system.id': String(item.id), 'system.workitemtype': item.type, 'system.title': item.title, 'system.state': item.state, 'system.rev': String(item.rev) },
        hits: passages.map(([field, passage]) => ({ fieldReferenceName: field, highlights: [mark(passage!)] })),
        url: itemUrl(item.id),
      }));
    return json({ count: results.length, results: results.slice(0, top), infoCode: 0, facets: {} });
  };

  /**
   * A repo's items at a commit, as the service answers them (seen live on 11 December 2026,
   * story 897): with `scopePath` and `recursionLevel=OneLevel`, the folder itself then what is in
   * it, each with its path, its object type and the commit; with `path` and `$format=octetStream`,
   * a file's bytes, or a folder's metadata as JSON. A path that is not there is a 404.
   */
  const answerItems = (repo: string, url: URL) => {
    const commit = url.searchParams.get('versionDescriptor.version') ?? branchHeads.get(branchKey(repo, 'refs/heads/main')) ?? '';
    const files = commits.get(commit)?.repo.toLowerCase() === repo.toLowerCase() ? commits.get(commit)!.files : null;
    const wanted = `/${(url.searchParams.get('scopePath') ?? url.searchParams.get('path') ?? '/').split('/').filter(Boolean).join('/')}`;
    if (!files) {
      return json({ message: `TF401029: Couldn't find Git commit with ID ${commit}.`, typeKey: 'GitCommitDoesNotExistException' }, 404);
    }
    const isFolder = wanted === '/' || Object.keys(files).some((path) => path.startsWith(`${wanted}/`));
    const entry = (path: string, folder: boolean) => ({ objectId: fakeGuid(`${commit}${path}`).replace(/-/g, ''), gitObjectType: folder ? 'tree' : 'blob', commitId: commit, path, ...(folder ? { isFolder: true } : {}), url: `${organizationUrl}/_apis/git/repositories/${repo}/items?path=${encodeURIComponent(path)}` });
    if (files[wanted] === undefined && !isFolder) {
      return json({ message: `TF401174: The item '${wanted.slice(1)}' could not be found in the repository '${repo}' at the version specified by '<Commit: ${commit}>' (resolved to commit '${commit}')`, typeKey: 'GitItemNotFoundException' }, 404);
    }
    if (url.searchParams.get('recursionLevel') === 'OneLevel') {
      if (!isFolder) {
        return json({ count: 1, value: [entry(wanted, false)] });
      }
      const prefix = wanted === '/' ? '/' : `${wanted}/`;
      const below = new Map<string, boolean>();
      for (const path of Object.keys(files).filter((each) => each.startsWith(prefix))) {
        const [first, ...rest] = path.slice(prefix.length).split('/');
        below.set(`${prefix}${first}`, rest.length > 0 || below.get(`${prefix}${first}`) === true);
      }
      return json({ count: below.size + 1, value: [entry(wanted, true), ...[...below].map(([path, folder]) => entry(path, folder))] });
    }
    if (isFolder) {
      return json(entry(wanted, true));
    }
    return new Response(Buffer.from(files[wanted]!, 'utf8'), { status: 200, headers: { 'content-type': 'application/octet-stream' } });
  };

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const address = String(input);
    const method = init?.method ?? 'GET';
    if (address.startsWith(`${searchUrl}/`) && method === 'POST') {
      const searcher = (init?.headers as Record<string, string> | undefined)?.authorization ?? '';
      authorizations.add(searcher);
      const searched = decodeURIComponent(new URL(address).pathname).slice(new URL(searchUrl).pathname.length + 1);
      if (searched === '_apis/search/codesearchresults' || searched === '_apis/search/workitemsearchresults' || searched === '_apis/search/wikisearchresults') {
        return answerSearch(searched, typeof init?.body === 'string' ? JSON.parse(init.body) : {}, readers.has(searcher));
      }
    }
    if (!address.startsWith(`${organizationUrl}/`)) {
      unexpected.push(`${method} ${address}`);
      return json({ message: `The fake Azure DevOps does not answer for ${address}` }, 404);
    }
    const url = new URL(address);
    const authorization = (init?.headers as Record<string, string> | undefined)?.authorization ?? '';
    authorizations.add(authorization);
    // An Entra token is the service principal's app; a personal access token is its owner's. A reader's is the reader's.
    const bearer = authorization.startsWith('Bearer ');
    const reader = readers.has(authorization);
    const caller = reader ? (bearer ? FAKE_READER_APP : fakePerson(FAKE_READER)) : bearer ? FAKE_APP : fakePerson(FAKE_SERVICE_IDENTITY);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const asked = decodeURIComponent(url.pathname).slice(new URL(organizationUrl).pathname.length + 1);
    // A work item, a batch of them and the fields are read at the organization too, as discovery reads them: the same as the project's.
    const route = /^_apis\/(wit|git)\//.test(asked) ? `${project}/${asked}` : asked;
    requested.push(`${method} ${route}`);

    // As asked, before the rewrite above: the scope probes are at the organization, of things no project has.
    const access = answerAccess(asked, method, body, reader, bearer);
    if (access) {
      return access;
    }

    if (route === '_apis/connectionData') {
      // As the real service is believed to answer: the caller's ID, its subject descriptor, and its name.
      return json({ authenticatedUser: { id: caller.id, subjectDescriptor: caller.descriptor, providerDisplayName: caller.displayName, properties: { Account: { $value: signInName(caller) } } } });
    }
    if (route === '_apis/projects') {
      // Each with its ID, which the real service gives as a GUID and which a rename does not change.
      return json({ value: [{ id: fakeGuid(`project/${project}`), name: project }] });
    }
    // What a reader may see of the repos: none it has no membership that lets it read.
    const seen = (name: string) => !(reader && hiddenFromReaders.has(name.toLowerCase()));
    if (route === `${project}/_apis/git/repositories`) {
      const visible = repos.filter(seen);
      return json({ count: visible.length, value: visible.map(repoAnswer) });
    }
    const repoRoute = new RegExp(`^${project}/_apis/git/repositories/([^/]+)(/items)?$`, 'i').exec(route);
    if (repoRoute && method === 'GET') {
      const repo = repoNamed(repoRoute[1]!);
      if (!repo || !seen(repo)) {
        return repoMissing(repoRoute[1]!);
      }
      return repoRoute[2] ? answerItems(repo, url) : json(repoAnswer(repo));
    }
    if (route === `${project}/_apis/build/builds` && method === 'GET') {
      // Newest queued first, of a pipeline, on a branch and of a result when asked. A run `addRun` was told no branch of is on none, so a review's wait finds none.
      const pipeline = url.searchParams.get('definitions');
      const branch = url.searchParams.get('branchName');
      const result = url.searchParams.get('resultFilter');
      const listed = [...runs.keys()]
        .map(rawRun)
        .filter((run) => (pipeline === null || String(run.definition.id) === pipeline) && (branch === null || run.sourceBranch === branch) && (result === null || run.result === result))
        .sort((a, b) => b.queueTime.localeCompare(a.queueTime))
        .slice(0, Number(url.searchParams.get('$top') ?? 1000));
      return json({ count: listed.length, value: listed });
    }
    const buildRoute = new RegExp(`^${project}/_apis/build/builds/(\\d+)$`).exec(route);
    if (buildRoute && method === 'GET') {
      return runs.has(Number(buildRoute[1])) ? json(rawRun(Number(buildRoute[1]))) : json({ message: `The requested build ${buildRoute[1]} could not be found.`, typeKey: 'BuildNotFoundException' }, 404);
    }
    if (route === `${project}/_apis/wiki/wikis` && method === 'GET') {
      return json({ count: wikis.size, value: [...wikis.values()].map(rawWiki) });
    }
    const pagesRoute = new RegExp(`^${project}/_apis/wiki/wikis/([^/]+)/pages$`, 'i').exec(route);
    if (pagesRoute && method === 'GET') {
      return answerWikiPages(pagesRoute[1]!, url);
    }
    const runRoute = new RegExp(`^${project}/_apis/build/builds/(\\d+)/(timeline|logs/(\\d+))$`).exec(route);
    if (runRoute && method === 'GET') {
      const jobs = runs.get(Number(runRoute[1]));
      const lines = jobs && runRoute[3] ? logOf(jobs, Number(runRoute[3])) : null;
      if (jobs && runRoute[2] === 'timeline') {
        return json({ records: timelineOf(Number(runRoute[1]), jobs) });
      }
      if (lines) {
        return json({ count: lines.length, value: lines });
      }
      return json({ message: `The requested build ${runRoute[1]} or its log could not be found.` }, 404);
    }
    const aboutPullRequests = answerPullRequests(route, method, url, body);
    if (aboutPullRequests) {
      return aboutPullRequests;
    }
    const refsRoute = new RegExp(`^${project}/_apis/git/repositories/([^/]+)/refs$`, 'i').exec(route);
    if (refsRoute && method === 'GET') {
      if (!repoNamed(refsRoute[1]!) || !seen(refsRoute[1]!)) {
        return repoMissing(refsRoute[1]!);
      }
      // As the service does: every branch whose ref name begins with `refs/` and the filter, so `heads/main` lists `main-old` too.
      const prefix = `refs/${url.searchParams.get('filter') ?? ''}`;
      const found = [...branchHeads].filter(([key]) => key.startsWith(`${refsRoute[1]!.toLowerCase()}\n${prefix}`)).map(([key, objectId]) => ({ name: key.split('\n')[1]!, objectId }));
      return json({ count: found.length, value: found });
    }
    if (route === `${project}/_apis/wit/fields` && method === 'GET') {
      // The organization's fields with their data types: Azure DevOps's own and the processes' custom ones (ado/process-shapes.ts).
      return json(fieldsAnswer());
    }
    const typeRoute = new RegExp(`^${project}/_apis/wit/workitemtypes/(.+)$`, 'i').exec(route);
    if (typeRoute && method === 'GET') {
      // A type's fields and states, for the types of the processes in ado/process-shapes.ts; any other is not there.
      const name = typeRoute[1]!;
      const found = typeAnswer(ALL_TYPES, name);
      return found ? json(found) : json({ message: `VS402323: Work item type ${name} does not exist in project ${project} or you do not have permission to access it.` }, 404);
    }
    if (route === `${project}/_apis/wit/workitemtypes` && method === 'GET') {
      return json({ count: workItemTypes.length, value: workItemTypes.map((name) => ({ name, referenceName: name === 'Plan' ? 'Custom.Plan' : `Microsoft.VSTS.WorkItemTypes.${name.replace(/ /g, '')}` })) });
    }
    if (route === `${project}/_apis/wit/wiql` && method === 'POST' && /FROM WorkItemLinks/i.test(String(body.query))) {
      // A query of links, as the factory asks it: parents carrying a tag, with a child of a type in a state.
      const query = String(body.query);
      const tag = /\[Source\]\.\[System\.Tags\] CONTAINS '((?:[^']|'')+)'/.exec(query)?.[1]?.replace(/''/g, "'").toLowerCase();
      const type = /\[Target\]\.\[System\.WorkItemType\] = '((?:[^']|'')+)'/.exec(query)?.[1]?.replace(/''/g, "'");
      const state = /\[Target\]\.\[System\.State\] = '((?:[^']|'')+)'/.exec(query)?.[1]?.replace(/''/g, "'");
      const rows = [...items.values()]
        .filter((item) => tag !== undefined && splitTags(item.tags).includes(tag))
        .flatMap((item) => {
          const children = childrenOf(item.id, type).filter((child) => child.state === state);
          return children.length === 0 ? [] : [{ rel: null, source: null, target: { id: item.id } }, ...children.map((child) => ({ rel: CHILD_LINK, source: { id: item.id }, target: { id: child.id } }))];
        });
      return json({ queryType: 'oneHop', workItemRelations: rows });
    }
    const created = new RegExp(`^${project}/_apis/wit/workitems/\\$(.+)$`, 'i').exec(route);
    if (created && method === 'POST') {
      return createFromPatch(created[1]!, body as { op: string; path: string; value: unknown }[], caller);
    }
    if (route === `${project}/_apis/wit/wiql` && method === 'POST') {
      // The query asks for items carrying any of several tags and not carrying others.
      const clauses = [...String(body.query).matchAll(/(NOT\s+)?\[System\.Tags\] CONTAINS '([^']+)'/g)];
      const wanted = clauses.filter((clause) => !clause[1]).map((clause) => clause[2]!.toLowerCase());
      const excluded = clauses.filter((clause) => clause[1]).map((clause) => clause[2]!.toLowerCase());
      const matching = [...items.values()].filter((item) => {
        const tags = splitTags(item.tags);
        return tags.some((tag) => wanted.includes(tag)) && !tags.some((tag) => excluded.includes(tag));
      });
      return json({ workItems: matching.map((item) => ({ id: item.id })) });
    }
    if (route === `${project}/_apis/wit/workitemsbatch` && method === 'POST') {
      // As the live service answers: `$expand` beside a field list is refused, and with it every field comes with the relations.
      const expand = typeof body.$expand === 'string' && body.$expand.toLowerCase() === 'relations';
      if (expand && body.fields !== undefined) {
        return json({ message: 'The expand parameter can not be used with the fields parameter.' }, 400);
      }
      const wanted = (body.ids as number[]).map((id) => items.get(id)).filter((item) => item !== undefined);
      return json({ count: wanted.length, value: wanted.map((item) => raw(item, expand)) });
    }

    const match = new RegExp(`^${project}/_apis/wit/workitems/(\\d+)(/updates|/comments|/revisions/(\\d+))?$`, 'i').exec(route);
    const item = match ? items.get(Number(match[1])) : undefined;
    if (match && !item) {
      return json({ message: `TF401232: Work item ${match[1]} does not exist, or you do not have permissions to read it.` }, 404);
    }
    if (item && match![2] === '/updates') {
      // As the live service answers: an update lists only the fields it changed, so `System.AuthorizedAs`
      // (the identity whose credential made the change, with the ID connectionData gives it) is there on
      // the first update and then only when it differs from the change before. An empty field is left out.
      let previous: FakeIdentity | null = null;
      const value = item.updates.map((update, index) => {
        const fields: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
        if (previous?.id !== update.by.id) {
          fields['System.AuthorizedAs'] = { ...(previous ? { oldValue: identityRef(previous) } : {}), newValue: identityRef(update.by) };
        }
        if (update.oldTags !== update.newTags) {
          fields['System.Tags'] = { ...(update.oldTags ? { oldValue: update.oldTags } : {}), ...(update.newTags ? { newValue: update.newTags } : {}) };
        }
        Object.assign(fields, update.fields ?? {});
        previous = update.by;
        return { id: index + 1, rev: index + 1, revisedBy: revisedBy(update.by), fields };
      });
      // A page of them, as asked for with $skip and $top.
      const skip = Number(url.searchParams.get('$skip') ?? 0);
      const page = value.slice(skip, skip + Number(url.searchParams.get('$top') ?? 200));
      return json({ count: page.length, value: page });
    }
    if (item && match![3] !== undefined && method === 'GET') {
      // A revision, as the service is taken to answer it (story 898): the work item as the change that made that revision left it,
      // its text and State, with its links; a revision it never had is not there (404).
      const rev = Number(match![3]);
      if (rev < 1 || rev > item.rev) {
        return json({ message: `The revision ${rev} of work item ${item.id} does not exist.`, typeKey: 'WitResourceNotFoundException' }, 404);
      }
      const made = item.updates.slice(0, rev);
      const then = made.filter((update) => update.text).at(-1)?.text ?? textOf(item);
      const state = made.map((update) => update.fields?.['System.State']?.newValue).filter((each) => typeof each === 'string').at(-1) ?? item.state;
      const others = Object.fromEntries(Object.entries(item.fields ?? {}).filter(([field]) => field !== ACCEPTANCE_CRITERIA));
      const asThen = { ...item, state: String(state), title: then.title, description: then.description, markdown: then.markdown, criteriaMarkdown: then.criteriaMarkdown, fields: { ...others, ...(then.criteria !== undefined ? { [ACCEPTANCE_CRITERIA]: then.criteria } : {}) } };
      return json({ ...raw(asThen, url.searchParams.get('$expand')?.toLowerCase() === 'relations'), rev });
    }
    if (item && match![2] === '/comments') {
      if (method === 'POST') {
        item.comments.push(body.text);
        item.commentDates[item.comments.length - 1] = new Date().toISOString();
        return json({ id: item.comments.length });
      }
      // Newest first, as the factory asks for them, each with the time it was posted, as the real service gives it.
      // Each as Markdown, the format the factory posts in and a person's comment here is written in; one written in the web page would be HTML.
      const dated = item.comments.map((text, index) => ({ text, format: 'markdown', createdDate: item.commentDates[index] ?? new Date().toISOString(), createdBy: { displayName: item.commentAuthors[index] ?? 'Sigil Factory' } }));
      return json({ totalCount: item.comments.length, comments: dated.reverse().slice(0, Number(url.searchParams.get('$top') ?? 200)) });
    }
    const asOf = url.searchParams.get('asOf');
    if (item && method === 'GET' && asOf !== null) {
      // As the live service answers `asOf`: the work item as the last change made at or before that time left it, its text and how it was kept.
      const wanted = Date.parse(asOf);
      const then = item.updates.filter((update) => update.text && update.at !== undefined && Date.parse(update.at) <= wanted).at(-1)?.text ?? item.updates.find((update) => update.text)?.text ?? textOf(item);
      const others = Object.fromEntries(Object.entries(item.fields ?? {}).filter(([field]) => field !== ACCEPTANCE_CRITERIA));
      return json(
        raw({ ...item, title: then.title, description: then.description, markdown: then.markdown, criteriaMarkdown: then.criteriaMarkdown, fields: { ...others, ...(then.criteria !== undefined ? { [ACCEPTANCE_CRITERIA]: then.criteria } : {}) } }),
      );
    }
    if (item) {
      if (method === 'PATCH') {
        const operations = body as { op: string; path: string; value: unknown }[];
        const test = operations.find((operation) => operation.op === 'test' && operation.path === '/rev');
        if (test && test.value !== item.rev) {
          return json({ message: 'VS403351: Test Operation for path /rev failed.' }, 412);
        }
        const value = (path: string) => operations.find((operation) => operation.path === path)?.value;
        const relation = value('/relations/-') as { rel?: string; url?: string; attributes?: { name?: string } } | undefined;
        if (relation !== undefined) {
          // Only a Pull Request link is taken here, to a pull request the fake has, and only once, as the service refuses a link it already has.
          const pullRequestId = Number(/^vstfs:\/\/\/Git\/PullRequestId\/[^%]+%2F[^%]+%2F(\d+)$/i.exec(relation.url ?? '')?.[1]);
          if (relation.rel !== 'ArtifactLink' || !pullRequests.has(pullRequestId) || relation.url !== pullRequestArtifact(pullRequestId)) {
            return json({ message: `Unexpected link ${String(relation.rel)} ${String(relation.url)}` }, 400);
          }
          if (linksRefused) {
            return json({ message: 'TF401019: The link could not be added.' }, 400);
          }
          if ((item.pullRequests ?? []).includes(pullRequestId)) {
            return json({ message: `TF201035: Relation already exists.` }, 400);
          }
          item.pullRequests = [...(item.pullRequests ?? []), pullRequestId];
          item.rev += 1;
        }
        const tags = value('/fields/System.Tags');
        const description = value('/fields/System.Description');
        const state = value('/fields/System.State');
        const format = value('/multilineFieldsFormat/System.Description');
        const criteria = value(`/fields/${ACCEPTANCE_CRITERIA}`);
        const criteriaFormat = value(`/multilineFieldsFormat/${ACCEPTANCE_CRITERIA}`);
        // Assigned To is written as a sign-in name, and as an empty value for nobody.
        const owner = value('/fields/System.AssignedTo');
        // A State the work item's type does not have is refused, and nothing of the change is made.
        if (state !== undefined && !statesTaken(item.type).includes(String(state))) {
          return json({ message: stateRefusal(String(state), item.type) }, 400);
        }
        if (tags !== undefined || description !== undefined || criteria !== undefined || state !== undefined || owner !== undefined) {
          const markdown = format !== undefined ? String(format).toLowerCase() === 'markdown' : item.markdown;
          const criteriaMarkdown = criteriaFormat !== undefined ? String(criteriaFormat).toLowerCase() === 'markdown' : item.criteriaMarkdown === true;
          change(
            item.id,
            {
              ...(tags !== undefined ? { tags: String(tags) } : {}),
              ...(description !== undefined ? { description: markdown ? sanitiseMarkdown(String(description)) : String(description) } : {}),
              ...(criteria !== undefined ? { criteria: criteriaMarkdown ? sanitiseMarkdown(String(criteria)) : String(criteria), criteriaMarkdown } : {}),
              ...(state !== undefined ? { state: String(state) } : {}),
              ...(format !== undefined ? { markdown: String(format).toLowerCase() === 'markdown' } : {}),
              ...(owner !== undefined ? { assignedTo: String(owner) === '' ? null : personNamed(String(owner)) } : {}),
            },
            caller,
          );
        }
      }
      return json(raw(item, url.searchParams.get('$expand')?.toLowerCase() === 'relations'));
    }

    // A project the organization does not have, as the service refuses one named in the address (seen live on 11 December 2026):
    // only the repo, item and ref routes discovery reads, so that any other call to another project is still unexpected.
    const elsewhere = /^([^/]+)\/_apis\/git\/repositories(?:\/[^/]+(?:\/items|\/refs)?)?$/.exec(route)?.[1];
    if (elsewhere && elsewhere.toLowerCase() !== project.toLowerCase()) {
      return json({ message: `TF200016: The following project does not exist: ${elsewhere}. Verify that the name of the project is correct and that the project exists on the specified Azure DevOps Server.`, typeKey: 'ProjectDoesNotExistWithNameException' }, 404);
    }

    unexpected.push(`${method} ${route}`);
    return json({ message: `Unexpected ${method} ${route}` }, 404);
  }) as typeof fetch;

  return { fetch: fetchImpl, organizationUrl, project, repos, commitFiles, tagCommit, workItemTypes, items, addRun, writeWikiPage, publishPullRequest, addWorkItem, link, assign, removeWorkItem, setTags, editPlan, editStory, moveTo, addPersonComment, childrenOf, pullRequests, addPullRequest, addThread, vote, finishPullRequest, setMerge, moveTarget, pushSource, dropPullRequestLinks, refusePullRequestLinks, pullRequestsLinkedTo, authorizations, unexpected, requested, addReader, hideFromReaders };
}

export type FakeAzureDevOps = ReturnType<typeof fakeAzureDevOps>;

/** A GUID made from `seed`, the same each time, as the ID of a project or a repo. */
function fakeGuid(seed: string): string {
  let hex = '';
  for (let round = 0; hex.length < 32; round += 1) {
    // FNV-1a, salted with the round, for eight hex digits at a time.
    let hash = 0x811c9dc5 ^ round;
    for (const char of seed) {
      hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0;
    }
    hex += hash.toString(16).padStart(8, '0');
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
