// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { auditRecord, builtInDefaults, exampleValues, INHERIT, simpleSettings, type ScopeValues, type SimpleSetting } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import {
  asksPassword,
  FACTORY_TARGET,
  factoryChangeRecords,
  factoryInheritProblem,
  factoryOnlyProblem,
  listed,
  needsPassword,
  noRepoProblem,
  parseFactoryPatch,
  parseOverridesPatch,
  parseSettingsChange,
  simpleValueProblem,
  type SettingsChange,
} from './scoped-settings.js';
import type { Parsed } from './validation.js';

const value = <T>(parsed: Parsed<T>): T => {
  if (!parsed.ok) {
    throw new Error(`refused: ${parsed.error}`);
  }
  return parsed.value;
};
const error = <T>(parsed: Parsed<T>): string => {
  if (parsed.ok) {
    throw new Error('accepted');
  }
  return parsed.error;
};
const factory = (patch: SettingsChange['patch']): SettingsChange => ({ level: null, patch, target: FACTORY_TARGET }) as SettingsChange;
const project = (patch: SettingsChange['patch']): SettingsChange => ({ level: { project: 'P', repo: null }, patch, target: 'P' });
const values = (over: Partial<ScopeValues> = {}): ScopeValues => ({ ...builtInDefaults(), ...over });

describe('the level a change is for', () => {
  it('is the whole factory when no project is named, which takes values only', () => {
    expect(value(parseSettingsChange({ overrides: { prOpenAs: 'ready', maxCostPerJobUsd: null } }))).toEqual({ level: null, patch: { prOpenAs: 'ready', maxCostPerJobUsd: null }, target: 'the whole factory' });
    expect(value(parseSettingsChange({ project: null, overrides: { planTasks: true } }))).toMatchObject({ level: null });
    expect(error(parseSettingsChange({ overrides: { prOpenAs: 'inherit' } }))).toBe('The whole factory is the top level, so there is nothing to inherit: give prOpenAs a value.');
    expect(error(parseSettingsChange({ overrides: { prOpenAs: 'published' } }))).toBe('prOpenAs must be draft or ready.');
    expect(error(parseSettingsChange({}))).toBe('Give the settings to change as an object.');
  });

  it('is a project, or a repo in it, when one is named, which takes "inherit" too', () => {
    expect(value(parseSettingsChange({ project: ' P ', overrides: { prReviewer: 'off' } }))).toEqual({ level: { project: 'P', repo: null }, patch: { prReviewer: 'off' }, target: 'P' });
    expect(value(parseSettingsChange({ project: 'P', repo: ' R ', overrides: { prOpenAs: 'inherit' } }))).toEqual({ level: { project: 'P', repo: 'R' }, patch: { prOpenAs: 'inherit' }, target: 'P/R' });
    expect(error(parseSettingsChange({ project: 'P', overrides: { prOpenAs: 'published' } }))).toBe('prOpenAs must be draft, ready or "inherit".');
    expect(error(parseSettingsChange({ project: 'P' }))).toBe('Give the overrides to change as an object.');
  });

  it('refuses a repo with no project, and a project or a repo that is named but empty', () => {
    expect(error(parseSettingsChange({ repo: 'R', overrides: { planTasks: true } }))).toBe('Give the project the repo is in, or leave both out to change the whole factory.');
    for (const body of [{ project: '', overrides: { planTasks: true } }, { project: '  ', overrides: { planTasks: true } }, { project: 5, overrides: { planTasks: true } }, { project: 'P', repo: ' ', overrides: { planTasks: true } }]) {
      expect(error(parseSettingsChange(body)), JSON.stringify(body)).toBe('Give the project, and the repo when the overrides are for one repo, or leave both out to change the whole factory.');
    }
  });
});

