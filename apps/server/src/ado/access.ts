// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { AccessGateway, AccessIdentity, PermissionSearch, WritePermission, WriteScopeAnswer, WriteScopes } from '../orchestrator/ports.js';
import { AdoHttpError, type AdoClient, type AdoRequestOptions } from './client.js';
import { AdoDirectory, type AdoProject } from './directory.js';
import { whoIsCalling } from './identity.js';

/**
 * What Azure DevOps says a credential may do, for the reader credential's check: who it
 * belongs to, whether a personal access token's scopes let it write, and the write
 * permissions an identity has. Every request here reads, or is one Azure DevOps refuses
 * before it would change anything: none writes. See docs/internals.md.
 */

const API_VERSION = '7.1';

/**
 * Something that cannot exist: a work item with the largest ID there is, and a repo or a
 * project with the empty GUID. The scope probes send a change of one of them with nothing in
 * it: with the scope, Azure DevOps refuses the change itself (400); without it, the token
 * (401). None can change anything, whatever the answer.
 */
const NO_WORK_ITEM = 2_147_483_647;
const NO_ID = '00000000-0000-0000-0000-000000000000';

/** The scope probes, each a request that cannot succeed, by what a token with the scope could change. */
const PROBES: { scope: keyof WriteScopes; method: 'PATCH' | 'POST'; path: string; options: AdoRequestOptions }[] = [
  // Work Items (Read & write): an empty update of a work item that cannot exist.
  { scope: 'workItems', method: 'PATCH', path: `wit/workitems/${NO_WORK_ITEM}`, options: { body: [], contentType: 'application/json-patch+json' } },
  // Code (Read & write): no ref updates, in a repo that cannot exist.
  { scope: 'code', method: 'POST', path: `git/repositories/${NO_ID}/refs`, options: { body: [] } },
  // Pull Request Threads (Read & write): a thread with no comments, on a pull request of that repo ("Value cannot be null. comments").
  { scope: 'pullRequestThreads', method: 'POST', path: `git/repositories/${NO_ID}/pullRequests/1/threads`, options: { body: {} } },
  // Wiki (Read & write): a wiki with no project, which cannot be made ("A team project Id or name is required").
  { scope: 'wiki', method: 'POST', path: 'wiki/wikis', options: { body: {} } },
  // Build (Read & execute): a build with no definition, in the project with the empty GUID ("must not be Guid.Empty").
  { scope: 'builds', method: 'POST', path: 'build/builds', options: { project: NO_ID, body: {} } },
];

/**
 * The security namespaces whose permissions say whether an identity can write, with every
 * action that is not a read, by bit and by the name Azure DevOps shows it by, as
 * `GET _apis/securitynamespaces` gave them on 11 December 2026.
 */
export const GIT_NAMESPACE = '2e9eb7ed-3c0a-47d4-87c1-0ffdd275fd87';
export const AREA_NAMESPACE = '83e28ad4-2d72-4ceb-97b0-c7726d5502c3';
export const PROJECT_NAMESPACE = '52d39943-cb85-4d7f-8fa8-c6baac873819';
type Writes = [number, string][];
const GIT_WRITES: Writes = [
  [1, 'Administer'],
  [4, 'Contribute'],
  [8, 'Force push (rewrite history, delete branches and tags)'],
  [16, 'Create branch'],
  [32, 'Create tag'],
  [64, 'Manage notes'],
  [128, 'Bypass policies when pushing'],
  [256, 'Create repository'],
  [512, 'Delete or disable repository'],
  [1024, 'Rename repository'],
  [2048, 'Edit policies'],
  [4096, "Remove others' locks"],
  [8192, 'Manage permissions'],
  [16384, 'Contribute to pull requests'],
  [32768, 'Bypass policies when completing pull requests'],
  [131072, 'Advanced Security: manage and dismiss alerts'],
  [262144, 'Advanced Security: manage settings'],
  [524288, 'Enterprise Live Migration: manage migrations'],
  [1048576, 'Mark pull request reviewers as not applicable'],
];
/** On one repo, all but making a repository and migrations, which are the project's. */
const GIT_REPO_WRITES = GIT_WRITES.filter(([bit]) => bit !== 256 && bit !== 524288);
const AREA_WRITES: Writes = [
  [2, 'Edit this node'],
  [4, 'Create child nodes'],
  [8, 'Delete this node'],
  [32, 'Edit work items in this node'],
  [64, 'Manage test plans'],
  [128, 'Manage test suites'],
  [512, 'Edit work item comments in this node'],
];
/** All but the reads (1, 512) and "Bypass project property cache" (524288), which changes nothing. */
const PROJECT_WRITES: Writes = [
  [2, 'Edit project-level information'],
  [4, 'Delete team project'],
  [8, 'Create test runs'],
  [16, 'Administer a build'],
  [32, 'Start a build'],
  [64, 'Edit build quality'],
  [128, 'Write to build operational store'],
  [256, 'Delete test runs'],
  [2048, 'Manage test environments'],
  [4096, 'Manage test configurations'],
  [8192, 'Delete and restore work items'],
  [16384, 'Move work items out of this project'],
  [32768, 'Permanently delete work items'],
  [65536, 'Rename team project'],
  [131072, 'Manage project properties'],
  [262144, 'Manage system project properties'],
  [1048576, 'Bypass rules on work item updates'],
  [2097152, 'Suppress notifications for work item updates'],
  [4194304, 'Update project visibility'],
  [8388608, 'Change process of team project'],
  [16777216, 'Agile backlog management'],
  [33554432, 'Manage delivery plans'],
];
/**
 * The tables are a snapshot. What each namespace lists that is left out of its table on
 * purpose: the reads, and "Bypass project property cache", which changes nothing.
 */
