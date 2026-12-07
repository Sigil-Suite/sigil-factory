// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { createLogger, jobLogger } from './logger.js';

function capture() {
  const lines: Record<string, unknown>[] = [];
  const destination = {
    write(chunk: string) {
      lines.push(JSON.parse(chunk) as Record<string, unknown>);
    },
  };
  return { lines, destination };
}

describe('logger', () => {
  it('tags every line with the service name', () => {
    const { lines, destination } = capture();
    createLogger('info', destination).info('started');
    expect(lines[0]).toMatchObject({ service: 'sigil-factory', msg: 'started' });
  });

  it('carries job and work item IDs on a job logger', () => {
    const { lines, destination } = capture();
    const log = jobLogger(createLogger('info', destination), { jobId: 'job-1', workItemId: 42, stage: 'plan' });
    log.info('agent started');
    expect(lines[0]).toMatchObject({ jobId: 'job-1', workItemId: 42, stage: 'plan', msg: 'agent started' });
  });

  it('redacts secrets at the top level and one level down', () => {
    const { lines, destination } = capture();
    createLogger('info', destination).info({ token: 'abc', credential: { pat: 'xyz', name: 'ado' } }, 'saving');
    expect(lines[0]?.token).toBe('[redacted]');
    expect(lines[0]?.credential).toEqual({ pat: '[redacted]', name: 'ado' });
  });

  it('respects the configured level', () => {
    const { lines, destination } = capture();
    const log = createLogger('warn', destination);
    log.info('hidden');
    log.warn('shown');
    expect(lines.map((l) => l.msg)).toEqual(['shown']);
  });
});
