// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { AdoCredentialChoice } from '@sigil-factory/shared';
import { describe, expect, it, vi } from 'vitest';
import { storableServicePrincipal, type ServicePrincipal } from '../credentials/service-principal.js';
import type { ConnectionIdentity } from './identity.js';
import { askAsPrincipal, OwnIdentitySource } from './own-identity.js';

const APP: ConnectionIdentity = { id: 'app-1', name: 'Sigil Factory app', signIn: '', kind: 'app' };

function principalValue(secret: string): string {
  const storable = storableServicePrincipal({ tenantId: '11111111-2222-4333-8444-555555555555', clientId: '66666666-7777-4888-9999-000000000000', method: 'secret', secret, secretExpiresAt: null }, 0);
  if ('problem' in storable) throw new Error(storable.problem);
  return storable.value;
}

/** An identity source over a choice, a stored principal and an `ask` a test can change. */
function source(initial: { choice?: AdoCredentialChoice; stored?: string | null; ask?: (principal: string) => Promise<ConnectionIdentity | null> } = {}) {
  const state = { choice: initial.choice ?? ('service-principal' as AdoCredentialChoice), stored: initial.stored === undefined ? principalValue('first-secret-value') : initial.stored };
  const ask = vi.fn(initial.ask ?? (async () => APP));
  const warn = vi.fn();
  const identity = new OwnIdentitySource({ choice: () => state.choice, storedPrincipal: async () => state.stored, ask, logger: { warn } });
  return { state, ask, warn, identity };
}

describe("who the factory is in Azure DevOps", () => {
  it('is not asked about with a personal access token', async () => {
    const { identity, ask } = source({ choice: 'pat' });

    expect(await identity.current()).toEqual({ credential: 'pat' });
    expect(ask).not.toHaveBeenCalled();
  });

  it('is asked once for the stored service principal, with that principal, and kept', async () => {
    const { identity, ask, state } = source();

    expect(await identity.current()).toEqual({ credential: 'service-principal', identity: APP });
    expect(await identity.current()).toEqual({ credential: 'service-principal', identity: APP });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledWith(state.stored);
  });

  it('is asked again for a replaced principal, and after a switch to the token and back', async () => {
    const { identity, ask, state } = source();
    await identity.current();

    state.stored = principalValue('second-secret-value');
    await identity.current();
    expect(ask).toHaveBeenCalledTimes(2);

    state.choice = 'pat';
    expect(await identity.current()).toEqual({ credential: 'pat' });
    state.choice = 'service-principal';
    await identity.current();
    expect(ask).toHaveBeenCalledTimes(3);
  });

  it('is not known while no service principal is stored', async () => {
    const { identity, ask } = source({ stored: null });

    expect(await identity.current()).toEqual({ credential: 'service-principal', identity: null });
    expect(ask).not.toHaveBeenCalled();
  });

  it('is not known when it cannot be learned, which is logged once for the principal, and asked again on the next call', async () => {
    const { identity, ask, warn } = source({ ask: async () => Promise.reject(new Error('Azure DevOps is unavailable')) });

    expect(await identity.current()).toEqual({ credential: 'service-principal', identity: null });
    expect(await identity.current()).toEqual({ credential: 'service-principal', identity: null });

    expect(ask).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith({ err: expect.objectContaining({ message: 'Azure DevOps is unavailable' }) }, expect.stringContaining('could not learn who the service principal is'));
  });

  it('is not known when Azure DevOps names nobody, which is logged once, and once more for another principal', async () => {
    const { identity, warn, state, ask } = source({ ask: async () => null });

    await identity.current();
    await identity.current();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith({}, expect.stringContaining('Azure DevOps did not say who the service principal is'));

    state.stored = principalValue('second-secret-value');
    await identity.current();
    expect(warn).toHaveBeenCalledTimes(2);

    // Once it is learned, it is kept.
    ask.mockImplementation(async () => APP);
    expect(await identity.current()).toEqual({ credential: 'service-principal', identity: APP });
  });

  it('is not known when the settings or the store cannot be read, which is logged once', async () => {
    const warn = vi.fn();
    const broken = new OwnIdentitySource({ choice: () => Promise.reject(new Error('database locked')), storedPrincipal: async () => null, ask: async () => APP, logger: { warn } });

    expect(await broken.current()).toEqual({ credential: 'service-principal', identity: null });
    await broken.current();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("asking connectionData as the service principal", () => {
  it("sends that principal's Entra token and reads who Azure DevOps says it is", async () => {
    const asked: { url: string; authorization: string }[] = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      asked.push({ url: String(input), authorization: (init?.headers as Record<string, string>).authorization! });
      return new Response(JSON.stringify({ authenticatedUser: { id: 'app-1', subjectDescriptor: 'aadsp.Y2JjNw', providerDisplayName: 'Sigil Factory app' } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const tokens = { token: vi.fn(async (principal: ServicePrincipal) => `token-for-${principal.clientId}`) };

    const ask = askAsPrincipal({ organizationUrl: 'https://dev.azure.com/example/', tokens, fetch: fetchImpl });

    expect(await ask(principalValue('first-secret-value'))).toEqual(APP);
    expect(asked).toEqual([{ url: 'https://dev.azure.com/example/_apis/connectionData?api-version=7.1-preview', authorization: 'Bearer token-for-66666666-7777-4888-9999-000000000000' }]);
    expect(tokens.token).toHaveBeenCalledWith(expect.objectContaining({ method: 'secret', secret: 'first-secret-value' }));
  });
});
