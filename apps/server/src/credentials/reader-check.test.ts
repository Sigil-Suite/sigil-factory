// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { AdoCredential } from '../ado/client.js';
import { FakeAccessGateway } from '../orchestrator/fakes.js';
import type { AccessGateway, PermissionSearch } from '../orchestrator/ports.js';
import { storableReader, type ReaderParts } from './reader.js';
import { checkReaderAccess, ReaderAccessMonitor, RECHECK_UNKNOWN_MS } from './reader-check.js';
import type { CredentialInfo } from './store.js';

const TOKEN = 'reader-pat-0123456789abcdef-WXYZ';
const TENANT = '11111111-2222-4333-8444-555555555555';
const CLIENT = '66666666-7777-4888-9999-000000000000';
const SECRET = 'Abc8Q~reader-secret-value_0123456789.QRST';
const ORG = 'https://dev.azure.com/example';
const AT = Date.parse('2026-12-11T12:00:00Z');
const READER_IDENTITY = { id: 'id-reader', name: 'Reader', signIn: 'reader@example.com', kind: 'person' as const };

/** A credential store kept in memory, holding the reader when one is given. */
function storeWith(parts: ReaderParts | null) {
  const store = {
    value: null as string | null,
    info: null as CredentialInfo | null,
    put(next: ReaderParts, updatedAt: number) {
      const sealed = storableReader(next, AT);
      if ('problem' in sealed) {
        throw new Error(sealed.problem);
      }
      store.value = sealed.value;
      store.info = { name: 'azure-devops-reader', hint: sealed.hint, details: sealed.details, expiresAt: sealed.expiresAt, createdAt: updatedAt, updatedAt, readable: true };
    },
    get: async (name: string) => (name === 'azure-devops-reader' ? store.value : null),
    infoOf: async (name: string) => (name === 'azure-devops-reader' ? store.info : null),
  };
  if (parts) {
    store.put(parts, 1);
  }
  return { get: store.get, info: store.infoOf, put: store.put };
}

const asPat: ReaderParts = { kind: 'pat', token: TOKEN, expiresAt: null };
const asPrincipal: ReaderParts = { kind: 'service-principal', tenantId: TENANT, clientId: CLIENT, method: 'secret', secret: SECRET, secretExpiresAt: null };

/** Azure DevOps as the reader is answered, recording the credential each gateway was made with and which questions were asked. */
function azureDevOps(canWrite: boolean, overrides: Partial<AccessGateway> = {}) {
  const made: AdoCredential[] = [];
  const asked: string[] = [];
  const gateway = (credential: AdoCredential): AccessGateway => {
    made.push(credential);
    const fake = new FakeAccessGateway({ identity: READER_IDENTITY, canWrite, project: 'Contoso Labs', repos: ['Contoso Web'] });
    return {
      whoAmI: () => (asked.push('whoAmI'), overrides.whoAmI?.() ?? fake.whoAmI()),
      writeScopes: () => (asked.push('writeScopes'), overrides.writeScopes?.() ?? fake.writeScopes()),
      writePermissions: (search) => (asked.push('writePermissions'), overrides.writePermissions?.(search) ?? fake.writePermissions(search)),
    };
  };
  return { gateway, made, asked };
}

const tokens = { token: async () => 'entra-reader-token' };

