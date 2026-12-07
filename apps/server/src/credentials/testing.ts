// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';

/**
 * Throwaway certificates for tests, made in memory with Node's own crypto: an RSA key pair
 * and a self-signed X.509 certificate for it. Node can read certificates but not make them,
 * so the few DER structures a certificate needs are encoded here. Nothing is written to
 * disk and no certificate is ever committed. Used by tests only.
 */

function length(size: number): Buffer {
  if (size < 0x80) {
    return Buffer.from([size]);
  }
  const bytes: number[] = [];
  for (let rest = size; rest > 0; rest = Math.floor(rest / 256)) {
    bytes.unshift(rest % 256);
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

const der = (tag: number, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
};

function objectId(dotted: string): Buffer {
  const [first, second, ...rest] = dotted.split('.').map(Number);
  const bytes = [first! * 40 + second!];
  for (const value of rest) {
    const chunk: number[] = [];
    for (let left = value; ; left = Math.floor(left / 128)) {
      chunk.unshift((left % 128) | (chunk.length > 0 ? 0x80 : 0));
      if (left < 128) {
        break;
      }
    }
    bytes.push(...chunk);
  }
  return der(0x06, Buffer.from(bytes));
}

/** A time as UTCTime, which X.509 uses until 2049, or GeneralizedTime from 2050. */
function time(at: Date): Buffer {
  const iso = at.toISOString().replace(/[-:T]/g, '').slice(0, 14);
  return at.getUTCFullYear() < 2050 ? der(0x17, Buffer.from(`${iso.slice(2)}Z`)) : der(0x18, Buffer.from(`${iso}Z`));
}

const SHA256_WITH_RSA = der(0x30, objectId('1.2.840.113549.1.1.11'), der(0x05));

export interface TestCertificate {
  /** The private key as PKCS #8 PEM. */
  keyPem: string;
  certificatePem: string;
  privateKey: KeyObject;
  publicKey: KeyObject;
}

/** A self-signed certificate for a new RSA key, valid between the two times. */
export function selfSignedCertificate(options: { commonName?: string; notBefore: Date; notAfter: Date; keyBits?: number }): TestCertificate {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: options.keyBits ?? 2048 });
  const name = der(0x30, der(0x31, der(0x30, objectId('2.5.4.3'), der(0x0c, Buffer.from(options.commonName ?? 'sigil-factory-test')))));
  const tbs = der(
    0x30,
    der(0x02, Buffer.from([0x01])),
    SHA256_WITH_RSA,
    name,
    der(0x30, time(options.notBefore), time(options.notAfter)),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
  );
  const signature = sign('sha256', tbs, privateKey);
  const certificate = der(0x30, tbs, SHA256_WITH_RSA, der(0x03, Buffer.concat([Buffer.from([0x00]), signature])));
  const base64 = certificate.toString('base64').replace(/.{1,64}/g, '$&\n');
  return {
    keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    certificatePem: `-----BEGIN CERTIFICATE-----\n${base64}-----END CERTIFICATE-----\n`,
    privateKey,
    publicKey,
  };
}