describe('the password', () => {
  it('is asked for at the whole factory exactly where the per-setting routes asked for it', () => {
    const asks = [{ allowAnyone: true }, { allowedUsers: [] }, { allowedUsers: ['a@example.com'] }, { planApproval: false }, { planTasks: true }, { autoReview: true }, { autoAddress: true }, { prOpenAs: 'ready' as const, autoAddress: true }];
    const doesNot = [{ allowAnyone: false }, { planApproval: true }, { planTasks: false }, { autoReview: false }, { autoAddress: false }, { maxCostPerJobUsd: 5 }, { dailyCostCapUsd: null }, { prReviewer: 'required' as const }, { prOpenAs: 'ready' as const }, { models: { plan: null } }, { notifyEvents: { 'job-failed': false } }];
    for (const patch of asks) {
      expect(needsPassword(factory(patch)), JSON.stringify(patch)).toBe(true);
    }
    for (const patch of doesNot) {
      expect(needsPassword(factory(patch)), JSON.stringify(patch)).toBe(false);
    }
  });

  it('is asked for at a project or a repo for any change to who may start jobs, plan approval, child tasks and the automatic jobs, either way', () => {
    for (const patch of [{ allowAnyone: 'inherit' as const }, { allowedUsers: [] }, { planApproval: true }, { planTasks: false }, { autoReview: 'inherit' as const }, { autoAddress: false }]) {
      expect(needsPassword(project(patch)), JSON.stringify(patch)).toBe(true);
    }
    for (const patch of [{ prOpenAs: 'ready' as const }, { maxCostPerJobUsd: null }, { models: { plan: 'inherit' as const } }, { notifyEvents: { 'job-failed': false } }]) {
      expect(needsPassword(project(patch)), JSON.stringify(patch)).toBe(false);
    }
  });
});

describe('what the audit log is told of a change to the whole factory', () => {
  it('records each setting under the action name, target and detail it has always had', () => {
    const records = factoryChangeRecords(
      {
        allowAnyone: true,
        maxCostPerJobUsd: 5,
        dailyCostCapUsd: null,
        planApproval: false,
        prReviewer: 'required',
        prOpenAs: 'draft',
        planTasks: true,
        autoReview: false,
        autoAddress: true,
        models: { review: 'claude-sonnet-5-5', plan: null },
        notifyEvents: { 'job-cancelled': true },
      },
      values(),
    );

    expect(records.map(({ action, target, detail }) => ({ action, target, detail }))).toEqual([
      { action: 'settings.allow-anyone', target: 'anyone may start jobs on', detail: { allowed: true } },
      { action: 'settings.limits', target: 'limits', detail: { maxCostPerJobUsd: 5, dailyCostCapUsd: null } },
      { action: 'settings.plan-approval', target: 'plan approval off', detail: { required: false } },
      { action: 'settings.plan-tasks', target: 'plan tasks on', detail: { enabled: true } },
      { action: 'settings.pr-reviewer', target: 'pull request reviewer required', detail: { mode: 'required' } },
      { action: 'settings.pr-open-as', target: 'pull requests opened as drafts', detail: { mode: 'draft' } },
      { action: 'settings.auto-review', target: 'automatic review off', detail: { enabled: false } },
      { action: 'settings.auto-address', target: 'automatic address on', detail: { enabled: true } },
      { action: 'settings.model', target: 'review', detail: { model: 'claude-sonnet-5-5' } },
      { action: 'settings.model', target: 'plan', detail: { model: 'default' } },
      { action: 'notifications.event', target: 'job-cancelled', detail: { enabled: true } },
    ]);
    expect(records.map((record) => record.said)).toEqual([
      'anyone may start jobs on',
      'limits',
      'plan approval off',
      'plan tasks on',
      'pull request reviewer required',
      'pull requests opened as drafts',
      'automatic review off',
      'automatic address on',
      'model for review',
      'model for plan',
      'notification event job-cancelled on',
    ]);
  });

  it('records the other words for the opposite choices', () => {
    const records = factoryChangeRecords({ allowAnyone: false, planApproval: true, prOpenAs: 'ready', planTasks: false, autoReview: true, autoAddress: false, notifyEvents: { 'job-failed': false } }, values());

    expect(records.map((record) => record.target)).toEqual(['anyone may start jobs off', 'plan approval on', 'plan tasks off', 'pull requests opened ready for review', 'automatic review on', 'automatic address off', 'job-failed']);
    expect(records.at(-1)).toMatchObject({ said: 'notification event job-failed off', detail: { enabled: false } });
  });

  it('records a new list of people by whom it adds and whom it removes, with no detail, and nothing for a list that is the same', () => {
    const before = values({ allowedUsers: ['ana@example.com', 'bo@example.com'] });

    expect(factoryChangeRecords({ allowedUsers: ['ana@example.com', 'Cy@Example.com'] }, before)).toEqual([
      { action: 'settings.allow-user', target: 'cy@example.com', said: 'allow cy@example.com' },
      { action: 'settings.disallow-user', target: 'bo@example.com', said: 'disallow bo@example.com' },
    ]);
    expect(factoryChangeRecords({ allowedUsers: ['bo@example.com', 'ana@example.com'] }, before)).toEqual([]);
    expect(factoryChangeRecords({}, before)).toEqual([]);
  });
});

