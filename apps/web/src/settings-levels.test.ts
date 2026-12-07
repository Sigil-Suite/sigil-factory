// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ProjectSettingsView, RepoSettingsView } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import { addressFromRoute, FACTORY, GUIDANCE_KEYS, inheritedGuidance, levelFromRoute, levelHref, levelName, NO_VERIFICATION_WARNING, notes, ownSettings, pieceLabel, publishesUnchecked, repoStateText, reposSwitchedOn, SECTIONS, sectionsOf, selectLevel, setCount, stateText, type Level } from './settings-levels.js';

const repo = (name: string, over: Partial<RepoSettingsView> = {}): RepoSettingsView => ({ name, formerNames: [], missingSince: null, enabled: true, verifyCommands: [], setupCommands: [], holdoutCommands: [], holdoutFolder: null, jobEnvironment: [], warmUp: { commands: [], keyFiles: [], probe: null, paths: [] }, lastWarmUp: null, warmCaches: [], guidance: {}, overrides: {}, ...over });
const project = (name: string, repos: RepoSettingsView[], over: Partial<ProjectSettingsView> = {}): ProjectSettingsView => ({ name, formerNames: [], enabled: true, overrides: {}, guidance: {}, repos, ...over });

const docs = repo('Sigil Docs', { enabled: false });
const sandbox = repo('Contoso Web');
const sigil = project('Contoso Labs', [sandbox, docs]);
const projects = [sigil, project('R&D / 100%', [repo('a/b')])];

describe('the address of a level', () => {
  it('names the kind of level, then the project, then the repo', () => {
    expect(levelHref(FACTORY)).toBe('#/settings/factory');
    expect(levelHref({ kind: 'project', project: 'Sandbox' })).toBe('#/settings/project/Sandbox');
    expect(levelHref({ kind: 'repo', project: 'Sandbox', repo: 'sandbox-api' })).toBe('#/settings/repo/Sandbox/sandbox-api');
  });

  it('adds a section after the level, but not the Overview, which is the level\'s own address, and a row after the section', () => {
    expect(levelHref(FACTORY, 'overview')).toBe('#/settings/factory');
    expect(levelHref(FACTORY, 'time-zone')).toBe('#/settings/factory/time-zone');
    expect(levelHref({ kind: 'project', project: 'Sandbox' }, 'spending')).toBe('#/settings/project/Sandbox/spending');
    expect(levelHref({ kind: 'repo', project: 'Sandbox', repo: 'sandbox-api' }, 'plans', 'prOpenAs')).toBe('#/settings/repo/Sandbox/sandbox-api/plans/prOpenAs');
    expect(levelHref(FACTORY, 'overview', 'x')).toBe('#/settings/factory/overview/x');
  });

  it('encodes each name, so a space, a slash or a per cent sign in one does not change what the address means', () => {
    expect(levelHref({ kind: 'project', project: 'Contoso Labs' })).toBe('#/settings/project/Contoso%20Labs');
    expect(levelHref({ kind: 'repo', project: 'R&D / 100%', repo: 'a/b' })).toBe('#/settings/repo/R%26D%20%2F%20100%25/a%2Fb');
  });

  it('is read back to the level, the section and the row it was built from', () => {
    const levels: Level[] = [FACTORY, { kind: 'project', project: 'Contoso Labs' }, { kind: 'repo', project: 'Contoso Labs', repo: 'Sigil Docs' }, { kind: 'repo', project: 'R&D / 100%', repo: 'a/b' }, { kind: 'project', project: 'factory' }];
    for (const level of levels) {
      expect(levelFromRoute(levelHref(level).slice(1))).toEqual(level);
      expect(addressFromRoute(levelHref(level, 'models').slice(1))).toEqual({ level, section: 'models', row: null });
      expect(addressFromRoute(levelHref(level, 'models', 'model-review').slice(1))).toEqual({ level, section: 'models', row: 'model-review' });
    }
  });

  it('names the level in a sentence', () => {
    expect(levelName(FACTORY)).toBe('the whole factory');
    expect(levelName({ kind: 'project', project: 'Contoso Labs' })).toBe('Contoso Labs');
    expect(levelName({ kind: 'repo', project: 'Contoso Labs', repo: 'Sigil Docs' })).toBe('Sigil Docs');
  });
});

describe('the sections of a level', () => {
  it('are the same for every level, with a project\'s repos or a repo\'s commands after the guidance, and the factory\'s own below them', () => {
    expect(sectionsOf('factory')).toEqual({ own: ['overview', 'access', 'guidance', 'models', 'plans', 'safety', 'capacity', 'spending', 'notifications'], factory: ['organization', 'time-zone', 'retention', 'branding'] });
    expect(sectionsOf('project')).toEqual({ own: ['overview', 'access', 'guidance', 'repos', 'models', 'plans', 'safety', 'spending', 'notifications'], factory: [] });
    expect(sectionsOf('repo')).toEqual({ own: ['overview', 'access', 'guidance', 'commands', 'models', 'plans', 'safety', 'spending', 'notifications'], factory: [] });
  });

  it('each have a name', () => {
    expect(SECTIONS.plans).toBe('Plans and pull requests');
    expect(SECTIONS['time-zone']).toBe('Time zone');
  });
});

