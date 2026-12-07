// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { builtInDefaults, commandUsage, exampleValues, modelWarning, SIMPLE_SETTINGS, simpleSettings, STAGES, type ScopeValues } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import { factoryOnlyProblem, noRepoProblem, parseFactoryPatch, parseOverridesPatch } from './api/scoped-settings.js';
import { machineCapacity, machineResources, perJobNeeds } from './host/capacity.js';
import {
  factoryCommands,
  factorySetting,
  hasNoOverrides,
  isFactoryCommand,
  jobsAtOnceLines,
  workFolderLine,
  listArgument,
  modelsStatus,
  need,
  overrideHelp,
  overrideSetting,
  OVERRIDE_SETTINGS,
  saidOf,
  SET_TIME_ZONE_USAGE,
  setLimitHelp,
  settingByCommand,
  simpleCommandsHelp,
  timeZoneSetting,
  timeZoneStatus,
  UsageError,
  withModelWarning,
} from './cli-settings.js';

/** The error a call throws, or null when it throws none. */
const thrown = (call: () => unknown): unknown => {
  try {
    call();
    return null;
  } catch (error) {
    return error;
  }
};
const usage = (call: () => unknown) => {
  const error = thrown(call);
  expect(error).toBeInstanceOf(UsageError);
  return (error as UsageError).message;
};
const now = (over: Partial<ScopeValues> = {}): ScopeValues => ({ ...builtInDefaults(), ...over });

describe('the admin commands for how the factory opens a pull request', () => {
  /** What each command takes, as the help and a refusal show it. */
  const USAGE = { 'pr-reviewer': 'pr-reviewer <off|optional|required>', 'pr-open-as': 'pr-open-as <draft|ready>' } as const;

  it.each([
    ['draft', 'The factory opens its pull requests as drafts.'],
    ['ready', 'The factory opens its pull requests ready for review. One that already exists is left as it is.'],
  ] as const)('asks to store pr-open-as %s and says what it means', (mode, said) => {
    expect(factorySetting('pr-open-as', [mode], now())).toEqual({ change: { prOpenAs: mode }, said });
  });

  it.each([
    ['off', 'The factory no longer adds a reviewer to its pull requests.'],
    ['optional', 'The person a work item is assigned to is added as an optional reviewer on its pull request.'],
    ['required', 'The person a work item is assigned to is added as a required reviewer on its pull request.'],
  ] as const)('asks to store pr-reviewer %s and says what it means', (mode, said) => {
    expect(factorySetting('pr-reviewer', [mode], now())).toEqual({ change: { prReviewer: mode }, said });
  });

  it.each([
    ['pr-open-as', 'published'],
    ['pr-open-as', 'Draft'],
    ['pr-open-as', 'optional'],
    ['pr-open-as', ''],
    ['pr-open-as', undefined],
    ['pr-reviewer', 'always'],
    ['pr-reviewer', 'draft'],
    ['pr-reviewer', undefined],
  ] as const)('refuses %s %s with the usage of the command', (command, value) => {
    expect(usage(() => factorySetting(command, value === undefined ? [] : [value], now()))).toBe(`Usage: factory ${USAGE[command]}`);
  });

  it('names what each command takes', () => {
    expect({ 'pr-reviewer': commandUsage(SIMPLE_SETTINGS.prReviewer), 'pr-open-as': commandUsage(SIMPLE_SETTINGS.prOpenAs) }).toEqual(USAGE);
  });
});

describe('the arguments of a command', () => {
  it('are taken when there are as many as it needs and none is empty', () => {
    expect(need(['a', 'b'], 2, 'thing <a> <b>')).toEqual(['a', 'b']);
    expect(usage(() => need(['a'], 2, 'thing <a> <b>'))).toBe('Usage: factory thing <a> <b>');
    expect(usage(() => need(['a', ' '], 2, 'thing <a> <b>'))).toBe('Usage: factory thing <a> <b>');
    expect(usage(() => need(['a', 'b', 'c'], 2, 'thing <a> <b>'))).toBe('Usage: factory thing <a> <b>');
  });
});

