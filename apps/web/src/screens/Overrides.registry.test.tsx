// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { capacityFigures, exampleValues, INHERIT, ROLE_REFUSALS, simpleSettings, type ScopeOverridesPatch, type SettingsView, type SimpleSetting, type UserRole } from '@sigil-factory/shared';
import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { inheritedWords, settingLabel } from '../setting-words.js';
import { SECTIONS, type Section } from '../settings-levels.js';
import { GROUP_SECTIONS } from '../settings-sections.js';
import { capacityView, setupUser, type Answer } from '../testing.js';
import { button, change, escaped, open, openRow, options, OVERRIDES, posts, row, section, sentForProject, sentForRepo, settings, withProject, withRepo } from './Overrides.testing.js';

/**
 * The row of every simple setting of the registry, at each level, in the section its group
 * is in: one group of cases for each entry, so that a new entry is covered here without a new test.
 */

/** The choice that sets a value, as the row offers it. An amount is typed into the box under its third choice, a name into the box under its second. */
const optionFor = (entry: SimpleSetting, value: unknown, top: boolean): string => {
  switch (entry.kind) {
    case 'switch':
      return (value ? entry.on : entry.off).option;
    case 'choice':
      return entry.options[value as string]!;
    case 'amount':
      return value === null ? (top ? entry.none : entry.noneHere) : 'An amount in US dollars';
    case 'count':
      return `A number of ${entry.unit} of its own`;
    case 'list':
      return (value as string[]).length === 0 ? entry.none : entry.listed;
    case 'name':
      return `A ${entry.what} of its own`;
  }
};

/** Whether the setting is typed into one box, a name or a whole number, which is all its row has for the whole factory. */
const typed = (entry: SimpleSetting) => entry.kind === 'name' || entry.kind === 'count';

/** The box a name or a number is typed into. */
const nameBox = (entry: SimpleSetting, label: string) =>
  screen.getByLabelText<HTMLInputElement>(entry.kind === 'count' ? `${label}: A number of ${entry.unit} from ${entry.min} to ${entry.max}` : `${label}: The name of the ${(entry as { what: string }).what}`);

/** What the row's Info button says: its help, and for Jobs at once the figures of the machine after it. */
const infoText = (key: string, entry: SimpleSetting) => (key === 'jobsAtOnce' ? `${helpText(entry)} ${capacityFigures(capacityView())}` : helpText(entry));

/** Whether the row is not offered at the level: a setting only the whole factory has, below it, or one a project decides, at a repo. */
const notOffered = (entry: SimpleSetting, level: 'project' | 'repo') => entry.factoryOnly === true || (entry.noRepo === true && level === 'repo');

/** After the choice, what a row of the kind still needs for the value to be sent: an amount typed and saved, the entries of a list typed and saved. */
const typeAndSave = async (user: ReturnType<typeof setupUser>, entry: SimpleSetting, label: string, value: unknown, saveLabel: string) => {
  if (entry.kind === 'amount' && value !== null) {
    await user.clear(screen.getByLabelText(`${label}: An amount in US dollars`));
    await user.type(screen.getByLabelText(`${label}: An amount in US dollars`), String(value));
    await user.click(button(saveLabel));
  }
  if (entry.kind === 'list' && (value as string[]).length > 0) {
    const box = screen.getByLabelText(`${label}: ${entry.box}`);
    await user.clear(box);
    await user.type(box, (value as string[]).join(', '));
    await user.click(button(saveLabel));
  }
  if (typed(entry)) {
    await user.clear(nameBox(entry, label));
    await user.type(nameBox(entry, label), String(value));
    await user.click(button(saveLabel));
  }
};

/** What the help under a row says, as a person reads it: code without its backticks. */
const helpText = (entry: SimpleSetting) => entry.help?.replaceAll('`', '');

const sentForFactory = (overrides: ScopeOverridesPatch) => [{ method: 'POST', path: '/api/settings/overrides', body: { overrides } }];

/** Renders Settings for the whole factory at a section. */
const openFactory = (view: SettingsView = settings(), routes: Record<string, Answer> = {}, role: UserRole = 'admin', at: Section = 'overview') => open('factory', view, routes, role, at);

/** Whether a role is held back from a control, and why. */
const held = (element: HTMLElement) => [(element as HTMLButtonElement).disabled, element.title];

