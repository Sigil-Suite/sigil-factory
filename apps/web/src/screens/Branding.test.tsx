// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { MAX_LOGO_BYTES, ROLE_REFUSALS, type BrandingSettingsView, type BrandingView, type SettingsView, type UserRole } from '@sigil-factory/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BrandingContext } from '../branding.js';
import { DEFAULT_ACCENTS, deriveAccents } from '../colours.js';
import { deferred, fakeApi, refuse, renderAs, settingsView, setupUser, type Answer, type FakeApi, type User } from '../testing.js';
import { Branding } from './Branding.js';

const view = (over: Partial<BrandingSettingsView> = {}): BrandingSettingsView => ({ name: null, accent: null, logo: null, darkLogo: null, signature: null, ...over });
const LOGO_URL = '/api/branding/logo?v=0123456789abcdef';
const DARK_URL = '/api/branding/dark-logo?v=fedcba9876543210';
/** A deployment with a name, a colour and a logo of its own. */
const acme = view({ name: 'Acme Forge', accent: '#1A73E8', logo: LOGO_URL });
/** The same with a logo for dark mode as well. */
const acmeBoth = view({ ...acme, darkLogo: DARK_URL });

/** What every change answers with: the settings, of which the card reads only the branding. */
const settingsWith = (branding: BrandingSettingsView): SettingsView => settingsView({ organizationUrl: 'https://dev.azure.com/test-org', factory: { planApproval: true, prReviewer: 'optional' }, branding });

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const pngBytes = (length = 40) => Uint8Array.from({ length }, (_, index) => PNG_SIGNATURE[index] ?? 1);
const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const file = (bytes: Uint8Array<ArrayBuffer> | string, name: string, type: string) => new File([bytes], name, { type });

const SAVE = 'POST /api/settings/branding';
const LOGO = 'POST /api/settings/branding/logo';
const DARK_LOGO = 'POST /api/settings/branding/dark-logo';
const REMOVE_LOGO = 'POST /api/settings/branding/logo/remove';
const REMOVE_DARK_LOGO = 'POST /api/settings/branding/dark-logo/remove';
const RESET = 'POST /api/settings/branding/reset';

const show = async (branding: BrandingSettingsView = view(), routes: Record<string, Answer> = {}, role: UserRole = 'admin') => {
  // The card reads the settings, which carry the signature; the public branding does not.
  const api = fakeApi({ 'GET /api/settings': settingsWith(branding), ...routes });
  // The card checks a file by its bytes, so the tests offer it files a file dialog's filter would hide.
  const user = setupUser({ applyAccept: false });
  const setBranding = vi.fn<(branding: BrandingView) => void>();
  renderAs(
    role,
    <BrandingContext.Provider value={{ branding, ready: true, setBranding }}>
      <Branding />
    </BrandingContext.Provider>,
  );
  const card = within(await screen.findByRole('region', { name: 'Branding' }));
  return { api, user, card, setBranding };
};

const nameBox = () => screen.getByLabelText('Factory name') as HTMLInputElement;
const colourBox = () => screen.getByLabelText('Accent colour') as HTMLInputElement;
const hexBox = () => screen.getByLabelText('Accent colour as hex') as HTMLInputElement;
const fileBox = () => screen.getByLabelText('Logo file') as HTMLInputElement;
const darkFileBox = () => screen.getByLabelText('Logo file for dark mode') as HTMLInputElement;
const removeLogo = () => screen.getByRole('button', { name: 'Remove the logo' }) as HTMLButtonElement;
const removeDarkLogo = () => screen.getByRole('button', { name: 'Remove the logo for dark mode' }) as HTMLButtonElement;
/** The address of the logo a sample of the preview shows. */
const sampleLogo = (theme: 'Light theme' | 'Dark theme', name = 'Acme Forge') => within(sample(theme)).getByRole('img', { name: `${name} logo` }).getAttribute('src');
const signatureBox = () => screen.getByLabelText('Comment signature') as HTMLInputElement;
/** The comment the preview shows, line by line. */
const sampleComment = () => [...preview().getByRole('group', { name: 'Sample comment' }).children].map((line) => line.textContent);
const SAMPLE_LINES = ['A comment from the factory in Azure DevOps', 'Implementation plan', '1. Add an Export button to the orders list.', '2. Cover the export with a test.', ''];
const save = () => screen.getByRole('button', { name: 'Save branding' }) as HTMLButtonElement;
const reset = () => screen.getByRole('button', { name: 'Reset branding to Sigil Factory' }) as HTMLButtonElement;
const preview = () => within(screen.getByRole('region', { name: 'Preview' }));
const sample = (theme: 'Light theme' | 'Dark theme') => preview().getByRole('group', { name: theme });
const variable = (element: HTMLElement, name: string) => element.style.getPropertyValue(name);
const posts = (api: FakeApi) => api.calls.filter((call) => call.method === 'POST').map((call) => `${call.method} ${call.path}`);
const replace = async (user: User, box: HTMLInputElement, text: string) => {
  await user.clear(box);
  if (text) {
    await user.type(box, text);
  }
};

