// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { chosen, options } from './Overrides.testing.js';
import { project, region, settings, show, showProject, showRepo } from './Settings.testing.js';

describe('Settings', () => {
  describe('the settings a project or a repo sets for itself', () => {
    it('shows the settings of a project starting from the factory, each row offering the factory\'s value', async () => {
      await showProject(settings(), {}, 'admin', 'access');

      expect(region('Access').getByText('Whose tags start a job')).toBeTruthy();
      expect(await chosen('Whose tags start a job')).toBe('Same as the factory: 2 people listed');
    });

    it('shows the settings of a repo starting from its project', async () => {
      await showRepo(settings({ projects: [project({ overrides: { allowAnyone: true } })] }), {}, 'admin', 'access');

      expect(await chosen('Whose tags start a job')).toBe('Same as Sandbox: anyone in the organization');
    });

    it('offers the whole factory only values, with nothing above it to be the same as', async () => {
      await show(settings(), {}, 'admin', '#/settings/factory/access');

      expect(await options('Whose tags start a job')).toEqual(['Only the people listed', 'Anyone in the organization']);
      expect(screen.queryByRole('option', { name: /^Same as / })).toBeNull();
    });
  });

  // What the whole factory sets of the settings every level can set (who may start jobs, the spending limits, plans and pull
  // requests, models and which events are sent) is the same rows as a project's and a repo's, at its top level. Their tests
  // are with the rows', in Overrides.*.test.tsx.
});
