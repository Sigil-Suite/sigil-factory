// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { ROLE_REFUSALS, type ScopeOverridesPatch, type SettingsView, type UserRole } from '@sigil-factory/shared';
import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { capacityView, refuse, type Answer } from '../testing.js';
import { button, change, open, openRow, OVERRIDES, posts, rowOf, section, sections, settings } from './Overrides.testing.js';

/**
 * The Capacity section of the whole factory: the row of Jobs at once, with the recommendation
 * for the machine under it, the figures behind it behind its Info button, and a warning when the
 * number is above it or the machine is too small even for one job. What every simple setting's
 * row does is in `Overrides.registry.test.tsx`; these are what this row adds to it.
 */

const LABEL = 'Jobs at once';
const BOX = `${LABEL}: A number of jobs from 1 to 32`;
const SAVE = `Save: ${LABEL}, for the whole factory`;
const WARNING = 'Jobs at once is more than this machine is recommended for';
const sentForFactory = (overrides: ScopeOverridesPatch) => [{ method: 'POST', path: '/api/settings/overrides', body: { overrides } }];

/** The settings with the factory's Jobs at once and the machine as given. */
const withCapacity = (jobsAtOnce: number, capacity = capacityView()): SettingsView => ({ ...settings({ jobsAtOnce }), capacity });

const openCapacity = (view: SettingsView = withCapacity(2), routes: Record<string, Answer> = {}, role: UserRole = 'admin') => open('factory', view, routes, role, 'capacity');

describe('the Capacity section', () => {
  it('shows the number in force and what the machine is recommended for, with the figures behind its Info button', async () => {
    const { user } = await openCapacity();

    expect(section('Capacity').getByRole('group', { name: LABEL })).toBeTruthy();
    expect(rowOf(LABEL).getByText('2')).toBeTruthy();
    expect(rowOf(LABEL).getByText('Recommended for this machine: up to 14, based on starting assumptions.')).toBeTruthy();
    expect(rowOf(LABEL).queryByRole('note', { name: WARNING })).toBeNull();
    // The figures, and what a job is taken to need, are explanation: behind the "?".
    expect(screen.queryByText(/8 CPUs and 16 GB available to the factory/)).toBeNull();
    await user.click(button(`About: ${LABEL}`));
    expect(screen.getByRole('tooltip').textContent).toContain('8 CPUs and 16 GB available to the factory. Each job is taken to need 0.5 CPU and 1 GB');
    expect(screen.getByRole('tooltip').textContent).toContain("Jobs at once share the Claude subscription's or the API key's usage limits");
  });

  it('says what the recommendation was based on once recent jobs were measured', async () => {
    await openCapacity(withCapacity(2, capacityView({ recommended: 9, basis: { kind: 'measured', jobs: 37 }, perJob: { cpus: 0.3, memoryMb: 1600 } })));

    expect(rowOf(LABEL).getByText('Recommended for this machine: up to 9, based on 37 recent jobs.')).toBeTruthy();
  });

  it('warns when the number is above the recommendation', async () => {
    await openCapacity(withCapacity(16));

    expect(rowOf(LABEL).getByRole('note', { name: WARNING }).textContent).toBe(
      'Jobs at once is 16, above the 14 recommended for this machine (8 CPUs and 16 GB available to the factory). Jobs may run slowly, or fail for lack of memory.',
    );
  });

  it('warns when the machine is too small even for one job', async () => {
    await openCapacity(withCapacity(1, capacityView({ cpus: 1, hostCpus: 1, memoryMb: 1536, hostMemoryMb: 1536, recommended: 1, tooSmall: true })));

    expect(rowOf(LABEL).getByRole('note', { name: WARNING }).textContent).toMatch(/^This machine has too little for even one job by starting assumptions: 1 CPU and 1.5 GB available to the factory\./);
  });

  it('sends the number typed, and refuses one out of range without sending it', async () => {
    const { api, user } = await openCapacity(withCapacity(2), { [OVERRIDES]: withCapacity(6) });

    await openRow(LABEL);
    expect(screen.getByLabelText(BOX)).toHaveProperty('value', '2');
    expect(button(SAVE)).toHaveProperty('disabled', true);
    for (const typed of ['0', '33', '2.5', 'six']) {
      await user.clear(screen.getByLabelText(BOX));
      await user.type(screen.getByLabelText(BOX), typed);
      await user.click(button(SAVE));
      expect(screen.getByRole('alert').textContent, typed).toBe('Give a whole number from 1 to 32.');
    }
    expect(posts(api)).toEqual([]);

    await user.clear(screen.getByLabelText(BOX));
    await user.type(screen.getByLabelText(BOX), '6');
    await user.click(button(SAVE));
    await waitFor(() => expect(api.sent(OVERRIDES)).toEqual(sentForFactory({ jobsAtOnce: 6 })));
    await waitFor(() => expect(rowOf(LABEL).getByText('6')).toBeTruthy());
  });

  it("shows the server's refusal in the section", async () => {
    const { user } = await openCapacity(withCapacity(2), { [OVERRIDES]: refuse(400, 'jobsAtOnce must be a whole number from 1 to 32.') });

    await openRow(LABEL);
    await user.clear(screen.getByLabelText(BOX));
    await user.type(screen.getByLabelText(BOX), '7');
    await user.click(button(SAVE));

    expect(await section('Capacity').findByText('jobsAtOnce must be a whole number from 1 to 32.')).toBeTruthy();
  });

  it.each(['viewer', 'operator'] as const)('shows the %s the number, the recommendation and the warning, with Change disabled and the reason', async (role) => {
    const { api, user } = await openCapacity(withCapacity(16), {}, role);

    expect(rowOf(LABEL).getByText('Recommended for this machine: up to 14, based on starting assumptions.')).toBeTruthy();
    expect(rowOf(LABEL).getByRole('note', { name: WARNING })).toBeTruthy();
    expect([change(LABEL).disabled, change(LABEL).title]).toEqual([true, ROLE_REFUSALS.admin]);
    await user.click(change(LABEL));
    expect(screen.queryByLabelText(BOX)).toBeNull();
    expect(posts(api)).toEqual([]);
  });

  it('is a section of the whole factory alone', async () => {
    await open('project');
    expect(sections().queryByRole('link', { name: 'Capacity' })).toBeNull();
  });
});