const LEFT_OUT: Record<string, number[]> = {
  [GIT_NAMESPACE]: [2, 65536],
  [AREA_NAMESPACE]: [1, 16],
  [PROJECT_NAMESPACE]: [1, 512, 524288],
};
const TABLES: Record<string, Writes> = { [GIT_NAMESPACE]: GIT_WRITES, [AREA_NAMESPACE]: AREA_WRITES, [PROJECT_NAMESPACE]: PROJECT_WRITES };

/**
 * The actions a namespace lists (`GET _apis/securitynamespaces/{id}`) that are neither a write
 * asked about nor left out on purpose: an action Azure DevOps has added since the tables were
 * written, which the live check names so the table is updated.
 */
export function actionsNotInTables(namespace: string, actions: { bit: number; displayName: string }[]): string[] {
  const id = namespace.toLowerCase();
  const known = new Set([...(TABLES[id] ?? []).map(([bit]) => bit), ...(LEFT_OUT[id] ?? [])]);
  return actions.filter((action) => !known.has(action.bit)).map((action) => `${action.displayName} (${action.bit})`);
}

/** The namespaces the write permissions are asked in. */
export const WRITE_NAMESPACES = [GIT_NAMESPACE, AREA_NAMESPACE, PROJECT_NAMESPACE];

/** Evaluations sent in one request. */
const BATCH = 100;
/**
 * Requests in flight at once while write permissions are searched for: an organization of 20
 * projects, each with 8 repos and 25 area nodes, is about 120 requests, too many to make one
 * after another within the check's deadline.
 */
export const CONCURRENT_REQUESTS = 8;

/** A piece of work for `runPooled`, which may add more, to be started before what is already waiting. */
export type Task = (add: (task: Task) => void) => Promise<void>;

/**
 * Runs the tasks, at most `limit` at a time. What a task adds goes to the front of the queue,
 * in the order added, once it has finished. Once `stopped()`, or once a task has failed, no
 * more are started; it settles when those running have, failing with the first failure.
 */
export function runPooled(tasks: Task[], limit: number, stopped: () => boolean): Promise<void> {
  const queue = [...tasks];
  let running = 0;
  let failure: { error: unknown } | null = null;
  return new Promise((resolve, reject) => {
    const next = () => {
      while (running < limit && queue.length > 0 && !failure && !stopped()) {
        const task = queue.shift()!;
        const added: Task[] = [];
        running += 1;
        task((more) => void added.push(more)).then(
          () => {
            running -= 1;
            queue.unshift(...added);
            next();
          },
          (error: unknown) => {
            running -= 1;
            failure ??= { error };
            next();
          },
        );
      }
      if (running === 0) {
        if (failure) {
          reject(failure.error);
        } else {
          resolve();
        }
      }
    };
    next();
  });
}

