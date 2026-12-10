// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { FAKE_APP, FAKE_SERVICE_IDENTITY, fakeAzureDevOps, fakePerson, type FakeIdentity } from '../../../../e2e/harness/fake-azure-devops.js';
import { CONTRACT_PROJECT, CONTRACT_REPO, gatewayContract, type ContractWorld } from '../orchestrator/gateways.contract.js';
import { AdoBuilds } from './builds.js';
import { AdoClient, type AdoCredential } from './client.js';
import { AdoPullRequests } from './pull-requests.js';
import { AdoWorkItemGateway } from './work-items.js';

/**
 * The factory's real gateways and client, against the HTTP fake of Azure DevOps that the
 * end-to-end and browser tests use, held to the same contract as the gateways kept in
 * memory (orchestrator/fakes.test.ts). A personal access token acts as its owner, an
 * Entra token as the service principal's app, as the fake says the real service does.
 */
const ACCEPTANCE_CRITERIA = 'Microsoft.VSTS.Common.AcceptanceCriteria';

/** Lines of text as the editor of a rich-text field stores them: one `<div>` each. */
const asHtml = (lines: string[]) => lines.map((line) => `<div>${line}</div>`).join('');

/** Who the history names as making a change: an app by its sign-in name, its tenant and object IDs; a person by their display name. */
const appOrPerson = (caller: FakeIdentity) =>
  caller.descriptor.startsWith('aadsp.')
    ? { id: caller.id, name: caller.uniqueName, displayName: caller.uniqueName, kind: 'app' as const }
    : { id: caller.id, name: caller.uniqueName, displayName: caller.displayName, kind: 'person' as const };

function overHttp(credential: AdoCredential, caller: FakeIdentity): () => ContractWorld {
  return () => {
    const ado = fakeAzureDevOps({ project: CONTRACT_PROJECT, repos: [CONTRACT_REPO] });
    const client = new AdoClient({ organizationUrl: ado.organizationUrl, credential: () => credential, fetch: ado.fetch });
    const at = (pullRequestId: number) => ({ project: CONTRACT_PROJECT, repo: CONTRACT_REPO, pullRequestId });
    let branches = 100;
    return {
      workItems: new AdoWorkItemGateway(client),
      pullRequests: new AdoPullRequests(client, ado.organizationUrl),
      actingAs: appOrPerson(caller),
      addWorkItem: (tags, addedBy) => ado.addWorkItem({ tags: tags.join('; '), taggedBy: addedBy }).id,
      addBug: (bug) => ado.addWorkItem({ type: 'Bug', reproSteps: asHtml(bug.reproSteps), systemInfo: asHtml(bug.systemInfo), severity: bug.severity, priority: bug.priority }).id,
      addTyped: (item) => ado.addWorkItem({ type: item.type, state: item.state, title: item.title, description: '', fields: item.fields }).id,
      addChild: (parent, child) =>
        ado.addWorkItem({ type: child.type, state: child.state, title: child.title, description: asHtml(child.description), reproSteps: asHtml(child.reproSteps ?? []), parent, ...(child.acceptanceCriteria ? { fields: { [ACCEPTANCE_CRITERIA]: asHtml(child.acceptanceCriteria) } } : {}) }).id,
      link: (from, to, type) => ado.link(from, to, type),
      deleteWorkItem: (id) => ado.removeWorkItem(id),
      assign: (id, person) => void ado.assign(id, { id: person.id, uniqueName: person.uniqueName, displayName: person.name, descriptor: `aad.${person.uniqueName}` }),
      editPlan: (id, markdown, by) => void ado.editPlan(id, markdown, by),
      editStory: (id, text, by) => void ado.editStory(id, { ...(text.description ? { description: asHtml(text.description) } : {}), ...(text.acceptanceCriteria ? { acceptanceCriteria: asHtml(text.acceptanceCriteria) } : {}) }, by),
      moveTo: (id, state, by) => void ado.moveTo(id, state, by),
      branchWithoutPullRequest: () => `factory/wi-${(branches += 1)}`,
      dropPullRequestLinks: () => ado.dropPullRequestLinks(),
      refusePullRequestLinks: () => ado.refusePullRequestLinks(),
      pullRequestsLinkedTo: (id) => ado.pullRequestsLinkedTo(id),
      pullRequestDescription: (location) => ado.pullRequests.get(location.pullRequestId)?.description ?? '',
      openPullRequest: () => at(ado.addPullRequest({ sourceBranch: 'factory/wi-42' }).id),
      missingPullRequest: () => at(999),
      vote: (location, reviewer, vote) => void ado.vote(location.pullRequestId, { id: reviewer.id, displayName: reviewer.name, uniqueName: reviewer.uniqueName }, vote),
      startThread: (location, author, text) => ado.addThread(location.pullRequestId, { author, content: text }).id,
      conflict: (location, files, sourceCommit) => void ado.setMerge(location.pullRequestId, { conflicts: files, sourceCommit }),
      mergeCleanly: (location, sourceCommit) => void ado.setMerge(location.pullRequestId, { sourceCommit }),
      targetMoves: (location, head, conflicts) => void ado.moveTarget(location.pullRequestId, head, conflicts),
      sourcePushed: (location, head) => void ado.pushSource(location.pullRequestId, head),
      builds: new AdoBuilds(client),
      addRun: (jobs) => ado.addRun(jobs),
    };
  };
}

gatewayContract('The Azure DevOps gateways over HTTP, with a personal access token', overHttp({ kind: 'pat', token: 'ado-pat-0123456789abcdef' }, fakePerson(FAKE_SERVICE_IDENTITY)));
gatewayContract('The Azure DevOps gateways over HTTP, as the service principal', overHttp({ kind: 'bearer', token: 'entra-access-token' }, FAKE_APP));
