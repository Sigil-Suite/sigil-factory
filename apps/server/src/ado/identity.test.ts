// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { connectionIdentity, identityKind, whoIsCalling } from './identity.js';
import { fakeAdo } from './testing.js';

describe('who Azure DevOps says the caller is', () => {
  it('is an app for a service principal, by its identity descriptor or its subject descriptor', () => {
    expect(
      connectionIdentity({ id: 'a1', descriptor: 'Microsoft.VisualStudio.Services.Claims.AadServicePrincipal;tenant\\object', providerDisplayName: 'Sigil Factory app', properties: { Account: { $value: 'app@tenant' } } }),
    ).toEqual({ id: 'a1', name: 'Sigil Factory app', signIn: 'app@tenant', kind: 'app' });
    expect(connectionIdentity({ id: 'a1', subjectDescriptor: 'aadsp.Y2JjNw' })?.kind).toBe('app');
  });

  it('is a person for a user signed in with Entra or a Microsoft account', () => {
    expect(connectionIdentity({ id: 'p1', descriptor: 'Microsoft.IdentityModel.Claims.ClaimsIdentity;tenant\\ana@example.com', providerDisplayName: 'Ana' })).toEqual({ id: 'p1', name: 'Ana', signIn: '', kind: 'person' });
    expect(connectionIdentity({ id: 'p1', subjectDescriptor: 'aad.MDA0' })?.kind).toBe('person');
    expect(connectionIdentity({ id: 'p1', subjectDescriptor: 'msa.MDA0' })?.kind).toBe('person');
  });

  it('is of an unknown kind when the descriptors say neither, and nobody when there is no ID', () => {
    expect(connectionIdentity({ id: 'x', descriptor: 'Something.Else;x' })).toEqual({ id: 'x', name: '(no name)', signIn: '', kind: 'unknown' });
    expect(connectionIdentity({ providerDisplayName: 'Nobody' })).toBeNull();
    expect(connectionIdentity(undefined)).toBeNull();
  });

  it("reads a kind from either descriptor alone, as a work item's history gives only the subject descriptor", () => {
    expect(identityKind(undefined, 'aadsp.Y2JjNw')).toBe('app');
    expect(identityKind(undefined, 'AAD.MDA0')).toBe('person');
    expect(identityKind('Microsoft.VisualStudio.Services.Claims.AadServicePrincipal;x', undefined)).toBe('app');
    expect(identityKind(undefined, undefined)).toBe('unknown');
  });

  it('is asked of connectionData with the credential the client sends', async () => {
    const { client, requests } = fakeAdo(() => ({ json: { authenticatedUser: { id: 'a1', subjectDescriptor: 'aadsp.Y2JjNw', providerDisplayName: 'Sigil Factory app' } } }));

    expect(await whoIsCalling(client)).toEqual({ id: 'a1', name: 'Sigil Factory app', signIn: '', kind: 'app' });
    expect(requests.map((request) => `${request.method} ${request.url.pathname}?${request.url.searchParams}`)).toEqual(['GET /example/_apis/connectionData?api-version=7.1-preview']);
  });

  it('is nobody when connectionData names nobody, or answers with nothing at all', async () => {
    expect(await whoIsCalling(fakeAdo(() => ({ json: {} })).client)).toBeNull();
    expect(await whoIsCalling(fakeAdo(() => ({ text: '' })).client)).toBeNull();
  });
});
