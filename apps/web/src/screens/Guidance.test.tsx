// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { MAX_GUIDANCE_CHARS, ROLE_REFUSALS, type RepoGuidance, type UserRole } from '@sigil-factory/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { inheritedGuidance } from '../settings-levels.js';
import { aboutText, deferred, fakeApi, refuse, renderAs, settingsView, setupUser, type Answer } from '../testing.js';
import { useAction } from '../ui.js';
import { GuidanceEditor, GuidanceFromAbove } from './Guidance.js';

/**
 * The two pieces of guidance on the General settings screen, each on its own. What the
 * screen sends when guidance is saved, and what it shows when the server refuses, is in
 * `Settings.test.tsx`, where the request is the real one.
 */

describe('GuidanceFromAbove', () => {
  const block = () => within(screen.getByRole('region', { name: 'Guidance from the levels above' }));
  const repo = { kind: 'repo', project: 'Contoso Labs', repo: 'Sigil Docs' } as const;

  it('says in one line that the levels above say nothing', () => {
    renderAs('viewer', <GuidanceFromAbove above={[]} />);

    expect(block().getByRole('heading', { name: 'From the levels above' })).toBeTruthy();
    expect(block().getByText('The levels above say nothing, so an agent is given only what is written here.')).toBeTruthy();
    expect(block().queryByRole('group')).toBeNull();
    expect(block().queryByRole('link')).toBeNull();
  });

  it('shows what each level above says, piece by piece, under where it comes from', async () => {
    renderAs('viewer', <GuidanceFromAbove above={inheritedGuidance(repo, { all: 'A story needs acceptance criteria.', plan: 'A plan names its risks.' }, { review: 'Be strict about tests.' })} />);

    // How it is used is behind the Info button beside the heading.
    expect(block().queryByText('An agent is given this first, then what is written here. To change it, follow the link to its level.')).toBeNull();
    expect(await aboutText('From the levels above')).toBe('An agent is given this first, then what is written here. To change it, follow the link to its level.');
    expect(block().getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual(['For every repository', 'For the project Contoso Labs']);
    const factory = within(block().getByRole('group', { name: 'For every repository' }));
    expect(factory.getAllByRole('term').map((term) => term.textContent)).toEqual(['Every stage', 'Plan only']);
    expect(factory.getAllByRole('definition').map((text) => text.textContent)).toEqual(['A story needs acceptance criteria.', 'A plan names its risks.']);
    const project = within(block().getByRole('group', { name: 'For the project Contoso Labs' }));
    expect(project.getAllByRole('term').map((term) => term.textContent)).toEqual(['Review only']);
    expect(project.getAllByRole('definition').map((text) => text.textContent)).toEqual(['Be strict about tests.']);
  });

  it('links each source to the level it is edited at', () => {
    renderAs('viewer', <GuidanceFromAbove above={inheritedGuidance(repo, { all: 'A story needs acceptance criteria.' }, { all: 'Branch names start with the team.' })} />);

    expect(block().getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['For every repository', '#/settings/factory/guidance'],
      ['For the project Contoso Labs', '#/settings/project/Contoso%20Labs/guidance'],
    ]);
  });

  it('shows the whole text of a piece, with its line breaks, and offers nothing to change', () => {
    const text = `First line.\n\n${'A long line. '.repeat(200)}\nLast line.`.trim();
    renderAs('admin', <GuidanceFromAbove above={inheritedGuidance({ kind: 'project', project: 'Contoso Labs' }, { all: text })} />);

    expect(block().getByRole('definition').textContent).toBe(text);
    for (const role of ['textbox', 'switch']) {
      expect(block().queryByRole(role), role).toBeNull();
    }
    expect(block().getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['About: From the levels above']);
  });
});

