// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { CONTROL_URL } from '../harness/addresses.js';

/**
 * Asks the harness to stop by itself, so it can close the database and remove its temporary
 * folder. Playwright then finds it gone; if it is not, Playwright stops it.
 */
export default async function globalTeardown(): Promise<void> {
  await fetch(`${CONTROL_URL}/shutdown`, { method: 'POST' }).catch(() => undefined);
}
