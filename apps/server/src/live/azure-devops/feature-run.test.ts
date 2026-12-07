// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { FakeWorkItemGateway } from '../../orchestrator/fakes.js';
import type { Found } from './context.js';
import { featureRunStates } from './feature-run.js';

const PROJECT = 'Contoso Labs';
const cleanup = { cleanup: () => undefined };

/** The reference Feature as `feature-run-file` filed it, on a fake of Azure DevOps whose types are the Agile process's: a Feature, a User Story and a Bug. */
function filed(gateway: FakeWorkItemGateway): Found {
  gateway.add({ project: PROJECT, id: 70, title: 'Feature', tags: [], type: 'Feature', state: 'Active' });
  gateway.add({ project: PROJECT, id: 71, title: 'Story', tags: [], type: 'User Story', state: 'Active', parent: 70 });
  gateway.add({ project: PROJECT, id: 72, title: 'Bug', tags: [], type: 'Bug', state: 'Active', parent: 70 });
  return {
    me: null,
    app: null,
    itemId: 0,
    owner: null,
    baseBranch: '',
    pushedCommit: '',
    pullRequest: null,
    abandoned: false,
    generalThread: null,
    lineThread: null,
    featureRun: { featureId: 70, stories: [71], bugId: 72, branch: 'feature/70-x', defaultBranch: 'main', merged: null, pullRequestId: null },
  };
}

describe('the live check feature-run-states (bug 690)', () => {
  it("moves the story, the bug and the Feature to their type's Resolved State, found by name where it is in the InProgress category, then to Closed", async () => {
    const gateway = new FakeWorkItemGateway();
    const found = filed(gateway);

    const said = await featureRunStates({ gateway, project: PROJECT, found }).run(cleanup);

    expect(said).toBe(
      [
        'User Story 71 Resolved (InProgress)',
        'Bug 72 Resolved (Resolved)',
        'Feature 70 Resolved (InProgress)',
        'User Story 71 Closed (Completed)',
        'Bug 72 Closed (Completed)',
        'Feature 70 Closed (Completed)',
      ].join(', '),
    );
    const changes = await gateway.changes(PROJECT, 71);
    expect(changes.slice(-2).map((change) => change.state)).toEqual([
      { from: 'Active', to: 'Resolved' },
      { from: 'Resolved', to: 'Closed' },
    ]);
  });

  it('fails naming the type and its States when a type has no State to move to', async () => {
    const gateway = new FakeWorkItemGateway();
    const found = filed(gateway);
    const states = { typeStates: async () => [{ name: 'Committed', category: 'InProgress' }], setWorkItemState: gateway.setWorkItemState.bind(gateway) };

    await expect(featureRunStates({ gateway: states, project: PROJECT, found }).run(cleanup)).rejects.toThrow('the type User Story has no State to move to for resolved (its States: Committed (InProgress))');
  });
});
