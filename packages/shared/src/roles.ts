// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { LOGO_ROUTES } from './branding.js';
import type { UserRole } from './index.js';

/**
 * What each role may do. The server decides with these functions (`auth/http.ts` asks
 * `requiredRole` for every request), and the dashboard asks the same functions which
 * controls to offer, so the two cannot disagree. The server is the gate; the dashboard
 * only saves a person a click that would be refused.
 */

const RANK: Record<UserRole, number> = { viewer: 0, operator: 1, admin: 2 };

/** True when someone with `role` may do what needs `needed`. Each role includes the ones below it. */
export const roleAllows = (role: UserRole, needed: UserRole) => RANK[role] >= RANK[needed];

/** Things an operator may do: run the factory day to day, without changing how it is set up. */
const OPERATOR_POSTS = [
  /^\/api\/jobs\/[^/]+\/(cancel|retry)$/,
  /^\/api\/work-items\/(start|start-many)$/,
  /^\/api\/queue\/pause$/,
  /^\/api\/settings\/refresh$/,
  // Removes a repo's warm caches and queues a fresh warm-up: what a job is given, never what it may reach.
  /^\/api\/warm-caches\/remove$/,
  // Asks Claude which models the factory's credential may use; it spends one short request, as a credential's test does.
  /^\/api\/claude-models\/refresh$/,
  /^\/api\/credentials\/[^/]+\/test$/,
  /^\/api\/notifications\/channels\/[^/]+\/test$/,
  // The complete record of a work item or a pull request, transcripts and all: an operator's, not a viewer's.
  /^\/api\/records\/export$/,
];
/**
 * Things only an operator may read. The output of a job's holdout suite is kept from viewers,
 * as from agents: it holds what the suite checks, which the holdout is there to keep unseen.
 */
const OPERATOR_READS = [/^\/api\/jobs\/[^/]+\/holdout$/];
/** Things anyone signed in may do: they concern only their own session. */
const OWN_SESSION_POSTS = [/^\/api\/auth\/(confirm|sign-out)$/];

/** What the sign-in and first-run pages show before anyone is signed in: the deployment's name, colour and logos. */
const PUBLIC_READS = ['/api/branding', LOGO_ROUTES.light.read, LOGO_ROUTES.dark.read];

/**
 * True for the few things that may be read with no session at all. Each is listed by its
 * whole path, and only reading is open, so nothing else becomes public by resembling one.
 */
export const isPublicRead = (method: string, path: string) => (method === 'GET' || method === 'HEAD') && PUBLIC_READS.includes(path);

/**
 * The least role a request needs. Reading is open to every signed-in user, except the
 * list of accounts and the output of a job's holdout suite. Changing anything needs an
 * operator for day-to-day actions and an administrator for everything else, which is the
 * default so that a new route is closed until someone decides otherwise.
 */
export function requiredRole(method: string, path: string): UserRole {
  if (path === '/api/users' || path.startsWith('/api/users/')) {
    return 'admin';
  }
  if (method === 'GET' || method === 'HEAD') {
    return OPERATOR_READS.some((pattern) => pattern.test(path)) ? 'operator' : 'viewer';
  }
  if (OWN_SESSION_POSTS.some((pattern) => pattern.test(path))) {
    return 'viewer';
  }
  return OPERATOR_POSTS.some((pattern) => pattern.test(path)) ? 'operator' : 'admin';
}

/**
 * A request's path with its percent-escapes decoded, as the server's router reads it before it
 * chooses a route. The path as sent when it cannot be decoded.
 */
export function decodedPath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/**
 * The least role a request needs, taking the strictest answer for every way its path can be
 * read: as sent, decoded, and as the pattern of the route that will answer it. The router
 * decodes before it matches, so `/api/%75sers` reaches the route for `/api/users`: judged on
 * the path as sent, it looked like a read any signed-in user may make. Reading a path more
 * than one way can only make the answer stricter.
 */
export function requiredRoleForRequest(method: string, paths: readonly (string | null | undefined)[]): UserRole {
  const readings = paths.filter((path): path is string => typeof path === 'string' && path.length > 0).map((path) => requiredRole(method, path));
  // With no path at all there is nothing to judge, so it is closed, like a route nobody has decided about.
  return readings.length === 0 ? 'admin' : readings.reduce((strictest, needed) => (RANK[needed] > RANK[strictest] ? needed : strictest));
}

/** What someone is told when what they asked for needs the role named by the key. */
export const ROLE_REFUSALS: Record<UserRole, string> = {
  viewer: 'Sign in to continue.',
  operator: 'Your account can only view. Ask an administrator to do this, or to make you an operator.',
  admin: 'Only an administrator can do this.',
};

/**
 * Why the server would refuse this request from someone with `role`, in the words it would
 * use, or null when it would not refuse it for their role. The dashboard shows a control
 * disabled with this as its reason.
 */
export function roleRefusal(role: UserRole, method: string, path: string): string | null {
  const needed = requiredRole(method, path);
  return roleAllows(role, needed) ? null : ROLE_REFUSALS[needed];
}
