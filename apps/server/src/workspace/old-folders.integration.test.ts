// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { removeOldWorkFolders, type OldFoldersLog } from './old-folders.js';

describe('removeOldWorkFolders', () => {
  let dataDir: string;
  let logged: { level: 'info' | 'warn'; fields: unknown; message: string }[];
  const logger: OldFoldersLog = {
    info: (fields, message) => void logged.push({ level: 'info', fields, message }),
    warn: (fields, message) => void logged.push({ level: 'warn', fields, message }),
  };

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-old-folders-'));
    logged = [];
  });

  afterEach(() => fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));

  it('removes the clones and workspaces older versions kept in the data folder, leaves the rest, and says so once', async () => {
    fs.mkdirSync(path.join(dataDir, 'repos', 'Contoso_Labs', 'Contoso_Web-0123456789.git'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'repos', 'Contoso_Labs', 'Contoso_Web-0123456789.git', 'HEAD'), 'ref: refs/heads/main\n');
    fs.mkdirSync(path.join(dataDir, 'workspaces', 'job-1', 'src'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'workspaces', 'job-1', 'src', 'file.txt'), 'left behind');
    fs.writeFileSync(path.join(dataDir, 'factory.db'), 'the database');
    fs.mkdirSync(path.join(dataDir, 'audit-export'));

    const removed = await removeOldWorkFolders(dataDir, logger);

    expect(removed).toEqual([path.join(dataDir, 'repos'), path.join(dataDir, 'workspaces')]);
    expect(fs.readdirSync(dataDir).sort()).toEqual(['audit-export', 'factory.db']);
    expect(logged).toEqual([{ level: 'info', fields: { removed }, message: expect.stringContaining('they are kept in the work folder now') }]);
  });

  it('removes only what is there, and says nothing when nothing is', async () => {
    fs.mkdirSync(path.join(dataDir, 'workspaces'));

    expect(await removeOldWorkFolders(dataDir, logger)).toEqual([path.join(dataDir, 'workspaces')]);
    expect(await removeOldWorkFolders(dataDir, logger)).toEqual([]);
    expect(logged).toHaveLength(1);
  });

  it('leaves a folder it cannot remove, says so, and carries on with the other', async () => {
    fs.mkdirSync(path.join(dataDir, 'repos'));
    fs.mkdirSync(path.join(dataDir, 'workspaces'));
    const refused = new Error('EBUSY: resource busy or locked');

    const removed = await removeOldWorkFolders(dataDir, logger, async (folder) => {
      if (folder.endsWith('repos')) {
        throw refused;
      }
      fs.rmSync(folder, { recursive: true });
    });

    expect(removed).toEqual([path.join(dataDir, 'workspaces')]);
    expect(fs.existsSync(path.join(dataDir, 'repos'))).toBe(true);
    expect(logged.map((entry) => [entry.level, entry.fields])).toEqual([
      ['warn', { err: refused, folder: path.join(dataDir, 'repos') }],
      ['info', { removed }],
    ]);
  });

  it('does nothing for a data folder that does not exist yet', async () => {
    expect(await removeOldWorkFolders(path.join(dataDir, 'not-yet'), logger)).toEqual([]);
    expect(logged).toEqual([]);
  });
});
