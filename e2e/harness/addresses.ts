// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Where the harness listens and writes, shared by the harness, the Playwright configuration and the tests. */

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const port = (name: string, fallback: number) => Number(process.env[name] ?? fallback);

/** The dashboard and its API: the real server. Set `E2E_PORT` if 8791 is taken. */
export const APP_PORT = port('E2E_PORT', 8791);
/** The control API, served only by the harness. Set `E2E_CONTROL_PORT` if 8792 is taken. */
export const CONTROL_PORT = port('E2E_CONTROL_PORT', 8792);

export const APP_URL = `http://127.0.0.1:${APP_PORT}`;
export const CONTROL_URL = `http://127.0.0.1:${CONTROL_PORT}`;

/** Everything a run leaves behind: the server log here, and Playwright's own output in `tests/`. */
export const RESULTS_DIR = path.join(REPO_ROOT, 'e2e', 'results');
export const SERVER_LOG = path.join(RESULTS_DIR, 'server.log');