describe('the commands that change one of the whole factory settings', () => {
  it('knows which commands they are', () => {
    expect(factoryCommands()).toEqual(expect.arrayContaining(['allow-anyone', 'allow-user', 'auto-address', 'auto-review', 'disallow-user', 'plan-approval', 'plan-approval-override', 'plan-tasks', 'pr-open-as', 'pr-reviewer', 'set-limit', 'set-model']));
    expect(factoryCommands().every(isFactoryCommand)).toBe(true);
    expect(isFactoryCommand('override')).toBe(false);
    expect(isFactoryCommand('status')).toBe(false);
    // An amount is set with set-limit, not with a command of its own.
    expect(isFactoryCommand('max-cost-per-job')).toBe(false);
    expect(usage(() => factorySetting('status', [], now()))).toBe('Unknown command: status');
  });

  it.each([
    ['plan-approval', 'on', { planApproval: true }, 'The override is on: a plan waits for a person to add factory:implement, even with factory:auto.'],
    ['plan-approval-override', 'off', { planApproval: false }, 'The override is off: with factory:auto, implement starts as soon as the plan is posted, and a Feature tagged factory:auto is refined, planned and built with nobody looking until its pull request into the default branch. Without factory:auto, a plan still waits for factory:implement.'],
    ['allow-anyone', 'on', { allowAnyone: true }, 'A tag from anyone in the organization now starts a job. The list of allowed users is not consulted.'],
    ['allow-anyone', 'off', { allowAnyone: false }, 'Only tags from the allowed users start a job again.'],
    ['plan-tasks', 'on', { planTasks: true }, 'The plan stage now creates a child Task for each task a plan proposes.'],
    ['plan-tasks', 'off', { planTasks: false }, 'The plan stage no longer creates child Tasks.'],
    ['auto-review', 'off', { autoReview: false }, 'The factory no longer reviews pull requests by itself. A review starts when someone adds factory:review.'],
    ['auto-address', 'off', { autoAddress: false }, 'A vote on a pull request no longer starts a job. Review comments are addressed when someone adds factory:address.'],
  ] as const)('reads %s %s as a change and says what it means', (command, value, change, said) => {
    expect(factorySetting(command, [value], now())).toEqual({ change, said });
  });

  it('says what the automatic jobs cost when they are switched on', () => {
    expect(factorySetting('auto-review', ['on'], now())).toMatchObject({ change: { autoReview: true }, said: expect.stringContaining('counts toward the spending limits') });
    expect(factorySetting('auto-address', ['on'], now())).toMatchObject({ change: { autoAddress: true }, said: expect.stringContaining('when the voter is allowed to start jobs') });
  });

  it.each([
    ['plan-approval', ['maybe'], 'Usage: factory plan-approval-override <on|off>'],
    ['plan-approval-override', [], 'Usage: factory plan-approval-override <on|off>'],
    ['allow-anyone', ['yes'], 'Usage: factory allow-anyone <on|off>'],
    ['plan-tasks', ['on', 'off'], 'Usage: factory plan-tasks <on|off>'],
    ['auto-review', ['maybe'], 'Usage: factory auto-review <on|off>'],
    ['auto-address', [], 'Usage: factory auto-address <on|off>'],
    ['pr-open-as', ['published'], 'Usage: factory pr-open-as <draft|ready>'],
    ['set-model', ['review'], 'Usage: factory set-model <stage> <model|default>'],
    ['set-model', ['deploy', 'claude-sonnet-5-5'], 'There is no stage "deploy". The stages are: triage, refine, plan, implement, review, fix, address, test, release-notes.'],
    ['set-model', ['review', 'not a model'], 'That is not a model ID. Give one such as claude-sonnet-5-5.'],
    ['set-limit', ['job-cost'], 'Usage: factory set-limit <job-cost|daily-cost> <US dollars|none>'],
    ['set-limit', ['weekly', '5'], 'Unknown limit "weekly". Use job-cost or daily-cost.'],
    ['set-limit', ['job-cost', '-1'], '"-1" is not an amount. Give US dollars greater than zero, or "none".'],
    ['set-limit', ['daily-cost', 'lots'], '"lots" is not an amount. Give US dollars greater than zero, or "none".'],
    ['allow-user', [], 'Usage: factory allow-user <sign-in name>'],
    ['disallow-user', [' '], 'Usage: factory disallow-user <sign-in name>'],
  ] as const)('refuses %s %j with the words it always had', (command, args, message) => {
    expect(usage(() => factorySetting(command, [...args], now()))).toBe(message);
  });

  it('chooses a model for a stage, or the default', () => {
    expect(factorySetting('set-model', ['review', 'claude-sonnet-5-5'], now())).toEqual({ change: { models: { review: 'claude-sonnet-5-5' } }, said: 'The review stage runs on claude-sonnet-5-5 from the next job on.' });
    expect(factorySetting('set-model', ['test', 'default'], now())).toEqual({ change: { models: { test: null } }, said: 'The test stage runs on the default model (claude-opus-5-5) from the next job on.' });
  });

  it('takes an alias as the model of a stage, and warns that it is not an exact version', () => {
    expect(factorySetting('set-model', ['review', 'sonnet'], now())).toEqual({
      change: { models: { review: 'sonnet' } },
      said: `The review stage runs on sonnet from the next job on.\nWARNING: ${modelWarning('sonnet')}`,
    });
    expect(factorySetting('set-model', ['plan', 'claude-sonnet-4-5'], now()).said).toContain('WARNING: claude-sonnet-4-5 is not an exact version: before version 4.6');
    expect(factorySetting('set-model', ['plan', 'claude-haiku-4-5-20251001'], now()).said).not.toContain('WARNING');
  });

  it('sets a spending limit, or removes it', () => {
    expect(factorySetting('set-limit', ['job-cost', '5'], now())).toEqual({ change: { maxCostPerJobUsd: 5 }, said: 'A job is stopped when its estimated cost passes $5.00.' });
    expect(factorySetting('set-limit', ['daily-cost', '40.5'], now())).toEqual({ change: { dailyCostCapUsd: 40.5 }, said: 'No new job starts once the jobs finished today (UTC) have cost $40.50.' });
    expect(factorySetting('set-limit', ['job-cost', 'none'], now())).toEqual({ change: { maxCostPerJobUsd: null }, said: 'The job-cost limit is removed.' });
  });

  it("names the factory's time zone as the one today is counted in by the daily cap", () => {
    expect(factorySetting('set-limit', ['daily-cost', '40.5'], now(), 'America/New_York').said).toBe('No new job starts once the jobs finished today (America/New_York) have cost $40.50.');
  });

  it('adds a person to the list as it is, and takes one off it', () => {
    const list = now({ allowedUsers: ['ana@example.com', 'bo@example.com'] });

    expect(factorySetting('allow-user', ['Cy@Example.com'], list)).toEqual({ change: { allowedUsers: ['ana@example.com', 'bo@example.com', 'Cy@Example.com'] }, said: 'Cy@Example.com may now trigger the factory.' });
    expect(factorySetting('disallow-user', ['BO@example.com'], list)).toEqual({ change: { allowedUsers: ['ana@example.com'] }, said: 'BO@example.com may no longer trigger the factory.' });
    // Nobody to take off: nothing to store.
    expect(factorySetting('disallow-user', ['cy@example.com'], list)).toEqual({ change: null, said: 'cy@example.com was not on the list.' });
  });

  it("asks for every change in a form the route's parser for the whole factory takes", () => {
    const asked = [
      factorySetting('plan-approval', ['on'], now()),
      factorySetting('pr-reviewer', ['required'], now()),
      factorySetting('allow-anyone', ['off'], now()),
      factorySetting('set-model', ['plan', 'default'], now()),
      factorySetting('set-limit', ['daily-cost', 'none'], now()),
      factorySetting('allow-user', ['a@example.com'], now()),
    ];
    for (const { change } of asked) {
      expect(parseFactoryPatch(change), JSON.stringify(change)).toHaveProperty('patch');
    }
  });
});

