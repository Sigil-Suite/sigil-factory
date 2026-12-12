// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { readerExpiringLabel, readerShown, readReaderCredential, storableReader } from './reader.js';
import { selfSignedCertificate } from './testing.js';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-11T12:00:00Z');
const TOKEN = 'reader-pat-0123456789abcdef-WXYZ';
const TENANT = '11111111-2222-4333-8444-555555555555';
const CLIENT = '66666666-7777-4888-9999-000000000000';
const SECRET = 'Abc8Q~reader-secret-value_0123456789.QRST';
const made = selfSignedCertificate({ commonName: 'sigil-factory-reader', notBefore: new Date(NOW - DAY), notAfter: new Date(NOW + 90 * DAY) });

const stored = (result: ReturnType<typeof storableReader>) => {
  if ('problem' in result) {
    throw new Error(result.problem);
  }
  return result;
};

describe('storing the reader', () => {
  it('seals a token with its kind, trimmed, with its hint and the day it expires, and reads it back', () => {
    const reader = stored(storableReader({ kind: 'pat', token: `  ${TOKEN}\n`, expiresAt: NOW + 30 * DAY }, NOW));

    expect(reader).toMatchObject({ hint: 'WXYZ', details: { kind: 'pat' }, expiresAt: NOW + 30 * DAY });
    expect(readReaderCredential(reader.value)).toEqual({ kind: 'pat', token: TOKEN });
  });

  it('seals a service principal with a secret with its kind, and shows its IDs but never the secret', () => {
    const reader = stored(storableReader({ kind: 'service-principal', tenantId: TENANT, clientId: CLIENT, method: 'secret', secret: SECRET, secretExpiresAt: null }, NOW));

    expect(reader.details).toEqual({ kind: 'service-principal', tenantId: TENANT, clientId: CLIENT, method: 'secret', thumbprint: null, subject: null });
    expect(JSON.stringify(reader.details)).not.toContain(SECRET);
    expect(reader.hint).toBe('QRST');
    expect(readReaderCredential(reader.value)).toEqual({ kind: 'service-principal', principal: { tenantId: TENANT, clientId: CLIENT, method: 'secret', secret: SECRET } });
  });

  it("seals a service principal with a certificate, expiring when the certificate does", () => {
    const reader = stored(storableReader({ kind: 'service-principal', tenantId: TENANT, clientId: CLIENT, method: 'certificate', pem: `${made.keyPem}${made.certificatePem}` }, NOW));

    expect(reader.details).toMatchObject({ kind: 'service-principal', method: 'certificate', subject: 'CN=sigil-factory-reader' });
    expect(reader.expiresAt).toBe(NOW + 90 * DAY);
    const read = readReaderCredential(reader.value);
    expect(read.kind === 'service-principal' && read.principal.method === 'certificate' && read.principal.privateKey).toContain('PRIVATE KEY');
  });

  it('refuses what cannot be a token or a service principal, without quoting it', () => {
    const pasted = storableReader({ kind: 'pat', token: `${TOKEN} ${TOKEN}`, expiresAt: null }, NOW);
    expect(pasted).toEqual({ problem: expect.stringContaining('space') });
    expect(JSON.stringify(pasted)).not.toContain(TOKEN);
    expect(storableReader({ kind: 'pat', token: '   ', expiresAt: null }, NOW)).toEqual({ problem: 'No value was entered.' });
    expect(storableReader({ kind: 'service-principal', tenantId: 'common', clientId: CLIENT, method: 'secret', secret: SECRET, secretExpiresAt: null }, NOW)).toEqual({ problem: expect.stringContaining('tenant') });
  });
});

describe('reading the reader', () => {
  it('refuses a value that is not a reader, without quoting it', () => {
    const principal = { version: 1, tenantId: TENANT, clientId: CLIENT, method: 'secret', secret: SECRET };
    for (const value of ['not json', TOKEN, JSON.stringify({ version: 2, kind: 'pat', token: TOKEN }), JSON.stringify({ version: 1, kind: 'pat', token: '' }), JSON.stringify({ version: 1, kind: 'service-principal', principal: { ...principal, method: 'password' } }), JSON.stringify(principal), 'null']) {
      const thrown = (() => {
        try {
          readReaderCredential(value);
          return null;
        } catch (error) {
          return (error as Error).message;
        }
      })();
      expect(thrown, value).toBe('The stored reader credential cannot be read. Store it again on the Credentials screen.');
      expect(thrown).not.toContain(TOKEN);
      expect(thrown).not.toContain(SECRET);
    }
  });
});

describe('what is shown of the reader', () => {
  it('says its kind, and a service principal by its IDs; nothing for details that are not a reader’s', () => {
    expect(readerShown({ kind: 'pat' })).toEqual({ kind: 'pat', servicePrincipal: null });
    expect(readerShown({ kind: 'service-principal', tenantId: TENANT, clientId: CLIENT, method: 'secret', thumbprint: null, subject: null })).toEqual({
      kind: 'service-principal',
      servicePrincipal: { tenantId: TENANT, clientId: CLIENT, method: 'secret', thumbprint: null, subject: null },
    });
    expect(readerShown({ kind: 'service-principal' })).toBeNull();
    expect(readerShown({ tenantId: TENANT, clientId: CLIENT, method: 'secret' })).toBeNull();
    expect(readerShown(null)).toBeNull();
  });

  it('is named, where it is said to expire, by the part that does', () => {
    expect(readerExpiringLabel({ kind: 'pat' })).toBe('Azure DevOps reader token');
    expect(readerExpiringLabel({ kind: 'service-principal', tenantId: TENANT, clientId: CLIENT, method: 'secret' })).toBe("Azure DevOps reader's client secret");
    expect(readerExpiringLabel({ kind: 'service-principal', tenantId: TENANT, clientId: CLIENT, method: 'certificate' })).toBe("Azure DevOps reader's certificate");
  });
});
