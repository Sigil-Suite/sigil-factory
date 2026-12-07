// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { generateKey } from './credentials/crypto.js';
import { CredentialStore } from './credentials/store.js';
import type { DbHandle } from './db/client.js';
import { JobRepository } from './db/jobs.js';
import { openTestDatabase } from './db/testing.js';
import { createLogger } from './logger.js';

describe('app', () => {
  let handle: DbHandle;

  beforeEach(async () => {
    handle = await openTestDatabase();
  });

  afterEach(() => handle.close());

  it('reports health with queue counts', async () => {
    await new JobRepository(handle.db).create({
      project: 'Contoso Labs',
      workItemId: 1,
      repo: 'Contoso Web',
      stage: 'plan',
      triggeredBy: 'someone@example.com',
      triggerTag: 'factory:plan',
      triggeredAt: Date.now(),
    });
    const app = buildApp({ db: handle.db, logger: createLogger('silent') });

    const response = await app.inject({ method: 'GET', url: '/healthz' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      status: 'ok',
      queued: 1,
      running: 0,
      credentialStore: 'locked',
      factory: { running: false, reason: 'not started' },
    });
    await app.close();
  });

  it('reports the credential store as unlocked when a master key is loaded', async () => {
    const credentials = new CredentialStore(handle.db, generateKey());
    const app = buildApp({ db: handle.db, logger: createLogger('silent'), credentials });

    const response = await app.inject({ method: 'GET', url: '/healthz' });

    expect(response.json()).toMatchObject({ credentialStore: 'unlocked' });
    await app.close();
  });
});
