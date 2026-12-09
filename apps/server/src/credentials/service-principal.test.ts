// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { generateKeyPairSync, X509Certificate } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  certificateThumbprint,
  clientIdProblem,
  clientSecretProblem,
  expiringPartLabel,
  readCertificatePem,
  readServicePrincipal,
  servicePrincipalView,
  storableServicePrincipal,
  tenantIdProblem,
} from './service-principal.js';
import { selfSignedCertificate } from './testing.js';

const DAY = 86_400_000;
const NOW = Date.parse('2026-11-25T12:00:00Z');
const TENANT = '11111111-2222-4333-8444-555555555555';
const CLIENT = '66666666-7777-4888-9999-000000000000';
const SECRET = 'Abc8Q~test-secret-value_0123456789.WXYZ';
// One key pair and certificate for the whole file: making an RSA key takes a moment.
const made = selfSignedCertificate({ commonName: 'sigil-factory-test', notBefore: new Date(NOW - DAY), notAfter: new Date(NOW + 365 * DAY) });
const pem = `${made.certificatePem}\n${made.keyPem}`;

const problemOf = (result: object) => ('problem' in result ? (result as { problem: string }).problem : null);

describe('the IDs of a service principal', () => {
  it('takes a tenant as a GUID or a verified domain, and not a word that stands for many tenants', () => {
    expect(tenantIdProblem(TENANT)).toBeNull();
    expect(tenantIdProblem('contoso.onmicrosoft.com')).toBeNull();
    for (const wrong of ['common', 'organizations', '', 'not a tenant', '1111-2222']) {
      expect(tenantIdProblem(wrong), wrong).toContain('Give the directory (tenant) ID');
    }
  });

  it('takes a client ID as a GUID only', () => {
    expect(clientIdProblem(CLIENT.toUpperCase())).toBeNull();
    expect(clientIdProblem('sigil-factory')).toContain('Give the application (client) ID');
  });

  it("refuses a secret that is empty, has a space, or is the secret's ID, without quoting it", () => {
    expect(clientSecretProblem(SECRET)).toBeNull();
    expect(clientSecretProblem('')).toBe('No value was entered.');
    expect(clientSecretProblem('two words')).toContain('contains a space');
    const asId = clientSecretProblem(CLIENT);
    expect(asId).toBe("That looks like the secret's ID. Paste its value instead, which the Entra admin center shows only once, when the secret is made.");
  });
});

describe('reading a certificate and its private key', () => {
  it('reads them in either order, with other text around them, and gives the thumbprint as Entra shows it', () => {
    for (const text of [pem, `${made.keyPem}${made.certificatePem}`, `Bag Attributes\r\n${made.certificatePem.replace(/\n/g, '\r\n')}\r\n${made.keyPem}`]) {
      const read = readCertificatePem(text, NOW);
      expect(problemOf(read)).toBeNull();
      const { certificate } = read as { certificate: X509Certificate };
      // Node's own SHA-1 fingerprint, written as Entra writes a thumbprint: upper-case hex without colons.
      expect(certificateThumbprint(certificate)).toBe(certificate.fingerprint.replace(/:/g, ''));
      expect(certificateThumbprint(certificate)).toMatch(/^[0-9A-F]{40}$/);
    }
  });

  it('picks the certificate that belongs to the key from among others', () => {
    const other = selfSignedCertificate({ notBefore: new Date(NOW - DAY), notAfter: new Date(NOW + DAY) });
    const read = readCertificatePem(`${other.certificatePem}${made.certificatePem}${made.keyPem}`, NOW) as { certificate: X509Certificate };
    expect(read.certificate.checkPrivateKey(made.privateKey)).toBe(true);
  });

  it('says what is missing or wrong, and never quotes the key', () => {
    const other = selfSignedCertificate({ notBefore: new Date(NOW - DAY), notAfter: new Date(NOW + DAY) });
    const encrypted = made.privateKey.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'test-passphrase' }).toString();
    const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const cases: [string, string][] = [
      [made.certificatePem, 'No private key was found.'],
      [`${made.keyPem}${other.keyPem}${made.certificatePem}`, 'More than one private key was found.'],
      [`${encrypted}${made.certificatePem}`, 'The private key is protected by a passphrase.'],
      [made.keyPem, 'No certificate was found.'],
      [`-----BEGIN PRIVATE KEY-----\nbm90IGEga2V5\n-----END PRIVATE KEY-----\n${made.certificatePem}`, 'The private key could not be read.'],
      [`${ec}${made.certificatePem}`, 'The private key is not an RSA key.'],
      [`${made.keyPem}${other.certificatePem}`, 'The private key does not belong to the certificate.'],
      [`${made.keyPem}-----BEGIN CERTIFICATE-----\nbm90IGEgY2VydA==\n-----END CERTIFICATE-----`, 'A certificate could not be read.'],
      [`${pem}${' '.repeat(40_000)}`, 'which is too long for one certificate and its key'],
    ];
    for (const [text, problem] of cases) {
      const found = problemOf(readCertificatePem(text, NOW));
      expect(found, problem).toContain(problem);
      expect(found).not.toContain('BEGIN PRIVATE KEY');
    }
  });

  it('refuses a certificate that has already expired, saying when', () => {
    const old = selfSignedCertificate({ notBefore: new Date(NOW - 30 * DAY), notAfter: new Date(NOW - 2 * DAY) });
    expect(problemOf(readCertificatePem(`${old.certificatePem}${old.keyPem}`, NOW))).toBe(
      'The certificate expired on 2026-11-23. Make a new one, upload it to the app, and paste that.',
    );
  });
});

