// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { decodedPath, isPublicRead, requiredRole, requiredRoleForRequest, ROLE_REFUSALS, roleAllows, roleRefusal } from './roles.js';

describe('roles', () => {
  it('lets each role do what the roles below it may', () => {
    expect(roleAllows('admin', 'admin')).toBe(true);
    expect(roleAllows('admin', 'operator')).toBe(true);
    expect(roleAllows('admin', 'viewer')).toBe(true);
    expect(roleAllows('operator', 'operator')).toBe(true);
    expect(roleAllows('operator', 'viewer')).toBe(true);
    expect(roleAllows('operator', 'admin')).toBe(false);
    expect(roleAllows('viewer', 'viewer')).toBe(true);
    expect(roleAllows('viewer', 'operator')).toBe(false);
    expect(roleAllows('viewer', 'admin')).toBe(false);
  });

  it('has something to say to each role that is refused', () => {
    expect(ROLE_REFUSALS.viewer).toBe('Sign in to continue.');
    expect(ROLE_REFUSALS.operator).toContain('Your account can only view.');
    expect(ROLE_REFUSALS.admin).toBe('Only an administrator can do this.');
  });
});

describe('requiredRole', () => {
  it('lets every signed-in user read', () => {
    for (const path of ['/api/jobs', '/api/jobs/abc/stream', '/api/settings', '/api/audit', '/api/audit/verify', '/api/credentials', '/api/notifications', '/api/analytics']) {
      expect(requiredRole('GET', path), path).toBe('viewer');
    }
    expect(requiredRole('HEAD', '/api/jobs')).toBe('viewer');
  });

  it('keeps the list of accounts to administrators, even to read', () => {
    expect(requiredRole('GET', '/api/users')).toBe('admin');
    expect(requiredRole('POST', '/api/users')).toBe('admin');
    expect(requiredRole('POST', '/api/users/ben/role')).toBe('admin');
    // A path that only starts with the same letters is not the accounts list.
    expect(requiredRole('GET', '/api/users-report')).toBe('viewer');
  });

  it("keeps a job's holdout output to operators and administrators, even to read", () => {
    expect(requiredRole('GET', '/api/jobs/abc/holdout')).toBe('operator');
    expect(requiredRole('HEAD', '/api/jobs/abc/holdout')).toBe('operator');
    expect(roleRefusal('viewer', 'GET', '/api/jobs/abc/holdout')).toBe(ROLE_REFUSALS.operator);
    expect(roleRefusal('operator', 'GET', '/api/jobs/abc/holdout')).toBeNull();
    // Only that path: the job itself, and a path that only starts the same way, stay open to read.
    expect(requiredRole('GET', '/api/jobs/abc')).toBe('viewer');
    expect(requiredRole('GET', '/api/jobs/abc/holdout/more')).toBe('viewer');
    expect(requiredRoleForRequest('GET', ['/api/jobs/abc/hold%6Fut', decodedPath('/api/jobs/abc/hold%6Fut')])).toBe('operator');
    expect(requiredRole('POST', '/api/jobs/abc/holdout')).toBe('admin');
  });

  it('lets anyone signed in act on their own session', () => {
    expect(requiredRole('POST', '/api/auth/confirm')).toBe('viewer');
    expect(requiredRole('POST', '/api/auth/sign-out')).toBe('viewer');
    expect(requiredRole('POST', '/api/auth/confirm/extra')).toBe('admin');
  });

  it('lets an operator run the factory day to day', () => {
    for (const path of [
      '/api/jobs/abc/cancel',
      '/api/jobs/abc/retry',
      '/api/work-items/start',
      '/api/work-items/start-many',
      '/api/queue/pause',
      '/api/settings/refresh',
      '/api/warm-caches/remove',
      '/api/claude-models/refresh',
      '/api/credentials/azure-devops-pat/test',
      '/api/notifications/channels/slack/test',
      '/api/records/export',
    ]) {
      expect(requiredRole('POST', path), path).toBe('operator');
    }
  });

  it('needs an administrator for every other change, including a route nobody has thought about', () => {
    for (const path of [
      '/api/settings/projects',
      // Removing a repo Azure DevOps no longer lists deletes its settings for good.
      '/api/settings/repos/remove',
      '/api/settings/overrides',
      '/api/settings/auto-address',
      '/api/settings/pr-open-as',
      '/api/settings/guidance',
      '/api/settings/allowed-users',
      '/api/credentials/azure-devops-pat',
      '/api/credentials/azure-devops-pat/delete',
      '/api/notifications/channels/slack',
      '/api/notifications/events',
      // Setting a retention period and applying the policy both remove records for good.
      '/api/retention',
      '/api/retention/apply',
      // A drain ends in a stop, and cancels what is still running at its deadline.
      '/api/drain',
      '/api/drain/cancel',
      '/api/jobs/abc/cancel/now',
      '/api/something-new',
    ]) {
      expect(requiredRole('POST', path), path).toBe('admin');
    }
    expect(requiredRole('DELETE', '/api/jobs/abc')).toBe('admin');
    expect(requiredRole('PUT', '/api/queue/pause')).toBe('operator');
  });
});

