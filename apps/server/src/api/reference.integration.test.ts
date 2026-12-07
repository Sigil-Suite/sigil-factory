// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { STAGES, type ReferenceRunDetailView, type ReferenceRunsView, type ValidationView } from '@sigil-factory/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { Accounts } from '../auth/accounts.js';
import { CSRF_HEADER } from '../auth/http.js';
import { TEST_PASSWORD_COST } from '../auth/testing.js';
import { totpCode, totpStep } from '../auth/totp.js';
import { generateKey } from '../credentials/crypto.js';
import { CredentialStore } from '../credentials/store.js';
import type { DbHandle } from '../db/client.js';
import { JobRepository } from '../db/jobs.js';
import { jobs } from '../db/schema.js';
import { SettingsRepository } from '../db/settings.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';
import { readFactoryVersion } from '../records/export.js';
import { NOT_COVERED } from '../reference/cases.js';
import { readAgentPackage } from '../reference/in-force.js';
import { buildReport, reportJson, type CaseReport } from '../reference/report.js';
import { ReferenceRuns } from '../reference/store.js';
import { loadStagePrompt } from '../stages/prompts.js';

const PASSWORD = 'correct horse battery';
const AT = Date.UTC(2026, 10, 26, 9, 0, 0);

describe('GET /api/validation', () => {
  let handle: DbHandle;
  let accounts: Accounts;
  let app: FastifyInstance;
  let cookie: string;

  const read = async () => {
    const response = await app.inject({ method: 'GET', url: '/api/validation', headers: { cookie } });
    expect(response.statusCode).toBe(200);
    return response.json() as ValidationView;
  };

  /** A run of the suite as the admin command records it, whose every stage ran with the versions in force here unless `differ` says otherwise. */
  const recordRun = async (id: string, passed: boolean, differ: { agentSdk?: string; reviewModel?: string; trueHash?: boolean } = {}) => {
    const agent = readAgentPackage();
    const stage = (name: (typeof STAGES)[number]) => ({
      stage: name,
      status: 'passed' as const,
      jobId: `job-${name}`,
      durationMs: 1000,
      costUsd: 0.1,
      model: name === 'review' && differ.reviewModel ? differ.reviewModel : 'claude-opus-5-5',
      promptVersion: loadStagePrompt(name)!.version,
      claudeCodeVersion: agent.claudeCode,
      checks: [],
    });
    const cases: CaseReport[] = [
      { id: 'chain', title: 'A story', status: passed ? 'passed' : 'failed', reason: passed ? null : 'review failed', workItem: { id: 41, type: 'User Story' }, pullRequestId: 7, durationMs: 1000, costUsd: 0.4, stages: (['refine', 'plan', 'implement', 'review'] as const).map(stage) },
    ];
    const report = buildReport({
      runId: id,
      startedAt: AT,
      finishedAt: AT + (passed ? 1000 : 2000),
      ranBy: 'olga',
      organizationUrl: 'https://dev.azure.com/example',
      project: 'Contoso Labs',
      repo: 'Reference',
      fixtureVersion: '1',
      factory: readFactoryVersion(),
      agentSdk: differ.agentSdk ?? agent.agentSdk,
      bundledClaudeCode: agent.claudeCode,
      cases,
      neverCovered: NOT_COVERED,
      last: null,
      cleanup: { kept: false, removed: [], leftBehind: [] },
    });
    // The hash the admin command records is of the JSON file; a made-up one stands for a report that no longer matches it.
    await new ReferenceRuns(handle.db).record(report, differ.trueHash ? createHash('sha256').update(reportJson(report), 'utf8').digest('hex') : `${id.padEnd(64, '0')}`);
  };

  const getJson = async <T>(url: string) => {
    const response = await app.inject({ method: 'GET', url, headers: { cookie } });
    expect(response.statusCode).toBe(200);
    return response.json() as T;
  };

  /** A job the factory queues for one of the run's work items, which the suite recorded first. */
  const suiteJob = async (runId: string, workItemId: number) => {
    await new ReferenceRuns(handle.db).addItem({ runId, project: 'Contoso Labs', repo: 'Reference', workItemId, at: AT });
    return new JobRepository(handle.db).create({ project: 'Contoso Labs', workItemId, repo: 'Reference', stage: 'refine', triggeredBy: 'ana@example.com', triggerTag: 'factory:refine', triggeredAt: AT });
  };

  beforeEach(async () => {
    handle = await openTestDatabase();
    const masterKey = generateKey();
    accounts = new Accounts(handle.db, masterKey, Date.now, TEST_PASSWORD_COST);
    app = buildApp({ db: handle.db, logger: createLogger('silent'), credentials: new CredentialStore(handle.db, masterKey), accounts });
    // Anyone signed in may read it, as they may read the rest of the Health screen.
    const { totpSecret } = await accounts.create('vic', PASSWORD, 'viewer');
    const response = await app.inject({ method: 'POST', url: '/api/auth/sign-in', payload: { username: 'vic', password: PASSWORD, code: totpCode(totpSecret, totpStep(Date.now())) }, headers: { [CSRF_HEADER]: '1' } });
    cookie = String(response.headers['set-cookie']).split(';')[0]!;
  });

  afterEach(async () => {
    await app.close();
    handle.close();
  });

  it('is closed to anyone who is not signed in', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/validation' })).statusCode).toBe(401);
    for (const url of ['/api/validation/runs', '/api/validation/runs/run-1', '/api/validation/runs/run-1/report']) {
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
    }
  });

  it('lists every run to a viewer, newest first, the last that passed as validated, with a run still going and its jobs', async () => {
    expect(await getJson<ReferenceRunsView>('/api/validation/runs')).toEqual({ running: [], runs: [] });
    await recordRun('run-1', true);
    await recordRun('run-2', false);
    const going = await suiteJob('run-3', 51);

    const view = await getJson<ReferenceRunsView>('/api/validation/runs');
    expect(view.runs.map((run) => [run.id, run.passed, run.validated])).toEqual([
      ['run-2', false, false],
      ['run-1', true, true],
    ]);
    expect(view.runs[1]).toMatchObject({ ranBy: 'olga', project: 'Contoso Labs', repo: 'Reference', startedAt: AT, totals: { cases: { passed: 1 }, costUsd: 0.4 } });
    expect(view.running).toEqual([{ id: 'run-3', project: 'Contoso Labs', repo: 'Reference', startedAt: AT, workItems: 1, jobs: [expect.objectContaining({ id: going.id, referenceRunId: 'run-3' })], costUsd: 0, stopped: false }]);
  });

  it("gives a run's cases with their work items' jobs, found by the run's ID and, for older jobs, by the work item", async () => {
    await recordRun('run-1', true, { trueHash: true });
    const marked = await suiteJob('run-1', 41);
    // A job from before jobs carried their run: of the case's work item, but with no run ID.
    const older = await new JobRepository(handle.db).create({ project: 'Contoso Labs', workItemId: 41, repo: 'Reference', stage: 'plan', triggeredBy: 'ana@example.com', triggerTag: 'factory:plan', triggeredAt: AT });
    await handle.db.update(jobs).set({ referenceRunId: null }).where(eq(jobs.id, older.id));

    const view = await getJson<ReferenceRunDetailView>('/api/validation/runs/run-1');
    expect(view.run).toMatchObject({ id: 'run-1', passed: true, validated: true });
    expect(view.reportMatches).toBe(true);
    expect(view.jobs.map((job) => job.id).sort()).toEqual([marked.id, older.id].sort());
    expect(view.report!.cases[0]).toMatchObject({ id: 'chain', workItem: { id: 41, type: 'User Story' }, pullRequestId: 7, pullRequestUrl: 'https://dev.azure.com/example/Contoso%20Labs/_git/Reference/pullrequest/7' });
    expect(view.report!.cases[0]!.jobs).toHaveLength(2);
    expect((await app.inject({ method: 'GET', url: '/api/validation/runs/nope', headers: { cookie } })).statusCode).toBe(404);
  });

  it('serves the report as its JSON file held it, with the SHA-256 the run recorded, and says when they differ', async () => {
    await recordRun('run-1', true, { trueHash: true });
    await recordRun('run-2', false);

    const response = await app.inject({ method: 'GET', url: '/api/validation/runs/run-1/report', headers: { cookie } });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(response.headers['content-disposition']).toBe('attachment; filename="reference-suite-run-1.json"');
    const hash = createHash('sha256').update(response.body, 'utf8').digest('hex');
    const [stored] = (await getJson<ReferenceRunsView>('/api/validation/runs')).runs.filter((run) => run.id === 'run-1');
    expect(hash).toBe(stored!.reportSha256);
    expect(response.headers['x-sigil-report-sha256']).toBe(hash);
    expect(JSON.parse(response.body)).toMatchObject({ format: 'sigil-factory-reference-report', runId: 'run-1' });

    expect((await getJson<ReferenceRunDetailView>('/api/validation/runs/run-2')).reportMatches).toBe(false);
    expect((await app.inject({ method: 'GET', url: '/api/validation/runs/nope/report', headers: { cookie } })).statusCode).toBe(404);
  });

  it('says the factory was never validated, before any run and after one that did not pass', async () => {
    expect(await read()).toEqual({ validated: null, lastRun: null, differences: [], notCovered: [], inexactModels: [] });

    await recordRun('run-1', false);
    expect(await read()).toMatchObject({ validated: null, lastRun: { id: 'run-1', passed: false, ranBy: 'olga', project: 'Contoso Labs', repo: 'Reference' }, differences: [] });
  });

  it('gives the run that validated the factory, matching the versions in force, and what it did not cover', async () => {
    await recordRun('run-1', true);

    const view = await read();
    expect(view.validated).toEqual({ id: 'run-1', finishedAt: AT + 1000, ranBy: 'olga', project: 'Contoso Labs', repo: 'Reference', passed: true, reportSha256: 'run-1'.padEnd(64, '0') });
    expect(view.lastRun).toEqual(view.validated);
    expect(view.differences).toEqual([]);
    expect(view.notCovered).toEqual([{ stage: 'fix', reason: NOT_COVERED[0]!.reason }]);
  });

  it('names each difference from the validated versions, at the level that has it, and each model that is not exact', async () => {
    await recordRun('run-1', true, { agentSdk: '0.0.1', reviewModel: 'claude-sonnet-5-5' });
    await recordRun('run-2', false);
    const settings = new SettingsRepository(handle.db);
    await settings.addRepo('Contoso Labs', 'Web');
    await settings.setProjectEnabled('Contoso Labs', true);
    await settings.setRepoEnabled('Contoso Labs', 'Web', true);
    await settings.setOverrides({ project: 'Contoso Labs', repo: 'Web' }, { models: { plan: 'sonnet' } });

    const view = await read();
    expect(view.validated!.id).toBe('run-1');
    expect(view.lastRun!.id).toBe('run-2');
    expect(view.differences).toEqual([
      `The agent SDK is ${readAgentPackage().agentSdk} but was validated with 0.0.1.`,
      'plan runs on sonnet in Contoso Labs / Web but was validated on claude-opus-5-5.',
      'review runs on claude-opus-5-5 but was validated on claude-sonnet-5-5.',
    ]);
    expect(view.inexactModels).toEqual(['plan runs on sonnet in Contoso Labs / Web, which is not an exact version: it is a Claude Code shorthand, which moves to a newer model as one comes out.']);
  });
});
