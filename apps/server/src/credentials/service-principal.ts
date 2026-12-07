// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createHash, createPrivateKey, X509Certificate, type KeyObject } from 'node:crypto';
import type { ServicePrincipalView } from '@sigil-factory/shared';
import type { CredentialDetails } from '../db/schema.js';
import { secretHint } from './store.js';
import { credentialProblem } from './validate.js';

/**
 * The service principal the factory can sign in to Azure DevOps as: an app registered in
 * Microsoft Entra, with a client secret or a certificate. Nothing about a tenant or an app
 * is built in; every part is entered per install. The whole set is sealed as one value in
 * the credential store, so it is always replaced and deleted together, and what may be
 * shown of it is kept beside it as the credential's details. Everything here is pure: the
 * certificate and the key are read with Node's own crypto, in the process.
 */

export type ServicePrincipal = { tenantId: string; clientId: string } & (
  | { method: 'secret'; secret: string }
  /** The private key as PKCS #8 PEM, and the certificate as PEM. */
  | { method: 'certificate'; privateKey: string; certificate: string }
);

export type CertificatePrincipal = Extract<ServicePrincipal, { method: 'certificate' }>;

/** What a request or the admin command gives to store a service principal. */
export type ServicePrincipalParts = { tenantId: string; clientId: string } & ({ method: 'secret'; secret: string; secretExpiresAt: number | null } | { method: 'certificate'; pem: string });

