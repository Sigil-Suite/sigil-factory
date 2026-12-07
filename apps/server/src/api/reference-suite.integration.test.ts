// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ReferenceSuiteLiveView, ReferenceSuitePlanView } from '@sigil-factory/shared';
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
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';
import type { SuiteOptions } from '../reference/plan.js';
import { ReferenceSuiteRunner, type OpenSuite } from '../reference/runner.js';
import type { SuiteSetup } from '../reference/setup.js';

const PASSWORD = 'correct horse battery';
const START = { project: 'Contoso Labs', repo: 'Contoso Web' };

/** A suite that plans with `problems` and, once run, goes on until its signal aborts. */
class FakeSuite implements OpenSuite {
  problems: string[] = [];
  setup: SuiteSetup | null = null;
  open = async (setup: SuiteSetup): Promise<OpenSuite> => {
    this.setup = setup;
    return this;
  };
  async assess(options: SuiteOptions) {
    return { text: `The reference suite, in ${options.project} / ${options.repo}.`, problems: this.problems };
  }
  run(): Promise<number> {
    this.setup!.out('Running, as run gz0aa:');
    return new Promise((resolve) => this.setup!.signal?.addEventListener('abort', () => resolve(1)));
  }
  dispose() {}
}

/**
 * The Validation screen's routes for running the reference suite, reaching a runner whose suite
 * is replaced: who may plan, start and cancel, that starting asks for the password again, and
 * how refusals are answered. The runner itself is tested in `reference/runner.integration.test.ts`.
 */
