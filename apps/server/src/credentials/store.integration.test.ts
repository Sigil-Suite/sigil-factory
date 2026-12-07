// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { adoCredentialFrom, MissingCredentialError } from '../ado/credential.js';
import type { DbHandle } from '../db/client.js';
import { credentials } from '../db/schema.js';
import { openTestDatabase } from '../db/testing.js';
import { DecryptionError, generateKey } from './crypto.js';
import { CREDENTIAL_NAMES, CredentialStore, CredentialUnreadableError } from './store.js';

const PAT = 'pat-0123456789abcdefghijklmnopqrstuvwxyz-WXYZ';

describe('CredentialStore', () => {
  let handle: DbHandle;
  let store: CredentialStore;
  let clock: number;
  const masterKey = generateKey();

  beforeEach(async () => {
    handle = await openTestDatabase();
    clock = 1_000;
    store = new CredentialStore(handle.db, masterKey, () => clock);
  });

  afterEach(() => handle.close());

  it('stores a credential and reads it back', async () => {
    await store.set('azure-devops-pat', PAT);

    expect(await store.get('azure-devops-pat')).toBe(PAT);
  });

  it('returns null for a credential that was never stored', async () => {
    expect(await store.get('missing')).toBeNull();
    expect(await store.info('missing')).toBeNull();
  });

  it('never writes the value to the database in the clear', async () => {
    await store.set('azure-devops-pat', PAT);

    const [row] = await handle.db.select().from(credentials);
    const stored = JSON.stringify(row);
    expect(stored).not.toContain(PAT);
    expect(stored).not.toContain(Buffer.from(PAT).toString('base64'));
    expect(stored).not.toContain(masterKey.toString('base64'));
  });

  it('describes a credential without its value', async () => {
    const info = await store.set('azure-devops-pat', PAT, { expiresAt: 9_000 });

    expect(info).toEqual({ name: 'azure-devops-pat', hint: 'WXYZ', details: null, expiresAt: 9_000, createdAt: 1_000, updatedAt: 1_000, readable: true });
    expect(await store.list()).toEqual([info]);
  });

  it('keeps the hint and details a credential of several parts gives, in plain view, and clears them when it is replaced without', async () => {
    const details = { tenantId: 'tenant', clientId: 'client', method: 'certificate', thumbprint: 'ABCDEF', subject: null };
    const value = JSON.stringify({ secret: PAT });
    const info = await store.set('azure-devops-service-principal', value, { hint: '', details, expiresAt: 9_000 });

    expect(info).toMatchObject({ hint: '', details, expiresAt: 9_000 });
    expect(await store.info('azure-devops-service-principal')).toEqual(info);
    expect(await store.get('azure-devops-service-principal')).toBe(value);
    const [row] = await handle.db.select().from(credentials);
    expect(row!.details).toEqual(details);
    expect(JSON.stringify(row)).not.toContain(PAT);

    expect(await store.set('azure-devops-service-principal', 'replacement-value-0123456789')).toMatchObject({ hint: '6789', details: null, expiresAt: null });
  });

  it('gives no hint for a short value', async () => {
    expect((await store.set('short', 'tiny-secret')).hint).toBe('');
  });

  it('replaces a credential with a fresh data key, keeping when it was first stored', async () => {
    await store.set('claude', 'first-value-0123456789');
    const [before] = await handle.db.select().from(credentials);
    clock = 2_000;

    const info = await store.set('claude', 'second-value-0123456789');

    const [after] = await handle.db.select().from(credentials);
    expect(await store.get('claude')).toBe('second-value-0123456789');
    expect(info).toMatchObject({ createdAt: 1_000, updatedAt: 2_000, hint: '6789' });
    expect(after!.sealedDataKey).not.toBe(before!.sealedDataKey);
  });

  it('rejects an empty value', async () => {
    await expect(store.set('claude', '')).rejects.toThrow('cannot be empty');
  });

  it('deletes a credential', async () => {
    await store.set('claude', PAT);

    expect(await store.delete('claude')).toBe(true);
    expect(await store.delete('claude')).toBe(false);
    expect(await store.get('claude')).toBeNull();
  });

  it('reports a credential sealed with another master key as unreadable', async () => {
    await store.set('claude', PAT);
    const other = new CredentialStore(handle.db, generateKey());

    await expect(other.get('claude')).rejects.toBeInstanceOf(CredentialUnreadableError);
    expect((await other.info('claude'))?.readable).toBe(false);
  });

  it('refuses a sealed value that was moved to another credential', async () => {
    await store.set('claude', PAT);
    await store.set('azure-devops-pat', 'another-value-0123456789');
    const [claude] = (await handle.db.select().from(credentials)).filter((row) => row.name === 'claude');
    await handle.db.update(credentials).set({ sealedValue: claude!.sealedValue, sealedDataKey: claude!.sealedDataKey });

    await expect(store.get('azure-devops-pat')).rejects.toBeInstanceOf(DecryptionError);
  });

  describe('renameWithin', () => {
    it('moves a credential to another name, sealed again for it, with what is shown about it', async () => {
      await store.set('slack-webhook-url@Old', 'https://example.test/hook-0123456789', { expiresAt: 50_000 });
      const before = (await store.info('slack-webhook-url@Old'))!;
      clock = 2_000;

      expect(await handle.db.transaction((tx) => store.renameWithin(tx, 'slack-webhook-url@Old', 'slack-webhook-url@New'))).toBe(true);

      expect(await store.get('slack-webhook-url@New')).toBe('https://example.test/hook-0123456789');
      expect(await store.info('slack-webhook-url@Old')).toBeNull();
      expect(await store.info('slack-webhook-url@New')).toEqual({ ...before, name: 'slack-webhook-url@New', updatedAt: 2_000 });
    });

    it('leaves a credential it cannot open, or one that is not there, where it is', async () => {
      await new CredentialStore(handle.db, generateKey()).set('slack-webhook-url@Old', 'https://example.test/hook');

      expect(await handle.db.transaction((tx) => store.renameWithin(tx, 'slack-webhook-url@Old', 'slack-webhook-url@New'))).toBe(false);
      expect(await handle.db.transaction((tx) => store.renameWithin(tx, 'missing', 'elsewhere'))).toBe(false);

      expect((await store.list()).map((each) => each.name)).toEqual(['slack-webhook-url@Old']);
    });
  });
});

describe('adoCredentialFrom', () => {
  it('reads the personal access token from the store on every call', async () => {
    const values: (string | null)[] = ['first', 'second'];
    const credential = adoCredentialFrom({
      get: async (name) => (name === CREDENTIAL_NAMES.azureDevOpsPat ? values.shift()! : null),
    });

    expect(await credential()).toEqual({ kind: 'pat', token: 'first' });
    expect(await credential()).toEqual({ kind: 'pat', token: 'second' });
  });

  it('fails clearly when no token is stored', async () => {
    await expect(adoCredentialFrom({ get: async () => null })()).rejects.toBeInstanceOf(MissingCredentialError);
  });
});
