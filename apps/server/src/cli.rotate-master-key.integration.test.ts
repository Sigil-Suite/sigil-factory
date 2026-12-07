// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Accounts } from './auth/accounts.js';
import { totpCode, totpStep } from './auth/totp.js';
import { runCli, type CliIo } from './cli.js';
import { DecryptionError, keyFingerprint } from './credentials/crypto.js';
import { loadMasterKey } from './credentials/master-key.js';
import { CredentialStore, CredentialUnreadableError } from './credentials/store.js';
import { AuditLog } from './db/audit.js';
import { openDatabase, type Db } from './db/client.js';
import { credentials, users } from './db/schema.js';

// Made-up values: nothing here is a real credential.
const PAT = 'ado-pat-0123456789abcdef-WXYZ';
const SLACK_URL = 'https://hooks.slack.example/services/T000/B000/made-up';
const SLACK_NAME = 'slack-webhook-url@Contoso%20Labs/Contoso%20Web';
const PASSWORD = 'correct horse battery';

describe('admin command: rotate-master-key', () => {
  let root: string;
  let keyFile: string;
  let newKeyFile: string;
  let out: string[];
  let err: string[];
  let secret: string;
  /** What the service's health address answers; null for a service that is not running. */
  let health: unknown;
  let asked: string[];

  const io = (platform: NodeJS.Platform = 'linux'): CliIo => ({
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    readSecret: async () => secret,
    env: { SIGIL_FACTORY_DATA_DIR: path.join(root, 'data'), SIGIL_FACTORY_MASTER_KEY_FILE: keyFile, SIGIL_FACTORY_PORT: '8799' },
    // Never the real network: the command asks whether the service is running.
    fetch: (async (url: string | URL | Request) => {
      asked.push(String(url));
      if (health === null) {
        throw new TypeError('fetch failed');
      }
      return new Response(JSON.stringify(health));
    }) as typeof fetch,
    platform,
  });
  const run = (...argv: string[]) => runCli(argv, io());
  const output = () => out.join('\n');
  const everything = () => [...out, ...err].join('\n');

  /** Opens the command's database for a look, and closes it again. */
  async function inDatabase<T>(work: (db: Db) => Promise<T>): Promise<T> {
    const { db, close } = await openDatabase(path.join(root, 'data', 'factory.db'));
    try {
      return await work(db);
    } finally {
      close();
    }
  }
  const sealedRows = () => inDatabase(async (db) => ({ credentials: await db.select().from(credentials).orderBy(credentials.name), users: await db.select().from(users).orderBy(users.username) }));
  const key = (file: string) => loadMasterKey({ file })!;

  /** Stores the Azure DevOps token and a repo's Slack address, and adds the user ana. Returns her authenticator secret. */
  async function populate(): Promise<string> {
    await run('generate-master-key', keyFile);
    secret = `${PAT}\n`;
    await run('set-credential', 'azure-devops-pat');
    await inDatabase((db) => new CredentialStore(db, key(keyFile)).set(SLACK_NAME, SLACK_URL));
    secret = PASSWORD;
    await run('add-user', 'ana');
    const totpSecret = /Secret: ([A-Z2-7]{32})/.exec(output())![1]!;
    out = [];
    return totpSecret;
  }

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-rotate-'));
    keyFile = path.join(root, 'master.key');
    newKeyFile = path.join(root, 'master.key.new');
    out = [];
    err = [];
    secret = '';
    health = null;
    asked = [];
  });

  afterEach(() => {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // On Windows the database file can stay locked briefly after close.
      // The folder is in the OS temp directory, so leaving it behind is harmless.
    }
  });

  it('seals every credential and authenticator secret with a new key, which reads them and the old key does not', async () => {
    await populate();
    const oldKey = key(keyFile);
    const before = await sealedRows();

    expect(await run('rotate-master-key', newKeyFile)).toBe(0);

    const newKey = key(newKeyFile);
    expect(newKey).toHaveLength(32);
    expect(newKey.equals(oldKey)).toBe(false);
    const after = await sealedRows();
    expect(after.credentials.map((row) => row.masterKeyId)).toEqual([keyFingerprint(newKey), keyFingerprint(newKey)]);
    // Only the data keys were sealed again: the values, hints and dates are as they were.
    expect(after.credentials.map(({ sealedDataKey: _key, masterKeyId: _id, ...rest }) => rest)).toEqual(before.credentials.map(({ sealedDataKey: _key, masterKeyId: _id, ...rest }) => rest));
    expect(after.credentials.map((row) => row.sealedDataKey)).not.toEqual(before.credentials.map((row) => row.sealedDataKey));
    await inDatabase(async (db) => {
      expect(await new CredentialStore(db, newKey).get('azure-devops-pat')).toBe(PAT);
      expect(await new CredentialStore(db, newKey).get(SLACK_NAME)).toBe(SLACK_URL);
      await expect(new CredentialStore(db, oldKey).get('azure-devops-pat')).rejects.toBeInstanceOf(CredentialUnreadableError);
      expect((await new CredentialStore(db, oldKey).list()).map((item) => item.readable)).toEqual([false, false]);
    });
  });

  it('lets a user sign in afterwards with the authenticator they already have, and keeps their session', async () => {
    const totpSecret = await populate();
    const clock = 1_800_000_000_000;
    const code = (step = 0) => totpCode(totpSecret, totpStep(clock) + step);
    const session = await inDatabase((db) => new Accounts(db, key(keyFile), () => clock).signIn('ana', PASSWORD, code()));
    expect(session).not.toBeNull();

    expect(await run('rotate-master-key', newKeyFile)).toBe(0);

    await inDatabase(async (db) => {
      const accounts = new Accounts(db, key(newKeyFile), () => clock);
      expect(await accounts.sessionUser(session!.token)).toBe('ana');
      expect(await accounts.signIn('ana', PASSWORD, code(1))).toMatchObject({ username: 'ana' });
      // The old key no longer opens her secret.
      await expect(new Accounts(db, key(keyFile), () => clock).signIn('ana', PASSWORD, code(2))).rejects.toBeInstanceOf(DecryptionError);
    });
    expect(output()).toContain('people who were signed in stay signed in');
  });

  it('says what it did and what to do next, records it, and never shows a key', async () => {
    const totpSecret = await populate();
    const oldId = keyFingerprint(key(keyFile));

    expect(await runCli(['rotate-master-key', newKeyFile], io('linux'))).toBe(0);

    const newId = keyFingerprint(key(newKeyFile));
    expect(output()).toContain('Rotated the master key: 2 credentials and 1 authenticator secret are now sealed with the new key.');
    expect(output()).toContain(`Old key fingerprint: ${oldId}`);
    expect(output()).toContain(`New key fingerprint: ${newId}`);
    expect(output()).toContain(`sudo install -m 0400 -o sigil-factory -g sigil-factory "${newKeyFile}" "${keyFile}"`);
    expect(output()).toContain('sudo systemctl start sigil-factory');
    expect(output()).toContain('open only with the old key');
    for (const hidden of [fs.readFileSync(keyFile, 'utf8').trim(), fs.readFileSync(newKeyFile, 'utf8').trim(), key(keyFile).toString('hex'), key(newKeyFile).toString('hex'), PAT, SLACK_URL, totpSecret]) {
      expect(everything()).not.toContain(hidden);
    }

    const { entries } = await inDatabase((db) => new AuditLog(db).list());
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      actor: 'admin-command',
      action: 'master-key.rotate',
      target: null,
      detail: { oldKeyFingerprint: oldId, newKeyFingerprint: newId, credentials: 2, authenticatorSecrets: 1, leftUnreadable: 0 },
    });
    expect(JSON.stringify(entries)).not.toContain(fs.readFileSync(newKeyFile, 'utf8').trim());

    // Status with the new key file shows its fingerprint and reads every credential.
    out = [];
    fs.renameSync(keyFile, `${keyFile}.old`);
    fs.renameSync(newKeyFile, keyFile);
    expect(await run('status')).toBe(0);
    expect(output()).toContain(`Master key:       fingerprint ${newId}`);
    expect(output()).toContain('azure-devops-pat: ends in WXYZ');
    expect(output()).not.toContain('unreadable');
  });

  it('gives the commands for the platform it runs on', async () => {
    await populate();

    expect(await runCli(['rotate-master-key', newKeyFile], io('win32'))).toBe(0);

    expect(output()).toContain(`Move-Item "${newKeyFile}" "${keyFile}"`);
    expect(output()).toContain('Start-ScheduledTask "Sigil Factory"');
  });

  it('rolls everything back and removes the new key file when the database refuses a write', async () => {
    await populate();
    const before = await sealedRows();
    // The last statement of the rotation fails, after every row has been re-sealed.
    await inDatabase((db) => db.run(sql`CREATE TRIGGER refuse_audit BEFORE INSERT ON audit_log BEGIN SELECT RAISE(ABORT, 'the audit log is closed'); END`));

    expect(await run('rotate-master-key', newKeyFile)).toBe(1);

    expect(fs.existsSync(newKeyFile)).toBe(false);
    expect(await sealedRows()).toEqual(before);
    await inDatabase(async (db) => expect(await new CredentialStore(db, key(keyFile)).get('azure-devops-pat')).toBe(PAT));
    expect(output()).not.toContain('Rotated the master key');
  });

  it('rolls everything back and removes the new key file when what was written does not check out', async () => {
    await populate();
    const before = await sealedRows();
    // Whatever is written for this user's secret, something else ends up stored.
    await inDatabase((db) =>
      db.run(sql`CREATE TRIGGER spoil_secret AFTER UPDATE OF sealed_totp_secret ON users BEGIN UPDATE users SET sealed_totp_secret = OLD.sealed_totp_secret WHERE username = NEW.username; END`),
    );

    expect(await run('rotate-master-key', newKeyFile)).toBe(1);

    expect(err.at(-1)).toBe('The re-sealed data did not check out (the authenticator secret of "ana" does not open with the new key)');
    expect(fs.existsSync(newKeyFile)).toBe(false);
    expect(await sealedRows()).toEqual(before);
    expect((await inDatabase((db) => new AuditLog(db).list())).total).toBe(0);
  });

  it('refuses a new key file that already exists, and leaves it and the database alone', async () => {
    await populate();
    const before = await sealedRows();
    fs.writeFileSync(newKeyFile, 'something already here');

    expect(await run('rotate-master-key', newKeyFile)).toBe(1);
    expect(err.at(-1)).toContain('already exists and was left alone');
    // The current key file is a file that exists, too.
    expect(await run('rotate-master-key', keyFile)).toBe(1);

    expect(fs.readFileSync(newKeyFile, 'utf8')).toBe('something already here');
    expect(await sealedRows()).toEqual(before);
    await inDatabase(async (db) => expect(await new CredentialStore(db, key(keyFile)).get('azure-devops-pat')).toBe(PAT));
  });

  it('refuses a new key file it cannot write, and changes nothing', async () => {
    await populate();
    const before = await sealedRows();

    expect(await run('rotate-master-key', path.join(root, 'no-such-folder', 'new.key'))).toBe(1);

    expect(err.at(-1)).toContain('could not be written');
    expect(await sealedRows()).toEqual(before);
  });

  it('with --check, reports what a rotation would do and changes nothing', async () => {
    await populate();
    const before = await sealedRows();
    const files = fs.readdirSync(root).sort();

    expect(await run('rotate-master-key', '--check')).toBe(0);

    expect(output()).toContain(`Current master key: fingerprint ${keyFingerprint(key(keyFile))}`);
    expect(output()).toContain('A rotation would seal 2 credentials and 1 authenticator secret with a new key.');
    expect(output()).toContain('The service did not answer on its health address. Make sure it is stopped before rotating.');
    expect(out.at(-1)).toBe('Nothing was changed.');
    expect(await sealedRows()).toEqual(before);
    expect(fs.readdirSync(root).sort()).toEqual(files);
    expect((await inDatabase((db) => new AuditLog(db).list())).total).toBe(0);
  });

  describe('with something the current key cannot read', () => {
    /** One credential and one user sealed under a key that is gone, beside what `populate` stored. */
    async function populateWithUnreadable(): Promise<void> {
      const lostKeyFile = path.join(root, 'lost.key');
      await runCli(['generate-master-key', lostKeyFile], io());
      await inDatabase(async (db) => {
        await new CredentialStore(db, key(lostKeyFile)).set('claude-api-key', 'made-up-api-key-0123456789');
        await new Accounts(db, key(lostKeyFile)).create('ben', PASSWORD);
      });
      fs.rmSync(lostKeyFile);
      await populate();
    }

    it('refuses by default, names what it cannot read, and changes nothing', async () => {
      await populateWithUnreadable();
      const before = await sealedRows();

      expect(await run('rotate-master-key', newKeyFile)).toBe(1);

      expect(err).toEqual([
        'These cannot be read with the current master key, so they cannot be rotated:',
        '  the credential claude-api-key',
        '  the authenticator secret of the user ben',
        'Nothing was changed and no key file was written. Enter them again first, or run again with --skip-unreadable to rotate the rest and leave these as they are.',
      ]);
      expect(fs.existsSync(newKeyFile)).toBe(false);
      expect(await sealedRows()).toEqual(before);
    });

    it('with --check, lists them', async () => {
      await populateWithUnreadable();

      expect(await run('rotate-master-key', '--check')).toBe(0);

      expect(output()).toContain('A rotation would seal 2 credentials and 1 authenticator secret with a new key.');
      expect(output()).toContain('  the credential claude-api-key');
      expect(output()).toContain('  the authenticator secret of the user ben');
      expect(output()).toContain('pass --skip-unreadable');
    });

    it('with --skip-unreadable, rotates the rest and leaves those as they are', async () => {
      await populateWithUnreadable();
      const before = await sealedRows();

      expect(await run('rotate-master-key', newKeyFile, '--skip-unreadable')).toBe(0);

      const after = await sealedRows();
      const untouched = <T extends { name?: string; username?: string }>(rows: T[]) => rows.filter((row) => row.name === 'claude-api-key' || row.username === 'ben');
      expect(untouched(after.credentials)).toEqual(untouched(before.credentials));
      expect(untouched(after.users)).toEqual(untouched(before.users));
      expect(output()).toContain('Rotated the master key: 2 credentials and 1 authenticator secret are now sealed with the new key.');
      expect(output()).toContain('Left as they were, because the old key could not read them');
      expect(output()).toContain('  the credential claude-api-key');
      expect(output()).toContain('  the authenticator secret of the user ben');
      await inDatabase(async (db) => {
        const store = new CredentialStore(db, key(newKeyFile));
        expect(await store.get('azure-devops-pat')).toBe(PAT);
        expect((await store.info('claude-api-key'))!.readable).toBe(false);
        expect((await new AuditLog(db).list()).entries[0]!.detail).toMatchObject({ credentials: 2, authenticatorSecrets: 1, leftUnreadable: 2 });
      });
    });
  });

  it('refuses while the service is running, and changes nothing', async () => {
    await populate();
    const before = await sealedRows();
    health = { status: 'ok', credentialStore: 'unlocked' };

    expect(await run('rotate-master-key', newKeyFile)).toBe(1);

    expect(asked).toEqual(['http://127.0.0.1:8799/healthz']);
    expect(err.at(-1)).toBe(
      'The service is running (it answered on http://127.0.0.1:8799/healthz) and holds the current master key in memory. Stop it, then run this again. Nothing was changed.',
    );
    expect(fs.existsSync(newKeyFile)).toBe(false);
    expect(await sealedRows()).toEqual(before);

    out = [];
    expect(await run('rotate-master-key', '--check')).toBe(0);
    expect(output()).toContain('The service is running (it answered on http://127.0.0.1:8799/healthz). Stop it before rotating.');
  });

  it('makes a new key even when nothing is stored yet', async () => {
    await run('generate-master-key', keyFile);

    expect(await run('rotate-master-key', newKeyFile)).toBe(0);

    expect(output()).toContain('Rotated the master key: 0 credentials and 0 authenticator secrets are now sealed with the new key.');
    expect(key(newKeyFile)).toHaveLength(32);
  });

  it('refuses wrong arguments and a missing master key', async () => {
    await run('generate-master-key', keyFile);
    const usage = 'Usage: factory rotate-master-key <new-key-file> [--skip-unreadable]\n       factory rotate-master-key --check';

    for (const argv of [[], ['--check', newKeyFile], ['--check', '--skip-unreadable'], [newKeyFile, '--force'], [newKeyFile, 'another.key'], [newKeyFile, '--skip-unreadable', '--skip-unreadable']]) {
      expect(await run('rotate-master-key', ...argv)).toBe(1);
      expect(err.at(-1)).toBe(usage);
    }
    fs.rmSync(keyFile);
    expect(await run('rotate-master-key', newKeyFile)).toBe(1);
    expect(err.at(-1)).toContain('could not be read');
    expect(fs.existsSync(newKeyFile)).toBe(false);
  });
});
