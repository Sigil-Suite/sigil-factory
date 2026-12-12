// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  actionsNotInTables,
  AdoAccess,
  allowedOf,
  areaNodes,
  areasNotRead,
  AREA_NAMESPACE,
  CONCURRENT_REQUESTS,
  GIT_NAMESPACE,
  newPermissionSearch,
  PROJECT_NAMESPACE,
  runPooled,
  scopeAnswerOf,
  writeEvaluations,
  type PermissionEvaluation,
  type ProjectToCheck,
  type Task,
} from './access.js';
import { AdoHttpError, type AdoClient, type AdoRequestOptions } from './client.js';

const ROOT = 'vstfs:///Classification/Node/a-1';
const TEAM = `${ROOT}:vstfs:///Classification/Node/a-2`;
const PROJECT: ProjectToCheck = {
  id: 'p-1',
  name: 'Contoso Labs',
  repos: [{ id: 'r-1', name: 'Contoso Web' }],
  areas: [
    { token: ROOT, path: null },
    { token: TEAM, path: 'Team' },
  ],
};

/** A client that answers each request with what `answer` gives for it, and records what was sent. */
function stubClient(answer: (method: string, path: string, options: AdoRequestOptions) => unknown): Pick<AdoClient, 'get' | 'post' | 'patch'> & { sent: { method: string; path: string; options: AdoRequestOptions }[] } {
  const sent: { method: string; path: string; options: AdoRequestOptions }[] = [];
  const send = async <T,>(method: string, path: string, options: AdoRequestOptions = {}): Promise<T> => {
    sent.push({ method, path, options });
    const answered = answer(method, path, options);
    if (answered instanceof Error) {
      throw answered;
    }
    return answered as T;
  };
  return {
    sent,
    get: (path, options) => send('GET', path, options),
    post: (path, options) => send('POST', path, options),
    patch: (path, options) => send('PATCH', path, options),
  };
}

const refusal = (status: number) => new AdoHttpError(status, 'PATCH', 'wit/workitems/2147483647', 'refused');

/** The bits asked of one namespace and token. */
const bitsOn = (namespace: string, token: string) =>
  writeEvaluations([PROJECT])
    .filter(({ evaluation }) => evaluation.securityNamespaceId === namespace && evaluation.token === token)
    .map(({ evaluation }) => evaluation.permissions);

describe('the evaluations a service principal is asked for', () => {
  // The bit tables, as `GET _apis/securitynamespaces` gave them on 11 December 2026: every action that is not a read.
  it('asks for every Git write on the project, and every one that applies to a repo on each repo', () => {
    expect(bitsOn(GIT_NAMESPACE, 'repoV2/p-1')).toEqual([1, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384, 32768, 131072, 262144, 524288, 1048576]);
    expect(bitsOn(GIT_NAMESPACE, 'repoV2/p-1/r-1')).toEqual([1, 4, 8, 16, 32, 64, 128, 512, 1024, 2048, 4096, 8192, 16384, 32768, 131072, 262144, 1048576]);
  });

  it('asks for every write on every area node, the child areas too, so work items anywhere in the project count', () => {
    for (const token of [ROOT, TEAM]) {
      expect(bitsOn(AREA_NAMESPACE, token)).toEqual([2, 4, 8, 32, 64, 128, 512]);
    }
  });

  it("asks for every write on the project itself: its information, deleting and moving work items, builds, test runs and the rest", () => {
    expect(bitsOn(PROJECT_NAMESPACE, '$PROJECT:vstfs:///Classification/TeamProject/p-1')).toEqual([
      2, 4, 8, 16, 32, 64, 128, 256, 2048, 4096, 8192, 16384, 32768, 65536, 131072, 262144, 1048576, 2097152, 4194304, 8388608, 16777216, 33554432,
    ]);
  });

  it('asks for no read, so a reader is not found to write for what it may read', () => {
    const asked = writeEvaluations([PROJECT]).map(({ evaluation }) => [evaluation.securityNamespaceId, evaluation.permissions]);
    for (const read of [[GIT_NAMESPACE, 2], [GIT_NAMESPACE, 65536], [AREA_NAMESPACE, 1], [AREA_NAMESPACE, 16], [PROJECT_NAMESPACE, 1], [PROJECT_NAMESPACE, 512]]) {
      expect(asked).not.toContainEqual(read);
    }
  });

  it('names each permission as Azure DevOps shows it, with where it applies', () => {
    const named = writeEvaluations([PROJECT]).map(({ permission }) => permission);
    expect(named).toContainEqual({ project: 'Contoso Labs', repo: null, area: null, permission: 'Force push (rewrite history, delete branches and tags)' });
    expect(named).toContainEqual({ project: 'Contoso Labs', repo: 'Contoso Web', area: null, permission: 'Manage permissions' });
    expect(named).toContainEqual({ project: 'Contoso Labs', repo: null, area: null, permission: 'Edit work items in this node' });
    expect(named).toContainEqual({ project: 'Contoso Labs', repo: null, area: 'Team', permission: 'Edit work items in this node' });
    expect(named).toContainEqual({ project: 'Contoso Labs', repo: null, area: null, permission: 'Delete and restore work items' });
  });

  it('reads as allowed only what the answer allows, matched by namespace, token and bit, whatever the order or case', () => {
    const asked = writeEvaluations([PROJECT]);
    const answer = {
      evaluations: [
        { securityNamespaceId: AREA_NAMESPACE.toUpperCase(), token: TEAM, permissions: 32, value: true },
        { securityNamespaceId: GIT_NAMESPACE, token: 'repoV2/p-1/r-1', permissions: 4, value: true },
        { securityNamespaceId: GIT_NAMESPACE, token: 'repoV2/p-1', permissions: 4, value: false },
        { securityNamespaceId: GIT_NAMESPACE, token: 'repoV2/p-1', permissions: 2, value: true },
      ],
    };

    expect(allowedOf(asked, answer)).toEqual([
      { project: 'Contoso Labs', repo: 'Contoso Web', area: null, permission: 'Contribute' },
      { project: 'Contoso Labs', repo: null, area: 'Team', permission: 'Edit work items in this node' },
    ]);
    expect(allowedOf(asked, undefined)).toEqual([]);
  });
});