describe('checking the reader', () => {
  it('finds nothing to check while no reader is stored', async () => {
    const ado = azureDevOps(true);
    expect(await checkReaderAccess({ store: storeWith(null), organizationUrl: async () => ORG, gateway: ado.gateway })).toBeNull();
    expect(ado.made).toEqual([]);
  });

  it('cannot tell without an organization URL, and asks nothing', async () => {
    const ado = azureDevOps(true);
    expect(await checkReaderAccess({ store: storeWith(asPat), organizationUrl: async () => null, gateway: ado.gateway, now: () => AT })).toEqual({
      state: 'unknown',
      owner: null,
      checkedAt: AT,
      message: 'Whether it can write could not be told: no Azure DevOps organization URL is set.',
    });
    expect(ado.made).toEqual([]);
  });

  it('judges a token by its scopes, signing in with the token, and never asks for permissions', async () => {
    const reader = azureDevOps(false);
    const readOnly = await checkReaderAccess({ store: storeWith(asPat), organizationUrl: async () => ORG, gateway: reader.gateway, now: () => AT });
    expect(readOnly).toMatchObject({ state: 'read-only', owner: 'Reader (reader@example.com)', checkedAt: AT });
    expect(reader.made).toEqual([{ kind: 'pat', token: TOKEN }]);
    expect(reader.asked).toEqual(['whoAmI', 'writeScopes']);

    const writer = azureDevOps(true);
    expect(await checkReaderAccess({ store: storeWith(asPat), organizationUrl: async () => ORG, gateway: writer.gateway })).toMatchObject({ state: 'can-write' });
  });

  it("judges a service principal by its permissions, signing in with the reader's Entra token, and never probes scopes it does not have", async () => {
    const writer = azureDevOps(true);
    const canWrite = await checkReaderAccess({ store: storeWith(asPrincipal), organizationUrl: async () => ORG, gateway: writer.gateway, tokens });
    expect(canWrite).toMatchObject({ state: 'can-write', message: expect.stringContaining('Contribute on Contoso Labs') });
    expect(writer.made).toEqual([{ kind: 'bearer', token: 'entra-reader-token' }]);
    expect(writer.asked).toEqual(['whoAmI', 'writePermissions']);

    expect(await checkReaderAccess({ store: storeWith(asPrincipal), organizationUrl: async () => ORG, gateway: azureDevOps(false).gateway, tokens })).toMatchObject({ state: 'read-only' });
  });

  it('cannot tell when Azure DevOps or Entra fails, saying why and whom it found, and never the secret', async () => {
    const failing = azureDevOps(true, { writeScopes: () => Promise.reject(new Error('Azure DevOps PATCH wit/workitems/2147483647 failed with 500: busy')) });
    const unknown = await checkReaderAccess({ store: storeWith(asPat), organizationUrl: async () => ORG, gateway: failing.gateway });
    expect(unknown).toMatchObject({ state: 'unknown', owner: 'Reader (reader@example.com)', message: expect.stringContaining('failed with 500: busy') });

    const refused = await checkReaderAccess({
      store: storeWith(asPrincipal),
      organizationUrl: async () => ORG,
      gateway: azureDevOps(true).gateway,
      tokens: { token: () => Promise.reject(new Error('Microsoft Entra refused the client secret.')) },
    });
    expect(refused).toMatchObject({ state: 'unknown', owner: null, message: 'Whether it can write could not be told: Microsoft Entra refused the client secret.' });
    expect(JSON.stringify([unknown, refused])).not.toMatch(new RegExp(`${TOKEN}|${SECRET.replace(/[.~]/g, '\\$&')}`));
  });

  it('gives up at its deadline, saying so with whom it found, so Store and Test always answer', async () => {
    const stalled = azureDevOps(true, { writeScopes: () => new Promise(() => undefined) });

    const late = await checkReaderAccess({ store: storeWith(asPat), organizationUrl: async () => ORG, gateway: stalled.gateway, deadlineMs: 20, now: () => AT });

    expect(late).toEqual({ state: 'unknown', owner: 'Reader (reader@example.com)', checkedAt: AT, message: 'Whether it can write could not be told: Azure DevOps did not answer in time, and the check was stopped.' });
  });

  it("answers at its deadline with what a service principal's search had found: a write, or how many projects were left", async () => {
    const WRITE = { project: 'Contoso Labs', repo: 'Contoso Web', area: null, permission: 'Contribute' };
    const searching = (found: (search: PermissionSearch) => void) =>
      azureDevOps(false, {
        writePermissions: (search) => {
          found(search!);
          return new Promise(() => undefined);
        },
      }).gateway;
    const check = (gateway: ReturnType<typeof searching>) => checkReaderAccess({ store: storeWith(asPrincipal), organizationUrl: async () => ORG, gateway, tokens, deadlineMs: 20, now: () => AT });

    // A write found before the deadline is a reader that can write, whatever was left.
    expect(await check(searching((search) => Object.assign(search, { projects: 20, checked: 3, found: [WRITE] })))).toMatchObject({
      state: 'can-write',
      message: expect.stringContaining('The app can write: Contribute on Contoso Labs/Contoso Web.'),
    });
    // None found: it could not tell, and says how much it had not looked at.
    expect(await check(searching((search) => Object.assign(search, { projects: 20, checked: 5 })))).toEqual({
      state: 'unknown',
      owner: 'Reader (reader@example.com)',
      checkedAt: AT,
      message: 'Whether it can write could not be told: Azure DevOps did not answer in time, and the check was stopped with 15 of 20 projects not looked at.',
    });
    // Before the projects were listed, there is nothing to count.
    expect((await check(searching(() => undefined)))?.message).toBe('Whether it can write could not be told: Azure DevOps did not answer in time, and the check was stopped.');
    // A project that fails after a write was found elsewhere does not unsay it.
    const failingLater = azureDevOps(false, {
      writePermissions: (search) => {
        search!.found.push(WRITE);
        return Promise.reject(new Error('Azure DevOps gave the project "Fabrikam" no root area'));
      },
    }).gateway;
    expect(await check(failingLater)).toMatchObject({ state: 'can-write' });
  });

  it("says what a service principal's search could not look at", async () => {
    const shallow = azureDevOps(false, {
      writePermissions: async (search) => {
        search!.unchecked.push('the area nodes below Contoso Labs\\Deep, deeper than the 10 levels read');
        return [];
      },
    }).gateway;
    expect(await checkReaderAccess({ store: storeWith(asPrincipal), organizationUrl: async () => ORG, gateway: shallow, tokens })).toMatchObject({
      state: 'read-only',
      message: expect.stringContaining('Not fully checked: the area nodes below Contoso Labs\\Deep'),
    });
  });

  it('stops the requests it was waiting on at the deadline', async () => {
    const aborted: string[] = [];
    // Azure DevOps that never answers, as a request stalls, until the request is abandoned.
    const hanging = ((input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          aborted.push(String(input));
          reject(init.signal!.reason as Error);
        });
      })) as typeof fetch;

    const late = await checkReaderAccess({ store: storeWith(asPat), organizationUrl: async () => ORG, fetch: hanging, deadlineMs: 20 });

    expect(late).toMatchObject({ state: 'unknown', owner: null, message: expect.stringContaining('did not answer in time') });
    expect(aborted).toEqual([expect.stringContaining(`${ORG}/_apis/connectionData`)]);
  });

  it('cannot tell, rather than fail, when the store or the settings cannot be read', async () => {
    const busy = new Error('SQLITE_BUSY: database is locked');
    const store = storeWith(asPat);
    const unreadable = { ...store, info: () => Promise.reject(busy) };
    expect(await checkReaderAccess({ store: unreadable, organizationUrl: async () => ORG, gateway: azureDevOps(true).gateway, now: () => AT })).toEqual({
      state: 'unknown',
      owner: null,
      checkedAt: AT,
      message: 'Whether it can write could not be told: SQLITE_BUSY: database is locked.',
    });
    expect(await checkReaderAccess({ store, organizationUrl: () => Promise.reject(busy), gateway: azureDevOps(true).gateway })).toMatchObject({ state: 'unknown', message: expect.stringContaining('database is locked') });
  });
});

