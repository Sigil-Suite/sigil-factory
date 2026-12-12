// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS } from './audit-actions.js';
import { STAGE_LABELS, STAGES, type Stage } from './index.js';
import { applyOverrides, builtInDefaults, countOverrides } from './scopes.js';
import {
  auditRecord,
  commandUsage,
  exampleValues,
  overrideValues,
  SETTING_GROUPS,
  SIMPLE_KEYS,
  SIMPLE_SETTINGS,
  simpleSettings,
  TURN_LIMIT_KEYS,
  turnLimitOf,
  turnLimitSetting,
  workItemTypeProblem,
} from './settings-registry.js';
import { DEFAULT_ALLOWED_HOSTS, hostProblem, tidyHost } from './hosts.js';
import { DEFAULT_DEPENDENCY_FILES, DEFAULT_WATCHED_PATHS } from './path-patterns.js';

/**
 * The tests every simple setting is run through, one case for each entry of the registry.
 * A new entry is covered here without a new test. How the server checks a change of one
 * and asks for the password is run over the registry beside that code, in
 * `apps/server/src/api/scoped-settings.test.ts`.
 */

const entries = simpleSettings();

describe.each(entries)('the simple setting %s', (key, entry) => {
  const [some] = exampleValues(entry).filter((value) => value !== entry.default) as unknown[];

  it('is declared in full: a default its own schema takes, a known group and a known audit action', () => {
    expect(entry.schema.safeParse(entry.default).success).toBe(true);
    expect(SETTING_GROUPS).toContain(entry.group);
    expect(AUDIT_ACTIONS).toContain(entry.audit.action);
    expect(entry.label.length).toBeGreaterThan(0);
    expect(entry.usage.length).toBeGreaterThan(0);
    expect(exampleValues(entry)).toContain(entry.default);
  });

  it('is in the built-in defaults, and a level that sets it overrides the level above', () => {
    expect(builtInDefaults()[key]).toEqual(entry.default);
    expect(applyOverrides(builtInDefaults(), {})[key]).toEqual(entry.default);
    expect(applyOverrides(builtInDefaults(), { [key]: some })[key]).toEqual(some);
    expect(countOverrides({ [key]: some })).toBe(1);
  });

  it('records a change of the whole factory under its own action, with a target and a detail', () => {
    for (const value of exampleValues(entry)) {
      const record = auditRecord(entry, value);
      expect(record.action).toBe(entry.audit.action);
      expect(record.target.length).toBeGreaterThan(0);
      expect(Object.values(record.detail)).toContain(value);
    }
  });

  it('says what it takes in the admin command', () => {
    expect(commandUsage(entry)).toContain(entry.kind === 'amount' ? (entry as { limit: string }).limit : entry.command);
    expect(overrideValues(entry)).toMatch(/\|inherit$/);
  });
});

