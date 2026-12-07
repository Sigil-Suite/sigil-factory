// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildAgentEnvironment, commandEnvironment, jobPlaces, withJobVariables, type JobVariables } from './environment.js';

const WORKSPACE = { path: '/work/workspaces/j1', home: '/work/homes/j1' };
const SERVICE = { PATH: '/usr/local/bin:/usr/bin', LANG: 'C.UTF-8', SIGIL_FACTORY_DATA_DIR: '/var/lib/sigil-factory' };
const JOB: JobVariables = {
  lines: ['CARGO_HOME=$JOB_HOME/.cargo', 'PATH=$PATH:$JOB_HOME/.cargo/bin', 'PLAYWRIGHT_BROWSERS_PATH=$CACHE/ms-playwright', 'HOME=/elsewhere', 'WGPU_BACKEND=vulkan'],
  places: jobPlaces(WORKSPACE),
};

describe("a repo's variables for a job", () => {
  it('are its home folder and workspace, and its warm cache when it was given one', () => {
    expect(jobPlaces(WORKSPACE)).toEqual({ JOB_HOME: '/work/homes/j1', WORKSPACE: '/work/workspaces/j1' });
    expect(jobPlaces({ ...WORKSPACE, cache: null })).toEqual({ JOB_HOME: '/work/homes/j1', WORKSPACE: '/work/workspaces/j1' });
    const cache = { folder: '/work/caches/p/r/k', key: 'k', reads: [] };
    expect(jobPlaces({ ...WORKSPACE, cache })).toEqual({ JOB_HOME: '/work/homes/j1', WORKSPACE: '/work/workspaces/j1', CACHE: '/work/caches/p/r/k' });
    // A variable naming $CACHE is given to a job with a cache, and left out of one without.
    expect(withJobVariables({}, { lines: ['PLAYWRIGHT_BROWSERS_PATH=$CACHE/ms-playwright'], places: jobPlaces({ ...WORKSPACE, cache }) })).toEqual({ PLAYWRIGHT_BROWSERS_PATH: '/work/caches/p/r/k/ms-playwright' });
    expect(withJobVariables({}, { lines: ['PLAYWRIGHT_BROWSERS_PATH=$CACHE/ms-playwright'], places: jobPlaces(WORKSPACE) })).toEqual({});
  });

  it('are laid over an environment with its places and its own PATH in them, leaving out what the job is not given', () => {
    expect(withJobVariables({ PATH: '/usr/bin', LANG: 'C' }, JOB, ':')).toEqual({
      PATH: '/usr/bin:/work/homes/j1/.cargo/bin',
      LANG: 'C',
      CARGO_HOME: '/work/homes/j1/.cargo',
      WGPU_BACKEND: 'vulkan',
    });
    expect(withJobVariables({ LANG: 'C' }, { lines: ['PATH=$PATH:/opt/bin'], places: {} })).toEqual({ LANG: 'C', PATH: '/opt/bin' });
  });

  it("add to Windows' Path as it is spelt, joined with Windows' separator (bug 696), and change nothing with no lines", () => {
    expect(withJobVariables({ Path: 'C:\\Windows' }, { lines: ['PATH=$PATH;C:\\tools\\bin'], places: {} }, ';')).toEqual({ Path: 'C:\\Windows;C:\\tools\\bin' });
    // Written as on Linux, the addition is still joined with ';': a folder of Windows has a colon of its own.
    expect(withJobVariables({ Path: 'C:\\Windows' }, { lines: ['PATH=$PATH:C:\\tools\\bin'], places: {} }, ';')).toEqual({ Path: 'C:\\Windows;C:\\tools\\bin' });
    // The factory's own platform's separator by default.
    expect(withJobVariables({ PATH: 'first' }, { lines: ['PATH=$PATH:second'], places: {} })).toEqual({ PATH: `first${path.delimiter}second` });
    const env = { PATH: '/usr/bin' };
    expect(withJobVariables(env, undefined)).toBe(env);
    expect(withJobVariables(env, { lines: [], places: {} })).toBe(env);
  });

  it('are the same for the agent and for the commands, under what the factory sets for each', () => {
    const agent = buildAgentEnvironment(SERVICE, { kind: 'api-key', value: 'key' }, { home: WORKSPACE.home, job: JOB });
    const commands = commandEnvironment(SERVICE, { home: WORKSPACE.home, job: JOB });
    const repoNames = ['PATH', 'CARGO_HOME', 'WGPU_BACKEND'];
    const of = (env: Record<string, string>) => Object.fromEntries(repoNames.map((name) => [name, env[name]]));

    // Joined with the separator of the platform the tests run on, as a job's is with the factory's.
    expect(of(agent)).toEqual({ PATH: `/usr/local/bin:/usr/bin${path.delimiter}/work/homes/j1/.cargo/bin`, CARGO_HOME: '/work/homes/j1/.cargo', WGPU_BACKEND: 'vulkan' });
    expect(of(commands)).toEqual(of(agent));
    for (const env of [agent, commands]) {
      expect(env.HOME).toBe(WORKSPACE.home);
      expect(env.NODE_USE_ENV_PROXY).toBe('1');
      expect(env).not.toHaveProperty('PLAYWRIGHT_BROWSERS_PATH');
      expect(env).not.toHaveProperty('SIGIL_FACTORY_DATA_DIR');
    }
    expect(agent.ANTHROPIC_API_KEY).toBe('key');
    expect(commands.TMPDIR).toBe(`${WORKSPACE.home}/tmp`);
  });
});