describe('the rule for the password, setting by setting', () => {
  const entry = (key: string) => simpleSettings().find(([each]) => each === key)![1];

  it('asks at the whole factory for a switch only when it is set the way that widens what the factory does, and below for any change', () => {
    // Child tasks widen when on, plan approval when off.
    expect([asksPassword(entry('planTasks'), true, true), asksPassword(entry('planTasks'), false, true)]).toEqual([true, false]);
    expect([asksPassword(entry('planApproval'), false, true), asksPassword(entry('planApproval'), true, true)]).toEqual([true, false]);
    for (const given of [true, false, INHERIT]) {
      expect(asksPassword(entry('planTasks'), given, false), String(given)).toBe(true);
      expect(asksPassword(entry('planApproval'), given, false), String(given)).toBe(true);
    }
  });

  it('asks at every level for any change of a list that widens, and never for one that does not', () => {
    for (const [given, top] of [[['pypi.org'], true], [[], true], [['pypi.org'], false], [INHERIT, false]] as const) {
      expect(asksPassword(entry('allowedHosts'), given, top), `${String(given)} ${top}`).toBe(true);
      expect(asksPassword(entry('requirementTypes'), given, top), `${String(given)} ${top}`).toBe(false);
    }
  });

  it('never asks for a switch that widens nothing either way, a choice, a count or a name', () => {
    for (const [key, given] of [['planFallbackToTask', true], ['prOpenAs', 'ready'], ['pipelineWaitMinutes', 30], ['planWorkItemType', 'Plan']] as const) {
      expect(asksPassword(entry(key), given, true), key).toBe(false);
      expect(asksPassword(entry(key), given, false), key).toBe(false);
      expect(asksPassword(entry(key), INHERIT, false), key).toBe(false);
    }
  });
});