describe('the registry', () => {
  it('names each setting, stores it and calls it in the admin command by a name no other setting has', () => {
    for (const field of ['stored', 'command', 'label'] as const) {
      const names = entries.map(([, entry]) => entry[field]);
      expect(new Set(names).size, field).toBe(names.length);
    }
    expect(SIMPLE_KEYS).toEqual(Object.keys(SIMPLE_SETTINGS));
  });

  it('keeps the storage names, action names and admin command names an existing install has', () => {
    // Changing one of these loses what an install has stored, or how its audit log reads: never change them. A new entry adds to them.
    expect(entries.map(([key, entry]) => [key, entry.stored, entry.audit.action, entry.command])).toEqual(expect.arrayContaining([
      ['maxCostPerJobUsd', 'max-cost-per-job-usd', 'settings.limits', 'max-cost-per-job'],
      ['dailyCostCapUsd', 'daily-cost-cap-usd', 'settings.limits', 'daily-cost-cap'],
      ['planApproval', 'plan-approval', 'settings.plan-approval', 'plan-approval-override'],
      ['planTasks', 'plan-tasks', 'settings.plan-tasks', 'plan-tasks'],
      ['planWorkItemType', 'plan-work-item-type', 'settings.plan-work-item-type', 'plan-work-item-type'],
      ['planFallbackToTask', 'plan-fallback-to-task', 'settings.plan-fallback-to-task', 'plan-fallback-to-task'],
      ['relatedWorkItems', 'related-work-items', 'settings.related-work-items', 'related-work-items'],
      ['requirementTypes', 'requirement-types', 'settings.requirement-types', 'requirement-types'],
      ['discovery', 'discovery', 'settings.discovery', 'discovery'],
      ['discoveryLogLines', 'discovery-log-lines', 'settings.discovery-log-lines', 'discovery-log-lines'],
      ['prReviewer', 'pr-reviewer', 'settings.pr-reviewer', 'pr-reviewer'],
      ['prOpenAs', 'pr-open-as', 'settings.pr-open-as', 'pr-open-as'],
      ['autoReview', 'auto-review', 'settings.auto-review', 'auto-review'],
      ['reviewPostSeverity', 'review-post-severity', 'settings.review-post-severity', 'review-post-severity'],
      ['autoAddress', 'auto-address', 'settings.auto-address', 'auto-address'],
      ['pipelineWaitMinutes', 'pipeline-wait-minutes', 'settings.pipeline-wait-minutes', 'pipeline-wait-minutes'],
      ['autoFixConflicts', 'auto-fix-conflicts', 'settings.auto-fix-conflicts', 'auto-fix-conflicts'],
      ['allowedHosts', 'allowed-hosts', 'settings.allowed-hosts', 'allowed-hosts'],
      ['allowUnsandboxedAgents', 'allow-unsandboxed-agents', 'settings.unsandboxed-agents', 'allow-unsandboxed-agents'],
      ['jobsAtOnce', 'jobs-at-once', 'settings.jobs-at-once', 'jobs-at-once'],
      ['allowFactoryAuto', 'allow-factory-auto', 'settings.allow-factory-auto', 'allow-factory-auto'],
      ['protectedPaths', 'protected-paths', 'settings.protected-paths', 'protected-paths'],
      ['watchedPaths', 'watched-paths', 'settings.watched-paths', 'watched-paths'],
      ['requireVerification', 'require-verification', 'settings.require-verification', 'require-verification'],
      ['dependencyFiles', 'dependency-files', 'settings.dependency-files', 'dependency-files'],
      ['refuseNewDependencies', 'refuse-new-dependencies', 'settings.refuse-new-dependencies', 'refuse-new-dependencies'],
      ['requireExactModels', 'require-exact-models', 'settings.require-exact-models', 'require-exact-models'],
      ['safetyCritical', 'safety-critical', 'settings.safety-critical', 'safety-critical'],
      ['independentChecking', 'independent-checking', 'settings.independent-checking', 'independent-checking'],
      ['directMessageOwner', 'direct-message-owner', 'settings.direct-message-owner', 'direct-message-owner'],
      ['stuckRetries', 'stuck-retries', 'settings.stuck-retries', 'stuck-retries'],
      ['stuckAction', 'stuck-action', 'settings.stuck-action', 'stuck-action'],
      ['turnLimitTriage', 'turn-limit-triage', 'settings.turn-limits', 'turn-limit-triage'],
      ['turnLimitImplement', 'turn-limit-implement', 'settings.turn-limits', 'turn-limit-implement'],
      ['turnLimitReleaseNotes', 'turn-limit-release-notes', 'settings.turn-limits', 'turn-limit-release-notes'],
    ]));
  });

  it("marks only the settings of the machine the factory runs on as the whole factory's alone", () => {
    expect(entries.filter(([, entry]) => entry.factoryOnly).map(([key]) => key)).toEqual(['jobsAtOnce', 'warmCachesGb', 'allowUnsandboxedAgents']);
  });

  it("marks the settings of a project's process as ones a repo cannot set", () => {
    expect(entries.filter(([, entry]) => entry.noRepo).map(([key]) => key)).toEqual(['planWorkItemType', 'planFallbackToTask', 'relatedWorkItems', 'requirementTypes']);
    expect(entries.filter(([, entry]) => entry.noRepo && entry.factoryOnly)).toEqual([]);
  });
});

describe('jobs at once', () => {
  const entry = SIMPLE_SETTINGS.jobsAtOnce;

  it('is a whole number from 1 to 32, 2 by default, that only the whole factory sets', () => {
    expect([entry.kind, entry.default, entry.min, entry.max, entry.factoryOnly, entry.group]).toEqual(['count', 2, 1, 32, true, 'Capacity']);
    for (const value of [1, 2, 32]) {
      expect(entry.schema.safeParse(value).success, String(value)).toBe(true);
    }
    for (const value of [0, 33, 2.5, -1, '3', null]) {
      expect(entry.schema.safeParse(value).success, String(value)).toBe(false);
    }
  });

  it('is set with a command of its own, and says that a running job is not stopped', () => {
    expect(commandUsage(entry)).toBe('jobs-at-once <1-32>');
    expect(overrideValues(entry)).toBe('1-32|inherit');
    expect(entry.said(1, 'UTC')).toBe("Up to 1 job runs at once from the worker's next look at the queue. A job that is running is not stopped.");
    expect(entry.said(4, 'UTC')).toBe("Up to 4 jobs run at once from the worker's next look at the queue. A job that is running is not stopped.");
    expect(entry.help).toContain("share the Claude subscription's or the API key's usage limits");
  });
});

