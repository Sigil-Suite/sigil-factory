// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateKey } from '../credentials/crypto.js';
import { CredentialStore } from '../credentials/store.js';
import type { DbHandle } from '../db/client.js';
import { JobRepository } from '../db/jobs.js';
import { PullRequestRecords } from '../db/pull-requests.js';
import { openTestDatabase } from '../db/testing.js';
import { fakePerson, FakePullRequestGateway, FakeWorkItemGateway } from '../orchestrator/fakes.js';
import { prepareRecord, readFactoryVersion, storedSecrets, type RecordSources } from './export.js';

const PRINCIPAL = JSON.stringify({ version: 1, tenantId: 'tenant', clientId: 'client', method: 'secret', secret: 'Abc8Q~principal-secret-value' });

describe('exporting a record', () => {
  let handle: DbHandle;
  let key: Buffer;

  beforeEach(async () => {
    handle = await openTestDatabase();
    key = generateKey();
  });

  afterEach(() => handle.close());

  describe('the stored credentials it is checked for', () => {
    it('decrypts each, the service principal down to its secret', async () => {
      const store = new CredentialStore(handle.db, key);
      await store.set('claude-api-key', 'sk-ant-api-0123456789');
      await store.set('azure-devops-service-principal', PRINCIPAL);
      expect(await storedSecrets(handle.db, store)).toEqual([
        { name: 'azure-devops-service-principal', values: ['Abc8Q~principal-secret-value'] },
        { name: 'claude-api-key', values: ['sk-ant-api-0123456789'] },
      ]);
    });

    it('names a credential it cannot read, with why, and never its value', async () => {
      await new CredentialStore(handle.db, generateKey()).set('azure-devops-pat', 'pat-from-another-key-0123');
      const secrets = await storedSecrets(handle.db, new CredentialStore(handle.db, key));
      expect(secrets).toEqual([{ name: 'azure-devops-pat', unreadable: expect.stringContaining('was stored with a different master key') }]);
      expect(JSON.stringify(secrets)).not.toContain('pat-from-another-key');
      expect(await storedSecrets(handle.db, null)).toEqual([{ name: 'azure-devops-pat', unreadable: 'no master key is configured' }]);
    });

    it('has nothing to check when none is stored, with or without a master key', async () => {
      expect(await storedSecrets(handle.db, null)).toEqual([]);
    });

    it('refuses the export while a stored credential cannot be read', async () => {
      const jobs = new JobRepository(handle.db);
      await jobs.create({ project: 'Contoso Labs', workItemId: 42, repo: 'Contoso Web', stage: 'plan', triggeredBy: 'ana', triggerTag: 'factory:plan', triggeredAt: 1 });
      await new CredentialStore(handle.db, key).set('claude-api-key', 'sk-ant-api-0123456789');

      const prepared = await prepareRecord({ db: handle.db, credentials: null, factoryVersion: () => ({ version: '1.2.3', commit: 'abc' }) }, { project: 'Contoso Labs', workItemId: 42 }, 'ana');
      expect(prepared).toEqual({ ok: false, status: 409, error: expect.stringMatching(/^The record was not exported: the stored credential "claude-api-key" could not be read \(no master key is configured\)/) });

      const allowed = await prepareRecord({ db: handle.db, credentials: new CredentialStore(handle.db, key), factoryVersion: () => ({ version: '1.2.3', commit: 'abc' }), now: () => Date.UTC(2026, 10, 26) }, { project: 'Contoso Labs', workItemId: 42 }, 'ana');
      expect(allowed.ok && JSON.parse(allowed.record.content)).toMatchObject({ factory: { version: '1.2.3', commit: 'abc' }, exported: { at: '2026-11-26T00:00:00.000Z', by: 'ana' } });
    });
  });

  describe('what it reads from Azure DevOps', () => {
    const SUBJECT = { project: 'Contoso Labs', workItemId: 42 };
    const ana = fakePerson('ana@example.com');

    /** A work item with a job and a pull request on record, its plans in Azure DevOps, and the record of it exported with `azureDevOps`. */
    async function exported(azureDevOps: (gateway: FakeWorkItemGateway, pullRequests: FakePullRequestGateway) => RecordSources['azureDevOps']) {
      await new JobRepository(handle.db).create({ project: 'Contoso Labs', workItemId: 42, repo: 'Contoso Web', stage: 'plan', triggeredBy: 'ana', triggerTag: 'factory:plan', triggeredAt: 1 });
      await new PullRequestRecords(handle.db).recordOpened({ project: 'Contoso Labs', repo: 'Contoso Web', pullRequestId: 7, workItemId: 42, branch: 'factory/wi-42' });
      const gateway = new FakeWorkItemGateway();
      gateway.add({ project: 'Contoso Labs', id: 42, title: 'Add export', tags: [] });
      const plan = await gateway.createChild('Contoso Labs', 42, { type: 'Plan', title: 'Plan: Add export', markdown: '1. Add it.', tags: ['factory:plan-item'] });
      gateway.movePlan('Contoso Labs', plan.id, 'Approved', ana);
      const fallback = await gateway.createChild('Contoso Labs', 42, { type: 'Task', title: 'Plan: Add export', markdown: '1. Add it.', tags: ['factory:plan-item'] });
      await gateway.createChild('Contoso Labs', 42, { type: 'Task', title: 'Write the docs', markdown: 'A proposed task.', tags: [] });
      const pullRequests = new FakePullRequestGateway();
      pullRequests.status = 'completed';
      pullRequests.reviewers.push({ id: 'id-ben', name: 'Ben', uniqueName: 'ben@example.com', vote: 10 });
      pullRequests.closedBy = { by: { id: 'id-ben', name: 'Ben', uniqueName: 'ben@example.com' }, at: '2026-11-25T10:00:00.000Z' };
      const prepared = await prepareRecord(
        { db: handle.db, credentials: null, factoryVersion: () => ({ version: '1.2.3', commit: 'abc' }), now: () => Date.UTC(2026, 10, 26), azureDevOps: azureDevOps(gateway, pullRequests) },
        SUBJECT,
        'ana',
      );
      return { record: prepared.ok ? JSON.parse(prepared.record.content) : prepared, plan, fallback };
    }

    it("holds the plans of the project's type and the Tasks a plan fell back to, each with its history, and each pull request's reviewers and who closed it", async () => {
      const { record, plan, fallback } = await exported((gateway, pullRequests) => ({ gateway: { childrenOfType: gateway.childrenOfType.bind(gateway), changes: gateway.changes.bind(gateway), getState: pullRequests.getState.bind(pullRequests) }, planType: () => 'Plan' }));

      expect(record.azureDevOps).toMatchObject({
        read: true,
        at: '2026-11-26T00:00:00.000Z',
        plans: [
          { id: plan.id, type: 'Plan', state: 'Approved', approvals: [{ rev: 2, by: 'ana@example.com' }], revisions: [{ rev: 1, state: { from: null, to: 'Draft' } }, { rev: 2, state: { from: 'Draft', to: 'Approved' } }] },
          { id: fallback.id, type: 'Task', approvals: [] },
        ],
        pullRequests: [{ pullRequestId: 7, status: 'completed', reviewers: [{ name: 'Ben', uniqueName: 'ben@example.com', vote: 10 }], closed: { by: 'ben@example.com', at: '2026-11-25T10:00:00.000Z' } }],
      });
      expect(record.azureDevOps.plans).toHaveLength(2);
    });

    it('reads the Tasks once where the plan type is Task itself', async () => {
      const { record } = await exported((gateway, pullRequests) => ({ gateway: { childrenOfType: gateway.childrenOfType.bind(gateway), changes: gateway.changes.bind(gateway), getState: pullRequests.getState.bind(pullRequests) }, planType: () => 'task' }));
      expect(record.azureDevOps.plans.map((entry: { type: string; title: string }) => [entry.type, entry.title])).toEqual([
        ['Task', 'Plan: Add export'],
        ['Task', 'Write the docs'],
      ]);
    });

    it('says why nothing was read when Azure DevOps cannot be reached, or fails part way, and is still exported', async () => {
      const unavailable = await exported(() => ({ unavailable: 'the factory is not running, so it has no connection to Azure DevOps' }));
      expect(unavailable.record.azureDevOps).toEqual({ read: false, why: 'Azure DevOps was not read: the factory is not running, so it has no connection to Azure DevOps' });
      handle.close();
      handle = await openTestDatabase();

      const failed = await exported((gateway, pullRequests) => {
        pullRequests.unreadable = true;
        return { gateway: { childrenOfType: gateway.childrenOfType.bind(gateway), changes: gateway.changes.bind(gateway), getState: pullRequests.getState.bind(pullRequests) }, planType: () => 'Plan' };
      });
      expect(failed.record.azureDevOps).toEqual({ read: false, why: "Azure DevOps could not be read, so the plans' history and the pull requests' reviewers are not in the record: Pull request 7 could not be read" });
    });
  });

  describe("the factory's version", () => {
    let root: string;

    beforeEach(() => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-version-'));
    });

    afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

    it('comes from the install package, with the commit it was built from', () => {
      fs.writeFileSync(path.join(root, 'sigil-factory-package.json'), JSON.stringify({ name: 'sigil-factory', version: '0.3.0', commit: '0123abcd' }));
      fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '0.1.0' }));
      expect(readFactoryVersion(root)).toEqual({ version: '0.3.0', commit: '0123abcd' });
    });

    it('comes from package.json in a checkout, which says no commit, and is unknown where neither is', () => {
      fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '0.1.0' }));
      expect(readFactoryVersion(root)).toEqual({ version: '0.1.0', commit: null });
      fs.rmSync(path.join(root, 'package.json'));
      expect(readFactoryVersion(root)).toEqual({ version: null, commit: null });
    });
  });
});
