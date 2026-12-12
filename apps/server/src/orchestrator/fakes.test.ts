// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { CONTRACT_PROJECT, CONTRACT_REPO, CONTRACT_WIKI, gatewayContract, type ContractWorld } from './gateways.contract.js';
import { FakeAccessGateway, FakeBuildGateway, FakeDiscoveryGateway, fakePerson, FakePullRequestGateway, FakeWorkItemGateway } from './fakes.js';
import type { TagAdder } from './ports.js';

/** The gateways kept in memory, held to the same contract as the real ones against the HTTP fake (ado/gateways.integration.test.ts). */
function inMemory(actingAs: TagAdder): () => ContractWorld {
  return () => {
    const workItems = new FakeWorkItemGateway();
    workItems.actingAs = actingAs;
    const pullRequests = new FakePullRequestGateway();
    const builds = new FakeBuildGateway();
    const discovery = new FakeDiscoveryGateway(workItems, [{ project: CONTRACT_PROJECT, name: CONTRACT_REPO }], builds);
    let nextId = 101;
    const location = { project: CONTRACT_PROJECT, repo: CONTRACT_REPO, pullRequestId: 7 };
    return {
      workItems,
      pullRequests,
      actingAs,
      addWorkItem: (tags, addedBy) => {
        const id = nextId++;
        workItems.add({ project: CONTRACT_PROJECT, id, title: `Work item ${id}`, tags, addedBy });
        return id;
      },
      addBug: (bug) => {
        const id = nextId++;
        workItems.add({ project: CONTRACT_PROJECT, id, title: `Bug ${id}`, tags: [], type: 'Bug', bug: { ...bug, reproSteps: bug.reproSteps.join('\n'), systemInfo: bug.systemInfo.join('\n') } });
        return id;
      },
      addTyped: (item) => {
        const id = nextId++;
        workItems.add({ project: CONTRACT_PROJECT, id, title: item.title, tags: [], type: item.type, state: item.state, description: '', fields: item.fields });
        return id;
      },
      addChild: (parent, child) => {
        const id = nextId++;
        workItems.add({ project: CONTRACT_PROJECT, id, title: child.title, tags: [], type: child.type, state: child.state, description: child.description.join('\n'), bug: { reproSteps: (child.reproSteps ?? []).join('\n') }, parent, acceptanceCriteria: (child.acceptanceCriteria ?? []).join('\n') });
        return id;
      },
      link: (from, to, type) => workItems.link(CONTRACT_PROJECT, from, to, type),
      deleteWorkItem: (id) => workItems.remove(CONTRACT_PROJECT, id),
      assign: (id, person) => workItems.assign(CONTRACT_PROJECT, id, { id: person.id, name: person.name, signIn: person.uniqueName }),
      editPlan: (id, markdown, by) => workItems.editPlan(CONTRACT_PROJECT, id, markdown, fakePerson(by)),
      editStory: (id, text, by) => workItems.editStory(CONTRACT_PROJECT, id, { ...(text.description ? { description: text.description.join('\n') } : {}), ...(text.acceptanceCriteria ? { acceptanceCriteria: text.acceptanceCriteria.join('\n') } : {}) }, fakePerson(by)),
      moveTo: (id, state, by) => workItems.movePlan(CONTRACT_PROJECT, id, state, fakePerson(by)),
      branchWithoutPullRequest: () => {
        pullRequests.open = null;
        return 'factory/wi-1';
      },
      dropPullRequestLinks: () => {
        pullRequests.dropsLinks = true;
      },
      refusePullRequestLinks: () => {
        pullRequests.refusesLinks = true;
      },
      pullRequestsLinkedTo: (id) => [...(pullRequests.linkedTo.get(id) ?? [])],
      pullRequestDescription: () => pullRequests.description ?? '',
      openPullRequest: () => location,
      missingPullRequest: () => {
        pullRequests.missing = true;
        return { ...location, pullRequestId: 8 };
      },
      vote: (_location, reviewer, vote) => pullRequests.vote(reviewer, vote),
      startThread: (_location, author, text) => pullRequests.addReviewerThread({ author, text }).id,
      conflict: (_location, files, sourceCommit) => pullRequests.conflictIn(files, sourceCommit),
      mergeCleanly: (_location, sourceCommit) => pullRequests.mergesCleanly(sourceCommit),
      targetMoves: (_location, head, conflicts) => pullRequests.targetMoves(head, conflicts),
      sourcePushed: (_location, head) => pullRequests.sourcePushed(head),
      access: {
        writer: new FakeAccessGateway({ identity: { id: actingAs.id, name: actingAs.displayName, signIn: actingAs.name, kind: actingAs.kind === 'app' ? 'app' : 'person' }, canWrite: true, project: CONTRACT_PROJECT, repos: [CONTRACT_REPO] }),
        reader: new FakeAccessGateway({ identity: { id: 'id-reader@example.com', name: 'reader@example.com', signIn: 'reader@example.com', kind: actingAs.kind === 'app' ? 'app' : 'person' }, canWrite: false, project: CONTRACT_PROJECT, repos: [CONTRACT_REPO] }),
        kind: actingAs.kind === 'app' ? 'service-principal' : 'pat',
      },
      builds,
      addRun: (jobs, about) => builds.addRun(jobs, about),
      discovery,
      commitFiles: (repo, branch, files) => discovery.commitFiles(CONTRACT_PROJECT, repo, branch, files),
      tagCommit: (repo, tag, commit) => discovery.tag(CONTRACT_PROJECT, repo, tag, commit),
      hideFromReader: (repo) => discovery.hide(CONTRACT_PROJECT, repo),
      writeWikiPage: (path, content, wiki = CONTRACT_WIKI) => discovery.writeWikiPage(CONTRACT_PROJECT, wiki, path, content),
      publishPullRequest: (repo, pull) => discovery.publishPullRequest(CONTRACT_PROJECT, repo, pull),
      commentOn: (id, author, markdown) => workItems.addPersonComment(id, author, markdown),
    };
  };
}

gatewayContract('The gateways kept in memory, acting as a person', inMemory({ id: 'id-factory-service@example.com', name: 'factory-service@example.com', displayName: 'factory-service@example.com', kind: 'person' }));
gatewayContract('The gateways kept in memory, acting as the app', inMemory({ id: 'app-id', name: 'tenant\\object', displayName: 'tenant\\object', kind: 'app' }));