describe('the turn limits', () => {
  // The limits each stage had before they were settings: a factory that sets none runs as it did.
  const BEFORE: Record<Stage, number> = { triage: 30, refine: 30, plan: 60, implement: 300, review: 60, fix: 100, address: 100, test: 150, 'release-notes': 40 };

  it.each(STAGES.map((stage) => [stage]))('holds the limit of %s, by default the one it had, a whole number from 1 to 1000 every level can set', (stage) => {
    const entry = turnLimitSetting(stage);

    expect(SIMPLE_SETTINGS[TURN_LIMIT_KEYS[stage]]).toBe(entry);
    expect([entry.kind, entry.default, entry.min, entry.max, entry.group, entry.factoryOnly, entry.noRepo]).toEqual(['count', BEFORE[stage], 1, 1000, 'Turn limits', undefined, undefined]);
    for (const value of [1, 1000]) {
      expect(entry.schema.safeParse(value).success, String(value)).toBe(true);
    }
    for (const value of [0, 1001, 12.5, '40', null]) {
      expect(entry.schema.safeParse(value).success, String(value)).toBe(false);
    }
    expect(turnLimitOf(builtInDefaults(), stage)).toBe(BEFORE[stage]);
  });

  it('gives one stage its own limit and leaves the others as they are', () => {
    const values = applyOverrides(builtInDefaults(), { turnLimitImplement: 450, turnLimitFix: 7 });

    expect(STAGES.map((stage) => turnLimitOf(values, stage))).toEqual([30, 30, 60, 450, 60, 7, 100, 150, 40]);
  });

  it('names each limit after its stage as the dashboard calls it, in the editor and the admin command', () => {
    expect(STAGES.map((stage) => turnLimitSetting(stage).label)).toEqual(STAGES.map((stage) => `Turn limit for ${STAGE_LABELS[stage]}`));
    expect(commandUsage(turnLimitSetting('release-notes'))).toBe('turn-limit-release-notes <1-1000>');
    expect(overrideValues(turnLimitSetting('implement'))).toBe('1-1000|inherit');
    expect(turnLimitSetting('release-notes').usage).toEqual(['The most turns the agent of one release notes job may take, from 1 to 1000', '(40 by default). A job that reaches it fails']);
  });

  it('records a change of several limits as one entry, with each stage it changed', () => {
    expect(auditRecord(turnLimitSetting('implement'), 450)).toEqual({ action: 'settings.turn-limits', target: 'turn limits', detail: { implement: 450 } });
    expect(auditRecord(turnLimitSetting('release-notes'), 12)).toEqual({ action: 'settings.turn-limits', target: 'turn limits', detail: { 'release-notes': 12 } });
  });

  it('says what the admin command changed, and that a job already running keeps its limit', () => {
    expect(turnLimitSetting('implement').said(450, 'UTC')).toBe('From the next job, the agent of an implement job may take up to 450 turns. A job that is running keeps the limit it started with.');
    expect(turnLimitSetting('triage').said(1, 'UTC')).toBe('From the next job, the agent of a triage job may take up to 1 turn. A job that is running keeps the limit it started with.');
  });
});

describe('the plan work item type', () => {
  const entry = SIMPLE_SETTINGS.planWorkItemType;

  it('is Plan by default, a name stored and set by its own command, and takes a name tidied of its spaces', () => {
    expect(entry).toMatchObject({ kind: 'name', default: 'Plan', stored: 'plan-work-item-type', command: 'plan-work-item-type', group: 'Plans and pull requests' });
    expect(entry.schema.parse('  Implementation Plan ')).toBe('Implementation Plan');
    expect(commandUsage(entry)).toBe('plan-work-item-type <name>');
    expect(overrideValues(entry)).toBe('name|inherit');
    expect(auditRecord(entry, 'Plan')).toEqual({ action: 'settings.plan-work-item-type', target: 'plan work item type Plan', detail: { type: 'Plan' } });
  });

  it('refuses a name Azure DevOps would not take for a work item type', () => {
    for (const wrong of ['', '   ', 'Plan; Task', 'Plan/Draft', 'a'.repeat(129), 'Plan <b>']) {
      expect(entry.schema.safeParse(wrong).success, wrong).toBe(false);
      expect(workItemTypeProblem(wrong), wrong).not.toBeNull();
    }
    expect(workItemTypeProblem('Plan')).toBeNull();
    expect(workItemTypeProblem('Implementation Plan')).toBeNull();
    expect(workItemTypeProblem('')).toBe('Give the name of a work item type, such as Plan.');
  });

  it('falls back to a Task by default, and says what happens each way', () => {
    const fallback = SIMPLE_SETTINGS.planFallbackToTask;
    expect(fallback).toMatchObject({ kind: 'switch', default: true, stored: 'plan-fallback-to-task', command: 'plan-fallback-to-task' });
    expect(fallback.said(true, 'UTC')).toContain('child Task');
    expect(fallback.said(false, 'UTC')).toContain('refused');
    expect(auditRecord(fallback, false)).toEqual({ action: 'settings.plan-fallback-to-task', target: 'plan fallback to a Task off', detail: { fallback: false } });
  });
});