/** A service principal ready for the credential store: the sealed value and what may be shown of it. */
export interface StorableServicePrincipal {
  principal: ServicePrincipal;
  /** The JSON that is sealed. */
  value: string;
  /** The last characters of a client secret; empty for a certificate. */
  hint: string;
  details: CredentialDetails;
  /** The certificate's end date, or the day a client secret expires if one was given. */
  expiresAt: number | null;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A verified domain of a tenant, such as contoso.onmicrosoft.com: at least two labels. */
const DOMAIN = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
/** Long enough for a 4096-bit key and its certificate, with a chain certificate or two beside them. */
const MAX_PEM_LENGTH = 32_768;
const CERTIFICATE_BLOCK = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g;
const KEY_BLOCK = /-----BEGIN ((?:RSA |EC |ENCRYPTED )?)PRIVATE KEY-----[\s\S]*?-----END \1PRIVATE KEY-----/g;
const VERSION = 1;

/** Why a tenant ID cannot be used, or null. A GUID, or a verified domain of the tenant. */
export function tenantIdProblem(tenantId: string): string | null {
  if (GUID.test(tenantId) || DOMAIN.test(tenantId)) {
    return null;
  }
  return 'Give the directory (tenant) ID: the GUID on the app\'s Overview page in the Entra admin center, or a verified domain of the tenant. "common" and "organizations" cannot be used by an app that signs in as itself.';
}

/** Why a client ID cannot be used, or null. */
export function clientIdProblem(clientId: string): string | null {
  return GUID.test(clientId) ? null : "Give the application (client) ID: the GUID on the app's Overview page in the Entra admin center.";
}

/** Why a client secret cannot be used, or null. The explanation never contains any part of it. */
export function clientSecretProblem(secret: string): string | null {
  const problem = credentialProblem(secret);
  if (problem) {
    return problem;
  }
  if (GUID.test(secret)) {
    return "That looks like the secret's ID. Paste its value instead, which the Entra admin center shows only once, when the secret is made.";
  }
  return null;
}

/** The certificate's SHA-1 thumbprint in upper-case hex, as the Entra admin center shows it. */
export const certificateThumbprint = (certificate: X509Certificate) => createHash('sha1').update(certificate.raw).digest('hex').toUpperCase();

/**
 * Reads a certificate and its private key from PEM, in either order and with anything
 * else around them, such as a chain certificate. The key must be an RSA key without a
 * passphrase, and one of the certificates must be the key's own.
 */
export function readCertificatePem(pem: string, now: number): { certificate: X509Certificate; key: KeyObject } | { problem: string } {
  if (pem.length > MAX_PEM_LENGTH) {
    return { problem: `The PEM text is ${pem.length} characters, which is too long for one certificate and its key.` };
  }
  const keys = [...pem.matchAll(KEY_BLOCK)];
  const certificates = pem.match(CERTIFICATE_BLOCK) ?? [];
  if (keys.length === 0) {
    return { problem: 'No private key was found. Paste the certificate and its private key, each with its BEGIN and END lines (for a .pfx file: openssl pkcs12 -in app.pfx -nodes).' };
  }
  if (keys.length > 1) {
    return { problem: 'More than one private key was found. Paste only the key that belongs to the certificate.' };
  }
  const [block, kind] = [keys[0]![0], keys[0]![1]];
  if (kind === 'ENCRYPTED ') {
    return { problem: 'The private key is protected by a passphrase. Export it without one (openssl pkey -in key.pem -out plain.pem); it is sealed in the credential store instead.' };
  }
  if (certificates.length === 0) {
    return { problem: 'No certificate was found. Paste the certificate too, with its BEGIN CERTIFICATE and END CERTIFICATE lines: its thumbprint is what Microsoft Entra knows it by.' };
  }
  let key: KeyObject;
  try {
    key = createPrivateKey(block);
  } catch {
    return { problem: 'The private key could not be read. Paste it as it was exported, with its BEGIN and END lines.' };
  }
  if (key.asymmetricKeyType !== 'rsa') {
    return { problem: 'The private key is not an RSA key. Microsoft Entra accepts an RSA certificate for an app that signs in as itself.' };
  }
  let unreadable = false;
  for (const text of certificates) {
    let certificate: X509Certificate;
    try {
      certificate = new X509Certificate(text);
    } catch {
      unreadable = true;
      continue;
    }
    if (!certificate.checkPrivateKey(key)) {
      continue;
    }
    const end = Date.parse(certificate.validTo);
    if (end < now) {
      return { problem: `The certificate expired on ${new Date(end).toISOString().slice(0, 10)}. Make a new one, upload it to the app, and paste that.` };
    }
    return { certificate, key };
  }
  return { problem: unreadable ? 'A certificate could not be read. Paste it as it was exported, with its BEGIN and END lines.' : 'The private key does not belong to the certificate. Paste the certificate that was made with this key.' };
}

/** Checks the parts and makes them ready for the credential store, or says what is wrong. No explanation contains a secret. */
export function storableServicePrincipal(parts: ServicePrincipalParts, now: number): StorableServicePrincipal | { problem: string } {
  const tenantId = parts.tenantId.trim();
  const clientId = parts.clientId.trim();
  const problem = tenantIdProblem(tenantId) ?? clientIdProblem(clientId);
  if (problem) {
    return { problem };
  }
  if (parts.method === 'secret') {
    const secret = parts.secret.trim();
    const secretProblem = clientSecretProblem(secret);
    if (secretProblem) {
      return { problem: secretProblem };
    }
    const principal: ServicePrincipal = { tenantId, clientId, method: 'secret', secret };
    return { principal, value: sealedText(principal), hint: secretHint(secret), details: { tenantId, clientId, method: 'secret', thumbprint: null, subject: null }, expiresAt: parts.secretExpiresAt };
  }
  const read = readCertificatePem(parts.pem, now);
  if ('problem' in read) {
    return read;
  }
  const principal: ServicePrincipal = {
    tenantId,
    clientId,
    method: 'certificate',
    privateKey: read.key.export({ type: 'pkcs8', format: 'pem' }).toString(),
    certificate: read.certificate.toString(),
  };
  return {
    principal,
    value: sealedText(principal),
    hint: '',
    details: { tenantId, clientId, method: 'certificate', thumbprint: certificateThumbprint(read.certificate), subject: read.certificate.subject.replace(/\n/g, ', ') },
    expiresAt: Date.parse(read.certificate.validTo),
  };
}

const sealedText = (principal: ServicePrincipal) => JSON.stringify({ version: VERSION, ...principal });

/** The service principal from its sealed value. Throws, without quoting it, when the value is not one. */
export function readServicePrincipal(value: string): ServicePrincipal {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(value) as Record<string, unknown>;
  } catch {
    parsed = {};
  }
  const text = (key: string) => (typeof parsed[key] === 'string' ? (parsed[key] as string) : '');
  const [tenantId, clientId] = [text('tenantId'), text('clientId')];
  if (parsed.version === VERSION && tenantId && clientId) {
    if (parsed.method === 'secret' && text('secret')) {
      return { tenantId, clientId, method: 'secret', secret: text('secret') };
    }
    if (parsed.method === 'certificate' && text('privateKey') && text('certificate')) {
      return { tenantId, clientId, method: 'certificate', privateKey: text('privateKey'), certificate: text('certificate') };
    }
  }
  throw new Error('The stored service principal cannot be read. Store it again on the Credentials screen.');
}

/** What may be shown of a stored service principal, from its details; null when they are not a service principal's. */
export function servicePrincipalView(details: CredentialDetails | null): ServicePrincipalView | null {
  const text = (key: string) => (typeof details?.[key] === 'string' ? (details[key] as string) : null);
  const [tenantId, clientId, method] = [text('tenantId'), text('clientId'), text('method')];
  if (!tenantId || !clientId || (method !== 'secret' && method !== 'certificate')) {
    return null;
  }
  return { tenantId, clientId, method, thumbprint: text('thumbprint'), subject: text('subject') };
}

/** What a stored service principal is called where it is said to expire: the part that does. */
export const expiringPartLabel = (details: CredentialDetails | null) =>
  servicePrincipalView(details)?.method === 'certificate' ? "Azure DevOps service principal's certificate" : "Azure DevOps service principal's client secret";
