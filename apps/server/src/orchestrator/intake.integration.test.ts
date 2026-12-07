// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DbHandle } from '../db/client.js';
import { JobRepository } from '../db/jobs.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';
import { FakeWorkItemGateway } from './fakes.js';
import { Intake } from './intake.js';
import { RevisionConflictError } from './ports.js';

const PROJECT = 'Contoso Labs';

describe('Intake', () => {
  let handle: DbHandle;
  let jobs: JobRepository;
  let gateway: FakeWorkItemGateway;
  let intake: Intake;

  let enabledRepos: string[];
  let asked: { project: string; repo: string | null }[];
  /** Whether the repo's settings let factory:auto run, and the scopes intake asked about. */
  let autoAllowed: boolean;
  let autoAsked: { project: string; repo: string }[];

  beforeEach(async () => {
    enabledRepos = ['Contoso Web'];
    asked = [];
    autoAllowed = true;
    autoAsked = [];
    handle = await openTestDatabase();
    jobs = new JobRepository(handle.db);
    gateway = new FakeWorkItemGateway();
    intake = new Intake(
      jobs,
      gateway,
      {
        isAllowedUser: (user, scope) => {
          asked.push(scope);
          return user === 'owner@example.com';
        },
        resolveRepo: (_project, repo) => (repo.toLowerCase() === 'contoso web' ? 'Contoso Web' : null),
        enabledRepos: () => enabledRepos,
        allowsFactoryAuto: (scope) => {
          autoAsked.push(scope);
          return autoAllowed;
        },
      },
      createLogger('silent'),
      () => 5_000,
    );
  });

  afterEach(() => handle.close());

  describe('started from the dashboard', () => {
    it('queues the stage and claims the work item without a tag or the allowlist', async () => {
      gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['mvp', 'factory:awaiting-review'], addedBy: 'stranger@example.com' });

      const job = await intake.startStage(PROJECT, 42, 'implement', 'ana');

      expect(job).toMatchObject({ workItemId: 42, repo: 'Contoso Web', stage: 'implement', status: 'queued', triggeredBy: 'ana (dashboard)', triggerTag: 'factory:implement' });
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:implementing']);
      expect(gateway.comments).toEqual([]);
    });

    it.each(['factory:refining', 'factory:planning', 'factory:implementing', 'factory:reviewing', 'factory:fixing', 'factory:addressing', 'factory:testing', 'factory:writing-release-notes', 'factory:running', ' Factory:Reviewing '])(
      'refuses while the work item carries %s, even with no job of its own for it, and leaves the tags alone',
      async (running) => {
        // The tag is all there is: the job is another process's, or was left by a version before this one.
        gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['mvp', running] });

        await expect(intake.startStage(PROJECT, 42, 'plan', 'ana')).rejects.toMatchObject({ kind: 'conflict', message: 'The factory is already working on this work item. Wait for that job to finish, or cancel it.' });

        expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', running]);
        expect(await jobs.list()).toEqual([]);
      },
    );

    it('refuses while the factory is already working on the item', async () => {
      gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['factory:plan'] });
      await intake.startStage(PROJECT, 42, 'plan', 'ana');

      await expect(intake.startStage(PROJECT, 42, 'implement', 'ana')).rejects.toMatchObject({ kind: 'conflict' });
      expect(await jobs.countByStatus('queued')).toBe(1);
    });

    it('refuses a work item that names no repo, or one that is switched off, and leaves it untouched', async () => {
      gateway.add({ project: PROJECT, id: 42, title: 'No repo', tags: ['mvp'], description: 'Just words.' });
      gateway.add({ project: PROJECT, id: 43, title: 'Wrong repo', tags: ['mvp'], description: 'Repo: Somewhere Else' });

      await expect(intake.startStage(PROJECT, 42, 'plan', 'ana')).rejects.toMatchObject({
        kind: 'invalid',
        message: 'Neither the description nor, on a bug, the Repro Steps say which repo this work item is for. Add a line such as "Repo: <name>" to the description in Azure DevOps, or on a bug to the Repro Steps.',
      });
      await expect(intake.startStage(PROJECT, 43, 'plan', 'ana')).rejects.toMatchObject({ kind: 'invalid', message: expect.stringContaining('"Somewhere Else", which is not switched on') });
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp']);
      expect(await jobs.countByStatus('queued')).toBe(0);
    });
  });

  it('queues a job and claims the work item', async () => {
    const item = gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['mvp', 'factory:plan'] });

    const decision = await intake.consider(item);

    expect(decision.action).toBe('queued');
    if (decision.action !== 'queued') return;
    // Who may start jobs is asked for the repo the work item names.
    expect(asked).toEqual([{ project: PROJECT, repo: 'Contoso Web' }]);
    expect(decision.job).toMatchObject({
      project: PROJECT,
      workItemId: 42,
      repo: 'Contoso Web',
      stage: 'plan',
      status: 'queued',
      triggeredBy: 'owner@example.com',
      triggerTag: 'factory:plan',
      triggeredAt: 5_000,
    });
    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:planning']);
  });

  it.each([
    ['refine', 'factory:refining'],
    ['plan', 'factory:planning'],
    ['implement', 'factory:implementing'],
    ['review', 'factory:reviewing'],
    ['fix', 'factory:fixing'],
    ['address', 'factory:addressing'],
    ['test', 'factory:testing'],
    ['release-notes', 'factory:writing-release-notes'],
  ] as const)('claims a work item tagged for %s with %s', async (stage, running) => {
    const item = gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['mvp', `factory:${stage}`, 'factory:awaiting-review'] });

    expect(await intake.consider(item)).toMatchObject({ action: 'queued', job: { stage } });

    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', running]);
  });

  it.each(['factory:refining', 'factory:planning', 'factory:implementing', 'factory:reviewing', 'factory:fixing', 'factory:addressing', 'factory:testing', 'factory:writing-release-notes', 'factory:running'])(
    'ignores a new trigger while the work item carries %s, and takes nothing off it',
    async (running) => {
      const item = gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['mvp', running, 'factory:implement'] });

      expect(await intake.consider(item)).toEqual({ action: 'ignored', reason: 'no-trigger' });

      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', running, 'factory:implement']);
      expect(await jobs.list()).toEqual([]);
      expect(gateway.comments).toEqual([]);
    },
  );

  it('takes a work item an older version left with its one running tag, once that tag is gone, and never sets it again', async () => {
    // As an upgrade finds it: the old tag, and no job behind it. A trigger added now waits.
    const left = gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['mvp', 'factory:running', 'factory:plan'] });
    expect(await intake.consider(left)).toEqual({ action: 'ignored', reason: 'no-trigger' });

    // A person takes the stale tag off, and the trigger is picked up with the stage's own tag.
    const freed = await gateway.setTags(PROJECT, 42, left.rev, ['mvp', 'factory:plan']);
    expect(await intake.consider(freed)).toMatchObject({ action: 'queued', job: { stage: 'plan' } });

    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:planning']);
  });

  it('ignores items without a trigger tag', async () => {
    const item = gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['mvp'] });
    expect(await intake.consider(item)).toEqual({ action: 'ignored', reason: 'no-trigger' });
    expect(await jobs.list()).toEqual([]);
  });

  it('does not queue a second job while one is active for the work item', async () => {
    const item = gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['factory:plan'] });
    await intake.consider(item);
    const again = gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['factory:implement'] });
    expect(await intake.consider(again)).toEqual({ action: 'ignored', reason: 'active-job' });
    expect(await jobs.list()).toHaveLength(1);
  });

  it('refuses a trigger from a user who is not allowed, and says so on the work item', async () => {
    const item = gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['mvp', 'factory:plan'], addedBy: 'stranger@example.com' });

    expect(await intake.consider(item)).toEqual({ action: 'refused', reason: 'not-allowed' });

    expect(await jobs.list()).toEqual([]);
    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp']);
    expect(gateway.comments[0]?.markdown).toContain('stranger@example.com is not on the list');
  });

  describe("a trigger tag the factory added itself (factory:auto)", () => {
    /** The app as connectionData names it for the service principal's token, and as the work item's history names it: by its tenant and object IDs. */
    const APP_IDENTITY = { id: 'app-0001', name: 'Sigil Factory app', signIn: 'app@tenant', kind: 'app' as const };
    const APP_ADDER = { id: 'APP-0001', name: 'tenant-0001\\app-0001', displayName: 'tenant-0001\\app-0001', kind: 'app' as const };

    /** An intake whose list allows only `owner@example.com`, signed in with `credential`, and whose own identity is `identity`. */
    function intakeAs(credential: 'pat' | 'service-principal', identity: typeof APP_IDENTITY | null, allowAnyone = false) {
      const asks: string[] = [];
      const signedIn = new Intake(
        jobs,
        gateway,
        {
          isAllowedUser: (user) => allowAnyone || user === 'owner@example.com',
          resolveRepo: (_project, repo) => (repo.toLowerCase() === 'contoso web' ? 'Contoso Web' : null),
          enabledRepos: () => enabledRepos,
          allowsFactoryAuto: () => true,
          factoryIdentity: async () => {
            asks.push(credential);
            return credential === 'pat' ? { credential } : { credential, identity };
          },
        },
        createLogger('silent'),
        () => 5_000,
      );
      return { intake: signedIn, asks };
    }

    it('names the app by its own name when the list lets its tag through, as with anyone in the organization allowed', async () => {
      const { intake: asApp, asks } = intakeAs('service-principal', APP_IDENTITY, true);
      gateway.actingAs = APP_ADDER;
      const item = gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['factory:plan'], addedBy: APP_ADDER });

      expect(await asApp.consider(item)).toMatchObject({ action: 'queued', job: { stage: 'plan', triggeredBy: 'Sigil Factory app' } });
      expect(asks).toEqual(['service-principal']);
    });

    it('starts the next stage for a tag the app added as the service principal, with the app not on the list, as started by the app', async () => {
      // The owner, on the list, starts plan; the factory, as its app, adds the next trigger when plan is done.
      const { intake: asApp } = intakeAs('service-principal', APP_IDENTITY);
      const planned = gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['factory:auto', 'factory:plan'] });
      expect(await asApp.consider(planned)).toMatchObject({ action: 'queued', job: { stage: 'plan', triggeredBy: 'owner@example.com' } });
      const [plan] = await jobs.list();
      await jobs.finish(plan!.id, { status: 'succeeded' });
      gateway.actingAs = APP_ADDER;
      const chained = await gateway.setTags(PROJECT, 42, (await gateway.getWorkItem(PROJECT, 42)).rev, ['factory:auto', 'factory:implement']);

      const decision = await asApp.consider(chained);

      expect(decision).toMatchObject({ action: 'queued', job: { stage: 'implement', triggeredBy: 'Sigil Factory app', triggerTag: 'factory:implement' } });
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['factory:auto', 'factory:implementing']);
      expect(gateway.comments).toEqual([]);
    });

    it('lets a plan be approved by the app as the service principal, by the same rules as its tag, and by no lookalike', async () => {
      const scope = { project: PROJECT, repo: 'Contoso Web' };
      const { intake: asApp } = intakeAs('service-principal', APP_IDENTITY);
      const { intake: withToken } = intakeAs('pat', null);

      expect(await asApp.mayApprove(APP_ADDER, scope)).toBe(true);
      expect(await asApp.mayApprove({ ...APP_ADDER, kind: 'person' }, scope)).toBe(false);
      expect(await withToken.mayApprove(APP_ADDER, scope)).toBe(false);
      expect(await withToken.mayApprove({ id: 'id-owner', name: 'owner@example.com', displayName: 'Owner', kind: 'person' }, scope)).toBe(true);
    });

    it('refuses, as the service principal, a tag added by a person not on the list, even one named like the app', async () => {
      const { intake: asApp } = intakeAs('service-principal', APP_IDENTITY);
      const stranger = gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['factory:plan'], addedBy: 'stranger@example.com' });
      const lookalike = gateway.add({ project: PROJECT, id: 43, title: 'x', tags: ['factory:plan'], addedBy: { id: 'id-mallory', name: 'app@tenant', displayName: 'Sigil Factory app', kind: 'person' } });

      expect(await asApp.consider(stranger)).toEqual({ action: 'refused', reason: 'not-allowed' });
      expect(await asApp.consider(lookalike)).toEqual({ action: 'refused', reason: 'not-allowed' });

      expect(await jobs.list()).toEqual([]);
      expect(gateway.comments.map((comment) => comment.markdown.split('\n')[0])).toEqual([
        'Sigil Factory did not start **plan**: stranger@example.com is not on the list of people allowed to trigger the factory.',
        'Sigil Factory did not start **plan**: app@tenant is not on the list of people allowed to trigger the factory.',
      ]);
    });

    it("refuses with a personal access token a tag added by the token's owner who is not on the list, as before", async () => {
      // The factory adds the tag as the token's owner, a person; that does not put them on the list.
      const { intake: asOwner, asks } = intakeAs('pat', null);
      gateway.actingAs = { id: 'id-token-owner', name: 'token-owner@example.com', displayName: 'Token Owner', kind: 'person' };
      const item = gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['factory:auto'] });
      const chained = await gateway.setTags(PROJECT, 42, item.rev, ['factory:auto', 'factory:implement']);

      expect(await asOwner.consider(chained)).toEqual({ action: 'refused', reason: 'not-allowed' });

      expect(asks).toEqual(['pat']);
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['factory:auto']);
      expect(gateway.comments[0]?.markdown).toContain('token-owner@example.com is not on the list');
    });

    it('leaves it to the list when the factory cannot learn who it is: the app not on the list is refused', async () => {
      const { intake: unknown } = intakeAs('service-principal', null);
      const item = gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['factory:implement'], addedBy: APP_ADDER });

      expect(await unknown.consider(item)).toEqual({ action: 'refused', reason: 'not-allowed' });
      expect(gateway.comments[0]?.markdown).toContain(`${APP_ADDER.name} is not on the list`);
    });

    it('does not ask who the factory is for a tag the list allows', async () => {
      const { intake: asApp, asks } = intakeAs('service-principal', APP_IDENTITY);
      const item = gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['factory:plan'] });

      expect(await asApp.consider(item)).toMatchObject({ action: 'queued', job: { triggeredBy: 'owner@example.com' } });
      expect(asks).toEqual([]);
    });
  });

  it('takes the repo from the description, in the spelling the settings use', async () => {
    const item = gateway.add({
      project: PROJECT,
      id: 42,
      title: 'x',
      tags: ['factory:plan'],
      description: 'Add an export.\n\n**Repo:** `contoso web`',
    });

    const decision = await intake.consider(item);

    expect(decision.action === 'queued' && decision.job.repo).toBe('Contoso Web');
  });

  it("refuses under the deployment's own name, written as plain text, when it has one", async () => {
    const named = new Intake(
      jobs,
      gateway,
      { isAllowedUser: (user) => user === 'owner@example.com', resolveRepo: () => null, enabledRepos: () => enabledRepos, allowsFactoryAuto: () => true, factoryName: async () => 'Acme_Forge [QA]' },
      createLogger('silent'),
    );
    const stranger = gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['factory:plan'], addedBy: 'stranger@example.com' });
    const noRepo = gateway.add({ project: PROJECT, id: 43, title: 'Add export', tags: ['factory:plan'], description: 'No repo is named here.' });
    const unknownRepo = gateway.add({ project: PROJECT, id: 44, title: 'Add export', tags: ['factory:refine'], description: 'Repo: Somewhere Else' });

    for (const item of [stranger, noRepo, unknownRepo]) {
      expect((await named.consider(item)).action).toBe('refused');
    }

    expect(gateway.comments.map((comment) => comment.markdown.split('\n')[0])).toEqual([
      'Acme\\_Forge \\[QA\\] did not start **plan**: stranger@example.com is not on the list of people allowed to trigger the factory.',
      'Acme\\_Forge \\[QA\\] did not start **plan**: neither the description nor, on a bug, the Repro Steps say which repo this work item is for.',
      'Acme\\_Forge \\[QA\\] did not start **refine**: the description names the repo "Somewhere Else", which is not switched on in the factory\'s settings for this project.',
    ]);
  });

  describe('a trigger on a work item tagged factory:auto', () => {
    it('is refused with a comment when the repo does not allow factory:auto, taking the trigger off and leaving factory:auto', async () => {
      autoAllowed = false;
      const item = gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['mvp', 'factory:auto', 'Factory:Plan'], description: 'Repo: contoso web' });

      expect(await intake.consider(item)).toEqual({ action: 'refused', reason: 'auto-not-allowed' });

      expect(autoAsked).toEqual([{ project: PROJECT, repo: 'Contoso Web' }]);
      expect(await jobs.list()).toEqual([]);
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:auto']);
      const comment = gateway.comments[0]?.markdown ?? '';
      expect(comment.split('\n')[0]).toBe('Sigil Factory did not start **plan**: this work item is tagged `factory:auto`, and the factory is set not to chain stages by itself for the repo "Contoso Web".');
      expect(comment).toContain('remove the `factory:auto` tag and add the `Factory:Plan` tag again');
    });

    it('is queued when the repo allows factory:auto', async () => {
      const item = gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['factory:auto', 'factory:plan'], description: 'Repo: Contoso Web' });

      expect(await intake.consider(item)).toMatchObject({ action: 'queued' });
      expect(autoAsked).toEqual([{ project: PROJECT, repo: 'Contoso Web' }]);
      expect(gateway.comments).toEqual([]);
    });

    it('is not asked about for a trigger without factory:auto, nor before the tag is let through and the repo is known', async () => {
      autoAllowed = false;
      gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['factory:plan'], description: 'Repo: Contoso Web' });
      gateway.add({ project: PROJECT, id: 43, title: 'x', tags: ['factory:auto', 'factory:plan'], description: 'Repo: Contoso Web', addedBy: 'stranger@example.com' });
      gateway.add({ project: PROJECT, id: 44, title: 'x', tags: ['factory:auto', 'factory:plan'], description: 'Repo: Elsewhere' });

      expect(await intake.consider(await gateway.getWorkItem(PROJECT, 42))).toMatchObject({ action: 'queued' });
      expect(await intake.consider(await gateway.getWorkItem(PROJECT, 43))).toEqual({ action: 'refused', reason: 'not-allowed' });
      expect(await intake.consider(await gateway.getWorkItem(PROJECT, 44))).toEqual({ action: 'refused', reason: 'repo-not-enabled' });
      expect(autoAsked).toEqual([]);
    });
  });

  it('refuses a work item that names no repo in its description or Repro Steps, and explains how to fix it', async () => {
    const item = gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['mvp', 'factory:plan'], type: 'Bug', description: 'Add an export button.', bug: { reproSteps: '1. Open the page.' } });

    expect(await intake.consider(item)).toEqual({ action: 'refused', reason: 'no-repo-reference' });

    expect(await jobs.list()).toEqual([]);
    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp']);
    const comment = gateway.comments[0]?.markdown;
    expect(comment).toContain('neither the description nor, on a bug, the Repro Steps say which repo this work item is for');
    expect(comment).toContain('Add a line such as `Repo: <name>` to the description (on a bug, to the Repro Steps), or a link to the repo');
    expect(comment).toContain('re-add the `factory:plan` tag');
    expect(comment).toContain('Repos switched on for this project: `Contoso Web`.');
  });

  it('refuses a work item that names a repo that is not switched on', async () => {
    const item = gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['factory:plan'], description: 'Repo: Contoso Labs' });

    expect(await intake.consider(item)).toEqual({ action: 'refused', reason: 'repo-not-enabled' });

    expect(gateway.tagsOf(PROJECT, 42)).toEqual([]);
    expect(gateway.comments[0]?.markdown).toContain('names the repo "Contoso Labs", which is not switched on');
  });

  describe('a Bug that names its repo in the Repro Steps, as the Scrum form has no Description', () => {
    /** Bug 413's Repro Steps, as the gateway reads them from the HTML (`ado/work-items.ts`): `Repo:&nbsp;Contoso Web` and the rest. */
    const reproSteps = 'Repo: Contoso Web\n\nReload the page, and occasionally the Test button has remnant pixels after the animation:';
    const bug = (id: number, tags: string[], description = '') => gateway.add({ project: PROJECT, id, title: 'Remnant pixels', tags, type: 'Bug', description, bug: { reproSteps } });

    it('is started by its tag, with who may start jobs asked for that repo', async () => {
      const decision = await intake.consider(bug(413, ['factory:triage']));

      expect(decision).toMatchObject({ action: 'queued', job: { workItemId: 413, workItemType: 'Bug', repo: 'Contoso Web', stage: 'triage' } });
      expect(asked).toEqual([{ project: PROJECT, repo: 'Contoso Web' }]);
      expect(gateway.comments).toEqual([]);
    });

    it('is started from the dashboard, from Slack and on the approval of its plan', async () => {
      bug(413, []);
      bug(414, []);
      const approved = bug(415, ['factory:awaiting-review']);
      const owner = { id: 'id-owner', name: 'owner@example.com', displayName: 'Owner', kind: 'person' as const };

      expect(await intake.startStage(PROJECT, 413, 'triage', 'ana')).toMatchObject({ repo: 'Contoso Web' });
      expect(await intake.startFromChat(PROJECT, 414, 'plan', 'owner@example.com')).toMatchObject({ repo: 'Contoso Web' });
      expect(await intake.isAllowedApprover(owner, approved)).toBe(true);
      expect(await intake.startOnApproval(approved, owner)).toMatchObject({ action: 'queued', job: { repo: 'Contoso Web' } });
    });

    it('takes the repo its description names over the one in its Repro Steps', async () => {
      const decision = await intake.consider(bug(413, ['factory:triage'], 'Repo: Somewhere Else'));

      expect(decision).toEqual({ action: 'refused', reason: 'repo-not-enabled' });
      expect(gateway.comments[0]?.markdown).toContain('the description names the repo "Somewhere Else"');
    });

    it('says the Repro Steps name a repo that is not switched on, and where to correct it', async () => {
      const item = gateway.add({ project: PROJECT, id: 413, title: 'x', tags: ['factory:triage'], type: 'Bug', description: '', bug: { reproSteps: 'Repo: Somewhere Else' } });

      expect(await intake.consider(item)).toEqual({ action: 'refused', reason: 'repo-not-enabled' });
      expect(gateway.comments[0]?.markdown).toContain('the Repro Steps name the repo "Somewhere Else", which is not switched on');
      expect(gateway.comments[0]?.markdown).toContain('Correct the name in the Repro Steps');
      await expect(intake.startStage(PROJECT, 413, 'triage', 'ana')).rejects.toMatchObject({ kind: 'invalid', message: expect.stringMatching(/^The Repro Steps name the repo "Somewhere Else"/) });
    });
  });

  it('says so when no repo is switched on at all', async () => {
    enabledRepos = [];
    const item = gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['factory:plan'], description: 'No repo here.' });

    await intake.consider(item);

    expect(gateway.comments[0]?.markdown).toContain('No repo is switched on for this project yet.');
  });

  it('leaves the item for the next poll when it changed during the claim', async () => {
    const item = gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['factory:plan'] });
    gateway.conflictOnNextSetTags = true;

    expect(await intake.consider(item)).toEqual({ action: 'ignored', reason: 'conflict' });

    expect(await jobs.list()).toEqual([]);
    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['factory:plan']);
  });

  describe('implement started on the approval of a plan', () => {
    const owner = { id: 'id-owner', name: 'owner@example.com', displayName: 'Owner', kind: 'person' as const };
    const stranger = { ...owner, id: 'id-stranger', name: 'stranger@example.com' };

    it('claims the work item and queues implement under the approver, as if they had added factory:implement', async () => {
      const item = gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['mvp', 'factory:awaiting-review'] });

      const decision = await intake.startOnApproval(item, owner);

      expect(decision).toMatchObject({ action: 'queued', job: { stage: 'implement', repo: 'Contoso Web', triggeredBy: 'owner@example.com', triggerTag: 'factory:implement' } });
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:implementing']);
      expect(gateway.comments).toEqual([]);
    });

    it('leaves alone a work item that is busy, changed during the claim, or names no repo that is switched on', async () => {
      const running = gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['factory:reviewing'] });
      const noRepo = gateway.add({ project: PROJECT, id: 43, title: 'x', tags: ['factory:awaiting-review'], description: 'Just words.' });
      const offRepo = gateway.add({ project: PROJECT, id: 44, title: 'x', tags: ['factory:awaiting-review'], description: 'Repo: Somewhere Else' });
      const changed = gateway.add({ project: PROJECT, id: 45, title: 'x', tags: ['factory:awaiting-review'] });

      expect(await intake.startOnApproval(running, owner)).toEqual({ action: 'ignored', reason: 'active-job' });
      expect(await intake.startOnApproval(noRepo, owner)).toEqual({ action: 'refused', reason: 'no-repo-reference' });
      expect(await intake.startOnApproval(offRepo, owner)).toEqual({ action: 'refused', reason: 'repo-not-enabled' });
      gateway.conflictOnNextSetTags = true;
      expect(await intake.startOnApproval(changed, owner)).toEqual({ action: 'ignored', reason: 'conflict' });

      expect(await jobs.list()).toEqual([]);
      expect(gateway.comments).toEqual([]);
    });

    it('asks whether the approver may start jobs for the repo the work item names, and says no where it names none', async () => {
      const item = gateway.add({ project: PROJECT, id: 42, title: 'x', tags: [] });
      const noRepo = gateway.add({ project: PROJECT, id: 43, title: 'x', tags: [], description: 'Just words.' });

      expect(await intake.isAllowedApprover(owner, item)).toBe(true);
      expect(await intake.isAllowedApprover(stranger, item)).toBe(false);
      expect(await intake.isAllowedApprover(owner, noRepo)).toBe(false);
      expect(asked).toEqual([
        { project: PROJECT, repo: 'Contoso Web' },
        { project: PROJECT, repo: 'Contoso Web' },
      ]);
    });

    it('queues implement under the person who approved it in Slack, when it is started for them', async () => {
      const item = gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['factory:awaiting-review'] });
      expect(await intake.startOnApproval(item, owner, 'owner@example.com (Slack)')).toMatchObject({ action: 'queued', job: { triggeredBy: 'owner@example.com (Slack)' } });
    });
  });

  describe('started from a button in Slack', () => {
    it('queues the stage as the person who pressed, by the email they were matched by, held to the list for the repo', async () => {
      gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: ['factory:awaiting-review'] });

      const job = await intake.startFromChat(PROJECT, 42, 'review', 'owner@example.com');

      expect(job).toMatchObject({ stage: 'review', repo: 'Contoso Web', status: 'queued', triggeredBy: 'owner@example.com (Slack)', triggerTag: 'factory:review' });
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['factory:reviewing']);
      expect(asked).toEqual([{ project: PROJECT, repo: 'Contoso Web' }]);
    });

    it('refuses someone not on the list, a busy work item, and one that names no repo switched on, changing nothing', async () => {
      gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['factory:awaiting-review'] });
      gateway.add({ project: PROJECT, id: 43, title: 'x', tags: ['factory:reviewing'] });
      gateway.add({ project: PROJECT, id: 44, title: 'x', tags: [], description: 'Just words.' });
      gateway.add({ project: PROJECT, id: 45, title: 'x', tags: [], description: 'Repo: Somewhere Else' });

      await expect(intake.startFromChat(PROJECT, 42, 'review', 'stranger@example.com')).rejects.toMatchObject({ kind: 'invalid', message: 'stranger@example.com is not on the list of people allowed to start jobs for Contoso Web.' });
      await expect(intake.startFromChat(PROJECT, 43, 'review', 'owner@example.com')).rejects.toMatchObject({ kind: 'conflict' });
      await expect(intake.startFromChat(PROJECT, 44, 'review', 'owner@example.com')).rejects.toMatchObject({ kind: 'invalid', message: expect.stringContaining('the Repro Steps say which repo') });
      await expect(intake.startFromChat(PROJECT, 45, 'review', 'owner@example.com')).rejects.toMatchObject({ kind: 'invalid', message: expect.stringContaining('"Somewhere Else"') });
      gateway.conflictOnNextSetTags = true;
      await expect(intake.startFromChat(PROJECT, 42, 'review', 'owner@example.com')).rejects.toMatchObject({ kind: 'conflict', message: 'The work item was changed in Azure DevOps just now. Try again.' });

      expect(await jobs.list()).toEqual([]);
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['factory:awaiting-review']);
    });
  });

  describe("telling the factory's own changes", () => {
    const app = { id: 'APP-ID', name: 'Sigil Factory', displayName: 'Sigil Factory', kind: 'app' as const };

    it("knows its app while it signs in as the service principal, and nobody's change as its own with a token", async () => {
      const as = (credential: 'pat' | 'service-principal') =>
        new Intake(jobs, gateway, { isAllowedUser: () => false, resolveRepo: () => null, enabledRepos: () => [], allowsFactoryAuto: () => true, factoryIdentity: async () => ({ credential, identity: { id: 'app-id', name: 'Sigil Factory', kind: 'app' } }) }, createLogger('silent'));
      expect(await as('service-principal').isFactoryApprover(app)).toBe(true);
      expect(await as('service-principal').isFactoryApprover({ ...app, id: 'other-app' })).toBe(false);
      expect(await as('service-principal').isFactoryApprover({ ...app, kind: 'person' })).toBe(false);
      expect(await as('pat').isFactoryApprover(app)).toBe(false);
      // Told nothing of who it is, it knows nothing as its own.
      expect(await intake.isFactoryApprover(app)).toBe(false);
    });
  });

  describe('a job that cannot be stored after the work item was claimed', () => {
    /** Jobs that cannot be written, as when the disk is full. */
    class UnwritableJobs extends JobRepository {
      override async create(): Promise<never> {
        throw new Error('SQLITE_FULL: database or disk is full');
      }
    }
    const failing = () => new Intake(new UnwritableJobs(handle.db), gateway, { isAllowedUser: () => true, resolveRepo: () => 'Contoso Web', enabledRepos: () => ['Contoso Web'], allowsFactoryAuto: () => true }, createLogger('silent'));

    it('gives a tagged item its tags back, trigger included, so that the next poll tries again', async () => {
      const item = gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['mvp', 'factory:plan'] });

      await expect(failing().consider(item)).rejects.toThrow('SQLITE_FULL');

      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:plan']);
      expect(await jobs.list()).toEqual([]);
    });

    it('gives an item started from the dashboard its tags back, with no running tag left on it', async () => {
      gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['mvp', 'factory:awaiting-review'] });

      await expect(failing().startStage(PROJECT, 42, 'implement', 'ana')).rejects.toThrow('SQLITE_FULL');

      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:awaiting-review']);
    });

    /** `setTags` from its `from`th call on, one call in each test being the claim, fails with what `failure` makes. */
    const failSetTagsFrom = (from: number, failure: () => Error) => {
      const original = gateway.setTags.bind(gateway);
      let calls = 0;
      gateway.setTags = async (...args) => {
        calls += 1;
        if (calls >= from) {
          throw failure();
        }
        return original(...args);
      };
    };
    const NOT_QUEUED =
      "Sigil Factory could not queue the **plan** stage: its job could not be stored, and the work item's tags could not be put back as they were.\n\nIf the work item still has the `factory:planning` tag, remove it. Then add the `factory:plan` tag again to try again.";

    it('keeps an edit made since the claim, giving the tags back at the revision read again', async () => {
      const item = gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['mvp', 'factory:plan'] });
      /** A person adds a tag while the job is being stored, which then fails. */
      class EditedMeanwhile extends JobRepository {
        override async create(): Promise<never> {
          const current = await gateway.getWorkItem(PROJECT, 42);
          await gateway.setTags(PROJECT, 42, current.rev, [...current.tags, 'urgent']);
          throw new Error('SQLITE_FULL: database or disk is full');
        }
      }
      const intakeEdited = new Intake(new EditedMeanwhile(handle.db), gateway, { isAllowedUser: () => true, resolveRepo: () => 'Contoso Web', enabledRepos: () => ['Contoso Web'], allowsFactoryAuto: () => true }, createLogger('silent'));

      await expect(intakeEdited.consider(item)).rejects.toThrow('SQLITE_FULL');

      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'urgent', 'factory:plan']);
      expect(gateway.comments).toEqual([]);
    });

    it.each([
      ['Azure DevOps cannot be reached', () => new Error('Azure DevOps is unavailable')],
      ['the work item keeps changing', () => new RevisionConflictError(PROJECT, 42)],
    ])('says so on the work item when the tags cannot be given back because %s, and still reports the failure', async (_why, failure) => {
      const item = gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['factory:plan'] });
      failSetTagsFrom(2, failure);

      await expect(failing().consider(item)).rejects.toThrow('SQLITE_FULL');

      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['factory:planning']);
      expect(await jobs.list()).toEqual([]);
      expect(gateway.comments).toEqual([{ id: 42, markdown: NOT_QUEUED }]);
    });

    it('says which tag to add for a start from the dashboard whose tags cannot be given back', async () => {
      gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['mvp'] });
      failSetTagsFrom(2, () => new Error('Azure DevOps is unavailable'));

      await expect(failing().startStage(PROJECT, 42, 'implement', 'ana')).rejects.toThrow('SQLITE_FULL');

      expect(gateway.comments.map((comment) => comment.markdown.split('\n').at(-1))).toEqual(['If the work item still has the `factory:implementing` tag, remove it. Then add the `factory:implement` tag again to try again.']);
    });

    it('still reports why the job could not be stored when the comment cannot be posted either', async () => {
      const item = gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['factory:plan'] });
      failSetTagsFrom(2, () => new Error('Azure DevOps is unavailable'));
      gateway.addComment = () => Promise.reject(new Error('Azure DevOps is unavailable'));

      await expect(failing().consider(item)).rejects.toThrow('SQLITE_FULL');

      // The running tag stays for the stuck-tag repair, which takes it off and comments later.
      expect(gateway.tagsOf(PROJECT, 42)).toEqual(['factory:planning']);
    });
  });

  it('leaves the trigger where it is, and queues nothing, when the work item cannot be claimed', async () => {
    const item = gateway.add({ project: PROJECT, id: 42, title: 'x', tags: ['mvp', 'factory:plan'] });
    gateway.setTags = () => Promise.reject(new Error('Azure DevOps is unavailable'));

    await expect(intake.consider(item)).rejects.toThrow('Azure DevOps is unavailable');

    expect(gateway.tagsOf(PROJECT, 42)).toEqual(['mvp', 'factory:plan']);
    expect(await jobs.list()).toEqual([]);
    expect(gateway.comments).toEqual([]);
  });
});