describe('the bit tables against what Azure DevOps lists', () => {
  it('find nothing new when every action listed is a write asked about or a read left out, whatever the case of the namespace', () => {
    const git = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384, 32768, 65536, 131072, 262144, 524288, 1048576];
    expect(actionsNotInTables(GIT_NAMESPACE.toUpperCase(), git.map((bit) => ({ bit, displayName: `Action ${bit}` })))).toEqual([]);
  });

  it('name an action that is neither, which the table must be updated for', () => {
    expect(actionsNotInTables(AREA_NAMESPACE, [{ bit: 1, displayName: 'View permissions for this node' }, { bit: 1024, displayName: 'A new action' }])).toEqual(['A new action (1024)']);
    expect(actionsNotInTables('another-namespace', [{ bit: 1, displayName: 'Anything' }])).toEqual(['Anything (1)']);
  });
});

describe("a project's area nodes", () => {
  it("are its root and every node under it, each with the token Azure DevOps keeps its permissions by and its path below the root", () => {
    const tree = { identifier: 'a-1', name: 'Contoso Labs', children: [{ identifier: 'a-2', name: 'Team', children: [{ identifier: 'a-3', name: 'Web' }] }, { identifier: 'a-4', name: 'Ops', children: [] }] };

    expect(areaNodes(tree)).toEqual([
      { token: ROOT, path: null },
      { token: TEAM, path: 'Team' },
      { token: `${TEAM}:vstfs:///Classification/Node/a-3`, path: 'Team\\Web' },
      { token: `${ROOT}:vstfs:///Classification/Node/a-4`, path: 'Ops' },
    ]);
  });
});

describe("a project's area nodes deeper than were read", () => {
  it('are those under a node that has children but was given none, by its path', () => {
    const tree = {
      identifier: 'a-1',
      name: 'Contoso Labs',
      children: [{ identifier: 'a-2', name: 'Team', children: [{ identifier: 'a-3', name: 'Web', hasChildren: true }] }, { identifier: 'a-4', name: 'Ops', hasChildren: false }],
    };
    expect(areasNotRead(tree)).toEqual(['Team\\Web']);
    expect(areasNotRead({ identifier: 'a-1', name: 'Contoso Labs', hasChildren: true })).toEqual(['']);
    expect(areasNotRead({ identifier: 'a-1', name: 'Contoso Labs', hasChildren: true, children: [{ identifier: 'a-2', name: 'Team' }] })).toEqual([]);
  });

  it('are said in the search, as not looked at', async () => {
    const client = stubClient((_method, path) => {
      if (path === 'projects') return { value: [{ id: 'p-1', name: 'Contoso Labs' }] };
      if (path === 'git/repositories') return { value: [] };
      if (path === 'wit/classificationnodes/areas') return { identifier: 'a-1', name: 'Contoso Labs', children: [{ identifier: 'a-2', name: 'Deep', hasChildren: true }] };
      return { evaluations: [] };
    });
    const search = newPermissionSearch();

    expect(await new AdoAccess(client).writePermissions(search)).toEqual([]);
    expect(search.unchecked).toEqual(['the area nodes below Contoso Labs\\Deep, deeper than the 10 levels read']);
  });
});