describe('override', () => {
  it('reads a setting for a project or a repo, and says where it was set', () => {
    expect(overrideSetting('Contoso Labs', '-', 'auto-review', 'off')).toEqual({ level: { project: 'Contoso Labs', repo: null }, change: { autoReview: false }, said: 'auto-review for the project "Contoso Labs" is now off.' });
    expect(overrideSetting('Contoso Labs', 'Contoso Web', 'auto-address', 'inherit')).toEqual({
      level: { project: 'Contoso Labs', repo: 'Contoso Web' },
      change: { autoAddress: 'inherit' },
      said: 'auto-address for the repo "Contoso Web" in "Contoso Labs" is inherited again.',
    });
  });

  it.each([
    ['allow-anyone', 'on', { allowAnyone: true }],
    ['allowed-users', 'a@example.com, b@example.com,', { allowedUsers: ['a@example.com', 'b@example.com'], allowAnyone: false }],
    ['allowed-users', 'inherit', { allowedUsers: 'inherit' }],
    ['max-cost-per-job', '2.5', { maxCostPerJobUsd: 2.5 }],
    ['daily-cost-cap', 'none', { dailyCostCapUsd: null }],
    ['daily-cost-cap', 'inherit', { dailyCostCapUsd: 'inherit' }],
    ['plan-approval-override', 'on', { planApproval: true }],
    ['plan-tasks', 'inherit', { planTasks: 'inherit' }],
    ['pr-reviewer', 'required', { prReviewer: 'required' }],
    ['pr-open-as', 'ready', { prOpenAs: 'ready' }],
    ['model:review', 'claude-haiku-5-5', { models: { review: 'claude-haiku-5-5' } }],
    ['model:plan', 'default', { models: { plan: null } }],
    ['notify:job-failed', 'off', { notifyEvents: { 'job-failed': false } }],
  ] as const)("reads %s %s for a project as %j, which the route's parser takes", (setting, value, change) => {
    const asked = overrideSetting('P', '-', setting, value);
    expect(asked.change).toEqual(change);
    expect(parseOverridesPatch(asked.change)).toHaveProperty('patch');
  });

  it('refuses a setting it does not know, and a switch that is not on, off or inherit', () => {
    expect(usage(() => overrideSetting('P', '-', 'colour', 'blue'))).toBe(OVERRIDE_SETTINGS);
    expect(usage(() => overrideSetting('P', '-', 'model:', 'claude-haiku-5-5'))).toBe(OVERRIDE_SETTINGS);
    expect(usage(() => overrideSetting('P', 'R', 'auto-review', 'sometimes'))).toBe('auto-review takes on, off or inherit');
  });

  it('reads a whole number as one, and leaves anything else for the route to refuse', () => {
    expect(overrideSetting('-', '-', 'jobs-at-once', '6')).toEqual({ level: null, change: { jobsAtOnce: 6 }, said: 'jobs-at-once for the whole factory is now 6.' });
    expect(overrideSetting('-', '-', 'jobs-at-once', 'six').change).toEqual({ jobsAtOnce: 'six' });
    expect(parseFactoryPatch(overrideSetting('-', '-', 'jobs-at-once', '2.5').change)).toEqual({ problem: 'jobsAtOnce must be a whole number from 1 to 32.' });
    expect(overrideSetting('P', '-', 'jobs-at-once', 'inherit').change).toEqual({ jobsAtOnce: 'inherit' });
  });

  it('reads "- -" as the whole factory, which takes the same settings and values but not inherit', () => {
    expect(overrideSetting('-', '-', 'plan-tasks', 'on')).toEqual({ level: null, change: { planTasks: true }, said: 'plan-tasks for the whole factory is now on.' });
    expect(overrideSetting('-', '-', 'model:review', 'default')).toMatchObject({ level: null, change: { models: { review: null } } });
    expect(parseFactoryPatch(overrideSetting('-', '-', 'allowed-users', 'a@example.com').change)).toEqual({ patch: { allowedUsers: ['a@example.com'], allowAnyone: false } });
    expect(usage(() => overrideSetting('-', '-', 'plan-tasks', 'inherit'))).toBe('The whole factory is the top level, so there is nothing to inherit: give plan-tasks a value.');
    expect(usage(() => overrideSetting('-', '-', 'auto-review', 'sometimes'))).toBe('auto-review takes on or off');
    expect(usage(() => overrideSetting('-', 'Contoso Web', 'plan-tasks', 'on'))).toBe('A repo is in a project: give the project, or "-" for both to change the whole factory.');
  });

  it('takes an alias as the model of a stage at any level, warning that it is not an exact version, and judges neither the default nor inherit', () => {
    expect(overrideSetting('P', 'R', 'model:review', 'claude-3-5-sonnet-latest')).toEqual({
      level: { project: 'P', repo: 'R' },
      change: { models: { review: 'claude-3-5-sonnet-latest' } },
      said: `model:review for the repo "R" in "P" is now claude-3-5-sonnet-latest.\nWARNING: ${modelWarning('claude-3-5-sonnet-latest')}`,
    });
    expect(overrideSetting('-', '-', 'model:review', 'claude-opus-5-5').said).toBe('model:review for the whole factory is now claude-opus-5-5.');
    expect(overrideSetting('P', '-', 'model:review', 'default').said).toBe('model:review for the project "P" is now default.');
    expect(overrideSetting('P', '-', 'model:review', 'inherit').said).toBe('model:review for the project "P" is inherited again.');
  });
});

