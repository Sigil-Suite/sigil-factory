// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { credentialDataKeyContext, credentialValueContext, totpSecretContext } from './contexts.js';
import { generateKey, keyFingerprint, open, seal } from './crypto.js';
import {
  checkReport,
  countItems,
  describeItems,
  listItems,
  parseRotateArguments,
  planRotation,
  refusalReport,
  rotatedReport,
  rotationNextSteps,
  serviceAnswers,
  serviceRunningMessage,
  surveyRotation,
  verifyRotation,
  type RotationPlan,
  type SealedCredential,
  type SealedRows,
  type SealedUser,
} from './rotation.js';

// Made-up values: nothing here is a real credential.
const VALUE = 'made-up-token-0123456789';
const TOTP = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

const oldKey = generateKey();
const newKey = generateKey();
const otherKey = generateKey();

/** A credential row sealed the way the credential store seals one. */
function credential(masterKey: Buffer, name: string, value = VALUE): SealedCredential {
  const dataKey = generateKey();
  return {
    name,
    sealedValue: seal(dataKey, Buffer.from(value, 'utf8'), credentialValueContext(name)),
    sealedDataKey: seal(masterKey, dataKey, credentialDataKeyContext(name)),
    masterKeyId: keyFingerprint(masterKey),
  };
}

const user = (masterKey: Buffer, username: string, secret = TOTP): SealedUser => ({
  username,
  sealedTotpSecret: seal(masterKey, Buffer.from(secret, 'utf8'), totpSecretContext(username)),
});

/** The rows as they would be after writing a plan. */
function apply(rows: SealedRows, plan: Extract<RotationPlan, { outcome: 'rotate' }>): SealedRows {
  return {
    credentials: rows.credentials.map((row) => ({ ...row, ...plan.credentials.find((changed) => changed.name === row.name) })),
    users: rows.users.map((row) => ({ ...row, ...plan.users.find((changed) => changed.username === row.username) })),
  };
}

const rotate = (rows: SealedRows, options?: { skipUnreadable?: boolean }) => {
  const plan = planRotation(oldKey, newKey, rows, options);
  if (plan.outcome !== 'rotate') {
    throw new Error('expected a plan to rotate');
  }
  return plan;
};

/** What the credential store would give back for a row, with this master key. */
function read(masterKey: Buffer, row: SealedCredential): string {
  const dataKey = open(masterKey, row.sealedDataKey, credentialDataKeyContext(row.name));
  return open(dataKey, row.sealedValue, credentialValueContext(row.name)).toString('utf8');
}

