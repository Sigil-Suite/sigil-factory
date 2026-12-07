// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { JOB_STATUSES } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import { TERMINAL_JOB_STATUSES } from './job-statuses.js';

describe('terminal job statuses', () => {
  it('are the three ways a job ends, and a queued or running job is not ended', () => {
    expect(TERMINAL_JOB_STATUSES).toEqual(['succeeded', 'failed', 'cancelled']);
    expect(JOB_STATUSES.filter((status) => !TERMINAL_JOB_STATUSES.includes(status))).toEqual(['queued', 'running']);
  });
});