describe('automatic conflict fixing', () => {
  const entry = SIMPLE_SETTINGS.autoFixConflicts;

  it('is on by default, and asks for the password again when switched on, as the other automatic actions do', () => {
    expect(entry.default).toBe(true);
    expect(entry.widens).toBe(true);
    expect(SIMPLE_SETTINGS.autoReview.widens).toBe(true);
    expect(SIMPLE_SETTINGS.autoAddress.widens).toBe(true);
    expect(entry.group).toBe('Plans and pull requests');
    expect(entry.factoryOnly).toBeUndefined();
  });

  it('says what happens each way, and that it is on by default', () => {
    expect(entry.usage.join(' ')).toContain('(on by default)');
    expect(entry.said(true, 'UTC')).toContain('starts a fix job by itself, once for each conflict');
    expect(entry.said(false, 'UTC')).toContain('when someone adds factory:fix');
    expect(auditRecord(entry, false)).toEqual({ action: 'settings.auto-fix-conflicts', target: 'automatic conflict fix off', detail: { enabled: false } });
  });
});

describe('a list setting', () => {
  const hosts = SIMPLE_SETTINGS.allowedHosts;

  it('defaults to the common package registries, and each default is a host it takes', () => {
    expect(hosts.default).toEqual([...DEFAULT_ALLOWED_HOSTS]);
    expect(hosts.default).toContain('registry.npmjs.org');
    expect(hosts.default.every((host) => hosts.itemProblem(host) === null)).toBe(true);
    expect(builtInDefaults().allowedHosts).not.toBe(builtInDefaults().allowedHosts);
  });

  it('takes host names tidied, each once, in the order given', () => {
    expect(hosts.schema.safeParse([' Registry.NPMJS.org ', '*.Example.com', 'registry.npmjs.org']).data).toEqual(['registry.npmjs.org', '*.example.com']);
    expect(hosts.schema.safeParse([]).data).toEqual([]);
  });

  it('refuses what is not a list of host names, and a list too long', () => {
    for (const wrong of [['https://pypi.org'], ['pypi.org/simple'], ['pypi.org:443'], [''], [5], 'pypi.org', null]) {
      expect(hosts.schema.safeParse(wrong).success, JSON.stringify(wrong)).toBe(false);
    }
    const listOf = (length: number) => Array.from({ length }, (_, at) => `host${at}.example.com`);
    expect(hosts.schema.safeParse(listOf(200)).success).toBe(true);
    expect(hosts.schema.safeParse(listOf(201)).success).toBe(false);
  });

  it('records a change by how many hosts it lists, with the hosts as its detail', () => {
    expect(auditRecord(hosts, [])).toEqual({ action: 'settings.allowed-hosts', target: 'no hosts', detail: { hosts: [] } });
    expect(auditRecord(hosts, ['pypi.org'])).toMatchObject({ target: '1 host' });
    expect(auditRecord(hosts, ['pypi.org', 'crates.io'])).toMatchObject({ target: '2 hosts' });
    expect(commandUsage(hosts)).toBe('allowed-hosts <name,name,...|none>');
    expect(overrideValues(hosts)).toBe('name,name,...|none|inherit');
  });
});

describe('the lists of path patterns', () => {
  const lists = [SIMPLE_SETTINGS.protectedPaths, SIMPLE_SETTINGS.watchedPaths];

  it('protect nothing by default, and watch the default watched paths', () => {
    expect(SIMPLE_SETTINGS.protectedPaths.default).toEqual([]);
    expect(SIMPLE_SETTINGS.watchedPaths.default).toEqual(DEFAULT_WATCHED_PATHS.map((entry) => entry.pattern));
    expect(builtInDefaults().watchedPaths).not.toBe(builtInDefaults().watchedPaths);
  });

  it('take patterns tidied, each once, in the order given, and refuse what is not one or too many', () => {
    for (const entry of lists) {
      expect(entry.schema.safeParse([' ./docs/legal ', '**/*.pem', 'docs/legal']).data).toEqual(['docs/legal', '**/*.pem']);
      for (const wrong of [['/etc'], ['a\\b'],[''], ['docs/'], [5], 'docs', null]) {
        expect(entry.schema.safeParse(wrong).success, JSON.stringify(wrong)).toBe(false);
      }
      const listOf = (length: number) => Array.from({ length }, (_, at) => `dir${at}`);
      expect(entry.schema.safeParse(listOf(100)).success).toBe(true);
      expect(entry.schema.safeParse(listOf(101)).success).toBe(false);
    }
  });

  it('record a change by how many patterns they list, with the patterns as its detail', () => {
    expect(auditRecord(SIMPLE_SETTINGS.protectedPaths, [])).toEqual({ action: 'settings.protected-paths', target: 'no protected paths', detail: { patterns: [] } });
    expect(auditRecord(SIMPLE_SETTINGS.protectedPaths, ['docs'])).toMatchObject({ target: '1 protected path' });
    expect(auditRecord(SIMPLE_SETTINGS.watchedPaths, ['a', 'b'])).toMatchObject({ action: 'settings.watched-paths', target: '2 watched paths' });
    expect(commandUsage(SIMPLE_SETTINGS.protectedPaths)).toBe('protected-paths <pattern,pattern,...|none>');
    expect(overrideValues(SIMPLE_SETTINGS.watchedPaths)).toBe('pattern,pattern,...|none|inherit');
  });

  it('say what the admin command changed', () => {
    expect(SIMPLE_SETTINGS.protectedPaths.said([], 'UTC')).toBe('No path is protected now: the factory commits a change wherever it is.');
    expect(SIMPLE_SETTINGS.protectedPaths.said(['docs/legal', '**/*.pem'], 'UTC')).toBe('A change touching docs/legal, **/*.pem now fails its job, and nothing of it is committed.');
    expect(SIMPLE_SETTINGS.watchedPaths.said([], 'UTC')).toBe('No change is flagged for the paths it touches now.');
    expect(SIMPLE_SETTINGS.watchedPaths.said(['infra/**'], 'UTC')).toBe('A change touching infra/** is now flagged on its pull request and in its review.');
  });
});

