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

  it('redacts every kind of secret by name, at the top level and one level down, and the session cookie and sign-in header of a logged request', () => {
    const { lines, destination } = capture();
    const secrets = { token: 't', password: 'p', pat: 'a', secret: 's', authorization: 'Basic x' };
    createLogger('info', destination).info({ ...secrets, nested: { ...secrets, name: 'kept' }, req: { method: 'GET', headers: { authorization: 'Bearer y', cookie: 'sid=z', accept: 'text/html' } } }, 'request');

    const hidden = { token: '[redacted]', password: '[redacted]', pat: '[redacted]', secret: '[redacted]', authorization: '[redacted]' };
    expect(lines[0]).toMatchObject({ ...hidden, nested: { ...hidden, name: 'kept' }, req: { method: 'GET', headers: { authorization: '[redacted]', cookie: '[redacted]', accept: 'text/html' } } });
  });

  it('respects the configured level', () => {
    const { lines, destination } = capture();
    const log = createLogger('warn', destination);
    log.info('hidden');
    log.warn('shown');
    expect(lines.map((l) => l.msg)).toEqual(['shown']);
  });
});
