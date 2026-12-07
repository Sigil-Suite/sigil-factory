// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { MAX_LOGO_BYTES, ROLE_REFUSALS, type BrandingView, type LogoTheme, type SettingsView } from '@sigil-factory/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { Accounts } from '../auth/accounts.js';
import { CSRF_HEADER } from '../auth/http.js';
import { TEST_PASSWORD_COST } from '../auth/testing.js';
import { totpCode, totpStep } from '../auth/totp.js';
import { generateKey } from '../credentials/crypto.js';
import { CredentialStore } from '../credentials/store.js';
import type { DbHandle } from '../db/client.js';
import { auditLog } from '../db/schema.js';
import { SettingsRepository } from '../db/settings.js';
import { openTestDatabase } from '../db/testing.js';
import { createLogger } from '../logger.js';

const PASSWORD = 'correct horse battery';
const DEFAULTS = { name: null, accent: null, logo: null, darkLogo: null };
/** The branding as the settings give it to someone signed in: the public four and the signature. */
const SETTINGS_DEFAULTS = { ...DEFAULTS, signature: null };
const SIGNED = 'Questions to the platform team';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff, 0xe0];
const WEBP_SIGNATURE = [0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50];
/** Bytes that start as an image of some kind does. The server reads only the start, so the rest can be anything. */
const image = (signature: number[], length = 200, fill = 7) => Buffer.from(Uint8Array.from({ length }, (_, index) => signature[index] ?? fill));
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