describe.each(simpleSettings())('a change of the simple setting %s', (key, entry) => {
  it.each(exampleValues(entry).map((value) => [value]))('to %j is read at every level it has, with "inherit" only below the factory', (given) => {
    expect(value(parseSettingsChange({ overrides: { [key]: given } }))).toEqual({ level: null, patch: { [key]: given }, target: FACTORY_TARGET });
    if (entry.factoryOnly) {
      expect(error(parseSettingsChange({ project: 'P', repo: 'R', overrides: { [key]: given } }))).toBe(factoryOnlyProblem(key));
      expect(error(parseSettingsChange({ project: 'P', overrides: { [key]: 'inherit' } }))).toBe(factoryOnlyProblem(key));
    } else if (entry.noRepo) {
      expect(error(parseSettingsChange({ project: 'P', repo: 'R', overrides: { [key]: given } }))).toBe(noRepoProblem(key));
      expect(error(parseSettingsChange({ project: 'P', repo: 'R', overrides: { [key]: 'inherit' } }))).toBe(noRepoProblem(key));
      expect(value(parseSettingsChange({ project: 'P', overrides: { [key]: given } }))).toEqual({ level: { project: 'P', repo: null }, patch: { [key]: given }, target: 'P' });
      expect(value(parseSettingsChange({ project: 'P', overrides: { [key]: 'inherit' } }))).toMatchObject({ patch: { [key]: 'inherit' } });
    } else {
      expect(value(parseSettingsChange({ project: 'P', repo: 'R', overrides: { [key]: given } }))).toEqual({ level: { project: 'P', repo: 'R' }, patch: { [key]: given }, target: 'P/R' });
      expect(value(parseSettingsChange({ project: 'P', overrides: { [key]: 'inherit' } }))).toMatchObject({ patch: { [key]: 'inherit' } });
    }
    expect(error(parseSettingsChange({ overrides: { [key]: 'inherit' } }))).toBe(`The whole factory is the top level, so there is nothing to inherit: give ${key} a value.`);
  });

  // The rule itself is held to literal cases above; this holds every entry's change to it.
  it.each(exampleValues(entry).map((value) => [value]))('to %j asks for the password at each level as the rule for its entry says', (given) => {
    expect(needsPassword(factory({ [key]: given }))).toBe(asksPassword(entry, given, true));
    expect(needsPassword(project({ [key]: given }))).toBe(asksPassword(entry, given, false));
    expect(needsPassword(project({ [key]: 'inherit' }))).toBe(asksPassword(entry, INHERIT, false));
  });

  it.each(exampleValues(entry).map((value) => [value]))('to %j is one entry of the whole factory, under its own action', (given) => {
    const [record, ...more] = factoryChangeRecords({ [key]: given }, values());
    expect(more).toEqual([]);
    expect(record).toEqual({ ...auditRecord(entry, given), said: auditRecord(entry, given).target });
  });
});

/** Values no simple setting of the kind takes; a count's least and most are its entry's. */
const WRONG: Record<SimpleSetting['kind'], unknown[]> = {
  switch: ['yes', 'on', 1, 0, null, ''],
  choice: ['not one of them', '', null, true, 7],
  amount: [0, -1, '5', true, ''],
  count: [2.5, -1, '3', null, true, ''],
  list: ['pypi.org', null, true, [7], ['https://pypi.org'], ['pypi.org', ''], Array.from({ length: 201 }, (_, at) => `h${at}.example.com`)],
  name: ['', '   ', 'Plan; Task', 'a'.repeat(129), 7, null, true, ['Plan']],
};

/**
 * The checks every simple setting is run through, one case for each entry of the registry.
 * A new entry is covered here without a new test.
 */
describe.each(simpleSettings())('the simple setting %s', (key, entry) => {
  it.each(exampleValues(entry).map((value) => [value]))('takes %j at every level it has', (given) => {
    expect(parseFactoryPatch({ [key]: given })).toEqual({ patch: { [key]: given } });
    expect(parseOverridesPatch({ [key]: given })).toEqual(entry.factoryOnly ? { problem: factoryOnlyProblem(key) } : { patch: { [key]: given } });
  });

  const wrong = entry.kind === 'count' ? [entry.min - 1, entry.max + 1, ...WRONG.count] : WRONG[entry.kind];
  it.each(wrong.map((given) => [given]))('refuses %j at every level, saying what it takes', (given) => {
    expect(parseFactoryPatch({ [key]: given })).toEqual({ problem: simpleValueProblem(key, false, given) });
    expect(parseOverridesPatch({ [key]: given })).toEqual({ problem: entry.factoryOnly ? factoryOnlyProblem(key) : simpleValueProblem(key, true, given) });
  });

  it('takes "inherit" at a project or a repo, and refuses it for the whole factory, which has nothing above it', () => {
    expect(parseOverridesPatch({ [key]: INHERIT })).toEqual(entry.factoryOnly ? { problem: factoryOnlyProblem(key) } : { patch: { [key]: INHERIT } });
    expect(parseFactoryPatch({ [key]: INHERIT })).toEqual({ problem: factoryInheritProblem(key) });
    expect(simpleValueProblem(key, true)).toContain(`"${INHERIT}"`);
    expect(simpleValueProblem(key, false)).not.toContain(INHERIT);
  });
});