/** A search not yet begun. */
export function newPermissionSearch(): PermissionSearch {
  return { found: [], projects: null, checked: 0, unchecked: [] };
}
/** How deep the area tree is read: far deeper than any project's. */
const AREA_DEPTH = 10;

export interface PermissionEvaluation {
  securityNamespaceId: string;
  token: string;
  permissions: number;
}

/** An area node as its permissions are asked of it: the token Azure DevOps keeps them by, and its path below the root (null for the root). */
export interface AreaToCheck {
  token: string;
  path: string | null;
}

/** A project as the permissions are asked of it: its ID, its name, its repos, and its area nodes, the root first. */
export interface ProjectToCheck extends AdoProject {
  repos: { id: string; name: string }[];
  areas: AreaToCheck[];
}

/** An area node as `classificationnodes/areas` gives it, with its children to the depth asked. */
export interface AreaNode {
  identifier: string;
  name: string;
  /** Whether it has children, whether or not they were given: past the depth read they are not. */
  hasChildren?: boolean;
  children?: AreaNode[];
}

/**
 * The nodes whose children were not given, as they are not past the depth read: their paths
 * below the root ('' for the root itself). The nodes under them are not checked.
 */
export function areasNotRead(root: AreaNode): string[] {
  const paths: string[] = [];
  const walk = (node: AreaNode, path: string) => {
    if (node.hasChildren === true && (node.children ?? []).length === 0) {
      paths.push(path);
    }
    for (const child of node.children ?? []) {
      walk(child, path === '' ? child.name : `${path}\\${child.name}`);
    }
  };
  walk(root, '');
  return paths;
}

/**
 * Every node of an area tree, the root first: a node's token is its parent's, a colon, and its
 * own (`vstfs:///Classification/Node/<root>:vstfs:///Classification/Node/<child>`), as the
 * access lists keep them (seen 11 December 2026).
 */
export function areaNodes(root: AreaNode): AreaToCheck[] {
  const nodes: AreaToCheck[] = [];
  const walk = (node: AreaNode, parentToken: string | null, parentPath: string | null, isRoot: boolean) => {
    const token = `${parentToken === null ? '' : `${parentToken}:`}vstfs:///Classification/Node/${node.identifier}`;
    const path = isRoot ? null : parentPath === null ? node.name : `${parentPath}\\${node.name}`;
    nodes.push({ token, path });
    for (const child of node.children ?? []) {
      walk(child, token, path, false);
    }
  };
  walk(root, null, null, true);
  return nodes;
}

/** The evaluations to ask for, each with the permission it stands for. */
export function writeEvaluations(projects: ProjectToCheck[]): { evaluation: PermissionEvaluation; permission: WritePermission }[] {
  const wanted: { evaluation: PermissionEvaluation; permission: WritePermission }[] = [];
  const add = (namespace: string, token: string, writes: Writes, where: Omit<WritePermission, 'permission'>) => {
    for (const [bit, name] of writes) {
      wanted.push({ evaluation: { securityNamespaceId: namespace, token, permissions: bit }, permission: { ...where, permission: name } });
    }
  };
  for (const project of projects) {
    const onProject = { project: project.name, repo: null, area: null };
    add(GIT_NAMESPACE, `repoV2/${project.id}`, GIT_WRITES, onProject);
    for (const repo of project.repos) {
      add(GIT_NAMESPACE, `repoV2/${project.id}/${repo.id}`, GIT_REPO_WRITES, { ...onProject, repo: repo.name });
    }
    for (const area of project.areas) {
      add(AREA_NAMESPACE, area.token, AREA_WRITES, { ...onProject, area: area.path });
    }
    add(PROJECT_NAMESPACE, `$PROJECT:vstfs:///Classification/TeamProject/${project.id}`, PROJECT_WRITES, onProject);
  }
  return wanted;
}

/** The permissions an answer allows, matched to what was asked by namespace, token and bit; one the answer leaves out is not allowed. */
export function allowedOf(asked: { evaluation: PermissionEvaluation; permission: WritePermission }[], answer: { evaluations?: (PermissionEvaluation & { value?: boolean })[] } | undefined): WritePermission[] {
  const allowed = new Set(
    (answer?.evaluations ?? [])
      .filter((evaluation) => evaluation.value === true)
      .map((evaluation) => `${String(evaluation.securityNamespaceId).toLowerCase()}\n${evaluation.token}\n${evaluation.permissions}`),
  );
  return asked.filter(({ evaluation }) => allowed.has(`${evaluation.securityNamespaceId}\n${evaluation.token}\n${evaluation.permissions}`)).map(({ permission }) => permission);
}