describe('branding API', () => {
  let handle: DbHandle;
  let accounts: Accounts;
  let settings: SettingsRepository;
  let app: FastifyInstance;
  let cookies: Record<string, string>;

  const signIn = async (username: string, role: 'admin' | 'operator' | 'viewer') => {
    const { totpSecret } = await accounts.create(username, PASSWORD, role);
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-in',
      payload: { username, password: PASSWORD, code: totpCode(totpSecret, totpStep(Date.now())) },
      headers: { [CSRF_HEADER]: '1' },
    });
    cookies[username] = String(response.headers['set-cookie']).split(';')[0]!;
  };
  /** A request from nobody: no session cookie at all. */
  const anonymous = (url: string) => app.inject({ method: 'GET', url });
  const post = (url: string, payload: object = {}, as = 'ana') => app.inject({ method: 'POST', url, payload, headers: { cookie: cookies[as]!, [CSRF_HEADER]: '1' } });
  const upload = (bytes: Buffer, as = 'ana', theme: LogoTheme = 'light') => post(theme === 'light' ? '/api/settings/branding/logo' : '/api/settings/branding/dark-logo', { image: bytes.toString('base64') }, as);
  const uploadDark = (bytes: Buffer) => upload(bytes, 'ana', 'dark');
  const audited = async (prefix = 'settings.branding') => (await handle.db.select().from(auditLog)).filter((row) => row.action.startsWith(prefix)).map((row) => [row.actor, row.action, row.target, row.detail]);
  const branding = async () => (await anonymous('/api/branding')).json() as BrandingView;

  beforeEach(async () => {
    handle = await openTestDatabase();
    const masterKey = generateKey();
    accounts = new Accounts(handle.db, masterKey, Date.now, TEST_PASSWORD_COST);
    settings = new SettingsRepository(handle.db);
    cookies = {};
    app = buildApp({ db: handle.db, logger: createLogger('silent'), credentials: new CredentialStore(handle.db, masterKey), accounts });
    await signIn('ana', 'admin');
  });

  afterEach(async () => {
    await app.close();
    handle.close();
  });

  describe('reading', () => {
    it('gives the defaults to someone who is not signed in, and nothing else', async () => {
      const response = await anonymous('/api/branding');

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(DEFAULTS);
      expect((await anonymous('/api/branding/logo')).statusCode).toBe(404);
      expect((await anonymous('/api/branding/dark-logo')).statusCode).toBe(404);
    });

    it('gives exactly the name, the colour and the addresses of the two logos once they are set', async () => {
      await settings.setBrand({ name: 'Acme Forge', accent: '#1A73E8' });
      const version = await settings.setBrandLogo('light', 'png', image(PNG_SIGNATURE));
      const darkVersion = await settings.setBrandLogo('dark', 'jpeg', image(JPEG_SIGNATURE));
      // Things a stranger must not learn, in the same store.
      await settings.setOrganizationUrl('https://dev.azure.com/secret-org');
      await settings.allowUser('owner@example.com');

      const response = await anonymous('/api/branding');
      expect(response.json()).toEqual({ name: 'Acme Forge', accent: '#1A73E8', logo: `/api/branding/logo?v=${version}`, darkLogo: `/api/branding/dark-logo?v=${darkVersion}` });
      expect(Object.keys(response.json()).sort()).toEqual(['accent', 'darkLogo', 'logo', 'name']);
      expect(response.body).not.toContain('secret-org');
      expect(response.body).not.toContain('owner@example.com');
    });

    it('opens nothing else to someone who is not signed in', async () => {
      for (const url of ['/api/settings', '/api/branding/', '/api/branding/logo/x', '/api/branding/dark-logo/x', '/api/branding/darklogo', '/api/audit', '/api/credentials']) {
        expect((await anonymous(url)).statusCode, url).toBe(401);
      }
      // Changing the branding needs a session, and the dashboard's header before that.
      expect((await app.inject({ method: 'POST', url: '/api/settings/branding', payload: { name: 'Mallory', accent: null } })).statusCode).toBe(403);
      for (const url of ['/api/settings/branding', '/api/settings/branding/logo', '/api/settings/branding/logo/remove', '/api/settings/branding/dark-logo', '/api/settings/branding/dark-logo/remove', '/api/settings/branding/reset', '/api/branding', '/api/branding/dark-logo']) {
        expect((await app.inject({ method: 'POST', url, payload: { name: 'Mallory', accent: null }, headers: { [CSRF_HEADER]: '1' } })).statusCode, url).toBe(401);
      }
      expect(await branding()).toEqual(DEFAULTS);
    });

    it('reads a stored name or colour that no longer passes the rules as the default', async () => {
      await settings.setBrand({ name: 'x'.repeat(200), accent: 'purple' });

      expect(await branding()).toEqual(DEFAULTS);
    });
  });

  describe('the name and the colour', () => {
    it('are stored cleaned, answered in the settings, and recorded old to new', async () => {
      const set = await post('/api/settings/branding', { name: '  Acme Forge ', accent: '#1a73e8' });
      expect(set.statusCode).toBe(200);
      expect((set.json() as SettingsView).branding).toEqual({ name: 'Acme Forge', accent: '#1A73E8', logo: null, darkLogo: null, signature: null });
      expect(await branding()).toEqual({ name: 'Acme Forge', accent: '#1A73E8', logo: null, darkLogo: null });

      await post('/api/settings/branding', { name: 'Acme Forge', accent: '#0B8043' });
      // Saving the same again is not a change, so nothing is recorded.
      await post('/api/settings/branding', { name: 'Acme Forge', accent: '#0B8043' });
      const cleared = await post('/api/settings/branding', { name: null, accent: '' });
      expect((cleared.json() as SettingsView).branding).toEqual(SETTINGS_DEFAULTS);

      expect(await audited()).toEqual([
        ['ana', 'settings.branding', null, { name: 'from Sigil Factory to Acme Forge', accent: 'from the default to #1A73E8' }],
        ['ana', 'settings.branding', null, { accent: 'from #1A73E8 to #0B8043' }],
        ['ana', 'settings.branding', null, { name: 'from Acme Forge to Sigil Factory', accent: 'from #0B8043 to the default' }],
      ]);
    });

    it('do not ask for the password again', async () => {
      expect((await post('/api/settings/branding', { name: 'Acme Forge', accent: null })).statusCode).toBe(200);
    });

    it('are refused with the reason when they are not a name or a colour, and nothing changes', async () => {
      for (const [body, reason] of [
        [{ name: 'x'.repeat(61), accent: null }, 'The name can be at most 60 characters.'],
        [{ name: 'Acme\nForge', accent: null }, 'The name must be one line of plain text, with no line breaks or control characters.'],
        [{ name: 'Acme', accent: '#12' }, 'Give the colour as six hex digits, such as #1A73E8.'],
        [{ name: 'Acme' }, 'Give the name and the accent colour, each as text or as null for the default.'],
      ] as const) {
        const response = await post('/api/settings/branding', body);
        expect(response.statusCode, reason).toBe(400);
        expect(response.json()).toEqual({ error: reason });
      }
      expect(await branding()).toEqual(DEFAULTS);
      expect(await audited()).toEqual([]);
    });
  });

  describe('the logo', () => {
    it('is stored, served as what its bytes are, and recorded without the image', async () => {
      const png = image(PNG_SIGNATURE, 300);
      const stored = await upload(png);
      expect(stored.statusCode).toBe(200);
      const address = (stored.json() as SettingsView).branding.logo!;
      expect(address).toMatch(/^\/api\/branding\/logo\?v=[0-9a-f]{16}$/);

      // Read with no session, as the sign-in page does.
      const served = await anonymous(address);
      expect(served.statusCode).toBe(200);
      expect(served.headers['content-type']).toBe('image/png');
      expect(served.headers['x-content-type-options']).toBe('nosniff');
      expect(served.headers['content-security-policy']).toBe("default-src 'none'");
      expect(served.headers['cache-control']).toBe('public, max-age=31536000, immutable');
      expect(served.rawPayload.equals(png)).toBe(true);
      // Asked for without its current version, it is served but not to be kept.
      expect((await anonymous('/api/branding/logo')).headers['cache-control']).toBe('no-cache');
      expect((await anonymous('/api/branding/logo?v=0000000000000000')).headers['cache-control']).toBe('no-cache');

      const entries = await audited();
      expect(entries).toEqual([['ana', 'settings.branding-logo', null, { logo: 'added', type: 'png', bytes: 300 }]]);
      expect(JSON.stringify(entries)).not.toContain(png.toString('base64').slice(0, 24));
    });

    it('gets a new address when it is replaced, and the type of the new image', async () => {
      const first = (await upload(image(PNG_SIGNATURE))).json() as SettingsView;
      const second = (await upload(image(JPEG_SIGNATURE))).json() as SettingsView;
      expect(second.branding.logo).not.toBe(first.branding.logo);
      expect((await anonymous(second.branding.logo!)).headers['content-type']).toBe('image/jpeg');

      const third = (await upload(image(WEBP_SIGNATURE))).json() as SettingsView;
      expect((await anonymous(third.branding.logo!)).headers['content-type']).toBe('image/webp');
      // The same image again has the same address.
      expect(((await upload(image(WEBP_SIGNATURE))).json() as SettingsView).branding.logo).toBe(third.branding.logo);

      expect((await audited()).map((entry) => entry[3])).toEqual([
        { logo: 'added', type: 'png', bytes: 200 },
        { logo: 'replaced', type: 'jpeg', bytes: 200 },
        { logo: 'replaced', type: 'webp', bytes: 200 },
        { logo: 'replaced', type: 'webp', bytes: 200 },
      ]);
    });

    it('is typed by its bytes, whatever the request calls it', async () => {
      const response = await post('/api/settings/branding/logo', { image: image(JPEG_SIGNATURE).toString('base64'), type: 'image/svg+xml', name: 'logo.svg', contentType: 'text/html' });

      expect(response.statusCode).toBe(200);
      expect((await anonymous('/api/branding/logo')).headers['content-type']).toBe('image/jpeg');
    });

    it('is refused with the reason when it is not a PNG, JPEG or WebP image', async () => {
      const png = image(PNG_SIGNATURE);
      await upload(png);

      for (const bytes of [SVG, Buffer.from('GIF89a' + 'x'.repeat(50)), Buffer.from('<!doctype html><script>alert(1)</script>'), Buffer.from('%PDF-1.7 ...')]) {
        const response = await upload(bytes);
        expect(response.statusCode).toBe(400);
        expect(response.json()).toEqual({ error: 'The logo must be a PNG, JPEG or WebP image. This file does not start as one of those does, whatever its name says. SVG is not accepted.' });
      }
      // The logo there was is still there.
      expect((await anonymous('/api/branding/logo')).rawPayload.equals(png)).toBe(true);
      expect(await audited()).toHaveLength(1);
    });

    it('is refused with the reason when it is over 256 KB, and accepted at exactly that', async () => {
      const tooBig = await upload(image(PNG_SIGNATURE, MAX_LOGO_BYTES + 1));
      expect(tooBig.statusCode).toBe(400);
      expect(tooBig.json()).toEqual({ error: 'The logo is 257 KB. The most a logo can be is 256 KB.' });
      expect((await branding()).logo).toBeNull();

      const largest = image(PNG_SIGNATURE, MAX_LOGO_BYTES);
      expect((await upload(largest)).statusCode).toBe(200);
      expect((await anonymous('/api/branding/logo')).rawPayload.equals(largest)).toBe(true);
    });

    it('is refused when the request carries no image', async () => {
      for (const body of [{}, { image: 'not base64!' }, { image: '' }]) {
        expect((await post('/api/settings/branding/logo', body)).statusCode, JSON.stringify(body)).toBe(400);
      }
      expect((await branding()).logo).toBeNull();
    });

    it('is removed on its own, leaving the logo for dark mode, and the removal is recorded', async () => {
      await upload(image(PNG_SIGNATURE));
      const dark = ((await uploadDark(image(JPEG_SIGNATURE))).json() as SettingsView).branding.darkLogo;

      const removed = await post('/api/settings/branding/logo/remove');
      expect(removed.statusCode).toBe(200);
      expect((removed.json() as SettingsView).branding).toEqual({ ...SETTINGS_DEFAULTS, darkLogo: dark });
      expect((await anonymous('/api/branding/logo')).statusCode).toBe(404);
      expect((await anonymous(dark!)).statusCode).toBe(200);
      expect((await audited('settings.branding-logo')).map((entry) => entry[3])).toEqual([{ logo: 'added', type: 'png', bytes: 200 }, { logo: 'removed' }]);
    });

    it('is not removed when there is none, which says so and records nothing', async () => {
      const response = await post('/api/settings/branding/logo/remove');

      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ error: 'This factory has no logo to remove.' });
      expect(await audited()).toEqual([]);
    });
  });

  describe('the logo for dark mode', () => {
    it('is stored at an address of its own, served as what its bytes are with the same headers, and recorded without the image', async () => {
      const jpeg = image(JPEG_SIGNATURE, 300);
      const stored = await uploadDark(jpeg);
      expect(stored.statusCode).toBe(200);
      const address = (stored.json() as SettingsView).branding.darkLogo!;
      expect(address).toMatch(/^\/api\/branding\/dark-logo\?v=[0-9a-f]{16}$/);
      // The logo is not touched: the logo for dark mode is an addition, not a replacement.
      expect((stored.json() as SettingsView).branding.logo).toBeNull();

      const served = await anonymous(address);
      expect(served.statusCode).toBe(200);
      expect(served.headers['content-type']).toBe('image/jpeg');
      expect(served.headers['x-content-type-options']).toBe('nosniff');
      expect(served.headers['content-security-policy']).toBe("default-src 'none'");
      expect(served.headers['cache-control']).toBe('public, max-age=31536000, immutable');
      expect(served.rawPayload.equals(jpeg)).toBe(true);
      expect((await anonymous('/api/branding/dark-logo')).headers['cache-control']).toBe('no-cache');
      expect((await anonymous('/api/branding/logo')).statusCode).toBe(404);

      const entries = await audited('settings.branding-dark-logo');
      expect(entries).toEqual([['ana', 'settings.branding-dark-logo', null, { logo: 'added', type: 'jpeg', bytes: 300 }]]);
      expect(JSON.stringify(entries)).not.toContain(jpeg.toString('base64').slice(0, 24));
    });

    it('has a version of its own, apart from the logo, which changes when it is replaced', async () => {
      const logo = ((await upload(image(PNG_SIGNATURE))).json() as SettingsView).branding.logo;
      // The same image as both: each still has its own address.
      const first = ((await uploadDark(image(PNG_SIGNATURE))).json() as SettingsView).branding;
      expect(first.logo).toBe(logo);
      expect(first.darkLogo).toBe(logo!.replace('/logo?', '/dark-logo?'));

      const second = ((await uploadDark(image(WEBP_SIGNATURE))).json() as SettingsView).branding;
      expect(second.darkLogo).not.toBe(first.darkLogo);
      expect(second.logo).toBe(logo);
      expect((await anonymous(second.darkLogo!)).headers['content-type']).toBe('image/webp');
      expect((await anonymous(logo!)).headers['content-type']).toBe('image/png');

      expect((await audited('settings.branding-dark-logo')).map((entry) => entry[3])).toEqual([
        { logo: 'added', type: 'png', bytes: 200 },
        { logo: 'replaced', type: 'webp', bytes: 200 },
      ]);
    });

    it('is refused with a reason that names it when it is not a PNG, JPEG or WebP image or is over 256 KB', async () => {
      for (const [bytes, reason] of [
        [SVG, 'The logo for dark mode must be a PNG, JPEG or WebP image. This file does not start as one of those does, whatever its name says. SVG is not accepted.'],
        [image(PNG_SIGNATURE, MAX_LOGO_BYTES + 1), 'The logo for dark mode is 257 KB. The most a logo can be is 256 KB.'],
      ] as const) {
        const response = await uploadDark(bytes);
        expect(response.statusCode, reason).toBe(400);
        expect(response.json()).toEqual({ error: reason });
      }
      expect((await post('/api/settings/branding/dark-logo', {})).json()).toEqual({ error: 'Give the logo for dark mode as base64 under "image".' });
      expect((await uploadDark(image(PNG_SIGNATURE, MAX_LOGO_BYTES))).statusCode).toBe(200);
      expect(await audited('settings.branding-dark-logo')).toHaveLength(1);
    });

    it('is removed on its own, leaving the logo, and the removal is recorded', async () => {
      const logo = ((await upload(image(PNG_SIGNATURE))).json() as SettingsView).branding.logo;
      await uploadDark(image(JPEG_SIGNATURE));

      const removed = await post('/api/settings/branding/dark-logo/remove');
      expect(removed.statusCode).toBe(200);
      expect((removed.json() as SettingsView).branding).toEqual({ ...SETTINGS_DEFAULTS, logo });
      expect(await branding()).toEqual({ ...DEFAULTS, logo });
      expect((await anonymous('/api/branding/dark-logo')).statusCode).toBe(404);
      expect((await anonymous(logo!)).statusCode).toBe(200);
      expect((await audited('settings.branding-dark-logo')).map((entry) => entry[3])).toEqual([{ logo: 'added', type: 'jpeg', bytes: 200 }, { logo: 'removed' }]);

      const again = await post('/api/settings/branding/dark-logo/remove');
      expect(again.statusCode).toBe(404);
      expect(again.json()).toEqual({ error: 'This factory has no logo for dark mode to remove.' });
      expect(await audited('settings.branding-dark-logo')).toHaveLength(2);
    });

    it('does not ask for the password again, as the logo does not', async () => {
      // No password was given in this test: an administrator's session is enough.
      expect((await uploadDark(image(PNG_SIGNATURE))).statusCode).toBe(200);
      expect((await post('/api/settings/branding/dark-logo/remove')).statusCode).toBe(200);
      expect((await upload(image(PNG_SIGNATURE))).statusCode).toBe(200);
      expect((await post('/api/settings/branding/logo/remove')).statusCode).toBe(200);
    });
  });

  describe('the signature', () => {
    const settingsAs = async (who: string) => ((await app.inject({ method: 'GET', url: '/api/settings', headers: { cookie: cookies[who]! } })).json() as SettingsView).branding;

    it('is stored cleaned beside the name and the colour, answered in the settings, and recorded old to new', async () => {
      const set = await post('/api/settings/branding', { name: 'Acme Forge', accent: null, signature: `  ${SIGNED} ` });
      expect(set.statusCode).toBe(200);
      expect((set.json() as SettingsView).branding).toEqual({ name: 'Acme Forge', accent: null, logo: null, darkLogo: null, signature: SIGNED });
      expect(await settings.getBrandSignature()).toBe(SIGNED);

      await post('/api/settings/branding', { name: 'Acme Forge', accent: null, signature: 'Another line' });
      // Saving the same again is not a change, so nothing is recorded.
      await post('/api/settings/branding', { name: 'Acme Forge', accent: null, signature: 'Another line' });
      const cleared = await post('/api/settings/branding', { name: 'Acme Forge', accent: null, signature: null });
      expect((cleared.json() as SettingsView).branding.signature).toBeNull();
      expect(await settings.getBrandSignature()).toBeNull();

      expect(await audited()).toEqual([
        ['ana', 'settings.branding', null, { name: 'from Sigil Factory to Acme Forge', signature: `from none to ${SIGNED}` }],
        ['ana', 'settings.branding', null, { signature: `from ${SIGNED} to Another line` }],
        ['ana', 'settings.branding', null, { signature: 'from Another line to none' }],
      ]);
    });

    it('is never in what someone who is not signed in may read, which stays the name, the colour and the logo', async () => {
      await post('/api/settings/branding', { name: 'Acme Forge', accent: '#1A73E8', signature: SIGNED });

      const response = await anonymous('/api/branding');
      expect(response.json()).toEqual({ name: 'Acme Forge', accent: '#1A73E8', logo: null, darkLogo: null });
      expect(Object.keys(response.json()).sort()).toEqual(['accent', 'darkLogo', 'logo', 'name']);
      expect(response.body).not.toContain('signature');
      expect(response.body).not.toContain(SIGNED);
    });

    it('is shown to a viewer and an operator in the settings', async () => {
      await signIn('vera', 'viewer');
      await signIn('otto', 'operator');
      await post('/api/settings/branding', { name: null, accent: null, signature: SIGNED });

      expect(await settingsAs('vera')).toEqual({ ...DEFAULTS, signature: SIGNED });
      expect(await settingsAs('otto')).toEqual({ ...DEFAULTS, signature: SIGNED });
    });

    it('stays as it is when a request gives only the name and the colour', async () => {
      await post('/api/settings/branding', { name: null, accent: null, signature: SIGNED });

      const renamed = await post('/api/settings/branding', { name: 'Acme Forge', accent: null });
      expect((renamed.json() as SettingsView).branding).toEqual({ name: 'Acme Forge', accent: null, logo: null, darkLogo: null, signature: SIGNED });
      expect((await audited()).at(-1)).toEqual(['ana', 'settings.branding', null, { name: 'from Sigil Factory to Acme Forge' }]);
    });

    it('is kept as typed, markup and all: it is made plain where it is written into a comment', async () => {
      const typed = '[x](https://evil.example) <script>alert(1)</script> _y_ & [//]: # (sigil-factory)';

      const set = await post('/api/settings/branding', { name: null, accent: null, signature: typed });
      expect((set.json() as SettingsView).branding.signature).toBe(typed);
    });

    it('is refused with the reason when it is not one line of at most 200 characters, and nothing changes', async () => {
      await post('/api/settings/branding', { name: 'Acme Forge', accent: null, signature: SIGNED });
      for (const [signature, reason] of [
        ['x'.repeat(201), 'The signature can be at most 200 characters.'],
        ['one\ntwo', 'The signature must be one line of plain text, with no line breaks or control characters.'],
        [7, 'Give the signature as text, or as null for none.'],
      ] as const) {
        // The name in the same request is not stored either.
        const response = await post('/api/settings/branding', { name: 'Mallory', accent: null, signature });
        expect(response.statusCode, reason).toBe(400);
        expect(response.json()).toEqual({ error: reason });
      }
      expect(await settingsAs('ana')).toEqual({ name: 'Acme Forge', accent: null, logo: null, darkLogo: null, signature: SIGNED });
      expect(await audited()).toHaveLength(1);
    });

    it('reads as none when what is stored no longer passes the rules', async () => {
      await settings.setBrand({ name: null, accent: null, signature: 'x'.repeat(500) });

      expect(await settings.getBrandSignature()).toBeNull();
      expect((await settingsAs('ana')).signature).toBeNull();
    });

    it('is removed by a reset, which records what went', async () => {
      await post('/api/settings/branding', { name: 'Acme Forge', accent: null, signature: SIGNED });

      const reset = await post('/api/settings/branding/reset');
      expect((reset.json() as SettingsView).branding).toEqual(SETTINGS_DEFAULTS);
      expect(await settings.getBrandSignature()).toBeNull();
      expect((await audited('settings.branding-reset')).map((entry) => entry[3])).toEqual([{ name: 'from Acme Forge to Sigil Factory', signature: `from ${SIGNED} to none` }]);
    });
  });

  describe('resetting', () => {
    it('puts everything back to the defaults, deletes the image and records what went', async () => {
      await post('/api/settings/branding', { name: 'Acme Forge', accent: '#1A73E8' });
      await upload(image(PNG_SIGNATURE));

      const reset = await post('/api/settings/branding/reset');
      expect(reset.statusCode).toBe(200);
      expect((reset.json() as SettingsView).branding).toEqual(SETTINGS_DEFAULTS);
      expect(await branding()).toEqual(DEFAULTS);
      expect((await anonymous('/api/branding/logo')).statusCode).toBe(404);
      expect(await settings.getBrandLogo('light')).toBeNull();

      expect((await audited('settings.branding-reset')).map((entry) => entry[3])).toEqual([{ name: 'from Acme Forge to Sigil Factory', accent: 'from #1A73E8 to the default', logo: 'removed' }]);
    });

    it('deletes the logo for dark mode too, and says so', async () => {
      await upload(image(PNG_SIGNATURE));
      await uploadDark(image(JPEG_SIGNATURE));

      const reset = await post('/api/settings/branding/reset');
      expect((reset.json() as SettingsView).branding).toEqual(SETTINGS_DEFAULTS);
      expect((await anonymous('/api/branding/dark-logo')).statusCode).toBe(404);
      expect(await settings.getBrandLogo('dark')).toBeNull();
      expect((await audited('settings.branding-reset')).map((entry) => entry[3])).toEqual([{ logo: 'removed', darkLogo: 'removed' }]);
    });

    it('says only that it happened when there was nothing to put back', async () => {
      expect((await post('/api/settings/branding/reset')).statusCode).toBe(200);

      expect(await audited('settings.branding-reset')).toEqual([['ana', 'settings.branding-reset', null, {}]]);
    });
  });

  describe('by role', () => {
    it('lets a viewer and an operator see the branding and change none of it', async () => {
      await signIn('vera', 'viewer');
      await signIn('otto', 'operator');
      await post('/api/settings/branding', { name: 'Acme Forge', accent: '#1A73E8' });
      await upload(image(PNG_SIGNATURE));
      await uploadDark(image(WEBP_SIGNATURE));
      const before = await branding();

      for (const who of ['vera', 'otto']) {
        const seen = await app.inject({ method: 'GET', url: '/api/settings', headers: { cookie: cookies[who]! } });
        expect((seen.json() as SettingsView).branding).toEqual({ ...before, signature: null });

        for (const [url, body] of [
          ['/api/settings/branding', { name: 'Mallory', accent: null }],
          ['/api/settings/branding/logo', { image: image(JPEG_SIGNATURE).toString('base64') }],
          ['/api/settings/branding/dark-logo', { image: image(JPEG_SIGNATURE).toString('base64') }],
          ['/api/settings/branding/logo/remove', {}],
          ['/api/settings/branding/dark-logo/remove', {}],
          ['/api/settings/branding/reset', {}],
        ] as const) {
          const refused = await post(url, body, who);
          expect(refused.statusCode, `${who} ${url}`).toBe(403);
          expect(refused.json()).toEqual({ error: ROLE_REFUSALS.admin });
        }
      }
      expect(await branding()).toEqual(before);
      // Each refusal is on record.
      expect((await audited('access.refused')).map((entry) => `${String(entry[0])} ${String(entry[2])}`)).toEqual([
        'vera POST /api/settings/branding',
        'vera POST /api/settings/branding/logo',
        'vera POST /api/settings/branding/dark-logo',
        'vera POST /api/settings/branding/logo/remove',
        'vera POST /api/settings/branding/dark-logo/remove',
        'vera POST /api/settings/branding/reset',
        'otto POST /api/settings/branding',
        'otto POST /api/settings/branding/logo',
        'otto POST /api/settings/branding/dark-logo',
        'otto POST /api/settings/branding/logo/remove',
        'otto POST /api/settings/branding/dark-logo/remove',
        'otto POST /api/settings/branding/reset',
      ]);
    });
  });

  describe('two-factor enrolment', () => {
    it('lists a new account under the deployment\'s name, and under Sigil Factory while there is none', async () => {
      expect((await accounts.create('before', PASSWORD)).otpauthUrl).toContain('otpauth://totp/Sigil%20Factory%3Abefore?');

      await post('/api/settings/branding', { name: 'Acme Forge', accent: null });
      const enrolled = await accounts.create('after', PASSWORD);
      expect(enrolled.otpauthUrl).toContain('otpauth://totp/Acme%20Forge%3Aafter?');
      expect(enrolled.otpauthUrl).toContain('&issuer=Acme%20Forge&');

      // The same through the Users screen's route, which asks for the password again.
      await post('/api/auth/confirm', { password: PASSWORD });
      const added = await post('/api/users', { username: 'cleo', password: PASSWORD, role: 'viewer' });
      expect(added.statusCode).toBe(200);
      expect((added.json() as { otpauthUrl: string }).otpauthUrl).toContain('issuer=Acme%20Forge');
    });
  });
});
