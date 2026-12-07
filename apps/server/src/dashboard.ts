// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

/**
 * The page may load only its own scripts and the two font hosts its stylesheet names.
 * Inline styles are allowed because the screens set layout with style attributes.
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  'font-src https://fonts.gstatic.com',
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

/** Where the built dashboard sits when the repo is built in place: `apps/web/dist`. */
export function defaultDashboardDir(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web', 'dist');
}

/**
 * Serves the built dashboard at the root of the site. Returns false, serving nothing,
 * when the folder has no `index.html` (the dashboard has not been built).
 */
export function registerDashboard(app: FastifyInstance, dir: string): boolean {
  const root = path.resolve(dir);
  if (!existsSync(path.join(root, 'index.html'))) {
    return false;
  }

  app.get('/*', async (request, reply) => {
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    if (pathname.startsWith('/api/')) {
      return reply.code(404).send({ error: 'There is no such address.' });
    }
    const wanted = path.resolve(root, `.${pathname === '/' ? '/index.html' : pathname}`);
    // A path that climbs out of the folder is answered like any other missing file.
    const inside = wanted === root || wanted.startsWith(root + path.sep);
    const file = inside && (await stat(wanted).catch(() => null))?.isFile() ? wanted : null;
    if (!file) {
      return reply.code(404).type('text/plain; charset=utf-8').send('Not found');
    }
    const isPage = file.endsWith('.html');
    reply
      .type(TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream')
      .header('x-content-type-options', 'nosniff')
      .header('referrer-policy', 'no-referrer')
      // Built assets carry a hash of their content in the name; the page itself must stay fresh.
      .header('cache-control', isPage ? 'no-cache' : pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'public, max-age=3600');
    if (isPage) {
      reply.header('content-security-policy', CONTENT_SECURITY_POLICY).header('x-frame-options', 'DENY');
    }
    return reply.send(await readFile(file));
  });
  return true;
}