describe('a change of a list setting', () => {
  it('is tidied: in lower case, without spaces, each entry once', () => {
    expect(parseFactoryPatch({ allowedHosts: [' PyPI.org', 'pypi.org', '*.Example.COM '] })).toEqual({ patch: { allowedHosts: ['pypi.org', '*.example.com'] } });
  });

  it('is refused naming the first entry it does not take, or saying how many it may hold', () => {
    expect(simpleValueProblem('allowedHosts', false, ['pypi.org', 'https://pypi.org'])).toBe('allowedHosts must be a list of host names. "https://pypi.org" has a scheme: give the host name alone, such as registry.npmjs.org.');
    expect(simpleValueProblem('allowedHosts', true, [7])).toBe('allowedHosts must be a list of host names, or "inherit". Each entry must be text.');
    expect(simpleValueProblem('allowedHosts', false, Array.from({ length: 201 }, (_, at) => `h${at}.example.com`))).toBe('allowedHosts must be a list of host names. It may hold at most 200 of them.');
    expect(simpleValueProblem('allowedHosts', false, 'pypi.org')).toBe('allowedHosts must be a list of host names.');
  });

  it('is recorded for the whole factory by how many hosts it lists, with the hosts', () => {
    expect(factoryChangeRecords({ allowedHosts: ['pypi.org'] }, values())).toEqual([{ action: 'settings.allowed-hosts', target: '1 host', said: '1 host', detail: { hosts: ['pypi.org'] } }]);
  });
});

describe('a setting only the whole factory has', () => {
  it('is refused for a project or a repo, saying that only the whole factory sets it', () => {
    expect(factoryOnlyProblem('allowUnsandboxedAgents')).toBe('allowUnsandboxedAgents is a setting of the machine the factory runs on, so only the whole factory sets it: leave out the project and the repo.');
    expect(error(parseSettingsChange({ project: 'P', overrides: { allowUnsandboxedAgents: true } }))).toBe(factoryOnlyProblem('allowUnsandboxedAgents'));
    expect(value(parseSettingsChange({ overrides: { allowUnsandboxedAgents: true } }))).toMatchObject({ level: null, patch: { allowUnsandboxedAgents: true } });
  });

  it('asks for the password when it is switched on, and not when it is switched off', () => {
    expect(needsPassword(factory({ allowUnsandboxedAgents: true }))).toBe(true);
    expect(needsPassword(factory({ allowUnsandboxedAgents: false }))).toBe(false);
  });
});

describe('listed', () => {
  it('lists a choice as a sentence', () => {
    expect(listed(['draft', 'ready'])).toBe('draft or ready');
    expect(listed(['off', 'optional', 'required'])).toBe('off, optional or required');
    expect(listed(['only'])).toBe('only');
    expect(listed([])).toBe('');
  });
});

