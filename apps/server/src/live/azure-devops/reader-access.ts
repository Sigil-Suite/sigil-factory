// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { actionsNotInTables, AdoAccess, newPermissionSearch, WRITE_NAMESPACES } from '../../ado/access.js';
import { judgeServicePrincipal, judgeToken, ownerName } from '../../credentials/reader-access.js';
import { CHECK_DEADLINE_MS } from '../../credentials/reader-check.js';
import { Skip, type Check } from '../runner.js';
import { service, type AdoLiveContext } from './context.js';

/**
 * The reader credential's check that it cannot write (story 896), run with the credentials the
 * suite has, which can all write: the check must find that they can. Nothing is changed: a
 * scope is probed with an empty change of a work item and of a repo that cannot exist, and
 * permissions are evaluated, never used.
 *
 * What these do not show is a reader that may only read being found so; that needs a
 * personal access token with only Code (Read), Work Items (Read), Wiki (Read) and Build (Read),
 * or an app in a project's Readers group, and is recorded as not yet seen live in
 * docs/live-checks.md.
 */
export const readerScopes = ({ client, target }: AdoLiveContext): Check => ({
  id: 'reader-scopes',
  service,
  title:
    "A token's write scopes (work items, code, pull request comments, wikis, builds) are probed with empty changes of things that cannot exist, which Azure DevOps refuses for themselves, so the suite's credential is flagged as able to write",
  run: async () => {
    const access = new AdoAccess(client);
    const owner = ownerName(await access.whoAmI());
    const scopes = await access.writeScopes();
    const refused = Object.entries(scopes).filter(([, answer]) => answer !== 'granted');
    if (refused.length > 0) {
      throw new Error(`the probes of ${refused.map(([scope]) => scope).join(', ')} read as refused, though ${target.credential === 'pat' ? 'the token has every scope' : 'the app may write'}`);
    }
    const judged = judgeToken(owner, scopes, Date.now());
    if (judged.state !== 'can-write') {
      throw new Error(`the credential was judged ${judged.state}`);
    }
    return `as ${owner ?? 'nobody named'}: all ${Object.keys(scopes).length} probes went past the scope`;
  },
});

export const readerPermissions = ({ target, project, repo }: AdoLiveContext): Check => ({
  id: 'reader-permissions',
  service,
  title:
    "A service principal's write permissions are evaluated on every project it can see, its repos, every node of its area tree and the project itself, with every write action the security namespaces list, so the stored service principal is flagged as able to write",
  run: async () => {
    const principal = target.servicePrincipal;
    if (!principal) {
      throw new Skip('no service principal is stored');
    }
    // The bit tables are a snapshot: any action Azure DevOps has added since must be put in one, or left out on purpose.
    for (const namespace of WRITE_NAMESPACES) {
      const listed = await principal.client.get<{ value?: { actions?: { bit: number; displayName: string }[] }[] }>(`securitynamespaces/${namespace}`, { query: { 'api-version': '7.1' } });
      const actions = listed.value?.[0]?.actions ?? [];
      const added = actionsNotInTables(namespace, actions);
      if (actions.length === 0 || added.length > 0) {
        throw new Error(`the namespace ${namespace} lists ${actions.length} action(s), ${added.length > 0 ? `and ${added.join(', ')} is in neither table of ado/access.ts` : 'none'}`);
      }
    }
    // As the factory searches: a few at a time, stopping at the first write found, within the check's deadline.
    const started = Date.now();
    const search = newPermissionSearch();
    const first = await new AdoAccess(principal.client).writePermissions(search);
    const tookMs = Date.now() - started;
    if (first.length === 0 || tookMs > CHECK_DEADLINE_MS) {
      throw new Error(`the factory's search found ${first.length} write permission(s) in ${tookMs} ms, though the app may write`);
    }
    // Then everything, to see that every token and bit asked is the right one.
    const access = new AdoAccess(principal.client, { everything: true });
    const owner = ownerName(await access.whoAmI());
    const permissions = await access.writePermissions();
    const here = permissions.filter((each) => each.project === project);
    // What an app in the Contributors group has: Contribute on the repo, the root area's work items, and deleting work items in the project.
    const wanted = [
      { repo, area: null, permission: 'Contribute' },
      { repo: null, area: null, permission: 'Edit work items in this node' },
      { repo: null, area: null, permission: 'Delete and restore work items' },
    ];
    const missing = wanted.filter((want) => !here.some((each) => each.repo === want.repo && each.area === want.area && each.permission === want.permission));
    if (missing.length > 0) {
      throw new Error(`the app may write in "${project}", but its evaluation found no ${missing.map((each) => `${each.permission}${each.repo ? ` on ${each.repo}` : ''}`).join(' or ')}; ${permissions.length} write permission(s) found in all`);
    }
    const inChildAreas = here.filter((each) => each.area !== null).length;
    const judged = judgeServicePrincipal(owner, permissions, Date.now());
    if (judged.state !== 'can-write') {
      throw new Error(`the app was judged ${judged.state}`);
    }
    const projects = new Set(permissions.map((each) => each.project)).size;
    return `as ${owner ?? 'nobody named'}: the factory's search stopped at ${first.length} write permission(s) after ${tookMs} ms with ${search.checked} of ${search.projects} project(s) checked; searched in full, ${permissions.length} write permissions in ${projects} project${projects === 1 ? '' : 's'}, ${here.length} in "${project}", ${inChildAreas} of them on child areas`;
  },
});
