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

  it('answers for the paths the dashboard asks about as the dashboard expects', () => {
    for (const [path, needed] of [
      ['/api/queue/pause', 'operator'],
      ['/api/work-items/start', 'operator'],
      ['/api/work-items/start-many', 'operator'],
      ['/api/jobs/abc/cancel', 'operator'],
      ['/api/jobs/abc/retry', 'operator'],
      ['/api/settings/refresh', 'operator'],
      ['/api/warm-caches/remove', 'operator'],
      ['/api/credentials/claude-api-key/test', 'operator'],
      ['/api/notifications/channels/teams/test', 'operator'],
      ['/api/retention/apply', 'admin'],
      // A drain ends in a stop, and cancels what is still running at its deadline.
      ['/api/drain', 'admin'],
      ['/api/drain/cancel', 'admin'],
      ['/api/settings/overrides', 'admin'],
      ['/api/credentials/claude-api-key', 'admin'],
      ['/api/users/ben/remove', 'admin'],
    ] as const) {
      expect(requiredRole('POST', path), path).toBe(needed);
      for (const role of shared.USER_ROLES) {
        expect(shared.roleRefusal(role, 'POST', path) === null, `${role} ${path}`).toBe(roleAllows(role, needed));
      }
    }
  });
});
