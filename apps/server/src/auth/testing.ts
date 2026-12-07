// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { PasswordCost } from './passwords.js';

/**
 * The lowest scrypt cost, for tests that create accounts and sign in, so that each does not
 * spend a production-strength hash on every password. For tests only: the factory always
 * hashes at `PASSWORD_COST`, and one test in `accounts.integration.test.ts` proves it.
 */
export const TEST_PASSWORD_COST: PasswordCost = { N: 16, r: 1, p: 1 };
