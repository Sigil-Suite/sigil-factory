// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { jobsHref, PLACES, placeFor, ROUTES, screenFor, suiteJobsInRoute } from './routes.js';

describe('the route table', () => {
  it('shows each address its screen, with the parts of the address the screen reads, decoded', () => {
    expect(screenFor('/', 'viewer')).toEqual({ screen: 'jobs', params: [] });
    expect(screenFor('/jobs', 'viewer')).toEqual({ screen: 'jobs', params: [] });
    expect(screenFor('/jobs/aaaa-1', 'viewer')).toEqual({ screen: 'job', params: ['aaaa-1'] });
    expect(screenFor('/work-items', 'viewer')).toEqual({ screen: 'work-items', params: [] });
    expect(screenFor('/work-items/board', 'viewer')).toEqual({ screen: 'work-items', params: [] });
    expect(screenFor('/work-items/Contoso%20Labs/101', 'viewer')).toEqual({ screen: 'work-item', params: ['Contoso Labs', '101'] });
    expect(screenFor('/feature-runs/Contoso%20Labs/70', 'viewer')).toEqual({ screen: 'feature-run', params: ['Contoso Labs', '70'] });
    expect(screenFor('/analytics', 'viewer').screen).toBe('analytics');
    expect(screenFor('/queue', 'viewer').screen).toBe('queue');
    expect(screenFor('/validation', 'viewer')).toEqual({ screen: 'validation', params: [] });
    expect(screenFor('/validation/gywjx', 'viewer')).toEqual({ screen: 'validation-run', params: ['gywjx'] });
    expect(screenFor('/jobs?suite=shown', 'viewer')).toEqual({ screen: 'jobs', params: [] });
    expect(screenFor('/audit', 'viewer').screen).toBe('audit');
    expect(screenFor('/credentials', 'viewer').screen).toBe('credentials');
    expect(screenFor('/settings/Contoso%20Labs', 'viewer').screen).toBe('settings');
  });

  it('shows the Users screen to an administrator only; anyone else is shown the Jobs screen there', () => {
    expect(screenFor('/users', 'admin').screen).toBe('users');
    expect(screenFor('/users', 'operator').screen).toBe('jobs');
    expect(screenFor('/users', 'viewer').screen).toBe('jobs');
  });

  it('shows the Jobs screen at an address it does not know, and keeps a part it cannot decode as it is', () => {
    expect(screenFor('/nowhere', 'admin')).toEqual({ screen: 'jobs', params: [] });
    expect(screenFor('/jobs/%E0%A4%A', 'viewer')).toEqual({ screen: 'job', params: ['%E0%A4%A'] });
  });

  it('marks the place in the top bar an address belongs to, whoever is looking, and none for an address it does not know', () => {
    expect(placeFor('/')).toBe('Jobs');
    expect(placeFor('/jobs/aaaa-1')).toBe('Jobs');
    expect(placeFor('/feature-runs/Contoso%20Labs/70')).toBe('Jobs');
    expect(placeFor('/work-items/Contoso%20Labs/101')).toBe('Work items');
    expect(placeFor('/queue')).toBe('Health');
    // The Validation screen is reached from the Health screen's Validation card.
    expect([placeFor('/validation'), placeFor('/validation/gywjx')]).toEqual(['Health', 'Health']);
    // Settings, Credentials and Users share one place.
    expect(['/settings', '/credentials', '/users'].map(placeFor)).toEqual(['Settings', 'Settings', 'Settings']);
    expect(placeFor('/nowhere')).toBeNull();
  });

  it('gives every route a place in the bar, and every place a route', () => {
    const places = PLACES.map((place) => place.label);
    expect(ROUTES.every((route) => places.includes(route.place))).toBe(true);
    expect(places.every((place) => ROUTES.some((route) => route.place === place))).toBe(true);
    // Each place's own link leads to an address of that place.
    for (const place of PLACES) {
      expect(placeFor(place.href.slice(1)), place.label).toBe(place.label);
    }
  });
});

describe("the Jobs list's filter in the address", () => {
  it("shows the reference suite's jobs only when the address asks for them", () => {
    expect(suiteJobsInRoute('/jobs?suite=shown')).toBe(true);
    expect(suiteJobsInRoute('/jobs?suite=hidden')).toBe(false);
    expect(suiteJobsInRoute('/jobs')).toBe(false);
    expect(suiteJobsInRoute('/')).toBe(false);
  });

  it('gives the address with the filter on or off', () => {
    expect(jobsHref(true)).toBe('#/jobs?suite=shown');
    expect(jobsHref(false)).toBe('#/jobs');
    expect(suiteJobsInRoute(jobsHref(true).slice(1))).toBe(true);
  });
});
