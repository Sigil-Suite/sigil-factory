// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { registerDashboard } from './dashboard.js';

describe('registerDashboard', () => {
  const folders: string[] = [];
  const folder = () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sf-web-'));
    folders.push(dir);
    return dir;
  };
  afterEach(() => {
    for (const dir of folders.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const built = () => {
    const dir = folder();
    mkdirSync(path.join(dir, 'web', 'assets'), { recursive: true });
    writeFileSync(path.join(dir, 'web', 'index.html'), '<!doctype html><title>Sigil Factory</title>');
    writeFileSync(path.join(dir, 'web', 'assets', 'index-abc.js'), 'console.log(1)');
    writeFileSync(path.join(dir, 'secret.txt'), 'outside');
    const app = Fastify();
    expect(registerDashboard(app, path.join(dir, 'web'))).toBe(true);
    return app;
  };

  it('serves the page fresh and with a content security policy', async () => {
    const response = await built().inject({ method: 'GET', url: '/' });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(response.headers['cache-control']).toBe('no-cache');
    expect(response.headers['content-security-policy']).toContain("script-src 'self'");
    expect(response.headers['x-frame-options']).toBe('DENY');
    expect(response.body).toContain('Sigil Factory');
  });

  it('serves hashed assets as cacheable for good', async () => {
    const response = await built().inject({ method: 'GET', url: '/assets/index-abc.js?v=1' });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(response.headers['cache-control']).toContain('immutable');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
  });

  it('answers missing files, folders and paths outside the folder with not found', async () => {
    const app = built();

    for (const url of ['/missing.js', '/assets', '/../secret.txt', '/%2e%2e/secret.txt', '/..%5csecret.txt', '/api/nothing']) {
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(404);
      expect(response.body, url).not.toContain('outside');
    }
  });

  it('serves nothing when the dashboard has not been built', async () => {
    const app = Fastify();

    expect(registerDashboard(app, folder())).toBe(false);
    expect((await app.inject({ method: 'GET', url: '/' })).statusCode).toBe(404);
  });
});
