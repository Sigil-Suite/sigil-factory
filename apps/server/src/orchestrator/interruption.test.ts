// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { decideInterrupted, MAX_INTERRUPTIONS } from './interruption.js';

describe('decideInterrupted', () => {
  it('starts a job again after its first interruption, saying so in its transcript', () => {
    expect(MAX_INTERRUPTIONS).toBe(1);
    const decision = decideInterrupted({ interruptions: 1 });

    expect(decision).toEqual({ action: 'requeue', note: expect.stringContaining('put back in the queue and starts again from the beginning') });
    expect(decision.action === 'requeue' && decision.note).toContain('It is started again once at most.');
  });

  it('fails a job interrupted again, saying why it was not started a third time', () => {
    expect(decideInterrupted({ interruptions: 2 })).toEqual({
      action: 'fail',
      error:
        'The factory stopped twice while this job was running, without cancelling it: it crashed, or it was killed. It was not started again, because each start pays for the agent once more and may post the same comments twice.',
    });
    expect(decideInterrupted({ interruptions: 5 })).toMatchObject({ action: 'fail', error: expect.stringContaining('stopped 5 times') });
  });

  it('follows the cap it is given', () => {
    expect(decideInterrupted({ interruptions: 1 }, 0)).toMatchObject({ action: 'fail', error: expect.stringContaining('stopped once') });
    expect(decideInterrupted({ interruptions: 3 }, 3)).toMatchObject({ action: 'requeue', note: expect.stringContaining('It is started again 3 times at most.') });
    expect(decideInterrupted({ interruptions: 2 }, 2)).toMatchObject({ action: 'requeue', note: expect.stringContaining('twice at most') });
  });
});
