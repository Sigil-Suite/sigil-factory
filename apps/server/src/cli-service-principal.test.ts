// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  adoChoiceSaid,
  adoChoiceStatusLine,
  credentialStatusLine,
  describeServicePrincipal,
  keyFileModeProblem,
  parseAdoChoice,
  parseServicePrincipalCommand,
  pemFileUnreadableSaid,
  pemPasteComplete,
  SET_SERVICE_PRINCIPAL_USAGE,
  servicePrincipalStoredSaid,
  USE_AZURE_DEVOPS_USAGE,
} from './cli-service-principal.js';
import { UsageError } from './cli-settings.js';
import type { CredentialInfo } from './credentials/store.js';

const TENANT = '11111111-2222-4333-8444-555555555555';
const CLIENT = '66666666-7777-4888-9999-000000000000';
const DAY_2027 = Date.parse('2027-03-01T23:59:59Z');

const usage = (call: () => unknown) => {
  try {
    call();
  } catch (error) {
    expect(error).toBeInstanceOf(UsageError);
    return (error as Error).message;
  }
  throw new Error('expected a UsageError');
};
const info = (over: Partial<CredentialInfo> = {}): CredentialInfo => ({ name: 'azure-devops-service-principal', hint: 'WXYZ', details: null, expiresAt: null, createdAt: 0, updatedAt: 0, readable: true, ...over });
const SECRET_DETAILS = { tenantId: TENANT, clientId: CLIENT, method: 'secret', thumbprint: null, subject: null };
const CERTIFICATE_DETAILS = { tenantId: TENANT, clientId: CLIENT, method: 'certificate', thumbprint: 'ABCDEF', subject: 'CN=sigil-factory' };

describe('set-service-principal', () => {
  it('takes a secret, with the day it expires if given, but never the secret itself', () => {
    expect(parseServicePrincipalCommand([TENANT, CLIENT, 'secret'])).toEqual({ tenantId: TENANT, clientId: CLIENT, method: 'secret', secretExpiresAt: null });
    expect(parseServicePrincipalCommand([TENANT, CLIENT, 'secret', '--expires', '2027-03-01'])).toEqual({ tenantId: TENANT, clientId: CLIENT, method: 'secret', secretExpiresAt: DAY_2027 });
    expect(usage(() => parseServicePrincipalCommand([TENANT, CLIENT, 'secret', '--secret', 'x']))).toContain('The secret itself is never an argument: it is asked for.');
    expect(usage(() => parseServicePrincipalCommand([TENANT, CLIENT, 'secret', '--expires', 'March']))).toContain('Give the day the client secret expires as YYYY-MM-DD.');
  });

  it('takes a certificate pasted at the prompt, or read from its two files', () => {
    expect(parseServicePrincipalCommand([TENANT, CLIENT, 'certificate'])).toEqual({ tenantId: TENANT, clientId: CLIENT, method: 'certificate', keyFile: null, certFile: null });
    expect(parseServicePrincipalCommand([TENANT, CLIENT, 'certificate', '--cert-file', 'app.crt', '--key-file', 'app.key'])).toEqual({ tenantId: TENANT, clientId: CLIENT, method: 'certificate', keyFile: 'app.key', certFile: 'app.crt' });
    expect(usage(() => parseServicePrincipalCommand([TENANT, CLIENT, 'certificate', '--key-file', 'app.key']))).toContain('Give both --key-file and --cert-file, or neither to paste them.');
    expect(usage(() => parseServicePrincipalCommand([TENANT, CLIENT, 'certificate', '--key-file']))).toContain('--key-file needs a value.');
    expect(usage(() => parseServicePrincipalCommand([TENANT, CLIENT, 'certificate', '--expires', '2027-03-01']))).toContain('"--expires" is not an option of set-service-principal certificate.');
  });

  it('shows its usage when the IDs or the method are missing', () => {
    for (const args of [[], [TENANT], [TENANT, CLIENT], [TENANT, CLIENT, 'password'], [' ', CLIENT, 'secret']]) {
      expect(usage(() => parseServicePrincipalCommand(args))).toBe(SET_SERVICE_PRINCIPAL_USAGE);
    }
  });
});

