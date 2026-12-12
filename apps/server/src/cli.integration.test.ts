// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { STAGES } from '@sigil-factory/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ClaudeModelEntry } from '@sigil-factory/shared';
import { fakeAzureDevOps } from '../../../e2e/harness/fake-azure-devops.js';
import { authorizationHeader } from './ado/client.js';
import type { ClaudeCredential } from './agent/environment.js';
import { LIVE_LIST, scriptedProbe } from './agent/testing.js';
import { ADO_CREDENTIAL_TAKEN_UP } from './cli-service-principal.js';
import { readPiped, repeatedCopies, runCli, type CliIo } from './cli.js';
import { loadMasterKey } from './credentials/master-key.js';
import { CredentialStore } from './credentials/store.js';
import { selfSignedCertificate } from './credentials/testing.js';
import { openDatabase } from './db/client.js';
import { SettingsRepository } from './db/settings.js';

const SECRET = 'ado-pat-0123456789abcdef-WXYZ';

describe('admin command', () => {
  let root: string;
  let keyFile: string;
  let out: string[];
  let err: string[];
  let secret: string;
  let secretPrompts: string[];

  const io = (env: Record<string, string> = {}): CliIo => ({
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    readSecret: async (prompt) => {
      secretPrompts.push(prompt);
      return secret;
    },
    env: { SIGIL_FACTORY_DATA_DIR: path.join(root, 'data'), SIGIL_FACTORY_MASTER_KEY_FILE: keyFile, ...env },
    // A machine of 4 CPUs and 8 GB, which the starting assumptions recommend up to 6 jobs at once for.
    machine: async () => ({ hostCpus: 4, hostMemoryBytes: 8 * 2 ** 30, cpuMax: null, memoryMax: null }),
  });
  const run = (...argv: string[]) => runCli(argv, io());
  const output = () => out.join('\n');

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-cli-'));
    keyFile = path.join(root, 'master.key');
    out = [];
    err = [];
    secret = `${SECRET}\n`;
    secretPrompts = [];
  });

  afterEach(() => {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // On Windows the database file can stay locked briefly after close.
      // The folder is in the OS temp directory, so leaving it behind is harmless.
    }
  });

  it('prints usage with no command, and fails', async () => {
    expect(await run()).toBe(1);
    expect(output()).toContain('Usage: factory <command>');
    // The help names every stage set-model takes, the newest ones included.
    expect(output()).toContain('Stages: ' + STAGES.join(', '));
  });

  it('sets how many jobs run at once, and says what is recommended for the machine and when the number is above it', async () => {
    const figures = '4 CPUs and 8 GB available to the factory. Each job is taken to need 0.5 CPU and 1 GB, the starting assumptions until at least 10 recent jobs have been measured; 1 CPU and 1 GB are kept for the factory and the system. The disk is not counted: jobs that write large build output may need fewer at once on a slow disk.';
    expect(await run('status')).toBe(0);
    expect(out.find((line) => line.startsWith('Jobs at once:'))).toBe(`Jobs at once:     2. Recommended for this machine: up to 6, based on starting assumptions. ${figures}`);

    out = [];
    expect(await run('jobs-at-once', '8')).toBe(0);
    expect(out).toEqual([
      "Up to 8 jobs run at once from the worker's next look at the queue. A job that is running is not stopped.",
      `Recommended for this machine: up to 6, based on starting assumptions. ${figures}`,
      'WARNING: Jobs at once is 8, above the 6 recommended for this machine (4 CPUs and 8 GB available to the factory). Jobs may run slowly, or fail for lack of memory.',
    ]);
    out = [];
    expect(await run('status')).toBe(0);
    expect(out.find((line) => line.startsWith('Jobs at once:'))).toMatch(/^Jobs at once: {5}8\. Recommended for this machine: up to 6/);
    expect(out).toContain('WARNING: Jobs at once is 8, above the 6 recommended for this machine (4 CPUs and 8 GB available to the factory). Jobs may run slowly, or fail for lack of memory.');

    // The same through override, for the whole factory; a project cannot set it.
    out = [];
    expect(await run('override', '-', '-', 'jobs-at-once', '3')).toBe(0);
    expect(out).toEqual(['jobs-at-once for the whole factory is now 3.', `Recommended for this machine: up to 6, based on starting assumptions. ${figures}`]);
    err = [];
    expect(await run('override', 'Contoso Labs', '-', 'jobs-at-once', '3')).toBe(1);
    expect(err.join('\n')).toContain('jobsAtOnce is a setting of the machine the factory runs on');
    expect(await run('jobs-at-once', '33')).toBe(1);
    expect(err.join('\n')).toContain('jobs-at-once takes a whole number from 1 to 32. Nothing was changed.');
    out = [];
    expect(await run('status')).toBe(0);
    expect(out.find((line) => line.startsWith('Jobs at once:'))).toMatch(/^Jobs at once: {5}3\. /);
  });

  describe("status of the agent's sandbox", () => {
    /** A folder for the PATH holding the named programs, as empty files that may be run. */
    const programs = (...names: string[]) => {
      const folder = fs.mkdtempSync(path.join(root, 'bin-'));
      for (const name of names) {
        fs.writeFileSync(path.join(folder, name), '');
        fs.chmodSync(path.join(folder, name), 0o755);
      }
      return folder;
    };
    const sandboxLine = () => out.find((line) => line.startsWith('Agent sandbox:'));

    it('says on Linux whether bubblewrap, socat and ripgrep are on the PATH, and what to install when they are not', async () => {
      expect(await runCli(['status'], { ...io({ PATH: programs('bwrap', 'socat', 'rg') }), platform: 'linux' })).toBe(0);
      expect(sandboxLine()).toMatch(/^Agent sandbox: {4}can run here: bubblewrap, socat and ripgrep are on the PATH/);

      out = [];
      expect(await runCli(['status'], { ...io({ PATH: programs('bwrap', 'socat') }), platform: 'linux' })).toBe(0);
      expect(sandboxLine()).toContain('ripgrep (rg) is not on the PATH. Install with: sudo apt-get install ripgrep.');

      out = [];
      expect(await runCli(['status'], { ...io({ PATH: programs('socat') }), platform: 'linux' })).toBe(0);
      expect(sandboxLine()).toContain('cannot run: bubblewrap (bwrap) is not on the PATH. Install with: sudo apt-get install bubblewrap socat ripgrep.');
    });

    it('says on Windows that it does not run there, what the setting makes of that, and the hosts the agent may reach', async () => {
      expect(await runCli(['status'], { ...io(), platform: 'win32' })).toBe(0);
      expect(sandboxLine()).toBe('Agent sandbox:    does not run on native Windows; allow-unsandboxed-agents is off, so implement, fix, address and test are refused');
      expect(out.find((line) => line.startsWith('Agent hosts:'))).toContain('registry.npmjs.org, registry.yarnpkg.com, pypi.org');
      expect(out.find((line) => line.startsWith('Warm caches:'))).toBe('Warm caches:      none yet; they may use 8 GB together');

      expect(await run('allow-unsandboxed-agents', 'on')).toBe(0);
      expect(await run('warm-caches-gb', '20')).toBe(0);
      expect(await run('allowed-hosts', 'none')).toBe(0);
      out = [];
      expect(await runCli(['status'], { ...io(), platform: 'win32' })).toBe(0);
      expect(sandboxLine()).toContain('allow-unsandboxed-agents is on, so implement, fix, address and test run UNCONFINED');
      expect(out.find((line) => line.startsWith('Agent hosts:'))).toBe('Agent hosts:      (none: sandboxed commands reach no host); projects and repos may set their own');
      expect(out.find((line) => line.startsWith('Warm caches:'))).toBe('Warm caches:      none yet; they may use 20 GB together');
      out = [];
      expect(await runCli(['status'], { ...io(), platform: 'darwin' })).toBe(0);
      expect(sandboxLine()).toContain('runs here (macOS Seatbelt');
    });
  });

  it('rejects an unknown command and wrong arguments', async () => {
    expect(await run('launch')).toBe(1);
    expect(err.join('\n')).toContain('Unknown command "launch"');

    expect(await run('enable-repo', 'Contoso Labs')).toBe(1);
    expect(err.at(-1)).toBe('Usage: factory enable-repo <project> <repo>');
  });

  it('says in status whether guidance is written for every repository, and which pieces', async () => {
    expect(await run('status')).toBe(0);
    expect(output()).toContain('Guidance:         (none written for every repository); projects and repos may have their own');

    const { db, close } = await openDatabase(path.join(root, 'data', 'factory.db'));
    await new SettingsRepository(db).setFactoryGuidance({ plan: 'A plan names its risks.', all: 'A story needs acceptance criteria.' });
    close();
    out = [];
    expect(await run('status')).toBe(0);

    expect(output()).toContain('Guidance:         written for every repository (all, plan); projects and repos may have their own');
    expect(output()).not.toContain('A story needs acceptance criteria.');
  });

  it('creates a master key once and refuses to overwrite it', async () => {
    expect(await run('generate-master-key', keyFile)).toBe(0);
    const first = fs.readFileSync(keyFile, 'utf8');
    expect(loadMasterKey({ file: keyFile })).toHaveLength(32);

    expect(await run('generate-master-key', keyFile)).toBe(1);
    expect(fs.readFileSync(keyFile, 'utf8')).toBe(first);
    expect(err.at(-1)).toContain('already exists');
  });

  it('stores a credential read from the terminal, never showing it', async () => {
    await run('generate-master-key', keyFile);

    expect(await run('set-credential', 'azure-devops-pat')).toBe(0);
    expect(secretPrompts).toEqual(['Value for azure-devops-pat: ']);
    expect(await run('status')).toBe(0);

    expect(output()).toContain('azure-devops-pat: ends in WXYZ');
    expect(output() + err.join('\n')).not.toContain(SECRET);
    const { db, close } = await openDatabase(path.join(root, 'data', 'factory.db'));
    expect(await new CredentialStore(db, loadMasterKey({ file: keyFile })!).get('azure-devops-pat')).toBe(SECRET);
    close();
  });

  it('refuses credentials it does not know, empty values, and a missing master key', async () => {
    expect(await runCli(['set-credential', 'azure-devops-pat'], io({ SIGIL_FACTORY_MASTER_KEY_FILE: '' }))).toBe(1);
    expect(err.at(-1)).toContain('No master key is configured');

    await run('generate-master-key', keyFile);
    expect(await run('set-credential', 'github-token')).toBe(1);
    expect(err.at(-1)).toContain('Unknown credential "github-token"');

    secret = '  \n';
    expect(await run('set-credential', 'azure-devops-pat')).toBe(1);
    expect(err.at(-1)).toBe('No value was entered; nothing was stored.');
  });

  it("stores the Slack app's bot token, and refuses another kind of Slack token for it", async () => {
    await run('generate-master-key', keyFile);
    secret = 'xapp-1-A0123-4567-an-app-level-token';
    expect(await run('set-credential', 'slack-bot-token')).toBe(1);
    expect(err.at(-1)).toMatch(/^A Slack bot token starts with xoxb-\. .* Nothing was stored\.$/);
    expect(err.join('\n')).not.toContain(secret);

    secret = 'xoxb-0123-4567-a-bot-token-value';
    expect(await run('set-credential', 'slack-bot-token')).toBe(0);
    expect(output()).toContain('Stored slack-bot-token');
    const { db, close } = await openDatabase(path.join(root, 'data', 'factory.db'));
    expect(await new CredentialStore(db, loadMasterKey({ file: keyFile })!).get('slack-bot-token')).toBe(secret);
    close();
  });

  describe('the service principal', () => {
    const TENANT = '11111111-2222-4333-8444-555555555555';
    const CLIENT = '66666666-7777-4888-9999-000000000000';
    const CLIENT_SECRET = 'Abc8Q~test-secret-value_0123456789.WXYZ';
    const made = selfSignedCertificate({ commonName: 'sigil-factory-test', notBefore: new Date(Date.now() - 86_400_000), notAfter: new Date(Date.now() + 200 * 86_400_000) });
    const thumbprint = new X509Certificate(made.certificatePem).fingerprint.replace(/:/g, '');
    const stored = async () => {
      const { db, close } = await openDatabase(path.join(root, 'data', 'factory.db'));
      try {
        const store = new CredentialStore(db, loadMasterKey({ file: keyFile })!);
        return { value: await store.get('azure-devops-service-principal'), info: await store.info('azure-devops-service-principal'), choice: await new SettingsRepository(db).getAdoCredentialChoice() };
      } finally {
        close();
      }
    };

    beforeEach(async () => {
      await run('generate-master-key', keyFile);
      out = [];
    });

    it('stores one with a client secret read through the hidden prompt, and shows only what is safe', async () => {
      secret = `${CLIENT_SECRET}\n`;
      expect(await run('set-service-principal', TENANT, CLIENT, 'secret', '--expires', '2027-06-30')).toBe(0);

      expect(secretPrompts).toEqual([`Client secret for ${CLIENT} (its value, not its ID): `]);
      expect(output()).toBe(
        `Stored the service principal: tenant ${TENANT}, client ${CLIENT}, client secret ending in WXYZ, expires 2027-06-30. The factory still uses the personal access token; switch with: factory use-azure-devops service-principal`,
      );
      const { value, info } = await stored();
      expect(JSON.parse(value!)).toMatchObject({ tenantId: TENANT, clientId: CLIENT, method: 'secret', secret: CLIENT_SECRET });
      expect(info?.expiresAt).toBe(Date.parse('2027-06-30T23:59:59Z'));

      out = [];
      expect(await run('status')).toBe(0);
      expect(output()).toContain('Azure DevOps uses: the personal access token (not stored: the factory cannot reach Azure DevOps)');
      expect(output()).toContain(`  azure-devops-service-principal: tenant ${TENANT}, client ${CLIENT}, client secret ending in WXYZ, expires 2027-06-30`);
      expect(output() + err.join('\n')).not.toContain(CLIENT_SECRET);
    });

    it('stores one with a certificate read from its two files, without printing either', async () => {
      const keyPath = path.join(root, 'factory-app.key');
      const certPath = path.join(root, 'factory-app.crt');
      fs.writeFileSync(keyPath, made.keyPem, { mode: 0o600 });
      fs.writeFileSync(certPath, made.certificatePem);

      expect(await run('set-service-principal', TENANT, CLIENT, 'certificate', '--key-file', keyPath, '--cert-file', certPath)).toBe(0);

      expect(secretPrompts).toEqual([]);
      expect(output()).toContain(`certificate ${thumbprint} (CN=sigil-factory-test)`);
      expect(output()).not.toContain('PRIVATE KEY');
      expect(JSON.parse((await stored()).value!)).toMatchObject({ method: 'certificate', certificate: new X509Certificate(made.certificatePem).toString() });
    });

    it('stores one with a certificate pasted at the hidden prompt, which reads it as several lines', async () => {
      const prompts: { prompt: string; multiline?: boolean }[] = [];
      const paste: CliIo = { ...io(), readSecret: async (prompt, options) => (prompts.push({ prompt, multiline: options?.multiline }), `${made.keyPem}${made.certificatePem}`) };

      expect(await runCli(['set-service-principal', TENANT, CLIENT, 'certificate'], paste)).toBe(0);

      expect(prompts).toEqual([{ prompt: 'Paste the certificate and its private key (PEM). Reading stops after both END lines: ', multiline: true }]);
      expect((await stored()).info?.details).toMatchObject({ method: 'certificate', thumbprint });
    });

    it.each([
      ['the key, then the certificate', () => [made.keyPem, made.certificatePem]],
      ['the certificate, then the key', () => [made.certificatePem, made.keyPem]],
    ])('stores one with %s piped to the command, as `cat <key-file> <cert-file> | sudo sigil-factory …` sends them', async (_order, chunks) => {
      // What the command reads when standard input is not a terminal, fed from a stream as a pipe feeds it.
      const piped: CliIo = { ...io(), readSecret: () => readPiped(Readable.from(chunks().map((pem) => Buffer.from(pem, 'utf8')))) };

      expect(await runCli(['set-service-principal', TENANT, CLIENT, 'certificate'], piped)).toBe(0);

      expect(output()).toContain(`certificate ${thumbprint} (CN=sigil-factory-test)`);
      expect(output()).not.toContain('PRIVATE KEY');
      expect(JSON.parse((await stored()).value!)).toMatchObject({ method: 'certificate', certificate: new X509Certificate(made.certificatePem).toString() });
    });

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('says, for a key file it has no permission to read, to pipe the files instead', async () => {
      const keyPath = path.join(root, 'factory-app.key');
      const certPath = path.join(root, 'factory-app.crt');
      fs.writeFileSync(keyPath, made.keyPem);
      fs.chmodSync(keyPath, 0o000);
      fs.writeFileSync(certPath, made.certificatePem);

      expect(await run('set-service-principal', TENANT, CLIENT, 'certificate', '--key-file', keyPath, '--cert-file', certPath)).toBe(1);
      expect(err.at(-1)).toContain(`could not be read (EACCES).\nThe admin command of an installed factory runs as the factory's service account`);
      expect(err.at(-1)).toContain(`cat "${keyPath}" "${certPath}" | sudo sigil-factory set-service-principal ${TENANT} ${CLIENT} certificate`);
      expect(err.at(-1)!.endsWith('Nothing was stored.')).toBe(true);
      expect((await stored()).value).toBeNull();
    });

    it('refuses a missing file, or what is not a certificate and its key, saying so without quoting it', async () => {
      expect(await run('set-service-principal', TENANT, CLIENT, 'certificate', '--key-file', path.join(root, 'missing.key'), '--cert-file', path.join(root, 'missing.crt'))).toBe(1);
      expect(err.at(-1)).toContain('missing.key could not be read: there is no such file. Nothing was stored.');

      const keyPath = path.join(root, 'factory-app.key');
      fs.writeFileSync(keyPath, made.keyPem, { mode: 0o600 });
      expect(await run('set-service-principal', TENANT, CLIENT, 'certificate', '--key-file', keyPath, '--cert-file', path.join(root, 'missing.crt'))).toBe(1);
      expect(err.at(-1)).toContain('The certificate file');

      const notCertificate = path.join(root, 'notes.txt');
      fs.writeFileSync(notCertificate, 'not a certificate');
      expect(await run('set-service-principal', TENANT, CLIENT, 'certificate', '--key-file', keyPath, '--cert-file', notCertificate)).toBe(1);
      expect(err.at(-1)).toBe('No certificate was found. Paste the certificate too, with its BEGIN CERTIFICATE and END CERTIFICATE lines: its thumbprint is what Microsoft Entra knows it by. Nothing was stored.');

      secret = CLIENT;
      expect(await run('set-service-principal', TENANT, CLIENT, 'secret')).toBe(1);
      expect(err.at(-1)).toContain("That looks like the secret's ID.");
      expect(err.join('\n')).not.toContain('PRIVATE KEY');
      expect((await stored()).value).toBeNull();
    });

    it.skipIf(process.platform === 'win32')('refuses a key file that other users can read, saying how to fix it', async () => {
      const keyPath = path.join(root, 'factory-app.key');
      const certPath = path.join(root, 'factory-app.crt');
      fs.writeFileSync(keyPath, made.keyPem);
      fs.chmodSync(keyPath, 0o644);
      fs.writeFileSync(certPath, made.certificatePem);

      expect(await run('set-service-principal', TENANT, CLIENT, 'certificate', '--key-file', keyPath, '--cert-file', certPath)).toBe(1);
      expect(err.at(-1)).toContain(`(chmod 600 "${keyPath}")`);
      expect((await stored()).value).toBeNull();
    });

    it('is chosen with use-azure-devops, which needs no master key and says when it is not stored', async () => {
      expect(await runCli(['use-azure-devops', 'service-principal'], io({ SIGIL_FACTORY_MASTER_KEY_FILE: '' }))).toBe(0);
      expect(output()).toContain('It is not stored yet, so the factory cannot reach Azure DevOps until it is: factory set-service-principal.');
      expect((await stored()).choice).toBe('service-principal');

      secret = CLIENT_SECRET;
      out = [];
      await run('set-service-principal', TENANT, CLIENT, 'secret');
      expect(output()).toContain('The factory uses it from its next request, and a factory that was waiting for it starts within half a minute; no restart is needed.');
      out = [];
      expect(await run('use-azure-devops', 'service-principal')).toBe(0);
      expect(output()).toBe('The factory signs in to Azure DevOps with the service principal from its next request; no restart is needed.');
      out = [];
      await run('status');
      expect(output()).toContain('Azure DevOps uses: the service principal\n');

      expect(await run('use-azure-devops', 'auto')).toBe(1);
      expect(err.at(-1)).toBe('Usage: factory use-azure-devops <pat|service-principal>');
    });

    it('is not stored by set-credential, which points to set-service-principal', async () => {
      expect(await run('set-credential', 'azure-devops-service-principal')).toBe(1);
      expect(err.at(-1)).toContain('The service principal has several parts. Store it with:');
      expect(secretPrompts).toEqual([]);
    });
  });

  describe('the reader', () => {
    const READER_TOKEN = 'reader-pat-0123456789abcdef-QRST';
    const TENANT = '11111111-2222-4333-8444-555555555555';
    const CLIENT = '66666666-7777-4888-9999-000000000000';
    const CLIENT_SECRET = 'Abc8Q~test-secret-value_0123456789.WXYZ';
    const stored = async () => {
      const { db, close } = await openDatabase(path.join(root, 'data', 'factory.db'));
      try {
        const store = new CredentialStore(db, loadMasterKey({ file: keyFile })!);
        return { value: await store.get('azure-devops-reader'), info: await store.info('azure-devops-reader'), pat: await store.get('azure-devops-pat') };
      } finally {
        close();
      }
    };

    beforeEach(async () => {
      await run('generate-master-key', keyFile);
      out = [];
    });

    it('stores a token read through the hidden prompt, checks it against Azure DevOps, warns when it can write, and never prints it', async () => {
      const ado = fakeAzureDevOps();
      const withAdo = (...argv: string[]) => runCli(argv, { ...io(), fetch: ado.fetch });
      await withAdo('set-organization', ado.organizationUrl);
      secret = `${READER_TOKEN}\n`;
      out = [];

      expect(await withAdo('set-reader', 'pat', '--expires', '2027-03-01')).toBe(0);

      expect(secretPrompts).toEqual(['Reader personal access token (Code: Read and Work Items: Read only): ']);
      // The fake lets any token it was not told is a reader write, as a full-scope token may.
      expect(out).toEqual([
        'Stored the reader credential discovery reads with: a personal access token ending in QRST, expires 2027-03-01. It is never given to an agent, and is used from the next request.',
        expect.stringMatching(/^Warning: it can write\. The token can write: its scopes let it change work items, code, pull request comments, wikis and builds\. .* Azure DevOps says it belongs to /),
      ]);
      const { value, info, pat } = await stored();
      expect(JSON.parse(value!)).toEqual({ version: 1, kind: 'pat', token: READER_TOKEN });
      expect(info).toMatchObject({ details: { kind: 'pat' }, expiresAt: Date.parse('2027-03-01T23:59:59Z') });
      // It is not the factory's own token.
      expect(pat).toBeNull();

      out = [];
      expect(await run('status')).toBe(0);
      expect(output()).toContain('  azure-devops-reader: a personal access token ending in QRST, expires 2027-03-01');
      expect(output() + err.join('\n')).not.toContain(READER_TOKEN);
    });

    it('says no write access was found for a token with read scopes only', async () => {
      const ado = fakeAzureDevOps();
      ado.addReader(authorizationHeader({ kind: 'pat', token: READER_TOKEN }));
      await run('set-organization', ado.organizationUrl);
      secret = READER_TOKEN;
      out = [];

      expect(await runCli(['set-reader', 'pat'], { ...io(), fetch: ado.fetch })).toBe(0);

      expect(out.at(-1)).toBe('No write access found: Azure DevOps refused a change of work items, code, pull request comments, wikis and builds for want of a scope. Other scopes, such as Packaging, Release and Service Connections, are not checked. Azure DevOps says it belongs to reader@example.com.');
    });

    it('stores a service principal in its place, says when its access could not be checked, and is deleted with delete-credential', async () => {
      secret = `${READER_TOKEN}\n`;
      await run('set-reader', 'pat');
      secret = `${CLIENT_SECRET}\n`;
      out = [];

      expect(await run('set-reader', 'service-principal', TENANT, CLIENT, 'secret')).toBe(0);

      expect(secretPrompts.at(-1)).toBe(`Client secret for ${CLIENT} (its value, not its ID): `);
      expect(out).toEqual([
        `Stored the reader credential discovery reads with: a service principal: tenant ${TENANT}, client ${CLIENT}, client secret ending in WXYZ, no expiry day recorded. It is never given to an agent, and is used from the next request.`,
        'Whether it can write could not be told: no Azure DevOps organization URL is set.',
      ]);
      expect(JSON.parse((await stored()).value!)).toEqual({ version: 1, kind: 'service-principal', principal: { version: 1, tenantId: TENANT, clientId: CLIENT, method: 'secret', secret: CLIENT_SECRET } });
      expect(output()).not.toContain(CLIENT_SECRET);

      out = [];
      expect(await run('delete-credential', 'azure-devops-reader')).toBe(0);
      expect(out).toEqual(['Deleted azure-devops-reader.']);
      expect((await stored()).value).toBeNull();
    });

    it('is not stored by set-credential, which points to set-reader, and shows its usage for no kind', async () => {
      expect(await run('set-credential', 'azure-devops-reader')).toBe(1);
      expect(err.at(-1)).toContain('set-reader pat');
      expect(await run('set-reader')).toBe(1);
      expect(secretPrompts).toEqual([]);
      expect((await stored()).value).toBeNull();
    });
  });

  it('refuses a value that was pasted more than once', async () => {
    await run('generate-master-key', keyFile);
    secret = SECRET.repeat(4);

    expect(await run('set-credential', 'azure-devops-pat')).toBe(1);

    expect(err.at(-1)).toContain(`the same ${SECRET.length} characters repeated 4 times`);
    expect(repeatedCopies(SECRET)).toBe(1);
    expect(repeatedCopies('abababab')).toBe(1);
    expect(repeatedCopies(SECRET.repeat(2))).toBe(2);
  });

  it('deletes a credential', async () => {
    await run('generate-master-key', keyFile);
    await run('set-credential', 'claude-api-key');

    expect(await run('delete-credential', 'claude-api-key')).toBe(0);
    expect(await run('delete-credential', 'claude-api-key')).toBe(0);

    expect(out.slice(-2)).toEqual(['Deleted claude-api-key.', 'claude-api-key was not stored.']);
  });

  it('configures the organization, users, projects and repos, and reports them', async () => {
    expect(await run('set-organization', 'https://dev.azure.com/example/')).toBe(0);
    expect(await run('allow-user', 'Owner@Example.com')).toBe(0);
    expect(await run('add-repo', 'Contoso Labs', 'Contoso Web')).toBe(0);
    expect(await run('add-repo', 'Contoso Labs', 'Sigil Factory')).toBe(0);
    expect(await run('enable-project', 'Contoso Labs')).toBe(0);
    expect(await run('enable-repo', 'Contoso Labs', 'Contoso Web')).toBe(0);
    expect(await run('set-verify', 'Contoso Labs', 'Contoso Web', 'npm ci', 'npm test')).toBe(0);
    expect(out.at(-1)).toContain('published only after these pass, in order: "npm ci", "npm test"');
    expect(await run('set-dashboard-url', 'https://factory.example.com/')).toBe(0);
    expect(out.at(-1)).toBe('Work item comments will link to jobs at https://factory.example.com.');
    expect(await run('set-dashboard-url', 'not a url')).not.toBe(0);
    expect(await run('set-model', 'deploy', 'claude-sonnet-5-5')).toBe(1);
    expect(await run('set-model', 'review', 'not a model')).toBe(1);
    expect(await run('set-model', 'review', 'claude-sonnet-5-5')).toBe(0);
    expect(out.at(-1)).toBe('The review stage runs on claude-sonnet-5-5 from the next job on.');
    expect(await run('set-model', 'release-notes', 'claude-haiku-5-5')).toBe(0);
    expect(out.at(-1)).toBe('The release-notes stage runs on claude-haiku-5-5 from the next job on.');
    expect(await run('set-model', 'test', 'default')).toBe(0);
    expect(out.at(-1)).toBe('The test stage runs on the default model (claude-opus-5-5) from the next job on.');
    expect(await run('pause')).toBe(0);
    expect(out.at(-1)).toContain('The queue is paused.');
    expect(await run('use-claude', 'both')).toBe(1);
    expect(await run('use-claude', 'api-key')).toBe(0);
    expect(out.at(-1)).toBe('Jobs use only the Claude API key from the next job on.');
    expect(await run('set-setup', 'Contoso Labs', 'Contoso Web', 'npm ci')).toBe(0);
    expect(out.at(-1)).toContain('the factory runs, in order: "npm ci"');
    out = [];

    expect(await run('status')).toBe(0);

    expect(output()).toContain('Organization URL: https://dev.azure.com/example');
    expect(output()).toContain('Dashboard URL:    https://factory.example.com');
    expect(output()).toContain('Claude jobs use:  api-key');
    expect(output()).toContain('Models:           review: claude-sonnet-5-5, release-notes: claude-haiku-5-5; claude-opus-5-5 for the rest');
    expect(output()).toContain('Queue:            paused (no new job starts)');
    expect(output()).toContain('Credentials:      (locked: The master key file');
    expect(output()).toContain('Allowed users:    owner@example.com');
    expect(output()).toContain('  [on]  Contoso Labs\n');
    expect(output()).toContain('    [off] Sigil Factory');
    expect(output()).toContain('    [on]  Contoso Web');
  });

  it("sets a repo's holdout commands and folder, refuses a folder the agent could not be kept out of, and reports them", async () => {
    await run('add-repo', 'Contoso Labs', 'Contoso Web');
    const holdout = path.join(root, 'holdout', 'sandbox');

    expect(await run('set-holdout', 'Contoso Labs', 'Contoso Web', 'pytest "$SIGIL_HOLDOUT_DIR"')).toBe(0);
    expect(out.at(-1)).toBe(
      'Before a change to Contoso Web is pushed, after its verification passes, the factory runs, in order: "pytest "$SIGIL_HOLDOUT_DIR"". Set its holdout folder with set-holdout-folder: until then its jobs that change code are refused.',
    );
    expect(await run('set-holdout-folder', 'Contoso Labs', 'Contoso Web', path.join(root, 'data', 'holdout'))).toBe(1);
    expect(err.at(-1)).toContain("is inside the factory's data folder");
    expect(await run('set-holdout-folder', 'Contoso Labs', 'Contoso Web', `${holdout}${path.sep}`)).toBe(0);
    expect(out.at(-1)).toBe(`The holdout suite of Contoso Web is in ${holdout}: no agent may read it, and its holdout commands are given it as SIGIL_HOLDOUT_DIR.`);
    expect(await run('set-holdout', 'Contoso Labs', 'Contoso Web', 'pytest "$SIGIL_HOLDOUT_DIR"')).toBe(0);
    expect(out.at(-1)).toMatch(/in order: "pytest "\$SIGIL_HOLDOUT_DIR""\.$/);
    out = [];

    expect(await run('status')).toBe(0);
    expect(output()).toContain(`Contoso Web (no verification commands, holdout: pytest "$SIGIL_HOLDOUT_DIR" in ${holdout})`);

    expect(await run('set-holdout-folder', 'Contoso Labs', 'Contoso Web', 'none')).toBe(0);
    expect(out.at(-1)).toBe('Contoso Web has no holdout folder now. Its jobs that change code are refused until one is set, or its holdout commands are cleared.');
    expect(await run('status')).toBe(0);
    expect(output()).toContain('holdout: pytest "$SIGIL_HOLDOUT_DIR" in (no folder set))');
    expect(await run('set-holdout', 'Contoso Labs', 'Contoso Web')).toBe(0);
    expect(out.at(-1)).toBe('Contoso Web has no holdout commands now; its holdout is off.');
    expect(await run('set-holdout-folder', 'Contoso Labs', 'Contoso Web', 'None')).toBe(0);
    expect(out.at(-1)).toBe('Contoso Web has no holdout folder now.');
    expect(await run('set-holdout', 'Contoso Labs')).toBe(1);
    expect(await run('set-holdout-folder', 'Contoso Labs', 'Unknown', holdout)).toBe(1);
  });

  it("sets a repo's environment for its jobs, refuses a name the factory sets, and reports it", async () => {
    await run('add-repo', 'Contoso Labs', 'Contoso Web');

    expect(await run('set-environment', 'Contoso Labs', 'Contoso Web', 'PATH=/opt/rust/bin')).toBe(1);
    expect(err.at(-1)).toContain("PATH cannot be set for a job: the factory passes the service's own");
    expect(await run('set-environment', 'Contoso Labs', 'Contoso Web', 'CARGO_HOME=/opt/rust/cargo', 'WGPU_BACKEND=vulkan')).toBe(0);
    expect(out.at(-1)).toBe('The agent and the commands of every job in Contoso Web are given: "CARGO_HOME=/opt/rust/cargo", "WGPU_BACKEND=vulkan".');
    out = [];
    expect(await run('status')).toBe(0);
    expect(output()).toContain('Contoso Web (no verification commands, environment: CARGO_HOME, WGPU_BACKEND)');

    expect(await run('set-environment', 'Contoso Labs', 'Contoso Web')).toBe(0);
    expect(out.at(-1)).toBe('Contoso Web gives its jobs no variables of its own now.');
    expect(await run('set-environment', 'Contoso Labs')).toBe(1);
    expect(await run('set-environment', 'Contoso Labs', 'Unknown', 'A=1')).toBe(1);
  });

  it("sets a repo's warm-up, refuses one with problems or the wrong form, clears it, and reports it", async () => {
    await run('add-repo', 'Contoso Labs', 'Contoso Web');
    const cargo = ['--run', 'cargo fetch --locked', '--key', 'Cargo.lock', '--key', 'rust-toolchain.toml', '--probe', 'rustc -V', '--path', 'copy cargo to home'];

    expect(await run('set-warm-up', 'Contoso Labs', 'Contoso Web', ...cargo)).toBe(0);
    expect(out.at(-1)).toBe('The factory fills a cache for Contoso Web with "cargo fetch --locked", keyed by Cargo.lock, rust-toolchain.toml and the output of "rustc -V". Its jobs get: copy cargo to home.');
    out = [];
    expect(await run('status')).toBe(0);
    expect(output()).toContain('Contoso Web (no verification commands, warm-up: cargo fetch --locked)');

    expect(await run('set-warm-up', 'Contoso Labs', 'Contoso Web', '--run', 'cargo fetch', '--key', '/etc/passwd', '--path', 'read cargo')).toBe(1);
    expect(err.at(-1)).toContain('The key file "/etc/passwd" is not a relative path');
    for (const wrong of [[], ['--run'], ['--key', 'Cargo.lock'], ['--run', 'x', '--probe', 'a', '--probe', 'b'], ['--run', 'x', '--nonsense', 'y']]) {
      expect(await run('set-warm-up', 'Contoso Labs', 'Contoso Web', ...wrong), wrong.join(' ')).toBe(1);
    }
    expect(err.at(-1)).toContain('Usage: factory set-warm-up');

    // With a build (story 653), which is said to run the default branch's build scripts.
    expect(await run('set-warm-up', 'Contoso Labs', 'Contoso Web', ...cargo, '--build', 'cargo build --locked --tests', '--output', 'target')).toBe(0);
    expect(out.at(-1)).toContain('It then builds with "cargo build --locked --tests", running the default branch\'s build scripts, and keeps target for the workspace of each job that changes code.');
    out = [];
    expect(await run('status')).toBe(0);
    expect(output()).toContain('warm-up: cargo fetch --locked, build: cargo build --locked --tests (keeps target))');
    expect(await run('set-warm-up', 'Contoso Labs', 'Contoso Web', ...cargo, '--build', 'cargo build')).toBe(1);
    expect(err.at(-1)).toBe('A build needs at least one output folder to keep, such as "target".');

    expect(await run('set-warm-up', 'Contoso Labs', 'Contoso Web', 'none')).toBe(0);
    expect(out.at(-1)).toBe('Contoso Web has no warm-up now.');
    expect(await run('set-warm-up', 'Contoso Labs', 'Unknown', ...cargo)).toBe(1);
  });

  it('has no set-target-branch command: the branch a job works from is its Feature run\'s, not a setting of the repo', async () => {
    await run('add-repo', 'Contoso Labs', 'Contoso App');
    err = [];

    expect(await run('set-target-branch', 'Contoso Labs', 'Contoso App', 'feature/export')).toBe(1);

    expect(err.join('\n')).toContain('Unknown command "set-target-branch"');
    expect(err.join('\n')).not.toContain('set-target-branch <project>');
    out = [];
    expect(await run('status')).toBe(0);
    expect(output().split('\n').filter((line) => line.includes('Contoso App'))).toEqual(['    [off] Contoso App (no verification commands)']);
  });

  it('sets up webhooks for every enabled project, and turns them off again', async () => {
    await run('generate-master-key', keyFile);
    await run('set-organization', 'https://dev.azure.com/example');
    expect(await run('create-webhooks')).toBe(1);
    expect(err.at(-1)).toContain('public https address');
    expect(await run('create-webhooks', 'https://factory.example.com/')).toBe(1);
    expect(err.at(-1)).toContain('No project is switched on yet');

    await run('add-repo', 'Contoso Labs', 'Contoso Web');
    await run('enable-project', 'Contoso Labs');
    await run('set-credential', 'azure-devops-pat');
    const posted: unknown[] = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posted.push(JSON.parse(String(init.body)));
      }
      const body = String(input).includes('/hooks/subscriptions') ? { value: [] } : { id: 'project-id' };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;

    expect(await runCli(['create-webhooks', 'https://factory.example.com/'], { ...io(), fetch: fetchImpl })).toBe(0);

    expect(output()).toContain('Contoso Labs: created');
    expect(output()).toContain('https://factory.example.com/hooks/azure-devops');
    expect(posted).toHaveLength(1);
    const password = (posted[0] as { consumerInputs: { basicAuthPassword: string } }).consumerInputs.basicAuthPassword;
    expect(password.length).toBeGreaterThanOrEqual(40);
    expect(output()).not.toContain(password);

    expect(await run('disable-webhooks')).toBe(0);
    expect(out.at(-1)).toContain('no longer accepted');
    expect(await run('disable-webhooks')).toBe(0);
    expect(out.at(-1)).toBe('Webhooks were not set up.');
  });

  it('backs up the database to a new file that opens on its own', async () => {
    await run('set-organization', 'https://dev.azure.com/example');
    const file = path.join(root, 'backup.db');

    expect(await run('backup', file)).toBe(0);
    expect(out.at(-2)).toContain(`Backed up the database to ${file}`);
    expect(fs.statSync(file).size).toBeGreaterThan(4_096);

    // The copy is a whole database: the same settings are there when it is used as one.
    const restored = path.join(root, 'restored');
    fs.mkdirSync(restored);
    fs.copyFileSync(file, path.join(restored, 'factory.db'));
    out = [];
    expect(await runCli(['status'], io({ SIGIL_FACTORY_DATA_DIR: restored }))).toBe(0);
    expect(output()).toContain('Organization URL: https://dev.azure.com/example');

    expect(await run('backup', file)).toBe(1);
    expect(err.at(-1)).toContain('already exists');
    expect(await run('backup', path.join(root, 'no-such-folder', 'backup.db'))).toBe(1);
    expect(err.at(-1)).toContain('does not exist');
  });

  it('adds a dashboard user, shows the authenticator secret once, and removes the user', async () => {
    await run('generate-master-key', keyFile);
    secret = 'a long enough password\n';

    expect(await run('add-user', 'Ana')).toBe(0);
    expect(secretPrompts).toHaveLength(2);
    expect(output()).toContain('Created the user ana as an administrator.');
    expect(output()).toMatch(/Secret: [A-Z2-7]{32}/);
    expect(output()).toContain('otpauth://totp/');
    expect(output()).not.toContain('a long enough password');
    out = [];
    await run('status');
    expect(output()).toContain('Dashboard users:  ana');

    expect(await run('add-user', 'ana')).toBe(1);
    expect(err.at(-1)).toBe('The user "ana" already exists');
    expect(await run('reset-password', 'ana')).toBe(0);
    expect(await run('remove-user', 'ana')).toBe(0);
    expect(out.at(-1)).toBe('Removed ana. They are signed out everywhere.');
  });

  it('sets, shows and removes the spending limits', async () => {
    expect(await run('set-limit', 'job-cost', '5')).toBe(0);
    expect(out.at(-1)).toBe('A job is stopped when its estimated cost passes $5.00.');
    expect(await run('set-limit', 'daily-cost', '40.5')).toBe(0);
    await run('status');
    expect(output()).toContain('Cost limits:      per job $5.00, per day $40.50');

    expect(await run('set-limit', 'job-cost', 'none')).toBe(0);
    out = [];
    await run('status');
    expect(output()).toContain('Cost limits:      per job none, per day $40.50');

    expect(await run('set-limit', 'job-cost', '-1')).toBe(1);
    expect(await run('set-limit', 'weekly', '5')).toBe(1);
    expect(err.at(-1)).toContain('Unknown limit "weekly"');
  });

  it("sets the factory's time zone, shows it, and names it as the daily cap's day", async () => {
    await run('status');
    expect(output()).toContain('Time zone:        UTC (not set; days are counted in UTC)');

    expect(await run('set-time-zone', 'Mars/Olympus_Mons')).toBe(1);
    expect(err.at(-1)).toContain('is not a time zone this server knows');
    expect(await run('set-time-zone', 'america/new_york')).toBe(0);
    expect(out.at(-1)).toContain("The factory's time zone is America/New_York.");
    const { db, close } = await openDatabase(path.join(root, 'data', 'factory.db'));
    expect(await new SettingsRepository(db).getTimeZone()).toBe('America/New_York');
    close();

    expect(await run('set-limit', 'daily-cost', '20')).toBe(0);
    expect(out.at(-1)).toBe('No new job starts once the jobs finished today (America/New_York) have cost $20.00.');
    out = [];
    await run('status');
    expect(output()).toContain('Time zone:        America/New_York');
  });

  it('sets the whole factory with override - -, the same way as its own commands, and refuses inherit there', async () => {
    expect(await run('override', '-', '-', 'plan-tasks', 'on')).toBe(0);
    expect(out.at(-1)).toBe('plan-tasks for the whole factory is now on.');
    expect(await run('override', '-', '-', 'max-cost-per-job', '3')).toBe(0);
    expect(await run('override', '-', '-', 'model:review', 'claude-haiku-5-5')).toBe(0);
    expect(await run('allow-user', 'Owner@Example.com')).toBe(0);
    await run('status');
    expect(output()).toContain('Cost limits:      per job $3.00, per day none');
    expect(output()).toContain('review: claude-haiku-5-5');
    expect(output()).toContain('Allowed users:    owner@example.com');

    expect(await run('override', '-', '-', 'plan-tasks', 'inherit')).toBe(1);
    expect(err.at(-1)).toBe('The whole factory is the top level, so there is nothing to inherit: give plan-tasks a value.');
    expect(await run('override', '-', 'Contoso Web', 'plan-tasks', 'on')).toBe(1);
    expect(await run('override', '-', '-', 'max-cost-per-job', '0')).toBe(1);
    expect(err.at(-1)).toBe('maxCostPerJobUsd must be a number of US dollars greater than zero, or null for no limit.');
    expect(await run('disallow-user', 'nobody@example.com')).toBe(0);
    expect(out.at(-1)).toBe('nobody@example.com was not on the list.');
    expect(await run('disallow-user', 'OWNER@example.com')).toBe(0);
    expect(out.at(-1)).toBe('OWNER@example.com may no longer trigger the factory.');
  });

  it('switches automatic review on and off, for the factory and for one repo', async () => {
    await run('status');
    expect(output()).toContain('Automatic review: off: a review starts when someone adds factory:review');

    expect(await run('auto-review', 'on')).toBe(0);
    expect(out.at(-1)).toContain('The factory now reviews a pull request by itself as soon as implement has opened or updated it');
    await run('status');
    expect(output()).toContain('Automatic review: on: a pull request is reviewed as soon as implement has opened or updated it');

    await run('add-repo', 'Contoso Labs', 'Contoso Web');
    expect(await run('override', 'Contoso Labs', 'Contoso Web', 'auto-review', 'off')).toBe(0);
    expect(out.at(-1)).toBe('auto-review for the repo "Contoso Web" in "Contoso Labs" is now off.');
    expect(await run('override', 'Contoso Labs', 'Contoso Web', 'auto-review', 'inherit')).toBe(0);
    expect(out.at(-1)).toBe('auto-review for the repo "Contoso Web" in "Contoso Labs" is inherited again.');
    expect(await run('override', 'Contoso Labs', '-', 'auto-review', 'off')).toBe(0);
    out = [];
    expect(await run('overrides', 'Contoso Labs')).toBe(0);
    expect(output()).toContain('"autoReview": false');
    // A repo is named as a second argument; it inherits the project's value.
    out = [];
    expect(await run('overrides', 'Contoso Labs', 'Contoso Web')).toBe(0);
    expect(output()).toContain('Nothing is overridden here');
    expect(output()).toContain('"autoReview": false');
    expect(await run('overrides', 'Contoso Labs', 'Contoso Web', 'extra')).toBe(1);
    expect(await run('override', 'Contoso Labs', '-', 'auto-review', 'sometimes')).toBe(1);
    expect(err.at(-1)).toBe('auto-review takes on, off or inherit');

    expect(await run('auto-review', 'off')).toBe(0);
    expect(out.at(-1)).toBe('The factory no longer reviews pull requests by itself. A review starts when someone adds factory:review.');
    expect(await run('auto-review', 'maybe')).toBe(1);
    expect(err.at(-1)).toBe('Usage: factory auto-review <on|off>');
  });

  it('switches automatic address on and off, for the factory and for one repo', async () => {
    await run('status');
    expect(output()).toContain('Automatic address: off: review comments are addressed when someone adds factory:address');

    expect(await run('auto-address', 'on')).toBe(0);
    expect(out.at(-1)).toContain('A "Waiting for author" vote on a pull request the factory opened now starts an address job by itself');
    await run('status');
    expect(output()).toContain('Automatic address: on: a "Waiting for author" vote on a pull request the factory opened starts an address job');

    await run('add-repo', 'Contoso Labs', 'Contoso Web');
    expect(await run('override', 'Contoso Labs', 'Contoso Web', 'auto-address', 'off')).toBe(0);
    expect(out.at(-1)).toBe('auto-address for the repo "Contoso Web" in "Contoso Labs" is now off.');
    expect(await run('override', 'Contoso Labs', 'Contoso Web', 'auto-address', 'inherit')).toBe(0);
    expect(out.at(-1)).toBe('auto-address for the repo "Contoso Web" in "Contoso Labs" is inherited again.');
    expect(await run('override', 'Contoso Labs', '-', 'auto-address', 'off')).toBe(0);
    out = [];
    expect(await run('overrides', 'Contoso Labs')).toBe(0);
    expect(output()).toContain('"autoAddress": false');
    expect(await run('override', 'Contoso Labs', '-', 'auto-address', 'sometimes')).toBe(1);
    expect(err.at(-1)).toBe('auto-address takes on, off or inherit');

    expect(await run('auto-address', 'off')).toBe(0);
    expect(out.at(-1)).toBe('A vote on a pull request no longer starts a job. Review comments are addressed when someone adds factory:address.');
    await run('status');
    expect(output()).toContain('Automatic address: off: review comments are addressed when someone adds factory:address');
    expect(await run('auto-address', 'maybe')).toBe(1);
    expect(err.at(-1)).toBe('Usage: factory auto-address <on|off>');
    expect(await run('auto-address')).toBe(1);
  });

  it('has automatic conflict fixing on by default, and switches it off and on, for the factory and for one repo', async () => {
    await run('status');
    expect(output()).toContain('Automatic conflict fix: on: a pull request the factory opened that conflicts with its target branch starts a fix job');

    expect(await run('auto-fix-conflicts', 'off')).toBe(0);
    expect(out.at(-1)).toBe('A conflicted pull request no longer starts a job by itself. Its work item is still tagged factory:conflict and told, and a conflict is fixed when someone adds factory:fix.');
    await run('status');
    expect(output()).toContain('Automatic conflict fix: off: a conflict is tagged factory:conflict and fixed when someone adds factory:fix');

    await run('add-repo', 'Contoso Labs', 'Contoso Web');
    expect(await run('override', 'Contoso Labs', 'Contoso Web', 'auto-fix-conflicts', 'on')).toBe(0);
    expect(out.at(-1)).toBe('auto-fix-conflicts for the repo "Contoso Web" in "Contoso Labs" is now on.');

    expect(await run('auto-fix-conflicts', 'on')).toBe(0);
    expect(out.at(-1)).toContain('now starts a fix job by itself, once for each conflict');
    expect(await run('auto-fix-conflicts', 'maybe')).toBe(1);
    expect(err.at(-1)).toBe('Usage: factory auto-fix-conflicts <on|off>');
  });

  it('sets whether a pull request is opened as a draft or ready for review, for the factory, a project and a repo', async () => {
    expect(await run('pr-open-as', 'ready')).toBe(0);
    expect(out.at(-1)).toBe('The factory opens its pull requests ready for review. One that already exists is left as it is.');
    expect(await run('pr-open-as', 'draft')).toBe(0);
    expect(out.at(-1)).toBe('The factory opens its pull requests as drafts.');

    await run('add-repo', 'Contoso Labs', 'Contoso Web');
    expect(await run('override', 'Contoso Labs', '-', 'pr-open-as', 'ready')).toBe(0);
    expect(out.at(-1)).toBe('pr-open-as for the project "Contoso Labs" is now ready.');
    out = [];
    expect(await run('overrides', 'Contoso Labs', 'Contoso Web')).toBe(0);
    // The repo sets nothing itself and has its project's value in force.
    expect(output()).toContain('Nothing is overridden here');
    expect(output()).toContain('"prOpenAs": "ready"');

    expect(await run('override', 'Contoso Labs', 'Contoso Web', 'pr-open-as', 'draft')).toBe(0);
    expect(out.at(-1)).toBe('pr-open-as for the repo "Contoso Web" in "Contoso Labs" is now draft.');
    out = [];
    expect(await run('overrides', 'Contoso Labs', 'Contoso Web')).toBe(0);
    expect(output()).toContain('Overridden here:\n{\n  "prOpenAs": "draft"\n}');
    expect(await run('override', 'Contoso Labs', 'Contoso Web', 'pr-open-as', 'inherit')).toBe(0);
    expect(out.at(-1)).toBe('pr-open-as for the repo "Contoso Web" in "Contoso Labs" is inherited again.');
    // The reviewer setting is still set the same way, by its own name.
    expect(await run('override', 'Contoso Labs', '-', 'pr-reviewer', 'required')).toBe(0);
    out = [];
    expect(await run('overrides', 'Contoso Labs')).toBe(0);
    expect(output()).toContain('"prOpenAs": "ready"');
    expect(output()).toContain('"prReviewer": "required"');

    expect(await run('override', 'Contoso Labs', '-', 'pr-open-as', 'published')).toBe(1);
    expect(err.at(-1)).toBe('prOpenAs must be draft, ready or "inherit".');
    expect(await run('pr-open-as', 'published')).toBe(1);
    expect(err.at(-1)).toBe('Usage: factory pr-open-as <draft|ready>');
    expect(await run('pr-open-as')).toBe(1);
  });

  it('explains mistakes instead of failing silently', async () => {
    expect(await run('set-organization', 'dev.azure.com/example')).toBe(1);
    expect(err.at(-1)).toContain('must be an https URL');

    expect(await run('enable-project', 'Nope')).toBe(1);
    expect(err.at(-1)).toBe('The project "Nope" is not known to the factory');

    expect(await run('disallow-user', 'nobody@example.com')).toBe(0);
    expect(out.at(-1)).toBe('nobody@example.com was not on the list.');
  });

  describe('the list of Claude models', () => {
    let asked: ClaudeCredential[];
    let listed: ClaudeModelEntry[];
    let probe: ReturnType<typeof scriptedProbe>;
    /** The command as run from a terminal, but with Claude's side faked: its list, and the credential's test. */
    const withClaude = (...argv: string[]) => runCli(argv, { ...io(), claude: { source: async (credential) => (asked.push(credential), listed), query: probe.query } });

    beforeEach(async () => {
      asked = [];
      listed = LIVE_LIST;
      probe = scriptedProbe();
      await run('generate-master-key', keyFile);
      out = [];
    });

    it('is the built-in one until it is fetched', async () => {
      expect(await withClaude('claude-models')).toBe(0);

      expect(out).toEqual(['Not fetched yet; the list built into the factory is used:', '  claude-fable-5-2', '  claude-opus-5-5', '  claude-sonnet-5-5', '  claude-haiku-5-5']);
      expect(asked).toEqual([]);
    });

    it('is fetched when a Claude credential is stored, after the credential passes its test, and shown with when and with what', async () => {
      secret = 'sk-ant-oat-0123456789abcdef-SUB1';
      expect(await withClaude('set-credential', 'claude-subscription-token')).toBe(0);

      expect(out).toEqual(['Stored claude-subscription-token (32 characters).', 'Claude models: Claude listed 13 models for the Claude subscription token.']);
      expect(probe.calls.map((call) => call.model)).toEqual(['claude-haiku-5-5']);
      expect(asked).toEqual([{ kind: 'subscription-token', value: secret }]);
      out = [];

      expect(await withClaude('claude-models')).toBe(0);
      expect(out[0]).toMatch(/^Fetched \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC with the Claude subscription token: 13 models\.$/);
      expect(out).toContain('  claude-opus-5-5            Opus 5.5');
      // The fetched line, the last refresh and the 13 models.
      expect(out).toHaveLength(15);
    });

    it('is fetched again when the choice of credential changes or one is deleted, and says when nothing could be asked', async () => {
      secret = 'sk-ant-oat-0123456789abcdef-SUB1';
      await withClaude('set-credential', 'claude-subscription-token');
      out = [];

      expect(await withClaude('use-claude', 'api-key')).toBe(0);
      expect(out).toEqual(['Jobs use only the Claude API key from the next job on.', 'Claude models: Jobs are set to use the Claude API key, but no API key is stored, so the list of models was not fetched.']);

      expect(await withClaude('use-claude', 'auto')).toBe(0);
      expect(out.at(-1)).toBe('Claude models: Claude listed 13 models for the Claude subscription token.');

      expect(await withClaude('delete-credential', 'claude-subscription-token')).toBe(0);
      expect(out.slice(-2)).toEqual(['Deleted claude-subscription-token.', 'Claude models: No Claude credential has been stored yet, so the list of models was not fetched.']);
      // An Azure DevOps token is not a Claude credential.
      secret = SECRET;
      await withClaude('set-credential', 'azure-devops-pat');
      expect(out.at(-1)).toBe(`Stored azure-devops-pat (${SECRET.length} characters). ${ADO_CREDENTIAL_TAKEN_UP}`);
      expect(asked).toHaveLength(2);
    });

    it('is refreshed with --refresh at most once every 10 minutes, and a refusal keeps the list and ends with exit code 1', async () => {
      secret = 'sk-ant-test-0123456789abcdef-KEY1';
      await withClaude('set-credential', 'claude-api-key');
      out = [];

      expect(await withClaude('claude-models', '--refresh')).toBe(1);
      expect(err.at(-1)).toContain('refreshed at most that often');

      expect(await withClaude('claude-models', 'now')).toBe(1);
      expect(err.at(-1)).toBe('Usage: factory claude-models [--refresh]');
      expect(asked).toHaveLength(1);
    });

    it('ends a refresh whose credential is refused with exit code 1, and shows the list it kept', async () => {
      secret = 'sk-ant-test-0123456789abcdef-KEY1';
      probe = scriptedProbe(() => 'authentication_failed');
      // Stored by a command given no way to ask Claude, so nothing has been asked yet.
      await run('set-credential', 'claude-api-key');
      out = [];

      expect(await withClaude('claude-models', '--refresh')).toBe(1);
      expect(out[0]).toBe('Claude models: The Claude API key did not pass its test, so the list of models was kept as it was. Claude refused the API key. It may have expired or been revoked; create a new one and replace it.');
      expect(out[1]).toBe('Not fetched yet; the list built into the factory is used:');
      expect(asked).toEqual([]);
    });
  });
});