describe('the level an address names', () => {
  it('is the whole factory for the screen alone and for any other address', () => {
    for (const route of ['/settings', '/settings/', '/settings//', '/', '/credentials', '/jobs/settings/Sandbox']) {
      expect(levelFromRoute(route), route).toEqual(FACTORY);
    }
  });

  it('reads the addresses from before sections: a project for one name and a repo for two, with or without a slash at the end', () => {
    expect(levelFromRoute('/settings/Contoso%20Labs')).toEqual({ kind: 'project', project: 'Contoso Labs' });
    expect(levelFromRoute('/settings/Contoso%20Labs/')).toEqual({ kind: 'project', project: 'Contoso Labs' });
    expect(levelFromRoute('/settings/Contoso%20Labs/Sigil%20Docs')).toEqual({ kind: 'repo', project: 'Contoso Labs', repo: 'Sigil Docs' });
    expect(levelFromRoute('/settings/Contoso%20Labs/Sigil%20Docs/')).toEqual({ kind: 'repo', project: 'Contoso Labs', repo: 'Sigil Docs' });
  });

  it('reads a level, a section and a row as they are written, whether or not they exist', () => {
    expect(addressFromRoute('/settings/factory')).toEqual({ level: FACTORY, section: null, row: null });
    expect(addressFromRoute('/settings/factory/branding/')).toEqual({ level: FACTORY, section: 'branding', row: null });
    expect(addressFromRoute('/settings/project/Contoso%20Labs/nowhere/x')).toEqual({ level: { kind: 'project', project: 'Contoso Labs' }, section: 'nowhere', row: 'x' });
    expect(addressFromRoute('/settings/repo/Contoso%20Labs/Sigil%20Docs')).toEqual({ level: { kind: 'repo', project: 'Contoso Labs', repo: 'Sigil Docs' }, section: null, row: null });
  });

  it('reads a word that would start a new address, without the names after it, as a project of that name', () => {
    expect(levelFromRoute('/settings/project')).toEqual({ kind: 'project', project: 'project' });
    expect(levelFromRoute('/settings/repo/Contoso%20Labs')).toEqual({ kind: 'repo', project: 'repo', repo: 'Contoso Labs' });
  });

  it('is nothing for an address that cannot be read', () => {
    expect(levelFromRoute('/settings/%E0%A4%A')).toBeNull();
    expect(levelFromRoute('/settings/Sandbox/%')).toBeNull();
    expect(levelFromRoute('/settings/Sandbox/sandbox-api/more')).toBeNull();
    expect(levelFromRoute('/settings/factory/models/a/b')).toBeNull();
    expect(levelFromRoute('/settings/repo/P/R/models/a/b')).toBeNull();
  });
});