describe('ReaderAccessMonitor', () => {
  const logged = () => {
    const lines: { level: 'info' | 'warn'; fields: unknown; message: string }[] = [];
    return { lines, logger: { info: (fields: unknown, message: string) => lines.push({ level: 'info', fields, message }), warn: (fields: unknown, message: string) => lines.push({ level: 'warn', fields, message }) } };
  };

  it('warns in the log of a reader that can write, naming it by its kind and owner and never by its value', async () => {
    const log = logged();
    const monitor = new ReaderAccessMonitor({ store: storeWith(asPat), organizationUrl: async () => ORG, gateway: azureDevOps(true).gateway, logger: log.logger });

    await monitor.check('start-up');

    expect(log.lines).toEqual([
      {
        level: 'warn',
        fields: { credential: 'azure-devops-reader', kind: 'pat', access: 'can-write', owner: 'Reader (reader@example.com)', why: 'start-up' },
        message: expect.stringContaining('the reader token can write'),
      },
    ]);
    expect(JSON.stringify(log.lines)).not.toContain(TOKEN);
  });

  it('shows the last check of the reader as stored, and checks again, showing it as being checked, once it has changed since', async () => {
    const log = logged();
    const store = storeWith(asPat);
    const ado = azureDevOps(false);
    const monitor = new ReaderAccessMonitor({ store, organizationUrl: async () => ORG, gateway: ado.gateway, tokens, logger: log.logger, now: () => AT });
    await monitor.check('stored');
    expect(monitor.view({ updatedAt: 1 }, ORG)).toMatchObject({ state: 'read-only', owner: 'Reader (reader@example.com)', checkedAt: AT });
    expect(ado.made).toHaveLength(1);

    // Replaced with the admin command, in another process: the screen finds it changed.
    store.put(asPrincipal, 2);
    expect(monitor.view({ updatedAt: 2 }, ORG)).toEqual({ state: 'checking', owner: null, message: 'Checking whether it can write.', checkedAt: null });
    // Asked again while that check runs, nothing more is started.
    expect(monitor.view({ updatedAt: 2 }, ORG).state).toBe('checking');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(monitor.view({ updatedAt: 2 }, ORG)).toMatchObject({ state: 'read-only' });
    expect(ado.made).toEqual([{ kind: 'pat', token: TOKEN }, { kind: 'bearer', token: expect.any(String) }]);
    expect(log.lines.map((line) => (line.fields as { why: string }).why)).toEqual(['stored', 'changed']);
  });

  it('checks again a reader whose access was not known, once a minute has passed or the organization URL has changed, but keeps one that was told', async () => {
    const log = logged();
    let clock = AT;
    let organizationUrl: string | null = null;
    const ado = azureDevOps(false);
    const monitor = new ReaderAccessMonitor({ store: storeWith(asPat), organizationUrl: async () => organizationUrl, gateway: ado.gateway, tokens, logger: log.logger, now: () => clock });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    // Checked before the organization URL was set: not known.
    await monitor.check('start-up');
    expect(monitor.view({ updatedAt: 1 }, null)).toMatchObject({ state: 'unknown' });
    // Within the minute, with nothing changed, the result stands and nothing is asked.
    clock = AT + RECHECK_UNKNOWN_MS - 1;
    expect(monitor.view({ updatedAt: 1 }, null)).toMatchObject({ state: 'unknown' });
    expect(ado.made).toHaveLength(0);

    // The URL is set: the screen's next look checks again.
    organizationUrl = ORG;
    expect(monitor.view({ updatedAt: 1 }, ORG).state).toBe('checking');
    await settle();
    expect(monitor.view({ updatedAt: 1 }, ORG)).toMatchObject({ state: 'read-only' });
    expect(ado.made).toHaveLength(1);

    // Azure DevOps fails once: not known, then checked again a minute later.
    const failing = new ReaderAccessMonitor({
      store: storeWith(asPat),
      organizationUrl: async () => ORG,
      gateway: azureDevOps(false, { whoAmI: () => Promise.reject(new Error('fetch failed')) }).gateway,
      tokens,
      logger: log.logger,
      now: () => clock,
    });
    await failing.check('start-up');
    expect(failing.view({ updatedAt: 1 }, ORG)).toMatchObject({ state: 'unknown' });
    clock += RECHECK_UNKNOWN_MS;
    expect(failing.view({ updatedAt: 1 }, ORG).state).toBe('checking');
    await settle();

    // One that was told is kept however long it has been.
    clock += 100 * RECHECK_UNKNOWN_MS;
    expect(monitor.view({ updatedAt: 1 }, ORG)).toMatchObject({ state: 'read-only' });
    expect(ado.made).toHaveLength(1);
  });

  it('warns, and never throws, when the store cannot be read while the screen asks or a check runs', async () => {
    const log = logged();
    const store = { ...storeWith(asPat), info: () => Promise.reject(new Error('SQLITE_BUSY: database is locked')) };
    const monitor = new ReaderAccessMonitor({ store, organizationUrl: async () => ORG, gateway: azureDevOps(true).gateway, logger: log.logger });

    // A check the screen starts and nobody waits for: a rejection here would end the process.
    expect(monitor.view({ updatedAt: 1 }, ORG).state).toBe('checking');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await monitor.check('asked')).toMatchObject({ state: 'unknown', message: expect.stringContaining('database is locked') });

    expect(log.lines.map((line) => [line.level, (line.fields as { why: string }).why, line.message])).toEqual([
      ['warn', 'changed', 'the reader credential could not be checked: SQLITE_BUSY: database is locked'],
      ['warn', 'asked', 'the reader credential could not be checked: SQLITE_BUSY: database is locked'],
    ]);
  });

  it('shows a check that could not read the store as not known for a minute, rather than checking again at every look', async () => {
    const log = logged();
    let busy = true;
    let clock = AT;
    const ready = storeWith(asPat);
    const store = { ...ready, info: (name: string) => (busy ? Promise.reject(new Error('SQLITE_BUSY: database is locked')) : ready.info(name)) };
    const monitor = new ReaderAccessMonitor({ store, organizationUrl: async () => ORG, gateway: azureDevOps(false).gateway, tokens, logger: log.logger, now: () => clock });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    expect(monitor.view({ updatedAt: 1 }, ORG).state).toBe('checking');
    await settle();
    // The screen looks again each second while the database is busy: it is told, and nothing more is tried.
    for (let look = 0; look < 5; look += 1) {
      clock += 1_000;
      expect(monitor.view({ updatedAt: 1 }, ORG)).toMatchObject({ state: 'unknown', message: expect.stringContaining('database is locked') });
      await settle();
    }
    expect(log.lines).toHaveLength(1);

    // A minute on, with the database free, it is checked again.
    busy = false;
    clock = AT + RECHECK_UNKNOWN_MS;
    expect(monitor.view({ updatedAt: 1 }, ORG).state).toBe('checking');
    await settle();
    expect(monitor.view({ updatedAt: 1 }, ORG)).toMatchObject({ state: 'read-only' });
  });

  it('forgets the last check once the reader is deleted, and logs nothing for it', async () => {
    const log = logged();
    const monitor = new ReaderAccessMonitor({ store: storeWith(null), organizationUrl: async () => ORG, gateway: azureDevOps(true).gateway, logger: log.logger });

    expect(await monitor.check('start-up')).toBeNull();
    expect(log.lines).toEqual([]);
  });
});