describe.each(simpleSettings())('the row of %s in the editor', (key, entry) => {
  const factoryLabel = settingLabel(entry, true, 'UTC');
  const belowLabel = settingLabel(entry, false, 'UTC');
  /** The factory's value in the fixture, and a value that differs from it. */
  const current = settings().factory[key];
  /** The section the setting is in, by its group. */
  const at = GROUP_SECTIONS[entry.group];
  const wanted = exampleValues(entry).find((value) => value !== current && value !== null && !(Array.isArray(value) && (value.length === 0 || JSON.stringify(value) === JSON.stringify(current)))) ?? exampleValues(entry).find((value) => value !== current);

  it('is shown for the whole factory with its name and its help, in the section of its group, and no choice to inherit', async () => {
    const { user } = await openFactory(settings(), {}, 'admin', at);

    expect(section(SECTIONS[at]).getByRole('group', { name: factoryLabel })).toBeTruthy();
    await openRow(factoryLabel);
    if (typed(entry)) {
      // A name or a number has nothing to choose between for the whole factory: its box, with the value in force.
      expect(nameBox(entry, factoryLabel).value).toBe(String(current));
      expect(screen.queryByLabelText(new RegExp(`^${escaped(factoryLabel)}`), { selector: 'select' })).toBeNull();
    } else {
      expect(screen.getByLabelText(factoryLabel, { selector: 'select' })).toBeTruthy();
      expect((await options(factoryLabel)).some((text) => text?.startsWith('Same as'))).toBe(false);
    }
    if (entry.help) {
      // The help is under the row's "?", closed until it is asked for.
      expect(screen.queryByRole('tooltip')).toBeNull();
      await user.click(button(`About: ${factoryLabel}`));
      expect(screen.getByRole('tooltip').textContent).toBe(infoText(key, entry));
    }
  });

  it(`sends the change for the whole factory, with no project`, async () => {
    const { api, user } = await openFactory(settings(), { [OVERRIDES]: settings({ [key]: wanted }) });

    await openRow(factoryLabel);
    if (!typed(entry)) {
      await user.selectOptions(await row(factoryLabel), optionFor(entry, wanted, true));
    }
    await typeAndSave(user, entry, factoryLabel, wanted, `Save: ${settingLabel(entry, true)}, for the whole factory`);

    await waitFor(() => expect(api.sent(OVERRIDES)).toEqual(sentForFactory({ [key]: wanted })));
  });

  it.each([
    ['project', 'the factory', sentForProject],
    ['repo', 'Sandbox', sentForRepo],
  ] as const)('is shown for a %s, starting as the value it inherits, and sends a change and "inherit"; or, when the level cannot set it, is not shown there', async (level, above, sent) => {
    const { api, user } = await open(level, settings(), { [OVERRIDES]: level === 'project' ? withProject({ [key]: wanted }) : withRepo({ [key]: wanted }) }, 'admin', at);
    if (notOffered(entry, level)) {
      expect(screen.queryByRole('button', { name: new RegExp(`^Change: ${escaped(belowLabel)}, for `) })).toBeNull();
      expect(screen.queryByLabelText(new RegExp(`^${escaped(belowLabel)}`), { selector: 'select' })).toBeNull();
      return;
    }

    // Its help is offered at every level.
    if (entry.help) {
      await user.click(button(`About: ${belowLabel}`));
      expect(screen.getByRole('tooltip').textContent).toBe(infoText(key, entry));
    }
    expect((await options(belowLabel))[0]).toBe(`Same as ${above}: ${inheritedWords(entry, current)}`);
    await user.selectOptions(await row(belowLabel), optionFor(entry, wanted, false));
    await typeAndSave(user, entry, belowLabel, wanted, `Save: ${settingLabel(entry, false)}, for ${level === 'project' ? 'Sandbox' : 'sandbox-api'}`);
    await waitFor(() => expect(api.sent(OVERRIDES)).toEqual(sent({ [key]: wanted })));

    await waitFor(async () => expect((await row(belowLabel)).disabled).toBe(false));
    await user.selectOptions(await row(belowLabel), `Same as ${above}: ${inheritedWords(entry, current)}`);
    await waitFor(() => expect(api.sent(OVERRIDES).at(-1)).toEqual(sent({ [key]: INHERIT })[0]));
  });

  it.each(['viewer', 'operator'] as const)('is shown to the role %s for the whole factory, with its Change disabled and the reason', async (role) => {
    const { api, user } = await openFactory(settings(), {}, role, at);

    expect(held(change(factoryLabel))).toEqual([true, ROLE_REFUSALS.admin]);
    await user.click(change(factoryLabel));
    expect(change(factoryLabel).getAttribute('aria-expanded')).toBe('false');
    expect(posts(api)).toEqual([]);
  });

  it.each([
    ['viewer', 'project'],
    ['viewer', 'repo'],
    ['operator', 'project'],
    ['operator', 'repo'],
  ] as const)('is shown to the role %s on a %s, with its Change disabled and the reason; or, when the level cannot set it, is not shown there', async (role, level) => {
    const { api, user } = await open(level, settings(), {}, role, at);
    if (notOffered(entry, level)) {
      expect(screen.queryByRole('button', { name: new RegExp(`^Change: ${escaped(belowLabel)}, for `) })).toBeNull();
      return;
    }
    expect(held(change(belowLabel))).toEqual([true, ROLE_REFUSALS.admin]);
    await user.click(change(belowLabel));
    expect(change(belowLabel).getAttribute('aria-expanded')).toBe('false');
    expect(posts(api)).toEqual([]);
  });
});
