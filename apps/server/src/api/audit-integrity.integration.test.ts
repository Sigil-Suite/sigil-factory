// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AuditIntegrityView, HealthView } from '@sigil-factory/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { AuditIntegrity } from '../audit/integrity.js';
import { Accounts } from '../auth/accounts.js';
import { CSRF_HEADER } from '../auth/http.js';
import { TEST_PASSWORD_COST } from '../auth/testing.js';
import { totpCode, totpStep } from '../auth/totp.js';
import { generateKey } from '../credentials/crypto.js';
import { AuditLog } from '../db/audit.js';
import type { DbHandle } from '../db/client.js';
import { auditLog } from '../db/schema.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';

const PASSWORD = 'correct horse battery';

describe('audit tamper evidence API', () => {
  let handle: DbHandle;
  let accounts: Accounts;
  let app: FastifyInstance;
  let folder: string;
  let logged: string[];
  let cookies: Record<string, string>;

  const signIn = async (username: string, role: 'admin' | 'operator' | 'viewer') => {
    const { totpSecret } = await accounts.create(username, PASSWORD, role);
    const response = await app.inject({ method: 'POST', url: '/api/auth/sign-in', payload: { username, password: PASSWORD, code: totpCode(totpSecret, totpStep(Date.now())) }, headers: { [CSRF_HEADER]: '1' } });
    cookies[username] = String(response.headers['set-cookie']).split(';')[0]!;
  };
  const get = (url: string, as = 'vera') => app.inject({ method: 'GET', url, headers: { cookie: cookies[as]! } });
  const failures = async () => (await handle.db.select().from(auditLog)).filter((row) => row.action === 'audit.verify-failed');

  beforeEach(async () => {
    handle = await openTestDatabase();
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-audit-api-'));
    accounts = new Accounts(handle.db, generateKey(), Date.now, TEST_PASSWORD_COST);
    cookies = {};
    logged = [];
    // The server's own log, as lines of JSON, so a test can see what was logged at error level.
    const logger = createLogger('error', { write: (line: string) => void logged.push(line) });
    app = buildApp({ db: handle.db, logger, accounts });
    await signIn('vera', 'viewer');
  });

  afterEach(async () => {
    await app.close();
    handle.close();
    fs.rmSync(folder, { recursive: true, force: true });
  });

  it('is closed to anyone who is not signed in', async () => {
    for (const url of ['/api/audit/verify', '/api/audit/integrity']) {
      expect((await app.inject({ method: 'GET', url })).statusCode, url).toBe(401);
    }
  });

  it('shows nothing checked and nothing exported before the first check', async () => {
    const view: AuditIntegrityView = (await get('/api/audit/integrity')).json();
    expect(view).toEqual({ verification: null, export: { folder: null, lastExport: null, lastRunAt: null, failure: null } });
  });

  it('checks the chain for any signed-in user, a viewer included, and keeps the result for the next look', async () => {
    const response = await get('/api/audit/verify');
    expect(response.statusCode).toBe(200);
    const view: AuditIntegrityView = response.json();
    // The viewer's own sign-in is the one entry so far.
    expect(view.verification).toMatchObject({ ok: true, entries: 1, firstId: 1, lastId: 1, start: { kind: 'origin', firstId: 1 }, problem: null, against: null });

    expect((await get('/api/audit/integrity')).json()).toEqual(view);
    expect(await failures()).toEqual([]);
  });

  it('says what is wrong and at which entry, logs it as an error, records it once, and shows it on the health screen', async () => {
    await new AuditLog(handle.db).record({ actor: 'ana', action: 'queue.pause' });
    await handle.db.update(auditLog).set({ actor: 'mallory' }).where(eq(auditLog.id, 1));

    const view: AuditIntegrityView = (await get('/api/audit/verify')).json();
    expect(view.verification).toMatchObject({ ok: false, problem: { kind: 'edited', id: 1 } });
    await get('/api/audit/verify');

    expect(await failures()).toHaveLength(1);
    const errors = logged.map((line) => JSON.parse(line) as { level: number; msg: string }).filter((line) => line.msg.startsWith('the audit log failed its check'));
    expect(errors).toHaveLength(2);
    expect(errors[0]).toMatchObject({ level: 50, msg: 'the audit log failed its check: Entry 1 does not match its hash: it was changed after it was written.' });

    const health: HealthView = (await get('/api/health')).json();
    expect(health.audit.verification).toMatchObject({ ok: false, problem: { kind: 'edited', id: 1 } });
  });

  it('shows where the log is exported, when it last was, and a failed export', async () => {
    const integrity = new AuditIntegrity({ db: handle.db });
    await integrity.setExportFolder(folder, 'admin-command');
    await integrity.export('factory');

    const view: AuditIntegrityView = (await get('/api/audit/verify')).json();
    expect(view.export).toMatchObject({ folder, lastExport: { lastId: 2, entries: 2, files: 1 }, failure: null });
    expect(view.verification).toMatchObject({ ok: true, against: { folder, files: 1, entries: 2 } });

    fs.rmSync(folder, { recursive: true, force: true });
    await expect(integrity.export('factory')).rejects.toThrow();
    const health: HealthView = (await get('/api/health')).json();
    expect(health.audit.export.failure?.message).toContain('cannot be read');
    expect(health.audit.export.folder).toBe(folder);
  });

  it('offers no way to set the export folder from the dashboard', async () => {
    await signIn('ana', 'admin');
    for (const url of ['/api/audit/export-folder', '/api/audit/integrity', '/api/audit/verify']) {
      const response = await app.inject({ method: 'POST', url, payload: { folder }, headers: { cookie: cookies.ana!, [CSRF_HEADER]: '1' } });
      expect(response.statusCode, url).toBe(404);
    }
    expect((await get('/api/audit/integrity')).json().export.folder).toBeNull();
  });
});