describe('what the admin command says of the models', () => {
  const defaults = builtInDefaults().models;

  it('adds a warning to what it says only when the model is not an exact version', () => {
    expect(withModelWarning('Done.', 'claude-opus-5-5')).toBe('Done.');
    expect(withModelWarning('Done.', 'opus[1m]')).toBe(`Done.\nWARNING: ${modelWarning('opus[1m]')}`);
  });

  it('shows the default for every stage, or the chosen ones and the default for the rest, and whether exact versions are required', () => {
    expect(Object.keys(defaults)).toEqual([...STAGES]);
    expect(modelsStatus(defaults, false)).toBe('claude-opus-5-5 for every stage; exact versions not required');
    expect(modelsStatus({ ...defaults, review: 'claude-sonnet-5-5' }, true)).toBe('review: claude-sonnet-5-5; claude-opus-5-5 for the rest; exact versions required: a job on any other is refused');
  });

  it('marks each model that is not an exact version', () => {
    expect(modelsStatus({ ...defaults, plan: 'sonnet', review: 'claude-haiku-4-5-20251001' }, false)).toBe(
      'plan: sonnet (not an exact version), review: claude-haiku-4-5-20251001; claude-opus-5-5 for the rest; exact versions not required',
    );
  });
});

describe.each(simpleSettings())('the admin command for the simple setting %s', (key, entry) => {
  /** A value as the admin command takes it: on or off, a choice as it is, an amount in dollars or none, a list comma separated or none. */
  const typed = (value: unknown) =>
    typeof value === 'boolean' ? (value ? 'on' : 'off') : value === null ? 'none' : Array.isArray(value) ? (value.length === 0 ? 'none' : value.join(',')) : String(value);
  /** The command and the arguments that set the value for the whole factory. */
  const own = (value: unknown): [string, string[]] => (entry.kind === 'amount' ? ['set-limit', [entry.limit, typed(value)]] : [entry.command, [typed(value)]]);

  it.each(exampleValues(entry).map((value) => [value]))('sets %j for the whole factory with its own command, saying what its entry says', (value) => {
    const [command, args] = own(value);
    expect(isFactoryCommand(command)).toBe(true);
    expect(factorySetting(command, args, now(), 'Asia/Tokyo')).toEqual({ change: { [key]: value }, said: saidOf(entry, value, 'Asia/Tokyo') });
    expect(parseFactoryPatch({ [key]: value })).toEqual({ patch: { [key]: value } });
  });

  it('refuses a value its own command does not take', () => {
    const [command, args] = own(entry.default);
    const wrong = entry.kind === 'amount' ? [args[0]!, '-1'] : entry.kind === 'list' ? [`${entry.example[0]},https://not-a-host`] : entry.kind === 'name' ? ['Plan; Task'] : entry.kind === 'count' ? [String(entry.max + 1)] : ['not-a-value'];
    expect(usage(() => factorySetting(command, wrong, now()))).toBe(
      entry.kind === 'amount'
        ? '"-1" is not an amount. Give US dollars greater than zero, or "none".'
        : entry.kind === 'list'
          ? `${entry.itemProblem('https://not-a-host')} Nothing was changed.`
          : entry.kind === 'name'
            ? `${entry.itemProblem('Plan; Task')} Nothing was changed.`
            : entry.kind === 'count'
              ? `${entry.command} takes a whole number from ${entry.min} to ${entry.max}. Nothing was changed.`
              : `Usage: factory ${commandUsage(entry)}`,
    );
  });

  it('is found by its name in the admin command, and has words to say once it is set to any of its values', () => {
    expect(settingByCommand(entry.command)).toEqual([key, entry]);
    for (const value of exampleValues(entry)) {
      expect(saidOf(entry, value, 'Europe/Paris').length).toBeGreaterThan(0);
    }
  });

  it.each(exampleValues(entry).map((value) => [value]))("sets %j for a project, a repo or the whole factory with override, in a form the route's parser takes", (value) => {
    const project = overrideSetting('P', '-', entry.command, typed(value));
    expect(project).toEqual({ level: { project: 'P', repo: null }, change: { [key]: value }, said: `${entry.command} for the project "P" is now ${typed(value)}.` });
    // A setting only the whole factory has is refused for a project by the route's parser, which the admin command checks with.
    expect(parseOverridesPatch(project.change)).toEqual(entry.factoryOnly ? { problem: factoryOnlyProblem(key) } : { patch: { [key]: value } });
    expect(overrideSetting('P', 'R', entry.command, typed(value)).level).toEqual({ project: 'P', repo: 'R' });
    // One a project decides for all its repos is refused for a repo by the same parser.
    expect(parseOverridesPatch(overrideSetting('P', 'R', entry.command, typed(value)).change, 'repo')).toEqual(
      entry.factoryOnly ? { problem: factoryOnlyProblem(key) } : entry.noRepo ? { problem: noRepoProblem(key) } : { patch: { [key]: value } },
    );
    expect(parseFactoryPatch(overrideSetting('-', '-', entry.command, typed(value)).change)).toEqual({ patch: { [key]: value } });
  });

  it('puts a project or a repo back to inheriting it, and refuses that for the whole factory', () => {
    expect(overrideSetting('P', 'R', entry.command, 'inherit').change).toEqual({ [key]: 'inherit' });
    expect(usage(() => overrideSetting('-', '-', entry.command, 'inherit'))).toBe(`The whole factory is the top level, so there is nothing to inherit: give ${entry.command} a value.`);
  });

  it('is in the help and among the settings override names', () => {
    expect(entry.kind === 'amount' ? setLimitHelp() : simpleCommandsHelp()).toContain(`  ${commandUsage(entry)}`);
    expect(overrideHelp()).toContain(entry.command);
    expect(OVERRIDE_SETTINGS).toContain(` ${entry.command},`);
  });
});