describe('planRotation', () => {
  it('seals every data key and authenticator secret with the new key, and they give back what they held', () => {
    const rows = { credentials: [credential(oldKey, 'azure-devops-pat'), credential(oldKey, 'slack-webhook@Contoso Labs/Sandbox', 'https://hooks.example/abc')], users: [user(oldKey, 'ana')] };

    const plan = rotate(rows);
    const after = apply(rows, plan);

    expect(plan).toMatchObject({ oldKeyId: keyFingerprint(oldKey), newKeyId: keyFingerprint(newKey), unreadable: { credentials: [], users: [] } });
    expect(after.credentials.map((row) => row.masterKeyId)).toEqual([keyFingerprint(newKey), keyFingerprint(newKey)]);
    expect(read(newKey, after.credentials[0]!)).toBe(VALUE);
    expect(read(newKey, after.credentials[1]!)).toBe('https://hooks.example/abc');
    expect(open(newKey, after.users[0]!.sealedTotpSecret, totpSecretContext('ana')).toString('utf8')).toBe(TOTP);
    expect(verifyRotation(oldKey, newKey, rows, after)).toEqual([]);
  });

  it('leaves the values themselves alone and no longer opens with the old key', () => {
    const rows = { credentials: [credential(oldKey, 'claude-api-key')], users: [user(oldKey, 'ana')] };

    const after = apply(rows, rotate(rows));

    expect(after.credentials[0]!.sealedValue).toBe(rows.credentials[0]!.sealedValue);
    expect(after.credentials[0]!.sealedDataKey).not.toBe(rows.credentials[0]!.sealedDataKey);
    expect(() => read(oldKey, after.credentials[0]!)).toThrow();
    expect(() => open(oldKey, after.users[0]!.sealedTotpSecret, totpSecretContext('ana'))).toThrow();
  });

  it('never puts a value, a secret or a key in the plan', () => {
    const rows = { credentials: [credential(oldKey, 'claude-api-key')], users: [user(oldKey, 'ana')] };

    const text = JSON.stringify(rotate(rows));

    for (const secret of [VALUE, TOTP, oldKey.toString('base64'), newKey.toString('base64'), oldKey.toString('hex'), newKey.toString('hex')]) {
      expect(text).not.toContain(secret);
    }
  });

  it('refuses when something cannot be read, and names it', () => {
    const rows = {
      credentials: [credential(oldKey, 'azure-devops-pat'), credential(otherKey, 'claude-api-key')],
      users: [user(oldKey, 'ana'), user(otherKey, 'ben')],
    };

    expect(planRotation(oldKey, newKey, rows)).toEqual({ outcome: 'refused', unreadable: { credentials: ['claude-api-key'], users: ['ben'] } });
  });

  it('with the skip, rotates the rest and leaves what cannot be read as it is', () => {
    const rows = {
      credentials: [credential(oldKey, 'azure-devops-pat'), credential(otherKey, 'claude-api-key')],
      users: [user(oldKey, 'ana'), user(otherKey, 'ben')],
    };

    const plan = rotate(rows, { skipUnreadable: true });
    const after = apply(rows, plan);

    expect(plan.credentials.map((row) => row.name)).toEqual(['azure-devops-pat']);
    expect(plan.users.map((row) => row.username)).toEqual(['ana']);
    expect(plan.unreadable).toEqual({ credentials: ['claude-api-key'], users: ['ben'] });
    expect(after.credentials[1]).toEqual(rows.credentials[1]);
    expect(after.users[1]).toEqual(rows.users[1]);
    expect(read(otherKey, after.credentials[1]!)).toBe(VALUE);
    expect(verifyRotation(oldKey, newKey, rows, after)).toEqual([]);
  });

  it('plans nothing when nothing is stored', () => {
    const rows = { credentials: [], users: [] };

    const plan = rotate(rows);

    expect(plan).toMatchObject({ outcome: 'rotate', credentials: [], users: [] });
    expect(verifyRotation(oldKey, newKey, rows, rows)).toEqual([]);
  });

  it('refuses a new key that is the current key', () => {
    expect(() => planRotation(oldKey, Buffer.from(oldKey), { credentials: [], users: [] })).toThrow('same as the current one');
  });
});

describe('surveyRotation', () => {
  it('says by name what the key can and cannot read', () => {
    const damagedValue = { ...credential(oldKey, 'damaged-value'), sealedValue: credential(oldKey, 'damaged-value').sealedValue };
    const damagedKey = { ...credential(oldKey, 'damaged-key'), sealedDataKey: 'not.sealed.data' };
    const moved = { ...credential(oldKey, 'somewhere-else'), name: 'moved' };
    const rows = {
      credentials: [credential(oldKey, 'good'), credential(otherKey, 'other-key'), damagedValue, damagedKey, moved],
      users: [user(oldKey, 'ana'), { ...user(oldKey, 'ana'), username: 'ben' }],
    };

    const survey = surveyRotation(oldKey, rows);

    expect(survey).toEqual({
      keyId: keyFingerprint(oldKey),
      rotatable: { credentials: ['good'], users: ['ana'] },
      unreadable: { credentials: ['other-key', 'damaged-value', 'damaged-key', 'moved'], users: ['ben'] },
    });
    expect(countItems(survey.rotatable)).toBe(2);
    expect(countItems(survey.unreadable)).toBe(5);
  });
});

