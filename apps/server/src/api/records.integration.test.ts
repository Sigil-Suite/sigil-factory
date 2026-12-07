// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { JobDetailView, RecordExport } from '@sigil-factory/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { Accounts } from '../auth/accounts.js';
import { CSRF_HEADER } from '../auth/http.js';
import { TEST_PASSWORD_COST } from '../auth/testing.js';
import { totpCode, totpStep } from '../auth/totp.js';
import { generateKey } from '../credentials/crypto.js';
import { CredentialStore } from '../credentials/store.js';
import { AuditLog } from '../db/audit.js';
import type { DbHandle } from '../db/client.js';
import { defaultJobSettings } from '../db/job-settings.js';
import { JobRepository } from '../db/jobs.js';
import { PullRequestRecords } from '../db/pull-requests.js';
import { auditLog } from '../db/schema.js';
import { SettingsRepository } from '../db/settings.js';
import { openTestDatabase } from '../db/testing.js';
import type { Factory } from '../factory.js';
import { createLogger } from '../logger.js';
import { fakePerson, FakePullRequestGateway, FakeWorkItemGateway } from '../orchestrator/fakes.js';
import type { ChangeRecord } from '../records/record.js';
import { RECORD_SHA256_HEADER } from './records.js';

const PASSWORD = 'correct horse battery';
const PROJECT = 'Contoso Labs';
const REPO = 'Contoso Web';
const API_KEY = 'sk-ant-api-test-0123456789abcdef';
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
/** The checkout's own `package.json`, which a checkout's factory takes its version from. */
const manifest = JSON.parse(fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../package.json'), 'utf8')) as { version: string };

describe('the record of a change', () => {
  let handle: DbHandle;
  let accounts: Accounts;
  let store: CredentialStore;
  let jobs: JobRepository;
  let app: FastifyInstance;
  let cookies: Record<string, string>;

  const signIn = async (username: string, role: 'admin' | 'operator' | 'viewer') => {
    const { totpSecret } = await accounts.create(username, PASSWORD, role);
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-in',
      payload: { username, password: PASSWORD, code: totpCode(totpSecret, totpStep(Date.now())) },
      headers: { [CSRF_HEADER]: '1' },
    });
    cookies[username] = String(response.headers['set-cookie']).split(';')[0]!;
  };
  const exportRecord = (payload: object, as = 'olga') => app.inject({ method: 'POST', url: '/api/records/export', payload, headers: { cookie: cookies[as]!, [CSRF_HEADER]: '1' } });
  const audited = async (action: string) => (await handle.db.select().from(auditLog)).filter((row) => row.action === action);

  /** A job of the work item that ran and finished, told what it was told, with a transcript. */
  const ranJob = async (stage: 'plan' | 'implement' | 'review', changes: { pullRequestId?: number; workItemId?: number; transcript?: unknown[] } = {}) => {
    const job = await jobs.create({ project: PROJECT, workItemId: changes.workItemId ?? 42, workItemTitle: 'Add export', repo: REPO, stage, triggeredBy: 'ana@example.com', triggerTag: `factory:${stage}`, triggeredAt: Date.now() });
    await jobs.claimNext();
    await jobs.recordSettings(job.id, { ...defaultJobSettings(), verifyCommands: ['npm test'] });
    await jobs.recordInstructions(job.id, { instructions: `You are the ${stage} stage.`, task: `Work item 42 is ready for the ${stage} stage.` });
    await jobs.appendEvent(job.id, 'init', { model: 'claude-opus-5-5', claudeCodeVersion: '2.1.330' });
    for (const payload of changes.transcript ?? [{ content: [{ type: 'text', text: 'Done.' }] }]) {
      await jobs.appendEvent(job.id, 'assistant', payload);
    }
    await jobs.recordResultComment(job.id, `## ${stage}\n\nDone.`);
    return jobs.finish(job.id, { status: 'succeeded', pullRequestId: changes.pullRequestId, model: 'claude-opus-5-5', costUsd: 0.5 });
  };

  beforeEach(async () => {
    handle = await openTestDatabase();
    const masterKey = generateKey();
    accounts = new Accounts(handle.db, masterKey, Date.now, TEST_PASSWORD_COST);
    store = new CredentialStore(handle.db, masterKey);
    jobs = new JobRepository(handle.db);
    cookies = {};
    // No factory is given: a record is exported from what is stored, whether or not the factory runs.
    app = buildApp({ db: handle.db, logger: createLogger('silent'), credentials: store, accounts });
    await signIn('olga', 'operator');
  });

  afterEach(async () => {
    await app.close();
    handle.close();
  });

  it('is closed to anyone who is not signed in, and refused to a viewer', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/records/export', payload: { project: PROJECT, workItemId: 42 }, headers: { [CSRF_HEADER]: '1' } })).statusCode).toBe(401);

    await ranJob('plan');
    await signIn('vic', 'viewer');
    const refused = await exportRecord({ project: PROJECT, workItemId: 42 }, 'vic');
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toEqual({ error: 'Your account can only view. Ask an administrator to do this, or to make you an operator.' });
    expect(await audited('export.record')).toEqual([]);
  });

  it('gives an operator and an administrator the whole record of a work item, with its hash in its name, a header and the answer', async () => {
    await signIn('ada', 'admin');
    const plan = await ranJob('plan');
    const implement = await ranJob('implement', { pullRequestId: 7 });
    await ranJob('plan', { workItemId: 43 });
    const audit = new AuditLog(handle.db);
    await audit.record({ actor: 'factory', action: 'factory.comment', target: `${PROJECT}#42`, detail: { characters: 10 } });
    await audit.record({ actor: 'factory', action: 'factory.comment', target: `${PROJECT}#43`, detail: { characters: 10 } });
    await audit.record({ actor: 'ben', action: 'job.cancel', target: implement.id });

    for (const as of ['olga', 'ada']) {
      const response = await exportRecord({ project: PROJECT, workItemId: 42 }, as);
      expect(response.statusCode).toBe(200);
      const answer = response.json() as RecordExport;
      expect(answer.sha256).toBe(sha256(answer.content));
      expect(response.headers[RECORD_SHA256_HEADER]).toBe(answer.sha256);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(answer.bytes).toBe(Buffer.byteLength(answer.content, 'utf8'));
      expect(answer.fileName).toBe(`sigil-factory-record-contoso-labs-work-item-42-${answer.sha256.slice(0, 12)}.json`);

      const record = JSON.parse(answer.content) as ChangeRecord;
      expect(record).toMatchObject({ format: 1, kind: 'work-item', subject: { project: PROJECT, workItemId: 42 }, exported: { by: as }, factory: { name: 'Sigil Factory', version: manifest.version, commit: null }, notes: [] });
      expect(record.jobs.map((job) => job.id)).toEqual([plan.id, implement.id]);
      expect(record.jobs[1]).toMatchObject({
        stage: 'implement',
        pullRequestId: 7,
        claudeCodeVersion: '2.1.330',
        commands: { setup: [], verification: ['npm test'] },
        postedResult: '## implement\n\nDone.',
        told: { kept: true, instructions: sha256('You are the implement stage.'), task: sha256('Work item 42 is ready for the implement stage.') },
      });
      expect(record.texts[sha256('You are the plan stage.')]).toBe('You are the plan stage.');
      // No factory runs here, so nothing was read from Azure DevOps, and the record says why.
      expect(record.azureDevOps).toEqual({ read: false, why: 'Azure DevOps was not read: the factory is not running, so it has no connection to Azure DevOps' });
      expect(record.audit.filter((entry) => entry.action !== 'export.record').map((entry) => [entry.action, entry.target])).toEqual([
        ['factory.comment', `${PROJECT}#42`],
        ['job.cancel', implement.id],
      ]);
    }

    // Each export is recorded with who, what, the hash and the size; and a later export holds the earlier ones.
    const exports = await audited('export.record');
    expect(exports.map((row) => [row.actor, row.target])).toEqual([
      ['olga', `${PROJECT}#42`],
      ['ada', `${PROJECT}#42`],
    ]);
    const last = (await exportRecord({ project: PROJECT, workItemId: 42 })).json() as RecordExport;
    expect((JSON.parse(last.content) as ChangeRecord).audit.filter((entry) => entry.action === 'export.record')).toHaveLength(2);
    expect((await audited('export.record'))[2]!.detail).toEqual({ project: PROJECT, workItemId: 42, file: last.fileName, sha256: last.sha256, bytes: last.bytes, jobs: 2 });
  });

  it("reads the plans and the pull requests through the running factory's connection, in the plan type the project's settings name", async () => {
    await new SettingsRepository(handle.db).addRepo(PROJECT, REPO);
    await new SettingsRepository(handle.db).setOverrides({ project: PROJECT }, { planWorkItemType: 'Implementation Plan' });
    await ranJob('implement', { pullRequestId: 7 });
    await new PullRequestRecords(handle.db).recordOpened({ project: PROJECT, repo: REPO, pullRequestId: 7, workItemId: 42, branch: 'factory/wi-42' });
    const gateway = new FakeWorkItemGateway();
    gateway.types = ['Bug', 'Task', 'Implementation Plan'];
    gateway.add({ project: PROJECT, id: 42, title: 'Add export', tags: [] });
    const plan = await gateway.createChild(PROJECT, 42, { type: 'Implementation Plan', title: 'Plan: Add export', markdown: '1. Add it.', tags: ['factory:plan-item'] });
    gateway.movePlan(PROJECT, plan.id, 'Approved', fakePerson('ana@example.com'));
    const pullRequests = new FakePullRequestGateway();
    const factory = { azureDevOps: { childrenOfType: gateway.childrenOfType.bind(gateway), changes: gateway.changes.bind(gateway), getState: pullRequests.getState.bind(pullRequests) }, stop: async () => undefined } as unknown as Factory;
    await app.close();
    app = buildApp({ db: handle.db, logger: createLogger('silent'), credentials: store, accounts, factory: { started: true, factory } });
    await signIn('ben', 'operator');

    const response = await exportRecord({ project: PROJECT, workItemId: 42 }, 'ben');

    expect(response.statusCode).toBe(200);
    const record = JSON.parse((response.json() as RecordExport).content) as ChangeRecord;
    expect(record.azureDevOps).toMatchObject({ read: true, plans: [{ id: plan.id, type: 'Implementation Plan', approvals: [{ rev: 2, by: 'ana@example.com' }] }], pullRequests: [{ pullRequestId: 7, status: 'active', closed: null }] });
  });

  it('gives the record of a pull request the factory opened, with only the jobs that touched it', async () => {
    await ranJob('plan');
    const implement = await ranJob('implement', { pullRequestId: 7 });
    await new PullRequestRecords(handle.db).recordOpened({ project: PROJECT, repo: REPO, pullRequestId: 7, workItemId: 42, branch: 'factory/wi-42' });
    const review = await ranJob('review', { pullRequestId: 7 });

    const response = await exportRecord({ project: PROJECT, repo: REPO, pullRequestId: 7 });
    expect(response.statusCode).toBe(200);
    const answer = response.json() as RecordExport;
    expect(answer.fileName).toBe(`sigil-factory-record-contoso-labs-contoso-web-pull-request-7-${answer.sha256.slice(0, 12)}.json`);
    const record = JSON.parse(answer.content) as ChangeRecord;
    expect(record).toMatchObject({ kind: 'pull-request', subject: { project: PROJECT, repo: REPO, pullRequestId: 7, workItemId: 42, branch: 'factory/wi-42', status: 'active' } });
    expect(record.jobs.map((job) => job.id)).toEqual([implement.id, review.id]);
    expect((await audited('export.record')).map((row) => row.target)).toEqual([`${PROJECT}/${REPO}!7`]);
  });

  it('says so when the factory has nothing for the subject, and checks what it is asked for', async () => {
    await ranJob('implement', { pullRequestId: 7 });
    expect((await exportRecord({ project: PROJECT, workItemId: 99 })).json()).toEqual({ error: `The factory has no jobs for work item 99 in ${PROJECT}.` });
    const notOpened = await exportRecord({ project: PROJECT, repo: REPO, pullRequestId: 7 });
    expect(notOpened.statusCode).toBe(404);
    expect(notOpened.json()).toEqual({ error: `The factory did not open pull request 7 of ${REPO} in ${PROJECT}, so it keeps no record of it.` });
    const bad = await exportRecord({ project: PROJECT });
    expect(bad.statusCode).toBe(400);
    expect(await audited('export.record')).toEqual([]);
  });

  it('refuses a record that holds a stored credential’s value, naming the credential and never the value', async () => {
    await store.set('claude-api-key', API_KEY);
    await ranJob('implement', { transcript: [{ content: [{ type: 'text', text: `The key is ${API_KEY}.` }] }] });

    const refused = await exportRecord({ project: PROJECT, workItemId: 42 });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatch(/^The record was not exported: it contains the value of the stored credential "claude-api-key"\./);
    expect(refused.body).not.toContain(API_KEY);
    expect(await audited('export.record')).toEqual([]);
  });

  it('exports a record that holds no stored credential, with credentials stored', async () => {
    await store.set('claude-api-key', API_KEY);
    await ranJob('plan');
    expect((await exportRecord({ project: PROJECT, workItemId: 42 })).statusCode).toBe(200);
  });

  it('shows what the agent was told on the job, to a viewer too, and says why a job has none', async () => {
    const told = await ranJob('plan');
    const old = await jobs.create({ project: PROJECT, workItemId: 42, repo: REPO, stage: 'plan', triggeredBy: 'ana', triggerTag: 'factory:plan', triggeredAt: 1 });
    await signIn('vic', 'viewer');

    const view = (await app.inject({ method: 'GET', url: `/api/jobs/${told.id}`, headers: { cookie: cookies.vic! } })).json() as JobDetailView;
    expect(view.told).toEqual({
      kept: true,
      instructions: { sha256: sha256('You are the plan stage.'), text: 'You are the plan stage.' },
      task: { sha256: sha256('Work item 42 is ready for the plan stage.'), text: 'Work item 42 is ready for the plan stage.' },
    });
    const queued = (await app.inject({ method: 'GET', url: `/api/jobs/${old.id}`, headers: { cookie: cookies.vic! } })).json() as JobDetailView;
    expect(queued.told).toEqual({ kept: false, why: 'The job has not started, so its agent has been told nothing yet.' });
  });
});