describe('the admin command for a list setting', () => {
  it('takes the entries comma separated, tidied as the route does, and "none" for no entry', () => {
    expect(listArgument(' pypi.org , ,crates.io')).toEqual(['pypi.org', 'crates.io']);
    expect(listArgument('none')).toEqual([]);
    expect(factorySetting('allowed-hosts', ['PyPI.org,pypi.org,*.Example.com'], now())).toEqual({
      change: { allowedHosts: ['pypi.org', '*.example.com'] },
      said: "The agent's sandboxed commands may now reach pypi.org, *.example.com, and no other host.",
    });
    expect(factorySetting('allowed-hosts', ['none'], now())).toEqual({ change: { allowedHosts: [] }, said: "The agent's sandboxed commands now reach no host at all." });
    expect(overrideSetting('P', 'R', 'allowed-hosts', 'pypi.org').change).toEqual({ allowedHosts: ['pypi.org'] });
  });

  it('refuses a missing argument, and a list too long', () => {
    expect(usage(() => factorySetting('allowed-hosts', [], now()))).toBe('Usage: factory allowed-hosts <name,name,...|none>');
    expect(usage(() => factorySetting('allowed-hosts', [Array.from({ length: 201 }, (_, at) => `h${at}.example.com`).join(',')], now()))).toBe('Give at most 200 host names. Nothing was changed.');
  });
});

