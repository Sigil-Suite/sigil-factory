// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { AdoCredentialChoice } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import { ADO_CREDENTIAL_NAMES } from '../credentials/choices.js';
import type { ServicePrincipal } from '../credentials/service-principal.js';
import { adoCredentialFrom, gitAuthHeader, MissingCredentialError, MISSING_CHOSEN } from './credential.js';

const PRINCIPAL: ServicePrincipal = { tenantId: '11111111-2222-4333-8444-555555555555', clientId: '66666666-7777-4888-9999-000000000000', method: 'secret', secret: 'test-secret-value' };
const SEALED = JSON.stringify({ version: 1, ...PRINCIPAL });

/** A credential store kept in memory, and token source that records what it was asked for. */
const parts = (stored: Record<string, string>) => {
  const asked: ServicePrincipal[] = [];
  let cleared = 0;
  const tokens = {
    token: async (principal: ServicePrincipal) => {
      asked.push(principal);
      return `entra-token-${asked.length}`;
    },
    clear: () => {
      cleared += 1;
    },
  };
  return { store: { get: async (name: string) => stored[name] ?? null }, tokens, asked, cleared: () => cleared };
};

describe('the Azure DevOps credential', () => {
  it('is the personal access token when nothing is chosen, read on every request', async () => {
    const stored: Record<string, string> = { 'azure-devops-pat': 'test-pat-1' };
    const { store } = parts(stored);
    const credential = adoCredentialFrom(store);

    expect(await credential()).toEqual({ kind: 'pat', token: 'test-pat-1' });
    stored['azure-devops-pat'] = 'test-pat-2';
    expect(await credential()).toEqual({ kind: 'pat', token: 'test-pat-2' });
  });

  it("is an Entra token for the stored service principal when that is chosen", async () => {
    const { store, tokens, asked } = parts({ 'azure-devops-pat': 'test-pat', 'azure-devops-service-principal': SEALED });
    const credential = adoCredentialFrom(store, { choice: () => 'service-principal', tokens });

    expect(await credential()).toEqual({ kind: 'bearer', token: 'entra-token-1' });
    expect(asked).toEqual([PRINCIPAL]);
  });

  it('follows a switch at once, in either direction, and drops the cached token when it does', async () => {
    let choice: AdoCredentialChoice = 'pat';
    const { store, tokens, cleared } = parts({ 'azure-devops-pat': 'test-pat', 'azure-devops-service-principal': SEALED });
    const credential = adoCredentialFrom(store, { choice: async () => choice, tokens });

    expect((await credential()).kind).toBe('pat');
    expect(cleared()).toBe(0);
    choice = 'service-principal';
    expect((await credential()).kind).toBe('bearer');
    expect((await credential()).kind).toBe('bearer');
    expect(cleared()).toBe(1);
    choice = 'pat';
    expect(await credential()).toEqual({ kind: 'pat', token: 'test-pat' });
    expect(cleared()).toBe(2);
  });

  it('never falls back to the other credential when the chosen one is missing', async () => {
    const onlyPat = parts({ 'azure-devops-pat': 'test-pat' });
    await expect(adoCredentialFrom(onlyPat.store, { choice: () => 'service-principal', tokens: onlyPat.tokens })()).rejects.toThrow(
      new MissingCredentialError('Azure DevOps is set to use the service principal, but none is stored'),
    );
    const onlyPrincipal = parts({ 'azure-devops-service-principal': SEALED });
    await expect(adoCredentialFrom(onlyPrincipal.store, { tokens: onlyPrincipal.tokens })()).rejects.toThrow('No Azure DevOps credential has been stored yet');
  });

  it('names the credential each choice reads, and why the factory waits without it', () => {
    expect(ADO_CREDENTIAL_NAMES).toEqual({ pat: 'azure-devops-pat', 'service-principal': 'azure-devops-service-principal' });
    expect(MISSING_CHOSEN).toEqual({ pat: 'no Azure DevOps credential is stored', 'service-principal': 'Azure DevOps is set to use the service principal, but none is stored' });
  });
});

describe('the header git sends', () => {
  it('is Basic with an empty user name for a personal access token', () => {
    expect(gitAuthHeader({ kind: 'pat', token: 'pat' })).toBe(`Authorization: Basic ${Buffer.from(':pat').toString('base64')}`);
  });

  it('is Bearer for an Entra token', () => {
    expect(gitAuthHeader({ kind: 'bearer', token: 'entra-token' })).toBe('Authorization: Bearer entra-token');
  });
});
