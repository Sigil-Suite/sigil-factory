// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { defaultWorkDir, isWithin, trimmedPath, workDirProblems } from './work-folder.js';

describe('defaultWorkDir', () => {
  it.each([
    ['linux', '/var/lib/sigil-factory', '/var/lib/sigil-factory-work'],
    ['linux', '/var/lib/sigil-factory/', '/var/lib/sigil-factory-work'],
    ['darwin', '/usr/local/var/sigil-factory', '/usr/local/var/sigil-factory-work'],
    ['win32', 'C:\\Develop\\Sigil Factory\\data', 'C:\\Develop\\Sigil Factory\\data-work'],
    ['win32', 'C:\\ProgramData\\SigilFactory\\data\\', 'C:\\ProgramData\\SigilFactory\\data-work'],
  ] as const)('on %s puts the work folder for %s beside it, at %s', (platform, dataDir, expected) => {
    expect(defaultWorkDir(dataDir, platform)).toBe(expected);
  });
});

describe('trimmedPath', () => {
  it('drops trailing separators but keeps a root as it is', () => {
    expect(trimmedPath('/srv/data//', 'linux')).toBe('/srv/data');
    expect(trimmedPath('/', 'linux')).toBe('/');
    expect(trimmedPath('C:\\data\\', 'win32')).toBe('C:\\data');
    expect(trimmedPath('C:\\', 'win32')).toBe('C:\\');
  });

  it('keeps a trailing backslash outside Windows, where it is part of a name', () => {
    expect(trimmedPath('/srv/odd\\', 'linux')).toBe('/srv/odd\\');
  });
});

describe('isWithin', () => {
  it('is true for the folder itself and anything under it', () => {
    expect(isWithin('/srv/data', '/srv/data', 'linux')).toBe(true);
    expect(isWithin('/srv/data/', '/srv/data/repos/x.git', 'linux')).toBe(true);
  });

  it('is false for a sibling whose name only starts the same, a parent and another drive', () => {
    expect(isWithin('/srv/data', '/srv/data-work', 'linux')).toBe(false);
    expect(isWithin('/srv/data', '/srv', 'linux')).toBe(false);
    expect(isWithin('/srv/data', '/srv/..data', 'linux')).toBe(false);
    expect(isWithin('C:\\data', 'D:\\data\\work', 'win32')).toBe(false);
  });

  it('ignores case on Windows and macOS, and only there', () => {
    expect(isWithin('C:\\ProgramData\\SigilFactory', 'c:\\programdata\\sigilfactory\\work', 'win32')).toBe(true);
    expect(isWithin('/Users/factory/Data', '/users/factory/data/work', 'darwin')).toBe(true);
    expect(isWithin('/srv/Data', '/srv/data/work', 'linux')).toBe(false);
  });
});

describe('workDirProblems', () => {
  it('finds nothing wrong with folders kept apart', () => {
    expect(workDirProblems({ dataDir: '/var/lib/sigil-factory', workDir: '/var/lib/sigil-factory-work', masterKeyFile: '/etc/sigil-factory/master.key' }, 'linux')).toEqual([]);
    expect(workDirProblems({ dataDir: 'C:\\ProgramData\\SigilFactory\\data', workDir: 'C:\\ProgramData\\SigilFactory\\work', masterKeyFile: 'C:\\ProgramData\\SigilFactory\\master.key' }, 'win32')).toEqual([]);
  });

  it.each([
    ['is the data folder', '/srv/data', '/srv/data/'],
    ['is inside the data folder', '/srv/data', '/srv/data/work'],
    ['holds the data folder', '/srv/data', '/srv'],
  ])('refuses a work folder that %s, naming both variables', (what, dataDir, workDir) => {
    const [problem, ...rest] = workDirProblems({ dataDir, workDir }, 'linux');

    expect(rest).toEqual([]);
    expect(problem).toMatch(/^SIGIL_FACTORY_WORK_DIR: /);
    expect(problem).toContain(what);
    expect(problem).toContain('SIGIL_FACTORY_DATA_DIR');
  });

  it('compares without case on Windows', () => {
    expect(workDirProblems({ dataDir: 'C:\\Factory\\Data', workDir: 'c:\\factory\\data' }, 'win32')).toEqual([expect.stringContaining('is the data folder')]);
  });

  it('refuses a master key file inside the work folder', () => {
    expect(workDirProblems({ dataDir: '/srv/data', workDir: '/srv/work', masterKeyFile: '/srv/work/master.key' }, 'linux')).toEqual([
      'SIGIL_FACTORY_MASTER_KEY_FILE: /srv/work/master.key is inside the work folder /srv/work (SIGIL_FACTORY_WORK_DIR), where the agent works; keep the key outside it',
    ]);
  });
});
