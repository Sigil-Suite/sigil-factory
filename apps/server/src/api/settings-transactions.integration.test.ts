// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { AuditIntegrity } from '../audit/integrity.js';
import { Accounts } from '../auth/accounts.js';
import { CSRF_HEADER } from '../auth/http.js';
import { TEST_PASSWORD_COST } from '../auth/testing.js';
import { totpCode, totpStep } from '../auth/totp.js';
import { generateKey } from '../credentials/crypto.js';
import { CredentialStore } from '../credentials/store.js';
import type { DbHandle } from '../db/client.js';
import { OperationalState } from '../db/operational-state.js';
import { auditLog } from '../db/schema.js';
import { SettingsRepository } from '../db/settings.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';

/**
 * Every route that changes a setting writes the change and its audit entry in one
 * transaction. For each, a change that is accepted writes both, and a change whose audit
 * entry cannot be written answers 500 and leaves the setting as it was, with nothing added
 * to the log. The audit entry is made to fail in the database itself, by a trigger, so the
 * route and the audit writer run exactly as in the service.
 */

const PROJECT = 'Contoso Labs';
const REPO = 'Contoso Web';
const PASSWORD = 'correct horse battery';
const PNG = Buffer.from(Uint8Array.from({ length: 200 }, (_, index) => [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a][index] ?? 7));

interface Case {
  /** What is changed, for the test's name. */
  what: string;
  url: string;
  body: object;
  /** The audit action the change is recorded under. */
  action: string;
  /** What the change changes, read from the database. */
  read: (settings: SettingsRepository, state: OperationalState) => Promise<unknown>;
  /** Anything the change needs to find first. */
  prepare?: (settings: SettingsRepository) => Promise<void>;
}

const CASES: Case[] = [
  { what: 'a setting of the whole factory', url: '/api/settings/overrides', body: { overrides: { planApproval: false, maxCostPerJobUsd: 4 } }, action: 'settings.plan-approval', read: (settings) => settings.getOverrides(null) },
  { what: "the factory's list of people", url: '/api/settings/overrides', body: { overrides: { allowedUsers: ['owner@example.com', 'second@example.com'] } }, action: 'settings.allow-user', read: (settings) => settings.listAllowedUsers() },
  { what: 'a setting of a project', url: '/api/settings/overrides', body: { project: PROJECT, overrides: { maxCostPerJobUsd: 3 } }, action: 'settings.overrides', read: (settings) => settings.getOverrides({ project: PROJECT }) },
  { what: 'a setting of a repo', url: '/api/settings/overrides', body: { project: PROJECT, repo: REPO, overrides: { prOpenAs: 'ready', models: { plan: 'claude-haiku-5-5' } } }, action: 'settings.overrides', read: (settings) => settings.getOverrides({ project: PROJECT, repo: REPO }) },
  { what: 'a project switched on', url: '/api/settings/projects', body: { project: PROJECT, enabled: true }, action: 'settings.project', read: async (settings) => (await settings.listProjects())[0]!.enabled },
  {
    what: "a repo's switch, commands and guidance",
    url: '/api/settings/repos',
    body: { project: PROJECT, repo: REPO, enabled: true, verifyCommands: ['npm test'], setupCommands: ['npm ci'], guidance: { all: 'Use pnpm.' } },
    action: 'settings.repo',
    read: async (settings) => (await settings.listProjects())[0]!.repos[0],
  },
  { what: "the factory's guidance", url: '/api/settings/guidance', body: { guidance: { all: 'A story needs acceptance criteria.' } }, action: 'settings.guidance', read: (settings) => settings.getFactoryGuidance() },
  { what: "a project's guidance", url: '/api/settings/guidance', body: { project: PROJECT, guidance: { review: 'Be strict about tests.' } }, action: 'settings.guidance', read: (settings) => settings.getProjectGuidance(PROJECT) },
  { what: 'the time zone', url: '/api/settings/time-zone', body: { timeZone: 'Europe/Paris' }, action: 'settings.time-zone', read: (settings) => settings.getTimeZone() },
  { what: 'the organization URL', url: '/api/settings/organization', body: { url: 'https://dev.azure.com/example' }, action: 'settings.organization', read: (settings) => settings.getOrganizationUrl() },
  {
    what: 'the branding',
    url: '/api/settings/branding',
    body: { name: 'Acme Forge', accent: '#0F766E', signature: 'Made by Acme' },
    action: 'settings.branding',
    read: async (settings) => [await settings.getBrandName(), await settings.getBrandAccent(), await settings.getBrandSignature()],
  },
  { what: 'the logo', url: '/api/settings/branding/logo', body: { image: PNG.toString('base64') }, action: 'settings.branding-logo', read: (settings) => settings.getBrandLogoVersion('light') },
  { what: 'the logo for dark mode', url: '/api/settings/branding/dark-logo', body: { image: PNG.toString('base64') }, action: 'settings.branding-dark-logo', read: (settings) => settings.getBrandLogoVersion('dark') },
  {
    what: 'a removal of the logo',
    url: '/api/settings/branding/logo/remove',
    body: {},
    action: 'settings.branding-logo',
    prepare: async (settings) => void (await settings.setBrandLogo('light', 'png', PNG)),
    read: (settings) => settings.getBrandLogoVersion('light'),
  },
  {
    what: 'a removal of the logo for dark mode',
    url: '/api/settings/branding/dark-logo/remove',
    body: {},
    action: 'settings.branding-dark-logo',
    prepare: async (settings) => void (await settings.setBrandLogo('dark', 'png', PNG)),
    read: (settings) => settings.getBrandLogoVersion('dark'),
  },
  {
    what: 'a reset of the branding',
    url: '/api/settings/branding/reset',
    body: {},
    action: 'settings.branding-reset',
    prepare: async (settings) => {
      await settings.setBrand({ name: 'Acme Forge', accent: '#0F766E', signature: 'Made by Acme' });
      await settings.setBrandLogo('light', 'png', PNG);
      await settings.setBrandLogo('dark', 'png', PNG);
    },
    read: async (settings) => [await settings.getBrandName(), await settings.getBrandSignature(), await settings.getBrandLogoVersion('light'), await settings.getBrandLogoVersion('dark')],
  },
  { what: 'a retention period', url: '/api/retention', body: { kind: 'transcripts', days: 60 }, action: 'settings.retention', read: (settings) => settings.getRetentionPeriods() },
  { what: 'the Claude credential choice', url: '/api/credentials/claude-choice', body: { use: 'api-key' }, action: 'credential.claude-choice', read: (settings) => settings.getClaudeChoice() },
  { what: 'the Azure DevOps credential choice', url: '/api/credentials/azure-devops-choice', body: { use: 'service-principal' }, action: 'credential.azure-devops-choice', read: (settings) => settings.getAdoCredentialChoice() },
  { what: "the queue's hold", url: '/api/queue/pause', body: { paused: true }, action: 'queue.pause', read: (_settings, state) => state.isQueuePaused() },
  { what: 'a drain before a stop', url: '/api/drain', body: { deadlineMinutes: 30, reason: 'Upgrade' }, action: 'drain.start', read: async (_settings, state) => (await state.getDrain())?.reason ?? null },
];

