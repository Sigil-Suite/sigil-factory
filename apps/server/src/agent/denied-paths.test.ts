// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { deniedPathRules, holdoutPathRules, protectedPathRules, readOnlyFolderRules, referenceFolderRules, rulePath, UnusablePathError } from './denied-paths.js';

describe('referenceFolderRules', () => {
  it("denies changing the job's reference folder and everything in it, and leaves reading it alone", () => {
    expect(referenceFolderRules('/var/lib/sigil-factory-work/references/job-1/', 'linux')).toEqual(['Edit(//var/lib/sigil-factory-work/references/job-1)', 'Edit(//var/lib/sigil-factory-work/references/job-1/**)']);
    expect(referenceFolderRules('C:\\ProgramData\\SigilFactory\\work\\references\\job-1', 'win32')).toEqual(['Edit(//c/ProgramData/SigilFactory/work/references/job-1)', 'Edit(//c/ProgramData/SigilFactory/work/references/job-1/**)']);
    expect(() => referenceFolderRules('references/job-1', 'linux')).toThrow(UnusablePathError);
  });
});

describe('readOnlyFolderRules', () => {
  it("denies changing the job's plugins folder and everything in it, leaves reading it alone, and names the folder it cannot name", () => {
    expect(readOnlyFolderRules('/var/lib/sigil-factory-work/plugins/job-1', 'linux', "The job's plugins folder")).toEqual(['Edit(//var/lib/sigil-factory-work/plugins/job-1)', 'Edit(//var/lib/sigil-factory-work/plugins/job-1/**)']);
    expect(() => readOnlyFolderRules('plugins/job-1', 'linux', "The job's plugins folder")).toThrow("The job's plugins folder plugins/job-1 is not an absolute path");
  });
});

describe('holdoutPathRules', () => {
  it('denies reading and editing each holdout folder and everything in it, each rule once', () => {
    expect(holdoutPathRules(['/srv/holdout/api', '/srv/holdout/api/', '/srv/holdout/web'], 'linux')).toEqual([
      'Read(//srv/holdout/api)',
      'Read(//srv/holdout/api/**)',
      'Edit(//srv/holdout/api)',
      'Edit(//srv/holdout/api/**)',
      'Read(//srv/holdout/web)',
      'Read(//srv/holdout/web/**)',
      'Edit(//srv/holdout/web)',
      'Edit(//srv/holdout/web/**)',
    ]);
  });

  it('spells a Windows folder in POSIX form, gives no rule without folders, and refuses one no rule can name', () => {
    expect(holdoutPathRules(['D:\\Holdout\\api'], 'win32')).toEqual(['Read(//d/Holdout/api)', 'Read(//d/Holdout/api/**)', 'Edit(//d/Holdout/api)', 'Edit(//d/Holdout/api/**)']);
    expect(holdoutPathRules([], 'linux')).toEqual([]);
    expect(() => holdoutPathRules(['holdout'], 'linux')).toThrow(/^The holdout folder holdout is not an absolute path/);
  });
});

