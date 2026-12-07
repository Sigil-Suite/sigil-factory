// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli, type CliIo } from './cli.js';
import { generateKey } from './credentials/crypto.js';
import { REFERENCE_SUITE_USAGE } from './reference/plan.js';

/**
 * The admin command's `reference-suite`, as far as it goes without Azure DevOps: what it
 * refuses before it would reach the service. The run itself is tested against stand-ins in
 * `reference/suite.integration.test.ts`.
 */
describe('admin command: reference-suite', () => {
  let root: string;
  let keyFile: string;
  let out: string[];
  let err: string[];
  /** Every request the command made; it should make none before it is set up. */
  let requests: string[];

  const run = (argv: string[], withKey = true) => {
    out = [];
    err = [];
    const io: CliIo = {
      out: (line) => out.push(line),
      err: (line) => err.push(line),
      readSecret: async () => '',
      env: { SIGIL_FACTORY_DATA_DIR: path.join(root, 'data'), ...(withKey ? { SIGIL_FACTORY_MASTER_KEY_FILE: keyFile } : {}) },
      fetch: (async (input: string | URL | Request) => {
        requests.push(String(input));
        return new Response('{}', { status: 500 });
      }) as typeof fetch,
      cwd: root,
    };
    return runCli(argv, io);
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-cli-reference-'));
    keyFile = path.join(root, 'master.key');
    fs.writeFileSync(keyFile, `${generateKey().toString('base64')}\n`, { mode: 0o600 });
    requests = [];
  });

  afterEach(() => {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // On Windows the database file can stay locked briefly after close.
    }
  });

  it('is in the help', async () => {
    expect(await run(['help'])).toBe(0);
    expect(out.join('\n')).toContain('  reference-suite --project <project> --repo <repo> --out <folder> [--timeout <minutes>] [--requirement-field <field>=<value>]... [--bug-field <field>=<value>]... [--keep] [--yes]');
  });

  it('refuses what it cannot read, with how to ask', async () => {
    expect(await run(['reference-suite', '--project', 'Contoso Labs'])).toBe(1);
    expect(err.join('\n')).toBe(`Name the project, the repo dedicated to the suite, and the folder for the report.\n${REFERENCE_SUITE_USAGE}`);
  });

  it('needs the master key, to sign in with the factory\'s own credential, and the organization', async () => {
    const args = ['reference-suite', '--project', 'Contoso Labs', '--repo', 'Reference', '--out', 'reports'];
    expect(await run(args, false)).toBe(1);
    expect(err.join('\n')).toContain('No master key is configured');

    expect(await run(args)).toBe(1);
    expect(err.join('\n')).toBe('Set the organization URL first (factory set-organization <url>).');
    expect(requests).toEqual([]);
    expect(fs.existsSync(path.join(root, 'reports'))).toBe(false);
  });
});