describe('running requests a few at a time', () => {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 1));

  it('runs at most the limit at once, the tasks a task adds first, and every one', async () => {
    const ran: string[] = [];
    let inFlight = 0;
    let most = 0;
    const task = (name: string, then: string[] = []): Task => async (add) => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await tick();
      ran.push(name);
      inFlight -= 1;
      then.forEach((next) => add(task(next)));
    };

    await runPooled([task('a', ['a1', 'a2']), task('b'), task('c'), task('d')], 2, () => false);

    expect(most).toBe(2);
    expect(ran).toEqual(['a', 'b', 'a1', 'a2', 'c', 'd']);
  });

  it('starts nothing more once stopped, and nothing at all with nothing to do', async () => {
    const ran: number[] = [];
    await runPooled(
      [1, 2, 3, 4].map((n) => async () => void ran.push(n)),
      1,
      () => ran.length >= 2,
    );
    expect(ran).toEqual([1, 2]);
    await expect(runPooled([], 4, () => false)).resolves.toBeUndefined();
  });

  it('fails with the first failure once those running have finished, starting no more', async () => {
    const ran: string[] = [];
    const failing = runPooled(
      [
        async () => {
          await tick();
          throw new Error('first');
        },
        async () => {
          await tick();
          await tick();
          ran.push('running');
          throw new Error('second');
        },
        async () => void ran.push('never'),
      ],
      2,
      () => false,
    );
    await expect(failing).rejects.toThrow('first');
    expect(ran).toEqual(['running']);
  });
});

describe("a scope probe's answer", () => {
  it('is past the scope for the empty change refused itself (400), refused for the token refused (401 or 403), and no answer otherwise', () => {
    expect(scopeAnswerOf(refusal(400))).toBe('granted');
    expect(scopeAnswerOf(refusal(401))).toBe('refused');
    expect(scopeAnswerOf(refusal(403))).toBe('refused');
    for (const error of [refusal(404), refusal(500), new Error('fetch failed')]) {
      expect(() => scopeAnswerOf(error)).toThrow(error);
    }
  });
});