describe('the permissions of a private key file', () => {
  it('refuse a key that other users can read or change on Linux and macOS, saying how to fix it', () => {
    for (const platform of ['linux', 'darwin'] as const) {
      expect(keyFileModeProblem('/home/ana/app.key', 0o100600, platform)).toBeNull();
      expect(keyFileModeProblem('/home/ana/app.key', 0o100400, platform)).toBeNull();
      expect(keyFileModeProblem('/home/ana/app.key', 0o100644, platform)).toBe(
        'The private key file /home/ana/app.key can be read or changed by other users of this machine. Make it yours alone first (chmod 600 "/home/ana/app.key"), then run the command again. Nothing was stored.',
      );
      expect(keyFileModeProblem('/home/ana/app.key', 0o100620, platform)).not.toBeNull();
    }
  });

  it('leave Windows to its own access lists, which the mode does not show', () => {
    expect(keyFileModeProblem('C:\\app.key', 0o100666, 'win32')).toBeNull();
  });
});

describe('a certificate or key file that cannot be read', () => {
  const files = { tenantId: TENANT, clientId: CLIENT, keyFile: '/home/ana/.config/sigil/factory-app.key', certFile: '/home/ana/.config/sigil/factory-app.crt' };

  it("says, when permission is refused, that the service account cannot read it, and shows the piped form that works", () => {
    for (const code of ['EACCES', 'EPERM']) {
      for (const platform of ['linux', 'darwin'] as const) {
        expect(pemFileUnreadableSaid('private key', files.keyFile, code, files, platform)).toBe(
          [
            `The private key file /home/ana/.config/sigil/factory-app.key could not be read (${code}).`,
            "The admin command of an installed factory runs as the factory's service account, which cannot read a file only you can read.",
            'Pipe the key and the certificate to it instead, which needs no change to their permissions:',
            `  cat "/home/ana/.config/sigil/factory-app.key" "/home/ana/.config/sigil/factory-app.crt" | sudo sigil-factory set-service-principal ${TENANT} ${CLIENT} certificate`,
            'Nothing was stored.',
          ].join('\n'),
        );
      }
    }
    expect(pemFileUnreadableSaid('certificate', files.certFile, 'EACCES', files, 'linux')).toMatch(/^The certificate file \/home\/ana\/\.config\/sigil\/factory-app\.crt could not be read \(EACCES\)\.\n/);
  });

  it('says only what went wrong for a missing file, another error, or on Windows', () => {
    expect(pemFileUnreadableSaid('private key', files.keyFile, 'ENOENT', files, 'linux')).toBe('The private key file /home/ana/.config/sigil/factory-app.key could not be read: there is no such file. Nothing was stored.');
    expect(pemFileUnreadableSaid('certificate', files.certFile, 'EISDIR', files, 'linux')).toBe('The certificate file /home/ana/.config/sigil/factory-app.crt could not be read (EISDIR). Nothing was stored.');
    expect(pemFileUnreadableSaid('certificate', files.certFile, undefined, files, 'linux')).toBe('The certificate file /home/ana/.config/sigil/factory-app.crt could not be read. Nothing was stored.');
    expect(pemFileUnreadableSaid('private key', 'C:\\app.key', 'EPERM', files, 'win32')).toBe('The private key file C:\\app.key could not be read (EPERM). Nothing was stored.');
  });
});

describe('the hidden prompt for PEM text', () => {
  it('is done once a whole certificate and a whole private key have arrived, in either order', () => {
    expect(pemPasteComplete('-----BEGIN CERTIFICATE-----\nx\n-----END CERTIFICATE-----\n')).toBe(false);
    expect(pemPasteComplete('-----END CERTIFICATE-----\n-----BEGIN PRIVATE KEY-----\nx')).toBe(false);
    expect(pemPasteComplete('-----END RSA PRIVATE KEY-----\n-----END CERTIFICATE-----\n')).toBe(true);
    expect(pemPasteComplete('-----END CERTIFICATE-----\n-----END PRIVATE KEY-----\n')).toBe(true);
  });
});