describe('the reference suite run from the dashboard, over HTTP', () => {
  let handle: DbHandle;
  let accounts: Accounts;
  let suite: FakeSuite;
  let app: FastifyInstance;
  let cookies: Record<string, string>;

  const build = (withRunner = true) => {
    const credentials = new CredentialStore(handle.db, generateKey());
    const referenceSuite = withRunner ? new ReferenceSuiteRunner({ db: handle.db, credentials, factoryRunning: () => true, cancelJob: async () => undefined, open: suite.open }) : undefined;
    return buildApp({ db: handle.db, logger: createLogger('silent'), credentials, accounts, ...(referenceSuite ? { referenceSuite } : {}) });
  };
  const signIn = async (username: string, role: 'admin' | 'operator' | 'viewer') => {
    const { totpSecret } = await accounts.create(username, PASSWORD, role);
    const response = await app.inject({ method: 'POST', url: '/api/auth/sign-in', payload: { username, password: PASSWORD, code: totpCode(totpSecret, totpStep(Date.now())) }, headers: { [CSRF_HEADER]: '1' } });
    cookies[username] = String(response.headers['set-cookie']).split(';')[0]!;
  };
  const get = (url: string, as = 'ana') => app.inject({ method: 'GET', url, headers: { cookie: cookies[as]! } });
  const post = (url: string, payload: object = {}, as = 'ana') => app.inject({ method: 'POST', url, payload, headers: { cookie: cookies[as]!, [CSRF_HEADER]: '1' } });
  const confirm = (as = 'ana') => post('/api/auth/confirm', { password: PASSWORD }, as);

  beforeEach(async () => {
    handle = await openTestDatabase();
    accounts = new Accounts(handle.db, generateKey(), Date.now, TEST_PASSWORD_COST);
    suite = new FakeSuite();
    cookies = {};
    app = build();
    await signIn('ana', 'admin');
    await signIn('otto', 'operator');
    await signIn('vic', 'viewer');
  });

  afterEach(async () => {
    await app.close();
    handle.close();
  });

  it('is closed to anyone who is not signed in', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/validation/current' })).statusCode).toBe(401);
    for (const url of ['/api/validation/plan', '/api/validation/start', '/api/validation/cancel']) {
      expect((await app.inject({ method: 'POST', url, payload: START, headers: { [CSRF_HEADER]: '1' } })).statusCode).toBe(401);
    }
  });

  it('shows anyone signed in the run, and lets only an administrator plan, start or cancel one', async () => {
    expect((await get('/api/validation/current', 'vic')).json()).toEqual({ run: null });
    for (const as of ['vic', 'otto']) {
      for (const url of ['/api/validation/plan', '/api/validation/start', '/api/validation/cancel']) {
        const response = await post(url, START, as);
        expect([url, response.statusCode, response.json().error]).toEqual([url, 403, 'Only an administrator can do this.']);
      }
    }
    expect(suite.setup).toBeNull();
  });

  it('shows the plan, then starts the run once the password is given again, and cancels it', async () => {
    const plan = await post('/api/validation/plan', { ...START, timeoutMinutes: 45, fields: { bug: [{ field: 'Custom.Team', value: 'Platform' }] } });
    expect(plan.json<ReferenceSuitePlanView>()).toEqual({
      ...START,
      text: 'The reference suite, in Contoso Labs / Contoso Web.',
      problems: [],
      blocked: null,
      timeoutMinutes: 45,
      fields: { requirement: [], bug: [{ field: 'Custom.Team', value: 'Platform' }] },
    });

    const unconfirmed = await post('/api/validation/start', START);
    expect([unconfirmed.statusCode, unconfirmed.json().code]).toEqual([403, 'confirm-password']);
    expect((await get('/api/validation/current')).json()).toEqual({ run: null });

    expect((await confirm()).statusCode).toBe(200);
    const started = await post('/api/validation/start', { ...START, keep: true });
    expect(started.statusCode).toBe(200);
    expect(started.json<ReferenceSuiteLiveView>().run).toMatchObject({ ...START, startedBy: 'ana', state: 'running', runId: 'gz0aa' });
    expect(suite.setup).toMatchObject({ ranBy: 'ana', actor: 'ana' });
    expect((await get('/api/validation/current', 'vic')).json<ReferenceSuiteLiveView>().run?.lines).toEqual(['Running, as run gz0aa:']);

    const again = await post('/api/validation/start', START);
    expect([again.statusCode, again.json().error]).toEqual([409, 'A run is under way in Contoso Labs/Contoso Web, started by ana. Only one runs at a time.']);

    const cancel = await post('/api/validation/cancel');
    expect(cancel.json<ReferenceSuiteLiveView>().run).toMatchObject({ cancelledBy: 'ana' });
  });

  it('answers a refusal with what to do', async () => {
    await confirm();
    expect([(await post('/api/validation/plan', { project: 'Contoso Labs' })).statusCode, (await post('/api/validation/plan', { project: 'Contoso Labs' })).json().error]).toEqual([400, 'Choose the project and the repo to run the suite in.']);
    const badField = await post('/api/validation/plan', { ...START, fields: { bug: [{ field: 'Team', value: 'Platform' }] } });
    expect([badField.statusCode, badField.json().error]).toEqual([400, expect.stringContaining('"Team" is not a field\'s reference name')]);

    suite.problems = ['The repo "Contoso Web" is switched off.'];
    const refused = await post('/api/validation/start', START);
    expect([refused.statusCode, refused.json().error]).toEqual([409, 'The suite cannot run as things are: The repo "Contoso Web" is switched off.']);

    const cancel = await post('/api/validation/cancel');
    expect([cancel.statusCode, cancel.json().error]).toEqual([409, 'No run of the reference suite is under way here.']);
  });

  it('sets the suite up as the admin command does, refusing before Azure DevOps is set', async () => {
    await app.close();
    app = build(false);
    await signIn('olga', 'admin');

    const response = await post('/api/validation/plan', START, 'olga');
    expect([response.statusCode, response.json().error]).toEqual([409, 'Set the organization URL first (factory set-organization <url>).']);
  });

  it('cancels a run under way when the service stops', async () => {
    await confirm();
    await post('/api/validation/start', START);

    await app.close();
    expect(suite.setup?.signal?.aborted).toBe(true);
    app = build();
  });
});
