// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { ROLE_REFUSALS, type WarmCacheView, type WarmUp, type WarmUpRunView } from '@sigil-factory/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { aboutText, refuse } from '../testing.js';
import { button, post, posts, project, region, repo, sections, settings, showRepo } from './Settings.testing.js';

const CARGO: WarmUp = { commands: ['cargo fetch --locked', 'cargo build --locked --tests'], keyFiles: ['Cargo.lock', 'rust-toolchain.toml'], probe: 'rustc -V', paths: [{ path: 'cargo', mode: 'copy', to: 'home' }, { path: 'target', mode: 'read' }] };
const NONE: WarmUp = { commands: [], keyFiles: [], probe: null, paths: [] };
/** The fixture with the repo's warm-up set as given, and its last run. */
const withWarmUp = (warmUp: WarmUp, lastWarmUp: WarmUpRunView | null = null) => settings({ projects: [project({ repos: [repo({ warmUp, lastWarmUp })] })] });
const RUN: WarmUpRunView = { status: 'succeeded', key: 'd5ba549fe48b', commit: 'c0ffee1234567890', branch: null, queuedAt: 1, startedAt: 2, finishedAt: 3, error: null, outputTail: null, refusedHosts: [] };
const lastRun = () => within(screen.getByRole('region', { name: 'Last warm-up of sandbox-api' }));
const warmUp = () => within(region('Commands').getByRole('group', { name: 'Warm-up' }));
const box = (name: string) => screen.getByLabelText(`${name} for sandbox-api, one per line`);