describe('AdoAccess', () => {
  it('probes each write scope with a change that cannot succeed: nothing in it, on something that cannot exist', async () => {
    const client = stubClient((method, path) => refusal(method === 'PATCH' || path.endsWith('/threads') ? 400 : 401));

    expect(await new AdoAccess(client).writeScopes()).toEqual({ workItems: 'granted', code: 'refused', pullRequestThreads: 'granted', wiki: 'refused', builds: 'refused' });
    expect(client.sent.map(({ method, path, options }) => [method, path, options.project ?? null, options.body, options.contentType ?? null])).toEqual([
      // An empty update of a work item with the largest ID there is.
      ['PATCH', 'wit/workitems/2147483647', null, [], 'application/json-patch+json'],
      // No ref updates, in a repo with the empty GUID.
      ['POST', 'git/repositories/00000000-0000-0000-0000-000000000000/refs', null, [], null],
      // A thread with no comments, on a pull request of that repo.
      ['POST', 'git/repositories/00000000-0000-0000-0000-000000000000/pullRequests/1/threads', null, {}, null],
      // A wiki with no project, which Azure DevOps cannot create.
      ['POST', 'wiki/wikis', null, {}, null],
      // A build with no definition, in the project with the empty GUID.
      ['POST', 'build/builds', '00000000-0000-0000-0000-000000000000', {}, null],
    ]);
  });

  it('reads a probe that was let through as past the scope', async () => {
    expect(Object.values(await new AdoAccess(stubClient(() => undefined)).writeScopes())).toEqual(['granted', 'granted', 'granted', 'granted', 'granted']);
  });

  it("asks each project's repos and area tree, then evaluates the permissions in batches of 100, never letting administrators pass by being administrators", async () => {
    const client = stubClient((_method, path, options) => {
      if (path === 'projects') return { value: [{ id: 'p-1', name: 'Contoso Labs' }] };
      if (path === 'git/repositories') return { value: [{ id: 'r-1', name: 'Contoso Web' }] };
      if (path === 'wit/classificationnodes/areas') return { identifier: 'a-1', name: 'Contoso Labs', children: [{ identifier: 'a-2', name: 'Team' }] };
      const evaluations = (options.body as { evaluations: { token: string; permissions: number }[] }).evaluations;
      return { evaluations: evaluations.map((evaluation) => ({ ...evaluation, value: evaluation.token === TEAM && evaluation.permissions === 32 })) };
    });

    const permissions = await new AdoAccess(client).writePermissions();

    expect(client.sent.find(({ path }) => path === 'wit/classificationnodes/areas')!.options.query).toMatchObject({ $depth: 10 });
    const batches = client.sent.filter(({ path }) => path === 'security/permissionevaluationbatch');
    // 19 on the project, 17 on the repo, 7 on each of 2 areas and 22 on the project itself: 72, one request.
    expect(batches.map(({ options }) => (options.body as { evaluations: unknown[] }).evaluations.length)).toEqual([72]);
    expect(batches[0]!.options.body).toMatchObject({ alwaysAllowAdministrators: false });
    expect(permissions).toEqual([{ project: 'Contoso Labs', repo: null, area: 'Team', permission: 'Edit work items in this node' }]);
  });

  it("splits a project's evaluations into requests of 100", async () => {
    const client = stubClient((_method, path) => {
      if (path === 'projects') return { value: [{ id: 'p-1', name: 'Project 1' }] };
      if (path === 'git/repositories') return { value: Array.from({ length: 10 }, (_, index) => ({ id: `r-${index}`, name: `Repo ${index}` })) };
      if (path === 'wit/classificationnodes/areas') return { identifier: 'a', name: 'Area' };
      return { evaluations: [] };
    });

    await new AdoAccess(client).writePermissions();

    // 19 on the project, 17 on each of 10 repos, 7 on the area and 22 on the project itself: 218.
    expect(client.sent.filter(({ path }) => path === 'security/permissionevaluationbatch').map(({ options }) => (options.body as { evaluations: unknown[] }).evaluations.length)).toEqual([100, 100, 18]);
  });

  /**
   * An organization of `projects` projects, each with 8 repos and 25 area nodes, whose
   * answers take a moment: the most requests in flight at once, every request, and the
   * evaluations a write is answered for (none unless `writes` says).
   */
  function organization(projects: number, writes: (token: string, bit: number) => boolean = () => false) {
    let inFlight = 0;
    let most = 0;
    const sent: string[] = [];
    const answer = (path: string, options: AdoRequestOptions): unknown => {
      if (path === 'projects') return { value: Array.from({ length: projects }, (_, index) => ({ id: `p-${index}`, name: `Project ${index}` })) };
      if (path === 'git/repositories') return { value: Array.from({ length: 8 }, (_, index) => ({ id: `${options.project}-r-${index}`, name: `Repo ${index}` })) };
      if (path === 'wit/classificationnodes/areas') return { identifier: `${options.project}-a`, name: 'Root', children: Array.from({ length: 24 }, (_, index) => ({ identifier: `${options.project}-a-${index}`, name: `Area ${index}` })) };
      const evaluations = (options.body as { evaluations: PermissionEvaluation[] }).evaluations;
      return { evaluations: evaluations.map((evaluation) => ({ ...evaluation, value: writes(evaluation.token, evaluation.permissions) })) };
    };
    const send = async <T,>(path: string, options: AdoRequestOptions = {}): Promise<T> => {
      sent.push(path);
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
      return answer(path, options) as T;
    };
    const client: Pick<AdoClient, 'get' | 'post' | 'patch'> = { get: send, post: send, patch: send };
    return { client, sent, most: () => most };
  }

  it(`asks a large organization ${CONCURRENT_REQUESTS} requests at a time, keeping how far it has got as it goes`, async () => {
    const org = organization(20);
    const search = newPermissionSearch();

    expect(await new AdoAccess(org.client).writePermissions(search)).toEqual([]);

    expect(org.most()).toBe(CONCURRENT_REQUESTS);
    // Each project: its repos, its area tree, and 352 evaluations in 4 requests.
    expect(org.sent.filter((path) => path === 'security/permissionevaluationbatch')).toHaveLength(80);
    expect(search).toEqual({ found: [], projects: 20, checked: 20, unchecked: [] });
  });

  it('stops asking once a write is found, and keeps it where a caller out of time can see it', async () => {
    const org = organization(20, (token, bit) => token === 'repoV2/p-0/Project 0-r-0' && bit === 4);
    const search = newPermissionSearch();

    const found = await new AdoAccess(org.client).writePermissions(search);

    expect(found).toEqual([{ project: 'Project 0', repo: 'Repo 0', area: null, permission: 'Contribute' }]);
    expect(search.found).toEqual(found);
    expect(org.sent.filter((path) => path === 'security/permissionevaluationbatch').length).toBeLessThan(80 / 2);

    // Asked for everything, as the live check asks, it goes on to the end.
    const all = organization(20, (token, bit) => token === 'repoV2/p-0/Project 0-r-0' && bit === 4);
    expect(await new AdoAccess(all.client, { everything: true }).writePermissions()).toEqual(found);
    expect(all.sent.filter((path) => path === 'security/permissionevaluationbatch')).toHaveLength(80);
  });

  it('fails, rather than say the app may write nowhere, for a project Azure DevOps gives no root area', async () => {
    const client = stubClient((_method, path) => (path === 'projects' ? { value: [{ id: 'p-1', name: 'Contoso Labs' }] } : path === 'git/repositories' ? { value: [] } : {}));

    await expect(new AdoAccess(client).writePermissions()).rejects.toThrow('Azure DevOps gave the project "Contoso Labs" no root area');
  });
});
