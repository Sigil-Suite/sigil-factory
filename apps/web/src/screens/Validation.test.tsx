// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ReferenceRunView, ValidationView } from '@sigil-factory/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deferred, fakeApi, refuse, renderAs, validationView } from '../testing.js';
import { Validation } from './Validation.js';

/** Noon in the viewer's own time zone. Only the clock is faked, so timers still run. */
const NOW = new Date(2026, 10, 24, 12, 0, 0).getTime();
const HOUR = 60 * 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

const run = (over: Partial<ReferenceRunView> = {}): ReferenceRunView => ({
  id: 'run-1',
  finishedAt: NOW - 2 * HOUR,
  ranBy: 'olga',
  project: 'Contoso Labs',
  repo: 'Reference',
  passed: true,
  reportSha256: 'ab'.repeat(32),
  ...over,
});

const card = () => within(screen.getByRole('region', { name: 'Validation' }));
const listed = (name: string) => within(card().getByRole('list', { name })).getAllByRole('listitem').map((item) => item.textContent);

const show = async (view: ValidationView, role: 'viewer' | 'operator' | 'admin' = 'viewer') => {
  const api = fakeApi({ 'GET /api/validation': view });
  renderAs(role, <Validation />);
  await waitFor(() => expect(card().queryByText('Loading.')).toBeNull());
  return api;
};

describe('the Validation card', () => {
  it('says it is loading until the validation arrives', async () => {
    const pending = deferred<ValidationView>();
    const api = fakeApi({ 'GET /api/validation': () => pending.promise });
    renderAs('viewer', <Validation />);

    expect(card().getByRole('heading', { name: 'Validation' })).toBeTruthy();
    expect(card().getByText('Loading.')).toBeTruthy();

    pending.resolve(validationView());
    expect(await card().findByText('Never validated')).toBeTruthy();
    expect(card().queryByText('Loading.')).toBeNull();
    expect(api.unanswered).toEqual([]);
  });

  it('shows why the validation could not be read', async () => {
    fakeApi({ 'GET /api/validation': refuse(500, 'The runs could not be read.') });
    renderAs('viewer', <Validation />);

    expect((await card().findByRole('alert')).textContent).toBe('The runs could not be read.');
    expect(card().queryByText('Loading.')).toBeNull();
  });

  it('says the factory was never validated, and how to run the suite', async () => {
    const api = await show(validationView());

    expect(card().getByText('Never validated')).toBeTruthy();
    expect(card().getByText(/No run of the reference suite has passed yet/).textContent).toContain('reference-suite');
    expect(card().queryByRole('list')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(api.unanswered).toEqual([]);
  });

  it('says a run that did not pass leaves the factory never validated', async () => {
    await show(validationView({ lastRun: run({ passed: false, finishedAt: NOW - HOUR }) }));

    expect(card().getByText('Never validated')).toBeTruthy();
    expect(card().getByText(/The last run/).textContent).toBe('The last run, Today 11:00 by olga, in Contoso Labs / Reference, did not pass.');
  });

  it('shows when the factory was validated, by whom, and the hash of the report, with the versions matching', async () => {
    await show(validationView({ validated: run(), lastRun: run() }));

    expect(card().getByText('Versions match')).toBeTruthy();
    expect(card().getByText(/Last validated/).textContent).toBe('Last validated Today 10:00 by olga, in Contoso Labs / Reference.');
    expect(card().getByText('ab'.repeat(32))).toBeTruthy();
    expect(card().queryByText(/did not pass/)).toBeNull();
    expect(card().queryByRole('list')).toBeNull();
  });

  it('names each difference from the validated versions', async () => {
    await show(
      validationView({
        validated: run(),
        lastRun: run(),
        differences: ['review runs on claude-sonnet-5-5 but was validated on claude-opus-5-5.', 'The agent SDK is 0.3.331 but was validated with 0.3.330.'],
      }),
    );

    expect(card().getByText('Versions differ')).toBeTruthy();
    expect(listed('What differs from the validated versions')).toEqual(['review runs on claude-sonnet-5-5 but was validated on claude-opus-5-5.', 'The agent SDK is 0.3.331 but was validated with 0.3.330.']);
  });

  it('says a later run did not pass, while the validation stands', async () => {
    await show(validationView({ validated: run(), lastRun: run({ id: 'run-2', passed: false, finishedAt: NOW - HOUR, ranBy: 'ana' }) }));

    expect(card().getByText('Versions match')).toBeTruthy();
    expect(card().getByText(/The last run/).textContent).toBe('The last run, Today 11:00 by ana, in Contoso Labs / Reference, did not pass.');
  });

  it('names the stages the suite did not validate, with why', async () => {
    await show(validationView({ validated: run(), lastRun: run(), notCovered: [{ stage: 'fix', reason: 'it starts from a failed pipeline run' }] }));

    expect(listed('Not validated by the suite')).toEqual(['Fix build: it starts from a failed pipeline run.']);
  });

  it('names a model in force that is not an exact version, validated or not', async () => {
    await show(validationView({ inexactModels: ['review runs on sonnet in Contoso Labs, which is not an exact version: it is a Claude Code shorthand.'] }));

    expect(card().getByText('Never validated')).toBeTruthy();
    expect(listed('Models that are not an exact version')).toEqual(['review runs on sonnet in Contoso Labs, which is not an exact version: it is a Claude Code shorthand.']);
  });

  it.each(['operator', 'admin'] as const)('shows an %s the same as a viewer, with nothing to press', async (role) => {
    await show(validationView({ validated: run(), lastRun: run() }), role);

    expect(card().getByText('Versions match')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('the Validation card: every run', () => {
  it('leads to the Validation screen, with every run', async () => {
    await show(validationView({ validated: run(), lastRun: run() }));

    expect(card().getByRole('link', { name: 'All runs' }).getAttribute('href')).toBe('#/validation');
  });
});