describe('the level an address selects', () => {
  const fallback = (notFound: string | null) => ({ level: FACTORY, project: null, repo: null, section: 'overview', row: null, notFound });

  it('selects the whole factory\'s Overview, with nothing to say', () => {
    expect(selectLevel('/settings', projects)).toEqual(fallback(null));
    expect(selectLevel('/settings/factory', projects)).toEqual(fallback(null));
  });

  it('selects a project that exists, and a repo of it, at their Overviews', () => {
    expect(selectLevel('/settings/Contoso%20Labs', projects)).toEqual({ level: { kind: 'project', project: 'Contoso Labs' }, project: sigil, repo: null, section: 'overview', row: null, notFound: null });
    expect(selectLevel('/settings/Contoso%20Labs/Sigil%20Docs', projects)).toEqual({ level: { kind: 'repo', project: 'Contoso Labs', repo: 'Sigil Docs' }, project: sigil, repo: docs, section: 'overview', row: null, notFound: null });
    expect(selectLevel('/settings/project/Contoso%20Labs', projects).project).toBe(sigil);
    expect(selectLevel('/settings/R%26D%20%2F%20100%25/a%2Fb', projects).repo?.name).toBe('a/b');
  });

  it('selects a section the level has, and the row the address opens', () => {
    expect(selectLevel('/settings/factory/time-zone', projects)).toEqual({ ...fallback(null), section: 'time-zone' });
    expect(selectLevel('/settings/repo/Contoso%20Labs/Sigil%20Docs/plans/prOpenAs', projects)).toEqual({ level: { kind: 'repo', project: 'Contoso Labs', repo: 'Sigil Docs' }, project: sigil, repo: docs, section: 'plans', row: 'prOpenAs', notFound: null });
  });

  it('shows the level\'s Overview for a section it does not have, and says so', () => {
    expect(selectLevel('/settings/project/Contoso%20Labs/commands', projects)).toEqual({ level: { kind: 'project', project: 'Contoso Labs' }, project: sigil, repo: null, section: 'overview', row: null, notFound: 'There is no section commands for Contoso Labs, so its Overview is shown.' });
    expect(selectLevel('/settings/factory/nowhere/x', projects)).toEqual(fallback('There is no section nowhere for the whole factory, so its Overview is shown.'));
    expect(selectLevel('/settings/repo/Contoso%20Labs/Sigil%20Docs/time-zone', projects).notFound).toBe('There is no section time-zone for Sigil Docs, so its Overview is shown.');
  });

  it('falls back to the whole factory for a project that is not there, and says which', () => {
    expect(selectLevel('/settings/Gone', projects)).toEqual(fallback('The project Gone was not found, so the whole factory is shown.'));
    expect(selectLevel('/settings/project/Gone/models', projects)).toEqual(fallback('The project Gone was not found, so the whole factory is shown.'));
    expect(selectLevel('/settings/Gone/Sigil%20Docs', projects).notFound).toBe('The project Gone was not found, so the whole factory is shown.');
    expect(selectLevel('/settings/Contoso%20Labs', []).level).toEqual(FACTORY);
  });

  it('falls back to the whole factory for a repo that is not in the project, and says which', () => {
    expect(selectLevel('/settings/Contoso%20Labs/a%2Fb', projects)).toEqual(fallback('The repo a/b was not found in Contoso Labs, so the whole factory is shown.'));
  });

  it('falls back to the whole factory for an address that cannot be read', () => {
    expect(selectLevel('/settings/Contoso%20Labs/Sigil%20Docs/more', projects)).toEqual(fallback('This address does not name a project or a repo, so the whole factory is shown.'));
  });
});

describe('what a level sets itself, in words', () => {
  it('counts the pieces of guidance', () => {
    expect(notes({})).toBe('None');
    expect(notes({ all: 'Use npm.' })).toBe('1 note');
    expect(notes({ all: 'Use npm.', plan: 'Keep plans short.' })).toBe('2 notes');
  });

  it('counts the settings, or says they are all the same as the level above', () => {
    expect(ownSettings({}, 'the factory')).toBe('All the same as the factory');
    expect(ownSettings({ planApproval: true }, 'the project')).toBe('1 set here');
    expect(ownSettings({ planApproval: true, models: { review: 'claude-opus-5-5' } }, 'the project')).toBe('2 set here');
  });

  it('adds the settings, the guidance and a repo\'s lists of commands up for the picker', () => {
    expect(setCount({ overrides: {}, guidance: {} })).toBe(0);
    expect(setCount({ overrides: { prReviewer: 'required' }, guidance: { all: 'Use npm.', plan: 'Keep plans short.' } })).toBe(3);
    expect(setCount({ overrides: {}, guidance: {}, setupCommands: ['npm ci'], verifyCommands: [] })).toBe(1);
    expect(setCount({ overrides: {}, guidance: {}, setupCommands: ['npm ci'], verifyCommands: ['npm test', 'npm run lint'] })).toBe(2);
    // The holdout's commands and its folder are one thing each.
    expect(setCount({ overrides: {}, guidance: {}, holdoutCommands: ['pytest'], holdoutFolder: '/srv/holdout/api' })).toBe(2);
    expect(setCount({ overrides: {}, guidance: {}, holdoutCommands: [], holdoutFolder: null })).toBe(0);
    expect(setCount({ overrides: {}, guidance: {}, jobEnvironment: ['CARGO_HOME=/opt/rust/cargo', 'WGPU_BACKEND=vulkan'] })).toBe(1);
    expect(setCount({ overrides: {}, guidance: {}, jobEnvironment: [] })).toBe(0);
    expect(setCount({ overrides: {}, guidance: {}, warmUp: { commands: ['cargo fetch'] } })).toBe(1);
    expect(setCount({ overrides: {}, guidance: {}, warmUp: { commands: [] } })).toBe(0);
  });

  it('says a level is off, or how many things it sets when it is on and sets any', () => {
    expect(stateText({ enabled: true, overrides: {}, guidance: {} })).toBe('');
    expect(stateText({ enabled: false, overrides: {}, guidance: {} })).toBe('off');
    expect(stateText({ enabled: true, overrides: { planTasks: true }, guidance: { review: 'Be strict.' } })).toBe('2 set');
    expect(stateText({ enabled: false, overrides: {}, guidance: { all: 'Use npm.' } })).toBe('off');
  });

  it('says a repo Azure DevOps no longer lists is not there, before anything else, and otherwise what stateText says', () => {
    expect(repoStateText(repo('Gone', { missingSince: 5, enabled: false, overrides: { planTasks: true } }))).toBe('not in Azure DevOps');
    expect(repoStateText(repo('Here', { enabled: false }))).toBe('off');
    expect(repoStateText(repo('Here', { overrides: { planTasks: true } }))).toBe('1 set');
  });

  it('says how many of a project\'s repos are switched on', () => {
    expect(reposSwitchedOn(sigil)).toBe('1 of 2');
    expect(reposSwitchedOn(project('Empty', []))).toBe('0 of 0');
  });

  it('marks a repo that is switched on and has no verification commands, and no other', () => {
    expect(publishesUnchecked({ enabled: true, verifyCommands: [] })).toBe(true);
    expect(publishesUnchecked({ enabled: true, verifyCommands: ['npm test'] })).toBe(false);
    // The factory does not work in a repo that is off, so there is nothing to warn of.
    expect(publishesUnchecked({ enabled: false, verifyCommands: [] })).toBe(false);
    expect(publishesUnchecked({ enabled: false, verifyCommands: ['npm test'] })).toBe(false);
    // Setup commands check nothing.
    expect(publishesUnchecked(repo('Contoso Web', { setupCommands: ['npm ci'] }))).toBe(true);
    expect(NO_VERIFICATION_WARNING).toBe('No verification commands: the factory publishes without checking the result itself.');
  });
});