describe('Settings', () => {
  describe("a repo's warm-up", () => {
    it('shows that a repo has none, and explains what one is behind its info button', async () => {
      await showRepo(settings(), {}, 'admin', 'commands');

      expect(warmUp().getByText('None')).toBeTruthy();
      const about = await aboutText('Warm-up');
      expect(about).toContain('its jobs only read');
      expect(about).toContain('may name $CACHE, $JOB_HOME and $WORKSPACE');
    });

    it('shows each part of a warm-up', async () => {
      await showRepo(withWarmUp(CARGO), {}, 'admin', 'commands');

      expect(warmUp().getByText('cargo fetch --locked cargo build --locked --tests')).toBeTruthy();
      expect(warmUp().getByText('Cargo.lock rust-toolchain.toml')).toBeTruthy();
      expect(warmUp().getByText('rustc -V')).toBeTruthy();
      expect(warmUp().getByText('copy cargo to home read target')).toBeTruthy();
    });

    it('sets the warm-up whole, one entry per line, and counts it as one more thing the repo sets', async () => {
      const { api, user } = await showRepo(settings(), { 'POST /api/settings/repos': withWarmUp(CARGO) }, 'admin', 'commands');

      await user.click(button('Edit: Warm-up for sandbox-api'));
      await user.type(box('Warm-up commands'), 'cargo fetch --locked\n\ncargo build --locked --tests');
      await user.type(box('Key files'), 'Cargo.lock\nrust-toolchain.toml');
      await user.type(screen.getByRole('textbox', { name: 'Probe for sandbox-api' }), ' rustc -V ');
      await user.type(box('Cache paths'), 'copy cargo to home\nread target');
      await user.click(button('Save: Warm-up for sandbox-api'));

      expect(await warmUp().findByText('rustc -V')).toBeTruthy();
      expect(api.sent('POST /api/settings/repos')).toEqual(
        post('/api/settings/repos', {
          project: 'Sandbox',
          repo: 'sandbox-api',
          warmUp: { commands: ['cargo fetch --locked', 'cargo build --locked --tests'], keyFiles: ['Cargo.lock', 'rust-toolchain.toml'], probe: 'rustc -V', paths: ['copy cargo to home', 'read target'], build: [], outputs: [] },
        }),
      );
      expect(sections().getByRole('link', { name: 'Commands', description: '2 set' })).toBeTruthy();
    });

    it('shows a build and its output folders only for a warm-up that builds, and sends them (story 653)', async () => {
      const built: WarmUp = { ...CARGO, paths: [{ path: 'cargo', mode: 'copy', to: 'home' }], build: ['cargo build --locked --tests'], outputs: ['target', 'web/dist'] };
      const { api, user } = await showRepo(withWarmUp(built), { 'POST /api/settings/repos': withWarmUp(built) }, 'admin', 'commands');

      expect(warmUp().getByText('Build commands')).toBeTruthy();
      expect(warmUp().getByText('target web/dist')).toBeTruthy();
      const about = await aboutText('Warm-up');
      expect(about).toContain("A build runs the default branch's build scripts.");

      await user.click(button('Edit: Warm-up for sandbox-api'));
      expect(box('Build commands (optional)')).toHaveProperty('value', 'cargo build --locked --tests');
      await user.clear(box('Build output folders'));
      await user.type(box('Build output folders'), 'target\n\n web/dist ');
      await user.click(button('Save: Warm-up for sandbox-api'));

      await screen.findByRole('button', { name: 'Edit: Warm-up for sandbox-api' });
      expect(api.sent('POST /api/settings/repos')).toEqual(
        post('/api/settings/repos', {
          project: 'Sandbox',
          repo: 'sandbox-api',
          warmUp: { commands: CARGO.commands, keyFiles: CARGO.keyFiles, probe: 'rustc -V', paths: ['copy cargo to home'], build: ['cargo build --locked --tests'], outputs: ['target', 'web/dist'] },
        }),
      );
    });

    it('shows no build for a warm-up that does not build', async () => {
      await showRepo(withWarmUp(CARGO), {}, 'admin', 'commands');

      expect(warmUp().queryByText('Build commands')).toBeNull();
    });

    it('removes it when its commands are emptied, starting from the one stored', async () => {
      const { api, user } = await showRepo(withWarmUp(CARGO), { 'POST /api/settings/repos': withWarmUp(NONE) }, 'admin', 'commands');

      await user.click(button('Edit: Warm-up for sandbox-api'));
      expect(box('Cache paths')).toHaveProperty('value', 'copy cargo to home\nread target');
      expect(screen.getByRole('textbox', { name: 'Probe for sandbox-api' })).toHaveProperty('value', 'rustc -V');
      for (const name of ['Warm-up commands', 'Key files', 'Cache paths']) {
        await user.clear(box(name));
      }
      await user.clear(screen.getByRole('textbox', { name: 'Probe for sandbox-api' }));
      await user.click(button('Save: Warm-up for sandbox-api'));

      await screen.findByRole('button', { name: 'Edit: Warm-up for sandbox-api' });
      expect(api.sent('POST /api/settings/repos')).toEqual(post('/api/settings/repos', { project: 'Sandbox', repo: 'sandbox-api', warmUp: { commands: [], keyFiles: [], probe: null, paths: [], build: [], outputs: [] } }));
      expect(warmUp().getByText('None')).toBeTruthy();
    });

    it('shows the reason when the server refuses it, and keeps the boxes open with what was typed', async () => {
      const said = 'A warm-up needs at least one key file, such as a lockfile: without one its cache would never be refreshed.';
      const { user } = await showRepo(settings(), { 'POST /api/settings/repos': refuse(400, said) }, 'admin', 'commands');

      await user.click(button('Edit: Warm-up for sandbox-api'));
      await user.type(box('Warm-up commands'), 'cargo fetch');
      await user.click(button('Save: Warm-up for sandbox-api'));

      expect((await screen.findByRole('alert')).textContent).toBe(said);
      expect(box('Warm-up commands')).toHaveProperty('value', 'cargo fetch');
    });

    it('sends nothing when editing is cancelled', async () => {
      const { api, user } = await showRepo(withWarmUp(CARGO), {}, 'admin', 'commands');

      await user.click(button('Edit: Warm-up for sandbox-api'));
      await user.type(box('Key files'), '\nCargo.toml');
      await user.click(button('Cancel: Warm-up for sandbox-api'));

      expect(warmUp().getByText('Cargo.lock rust-toolchain.toml')).toBeTruthy();
      expect(posts(api)).toEqual([]);
    });

    it('shows no last run before one is queued', async () => {
      await showRepo(withWarmUp(CARGO), {}, 'admin', 'commands');

      expect(screen.queryByRole('region', { name: 'Last warm-up of sandbox-api' })).toBeNull();
    });

    it('shows the last run that filled the cache, with its key and commit', async () => {
      await showRepo(withWarmUp(CARGO, RUN), {}, 'admin', 'commands');

      expect(lastRun().getByText('Filled the cache')).toBeTruthy();
      expect(lastRun().getByText('d5ba549fe48b')).toBeTruthy();
      expect(lastRun().getByText('c0ffee12')).toBeTruthy();
      expect(lastRun().queryByText(/ of /)).toBeNull();
    });

    it("names the Feature branch a last run filled its run's cache from (bug 708)", async () => {
      await showRepo(withWarmUp(CARGO, { ...RUN, branch: 'feature/418-f4' }), {}, 'viewer', 'commands');

      expect(lastRun().getByText('feature/418-f4')).toBeTruthy();
    });

    it('shows why the last run failed, the hosts the sandbox refused, and what it printed last', async () => {
      const failed: WarmUpRunView = { ...RUN, status: 'failed', error: '`cargo fetch --locked` exited with code 101.', outputTail: 'error: failed to download', refusedHosts: ['index.crates.io'] };
      await showRepo(withWarmUp(CARGO, failed), {}, 'viewer', 'commands');

      expect(lastRun().getByText('Failed: jobs start without a cache for this key')).toBeTruthy();
      expect(lastRun().getByText('`cargo fetch --locked` exited with code 101.')).toBeTruthy();
      expect(lastRun().getByText(/The sandbox refused: index\.crates\.io\./)).toBeTruthy();
      expect(lastRun().getByText('What it printed last')).toBeTruthy();
      expect(lastRun().getByText('error: failed to download')).toBeTruthy();
    });

    it('shows a queued run as waiting for room', async () => {
      await showRepo(withWarmUp(CARGO, { ...RUN, status: 'queued', startedAt: null, finishedAt: null }), {}, 'admin', 'commands');

      expect(lastRun().getByText('Queued: it starts when the factory has room and no job to start')).toBeTruthy();
    });

    it.each(['operator', 'viewer'] as const)('shows an %s the warm-up, and holds back the edit button with the reason', async (role) => {
      await showRepo(withWarmUp(CARGO), {}, role, 'commands');

      expect(warmUp().getByText('rustc -V')).toBeTruthy();
      expect(button('Edit: Warm-up for sandbox-api')).toHaveProperty('disabled', true);
      expect(button('Edit: Warm-up for sandbox-api').getAttribute('title')).toBe(ROLE_REFUSALS.admin);
    });
  });

  describe("a repo's warm caches", () => {
    const CACHES: WarmCacheView[] = [
      { key: 'd5ba549fe48b', branch: null, sizeBytes: 3.2 * 1024 ** 3, filledAt: 3 },
      { key: '0a1b2c3d4e5f', branch: null, sizeBytes: null, filledAt: 2 },
    ];
    const withCaches = (warmCaches: WarmCacheView[]) => settings({ projects: [project({ repos: [repo({ warmUp: CARGO, warmCaches })] })] });
    const caches = () => within(screen.getByRole('region', { name: 'Warm caches of sandbox-api' }));

    it('shows none before a warm-up has filled one', async () => {
      await showRepo(withCaches([]), {}, 'admin', 'commands');

      expect(screen.queryByRole('region', { name: 'Warm caches of sandbox-api' })).toBeNull();
    });

    it('shows each with its size and when it was filled, the newest as the one new jobs are given', async () => {
      await showRepo(withCaches(CACHES), {}, 'viewer', 'commands');

      const [newest, older] = caches().getAllByRole('listitem');
      expect(newest!.textContent).toMatch(/^d5ba549fe48b · 3\.2 GB · filled .+ · given to new jobs$/);
      expect(older!.textContent).toMatch(/^0a1b2c3d4e5f · size not measured · filled /);
    });

    it("shows a Feature branch's cache as its run's, and the default branch's newest as the one new jobs are given (bug 708)", async () => {
      await showRepo(withCaches([{ key: 'fe0000000000', branch: 'feature/418-f4', sizeBytes: 1024 ** 3, filledAt: 4 }, ...CACHES]), {}, 'viewer', 'commands');

      const [feature, newest, older] = caches().getAllByRole('listitem');
      expect(feature!.textContent).toMatch(/^fe0000000000 · 1\.0 GB · filled .+ · from feature\/418-f4, for its Feature run's jobs$/);
      expect(newest!.textContent).toMatch(/ · given to new jobs$/);
      expect(older!.textContent).not.toContain('given to new jobs');
    });

    it('removes them for an operator once asked twice, and shows the repo without them', async () => {
      const { api, user } = await showRepo(withCaches(CACHES), { 'POST /api/warm-caches/remove': withCaches([]) }, 'operator', 'commands');

      await user.click(button('Remove the warm caches of sandbox-api'));
      expect(screen.getByRole('group', { name: 'Remove the warm caches of sandbox-api' }).textContent).toContain('a cache a running job uses goes when the job ends');
      await user.click(button('Remove the warm caches of sandbox-api now'));

      expect(api.sent('POST /api/warm-caches/remove')).toEqual(post('/api/warm-caches/remove', { project: 'Sandbox', repo: 'sandbox-api' }));
      await waitFor(() => expect(screen.queryByRole('region', { name: 'Warm caches of sandbox-api' })).toBeNull());
      // The rest of the repo's warm-up is still shown.
      expect(screen.getByText('rustc -V')).toBeTruthy();
    });

    it('sends nothing when removing is cancelled, and shows why the server refused', async () => {
      const said = 'The factory is not running (no Azure DevOps credential is stored), so it cannot remove the repo\'s warm caches.';
      const { api, user } = await showRepo(withCaches(CACHES), { 'POST /api/warm-caches/remove': refuse(409, said) }, 'operator', 'commands');

      await user.click(button('Remove the warm caches of sandbox-api'));
      await user.click(button('Cancel removing the warm caches of sandbox-api'));
      expect(posts(api)).toEqual([]);

      await user.click(button('Remove the warm caches of sandbox-api'));
      await user.click(button('Remove the warm caches of sandbox-api now'));
      expect(await caches().findByText(said)).toBeTruthy();
      expect(caches().getAllByRole('listitem')).toHaveLength(2);
    });

    it('holds back the button from a viewer with the reason', async () => {
      await showRepo(withCaches(CACHES), {}, 'viewer', 'commands');

      expect(button('Remove the warm caches of sandbox-api')).toHaveProperty('disabled', true);
      expect(button('Remove the warm caches of sandbox-api').getAttribute('title')).toBe(ROLE_REFUSALS.operator);
    });
  });
});