describe('deniedPathRules', () => {
  it('denies reading and editing the Linux data folder, everything in it, and the key file', () => {
    expect(deniedPathRules({ dataDir: '/var/lib/sigil-factory', masterKeyFile: '/etc/sigil-factory/master.key', credentialsDirectory: null }, 'linux')).toEqual([
      'Read(//var/lib/sigil-factory)',
      'Read(//var/lib/sigil-factory/**)',
      'Edit(//var/lib/sigil-factory)',
      'Edit(//var/lib/sigil-factory/**)',
      'Read(//etc/sigil-factory/master.key)',
      'Edit(//etc/sigil-factory/master.key)',
    ]);
  });

  it('spells Windows paths in POSIX form with a lower-case drive letter', () => {
    expect(deniedPathRules({ dataDir: 'C:\\ProgramData\\SigilFactory\\data', masterKeyFile: 'C:\\ProgramData\\SigilFactory\\master.key', credentialsDirectory: null }, 'win32')).toEqual([
      'Read(//c/ProgramData/SigilFactory/data)',
      'Read(//c/ProgramData/SigilFactory/data/**)',
      'Edit(//c/ProgramData/SigilFactory/data)',
      'Edit(//c/ProgramData/SigilFactory/data/**)',
      'Read(//c/ProgramData/SigilFactory/master.key)',
      'Edit(//c/ProgramData/SigilFactory/master.key)',
    ]);
  });

  it('denies the folder systemd decrypts the key into, and gives no rule for a key that is not named', () => {
    expect(deniedPathRules({ dataDir: '/var/lib/sigil-factory', masterKeyFile: null, credentialsDirectory: '/run/credentials/sigil-factory.service' }, 'linux')).toEqual([
      'Read(//var/lib/sigil-factory)',
      'Read(//var/lib/sigil-factory/**)',
      'Edit(//var/lib/sigil-factory)',
      'Edit(//var/lib/sigil-factory/**)',
      'Read(//run/credentials/sigil-factory.service)',
      'Read(//run/credentials/sigil-factory.service/**)',
      'Edit(//run/credentials/sigil-factory.service)',
      'Edit(//run/credentials/sigil-factory.service/**)',
    ]);
  });

  it('gives each rule once when the key is named twice over', () => {
    const rules = deniedPathRules({ dataDir: '/srv/data', masterKeyFile: '/srv/data', credentialsDirectory: '/srv/data/' }, 'linux');

    expect(rules).toEqual(['Read(//srv/data)', 'Read(//srv/data/**)', 'Edit(//srv/data)', 'Edit(//srv/data/**)']);
  });

  it('refuses a path no rule can name, saying which one', () => {
    expect(() => deniedPathRules({ dataDir: '/srv/data', masterKeyFile: '/srv/keys/*.key', credentialsDirectory: null }, 'linux')).toThrow(/^The master key file \/srv\/keys\/\*\.key holds "\*"/);
    expect(() => deniedPathRules({ dataDir: '/srv/data', masterKeyFile: null, credentialsDirectory: 'relative/creds' }, 'linux')).toThrow(/^systemd's credentials folder relative\/creds is not an absolute path/);
  });
});

describe('rulePath', () => {
  it.each([
    ['linux', '/var/lib/sigil-factory/', '//var/lib/sigil-factory'],
    ['linux', '/srv//sigil factory/./data', '//srv/sigil factory/data'],
    ['darwin', '/usr/local/var/sigil-factory', '//usr/local/var/sigil-factory'],
    ['win32', 'C:\\Develop\\Sigil Factory\\data', '//c/Develop/Sigil Factory/data'],
    ['win32', 'D:\\Factory\\data\\', '//d/Factory/data'],
    ['win32', 'C:/Factory/data', '//c/Factory/data'],
    ['win32', 'C:\\Users\\factory\\Finance (2024)\\data', '//c/Users/factory/Finance (2024)/data'],
  ] as const)('on %s spells %s as %s', (platform, target, expected) => {
    expect(rulePath(target, platform, 'The data folder')).toBe(expected);
  });

  it.each([
    ['linux', '/srv/data[1]', '"["'],
    ['linux', '/srv/data]', '"]"'],
    ['linux', '/srv/data?', '"?"'],
    ['linux', '/srv/data*', '"*"'],
    ['linux', '/srv/back\\slash', '"\\"'],
    ['linux', '/srv/line\nbreak', 'a control character'],
    ['linux', '/srv/del\u007f', 'a control character'],
    ['linux', '/srv/data)', 'a parenthesis without its pair'],
    ['linux', '/srv/(data', 'a parenthesis without its pair'],
    ['linux', '/srv/data )x(', 'a parenthesis without its pair'],
    ['linux', '/srv/data ', 'ends in a space'],
    ['linux', '/', 'the root of a drive'],
    ['win32', 'C:\\', 'the root of a drive'],
    ['win32', '\\\\server\\share\\data', 'not on a drive letter'],
    ['linux', 'data', 'not an absolute path'],
  ] as const)('on %s refuses %j: %s', (platform, target, why) => {
    let thrown: unknown;
    try {
      rulePath(target, platform, 'The data folder');
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(UnusablePathError);
    expect((thrown as Error).message).toContain(why);
    expect((thrown as Error).message).toMatch(/^The data folder /);
  });
});

describe('protectedPathRules', () => {
  it("denies the file tools editing each protected path in the job's workspace, and what is in a folder it names", () => {
    expect(protectedPathRules('/work/workspaces/j', ['docs/legal', ' secrets/** ', '**/*.pem', '**'], 'linux')).toEqual([
      'Edit(//work/workspaces/j/docs/legal)',
      'Edit(//work/workspaces/j/docs/legal/**)',
      'Edit(//work/workspaces/j/secrets/**)',
      'Edit(//work/workspaces/j/**/*.pem)',
      'Edit(//work/workspaces/j/**/*.pem/**)',
      'Edit(//work/workspaces/j/**)',
    ]);
  });

  it('spells a Windows workspace in POSIX form, and gives each rule once', () => {
    expect(protectedPathRules('C:\\Work\\workspaces\\j',['docs/legal/**', 'docs/legal/**'], 'win32')).toEqual(['Edit(//c/Work/workspaces/j/docs/legal/**)']);
  });

  it('gives no rule without protected paths, and refuses a workspace no rule can name', () => {
    expect(protectedPathRules('relative', [], 'linux')).toEqual([]);
    expect(() => protectedPathRules('/work/*/j', ['docs'], 'linux')).toThrow(/^The job's workspace \/work\/\*\/j holds "\*"/);
  });
});
