// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { STAGES } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import { shellTimeEnvironment, shellTimeLimits } from './shell-time.js';

describe('shellTimeLimits', () => {
  it('limits the stages that run any command they choose, and no other', () => {
    expect(STAGES.filter((stage) => shellTimeLimits(stage, 30) !== null)).toEqual(['implement', 'fix', 'address', 'test']);
  });

  it('gives a command with no time of its own 10 minutes, or the most when that is shorter', () => {
    expect(shellTimeLimits('implement', 45)).toEqual({ defaultMinutes: 10, maxMinutes: 45 });
    expect(shellTimeLimits('fix', 10)).toEqual({ defaultMinutes: 10, maxMinutes: 10 });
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
