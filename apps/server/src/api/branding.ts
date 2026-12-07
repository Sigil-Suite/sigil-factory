// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { LOGO_CONTENT_TYPES, LOGO_NAMES, LOGO_ROUTES, LOGO_THEMES, type AuditAction, type BrandingSettingsView, type BrandingView, type LogoTheme, type SettingsView } from '@sigil-factory/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AuditLog } from '../db/audit.js';
import type { SettingsRepository } from '../db/settings.js';
import { bodyOf, brandingChangeDetail, parseBrandingChange, parseLogoUpload } from './validation.js';
import { logoUrl } from './views.js';

/** The deployment's name, accent colour and two logos as anyone may read them. Nothing else is in it. */
export async function brandingView(settings: SettingsRepository): Promise<BrandingView> {
  const [name, accent, logo, darkLogo] = await Promise.all([settings.getBrandName(), settings.getBrandAccent(), settings.getBrandLogoVersion('light'), settings.getBrandLogoVersion('dark')]);
  return { name, accent, logo: logo ? logoUrl('light', logo.version) : null, darkLogo: darkLogo ? logoUrl('dark', darkLogo.version) : null };
}

/** What each logo's changes are recorded under in the audit log. The logo's were there before the logo for dark mode. */
const LOGO_AUDIT_ACTIONS: Record<LogoTheme, AuditAction> = { light: 'settings.branding-logo', dark: 'settings.branding-dark-logo' };

/**
 * The branding as the settings carry it, for someone who is signed in: the public four and
 * the signature under the factory's comments. The public read above never gives the signature.
 */
export async function brandingSettingsView(settings: SettingsRepository): Promise<BrandingSettingsView> {
  const [view, signature] = await Promise.all([brandingView(settings), settings.getBrandSignature()]);
  return { ...view, signature };
}

/** The name, the colour and the signature as they are stored now, for the audit log's "from". */
const storedBrand = async (settings: SettingsRepository) => ({ name: await settings.getBrandName(), accent: await settings.getBrandAccent(), signature: await settings.getBrandSignature() });

/**
 * Routes for a deployment's own name, logos, accent colour and comment signature.
 *
 * The three reads are open to callers who are not signed in, because the sign-in and
 * first-run pages show the branding (`isPublicRead` in the shared role rule). They give
 * the four values and the two images and nothing else: the signature is not among them.
 * The changes are for administrators only, the default for a POST, and each is written to
 * the audit log, in one transaction with the change: what changed, never the image.
 */
export function registerBrandingRoutes(app: FastifyInstance, deps: { settings: SettingsRepository; audit: AuditLog; settingsView: () => Promise<SettingsView> }): void {
  const { settings, audit, settingsView } = deps;

  app.get('/api/branding', (): Promise<BrandingView> => brandingView(settings));

  for (const theme of LOGO_THEMES) {
    /**
     * A logo's bytes. The content type is the one its first bytes gave when it was
     * stored, and the browser is told not to guess another. The address carries the logo's
     * version, so a copy asked for by its current version may be kept for good.
     */
    app.get(LOGO_ROUTES[theme].read, async (request, reply) => {
      const logo = await settings.getBrandLogo(theme);
      if (!logo) {
        return reply.code(404).send({ error: `This factory has no ${LOGO_NAMES[theme]} of its own.` });
      }
      const current = (request.query as { v?: string }).v === logo.version;
      return reply
        .type(LOGO_CONTENT_TYPES[logo.type])
        .header('x-content-type-options', 'nosniff')
        // An image has nothing to load or run; this says so to a browser that opens it as a page.
        .header('content-security-policy', "default-src 'none'")
        .header('cache-control', current ? 'public, max-age=31536000, immutable' : 'no-cache')
        .send(logo.bytes);
    });
  }

  /** Sets the name, the accent colour and the signature. Null for any of them puts it back to the default. */
  app.post('/api/settings/branding', async (request, reply): Promise<SettingsView | FastifyReply> => {
    const parsed = parseBrandingChange(bodyOf(request.body));
    if (!parsed.ok) {
      return reply.code(400).send({ error: parsed.error });
    }
    // The change and its audit entry are written together, or neither is.
    const detail = await settings.transaction(async (changing, tx) => {
      const before = await storedBrand(changing);
      await changing.setBrand(parsed.value);
      // A signature the request did not give is as it was.
      const changed = brandingChangeDetail(before, { ...parsed.value, signature: parsed.value.signature === undefined ? before.signature : parsed.value.signature });
      if (Object.keys(changed).length > 0) {
        await audit.record({ actor: request.user!, action: 'settings.branding', detail: changed }, tx);
      }
      return changed;
    });
    if (Object.keys(detail).length > 0) {
      app.log.info({ user: request.user, ...detail }, 'branding changed from the dashboard');
    }
    return settingsView();
  });

  for (const theme of LOGO_THEMES) {
    /** Stores a logo in place of any there was. */
    app.post(LOGO_ROUTES[theme].store, async (request, reply): Promise<SettingsView | FastifyReply> => {
      const parsed = parseLogoUpload(bodyOf(request.body), theme);
      if (!parsed.ok) {
        return reply.code(400).send({ error: parsed.error });
      }
      const { type, bytes } = parsed.value;
      await settings.transaction(async (changing, tx) => {
        const replaced = (await changing.getBrandLogoVersion(theme)) !== null;
        await changing.setBrandLogo(theme, type, bytes);
        await audit.record({ actor: request.user!, action: LOGO_AUDIT_ACTIONS[theme], detail: { logo: replaced ? 'replaced' : 'added', type, bytes: bytes.length } }, tx);
      });
      app.log.info({ user: request.user, theme, type, bytes: bytes.length }, `${LOGO_NAMES[theme]} stored from the dashboard`);
      return settingsView();
    });

    /** Deletes a logo and nothing else. Without the logo for dark mode the logo is shown in both themes; without the logo, the built-in mark. */
    app.post(LOGO_ROUTES[theme].remove, async (request, reply): Promise<SettingsView | FastifyReply> => {
      const removed = await settings.transaction(async (changing, tx) => {
        const there = await changing.removeBrandLogo(theme);
        if (there) {
          await audit.record({ actor: request.user!, action: LOGO_AUDIT_ACTIONS[theme], detail: { logo: 'removed' } }, tx);
        }
        return there;
      });
      if (!removed) {
        return reply.code(404).send({ error: `This factory has no ${LOGO_NAMES[theme]} to remove.` });
      }
      app.log.info({ user: request.user, theme }, `${LOGO_NAMES[theme]} removed from the dashboard`);
      return settingsView();
    });
  }

  /** Puts the name, the colour and the logos back to the Sigil Factory defaults, clears the signature, and deletes both stored images. */
  app.post('/api/settings/branding/reset', async (request): Promise<SettingsView> => {
    await settings.transaction(async (changing, tx) => {
      const before = await storedBrand(changing);
      await changing.setBrand({ name: null, accent: null, signature: null });
      const removed = await changing.removeBrandLogo('light');
      const removedDark = await changing.removeBrandLogo('dark');
      const detail = { ...brandingChangeDetail(before, { name: null, accent: null, signature: null }), ...(removed ? { logo: 'removed' } : {}), ...(removedDark ? { darkLogo: 'removed' } : {}) };
      await audit.record({ actor: request.user!, action: 'settings.branding-reset', detail }, tx);
    });
    app.log.info({ user: request.user }, 'branding reset from the dashboard');
    return settingsView();
  });
}