describe('parseFactoryPatch', () => {
  it('takes the same keys and values as a project or a repo, and tidies the list of people', () => {
    expect(parseFactoryPatch({ allowAnyone: true, allowedUsers: [' B@Example.com ', 'a@example.com'], maxCostPerJobUsd: null, dailyCostCapUsd: 4, planApproval: false, planTasks: true, autoReview: true, autoAddress: false, prReviewer: 'off', prOpenAs: 'ready', models: { review: null, plan: 'claude-haiku-5-5' }, notifyEvents: { 'credential-expiring': false } })).toEqual({
      patch: { allowAnyone: true, allowedUsers: ['a@example.com', 'b@example.com'], maxCostPerJobUsd: null, dailyCostCapUsd: 4, planApproval: false, planTasks: true, autoReview: true, autoAddress: false, prReviewer: 'off', prOpenAs: 'ready', models: { review: null, plan: 'claude-haiku-5-5' }, notifyEvents: { 'credential-expiring': false } },
    });
  });

  it('refuses "inherit" anywhere, since the whole factory has nothing above it', () => {
    expect(parseFactoryPatch({ planTasks: 'inherit' })).toEqual({ problem: factoryInheritProblem('planTasks') });
    expect(factoryInheritProblem('planTasks')).toBe('The whole factory is the top level, so there is nothing to inherit: give planTasks a value.');
    expect(parseFactoryPatch({ dailyCostCapUsd: 'inherit' })).toEqual({ problem: factoryInheritProblem('dailyCostCapUsd') });
    expect(parseFactoryPatch({ allowedUsers: 'inherit' })).toEqual({ problem: factoryInheritProblem('allowedUsers') });
    expect(parseFactoryPatch({ prReviewer: 'inherit' })).toEqual({ problem: factoryInheritProblem('prReviewer') });
    expect(parseFactoryPatch({ prOpenAs: 'inherit' })).toEqual({ problem: factoryInheritProblem('prOpenAs') });
    expect(parseFactoryPatch({ models: { review: 'inherit' } })).toEqual({ problem: factoryInheritProblem('the model for review') });
    expect(parseFactoryPatch({ notifyEvents: { 'job-failed': 'inherit' } })).toEqual({ problem: factoryInheritProblem('the event job-failed') });
  });

  it('checks who may start jobs, the models and the events by hand, beside the simple settings', () => {
    expect(parseFactoryPatch({ allowAnyone: 'inherit' })).toEqual({ problem: factoryInheritProblem('allowAnyone') });
    expect(parseFactoryPatch({ allowAnyone: 'yes' })).toEqual({ problem: 'allowAnyone must be true or false.' });
    expect(parseOverridesPatch({ allowAnyone: 'yes' })).toEqual({ problem: 'allowAnyone must be true, false or "inherit".' });
    expect(parseOverridesPatch({ allowAnyone: 'inherit' })).toEqual({ patch: { allowAnyone: 'inherit' } });
    expect(parseFactoryPatch({ notifyEvents: [] })).toEqual({ problem: 'notifyEvents must be an object of event to true or false.' });
    expect(parseFactoryPatch({ notifyEvents: null })).toEqual({ problem: 'notifyEvents must be an object of event to true or false.' });
    expect(parseOverridesPatch({ notifyEvents: { 'job-failed': 'inherit' } })).toEqual({ patch: { notifyEvents: { 'job-failed': 'inherit' } } });
  });

  it('says what each key takes without offering "inherit"', () => {
    expect(parseFactoryPatch({ autoReview: 1 })).toEqual({ problem: 'autoReview must be true or false.' });
    expect(parseFactoryPatch({ maxCostPerJobUsd: 0 })).toEqual({ problem: 'maxCostPerJobUsd must be a number of US dollars greater than zero, or null for no limit.' });
    expect(parseFactoryPatch({ allowedUsers: [''] })).toEqual({ problem: 'allowedUsers must be a list of sign-in names.' });
    expect(parseFactoryPatch({ prReviewer: 'always' })).toEqual({ problem: 'prReviewer must be off, optional or required.' });
    expect(parseFactoryPatch({ prOpenAs: 'published' })).toEqual({ problem: 'prOpenAs must be draft or ready.' });
    expect(parseFactoryPatch({ models: { review: 'not a model' } })).toEqual({ problem: 'The model for review must be a model ID such as claude-sonnet-5-5, or null for the default model.' });
    expect(parseFactoryPatch({ notifyEvents: { 'job-failed': 'on' } })).toEqual({ problem: 'The event job-failed must be true or false.' });
    expect(parseFactoryPatch({})).toEqual({ problem: 'Give at least one setting to change.' });
    expect(parseFactoryPatch([])).toEqual({ problem: 'Give the settings to change as an object.' });
    expect(parseFactoryPatch({ models: { deploy: null } })).toEqual({ problem: 'There is no stage "deploy".' });
    expect(parseFactoryPatch({ notifyEvents: { nothing: true } })).toEqual({ problem: 'There is no event "nothing".' });
  });
});

