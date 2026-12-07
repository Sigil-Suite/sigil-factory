// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { repoCachesPath } from '../workspace/folders.js';
import { branchName, buildOutputMoves, cacheLimitProblem, cachesToRemove, differingKeyFiles, FILLING_PREFIX, filesInWords, isCacheName, keyFilesColdReason, jobCachePlan, otherCachesBytes, OUTPUT_TAIL_CHARS, outputTail, shortKey, warmCachesStatus, warmUpFolders, warmUpKey, type KeyInputs, type StoredCache } from './key.js';

const CARGO: KeyInputs = {
  commands: ['cargo fetch --locked', 'cargo build --locked --tests'],
  keyFiles: [
    { path: 'Cargo.lock', content: 'version = 3\n' },
    { path: 'rust-toolchain.toml', content: null },
  ],
  probe: { command: 'rustc -V', output: 'rustc 1.83.0\n' },
};

describe("a warm cache's key", () => {
  it('is a SHA-256 in hex, the same for the same inputs, and names a cache', () => {
    const key = warmUpKey(CARGO);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(warmUpKey({ ...CARGO, keyFiles: [...CARGO.keyFiles] })).toBe(key);
    expect(isCacheName(key)).toBe(true);
    expect(shortKey(key)).toBe(key.slice(0, 12));
  });

  it('changes with any command, key file, its being there, or what the probe says', () => {
    const key = warmUpKey(CARGO);
    const others = [
      { ...CARGO, commands: ['cargo fetch'] },
      { ...CARGO, keyFiles: [{ path: 'Cargo.lock', content: 'version = 4\n' }, CARGO.keyFiles[1]!] },
      { ...CARGO, keyFiles: [CARGO.keyFiles[0]!, { path: 'rust-toolchain.toml', content: '' }] },
      { ...CARGO, keyFiles: [CARGO.keyFiles[0]!] },
      { ...CARGO, probe: { command: 'rustc -V', output: 'rustc 1.84.0' } },
      { ...CARGO, probe: { command: 'rustc --version', output: 'rustc 1.83.0' } },
      { ...CARGO, probe: null },
    ];
    for (const other of others) {
      expect(warmUpKey(other), JSON.stringify(other)).not.toBe(key);
    }
    expect(new Set(others.map(warmUpKey)).size).toBe(others.length);
  });

  it('changes with the build, its commands or its output folders, and is as it was for a warm-up that does not build', () => {
    // The key main gave this warm-up before builds were added: a repo's cache is not filled again for them.
    expect(warmUpKey(CARGO)).toBe('e5998d5fb84759eee1091ee538f427e5fcfefae62f4b845d474038639b418db2');
    const built = { ...CARGO, build: { commands: ['cargo build --locked --tests'], outputs: ['target'] } };
    const keys = [CARGO, built, { ...built, build: { ...built.build, commands: ['cargo build --locked'] } }, { ...built, build: { ...built.build, outputs: ['target', 'web/dist'] } }].map(warmUpKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("gives a Feature branch's cache a key of its own, and the default branch's the key it had before (bug 708)", () => {
    // The key above is the default branch's: a Feature branch's cache never has it, nor another branch's.
    expect(warmUpKey({ ...CARGO, branch: 'feature/418-f4' })).not.toBe(warmUpKey(CARGO));
    expect(warmUpKey({ ...CARGO, branch: 'feature/418-f4' })).not.toBe(warmUpKey({ ...CARGO, branch: 'feature/419-f5' }));
    expect(warmUpKey({ ...CARGO, branch: 'feature/418-f4' })).toBe(warmUpKey({ ...CARGO, branch: 'feature/418-f4' }));
  });

  it("takes the probe's output without the spaces around it", () => {
    expect(warmUpKey({ ...CARGO, probe: { command: 'rustc -V', output: '  rustc 1.83.0' } })).toBe(warmUpKey(CARGO));
  });

  it('tells a cache from anything else in the caches folder', () => {
    for (const name of [`${FILLING_PREFIX}abc`, 'ABCDEF', 'a'.repeat(63), `${'a'.repeat(64)}x`]) {
      expect(isCacheName(name), name).toBe(false);
    }
  });
});

describe("a warm-up's folders", () => {
  it("fill the cache's own folder, in a checkout and home folder of their own", () => {
    const work = path.join('data-work');
    const target = { project: 'Contoso Labs', repo: 'Contoso Web' };
    const caches = repoCachesPath(work, target.project, target.repo);
    expect(warmUpFolders(work, target, 'k'.repeat(64), 'w1')).toEqual({
      caches,
      cache: path.join(caches, 'k'.repeat(64)),
      checkout: path.join(work, 'workspaces', 'warm-up-w1'),
      home: path.join(work, 'homes', 'warm-up-w1'),
    });
  });

  it("are named with the path functions they are given, a platform's whatever runs the factory (bug 706)", () => {
    const target = { project: 'Contoso Labs', repo: 'Contoso Web' };
    const linux = warmUpFolders('/work', target, 'k'.repeat(64), 'w1', path.posix);
    expect(linux.cache).toBe(`${repoCachesPath('/work', target.project, target.repo, path.posix)}/${'k'.repeat(64)}`);
    expect(linux.home).toBe('/work/homes/warm-up-w1');
    expect(warmUpFolders('C:\\work', target, 'k'.repeat(64), 'w1', path.win32).checkout).toBe('C:\\work\\workspaces\\warm-up-w1');
    expect(buildOutputMoves('/work/workspaces/w1', '/work/caches/k', ['web/dist'], path.posix)).toEqual([{ output: 'web/dist', from: '/work/workspaces/w1/web/dist', to: '/work/caches/k/.build-output/web/dist' }]);
  });
});

describe("a warm-up's output", () => {
  it('is kept whole when short, and otherwise its end, from the start of a line', () => {
    expect(outputTail('short\n')).toBe('short\n');
    const lines = Array.from({ length: 1000 }, (_, index) => `line ${index}`).join('\n');
    const tail = outputTail(lines);
    expect(tail.length).toBeLessThanOrEqual(OUTPUT_TAIL_CHARS);
    expect(tail.endsWith('line 999')).toBe(true);
    expect(tail.startsWith('line ')).toBe(true);
    expect(lines.endsWith(tail)).toBe(true);
    const one = 'x'.repeat(OUTPUT_TAIL_CHARS + 10);
    expect(outputTail(one)).toBe('x'.repeat(OUTPUT_TAIL_CHARS));
  });
});

describe("what a job is given of a cache", () => {
  it('reads the read paths in the cache, and has the copy paths copied to the same path in its home folder or workspace', () => {
    const cache = path.join('work', 'caches', 'p', 'r', 'k');
    const job = { home: path.join('work', 'homes', 'j1'), workspace: path.join('work', 'workspaces', 'j1') };
    expect(
      jobCachePlan(cache, [{ path: 'ms-playwright', mode: 'read' }, { path: 'cargo/registry', mode: 'copy', to: 'home' }, { path: 'node_modules', mode: 'copy', to: 'workspace' }, { path: 'wheels', mode: 'read' }], job),
    ).toEqual({
      reads: [path.join(cache, 'ms-playwright'), path.join(cache, 'wheels')],
      copies: [
        { from: path.join(cache, 'cargo', 'registry'), to: path.join(job.home, 'cargo', 'registry') },
        { from: path.join(cache, 'node_modules'), to: path.join(job.workspace, 'node_modules') },
      ],
    });
    expect(jobCachePlan(cache, [], job)).toEqual({ reads: [], copies: [] });
  });

  it("has the build output copied from the cache's build output folder to the same path in the workspace, after the copy paths (story 653)", () => {
    const cache = path.join('work', 'caches', 'p', 'r', 'k');
    const job = { home: path.join('work', 'homes', 'j1'), workspace: path.join('work', 'workspaces', 'j1') };
    expect(jobCachePlan(cache, [{ path: 'cargo', mode: 'copy', to: 'home' }], job, ['target', 'web/dist']).copies).toEqual([
      { from: path.join(cache, 'cargo'), to: path.join(job.home, 'cargo') },
      { from: path.join(cache, '.build-output', 'target'), to: path.join(job.workspace, 'target') },
      { from: path.join(cache, '.build-output', 'web', 'dist'), to: path.join(job.workspace, 'web', 'dist') },
    ]);
  });
});

describe("a warm-up's build output (story 653)", () => {
  it("is moved from the checkout into the cache's build output folder, at the same path", () => {
    const checkout = path.join('work', 'workspaces', 'warm-up-w1');
    const filling = path.join('work', 'caches', 'p', 'r', '.filling-w1');
    expect(buildOutputMoves(checkout, filling, ['target', 'web/dist'])).toEqual([
      { output: 'target', from: path.join(checkout, 'target'), to: path.join(filling, '.build-output', 'target') },
      { output: 'web/dist', from: path.join(checkout, 'web', 'dist'), to: path.join(filling, '.build-output', 'web', 'dist') },
    ]);
  });
});

const GB = 1024 ** 3;
const cache = (project: string, repo: string, key: string, sizeBytes: number | null = GB, branch: string | null = null): StoredCache => ({ id: `${repo}-${key}`, project, repo, branch, key, sizeBytes, folder: `/caches/${project}/${repo}/${key}` });

describe('which caches go', () => {
  const [newest, before, oldest] = [cache('P', 'api', 'c'), cache('P', 'api', 'b'), cache('P', 'api', 'a')];
  const web = cache('P', 'web', 'w');
  const all = [newest, before, web, oldest];
  const onDisk = all.map((each) => each.folder);

  it("keeps each kept repo's newest alone, and removes the rest: older keys, the one before the newest too, and every cache of a repo not kept", () => {
    expect(cachesToRemove({ onDisk, stored: all, keptRepos: new Set(['P/api']), keptBranches: new Set(), inUse: new Set() })).toEqual({ remove: [before.folder, web.folder, oldest.folder], forget: [before.id, web.id, oldest.id] });
  });

  it('removes no cache a running job uses, and keeps it recorded', () => {
    expect(cachesToRemove({ onDisk, stored: all, keptRepos: new Set(['P/api', 'P/web']), keptBranches: new Set(), inUse: new Set([before.folder]) })).toEqual({ remove: [oldest.folder], forget: [oldest.id] });
  });

  it("keeps the newest of each Feature branch whose run has not finished, besides its repo's own newest, and removes a finished run's (bug 708)", () => {
    const branchCache = (key: string) => cache('P', 'api', key, GB, 'feature/7-Export');
    const [f3, f2, f1] = [branchCache('f3'), branchCache('f2'), branchCache('f1')];
    const other = cache('P', 'api', 'g', GB, 'feature/8-import');
    const stored = [f3, newest, f2, before, other, f1, oldest];
    const disk = stored.map((each) => each.folder);
    // The run records its branch as the factory named it, a warm-up as the remote spells it: case is not counted.
    expect(cachesToRemove({ onDisk: disk, stored, keptRepos: new Set(['P/api']), keptBranches: new Set([branchName({ project: 'P', repo: 'api' }, 'feature/7-export')]), inUse: new Set() })).toEqual({
      remove: [f2.folder, before.folder, other.folder, f1.folder, oldest.folder],
      forget: [f2.id, before.id, other.id, f1.id, oldest.id],
    });
    // Once the run has finished, its caches go; a repo not kept keeps no branch's either.
    expect(cachesToRemove({ onDisk: disk, stored, keptRepos: new Set(['P/api']), keptBranches: new Set(), inUse: new Set() }).remove).toEqual([f3.folder, f2.folder, before.folder, other.folder, f1.folder, oldest.folder]);
    expect(cachesToRemove({ onDisk: disk, stored, keptRepos: new Set(), keptBranches: new Set(['P/api/feature/7-export']), inUse: new Set() }).remove).toEqual(disk);
  });

  it('removes a folder nothing recorded, forgets a recorded cache that is gone, and keeps a key filled twice, the newest, recorded under both', () => {
    const stray = '/caches/P/api/stray';
    const twice = { ...newest, id: 'again' };
    expect(cachesToRemove({ onDisk: [newest.folder, oldest.folder, stray], stored: [twice, newest, before, oldest], keptRepos: new Set(['P/api']), keptBranches: new Set(), inUse: new Set() })).toEqual({ remove: [oldest.folder, stray], forget: [before.id, oldest.id] });
  });

  it('keeps the newest whose folder is there, when the newest recorded is gone', () => {
    expect(cachesToRemove({ onDisk: [before.folder, oldest.folder], stored: [newest, before, oldest], keptRepos: new Set(['P/api']), keptBranches: new Set(), inUse: new Set() })).toEqual({ remove: [oldest.folder], forget: [newest.id, oldest.id] });
  });
});

describe("a cache's size", () => {
  it("counts every other repo's caches, each key once, and none of the repo's own, which the new one replaces, as nothing where not measured", () => {
    const stored = [cache('P', 'api', 'new', 2 * GB), cache('P', 'api', 'old', 3 * GB), cache('P', 'web', 'w', GB), cache('P', 'web', 'w', GB), cache('P', 'cli', 'x', null)];
    expect(otherCachesBytes(stored, { project: 'P', repo: 'api', branch: null, key: 'new' })).toBe(GB);
    expect(otherCachesBytes(stored, { project: 'P', repo: 'api', branch: null, key: 'newer' })).toBe(GB);
  });

  it("counts a Feature branch's caches as another repo's, and none of a branch's own for a new one of it (bug 708)", () => {
    const stored = [cache('P', 'api', 'f2', 2 * GB, 'feature/7'), cache('P', 'api', 'new', 2 * GB), cache('P', 'api', 'f1', GB, 'feature/7'), cache('P', 'api', 'old', 3 * GB)];
    // A new default-branch cache: the branch's.
    expect(otherCachesBytes(stored, { project: 'P', repo: 'api', branch: null, key: 'newer' })).toBe(3 * GB);
    // A new cache of the branch: the default branch's.
    expect(otherCachesBytes(stored, { project: 'P', repo: 'api', branch: 'feature/7', key: 'f3' })).toBe(5 * GB);
  });

  it("is refused past the repo's limit, then past every cache's, and allowed up to both", () => {
    const limits = { repoGb: 4, totalGb: 8 };
    expect(cacheLimitProblem(4 * GB, limits, 4 * GB)).toBeNull();
    expect(cacheLimitProblem(4 * GB + 1, limits, 0)).toBe("The cache reached 4.0 GB, more than the 4 GB a repo's warm cache may be (warm-cache-gb).");
    expect(cacheLimitProblem(0.3 * GB, limits, 8 * GB)).toBe('The cache reached 0.3 GB, which would take the warm caches to 8.3 GB, more than the 8 GB they may use together (warm-caches-gb).');
  });

  it('is summed for the status line, each cache once', () => {
    expect(warmCachesStatus([], 8)).toBe('none yet; they may use 8 GB together');
    expect(warmCachesStatus([cache('P', 'api', 'a', GB / 2)], 8)).toBe('0.5 GB of the 8 GB they may use, in 1 cache of 1 repo');
    expect(warmCachesStatus([cache('P', 'api', 'a', GB), cache('P', 'api', 'a', GB), cache('P', 'api', 'b', 2 * GB), cache('P', 'web', 'w', null)], 8)).toBe('3.0 GB of the 8 GB they may use, in 3 caches of 2 repos (1 not measured)');
  });
});

describe("a branch's key files against a cache's (bug 701)", () => {
  const atCache = [
    { path: 'Cargo.lock', content: 'version = 3\n' },
    { path: 'rust-toolchain.toml', content: null },
  ];

  it('match when each has the same content, or is missing from both, whatever the line endings and the spaces around it', () => {
    expect(differingKeyFiles(atCache, [...atCache])).toEqual([]);
    expect(differingKeyFiles(atCache, [{ path: 'Cargo.lock', content: 'version = 3' }, { path: 'rust-toolchain.toml', content: null }])).toEqual([]);
    expect(differingKeyFiles(atCache, [{ path: 'Cargo.lock', content: 'version = 3\r\n' }, { path: 'rust-toolchain.toml', content: null }])).toEqual([]);
  });

  it("name each that differs, is added or is removed, in the branch's order, and one the cache does not name as missing there", () => {
    const branch = [
      { path: 'Cargo.lock', content: null },
      { path: 'rust-toolchain.toml', content: '[toolchain]\n' },
      { path: 'package-lock.json', content: null },
      { path: 'go.sum', content: 'x' },
    ];
    expect(differingKeyFiles(atCache, branch)).toEqual(['Cargo.lock', 'rust-toolchain.toml', 'go.sum']);
  });

  it('are named in words for the reason a job started cold', () => {
    expect(filesInWords([])).toBe('');
    expect(filesInWords(['a'])).toBe('`a`');
    expect(filesInWords(['a', 'b'])).toBe('`a` and `b`');
    expect(filesInWords(['a', 'b', 'c'])).toBe('`a`, `b` and `c`');
    expect(keyFilesColdReason(['Cargo.lock'])).toBe(
      'the branch it works from has a different `Cargo.lock` from every warm cache it may be given, which warm-ups fill from the default branch, and from a Feature branch for its run, as each was when the warm-up ran, so a cache could lack what the branch needs',
    );
  });
});