describe('the pieces of guidance', () => {
  it('are every stage first, then each stage in order, each with a name', () => {
    expect(GUIDANCE_KEYS.map(pieceLabel)).toEqual(['Every stage', 'Triage only', 'Refine only', 'Plan only', 'Implement only', 'Review only', 'Fix build only', 'Address review only', 'Add tests only', 'Release notes only']);
  });
});

describe('guidance from the levels above', () => {
  const factory = { plan: 'A plan names its risks.', all: 'A story needs acceptance criteria.' };
  const ofProject = { review: 'Be strict about tests.' };

  it('is nothing for the whole factory, which has no level above it', () => {
    expect(inheritedGuidance(FACTORY, factory, ofProject)).toEqual([]);
  });

  it('is the factory\'s for a project, every stage first and then each stage in order', () => {
    expect(inheritedGuidance({ kind: 'project', project: 'Contoso Labs' }, factory, ofProject)).toEqual([
      {
        source: 'For every repository',
        href: '#/settings/factory/guidance',
        pieces: [
          { key: 'all', label: 'Every stage', text: 'A story needs acceptance criteria.' },
          { key: 'plan', label: 'Plan only', text: 'A plan names its risks.' },
        ],
      },
    ]);
  });

  it('is the factory\'s and then the project\'s for a repo, each with the address it is edited at', () => {
    expect(inheritedGuidance({ kind: 'repo', project: 'Contoso Labs', repo: 'Sigil Docs' }, factory, ofProject)).toEqual([
      {
        source: 'For every repository',
        href: '#/settings/factory/guidance',
        pieces: [
          { key: 'all', label: 'Every stage', text: 'A story needs acceptance criteria.' },
          { key: 'plan', label: 'Plan only', text: 'A plan names its risks.' },
        ],
      },
      { source: 'For the project Contoso Labs', href: '#/settings/project/Contoso%20Labs/guidance', pieces: [{ key: 'review', label: 'Review only', text: 'Be strict about tests.' }] },
    ]);
  });

  it('leaves out a level that says nothing, and a piece that is only spaces', () => {
    expect(inheritedGuidance({ kind: 'repo', project: 'Contoso Labs', repo: 'Sigil Docs' }, {}, ofProject).map((entry) => entry.source)).toEqual(['For the project Contoso Labs']);
    expect(inheritedGuidance({ kind: 'repo', project: 'Contoso Labs', repo: 'Sigil Docs' }, factory).map((entry) => entry.source)).toEqual(['For every repository']);
    expect(inheritedGuidance({ kind: 'project', project: 'Contoso Labs' }, { all: '  \n ', fix: '  Run the build first.\n' })).toEqual([
      { source: 'For every repository', href: '#/settings/factory/guidance', pieces: [{ key: 'fix', label: 'Fix build only', text: 'Run the build first.' }] },
    ]);
    expect(inheritedGuidance({ kind: 'repo', project: 'Contoso Labs', repo: 'Sigil Docs' }, {}, {})).toEqual([]);
  });

  it('keeps the line breaks of a piece', () => {
    const [entry] = inheritedGuidance({ kind: 'project', project: 'Contoso Labs' }, { all: 'First.\n\nSecond.' });

    expect(entry!.pieces[0]!.text).toBe('First.\n\nSecond.');
  });
});