describe('use-azure-devops', () => {
  it('takes one of the two credentials', () => {
    expect(parseAdoChoice(['pat'])).toBe('pat');
    expect(parseAdoChoice(['service-principal'])).toBe('service-principal');
    for (const args of [[], ['auto'], ['pat', 'extra']]) {
      expect(usage(() => parseAdoChoice(args))).toBe(USE_AZURE_DEVOPS_USAGE);
    }
  });

  it('says it applies at once, and how to store the chosen one when it is missing', () => {
    expect(adoChoiceSaid('service-principal', true)).toBe('The factory signs in to Azure DevOps with the service principal from its next request; no restart is needed.');
    expect(adoChoiceSaid('service-principal', false)).toContain('It is not stored yet, so the factory cannot reach Azure DevOps until it is: factory set-service-principal.');
    expect(adoChoiceSaid('pat', false)).toContain('the personal access token from its next request; no restart is needed. It is not stored yet, so the factory cannot reach Azure DevOps until it is: factory set-credential azure-devops-pat.');
  });
});

describe('what is shown of a stored service principal', () => {
  it('with a secret: its IDs, the end of the secret and the day it expires', () => {
    expect(describeServicePrincipal(info({ details: SECRET_DETAILS, expiresAt: DAY_2027 }))).toBe(`tenant ${TENANT}, client ${CLIENT}, client secret ending in WXYZ, expires 2027-03-01`);
    expect(describeServicePrincipal(info({ details: SECRET_DETAILS, hint: '' }))).toBe(`tenant ${TENANT}, client ${CLIENT}, client secret (too short to hint at), no expiry day recorded`);
  });

  it('with a certificate: its IDs, its thumbprint and subject, and its end', () => {
    expect(describeServicePrincipal(info({ details: CERTIFICATE_DETAILS, hint: '', expiresAt: DAY_2027 }))).toBe(`tenant ${TENANT}, client ${CLIENT}, certificate ABCDEF (CN=sigil-factory), expires 2027-03-01`);
    expect(describeServicePrincipal(info({ details: { ...CERTIFICATE_DETAILS, subject: null }, hint: '' }))).toBe(`tenant ${TENANT}, client ${CLIENT}, certificate ABCDEF, expires on an unknown day`);
    expect(describeServicePrincipal(info())).toBe('its details cannot be read; store it again');
  });

  it('says once it is stored whether the factory uses it yet', () => {
    const stored = info({ details: SECRET_DETAILS });
    expect(servicePrincipalStoredSaid(stored, 'service-principal')).toBe(
      `Stored the service principal: ${describeServicePrincipal(stored)}. The factory uses it from its next request, and a factory that was waiting for it starts within half a minute; no restart is needed.`,
    );
    expect(servicePrincipalStoredSaid(stored, 'pat')).toContain('The factory still uses the personal access token; switch with: factory use-azure-devops service-principal');
  });
});

describe('status', () => {
  it('shows each credential by its hint, the service principal by what is safe, and never a value', () => {
    expect(credentialStatusLine(info({ name: 'azure-devops-pat' }))).toBe('  azure-devops-pat: ends in WXYZ');
    expect(credentialStatusLine(info({ name: 'claude-api-key', hint: '' }))).toBe('  claude-api-key: ends in (hidden)');
    expect(credentialStatusLine(info({ details: SECRET_DETAILS }))).toBe(`  azure-devops-service-principal: tenant ${TENANT}, client ${CLIENT}, client secret ending in WXYZ, no expiry day recorded`);
    expect(credentialStatusLine(info({ readable: false }))).toBe('  azure-devops-service-principal: unreadable with this master key');
  });

  it('says which Azure DevOps credential is in use, and when it is not stored', () => {
    expect(adoChoiceStatusLine('pat', true)).toBe('Azure DevOps uses: the personal access token');
    expect(adoChoiceStatusLine('service-principal', false)).toBe('Azure DevOps uses: the service principal (not stored: the factory cannot reach Azure DevOps)');
  });
});