describe('the dependency files and the switch that refuses new dependencies', () => {
  const files = SIMPLE_SETTINGS.dependencyFiles;

  it('list the common manifests and lockfiles by default, each a pattern it takes, and refuse nothing new by default', () => {
    expect(files.default).toEqual([...DEFAULT_DEPENDENCY_FILES]);
    expect(files.default).toEqual(expect.arrayContaining(['**/requirements*.txt', '**/go.mod', '**/Cargo.lock', '**/yarn.lock', '**/pnpm-lock.yaml', '**/*.csproj']));
    expect(files.default.every((pattern) => files.itemProblem(pattern) === null)).toBe(true);
    expect(files.default.some((pattern) => pattern.endsWith('package.json') || pattern.endsWith('package-lock.json'))).toBe(false);
    expect(builtInDefaults().dependencyFiles).not.toBe(builtInDefaults().dependencyFiles);
    expect(SIMPLE_SETTINGS.refuseNewDependencies).toMatchObject({ default: false, widens: false, group: 'What a change may touch' });
  });

  it('take patterns as the other path lists do, and record a change by how many they list', () => {
    expect(files.schema.safeParse([' ./Gemfile ', '**/go.mod', 'Gemfile']).data).toEqual(['Gemfile', '**/go.mod']);
    expect(files.schema.safeParse(['/etc/deps']).success).toBe(false);
    expect(auditRecord(files, [])).toEqual({ action: 'settings.dependency-files', target: 'no dependency file patterns', detail: { patterns: [] } });
    expect(auditRecord(files, ['Gemfile'])).toMatchObject({ target: '1 dependency file pattern' });
    expect(auditRecord(files, ['a', 'b'])).toMatchObject({ target: '2 dependency file patterns' });
    expect(auditRecord(SIMPLE_SETTINGS.refuseNewDependencies, true)).toEqual({ action: 'settings.refuse-new-dependencies', target: 'new dependencies refused on', detail: { refused: true } });
    expect(commandUsage(files)).toBe('dependency-files <pattern,pattern,...|none>');
  });

  it('say what the admin command changed', () => {
    expect(files.said([], 'UTC')).toBe('Only package.json and package-lock.json are read for the dependencies a change touches now.');
    expect(files.said(['Gemfile'], 'UTC')).toContain('A change to Gemfile is now listed among the dependency changes');
    expect(SIMPLE_SETTINGS.refuseNewDependencies.said(true, 'UTC')).toContain('unless its work item is tagged factory:allow-dependencies');
    expect(SIMPLE_SETTINGS.refuseNewDependencies.said(false, 'UTC')).toContain('is pushed as before');
  });
});

describe('the switches for factory:auto and verification', () => {
  it('allow factory:auto and do not require verification by default, and ask for the password when they widen what the factory does', () => {
    expect(SIMPLE_SETTINGS.allowFactoryAuto).toMatchObject({ default: true, widens: true });
    expect(SIMPLE_SETTINGS.requireVerification).toMatchObject({ default: false, widens: false });
    expect(SIMPLE_SETTINGS.allowFactoryAuto.said(false, 'UTC')).toContain('now refused with a comment');
    expect(SIMPLE_SETTINGS.allowFactoryAuto.said(true, 'UTC')).toContain('follow by themselves');
    expect(SIMPLE_SETTINGS.requireVerification.said(true, 'UTC')).toContain('now refused for a repo with no verification commands');
    expect(SIMPLE_SETTINGS.requireVerification.said(false, 'UTC')).toContain('the factory verified nothing itself');
  });
});

describe('the safety-critical switch', () => {
  it('is off by default, sits with plans and pull requests, can be set at every level, and asks for the password when switched off', () => {
    expect(SIMPLE_SETTINGS.safetyCritical).toMatchObject({ default: false, widens: false, group: 'Plans and pull requests', command: 'safety-critical', stored: 'safety-critical' });
    expect(SIMPLE_SETTINGS.safetyCritical.factoryOnly).toBeUndefined();
    expect(auditRecord(SIMPLE_SETTINGS.safetyCritical, true)).toEqual({ action: 'settings.safety-critical', target: 'safety-critical on', detail: { critical: true } });
    expect(auditRecord(SIMPLE_SETTINGS.safetyCritical, false)).toMatchObject({ target: 'safety-critical off', detail: { critical: false } });
  });

  it('says what changes for plans and reviews', () => {
    expect(SIMPLE_SETTINGS.safetyCritical.said(true, 'UTC')).toBe(
      'Plans and reviews must now have a Safety impact section, or their job fails and nothing is posted. Every review posts every finding.',
    );
    expect(SIMPLE_SETTINGS.safetyCritical.said(false, 'UTC')).toContain('a review posts the findings review-post-severity lets through');
    expect(SIMPLE_SETTINGS.safetyCritical.help).toContain('a draft for a person to judge');
    expect(SIMPLE_SETTINGS.safetyCritical.help).toContain('Every review then posts every finding, whatever Reviews post findings from says');
    expect(SIMPLE_SETTINGS.autoReview.help).toContain('posts the findings that Reviews post findings from lets through');
  });
});

