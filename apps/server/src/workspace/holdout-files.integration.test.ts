// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_REPORT_CHARS } from '../stages/holdout.js';
import { holdoutFiles } from './holdout-files.js';

describe('holdoutFiles', () => {
  let root: string;
  let home: string;
  let folder: string;
  let file: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'sigil-holdout-files-'));
    home = path.join(root, 'home', 'holdout-home');
    folder = path.join(root, 'home', 'holdout-report');
    file = path.join(folder, 'junit.xml');
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('makes the folders ready, and empties ones something was left in', async () => {
    await holdoutFiles.prepare([home, folder]);
    expect(await fs.readdir(folder)).toEqual([]);

    await fs.writeFile(file, '<testsuite/>');
    await fs.mkdir(path.join(home, 'tmp'), { recursive: true });
    await fs.writeFile(path.join(home, 'tmp', 'copy.txt'), 'the scenario');
    await holdoutFiles.prepare([home, folder]);

    expect(await fs.readdir(folder)).toEqual([]);
    expect(await fs.readdir(home)).toEqual([]);
  });

  it('makes a folder that is not there, and leaves what is in one that is', async () => {
    const shared = path.join(root, 'shared');
    await fs.mkdir(shared);
    await fs.writeFile(path.join(shared, 'another-job.txt'), 'kept');

    await holdoutFiles.ensure([shared, path.join(root, 'new', 'folder')]);

    expect(await fs.readdir(shared)).toEqual(['another-job.txt']);
    expect((await fs.stat(path.join(root, 'new', 'folder'))).isDirectory()).toBe(true);
  });

  it('removes the folders and everything in them, and minds no folder that is not there', async () => {
    await holdoutFiles.prepare([home, folder]);
    await fs.writeFile(path.join(home, 'leftover.txt'), 'the scenario');

    await holdoutFiles.discard([home, folder, path.join(root, 'never-made')]);

    await expect(fs.stat(home)).rejects.toThrow();
    await expect(fs.stat(folder)).rejects.toThrow();
  });

  it('reads the report, and nothing when none was written', async () => {
    await holdoutFiles.prepare([folder]);
    expect(await holdoutFiles.read(file)).toBeNull();

    await fs.writeFile(file, '<testsuite><testcase name="a"/></testsuite>');

    expect(await holdoutFiles.read(file)).toBe('<testsuite><testcase name="a"/></testsuite>');
  });

  it('reads no further than the limit', async () => {
    await holdoutFiles.prepare([folder]);
    await fs.writeFile(file, 'x'.repeat(MAX_REPORT_CHARS + 100));

    expect((await holdoutFiles.read(file))?.length).toBe(MAX_REPORT_CHARS + 1);
  });

  it('reads a folder left at the report’s path as no report', async () => {
    await fs.mkdir(file, { recursive: true });

    expect(await holdoutFiles.read(file)).toBe('');
  });

  it.skipIf(process.platform === 'win32')('does not follow a link left at the report’s path', async () => {
    const elsewhere = path.join(root, 'suite.xml');
    await fs.writeFile(elsewhere, '<testsuite><testcase name="the scenario itself"><failure/></testcase></testsuite>');
    await holdoutFiles.prepare([folder]);
    await fs.symlink(elsewhere, file);

    expect(await holdoutFiles.read(file)).toBe('');
  });
});