describe('verifyRotation', () => {
  const before = (): SealedRows => ({
    credentials: [credential(oldKey, 'azure-devops-pat'), credential(otherKey, 'claude-api-key')],
    users: [user(oldKey, 'ana'), user(otherKey, 'ben')],
  });
  const rotated = (rows: SealedRows) => apply(rows, rotate(rows, { skipUnreadable: true }));

  it('reports a data key that was not sealed again', () => {
    const rows = before();
    const after = rotated(rows);
    after.credentials[0] = { ...rows.credentials[0]!, masterKeyId: keyFingerprint(newKey) };

    expect(verifyRotation(oldKey, newKey, rows, after)).toEqual(['the credential "azure-devops-pat" does not open with the new key']);
  });

  it('reports a data key that opens but is not the one the old key gave', () => {
    const rows = before();
    const after = rotated(rows);
    // Sealed correctly with the new key, but a different data key and value.
    after.credentials[0] = credential(newKey, 'azure-devops-pat');

    expect(verifyRotation(oldKey, newKey, rows, after)).toEqual(['the credential "azure-devops-pat" does not open with the new key']);
  });

  it('reports a value that changed', () => {
    const rows = before();
    const after = rotated(rows);
    const dataKey = open(newKey, after.credentials[0]!.sealedDataKey, credentialDataKeyContext('azure-devops-pat'));
    after.credentials[0] = { ...after.credentials[0]!, sealedValue: seal(dataKey, Buffer.from('another value', 'utf8'), credentialValueContext('azure-devops-pat')) };

    expect(verifyRotation(oldKey, newKey, rows, after)).toEqual(['the credential "azure-devops-pat" does not open with the new key']);
  });

  it('reports an authenticator secret that does not give back what it held', () => {
    const rows = before();
    const untouched = rotated(rows);
    untouched.users[0] = rows.users[0]!;
    const different = rotated(rows);
    different.users[0] = user(newKey, 'ana', 'ANOTHERSECRETANOTHERSECRETANOTHE');

    expect(verifyRotation(oldKey, newKey, rows, untouched)).toEqual(['the authenticator secret of "ana" does not open with the new key']);
    expect(verifyRotation(oldKey, newKey, rows, different)).toEqual(['the authenticator secret of "ana" does not open with the new key']);
  });

  it('reports something unreadable that was changed all the same', () => {
    const rows = before();
    const after = rotated(rows);
    after.credentials[1] = { ...after.credentials[1]!, masterKeyId: keyFingerprint(newKey) };
    after.users[1] = user(newKey, 'ben');

    expect(verifyRotation(oldKey, newKey, rows, after)).toEqual([
      'the credential "claude-api-key" could not be read and should have been left alone, but changed',
      'the authenticator secret of "ben" could not be read and should have been left alone, but changed',
    ]);
  });

  it('reports rows that went missing or appeared', () => {
    const rows = before();
    const after = rotated(rows);

    expect(verifyRotation(oldKey, newKey, rows, { credentials: after.credentials.slice(1), users: after.users.slice(1) })).toEqual([
      'the credential "azure-devops-pat" is missing',
      'the number of credentials changed',
      'the user "ana" is missing',
      'the number of users changed',
    ]);
    expect(verifyRotation(oldKey, newKey, rows, { credentials: [...after.credentials, credential(newKey, 'extra')], users: [...after.users, user(newKey, 'cy')] })).toEqual([
      'the number of credentials changed',
      'the number of users changed',
    ]);
  });
});

describe('describeItems and listItems', () => {
  it('counts in words and lists by name', () => {
    expect(describeItems({ credentials: ['a'], users: ['ana'] })).toBe('1 credential and 1 authenticator secret');
    expect(describeItems({ credentials: ['a', 'b'], users: [] })).toBe('2 credentials and 0 authenticator secrets');
    expect(listItems({ credentials: ['claude-api-key'], users: ['ben'] })).toEqual(['  the credential claude-api-key', '  the authenticator secret of the user ben']);
  });
});

describe('parseRotateArguments', () => {
  it('reads a file with or without the skip, and the check on its own', () => {
    expect(parseRotateArguments(['new.key'])).toEqual({ check: false, newKeyFile: 'new.key', skipUnreadable: false });
    expect(parseRotateArguments(['--skip-unreadable', 'new.key'])).toEqual({ check: false, newKeyFile: 'new.key', skipUnreadable: true });
    expect(parseRotateArguments(['--check'])).toEqual({ check: true });
  });

  it.each([
    ['no file', []],
    ['a file with the check', ['--check', 'new.key']],
    ['the skip with the check', ['--check', '--skip-unreadable']],
    ['an unknown flag', ['new.key', '--force']],
    ['two files', ['new.key', 'another.key']],
    ['a flag given twice', ['new.key', '--skip-unreadable', '--skip-unreadable']],
    ['an empty file name', [' ']],
  ])('refuses %s', (_name, args) => {
    expect(parseRotateArguments(args)).toBeNull();
  });
});