describe('the lowest severity a review posts', () => {
  const entry = SIMPLE_SETTINGS.reviewPostSeverity;

  it('is High by default, a choice of High, Medium or Low, beside the automatic review, and can be set at every level', () => {
    expect(entry).toMatchObject({ kind: 'choice', default: 'high', values: ['high', 'medium', 'low'], label: 'Reviews post findings from', group: 'Plans and pull requests', stored: 'review-post-severity', command: 'review-post-severity' });
    expect(entry).not.toHaveProperty('noRepo');
    expect(entry).not.toHaveProperty('factoryOnly');
    expect(SIMPLE_KEYS.indexOf('reviewPostSeverity')).toBe(SIMPLE_KEYS.indexOf('autoReview') + 1);
    expect(entry.options).toEqual({ high: 'High severity only', medium: 'Medium severity and higher', low: 'Low: every finding' });
  });

  it('is recorded in the audit log with the severity', () => {
    expect(auditRecord(entry, 'medium')).toEqual({ action: 'settings.review-post-severity', target: 'reviews post findings from medium', detail: { from: 'medium' } });
  });

  it('says what reviews post now, and what sends a pull request back', () => {
    expect(entry.said('high', 'UTC')).toBe(
      'Reviews now post only high-severity findings as threads on the pull request, and list the rest in their summary; those findings, and no others, send a pull request in a Feature run back for an address round.',
    );
    expect(entry.said('medium', 'UTC')).toContain('post only findings of medium severity or higher as threads');
    expect(entry.said('low', 'UTC')).toBe('Reviews now post every finding as a thread on the pull request, and any finding sends a pull request in a Feature run back for an address round.');
    expect(entry.help).toContain('a review someone asks for with `factory:review` alike');
    expect(entry.help).toContain('Where Safety-critical is on, every finding is posted whatever this says.');
  });
});

describe('the switch for exact model versions', () => {
  it('does not require them by default, sits with the models, and asks for the password when switched off', () => {
    expect(SIMPLE_SETTINGS.requireExactModels).toMatchObject({ default: false, widens: false, group: 'Models', command: 'require-exact-models' });
    expect(SIMPLE_SETTINGS.requireExactModels.factoryOnly).toBeUndefined();
    expect(SIMPLE_SETTINGS.requireExactModels.said(true, 'UTC')).toBe('A job is now refused when its stage would run on a model that is not an exact version.');
    expect(SIMPLE_SETTINGS.requireExactModels.said(false, 'UTC')).toContain('an alias included');
    expect(auditRecord(SIMPLE_SETTINGS.requireExactModels, true)).toEqual({ action: 'settings.require-exact-models', target: 'exact models required on', detail: { required: true } });
  });

  it('is followed by independent checking, off by default, which can be set at every level and asks for the password when switched off', () => {
    expect(SIMPLE_SETTINGS.independentChecking).toMatchObject({ default: false, widens: false, group: 'Models', command: 'independent-checking', stored: 'independent-checking' });
    expect(SIMPLE_SETTINGS.independentChecking.factoryOnly).toBeUndefined();
    expect(SIMPLE_KEYS.indexOf('independentChecking')).toBe(SIMPLE_KEYS.indexOf('requireExactModels') + 1);
    expect(auditRecord(SIMPLE_SETTINGS.independentChecking, true)).toEqual({ action: 'settings.independent-checking', target: 'independent checking on', detail: { required: true } });
    expect(SIMPLE_SETTINGS.independentChecking.said(true, 'UTC')).toContain('refused when it would run on a model that wrote the change');
    expect(SIMPLE_SETTINGS.independentChecking.said(false, 'UTC')).toContain('whichever model wrote the change');
    expect(SIMPLE_SETTINGS.independentChecking.help).toContain('require exact model versions as well');
  });

  it('is the last group of the editor, where the model of each stage is chosen', () => {
    expect(SETTING_GROUPS.at(-1)).toBe('Models');
  });
});