describe('Branding', () => {
  describe('loading', () => {
    it('shows nothing until the server has answered', async () => {
      const pending = deferred<SettingsView>();
      fakeApi({ 'GET /api/settings': () => pending.promise });
      renderAs('admin', <Branding />);

      expect(screen.queryByRole('region', { name: 'Branding' })).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      pending.resolve(settingsWith(view()));
      expect(await screen.findByRole('region', { name: 'Branding' })).toBeTruthy();
    });

    it('shows the reason when the server refuses the load', async () => {
      fakeApi({ 'GET /api/settings': refuse(500, 'The branding could not be read.') });
      renderAs('admin', <Branding />);

      expect((await screen.findByRole('alert')).textContent).toBe('The branding could not be read.');
      expect(screen.queryByRole('region', { name: 'Branding' })).toBeNull();
    });
  });

  describe('with nothing set', () => {
    it('offers empty boxes that say what the defaults are, and nothing to save or reset', async () => {
      const { api, card } = await show();

      expect(card.getByRole('heading', { name: 'Branding' })).toBeTruthy();
      expect(nameBox().value).toBe('');
      expect(nameBox().placeholder).toBe('Sigil Factory');
      expect(hexBox().value).toBe('');
      expect(hexBox().placeholder).toBe('#800080');
      // The colour control always holds a colour: the built-in one until another is chosen.
      expect(colourBox().value).toBe('#800080');
      expect(fileBox().files).toHaveLength(0);
      expect(signatureBox().value).toBe('');
      expect(card.getByText(/^The built-in logo is in use\./)).toBeTruthy();
      expect(darkFileBox().files).toHaveLength(0);
      expect(card.getByText(/^There is no logo for dark mode, so the logo above is shown in both themes\./)).toBeTruthy();
      // Nothing to remove: held back, with no reason of the role on it.
      for (const remove of [removeLogo(), removeDarkLogo()]) {
        expect(remove.disabled).toBe(true);
        expect(remove.title).toBe('');
      }
      expect(save().disabled).toBe(true);
      expect(reset().disabled).toBe(true);
      expect(card.queryByRole('status')).toBeNull();
      expect(card.queryByRole('alert')).toBeNull();
      expect(api.unanswered).toEqual([]);
    });

    it('previews Sigil Factory as it is, on a light and on a dark surface', async () => {
      await show();

      for (const [theme, accents, surface] of [
        ['Light theme', DEFAULT_ACCENTS.light, '#FFFFFF'],
        ['Dark theme', DEFAULT_ACCENTS.dark, '#1F1F21'],
      ] as const) {
        const shown = sample(theme);
        expect(within(shown).getByText('Sigil')).toBeTruthy();
        expect(within(shown).getByText('Factory')).toBeTruthy();
        expect(within(shown).queryByRole('img')).toBeNull();
        expect(within(shown).getByText('Primary button')).toBeTruthy();
        expect(within(shown).getByText('Selected')).toBeTruthy();
        expect(variable(shown, '--surface')).toBe(surface);
        expect(variable(shown, '--accent')).toBe(accents.accent);
        expect(variable(shown, '--accent-soft')).toBe(accents.accentSoft);
        expect(variable(shown, '--ramp-lo')).toBe(accents.rampLo);
        expect(variable(shown, '--on-accent')).toBe(accents.onAccent);
      }
    });
  });

  describe('with a name, a colour and a logo set', () => {
    it('shows them in the boxes and in the preview, and offers the reset', async () => {
      const { api, card } = await show(acme);

      expect(nameBox().value).toBe('Acme Forge');
      expect(hexBox().value).toBe('#1A73E8');
      expect(colourBox().value).toBe('#1a73e8');
      expect(card.getByText(/^This factory has its own logo\./)).toBeTruthy();
      expect(removeLogo().disabled).toBe(false);
      expect(removeDarkLogo().disabled).toBe(true);
      expect(save().disabled).toBe(true);
      expect(reset().disabled).toBe(false);

      const derived = deriveAccents('#1A73E8');
      for (const [theme, accents] of [
        ['Light theme', derived.light],
        ['Dark theme', derived.dark],
      ] as const) {
        const shown = sample(theme);
        expect(within(shown).getByText('Acme Forge')).toBeTruthy();
        expect(within(shown).getByRole('img', { name: 'Acme Forge logo' }).getAttribute('src')).toBe(LOGO_URL);
        expect(variable(shown, '--accent')).toBe(accents.accent);
        expect(variable(shown, '--on-accent')).toBe(accents.onAccent);
      }
      expect(variable(sample('Light theme'), '--accent')).toBe('#1A73E8');
      expect(variable(sample('Dark theme'), '--accent')).not.toBe('#1A73E8');
      expect(api.unanswered).toEqual([]);
    });
  });

  describe('the preview', () => {
    it('follows what is typed and changes nothing outside itself, and nothing is sent', async () => {
      const { api, user, setBranding } = await show();

      await user.type(nameBox(), 'Acme Forge');
      await user.type(hexBox(), '#0b8043');

      const derived = deriveAccents('#0B8043');
      expect(within(sample('Light theme')).getByText('Acme Forge')).toBeTruthy();
      expect(within(sample('Dark theme')).getByText('Acme Forge')).toBeTruthy();
      expect(variable(sample('Light theme'), '--accent')).toBe('#0B8043');
      expect(variable(sample('Light theme'), '--accent-soft')).toBe(derived.light.accentSoft);
      expect(variable(sample('Dark theme'), '--accent')).toBe(derived.dark.accent);
      expect(colourBox().value).toBe('#0b8043');
      // Only the samples carry the draft: nothing on the page, and nothing in what the header reads.
      expect(document.documentElement.style.getPropertyValue('--brand-accent')).toBe('');
      expect(document.documentElement.style.getPropertyValue('--accent')).toBe('');
      expect(screen.getByRole('region', { name: 'Branding' }).style.getPropertyValue('--accent')).toBe('');
      expect(setBranding).not.toHaveBeenCalled();
      expect(posts(api)).toEqual([]);
      expect(save().disabled).toBe(false);
    });

    it('keeps showing the saved colour while what is typed is not yet a colour', async () => {
      const { user } = await show(acme);

      await replace(user, hexBox(), '#0B80');

      expect(variable(sample('Light theme'), '--accent')).toBe('#1A73E8');
      expect(colourBox().value).toBe('#1a73e8');
    });

    it('takes a colour from the colour control and writes it in the hex box', async () => {
      const { api } = await show();

      fireEvent.change(colourBox(), { target: { value: '#112233' } });

      expect(hexBox().value).toBe('#112233');
      expect(variable(sample('Light theme'), '--accent')).toBe('#112233');
      expect(save().disabled).toBe(false);
      expect(posts(api)).toEqual([]);
    });

    it('shows a chosen logo from the file itself, before anything is sent', async () => {
      const { api, user } = await show(acme);
      const bytes = pngBytes();

      await user.upload(fileBox(), file(bytes, 'logo.png', 'image/png'));

      const expected = `data:image/png;base64,${base64(bytes)}`;
      await waitFor(() => expect(within(sample('Light theme')).getByRole('img', { name: 'Acme Forge logo' }).getAttribute('src')).toBe(expected));
      // With no logo for dark mode, the logo is what the dark theme shows too.
      expect(within(sample('Dark theme')).getByRole('img', { name: 'Acme Forge logo' }).getAttribute('src')).toBe(expected);
      expect(save().disabled).toBe(false);
      expect(posts(api)).toEqual([]);
    });

    it('shows each logo on the background of its own theme', async () => {
      await show(acmeBoth);

      expect(sampleLogo('Light theme')).toBe(LOGO_URL);
      expect(sampleLogo('Dark theme')).toBe(DARK_URL);
      expect(variable(sample('Dark theme'), '--surface')).toBe('#1F1F21');
    });

    it('shows a chosen logo for dark mode in the dark sample alone, before anything is sent', async () => {
      const { api, user } = await show(acme);
      const bytes = pngBytes(60);

      await user.upload(darkFileBox(), file(bytes, 'dark.png', 'image/png'));

      await waitFor(() => expect(sampleLogo('Dark theme')).toBe(`data:image/png;base64,${base64(bytes)}`));
      expect(sampleLogo('Light theme')).toBe(LOGO_URL);
      expect(save().disabled).toBe(false);
      expect(posts(api)).toEqual([]);
    });

    it('keeps the logo for dark mode in the dark sample when a new logo is chosen', async () => {
      const { user } = await show(acmeBoth);
      const bytes = pngBytes(50);

      await user.upload(fileBox(), file(bytes, 'logo.png', 'image/png'));

      await waitFor(() => expect(sampleLogo('Light theme')).toBe(`data:image/png;base64,${base64(bytes)}`));
      expect(sampleLogo('Dark theme')).toBe(DARK_URL);
    });
  });

  describe('the contrast warning', () => {
    it('says which theme a colour is hard to read in, and still lets it be saved', async () => {
      const { api, user, card } = await show(view(), { [SAVE]: settingsWith(view({ accent: '#FFFF00' })) });

      await user.type(hexBox(), '#FFFF00');
      const warning = card.getByRole('status');
      expect(warning.textContent).toBe('In the light theme this colour has a contrast of 1.1:1 against the background, under the 4.5:1 that makes text easy to read. You can still save it.');
      expect(card.queryByRole('alert')).toBeNull();

      await user.click(save());
      await waitFor(() => expect(api.sent(SAVE)).toHaveLength(1));
      expect(api.sent(SAVE)[0]!.body).toEqual({ name: null, accent: '#FFFF00', signature: null });
      // Still said once it is the saved colour.
      await waitFor(() => expect(save().disabled).toBe(true));
      expect(card.getByRole('status').textContent).toContain('In the light theme');
    });

    it('warns about the dark theme alone when only that one is hard to read', async () => {
      const { user, card } = await show();

      await user.type(hexBox(), '#0000FF');

      const warnings = card.getAllByRole('status');
      expect(warnings).toHaveLength(1);
      expect(warnings[0]!.textContent).toMatch(/^In the dark theme this colour has a contrast of \d\.\d:1 against the background/);
    });

    it('says nothing about a colour that reads well in both themes, or about the built-in one', async () => {
      const { user, card } = await show();

      expect(card.queryByRole('status')).toBeNull();
      await user.type(hexBox(), '#800080');
      expect(card.queryByRole('status')).toBeNull();
    });
  });

  describe('saving the name and the colour', () => {
    it('sends both, cleaned, shows what the server stored and tells the rest of the dashboard', async () => {
      const stored = view({ name: 'Acme Forge', accent: '#0B8043' });
      const { api, user, setBranding } = await show(view(), { [SAVE]: settingsWith(stored) });

      await user.type(nameBox(), '  Acme Forge ');
      await user.type(hexBox(), '0b8043');
      await user.click(save());

      await waitFor(() => expect(api.sent(SAVE)).toHaveLength(1));
      expect(api.sent(SAVE)[0]!.body).toEqual({ name: 'Acme Forge', accent: '#0B8043', signature: null });
      await waitFor(() => expect(nameBox().value).toBe('Acme Forge'));
      expect(hexBox().value).toBe('#0B8043');
      expect(setBranding).toHaveBeenCalledWith(stored);
      expect(save().disabled).toBe(true);
      expect(reset().disabled).toBe(false);
      // Only the one request: no logo was chosen.
      expect(posts(api)).toEqual([SAVE]);
      expect(api.unanswered).toEqual([]);
    });

    it('sends null for a box that was emptied, which puts that one back to the default', async () => {
      const { api, user } = await show(acme, { [SAVE]: settingsWith(view({ logo: LOGO_URL })) });

      await user.clear(nameBox());
      await user.clear(hexBox());
      await user.click(save());

      await waitFor(() => expect(api.sent(SAVE)).toHaveLength(1));
      expect(api.sent(SAVE)[0]!.body).toEqual({ name: null, accent: null, signature: null });
      await waitFor(() => expect(within(sample('Light theme')).getByText('Sigil')).toBeTruthy());
    });

    it('does not ask the server for a name that is too long or a colour that is not one, and says why', async () => {
      const { api, user, card } = await show();

      // Set in one step: sixty-one keystrokes would prove nothing more.
      fireEvent.change(nameBox(), { target: { value: 'x'.repeat(61) } });
      await user.click(save());
      expect(card.getByRole('alert').textContent).toBe('The name can be at most 60 characters. Nothing was changed.');

      fireEvent.change(nameBox(), { target: { value: 'Acme' } });
      await user.type(hexBox(), 'purple');
      await user.click(save());
      expect(card.getByRole('alert').textContent).toBe('Give the colour as six hex digits, such as #1A73E8. Nothing was changed.');
      expect(posts(api)).toEqual([]);
    });

    it('shows the reason when the server refuses, and keeps what was typed', async () => {
      const { user, card, setBranding } = await show(view(), { [SAVE]: refuse(400, 'The name can be at most 60 characters.') });

      await user.type(nameBox(), 'Acme Forge');
      await user.click(save());

      expect((await card.findByRole('alert')).textContent).toBe('The name can be at most 60 characters.');
      expect(nameBox().value).toBe('Acme Forge');
      expect(setBranding).not.toHaveBeenCalled();
      await waitFor(() => expect(save().disabled).toBe(false));
    });
  });

  describe('the comment signature', () => {
    const SIGNED = 'Questions to the platform team';

    it('shows a comment as the factory would post it: the name in the footer, and no signature while there is none', async () => {
      await show();

      expect(sampleComment()).toEqual([...SAMPLE_LINES, 'Sigil Factory, plan stage. Prompt 1a2b3c4d5e6f, repo at 0a1b2c3d.']);
    });

    it('shows the stored signature in its box and as the last line of the sample comment, under the footer with the name', async () => {
      const { api } = await show(view({ name: 'Acme Forge', signature: SIGNED }));

      expect(signatureBox().value).toBe(SIGNED);
      expect(sampleComment()).toEqual([...SAMPLE_LINES, 'Acme Forge, plan stage. Prompt 1a2b3c4d5e6f, repo at 0a1b2c3d.', `\u2014 ${SIGNED}`]);
      expect(save().disabled).toBe(true);
      // A signature alone is something to reset.
      expect(reset().disabled).toBe(false);
      expect(api.unanswered).toEqual([]);
    });

    it('follows what is typed in the sample comment only, as plain text, and nothing is sent', async () => {
      const { api, user, setBranding } = await show();

      await user.type(nameBox(), 'Acme Forge');
      // Typed as it is: brackets are keys to the typing helper, so they are set in one step.
      fireEvent.change(signatureBox(), { target: { value: '  _See_ [the wiki](https://example.com) <b>now</b>  ' } });

      expect(sampleComment()).toEqual([...SAMPLE_LINES, 'Acme Forge, plan stage. Prompt 1a2b3c4d5e6f, repo at 0a1b2c3d.', '\u2014 _See_ [the wiki](https://example.com) <b>now</b>']);
      const sampleBox = preview().getByRole('group', { name: 'Sample comment' });
      expect(within(sampleBox).queryByRole('link')).toBeNull();
      expect(sampleBox.querySelector('b')).toBeNull();
      expect(setBranding).not.toHaveBeenCalled();
      expect(posts(api)).toEqual([]);
      expect(save().disabled).toBe(false);
    });

    it('is sent trimmed beside the name and the colour, and the card shows what the server stored', async () => {
      const stored = view({ signature: SIGNED });
      const { api, user, setBranding } = await show(view(), { [SAVE]: settingsWith(stored) });

      await user.type(signatureBox(), `  ${SIGNED} `);
      await user.click(save());

      await waitFor(() => expect(api.sent(SAVE)).toHaveLength(1));
      expect(api.sent(SAVE)[0]!.body).toEqual({ name: null, accent: null, signature: SIGNED });
      await waitFor(() => expect(signatureBox().value).toBe(SIGNED));
      expect(setBranding).toHaveBeenCalledWith(stored);
      expect(save().disabled).toBe(true);
      expect(reset().disabled).toBe(false);
      expect(posts(api)).toEqual([SAVE]);
      expect(api.unanswered).toEqual([]);
    });

    it('is sent as null when its box is emptied, which removes it', async () => {
      const { api, user } = await show(view({ signature: SIGNED }), { [SAVE]: settingsWith(view()) });

      await user.clear(signatureBox());
      await user.click(save());

      await waitFor(() => expect(api.sent(SAVE)).toHaveLength(1));
      expect(api.sent(SAVE)[0]!.body).toEqual({ name: null, accent: null, signature: null });
      await waitFor(() => expect(sampleComment()).toHaveLength(SAMPLE_LINES.length + 1));
    });

    it('is not sent when it is too long, the reason is said, and the sample keeps the stored one', async () => {
      const { api, user, card } = await show(view({ signature: SIGNED }));

      fireEvent.change(signatureBox(), { target: { value: 'x'.repeat(201) } });
      expect(sampleComment().at(-1)).toBe(`\u2014 ${SIGNED}`);
      await user.click(save());

      expect(card.getByRole('alert').textContent).toBe('The signature can be at most 200 characters. Nothing was changed.');
      expect(posts(api)).toEqual([]);
    });

    it('shows the reason when the server refuses it, and keeps what was typed', async () => {
      const { user, card, setBranding } = await show(view(), { [SAVE]: refuse(400, 'The signature can be at most 200 characters.') });

      await user.type(signatureBox(), SIGNED);
      await user.click(save());

      expect((await card.findByRole('alert')).textContent).toBe('The signature can be at most 200 characters.');
      expect(signatureBox().value).toBe(SIGNED);
      expect(setBranding).not.toHaveBeenCalled();
    });

    it('is removed by the reset with everything else', async () => {
      const { api, user, card } = await show(view({ signature: SIGNED }), { [RESET]: settingsWith(view()) });

      await user.click(reset());
      await user.click(card.getByRole('button', { name: 'Reset branding for good' }));

      await waitFor(() => expect(signatureBox().value).toBe(''));
      expect(sampleComment()).toHaveLength(SAMPLE_LINES.length + 1);
      expect(reset().disabled).toBe(true);
      expect(posts(api)).toEqual([RESET]);
    });
  });

  describe('the logo', () => {
    it('is sent as base64 on Save and nothing else is, and the file box is emptied', async () => {
      const stored = view({ logo: LOGO_URL });
      const { api, user, setBranding } = await show(view(), { [LOGO]: settingsWith(stored) });
      const bytes = pngBytes(100);

      await user.upload(fileBox(), file(bytes, 'logo.png', 'image/png'));
      await waitFor(() => expect(save().disabled).toBe(false));
      await user.click(save());

      await waitFor(() => expect(api.sent(LOGO)).toHaveLength(1));
      expect(api.sent(LOGO)[0]!.body).toEqual({ image: base64(bytes) });
      // The preview now shows the logo from the server, and the box holds no file.
      await waitFor(() => expect(within(sample('Light theme')).getByRole('img', { name: 'Sigil Factory logo' }).getAttribute('src')).toBe(LOGO_URL));
      expect(fileBox().files).toHaveLength(0);
      expect(setBranding).toHaveBeenCalledWith(stored);
      expect(posts(api)).toEqual([LOGO]);
      expect(save().disabled).toBe(true);
      expect(api.unanswered).toEqual([]);
    });

    it('goes first when the name changes too, and then the name', async () => {
      const { api, user } = await show(view(), { [LOGO]: settingsWith(view({ logo: LOGO_URL })), [SAVE]: settingsWith(view({ name: 'Acme Forge', logo: LOGO_URL })) });

      await user.type(nameBox(), 'Acme Forge');
      await user.upload(fileBox(), file(pngBytes(), 'logo.png', 'image/png'));
      await waitFor(() => expect(within(sample('Light theme')).getByRole('img', { name: 'Acme Forge logo' })).toBeTruthy());
      await user.click(save());

      await waitFor(() => expect(posts(api)).toEqual([LOGO, SAVE]));
      expect(api.sent(SAVE)[0]!.body).toEqual({ name: 'Acme Forge', accent: null, signature: null });
    });

    it('is refused here by its bytes when it is not an image, whatever it is called, and nothing is sent', async () => {
      const { api, user, card } = await show();

      await user.upload(fileBox(), file('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'logo.png', 'image/png'));

      expect((await card.findByRole('alert')).textContent).toBe(
        'The logo must be a PNG, JPEG or WebP image. This file does not start as one of those does, whatever its name says. SVG is not accepted. Nothing was changed.',
      );
      expect(fileBox().files).toHaveLength(0);
      expect(within(sample('Light theme')).queryByRole('img')).toBeNull();
      expect(save().disabled).toBe(true);
      expect(posts(api)).toEqual([]);
    });

    it('is refused here when it is over 256 KB', async () => {
      const { api, user, card } = await show();

      await user.upload(fileBox(), file(pngBytes(MAX_LOGO_BYTES + 1), 'logo.png', 'image/png'));

      expect((await card.findByRole('alert')).textContent).toBe('The logo is 257 KB. The most a logo can be is 256 KB. Nothing was changed.');
      expect(save().disabled).toBe(true);
      expect(posts(api)).toEqual([]);
    });

    it('shows the reason when the server refuses it, and does not go on to send the name', async () => {
      const { api, user, card } = await show(view(), { [LOGO]: refuse(400, 'The logo must be a PNG, JPEG or WebP image.') });

      await user.type(nameBox(), 'Acme Forge');
      await user.upload(fileBox(), file(pngBytes(), 'logo.png', 'image/png'));
      await waitFor(() => expect(within(sample('Light theme')).getByRole('img', { name: 'Acme Forge logo' })).toBeTruthy());
      await user.click(save());

      expect((await card.findByRole('alert')).textContent).toBe('The logo must be a PNG, JPEG or WebP image.');
      expect(posts(api)).toEqual([LOGO]);
      expect(nameBox().value).toBe('Acme Forge');
    });
  });

  describe('the logo for dark mode', () => {
    it('is sent as base64 on Save to its own address and nothing else is, and its file box is emptied', async () => {
      const stored = view({ darkLogo: DARK_URL });
      const { api, user, card, setBranding } = await show(view(), { [DARK_LOGO]: settingsWith(stored) });
      const bytes = pngBytes(80);

      await user.upload(darkFileBox(), file(bytes, 'dark.png', 'image/png'));
      await waitFor(() => expect(save().disabled).toBe(false));
      await user.click(save());

      await waitFor(() => expect(api.sent(DARK_LOGO)).toHaveLength(1));
      expect(api.sent(DARK_LOGO)[0]!.body).toEqual({ image: base64(bytes) });
      // The dark sample shows the logo from the server; the light one keeps the built-in mark.
      await waitFor(() => expect(sampleLogo('Dark theme', 'Sigil Factory')).toBe(DARK_URL));
      expect(within(sample('Light theme')).queryByRole('img')).toBeNull();
      expect(darkFileBox().files).toHaveLength(0);
      expect(card.getByText(/^This factory has its own logo for dark mode\./)).toBeTruthy();
      expect(removeDarkLogo().disabled).toBe(false);
      expect(setBranding).toHaveBeenCalledWith(stored);
      expect(posts(api)).toEqual([DARK_LOGO]);
      expect(save().disabled).toBe(true);
      expect(api.unanswered).toEqual([]);
    });

    it('replaces the one there was, and the preview shows the new one', async () => {
      const replaced = '/api/branding/dark-logo?v=1111111111111111';
      const { api, user } = await show(acmeBoth, { [DARK_LOGO]: settingsWith(view({ ...acmeBoth, darkLogo: replaced })) });

      await user.upload(darkFileBox(), file(pngBytes(), 'dark.png', 'image/png'));
      await waitFor(() => expect(save().disabled).toBe(false));
      await user.click(save());

      await waitFor(() => expect(sampleLogo('Dark theme')).toBe(replaced));
      expect(sampleLogo('Light theme')).toBe(LOGO_URL);
      expect(posts(api)).toEqual([DARK_LOGO]);
    });

    it('goes after the logo and before the name when all three change', async () => {
      const { api, user } = await show(view(), {
        [LOGO]: settingsWith(view({ logo: LOGO_URL })),
        [DARK_LOGO]: settingsWith(view({ logo: LOGO_URL, darkLogo: DARK_URL })),
        [SAVE]: settingsWith(view({ name: 'Acme Forge', logo: LOGO_URL, darkLogo: DARK_URL })),
      });

      await user.type(nameBox(), 'Acme Forge');
      await user.upload(fileBox(), file(pngBytes(30), 'logo.png', 'image/png'));
      await user.upload(darkFileBox(), file(pngBytes(31), 'dark.png', 'image/png'));
      await waitFor(() => expect(sampleLogo('Dark theme')).toBe(`data:image/png;base64,${base64(pngBytes(31))}`));
      await user.click(save());

      await waitFor(() => expect(posts(api)).toEqual([LOGO, DARK_LOGO, SAVE]));
      expect(api.sent(LOGO)[0]!.body).toEqual({ image: base64(pngBytes(30)) });
      expect(api.sent(DARK_LOGO)[0]!.body).toEqual({ image: base64(pngBytes(31)) });
      await waitFor(() => expect(sampleLogo('Dark theme')).toBe(DARK_URL));
      expect(fileBox().files).toHaveLength(0);
      expect(darkFileBox().files).toHaveLength(0);
    });

    it('is refused here by its bytes when it is not an image, with a reason that names it, and nothing is sent', async () => {
      const { api, user, card } = await show(acme);

      await user.upload(darkFileBox(), file('GIF89a', 'dark.png', 'image/png'));

      expect((await card.findByRole('alert')).textContent).toBe(
        'The logo for dark mode must be a PNG, JPEG or WebP image. This file does not start as one of those does, whatever its name says. SVG is not accepted. Nothing was changed.',
      );
      expect(darkFileBox().files).toHaveLength(0);
      expect(sampleLogo('Dark theme')).toBe(LOGO_URL);
      expect(save().disabled).toBe(true);
      expect(posts(api)).toEqual([]);
    });

    it('is refused here when it is over 256 KB', async () => {
      const { api, user, card } = await show();

      await user.upload(darkFileBox(), file(pngBytes(MAX_LOGO_BYTES + 1), 'dark.png', 'image/png'));

      expect((await card.findByRole('alert')).textContent).toBe('The logo for dark mode is 257 KB. The most a logo can be is 256 KB. Nothing was changed.');
      expect(save().disabled).toBe(true);
      expect(posts(api)).toEqual([]);
    });

    it('shows the reason when the server refuses it, and does not go on to send the name', async () => {
      const { api, user, card } = await show(view(), { [DARK_LOGO]: refuse(400, 'The logo for dark mode must be a PNG, JPEG or WebP image.') });

      await user.type(nameBox(), 'Acme Forge');
      await user.upload(darkFileBox(), file(pngBytes(), 'dark.png', 'image/png'));
      await waitFor(() => expect(sampleLogo('Dark theme')).not.toBeNull());
      await user.click(save());

      expect((await card.findByRole('alert')).textContent).toBe('The logo for dark mode must be a PNG, JPEG or WebP image.');
      expect(posts(api)).toEqual([DARK_LOGO]);
      expect(nameBox().value).toBe('Acme Forge');
      // Still chosen, to try again.
      expect(save().disabled).toBe(false);
    });
  });

  describe('removing a logo', () => {
    it('removes the logo for dark mode at once, and the dark sample shows the logo again', async () => {
      const { api, user, card, setBranding } = await show(acmeBoth, { [REMOVE_DARK_LOGO]: settingsWith(acme) });

      await user.click(removeDarkLogo());

      await waitFor(() => expect(sampleLogo('Dark theme')).toBe(LOGO_URL));
      expect(api.sent(REMOVE_DARK_LOGO)[0]!.body).toEqual({});
      expect(card.getByText(/^There is no logo for dark mode/)).toBeTruthy();
      expect(removeDarkLogo().disabled).toBe(true);
      expect(removeLogo().disabled).toBe(false);
      expect(setBranding).toHaveBeenCalledWith(acme);
      expect(posts(api)).toEqual([REMOVE_DARK_LOGO]);
      expect(api.unanswered).toEqual([]);
    });

    it('removes the logo at once, and leaves the logo for dark mode in the dark sample', async () => {
      const left = view({ ...acmeBoth, logo: null });
      const { api, user, card, setBranding } = await show(acmeBoth, { [REMOVE_LOGO]: settingsWith(left) });

      await user.click(removeLogo());

      await waitFor(() => expect(within(sample('Light theme')).queryByRole('img')).toBeNull());
      expect(sampleLogo('Dark theme')).toBe(DARK_URL);
      expect(card.getByText(/^The built-in logo is in use\./)).toBeTruthy();
      expect(removeLogo().disabled).toBe(true);
      expect(setBranding).toHaveBeenCalledWith(left);
      expect(posts(api)).toEqual([REMOVE_LOGO]);
    });

    it('shows the reason when the server refuses, and leaves the logo as it was', async () => {
      const { user, card, setBranding } = await show(acmeBoth, { [REMOVE_DARK_LOGO]: refuse(404, 'This factory has no logo for dark mode to remove.') });

      await user.click(removeDarkLogo());

      expect((await card.findByRole('alert')).textContent).toBe('This factory has no logo for dark mode to remove.');
      expect(sampleLogo('Dark theme')).toBe(DARK_URL);
      expect(setBranding).not.toHaveBeenCalled();
      await waitFor(() => expect(removeDarkLogo().disabled).toBe(false));
    });
  });

  describe('resetting', () => {
    it('asks first, sends nothing until the answer, and can be called off', async () => {
      const { api, user, card } = await show(acme);

      await user.click(reset());
      const question = within(card.getByRole('group', { name: 'Reset branding' }));
      expect(question.getByText('Put the name, the logos and the colour back to the Sigil Factory defaults, and remove the comment signature? The stored logos are deleted. This cannot be undone.')).toBeTruthy();
      expect(posts(api)).toEqual([]);

      await user.click(question.getByRole('button', { name: 'Cancel resetting branding' }));
      expect(card.queryByRole('group', { name: 'Reset branding' })).toBeNull();
      expect(reset().disabled).toBe(false);
      expect(posts(api)).toEqual([]);
    });

    it('puts everything back to Sigil Factory and tells the rest of the dashboard', async () => {
      const { api, user, card, setBranding } = await show(acmeBoth, { [RESET]: settingsWith(view()) });

      await user.click(reset());
      await user.click(card.getByRole('button', { name: 'Reset branding for good' }));

      await waitFor(() => expect(api.sent(RESET)).toHaveLength(1));
      expect(api.sent(RESET)[0]!.body).toEqual({});
      await waitFor(() => expect(nameBox().value).toBe(''));
      expect(hexBox().value).toBe('');
      expect(card.queryByRole('group', { name: 'Reset branding' })).toBeNull();
      expect(within(sample('Light theme')).getByText('Sigil')).toBeTruthy();
      expect(within(sample('Light theme')).queryByRole('img')).toBeNull();
      expect(within(sample('Dark theme')).queryByRole('img')).toBeNull();
      expect(variable(sample('Light theme'), '--accent')).toBe('#800080');
      expect(card.getByText(/^The built-in logo is in use\./)).toBeTruthy();
      expect(card.getByText(/^There is no logo for dark mode/)).toBeTruthy();
      expect(removeDarkLogo().disabled).toBe(true);
      expect(setBranding).toHaveBeenCalledWith(view());
      expect(reset().disabled).toBe(true);
      expect(posts(api)).toEqual([RESET]);
    });

    it('shows the reason when the server refuses, and leaves everything as it was', async () => {
      const { user, card, setBranding } = await show(acme, { [RESET]: refuse(500, 'The database is busy.') });

      await user.click(reset());
      await user.click(card.getByRole('button', { name: 'Reset branding for good' }));

      expect((await card.findByRole('alert')).textContent).toBe('The database is busy.');
      expect(nameBox().value).toBe('Acme Forge');
      expect(setBranding).not.toHaveBeenCalled();
    });
  });

  describe('by role', () => {
    for (const role of ['viewer', 'operator'] as const) {
      it(`shows a ${role} the branding and its preview, with every control held back and the reason on it`, async () => {
        const { api, card } = await show(acmeBoth, {}, role);

        expect(nameBox().value).toBe('Acme Forge');
        expect(hexBox().value).toBe('#1A73E8');
        expect(within(sample('Light theme')).getByText('Acme Forge')).toBeTruthy();
        // Both logos are shown in the preview, each in its theme.
        expect(sampleLogo('Light theme')).toBe(LOGO_URL);
        expect(sampleLogo('Dark theme')).toBe(DARK_URL);
        for (const control of [nameBox(), colourBox(), hexBox(), fileBox(), darkFileBox(), removeLogo(), removeDarkLogo(), signatureBox(), save(), reset()]) {
          expect(control.disabled, control.getAttribute('aria-label') ?? control.type).toBe(true);
          expect(control.title).toBe(ROLE_REFUSALS.admin);
        }
        expect(card.queryByRole('group', { name: 'Reset branding' })).toBeNull();
        expect(posts(api)).toEqual([]);
      });
    }

    it('holds nothing back from an administrator, and shows no reason on anything', async () => {
      await show(acmeBoth);

      for (const control of [nameBox(), colourBox(), hexBox(), fileBox(), darkFileBox(), removeLogo(), removeDarkLogo(), signatureBox(), reset()]) {
        expect(control.disabled).toBe(false);
        expect(control.title).toBe('');
      }
      // Save waits for a change, not for a role.
      expect(save().title).toBe('');
    });
  });
});