describe('what the command prints', () => {
  const nothing = { credentials: [], users: [] };
  const some = { credentials: ['azure-devops-pat', 'claude-api-key'], users: ['ana'] };
  const lost = { credentials: ['webhook-secret'], users: ['ben'] };

  it('reports a check, with what cannot be read and whether the service answered', () => {
    expect(checkReport({ keyId: 'a1b2c3d4e5f60718', rotatable: some, unreadable: nothing }, null)).toEqual([
      'Current master key: fingerprint a1b2c3d4e5f60718',
      'A rotation would seal 2 credentials and 1 authenticator secret with a new key.',
      'The service did not answer on its health address. Make sure it is stopped before rotating.',
      'Nothing was changed.',
    ]);
    expect(checkReport({ keyId: 'a1b2c3d4e5f60718', rotatable: some, unreadable: lost }, 'http://127.0.0.1:8787/healthz')).toEqual([
      'Current master key: fingerprint a1b2c3d4e5f60718',
      'A rotation would seal 2 credentials and 1 authenticator secret with a new key.',
      'These cannot be read with the current master key, so they cannot be rotated:',
      '  the credential webhook-secret',
      '  the authenticator secret of the user ben',
      'A rotation refuses while they are there. Enter them again first, or pass --skip-unreadable to leave them as they are.',
      'The service is running (it answered on http://127.0.0.1:8787/healthz). Stop it before rotating.',
      'Nothing was changed.',
    ]);
  });

  it('refuses by naming what cannot be read, and a running service by its address', () => {
    expect(refusalReport(lost)).toEqual([
      'These cannot be read with the current master key, so they cannot be rotated:',
      '  the credential webhook-secret',
      '  the authenticator secret of the user ben',
      'Nothing was changed and no key file was written. Enter them again first, or run again with --skip-unreadable to rotate the rest and leave these as they are.',
    ]);
    expect(serviceRunningMessage('http://127.0.0.1:8787/healthz')).toContain('it answered on http://127.0.0.1:8787/healthz');
  });

  it('reports a rotation with fingerprints, what was left, and the next steps for the platform', () => {
    const result = { oldKeyId: 'a1b2c3d4e5f60718', newKeyId: '0f1e2d3c4b5a6978', newKeyFile: '/var/lib/sigil-factory/master.key.new', rotated: some, unreadable: nothing };
    const where = { platform: 'linux' as const, currentKeyFile: '/etc/sigil-factory/master.key' };

    const lines = rotatedReport(result, where);

    expect(lines.slice(0, 6)).toEqual([
      'Rotated the master key: 2 credentials and 1 authenticator secret are now sealed with the new key.',
      'Old key fingerprint: a1b2c3d4e5f60718',
      'New key fingerprint: 0f1e2d3c4b5a6978',
      'New key file:        /var/lib/sigil-factory/master.key.new',
      'Dashboard sessions are not affected: people who were signed in stay signed in.',
      '',
    ]);
    expect(lines.slice(6)).toEqual(rotationNextSteps({ ...where, newKeyFile: result.newKeyFile, newKeyId: result.newKeyId }));
    expect(rotatedReport({ ...result, unreadable: lost }, where).slice(4, 7)).toEqual([
      'Left as they were, because the old key could not read them (the new key cannot either):',
      '  the credential webhook-secret',
      '  the authenticator secret of the user ben',
    ]);
  });
});

describe('serviceAnswers', () => {
  const answering = (body: unknown, status = 200) => {
    const asked: string[] = [];
    const fetchFn = (async (url: string | URL | Request) => {
      asked.push(String(url));
      return new Response(JSON.stringify(body), { status });
    }) as typeof fetch;
    return { asked, fetchFn };
  };

  it('recognises the factory by its health answer, and says where it answered', async () => {
    const { asked, fetchFn } = answering({ status: 'ok', credentialStore: 'unlocked' });

    expect(await serviceAnswers(fetchFn, '127.0.0.1', 8787)).toBe('http://127.0.0.1:8787/healthz');
    expect(asked).toEqual(['http://127.0.0.1:8787/healthz']);
  });

  it('asks the loopback address when the service listens on every address', async () => {
    const { asked, fetchFn } = answering({ credentialStore: 'locked' });

    await serviceAnswers(fetchFn, '0.0.0.0', 9000);
    await serviceAnswers(fetchFn, '::', 9000);
    await serviceAnswers(fetchFn, 'factory.internal', 9000);

    expect(asked).toEqual(['http://127.0.0.1:9000/healthz', 'http://[::1]:9000/healthz', 'http://factory.internal:9000/healthz']);
  });

  it('takes no answer, an error, or another program on the port as not running', async () => {
    const refused = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    const notJson = (async () => new Response('<html>')) as typeof fetch;

    expect(await serviceAnswers(refused, '127.0.0.1', 8787)).toBeNull();
    expect(await serviceAnswers(notJson, '127.0.0.1', 8787)).toBeNull();
    expect(await serviceAnswers(answering({ status: 'ok' }).fetchFn, '127.0.0.1', 8787)).toBeNull();
    expect(await serviceAnswers(answering(null).fetchFn, '127.0.0.1', 8787)).toBeNull();
    expect(await serviceAnswers(answering('ok').fetchFn, '127.0.0.1', 8787)).toBeNull();
    expect(await serviceAnswers(answering({ credentialStore: 'unlocked' }, 503).fetchFn, '127.0.0.1', 8787)).toBeNull();
  });
});

