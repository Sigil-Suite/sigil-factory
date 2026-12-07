// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { SUITE_JOBS_PARAM, SUITE_JOBS_SHOWN, suiteJobsShown, type UserRole } from '@sigil-factory/shared';

/**
 * The dashboard's addresses, written down once: which screen each address shows, and which
 * place in the top bar it belongs to. The top bar's links and the screen shown are both
 * read from here, so they cannot drift apart.
 */

/** The places of the top bar, in its order. */
export const PLACES = [
  { label: 'Jobs', href: '#/' },
  { label: 'Work items', href: '#/work-items' },
  { label: 'Analytics', href: '#/analytics' },
  { label: 'Health', href: '#/queue' },
  // Settings, Credentials and Users share one place in the bar and have tabs of their own.
  { label: 'Settings', href: '#/settings' },
  { label: 'Audit', href: '#/audit' },
] as const;

export type Place = (typeof PLACES)[number]['label'];

export type ScreenKey = 'job' | 'feature-run' | 'work-item' | 'work-items' | 'analytics' | 'queue' | 'validation-run' | 'validation' | 'audit' | 'users' | 'credentials' | 'settings' | 'jobs';

interface Route {
  screen: ScreenKey;
  /** The parts of the address the screen is given, decoded, or null when the address is not this screen's. */
  match: (route: string) => string[] | null;
  /** The place in the top bar the address belongs to. */
  place: Place;
  /** The role the screen is for. Anyone else is shown what the next route that matches shows. */
  role?: UserRole;
}

const prefix = (start: string) => (route: string) => (route.startsWith(start) ? [] : null);

/** The routes in the order an address is tried against them. An address that matches none shows the Jobs screen, in no place of the bar. */
export const ROUTES: Route[] = [
  { screen: 'job', place: 'Jobs', match: (route) => /^\/jobs\/([^/]+)$/.exec(route)?.slice(1) ?? null },
  // A Feature run's page, which a job of the run links to: one run for each Feature.
  { screen: 'feature-run', place: 'Jobs', match: (route) => /^\/feature-runs\/([^/]+)\/(\d+)$/.exec(route)?.slice(1) ?? null },
  { screen: 'work-item', place: 'Work items', match: (route) => /^\/work-items\/([^/]+)\/(\d+)$/.exec(route)?.slice(1) ?? null },
  { screen: 'work-items', place: 'Work items', match: prefix('/work-items') },
  { screen: 'analytics', place: 'Analytics', match: prefix('/analytics') },
  { screen: 'queue', place: 'Health', match: prefix('/queue') },
  // The Validation screen belongs with the Health screen, whose Validation card links to it.
  { screen: 'validation-run', place: 'Health', match: (route) => /^\/validation\/([^/?]+)$/.exec(route)?.slice(1) ?? null },
  { screen: 'validation', place: 'Health', match: prefix('/validation') },
  { screen: 'audit', place: 'Audit', match: prefix('/audit') },
  { screen: 'users', place: 'Settings', match: prefix('/users'), role: 'admin' },
  { screen: 'credentials', place: 'Settings', match: prefix('/credentials') },
  { screen: 'settings', place: 'Settings', match: prefix('/settings') },
  { screen: 'jobs', place: 'Jobs', match: (route) => (route === '/' || route.startsWith('/jobs') ? [] : null) },
];

const decoded = (part: string) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

/** The screen an address shows to someone with `role`, with the parts of the address it is given. */
export function screenFor(route: string, role: UserRole): { screen: ScreenKey; params: string[] } {
  for (const entry of ROUTES) {
    const params = entry.match(route);
    if (params && (!entry.role || entry.role === role)) {
      return { screen: entry.screen, params: params.map(decoded) };
    }
  }
  return { screen: 'jobs', params: [] };
}

/** The place in the top bar an address belongs to, whoever is looking; null for an address of none. */
export function placeFor(route: string): Place | null {
  return ROUTES.find((entry) => entry.match(route) !== null)?.place ?? null;
}

/**
 * Whether the Jobs list's address asks for the reference suite's jobs too (`#/jobs?suite=shown`),
 * and the address that asks for them or not. The list leaves them out by default.
 */
export function suiteJobsInRoute(route: string): boolean {
  const query = route.indexOf('?');
  return query >= 0 && suiteJobsShown(new URLSearchParams(route.slice(query + 1)).get(SUITE_JOBS_PARAM));
}

export const jobsHref = (suiteJobs: boolean) => (suiteJobs ? `#/jobs?${SUITE_JOBS_PARAM}=${SUITE_JOBS_SHOWN}` : '#/jobs');