describe('the simple settings by their names in the admin command', () => {
  it('finds no setting by a name none has', () => {
    expect(settingByCommand('no-such-setting')).toBeUndefined();
  });
});

describe('what override says of a level', () => {
  it('counts who may start jobs once, and each model and event, to say whether the level overrides anything', () => {
    expect(hasNoOverrides({})).toBe(true);
    expect(hasNoOverrides({ autoReview: true })).toBe(false);
    expect(hasNoOverrides({ autoAddress: true })).toBe(false);
    expect(hasNoOverrides({ prOpenAs: 'ready' })).toBe(false);
    expect(hasNoOverrides({ models: { plan: null } })).toBe(false);
  });
});

describe('the help of the settings commands', () => {
  it('lays each command out as the rest of the help is, its description under its first line', () => {
    expect(simpleCommandsHelp().split('\n').slice(0, 4)).toEqual([
      '  jobs-at-once <1-32>                 How many jobs may run at once, across every project and repo, from 1 to 32',
      '                                      (2 by default). A lower number stops no job that is running',
      "  warm-caches-gb <1-10000>            The most disk every repo's warm caches may use together, in GB, from 1 to",
      '                                      10000 (8 by default). A warm-up that would pass it fails',
    ]);
    expect(setLimitHelp().split('\n')).toEqual([
      '  set-limit job-cost <US dollars|none>    Stop a job when its estimated cost passes this',
      "  set-limit daily-cost <US dollars|none>  Start no new job once today's jobs have cost this; today is counted in the",
      "                                          factory's time zone (see set-time-zone)",
    ]);
    const override = overrideHelp().split('\n');
    expect(override[0]).toBe('  override <project> <repo|-> <setting> <value|inherit>');
    expect(override.slice(1).every((line) => line.startsWith(' '.repeat(38)) && line.length <= 38 + 79)).toBe(true);
    expect(override.at(-1)).toMatch(/ notify:<event>$/);
  });
});

