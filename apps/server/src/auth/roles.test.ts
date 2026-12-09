// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import * as shared from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import { isUserRole, requiredRole, ROLE_REFUSALS, roleAllows } from './roles.js';

describe('roles', () => {
  it('knows the three roles and nothing else', () => {
    expect(['viewer', 'operator', 'admin'].every(isUserRole)).toBe(true);
    for (const value of ['owner', 'Admin', '', undefined, null, 7]) {
      expect(isUserRole(value), String(value)).toBe(false);
    }
  });

  // The rule itself is tested in packages/shared/src/roles.test.ts. This is what keeps the
  // dashboard and the server from drifting apart: there is one rule, and both use it.
  it('gates requests with the same rule the dashboard uses to offer controls', () => {
    expect(requiredRole).toBe(shared.requiredRole);
    expect(roleAllows).toBe(shared.roleAllows);
    expect(ROLE_REFUSALS).toBe(shared.ROLE_REFUSALS);
  });
});