describe("the switch for a direct message to a work item's owner", () => {
  it('is off by default, can be set at every level, asks for no password and is shown with the notifications', () => {
    const entry = SIMPLE_SETTINGS.directMessageOwner;
    expect(entry).toMatchObject({ default: false, group: 'Notifications', command: 'direct-message-owner', stored: 'direct-message-owner' });
    expect(entry.widens).toBeUndefined();
    expect(entry.factoryOnly).toBeUndefined();
    expect(entry.noRepo).toBeUndefined();
    expect(auditRecord(entry, true)).toEqual({ action: 'settings.direct-message-owner', target: 'direct message to the owner on', detail: { enabled: true } });
    expect(entry.said(true, 'UTC')).toContain('also sent to the work item\'s owner in a direct message');
    expect(entry.said(false, 'UTC')).toContain('with no direct message');
    expect(entry.help).toContain("Messages tab must be on");
  });
});

describe('hostProblem', () => {
  it('takes a host name, a wildcard for a domain, a single name and an address', () => {
    for (const host of ['registry.npmjs.org', '*.example.com', 'Files.PythonHosted.org', 'nexus', '10.0.0.5', ' crates.io ']) {
      expect(hostProblem(host), host).toBeNull();
    }
    expect(tidyHost(' Files.PythonHosted.org ')).toBe('files.pythonhosted.org');
  });

  it('says what is wrong with a scheme, a path, a port or a name that is not one', () => {
    expect(hostProblem('')).toBe('A host name cannot be empty.');
    expect(hostProblem('https://pypi.org')).toBe('"https://pypi.org" has a scheme: give the host name alone, such as registry.npmjs.org.');
    expect(hostProblem('pypi.org/simple')).toContain('has a path');
    expect(hostProblem('pypi.org:443')).toContain('has a port');
    for (const wrong of ['*', '*.', 'a..b', '-a.org', 'a-.org', 'a b.org', 'x.*.org', `${'a'.repeat(64)}.org`, `${'a.'.repeat(127)}org`]) {
      expect(hostProblem(wrong), wrong).toContain('is not a host name');
    }
  });
});

describe("a review's wait for the pipeline", () => {
  it('waits 10 minutes by default, from 0 to 120, set at every level', () => {
    expect(SIMPLE_SETTINGS.pipelineWaitMinutes).toMatchObject({ kind: 'count', default: 10, min: 0, max: 120, unit: 'minutes', group: 'Plans and pull requests', stored: 'pipeline-wait-minutes', command: 'pipeline-wait-minutes' });
    expect(SIMPLE_SETTINGS.pipelineWaitMinutes).not.toHaveProperty('noRepo');
    expect(SIMPLE_SETTINGS.pipelineWaitMinutes).not.toHaveProperty('factoryOnly');
    expect(SIMPLE_SETTINGS.pipelineWaitMinutes.audit.target(15)).toBe('pipeline wait minutes 15');
    expect(SIMPLE_SETTINGS.pipelineWaitMinutes.audit.detail(15)).toEqual({ minutes: 15 });
    expect(SIMPLE_SETTINGS.pipelineWaitMinutes.said(0, 'UTC')).toBe("From the next review, the factory does not wait for the pull request's pipeline run: once the agent has answered, it reports the result as it is.");
    expect(SIMPLE_SETTINGS.pipelineWaitMinutes.said(1, 'UTC')).toContain('until 1 minute after the review started.');
    expect(SIMPLE_SETTINGS.pipelineWaitMinutes.said(20, 'UTC')).toContain('until 20 minutes after the review started.');
  });
});

describe('a Feature run', () => {
  it("gives a story's pull request 4 fix and address rounds by default, from 0 to 20, set at every level", () => {
    expect(SIMPLE_SETTINGS.fixAndAddressRounds).toMatchObject({ kind: 'count', default: 4, min: 0, max: 20, group: 'Plans and pull requests', stored: 'fix-and-address-rounds', command: 'fix-and-address-rounds' });
    expect(SIMPLE_SETTINGS.fixAndAddressRounds).not.toHaveProperty('noRepo');
    expect(SIMPLE_SETTINGS.fixAndAddressRounds).not.toHaveProperty('factoryOnly');
    expect(SIMPLE_SETTINGS.fixAndAddressRounds.audit.target(3)).toBe('fix and address rounds 3');
    expect(SIMPLE_SETTINGS.fixAndAddressRounds.said(0, 'UTC')).toBe('In a Feature run, a story is now merged only when its first review clears the bar; otherwise it counts as stuck.');
    expect(SIMPLE_SETTINGS.fixAndAddressRounds.said(1, 'UTC')).toContain('up to 1 address or fix round, each');
    expect(SIMPLE_SETTINGS.fixAndAddressRounds.said(4, 'UTC')).toContain('up to 4 address or fix rounds, each');
  });

  it('retries the step a stuck story stopped at once by default, from 0 to 5, then stops the run unless told to skip, set at every level', () => {
    expect(SIMPLE_SETTINGS.stuckRetries).toMatchObject({ kind: 'count', default: 1, min: 0, max: 5, group: 'Plans and pull requests', stored: 'stuck-retries', command: 'stuck-retries' });
    expect(SIMPLE_SETTINGS.stuckAction).toMatchObject({ kind: 'choice', default: 'stop', values: ['stop', 'skip'], group: 'Plans and pull requests', stored: 'stuck-action', command: 'stuck-action' });
    for (const entry of [SIMPLE_SETTINGS.stuckRetries, SIMPLE_SETTINGS.stuckAction]) {
      expect(entry).not.toHaveProperty('noRepo');
      expect(entry).not.toHaveProperty('factoryOnly');
    }
    expect(SIMPLE_SETTINGS.stuckRetries.audit.target(2)).toBe('stuck retries 2');
    expect(SIMPLE_SETTINGS.stuckRetries.audit.detail(2)).toEqual({ retries: 2 });
    expect(SIMPLE_SETTINGS.stuckRetries.said(0, 'UTC')).toBe('In a Feature run, a story now counts as stuck the first time a step of it fails.');
    expect(SIMPLE_SETTINGS.stuckRetries.said(1, 'UTC')).toContain('run again up to once before');
    expect(SIMPLE_SETTINGS.stuckRetries.said(3, 'UTC')).toContain('run again up to 3 times before');
    expect(SIMPLE_SETTINGS.stuckAction.audit.target('skip')).toBe('stuck story skip');
    expect(SIMPLE_SETTINGS.stuckAction.audit.detail('stop')).toEqual({ action: 'stop' });
    expect(SIMPLE_SETTINGS.stuckAction.said('stop', 'UTC')).toBe('In a Feature run, a story still stuck after its retries now stops the run.');
    expect(SIMPLE_SETTINGS.stuckAction.said('skip', 'UTC')).toContain('is now parked, with the stories that depend on it');
  });
});