describe('roleRefusal', () => {
  it('is null for a request the role may make', () => {
    expect(roleRefusal('viewer', 'GET', '/api/jobs')).toBeNull();
    expect(roleRefusal('viewer', 'POST', '/api/auth/sign-out')).toBeNull();
    expect(roleRefusal('operator', 'POST', '/api/queue/pause')).toBeNull();
    expect(roleRefusal('admin', 'POST', '/api/queue/pause')).toBeNull();
    expect(roleRefusal('admin', 'POST', '/api/settings/limits')).toBeNull();
    expect(roleRefusal('admin', 'GET', '/api/users')).toBeNull();
  });

  it('is what the server says when it refuses, which names the role that is needed', () => {
    expect(roleRefusal('viewer', 'POST', '/api/queue/pause')).toBe(ROLE_REFUSALS.operator);
    expect(roleRefusal('viewer', 'POST', '/api/jobs/abc/cancel')).toBe(ROLE_REFUSALS.operator);
    expect(roleRefusal('viewer', 'POST', '/api/settings/limits')).toBe(ROLE_REFUSALS.admin);
    expect(roleRefusal('operator', 'POST', '/api/settings/limits')).toBe(ROLE_REFUSALS.admin);
    expect(roleRefusal('operator', 'POST', '/api/retention/apply')).toBe(ROLE_REFUSALS.admin);
    expect(roleRefusal('operator', 'GET', '/api/users')).toBe(ROLE_REFUSALS.admin);
  });
});

describe('branding', () => {
  it('may be read by anyone, signed in or not, and nothing else may', () => {
    expect(isPublicRead('GET', '/api/branding')).toBe(true);
    expect(isPublicRead('HEAD', '/api/branding')).toBe(true);
    expect(isPublicRead('GET', '/api/branding/logo')).toBe(true);
    expect(isPublicRead('GET', '/api/branding/dark-logo')).toBe(true);
    expect(isPublicRead('HEAD', '/api/branding/dark-logo')).toBe(true);
    // Only those three, by their whole path.
    for (const path of ['/api/branding/', '/api/branding/logo/x', '/api/branding/dark-logo/x', '/api/branding/dark-logo/', '/api/branding-secrets', '/api/settings', '/api/settings/branding', '/api/users', '/api/credentials']) {
      expect(isPublicRead('GET', path), path).toBe(false);
    }
    // Reading only.
    expect(isPublicRead('POST', '/api/branding')).toBe(false);
    expect(isPublicRead('DELETE', '/api/branding/logo')).toBe(false);
    expect(isPublicRead('POST', '/api/branding/dark-logo')).toBe(false);
  });

  it('is changed by an administrator only', () => {
    for (const path of ['/api/settings/branding', '/api/settings/branding/logo', '/api/settings/branding/logo/remove', '/api/settings/branding/dark-logo', '/api/settings/branding/dark-logo/remove', '/api/settings/branding/reset']) {
      expect(requiredRole('POST', path), path).toBe('admin');
      expect(roleRefusal('operator', 'POST', path), path).toBe(ROLE_REFUSALS.admin);
      expect(roleRefusal('viewer', 'POST', path), path).toBe(ROLE_REFUSALS.admin);
      expect(roleRefusal('admin', 'POST', path), path).toBeNull();
    }
  });
});

describe('decodedPath', () => {
  it('decodes percent-escapes as the router does, and keeps a path it cannot decode', () => {
    expect(decodedPath('/api/%75sers')).toBe('/api/users');
    expect(decodedPath('/api/users')).toBe('/api/users');
    expect(decodedPath('/api/%E0%A4%A')).toBe('/api/%E0%A4%A');
  });
});

describe('requiredRoleForRequest', () => {
  it('takes the strictest answer of every way the path can be read', () => {
    // Found by the repository scan of 25 November 2026: judged as sent, this looked like any read.
    expect(requiredRole('GET', '/api/%75sers')).toBe('viewer');
    expect(requiredRoleForRequest('GET', ['/api/%75sers', decodedPath('/api/%75sers')])).toBe('admin');
    expect(requiredRoleForRequest('GET', ['/api/x', '/api/users/:username'])).toBe('admin');
    expect(requiredRoleForRequest('POST', ['/api/jobs/7/cancel', '/api/jobs/:id/cancel'])).toBe('operator');
  });

  it('never makes a request less strict than its path as sent', () => {
    expect(requiredRoleForRequest('POST', ['/api/settings/limits', '/api/jobs/:id/retry'])).toBe('admin');
    expect(requiredRoleForRequest('GET', ['/api/jobs'])).toBe('viewer');
  });

  it('ignores a reading that is missing, as when no route matched, and is closed with none at all', () => {
    expect(requiredRoleForRequest('GET', ['/api/jobs', undefined, null, ''])).toBe('viewer');
    expect(requiredRoleForRequest('GET', [undefined, ''])).toBe('admin');
    expect(requiredRoleForRequest('GET', [])).toBe('admin');
  });
});
