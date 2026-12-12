// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { storableReader } from '../credentials/reader.js';
import type { ServicePrincipal } from '../credentials/service-principal.js';
import { readerCredentialFrom } from './reader-credential.js';

const TOKEN = 'reader-pat-0123456789abcdef-WXYZ';
const TENANT = '11111111-2222-4333-8444-555555555555';
const CLIENT = '66666666-7777-4888-9999-000000000000';
const SECRET = 'Abc8Q~reader-secret-value_0123456789.QRST';

/** A credential store holding only what is given, by name. */
const storeOf = (values: Record<string, string>) => ({ get: async (name: string) => values[name] ?? null });
const sealed = (parts: Parameters<typeof storableReader>[0]) => {
  const result = storableReader(parts, Date.now());
  if ('problem' in result) {
    throw new Error(result.problem);
  }
  return result.value;
};

describe('the reader credential discovery signs in with', () => {
  it('is null while no reader is stored, whatever else is', async () => {
    expect(await readerCredentialFrom(storeOf({ 'azure-devops-pat': TOKEN }))()).toBeNull();
  });

  it('is a stored token, sent as a personal access token', async () => {
    const reader = readerCredentialFrom(storeOf({ 'azure-devops-reader': sealed({ kind: 'pat', token: TOKEN, expiresAt: null }) }));

    expect(await reader()).toEqual({ kind: 'pat', token: TOKEN });
  });

  it("is a stored service principal's Entra token, from the reader's own tokens", async () => {
    const asked: ServicePrincipal[] = [];
    const tokens = { token: async (principal: ServicePrincipal) => (asked.push(principal), 'entra-reader-token') };
    const reader = readerCredentialFrom(storeOf({ 'azure-devops-reader': sealed({ kind: 'service-principal', tenantId: TENANT, clientId: CLIENT, method: 'secret', secret: SECRET, secretExpiresAt: null }) }), { tokens });

    expect(await reader()).toEqual({ kind: 'bearer', token: 'entra-reader-token' });
    expect(asked).toEqual([{ tenantId: TENANT, clientId: CLIENT, method: 'secret', secret: SECRET }]);
  });

  it('is read again at every call, so a replaced or deleted reader is used or missed at once', async () => {
    const values: Record<string, string> = { 'azure-devops-reader': sealed({ kind: 'pat', token: TOKEN, expiresAt: null }) };
    const reader = readerCredentialFrom(storeOf(values));
    expect(await reader()).toEqual({ kind: 'pat', token: TOKEN });

    values['azure-devops-reader'] = sealed({ kind: 'pat', token: `${TOKEN}-2`, expiresAt: null });
    expect(await reader()).toEqual({ kind: 'pat', token: `${TOKEN}-2` });
    delete values['azure-devops-reader'];
    expect(await reader()).toBeNull();
  });

  it('fails, quoting nothing, for a stored value that is not a reader', async () => {
    await expect(readerCredentialFrom(storeOf({ 'azure-devops-reader': TOKEN }))()).rejects.toThrow('The stored reader credential cannot be read.');
  });
});