describe('GuidanceEditor', () => {
  const SAVE = 'POST /api/settings/repos';
  /** The editor as a card holds it: saved through the card's own way to the server. */
  function Card({ guidance }: { guidance: RepoGuidance }) {
    const action = useAction();
    return (
      <GuidanceEditor guidance={guidance} target="Sigil Docs" send={action.to('/api/settings/repos')} where={{ project: 'Contoso Labs', repo: 'Sigil Docs' }} took={() => undefined}>
        Guidance is added to the agent's instructions.
      </GuidanceEditor>
    );
  }
  const show = (guidance: RepoGuidance = {}, role: UserRole = 'admin', answer: Answer = settingsView()) => {
    const api = fakeApi({ [SAVE]: answer });
    const user = setupUser();
    renderAs(role, <Card guidance={guidance} />);
    /** The guidance of each save sent so far. */
    const saved = () => api.sent(SAVE).map((call) => (call.body as { guidance: RepoGuidance }).guidance);
    return { saved, user };
  };
  const form = () => within(screen.getByRole('form', { name: 'Guidance for Sigil Docs' }));
  const save = () => screen.getByRole('button', { name: 'Save guidance for Sigil Docs' }) as HTMLButtonElement;

  it('shows a box for every stage and one for each stage, with what is written, and what the level is', async () => {
    show({ all: 'Use npm, not yarn.', review: 'Be strict about tests.' });

    // What the level is, behind the Info button beside Save.
    expect(form().queryByText("Guidance is added to the agent's instructions.")).toBeNull();
    expect(await aboutText('How guidance for Sigil Docs is used')).toBe("Guidance is added to the agent's instructions.");
    expect(form().getAllByRole('textbox').map((box) => (box as HTMLTextAreaElement).value)).toEqual(['Use npm, not yarn.', '', '', '', '', 'Be strict about tests.', '', '', '', '']);
    for (const label of ['Every stage', 'Triage only', 'Refine only', 'Plan only', 'Implement only', 'Review only', 'Fix build only', 'Address review only', 'Add tests only', 'Release notes only']) {
      expect(form().getByLabelText(label)).toHaveProperty('maxLength', MAX_GUIDANCE_CHARS);
    }
    expect(save().textContent).toBe('Save guidance');
    expect(screen.getByRole('status').textContent).toBe('');
  });

  it('saves what is in the boxes, and says it is saved until the text changes again', async () => {
    const { saved, user } = show({ all: 'Use npm, not yarn.' });

    await user.type(form().getByLabelText('Plan only'), 'Keep plans short.');
    await user.click(save());

    expect(saved()).toEqual([{ all: 'Use npm, not yarn.', plan: 'Keep plans short.' }]);
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Saved.');
    await user.type(form().getByLabelText('Plan only'), ' Three steps.');
    expect(screen.getByRole('status').textContent).toBe('');
    expect(form().getByLabelText('Plan only')).toHaveProperty('value', 'Keep plans short. Three steps.');
  });

  it('does not say it is saved while the save is on its way, or when it was refused', async () => {
    const pending = deferred<unknown>();
    const { saved, user } = show({}, 'admin', () => pending.promise);

    await user.type(form().getByLabelText('Every stage'), 'Use npm, not yarn.');
    await user.click(save());
    await waitFor(() => expect(saved()).toHaveLength(1));
    expect(screen.getByRole('status').textContent).toBe('');
    pending.resolve(refuse(403, 'Only an administrator can do this.'));
    await waitFor(() => expect(save().disabled).toBe(false));
    expect(screen.getByRole('status').textContent).toBe('');

    await user.type(form().getByLabelText('Every stage'), ' Ever.');
    expect(screen.getByRole('status').textContent).toBe('');
    expect(form().getByLabelText('Every stage')).toHaveProperty('value', 'Use npm, not yarn. Ever.');
  });

  it('does not save a piece that is too long', async () => {
    const { saved, user } = show({ fix: 'x'.repeat(MAX_GUIDANCE_CHARS + 1) });

    expect(save().disabled).toBe(true);
    await user.click(save());
    expect(saved()).toEqual([]);
    await user.click(form().getByLabelText('Fix build only'));
    await user.keyboard('{Backspace}');
    expect(save().disabled).toBe(false);
  });

  it.each(['viewer', 'operator'] as const)('lets a %s read the guidance, with Save disabled and the reason on it', async (role) => {
    const { saved, user } = show({ all: 'Use npm, not yarn.' }, role);

    expect(form().getByLabelText('Every stage')).toHaveProperty('value', 'Use npm, not yarn.');
    // Each piece can be read, but not typed into.
    for (const piece of [form().getByLabelText('Every stage'), form().getByLabelText('Plan only')] as HTMLTextAreaElement[]) {
      expect([piece.disabled, piece.title]).toEqual([true, ROLE_REFUSALS.admin]);
    }
    expect([save().disabled, save().title]).toEqual([true, ROLE_REFUSALS.admin]);
    await user.click(save());
    expect(saved()).toEqual([]);
  });

  it('holds nothing back from an administrator', () => {
    show();

    expect([save().disabled, save().title]).toEqual([false, '']);
    expect((form().getByLabelText('Every stage') as HTMLTextAreaElement).disabled).toBe(false);
  });
});