describe('set-time-zone', () => {
  it('takes a zone, with the case of its IANA name, and says what now begins at its midnight', () => {
    expect(timeZoneSetting(['america/new_york'])).toEqual({
      zone: 'America/New_York',
      said: "The factory's time zone is America/New_York. Today on the Jobs screen, the daily cost cap, the Queue's spend today and the days of Analytics now begin at midnight there.",
    });
    expect(timeZoneSetting(['utc']).zone).toBe('UTC');
  });

  it('refuses a missing argument with the usage, and a name that is not a zone with why', () => {
    expect(usage(() => timeZoneSetting([]))).toBe(`Usage: factory ${SET_TIME_ZONE_USAGE}`);
    expect(usage(() => timeZoneSetting(['Europe/Paris', 'extra']))).toBe('Usage: factory set-time-zone <zone|utc>');
    expect(usage(() => timeZoneSetting(['Mars/Olympus_Mons']))).toBe('"Mars/Olympus_Mons" is not a time zone this server knows. Give an IANA time zone name such as America/New_York or Europe/Paris, or UTC. Nothing was changed.');
    expect(usage(() => timeZoneSetting(['+05:30']))).toContain('is not a time zone name');
  });

  it('says in the status which zone days are counted in, and that it is the default while none is set', () => {
    expect(timeZoneStatus(null)).toBe('UTC (not set; days are counted in UTC)');
    expect(timeZoneStatus('Asia/Kathmandu')).toBe('Asia/Kathmandu');
  });
});

describe('the status line for the work folder', () => {
  it('says when the work folder shares the data folder’s disk, and where to read why that matters', () => {
    expect(workFolderLine('/var/lib/sigil-factory-work', true)).toBe('Work folder:      /var/lib/sigil-factory-work (on the same disk as the data folder: see "The work folder\'s disk" in docs/playbooks/linux.md)');
  });

  it('is the folder alone on a disk of its own, or when that cannot be told', () => {
    expect(workFolderLine('/srv/work', false)).toBe('Work folder:      /srv/work');
    expect(workFolderLine('/srv/work', null)).toBe('Work folder:      /srv/work');
  });
});

describe('what the admin command says of jobs at once', () => {
  // 4 CPUs and 8 GB, by the starting assumptions: up to 6 jobs at once.
  const capacity = (gb = 8) => machineCapacity(machineResources({ hostCpus: 4, hostMemoryBytes: gb * 2 ** 30, cpuMax: null, memoryMax: null }), perJobNeeds([]));
  const recommended = 'Recommended for this machine: up to 6, based on starting assumptions. 4 CPUs and 8 GB available to the factory. Each job is taken to need 0.5 CPU and 1 GB, the starting assumptions until at least 10 recent jobs have been measured; 1 CPU and 1 GB are kept for the factory and the system. The disk is not counted: jobs that write large build output may need fewer at once on a slow disk.';

  it('is the recommendation and the figures behind it, within it', () => {
    expect(jobsAtOnceLines(6, capacity())).toEqual([recommended]);
  });

  it('warns of a number above it', () => {
    expect(jobsAtOnceLines(7, capacity())).toEqual([recommended, 'WARNING: Jobs at once is 7, above the 6 recommended for this machine (4 CPUs and 8 GB available to the factory). Jobs may run slowly, or fail for lack of memory.']);
  });

  it('warns of a machine too small even for one job', () => {
    expect(jobsAtOnceLines(1, capacity(1.5)).at(-1)).toBe('WARNING: This machine has too little for even one job by starting assumptions: 4 CPUs and 1.5 GB available to the factory. Jobs may run slowly, or fail for lack of memory.');
  });
});
