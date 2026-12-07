// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FIXTURE_MARKER, FIXTURE_VERSION, fixtureMarkerText, REFERENCE_CASES } from './cases.js';
import { FIXTURE_FOLDER, readFixture, readTree } from './fixture.js';

const run = promisify(execFile);

describe('the fixture that ships with the factory', () => {
  let copy: string;

  beforeEach(() => {
    copy = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-fixture-'));
  });

  afterEach(() => fs.rmSync(copy, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  it('is read with Unix line endings from a checkout that gave its files Windows ones', () => {
    fs.mkdirSync(path.join(copy, 'lib'));
    fs.writeFileSync(path.join(copy, FIXTURE_MARKER), 'sigil-factory-reference-fixture 1\r\n');
    fs.writeFileSync(path.join(copy, 'lib', 'a.js'), 'one\r\ntwo\n');
    expect([...readFixture(copy)]).toEqual([
      [FIXTURE_MARKER, 'sigil-factory-reference-fixture 1\n'],
      ['lib/a.js', 'one\ntwo\n'],
    ]);
  });

  it("carries the marker of this factory's fixture version, and the files the cases name", () => {
    const fixture = readFixture();
    expect(fixture.get(FIXTURE_MARKER)).toBe(fixtureMarkerText(FIXTURE_VERSION));
    for (const file of ['package.json', 'package-lock.json', 'lib/tasks.js', 'lib/tasks.test.js', 'lib/text.js', 'lib/text.test.js']) {
      expect(fixture.has(file), file).toBe(true);
    }
    const named = REFERENCE_CASES.flatMap((each) => Object.values(each.checks).flatMap((checks) => checks.flatMap((check) => (check.kind === 'touches' ? check.files : []))));
    expect(named.filter((file) => !fixture.has(file))).toEqual([]);
  });

  it("is set up and verified with the commands the suite gives its repo: its own tests pass with Node's test runner", async () => {
    fs.cpSync(FIXTURE_FOLDER, copy, { recursive: true });
    const manifest = JSON.parse(fs.readFileSync(path.join(copy, 'package.json'), 'utf8')) as { scripts: { test: string }; dependencies?: unknown; devDependencies?: unknown };
    expect(manifest.scripts.test).toBe('node --test');
    expect(manifest.dependencies ?? manifest.devDependencies).toBeUndefined();

    const { stdout } = await run(process.execPath, ['--test', '--test-reporter=tap'], { cwd: copy });
    expect(stdout).toMatch(/# pass 5\b/);
    expect(stdout).toMatch(/# fail 0\b/);
  });

  it("is read as git would hold it: without git's own folder or what npm installs", () => {
    fs.mkdirSync(path.join(copy, 'node_modules', 'left'), { recursive: true });
    fs.writeFileSync(path.join(copy, 'node_modules', 'left', 'index.js'), '');
    fs.writeFileSync(path.join(copy, '.git'), 'gitdir: elsewhere');
    fs.mkdirSync(path.join(copy, 'b'));
    fs.writeFileSync(path.join(copy, 'b', 'two.txt'), '2');
    fs.writeFileSync(path.join(copy, 'a.txt'), '1');

    expect([...readTree(copy).entries()]).toEqual([
      ['a.txt', '1'],
      ['b/two.txt', '2'],
    ]);
  });
});