describe('parseOverridesPatch', () => {
  it('accepts values and "inherit", and tidies the list of people', () => {
    expect(parseOverridesPatch({ allowAnyone: false, allowedUsers: [' B@Example.com ', 'a@example.com', 'b@example.com'], dailyCostCapUsd: null, prReviewer: 'inherit', models: { plan: 'inherit', review: null }, notifyEvents: { 'job-failed': false } })).toEqual({
      patch: { allowAnyone: false, allowedUsers: ['a@example.com', 'b@example.com'], dailyCostCapUsd: null, prReviewer: 'inherit', models: { plan: 'inherit', review: null }, notifyEvents: { 'job-failed': false } },
    });
  });

  it('accepts automatic address as true, false or "inherit", and nothing else', () => {
    expect(parseOverridesPatch({ autoAddress: true })).toEqual({ patch: { autoAddress: true } });
    expect(parseOverridesPatch({ autoAddress: false })).toEqual({ patch: { autoAddress: false } });
    expect(parseOverridesPatch({ autoAddress: 'inherit' })).toEqual({ patch: { autoAddress: 'inherit' } });
    expect(parseOverridesPatch({ autoAddress: 'on a vote' })).toEqual({ problem: 'autoAddress must be true, false or "inherit".' });
  });

  it('accepts draft, ready or "inherit" for how a pull request is opened, and nothing else', () => {
    expect(parseOverridesPatch({ prOpenAs: 'draft' })).toEqual({ patch: { prOpenAs: 'draft' } });
    expect(parseOverridesPatch({ prOpenAs: 'ready' })).toEqual({ patch: { prOpenAs: 'ready' } });
    expect(parseOverridesPatch({ prOpenAs: 'inherit' })).toEqual({ patch: { prOpenAs: 'inherit' } });
    for (const wrong of ['published', 'Draft', true, null, '']) {
      expect(parseOverridesPatch({ prOpenAs: wrong }), String(wrong)).toEqual({ problem: 'prOpenAs must be draft, ready or "inherit".' });
    }
  });

  it('accepts automatic review as true, false or "inherit"', () => {
    expect(parseOverridesPatch({ autoReview: true })).toEqual({ patch: { autoReview: true } });
    expect(parseOverridesPatch({ autoReview: false })).toEqual({ patch: { autoReview: false } });
    expect(parseOverridesPatch({ autoReview: 'inherit' })).toEqual({ patch: { autoReview: 'inherit' } });
  });

  it('says what is wrong', () => {
    const problem = (raw: unknown) => (parseOverridesPatch(raw) as { problem: string }).problem;
    expect(problem(null)).toBe('Give the overrides to change as an object.');
    expect(problem({})).toBe('Give at least one override to change.');
    expect(problem({ unknown: true })).toBe('Give at least one override to change.');
    expect(problem({ maxCostPerJobUsd: -1 })).toBe('maxCostPerJobUsd must be a number of US dollars greater than zero, null for no limit, or "inherit".');
    expect(problem({ planTasks: 'yes' })).toBe('planTasks must be true, false or "inherit".');
    expect(problem({ autoReview: 'high' })).toBe('autoReview must be true, false or "inherit".');
    expect(problem({ prReviewer: 'always' })).toBe('prReviewer must be off, optional, required or "inherit".');
    expect(problem({ models: { deploy: 'claude-opus-5-5' } })).toBe('There is no stage "deploy".');
    // The test and release notes stages take a model of their own like any other.
    expect(parseOverridesPatch({ models: { test: 'claude-sonnet-5-5', 'release-notes': null } })).toEqual({ patch: { models: { test: 'claude-sonnet-5-5', 'release-notes': null } } });
    expect(problem({ models: { plan: 'not a model' } })).toBe('The model for plan must be a model ID such as claude-sonnet-5-5, null for the default model, or "inherit".');
    expect(problem({ notifyEvents: { 'job-exploded': true } })).toBe('There is no event "job-exploded".');
    expect(problem({ allowedUsers: [''] })).toBe('allowedUsers must be a list of sign-in names, or "inherit".');
  });
});
