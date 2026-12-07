// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { STAGES } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import { OPEN_SHELL_STAGES } from './sandbox.js';
import { SHELL_DEFAULT_MINUTES, shellTimeEnvironment, shellTimeLimits } from './shell-time.js';

describe('shellTimeLimits', () => {
  it('limits the stages that run any command they choose, and no other', () => {
    for (const stage of STAGES) {
      expect(shellTimeLimits(stage, 30) !== null, stage).toBe(OPEN_SHELL_STAGES.includes(stage));
    }
    expect(OPEN_SHELL_STAGES).toEqual(['implement', 'fix', 'address', 'test']);
  });

  it('gives a command with no time of its own the default, or the most when that is shorter', () => {
    expect(shellTimeLimits('implement', 45)).toEqual({ defaultMinutes: SHELL_DEFAULT_MINUTES, maxMinutes: 45 });
    expect(shellTimeLimits('fix', SHELL_DEFAULT_MINUTES)).toEqual({ defaultMinutes: SHELL_DEFAULT_MINUTES, maxMinutes: SHELL_DEFAULT_MINUTES });
    expect(shellTimeLimits('test', 2)).toEqual({ defaultMinutes: 2, maxMinutes: 2 });
  });
});

describe('shellTimeEnvironment', () => {
  it("sets Claude Code's two limits in milliseconds", () => {
    expect(shellTimeEnvironment({ defaultMinutes: 10, maxMinutes: 45 })).toEqual({ BASH_DEFAULT_TIMEOUT_MS: '600000', BASH_MAX_TIMEOUT_MS: '2700000' });
  });

  it('sets nothing for a stage without limits', () => {
    expect(shellTimeEnvironment(shellTimeLimits('review', 45))).toEqual({});
    expect(shellTimeEnvironment(null)).toEqual({});
  });
});
