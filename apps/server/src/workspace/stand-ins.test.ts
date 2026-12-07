// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { CACHE_COPIES_HEADING, excludeWithCacheCopies, excludeWithStandIns, SANDBOX_STAND_INS, STAND_INS_HEADING, standInPatterns } from './stand-ins.js';

describe("the sandbox's stand-ins in a checkout", () => {
  it('are anchored at the top of the checkout, so the same name deeper in the repo is not hidden', () => {
    expect(standInPatterns()).toContain('/.bashrc');
    expect(standInPatterns()).toContain('/.claude/commands');
    // Claude Code's own files under .claude/, and not .claude/ itself, where the agent may add a file of the change (bug 705).
    expect(standInPatterns()).toEqual(expect.arrayContaining(['/.claude/settings.json', '/.claude/settings.local.json', '/.claude/skills', '/.claude/hooks']));
    expect(standInPatterns()).not.toContain('/.claude');
    expect(standInPatterns().every((pattern) => pattern.startsWith('/'))).toBe(true);
    expect(standInPatterns()).toHaveLength(SANDBOX_STAND_INS.length);
  });

  it('are added under a heading to an exclude file that has none of them, keeping what it held', () => {
    const template = '# git ls-files --others --exclude-from=.git/info/exclude\n# *~\n';
    const written = excludeWithStandIns(template)!;
    expect(written.startsWith(template)).toBe(true);
    expect(written.slice(template.length).split('\n')).toEqual([STAND_INS_HEADING, ...standInPatterns(), '']);
  });

  it('are written whole to a clone with no exclude file, or an empty one', () => {
    for (const existing of [null, '']) {
      expect(excludeWithStandIns(existing)).toBe(`${[STAND_INS_HEADING, ...standInPatterns()].join('\n')}\n`);
    }
  });

  it('start on a line of their own after a file whose last line has no line break', () => {
    expect(excludeWithStandIns('*.log')).toBe(`*.log\n${[STAND_INS_HEADING, ...standInPatterns()].join('\n')}\n`);
  });

  it('change nothing in a file that already has every one, as on every later job of the repo', () => {
    const once = excludeWithStandIns(null)!;
    expect(excludeWithStandIns(once)).toBeNull();
    // Written by git on Windows, with its own line breaks.
    expect(excludeWithStandIns(once.replace(/\n/g, '\r\n'))).toBeNull();
  });

  it('add only the missing ones, under the heading already there, after a newer list gained a name', () => {
    const older = `${STAND_INS_HEADING}\n${standInPatterns().slice(0, -1).join('\n')}\n`;
    expect(excludeWithStandIns(older)).toBe(`${older}${standInPatterns().at(-1)}\n`);
  });
});

describe("the paths of the warm cache a job is given a copy of in its checkout", () => {
  it('are kept out of commits, each anchored at the top of the checkout, under their own heading, once', () => {
    const withStandIns = excludeWithStandIns(null)!;
    const written = excludeWithCacheCopies(withStandIns, ['node_modules', 'vendor/bundle'])!;
    expect(written).toBe(`${withStandIns}${CACHE_COPIES_HEADING}\n/node_modules\n/vendor/bundle\n`);
    expect(excludeWithCacheCopies(written, ['node_modules'])).toBeNull();
    expect(excludeWithCacheCopies(written, ['target'])).toBe(`${written}/target\n`);
    expect(excludeWithCacheCopies(null, [])).toBeNull();
  });
});