describe('a settings change and its audit entry', () => {
  let handle: DbHandle;
  let settings: SettingsRepository;
  let state: OperationalState;
  let app: FastifyInstance;
  let cookie: string;

  const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload, headers: { cookie, [CSRF_HEADER]: '1' } });
  const entries = async () => (await handle.db.select({ action: auditLog.action }).from(auditLog)).map((row) => row.action);
  /** From now on, the database refuses every new audit entry, as a full disk or a broken file would. */
  const refuseAuditEntries = () => handle.db.run(sql.raw("create trigger refuse_audit before insert on audit_log begin select raise(abort, 'the audit log refused the entry'); end"));

  beforeEach(async () => {
    handle = await openTestDatabase();
    const masterKey = generateKey();
    const accounts = new Accounts(handle.db, masterKey, Date.now, TEST_PASSWORD_COST);
    settings = new SettingsRepository(handle.db);
    state = new OperationalState(handle.db);
    await settings.addRepo(PROJECT, REPO);
    app = buildApp({ db: handle.db, logger: createLogger('silent'), credentials: new CredentialStore(handle.db, masterKey), accounts });
    const { totpSecret } = await accounts.create('ana', PASSWORD, 'admin');
    const signedIn = await app.inject({ method: 'POST', url: '/api/auth/sign-in', payload: { username: 'ana', password: PASSWORD, code: totpCode(totpSecret, totpStep(Date.now())) }, headers: { [CSRF_HEADER]: '1' } });
    cookie = String(signedIn.headers['set-cookie']).split(';')[0]!;
    // Every change below that asks for the password again finds it given.
    expect((await post('/api/auth/confirm', { password: PASSWORD })).json()).toEqual({ confirmed: true });
  });

  afterEach(async () => {
    await app.close();
    handle.close();
  });

  it.each(CASES)('writes $what and its audit entry together', async ({ url, body, action, read, prepare }) => {
    await prepare?.(settings);
    const before = await read(settings, state);
    const logged = await entries();

    const response = await post(url, body);

    expect(response.statusCode, response.body).toBe(200);
    expect(await read(settings, state)).not.toEqual(before);
    expect((await entries()).slice(logged.length)).toContain(action);
    expect((await new AuditIntegrity({ db: handle.db }).verify()).ok).toBe(true);
  });

  it.each(CASES)('writes neither $what nor its audit entry when the entry cannot be written', async ({ url, body, read, prepare }) => {
    await prepare?.(settings);
    const before = await read(settings, state);
    const logged = await entries();
    await refuseAuditEntries();

    const response = await post(url, body);

    expect(response.statusCode, response.body).toBe(500);
    expect(await read(settings, state)).toEqual(before);
    expect(await entries()).toEqual(logged);
    // The chain is whole, and the next entry joins it.
    await handle.db.run(sql.raw('drop trigger refuse_audit'));
    expect((await post(url, body)).statusCode).toBe(200);
    expect((await new AuditIntegrity({ db: handle.db }).verify()).ok).toBe(true);
  });
});