describe('what a stage reads', () => {
  it("gives 10 related work items whole by default, up to 25, and 0 for links alone, set for the factory or a project", () => {
    expect(SIMPLE_SETTINGS.relatedWorkItems).toMatchObject({ default: 10, min: 0, max: 25, noRepo: true, group: 'What a stage reads', stored: 'related-work-items' });
    expect(SIMPLE_SETTINGS.relatedWorkItems.said(0, 'UTC')).toBe("A stage is now given one line for each of a work item's links, and none of them whole.");
    expect(SIMPLE_SETTINGS.relatedWorkItems.said(1, 'UTC')).toBe('A stage is now given up to 1 related work item whole.');
    expect(SIMPLE_SETTINGS.relatedWorkItems.said(10, 'UTC')).toBe('A stage is now given up to 10 related work items whole.');
  });

  it('takes a type for a requirement by the patterns of its name, *requirement* by default, with no password asked for a change', () => {
    const entry = SIMPLE_SETTINGS.requirementTypes;
    expect(entry).toMatchObject({ default: ['*requirement*'], widens: false, noRepo: true, group: 'What a stage reads', stored: 'requirement-types' });
    expect(entry.schema.parse(['  System   Requirement ', 'System Requirement', 'Spec*'])).toEqual(['System Requirement', 'Spec*']);
    expect(entry.said([], 'UTC')).toBe('No related work item is given as a requirement now: each is given as background.');
    expect(entry.said(['Spec'], 'UTC')).toBe('A related work item of a type matching Spec is now given to a stage as a requirement the change must satisfy.');
    expect([[], ['Spec'], ['Spec', 'Requirement']].map((types) => entry.audit.target(types))).toEqual(['no requirement types', '1 requirement type', '2 requirement types']);
  });

  it('keeps the password for every other list', () => {
    expect(entries.filter(([, entry]) => entry.kind === 'list' && !entry.widens).map(([key]) => key)).toEqual(['requirementTypes']);
  });
});

describe("the log lines discovery gives of a failed step (story 994)", () => {
  it('gives 30 by default, from 0 to 150, set at every level, 0 giving no log text', () => {
    expect(SIMPLE_SETTINGS.discoveryLogLines).toMatchObject({ kind: 'count', default: 30, min: 0, max: 150, unit: 'lines', group: 'What a stage reads', stored: 'discovery-log-lines', command: 'discovery-log-lines' });
    expect(SIMPLE_SETTINGS.discoveryLogLines).not.toHaveProperty('noRepo');
    expect(SIMPLE_SETTINGS.discoveryLogLines).not.toHaveProperty('factoryOnly');
    expect(SIMPLE_SETTINGS.discoveryLogLines.schema.safeParse(151).success).toBe(false);
    expect(SIMPLE_SETTINGS.discoveryLogLines.audit.target(0)).toBe('discovery log lines 0');
    expect(SIMPLE_SETTINGS.discoveryLogLines.audit.detail(12)).toEqual({ lines: 12 });
    expect(SIMPLE_SETTINGS.discoveryLogLines.said(0, 'UTC')).toBe("The discovery tools now give a failed pipeline run's steps and their errors, and no log text.");
    expect(SIMPLE_SETTINGS.discoveryLogLines.said(1, 'UTC')).toBe("The discovery tools now give up to the last line of each failed step's log.");
    expect(SIMPLE_SETTINGS.discoveryLogLines.said(30, 'UTC')).toBe("The discovery tools now give up to the last 30 lines of each failed step's log.");
  });
});