/**
 * What a scope probe's refusal says: past the scope when Azure DevOps refused the empty change
 * itself (400), refused when it refused the token (401, or 403). Anything else is not an answer
 * about the scope, and is thrown.
 */
export function scopeAnswerOf(error: unknown): WriteScopeAnswer {
  if (error instanceof AdoHttpError) {
    if (error.status === 400) {
      return 'granted';
    }
    if (error.status === 401 || error.status === 403) {
      return 'refused';
    }
  }
  throw error;
}

export class AdoAccess implements AccessGateway {
  /** `everything`: search on once a write is found, as the live check does to see that every token and bit is right. */
  constructor(
    private readonly client: Pick<AdoClient, 'get' | 'post' | 'patch'>,
    private readonly options: { everything?: boolean } = {},
  ) {}

  whoAmI(): Promise<AccessIdentity | null> {
    return whoIsCalling(this.client);
  }

  async writeScopes(): Promise<WriteScopes> {
    const answers: Partial<WriteScopes> = {};
    for (const probe of PROBES) {
      const options = { ...probe.options, query: { 'api-version': API_VERSION } };
      try {
        await (probe.method === 'PATCH' ? this.client.patch(probe.path, options) : this.client.post(probe.path, options));
        // An empty change cannot succeed; one that did was let through, so the scope is there.
        answers[probe.scope] = 'granted';
      } catch (error) {
        answers[probe.scope] = scopeAnswerOf(error);
      }
    }
    return answers as WriteScopes;
  }

  /**
   * Each project is read (its repos, then its area tree) and evaluated in batches of 100,
   * `CONCURRENT_REQUESTS` requests at a time, a project's batches before the next project is
   * read. It stops starting requests once a write is found.
   */
  async writePermissions(search: PermissionSearch = newPermissionSearch()): Promise<WritePermission[]> {
    const directory = new AdoDirectory(this.client);
    const projects = await directory.listProjects();
    search.projects = projects.length;
    /** One batch of a project's evaluations; the project is checked once its last batch to finish has. */
    const evaluate = (batch: { evaluation: PermissionEvaluation; permission: WritePermission }[], project: { left: number }) => async () => {
      const answer = await this.client.post<{ evaluations?: (PermissionEvaluation & { value?: boolean })[] }>('security/permissionevaluationbatch', {
        body: { alwaysAllowAdministrators: false, evaluations: batch.map(({ evaluation }) => evaluation) },
        query: { 'api-version': API_VERSION },
      });
      search.found.push(...allowedOf(batch, answer));
      project.left -= 1;
      if (project.left === 0) {
        search.checked += 1;
      }
    };
    const read = (project: AdoProject) => async (add: (task: Task) => void) => {
      const repos = await directory.listRepos(project.name);
      const root = await this.client.get<Partial<AreaNode>>('wit/classificationnodes/areas', { project: project.name, query: { 'api-version': API_VERSION, $depth: AREA_DEPTH } });
      if (typeof root?.identifier !== 'string' || root.identifier === '') {
        throw new Error(`Azure DevOps gave the project "${project.name}" no root area`);
      }
      for (const path of areasNotRead(root as AreaNode)) {
        search.unchecked.push(`the area nodes below ${path === '' ? project.name : `${project.name}\\${path}`}, deeper than the ${AREA_DEPTH} levels read`);
      }
      const asked = writeEvaluations([{ ...project, repos: repos.map((repo) => ({ id: repo.id, name: repo.name })), areas: areaNodes(root as AreaNode) }]);
      // Every project has evaluations on itself, so there is always at least one batch.
      const batches = Math.ceil(asked.length / BATCH);
      const left = { left: batches };
      for (let start = 0; start < asked.length; start += BATCH) {
        add(evaluate(asked.slice(start, start + BATCH), left));
      }
    };
    await runPooled(projects.map(read), CONCURRENT_REQUESTS, () => !this.options.everything && search.found.length > 0);
    return search.found;
  }
}