describe('rotationNextSteps', () => {
  const steps = (platform: NodeJS.Platform, currentKeyFile: string | null, newKeyFile: string) => rotationNextSteps({ platform, currentKeyFile, newKeyFile, newKeyId: 'a1b2c3d4e5f60718' });

  it('gives the Linux commands: swap the files as root, start with systemd, shred the old key last', () => {
    const lines = steps('linux', '/etc/sigil-factory/master.key', '/var/lib/sigil-factory/master.key.new');

    expect(lines).toEqual(
      expect.arrayContaining([
        '     sudo mv "/etc/sigil-factory/master.key" "/etc/sigil-factory/master.key.old"',
        '     sudo install -m 0400 -o sigil-factory -g sigil-factory "/var/lib/sigil-factory/master.key.new" "/etc/sigil-factory/master.key"',
        '     sudo rm "/var/lib/sigil-factory/master.key.new"',
        '     sudo systemctl start sigil-factory',
        '     sudo sigil-factory status',
        '     sudo shred -u "/etc/sigil-factory/master.key.old"',
      ]),
    );
    expect(lines.join('\n')).toContain(
      'sudo mv /etc/sigil-factory/master.key.cred /etc/sigil-factory/master.key.cred.old && sudo systemd-creds encrypt --name=sigil-factory-master-key "/etc/sigil-factory/master.key" /etc/sigil-factory/master.key.cred',
    );
    expect(lines.join('\n')).toContain('must show a1b2c3d4e5f60718');
    expect(lines.join('\n')).toContain('open only with the old key');
  });

  it('gives the macOS commands', () => {
    const lines = steps('darwin', '/usr/local/etc/sigil-factory/master.key', '/usr/local/var/sigil-factory/master.key.new');

    expect(lines).toEqual(
      expect.arrayContaining([
        '     sudo install -m 0400 -o _sigilfactory -g "$(id -gn _sigilfactory)" "/usr/local/var/sigil-factory/master.key.new" "/usr/local/etc/sigil-factory/master.key"',
        '     sudo launchctl bootstrap system /Library/LaunchDaemons/com.sigilfactory.server.plist',
        '     sudo rm "/usr/local/etc/sigil-factory/master.key.old"',
      ]),
    );
    expect(lines.join('\n')).not.toContain('systemd');
  });

  it('gives the Windows commands', () => {
    const lines = steps('win32', 'C:\\ProgramData\\Sigil Factory\\master.key', 'C:\\ProgramData\\Sigil Factory\\master.key.new');

    expect(lines).toEqual(
      expect.arrayContaining([
        '     Move-Item "C:\\ProgramData\\Sigil Factory\\master.key" "C:\\ProgramData\\Sigil Factory\\master.key.old"',
        '     Move-Item "C:\\ProgramData\\Sigil Factory\\master.key.new" "C:\\ProgramData\\Sigil Factory\\master.key"',
        '     icacls "C:\\ProgramData\\Sigil Factory\\master.key" /inheritance:r /grant:r "${env:USERNAME}:F" "*S-1-5-32-544:F" "*S-1-5-18:F"',
        '     Start-ScheduledTask "Sigil Factory"',
        '     & "C:\\Program Files\\Sigil Factory\\sigil-factory.cmd" status',
        '     Remove-Item "C:\\ProgramData\\Sigil Factory\\master.key.old"',
      ]),
    );
  });

  it('says how to replace a systemd credential when the key did not come from a file', () => {
    const lines = steps('linux', null, '/var/lib/sigil-factory/master.key.new');

    expect(lines).toEqual(
      expect.arrayContaining([
        '     sudo mv /etc/sigil-factory/master.key.cred /etc/sigil-factory/master.key.cred.old',
        '     sudo systemd-creds encrypt --name=sigil-factory-master-key "/var/lib/sigil-factory/master.key.new" /etc/sigil-factory/master.key.cred',
        '     sudo rm /etc/sigil-factory/master.key.cred.old',
      ]),
    );
  });

  it('puts destroying the old key after the check and the backup', () => {
    const text = steps('linux', '/etc/sigil-factory/master.key', '/tmp/new.key').join('\n');

    expect(text.indexOf('Start the service')).toBeLessThan(text.indexOf('Check that it took'));
    expect(text.indexOf('Check that it took')).toBeLessThan(text.indexOf('Back up the new key'));
    expect(text.indexOf('Back up the new key')).toBeLessThan(text.indexOf('destroy the old key'));
  });
});
