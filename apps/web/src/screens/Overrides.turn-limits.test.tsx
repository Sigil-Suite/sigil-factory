// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { ROLE_REFUSALS, type ScopeOverridesPatch, type SettingsView, type UserRole } from '@sigil-factory/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { refuse, type Answer } from '../testing.js';
import { button, change, open, openRow, OVERRIDES, posts, rowOf, section, setHere, settings, withRepo } from './Overrides.testing.js';

/**
 * The turn limits, one row for each stage, under their own heading in the Spending section.
 * What every simple setting's row does is in `Overrides.registry.test.tsx`; these are what
 * the turn limits show together, and how a limit is typed and refused.
 */

const IMPLEMENT = 'Turn limit for Implement';
const BOX = `${IMPLEMENT}: A number of turns from 1 to 1000`;
const SAVE = `Save: ${IMPLEMENT}, for the whole factory`;
const sentForFactory = (overrides: ScopeOverridesPatch) => [{ method: 'POST', path: '/api/settings/overrides', body: { overrides } }];

/** Each stage's row and the limit it shows by default, in the order the section lists them. */
const DEFAULTS: [string, string][] = [
  ['Turn limit for Triage', '30'],
  ['Turn limit for Refine', '30'],
  ['Turn limit for Plan', '60'],
  ['Turn limit for Implement', '300'],
  ['Turn limit for Review', '60'],
  ['Turn limit for Fix build', '100'],
  ['Turn limit for Address review', '100'],
  ['Turn limit for Add tests', '150'],
  ['Turn limit for Release notes', '40'],
];

const openSpending = (view: SettingsView = settings(), routes: Record<string, Answer> = {}, role: UserRole = 'admin') => open('factory', view, routes, role, 'spending');

/** What is under the Turn limits heading. */
const turnLimitsGroup = () => within(section('Spending').getByRole('heading', { name: 'Turn limits' }).parentElement!);

describe('the turn limits', () => {
  it("shows each stage's limit under its own heading in the Spending section, by default the built-in one", async () => {
    await openSpending();

    // The section holds the spending limits too, so each group has its heading.
    expect(section('Spending').getByRole('heading', { name: 'Spending limits' })).toBeTruthy();
    const rows = DEFAULTS.map(([label]) => turnLimitsGroup().getByRole('group', { name: label }));
    // In the order of the stages.
    rows.slice(1).forEach((row, at) => expect(rows[at]!.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy());
    expect(turnLimitsGroup().queryByRole('group', { name: 'Most one job may cost' })).toBeNull();
    for (const [label, turns] of DEFAULTS) {
      expect(rowOf(label).getByText(turns), label).toBeTruthy();
      expect(rowOf(label).getByText('Default'), label).toBeTruthy();
    }
  });

  it('shows a limit the factory sets as set there', async () => {
    await openSpending(settings({ turnLimitImplement: 450 }));

    expect(rowOf(IMPLEMENT).getByText('450')).toBeTruthy();
    expect(rowOf(IMPLEMENT).getByText('Set here')).toBeTruthy();
  });

  it("shows a repo's own limit as set here, and the other stages' as they are", async () => {
    await open('repo', withRepo({ turnLimitImplement: 500 }), {}, 'admin', 'spending');

    expect(await setHere(IMPLEMENT)).toBe(true);
    expect(rowOf(IMPLEMENT).getByText('500')).toBeTruthy();
    expect(rowOf('Turn limit for Review').getByText('60')).toBeTruthy();
  });

  it('sends the limit typed, and refuses one out of range without sending it', async () => {
    const { api, user } = await openSpending(settings(), { [OVERRIDES]: settings({ turnLimitImplement: 450 }) });

    await openRow(IMPLEMENT);
    expect(screen.getByLabelText(BOX)).toHaveProperty('value', '300');
    for (const typed of ['0', '1001', '2.5', 'more']) {
      await user.clear(screen.getByLabelText(BOX));
      await user.type(screen.getByLabelText(BOX), typed);
      await user.click(button(SAVE));
      expect(screen.getByRole('alert').textContent, typed).toBe('Give a whole number from 1 to 1000.');
    }
    expect(posts(api)).toEqual([]);

    await user.clear(screen.getByLabelText(BOX));
    await user.type(screen.getByLabelText(BOX), '450');
    await user.click(button(SAVE));
    await waitFor(() => expect(api.sent(OVERRIDES)).toEqual(sentForFactory({ turnLimitImplement: 450 })));
    await waitFor(() => expect(rowOf(IMPLEMENT).getByText('450')).toBeTruthy());
  });

  it("shows the server's refusal in the section, and keeps the limit in force", async () => {
    const { user } = await openSpending(settings(), { [OVERRIDES]: refuse(400, 'turnLimitImplement must be a whole number from 1 to 1000.') });

    await openRow(IMPLEMENT);
    await user.clear(screen.getByLabelText(BOX));
    await user.type(screen.getByLabelText(BOX), '450');
    await user.click(button(SAVE));

    expect(await section('Spending').findByText('turnLimitImplement must be a whole number from 1 to 1000.')).toBeTruthy();
    expect(rowOf(IMPLEMENT).getByText('300')).toBeTruthy();
  });

  it.each(['viewer', 'operator'] as const)("shows a %s every stage's limit, with each Change disabled and why", async (role) => {
    const { api, user } = await openSpending(settings({ turnLimitFix: 120 }), {}, role);

    for (const [label, turns] of DEFAULTS) {
      expect(rowOf(label).getByText(label === 'Turn limit for Fix build' ? '120' : turns), label).toBeTruthy();
      expect([change(label).disabled, change(label).title], label).toEqual([true, ROLE_REFUSALS.admin]);
      await user.click(change(label));
    }
    expect(screen.queryByLabelText(BOX)).toBeNull();
    expect(posts(api)).toEqual([]);
  });
});