describe('a service principal ready for the credential store', () => {
  it('with a secret: seals the set, hints at the secret and shows the IDs, with the day given as its expiry', () => {
    const storable = storableServicePrincipal({ tenantId: ` ${TENANT} `, clientId: CLIENT, method: 'secret', secret: `${SECRET}\n`, secretExpiresAt: NOW + 90 * DAY }, NOW);
    expect(storable).toEqual({
      principal: { tenantId: TENANT, clientId: CLIENT, method: 'secret', secret: SECRET },
      value: JSON.stringify({ version: 1, tenantId: TENANT, clientId: CLIENT, method: 'secret', secret: SECRET }),
      hint: 'WXYZ',
      details: { tenantId: TENANT, clientId: CLIENT, method: 'secret', thumbprint: null, subject: null },
      expiresAt: NOW + 90 * DAY,
    });
    expect(JSON.stringify((storable as { details: object }).details)).not.toContain(SECRET);
  });

  it("with a certificate: keeps the key and the certificate, and shows the thumbprint, subject and the certificate's end", () => {
    const storable = storableServicePrincipal({ tenantId: TENANT, clientId: CLIENT, method: 'certificate', pem }, NOW) as Exclude<ReturnType<typeof storableServicePrincipal>, { problem: string }>;
    const certificate = new X509Certificate(made.certificatePem);
    expect(storable.hint).toBe('');
    expect(storable.expiresAt).toBe(Date.parse(certificate.validTo));
    expect(storable.details).toEqual({ tenantId: TENANT, clientId: CLIENT, method: 'certificate', thumbprint: certificateThumbprint(certificate), subject: 'CN=sigil-factory-test' });
    expect(JSON.stringify(storable.details)).not.toContain('PRIVATE KEY');
    expect(readServicePrincipal(storable.value)).toEqual(storable.principal);
    expect(storable.principal).toMatchObject({ method: 'certificate', certificate: certificate.toString() });
  });

  it('says what is wrong with an ID, a secret or a certificate', () => {
    expect(problemOf(storableServicePrincipal({ tenantId: 'common', clientId: CLIENT, method: 'secret', secret: SECRET, secretExpiresAt: null }, NOW))).toContain('tenant');
    expect(problemOf(storableServicePrincipal({ tenantId: TENANT, clientId: 'x', method: 'secret', secret: SECRET, secretExpiresAt: null }, NOW))).toContain('client');
    expect(problemOf(storableServicePrincipal({ tenantId: TENANT, clientId: CLIENT, method: 'secret', secret: '', secretExpiresAt: null }, NOW))).toBe('No value was entered.');
    expect(problemOf(storableServicePrincipal({ tenantId: TENANT, clientId: CLIENT, method: 'certificate', pem: made.keyPem }, NOW))).toContain('No certificate was found.');
  });
});

describe('the sealed value and the details', () => {
  it('reads back a secret, and refuses anything else without quoting it', () => {
    const value = JSON.stringify({ version: 1, tenantId: TENANT, clientId: CLIENT, method: 'secret', secret: SECRET });
    expect(readServicePrincipal(value)).toEqual({ tenantId: TENANT, clientId: CLIENT, method: 'secret', secret: SECRET });
    for (const damaged of ['not json', '[]', JSON.stringify({ version: 2, tenantId: TENANT, clientId: CLIENT, method: 'secret', secret: SECRET }), JSON.stringify({ version: 1, tenantId: TENANT, clientId: CLIENT, method: 'secret' }), JSON.stringify({ version: 1, tenantId: TENANT, clientId: CLIENT, method: 'certificate', privateKey: 'k' }), JSON.stringify({ version: 1, clientId: CLIENT, method: 'secret', secret: SECRET })]) {
      expect(() => readServicePrincipal(damaged), damaged).toThrow('The stored service principal cannot be read. Store it again on the Credentials screen.');
    }
  });

  it('shows the details of a service principal, and nothing for anything else', () => {
    expect(servicePrincipalView({ tenantId: TENANT, clientId: CLIENT, method: 'certificate', thumbprint: 'AB', subject: 'CN=x' })).toEqual({ tenantId: TENANT, clientId: CLIENT, method: 'certificate', thumbprint: 'AB', subject: 'CN=x' });
    expect(servicePrincipalView({ tenantId: TENANT, clientId: CLIENT, method: 'secret' })).toEqual({ tenantId: TENANT, clientId: CLIENT, method: 'secret', thumbprint: null, subject: null });
    expect(servicePrincipalView(null)).toBeNull();
    expect(servicePrincipalView({ tenantId: TENANT, clientId: CLIENT, method: 'password' })).toBeNull();
    expect(servicePrincipalView({ tenantId: TENANT, method: 'secret' })).toBeNull();
  });

  it('names the part that expires', () => {
    expect(expiringPartLabel({ tenantId: TENANT, clientId: CLIENT, method: 'certificate' })).toBe("Azure DevOps service principal's certificate");
    expect(expiringPartLabel({ tenantId: TENANT, clientId: CLIENT, method: 'secret' })).toBe("Azure DevOps service principal's client secret");
    expect(expiringPartLabel(null)).toBe("Azure DevOps service principal's client secret");
  });
});
