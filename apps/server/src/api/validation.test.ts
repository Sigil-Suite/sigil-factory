// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { MAX_BULK_ITEMS, MAX_GUIDANCE_CHARS, MAX_LOGO_BYTES } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import {
  bodyOf,
  brandingChangeDetail,
  endOfDay,
  FLAG_MESSAGES,
  guidanceChangeDetail,
  parseAfter,
  parseAnalyticsDays,
  parseAuditFilter,
  parseAuditPage,
  parseBrandingChange,
  parseChannelTarget,
  parseCredential,
  parseExportQuery,
  parseFlag,
  parseGuidanceChange,
  parseHookEvent,
  parseJobsQuery,
  parseLogoUpload,
  parseNewPassword,
  parseNewUser,
  parseOrganizationUrl,
  parseProjectChange,
  parseRepoChange,
  parseRetentionChange,
  parseRole,
  parseScope,
  parseReader,
  parseServicePrincipal,
  parseStartMany,
  parseStartStage,
  parseTimeZoneChange,
  repoChangeDetail,
  type Parsed,
} from './validation.js';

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

describe('bodyOf', () => {
  it('treats anything that is not an object as an empty body', () => {
    expect(bodyOf(undefined)).toEqual({});
    expect(bodyOf(null)).toEqual({});
    expect(bodyOf('paused')).toEqual({});
    expect(bodyOf({ paused: true })).toEqual({ paused: true });
  });
});

describe('jobs', () => {
  it('reads every filter, and leaves out what was not given', () => {
    expect(value(parseJobsQuery({}))).toEqual({ status: [], stage: undefined, project: undefined, repo: undefined, text: undefined, referenceSuite: false, limit: undefined, offset: undefined });
    expect(value(parseJobsQuery({ status: 'queued,running', stage: 'plan', project: 'Contoso Labs', repo: 'Contoso Web', q: 'dvh', suite: 'shown', limit: '25', offset: '50' }))).toEqual({
      status: ['queued', 'running'],
      stage: 'plan',
      project: 'Contoso Labs',
      repo: 'Contoso Web',
      text: 'dvh',
      referenceSuite: true,
      limit: 25,
      offset: 50,
    });
  });

  it("leaves the reference suite's jobs out unless the query asks for them by name", () => {
    expect(value(parseJobsQuery({ suite: 'shown' })).referenceSuite).toBe(true);
    expect(value(parseJobsQuery({ suite: 'true' })).referenceSuite).toBe(false);
    expect(value(parseJobsQuery({ suite: '' })).referenceSuite).toBe(false);
  });

  it('treats an empty project or repo, and a limit that is not a number, as not given', () => {
    expect(value(parseJobsQuery({ project: '', repo: '', limit: 'many', offset: '0' }))).toMatchObject({ project: undefined, repo: undefined, limit: undefined, offset: undefined });
  });

  it('refuses a status or stage it does not know', () => {
    expect(error(parseJobsQuery({ status: 'queued,nonsense' }))).toContain('Unknown status. Use any of: queued');
    expect(error(parseJobsQuery({ stage: 'deploy' }))).toBe('Unknown stage.');
  });

  it('starts a stream after the event asked for, or from the start', () => {
    expect(parseAfter({ after: '12' })).toBe(12);
    expect(parseAfter({})).toBe(0);
    expect(parseAfter({ after: 'soon' })).toBe(0);
  });

  it('exports as CSV unless JSON is asked for, between the days given', () => {
    expect(parseExportQuery({})).toEqual({ format: 'csv', from: undefined, to: undefined, createdFrom: undefined, createdTo: undefined });
    const query = parseExportQuery({ format: 'json', from: '2026-11-01', to: '2026-11-01' });
    expect(query.format).toBe('json');
    expect(query.createdFrom).toBe(Date.UTC(2026, 10, 1));
    // The last day is included whole.
    expect(query.createdTo).toBe(Date.UTC(2026, 10, 2) - 1);
    expect(parseExportQuery({ format: 'xml', from: 'yesterday' })).toMatchObject({ format: 'csv', createdFrom: undefined });
  });

  it("reads the days of an export in the factory's time zone, the last one whole however long it is", () => {
    // 1 November 2026 is 25 hours long in New York, from 04:00 UTC to 05:00 UTC the next day.
    const query = parseExportQuery({ from: '2026-11-01', to: '2026-11-01' }, 'America/New_York');
    expect(query.createdFrom).toBe(Date.parse('2026-11-01T04:00:00Z'));
    expect(query.createdTo).toBe(Date.parse('2026-11-02T05:00:00Z') - 1);
  });
});

describe('starting work items', () => {
  it('needs a project, a positive whole work item ID and a stage', () => {
    expect(value(parseStartStage({ project: 'Contoso Labs', workItemId: '42', stage: 'address' }))).toEqual({ project: 'Contoso Labs', workItemId: 42, stage: 'address' });
    expect(value(parseStartStage({ project: 'P', workItemId: 7, stage: 'test' }))).toEqual({ project: 'P', workItemId: 7, stage: 'test' });
    expect(value(parseStartStage({ project: 'P', workItemId: 7, stage: 'release-notes' }))).toEqual({ project: 'P', workItemId: 7, stage: 'release-notes' });
    for (const body of [{}, { project: 'P', workItemId: 42 }, { project: 'P', workItemId: 0, stage: 'plan' }, { project: 'P', workItemId: 1.5, stage: 'plan' }, { project: 'P', workItemId: 'x', stage: 'plan' }, { project: 'P', workItemId: 1, stage: 'deploy' }, { project: 7, workItemId: 1, stage: 'plan' }, { project: '', workItemId: 1, stage: 'plan' }]) {
      expect(error(parseStartStage(body)), JSON.stringify(body)).toBe('Give a project, a work item ID and a stage.');
    }
  });

  it('starts each of many items once, for triage, refine or plan only', () => {
    expect(value(parseStartMany({ project: 'P', workItemIds: [101, '102', 101], stage: 'refine' }))).toEqual({ project: 'P', workItemIds: [101, 102], stage: 'refine' });
    expect(value(parseStartMany({ project: 'P', workItemIds: [201, 202], stage: 'triage' }))).toEqual({ project: 'P', workItemIds: [201, 202], stage: 'triage' });
    const message = 'Give a project, a list of work item IDs and a stage (triage, refine or plan).';
    for (const body of [{ project: 'P', workItemIds: [1], stage: 'implement' }, { project: 'P', workItemIds: [1], stage: 'test' }, { project: 'P', workItemIds: [1], stage: 'release-notes' }, { project: 'P', workItemIds: [], stage: 'plan' }, { project: 'P', workItemIds: ['x'], stage: 'plan' }, { project: 'P', workItemIds: 7, stage: 'plan' }, { workItemIds: [1], stage: 'plan' }, { project: 'P', workItemIds: [-1], stage: 'plan' }]) {
      expect(error(parseStartMany(body)), JSON.stringify(body)).toBe(message);
    }
  });

  it('refuses more items than one request may start, counting each once', () => {
    const ids = Array.from({ length: MAX_BULK_ITEMS + 1 }, (_, index) => index + 1);
    expect(error(parseStartMany({ project: 'P', workItemIds: ids, stage: 'plan' }))).toBe(`At most ${MAX_BULK_ITEMS} work items can be started at once; ${MAX_BULK_ITEMS + 1} were given.`);
    expect(value(parseStartMany({ project: 'P', workItemIds: [...ids.slice(1), ...ids.slice(1)], stage: 'plan' })).workItemIds).toHaveLength(MAX_BULK_ITEMS);
  });
});

describe('switches', () => {
  it('accepts only true or false, with the message for that switch', () => {
    expect(value(parseFlag({ paused: false }, 'paused', FLAG_MESSAGES.paused))).toBe(false);
    expect(value(parseFlag({ paused: true }, 'paused', FLAG_MESSAGES.paused))).toBe(true);
    expect(error(parseFlag({ paused: 'yes' }, 'paused', FLAG_MESSAGES.paused))).toBe('Say whether the queue is paused: true or false.');
    expect(error(parseFlag({}, 'paused', FLAG_MESSAGES.paused))).toBe('Say whether the queue is paused: true or false.');
  });
});

describe('settings', () => {
  it('needs an organization URL, and trims it', () => {
    expect(value(parseOrganizationUrl({ url: '  https://dev.azure.com/example ' }))).toBe('https://dev.azure.com/example');
    expect(error(parseOrganizationUrl({ url: '   ' }))).toContain('Give the organization URL');
    expect(error(parseOrganizationUrl({ url: 7 }))).toContain('Give the organization URL');
  });

  it('switches a project', () => {
    expect(value(parseProjectChange({ project: 'P', enabled: true }))).toEqual({ project: 'P', enabled: true });
    expect(error(parseProjectChange({ project: 'P' }))).toBe('Give a project and whether it is enabled.');
    expect(error(parseProjectChange({ enabled: true }))).toBe('Give a project and whether it is enabled.');
  });

  it('changes any part of a repo, and only the parts given', () => {
    expect(value(parseRepoChange({ project: 'P', repo: 'R', enabled: false }))).toEqual({
      project: 'P',
      repo: 'R',
      enabled: false,
      verifyCommands: undefined,
      setupCommands: undefined,
      holdoutCommands: undefined,
      holdoutFolder: undefined,
      jobEnvironment: undefined,
      warmUp: undefined,
      guidance: undefined,
    });
    expect(value(parseRepoChange({ project: 'P', repo: 'R', verifyCommands: ['npm test'], setupCommands: [], guidance: { all: 'Use pnpm.' } }))).toMatchObject({
      enabled: undefined,
      verifyCommands: ['npm test'],
      setupCommands: [],
      guidance: { all: 'Use pnpm.' },
    });
  });

  it('reads the holdout commands, and the holdout folder without the spaces around it, an empty one as none', () => {
    expect(value(parseRepoChange({ project: 'P', repo: 'R', holdoutCommands: ['pytest "$SIGIL_HOLDOUT_DIR"'] }))).toMatchObject({ holdoutCommands: ['pytest "$SIGIL_HOLDOUT_DIR"'], holdoutFolder: undefined });
    expect(value(parseRepoChange({ project: 'P', repo: 'R', holdoutFolder: ' /srv/holdout/api ' })).holdoutFolder).toBe('/srv/holdout/api');
    expect(value(parseRepoChange({ project: 'P', repo: 'R', holdoutFolder: '  ' })).holdoutFolder).toBeNull();
    expect(value(parseRepoChange({ project: 'P', repo: 'R', holdoutFolder: null })).holdoutFolder).toBeNull();
    expect(error(parseRepoChange({ project: 'P', repo: 'R', holdoutCommands: 'pytest' }))).toBe('Holdout commands must be a list of text lines.');
    expect(error(parseRepoChange({ project: 'P', repo: 'R', holdoutFolder: 7 }))).toBe('The holdout folder must be a path, or null for none.');
    expect(repoChangeDetail({ project: 'P', repo: 'R', holdoutCommands: ['pytest'], holdoutFolder: '/srv/holdout/api' })).toMatchObject({ holdoutCommands: ['pytest'], holdoutFolder: '/srv/holdout/api' });
  });

  it('reads the environment for the repo\'s jobs tidied, and refuses it with every problem', () => {
    expect(value(parseRepoChange({ project: 'P', repo: 'R', jobEnvironment: [' CARGO_HOME =/opt/cargo', ''] })).jobEnvironment).toEqual(['CARGO_HOME=/opt/cargo']);
    expect(value(parseRepoChange({ project: 'P', repo: 'R', jobEnvironment: [] })).jobEnvironment).toEqual([]);
    expect(error(parseRepoChange({ project: 'P', repo: 'R', jobEnvironment: ['HOME=/x', 'A'] }))).toBe(`HOME cannot be set for a job: it is the job's own home folder. "A" is not NAME=value.`);
    expect(error(parseRepoChange({ project: 'P', repo: 'R', jobEnvironment: 'A=1' }))).toBe('The environment must be a list of NAME=value lines.');
    expect(repoChangeDetail({ project: 'P', repo: 'R', jobEnvironment: ['A=1'] }).jobEnvironment).toEqual(['A=1']);
  });

  it("reads the repo's warm-up tidied, its key files, probe and paths optional, and refuses it with every problem", () => {
    expect(value(parseRepoChange({ project: 'P', repo: 'R', warmUp: { commands: ['npx playwright install chromium'], keyFiles: ['package-lock.json'], paths: ['read ms-playwright'] } })).warmUp).toEqual({
      commands: ['npx playwright install chromium'],
      keyFiles: ['package-lock.json'],
      probe: null,
      paths: [{ path: 'ms-playwright', mode: 'read' }],
    });
    expect(value(parseRepoChange({ project: 'P', repo: 'R', warmUp: { commands: [] } })).warmUp).toEqual({ commands: [], keyFiles: [], probe: null, paths: [] });
    // The build (story 653) is taken with the rest, and checked as they are.
    expect(value(parseRepoChange({ project: 'P', repo: 'R', warmUp: { commands: ['cargo fetch'], keyFiles: ['Cargo.lock'], paths: ['copy cargo to home'], build: ['cargo build'], outputs: ['target'] } })).warmUp).toMatchObject({ build: ['cargo build'], outputs: ['target'] });
    expect(error(parseRepoChange({ project: 'P', repo: 'R', warmUp: { commands: ['cargo fetch'], keyFiles: ['Cargo.lock'], paths: ['copy cargo to home'], build: ['cargo build'] } }))).toBe('A build needs at least one output folder to keep, such as "target".');
    expect(error(parseRepoChange({ project: 'P', repo: 'R', warmUp: { commands: ['x'], keyFiles: [], paths: [] } }))).toBe(
      'A warm-up needs at least one key file, such as a lockfile: without one its cache would never be refreshed. A warm-up needs at least one cache path for its jobs, such as "read ms-playwright" or "copy cargo to home".',
    );
    for (const warmUp of [null, [], 'x', { keyFiles: [] }, { commands: ['x'], keyFiles: 'a' }, { commands: ['x'], paths: [1] }, { commands: ['x'], probe: 1 }, { commands: ['x'], build: 'make' }, { commands: ['x'], outputs: [2] }]) {
      expect(error(parseRepoChange({ project: 'P', repo: 'R', warmUp })), JSON.stringify(warmUp)).toBe('The warm-up must be { commands, keyFiles, paths, build, outputs: lists of text lines, probe: a command or null }.');
    }
    expect(repoChangeDetail({ project: 'P', repo: 'R', warmUp: { commands: ['x'], keyFiles: ['a'], probe: null, paths: [{ path: 'p', mode: 'read' }] } }).warmUp).toEqual({ commands: ['x'], keyFiles: ['a'], probe: null, paths: [{ path: 'p', mode: 'read' }] });
  });

  it('refuses a repo change that names nothing to change, or the wrong kind of value', () => {
    expect(error(parseRepoChange({ project: 'P', repo: 'R' }))).toBe('Give a project, a repo, and what to change.');
    expect(error(parseRepoChange({ repo: 'R', enabled: true }))).toBe('Give a project, a repo, and what to change.');
    expect(error(parseRepoChange({ project: 'P', repo: 'R', verifyCommands: 'npm test' }))).toBe('Verification commands must be a list of text lines.');
    expect(error(parseRepoChange({ project: 'P', repo: 'R', setupCommands: [1] }))).toBe('Setup commands must be a list of text lines.');
    expect(error(parseRepoChange({ project: 'P', repo: 'R', enabled: 'yes' }))).toBe('Enabled must be true or false.');
    for (const guidance of [null, 'text', { all: 7 }, { plan: 'x'.repeat(MAX_GUIDANCE_CHARS + 1) }]) {
      expect(error(parseRepoChange({ project: 'P', repo: 'R', guidance }))).toContain(`each at most ${MAX_GUIDANCE_CHARS} characters`);
    }
  });

  it('records which pieces of guidance were written, not their text', () => {
    expect(repoChangeDetail({ project: 'P', repo: 'R', enabled: true })).toEqual({ enabled: true, verifyCommands: undefined, setupCommands: undefined, holdoutCommands: undefined, holdoutFolder: undefined, jobEnvironment: undefined, warmUp: undefined, guidance: undefined });
    expect(repoChangeDetail({ project: 'P', repo: 'R', guidance: { all: 'Secret conventions.', plan: 'More.' } }).guidance).toBe('all, plan');
    expect(repoChangeDetail({ project: 'P', repo: 'R', guidance: {} }).guidance).toBe('cleared');
  });

  it('reads guidance for every repository, or for the project a request names', () => {
    expect(value(parseGuidanceChange({ guidance: { all: 'Use pnpm.' } }))).toEqual({ project: null, guidance: { all: 'Use pnpm.' } });
    expect(value(parseGuidanceChange({ project: ' Sandbox ', guidance: { plan: 'x'.repeat(MAX_GUIDANCE_CHARS) } }))).toEqual({ project: 'Sandbox', guidance: { plan: 'x'.repeat(MAX_GUIDANCE_CHARS) } });
    expect(value(parseGuidanceChange({ guidance: {} }))).toEqual({ project: null, guidance: {} });
  });

  it('refuses guidance that is not text within the cap, and a project that is not a name', () => {
    for (const guidance of [undefined, null, 'text', ['Use pnpm.'], { all: 7 }, { plan: 'x'.repeat(MAX_GUIDANCE_CHARS + 1) }]) {
      expect(error(parseGuidanceChange({ guidance }))).toContain(`each at most ${MAX_GUIDANCE_CHARS} characters`);
      expect(error(parseGuidanceChange({ project: 'Sandbox', guidance }))).toContain(`each at most ${MAX_GUIDANCE_CHARS} characters`);
    }
    for (const project of ['', '  ', 7, null]) {
      expect(error(parseGuidanceChange({ project, guidance: { all: 'Use pnpm.' } }))).toBe('Give the project as its name, or leave it out to write guidance for every repository.');
    }
  });

  it('records the level and which pieces of guidance were written, not their text', () => {
    expect(guidanceChangeDetail({ project: null, guidance: { all: 'Secret conventions.', plan: 'More.' } })).toEqual({ level: 'factory', guidance: 'all, plan' });
    expect(guidanceChangeDetail({ project: 'Sandbox', guidance: { review: 'Be strict.' } })).toEqual({ level: 'project', guidance: 'review' });
    expect(guidanceChangeDetail({ project: 'Sandbox', guidance: {} })).toEqual({ level: 'project', guidance: 'cleared' });
  });

  // The change of a level's overrides, the whole factory's included, is tested in scoped-settings.test.ts.
});

describe('retention', () => {
  const GIVE = 'Give a kind (transcripts, jobs, webhooks, audit) and days: a number of days, or null to keep them forever.';

  it('accepts a period at or above the minimum for its kind', () => {
    expect(value(parseRetentionChange({ kind: 'transcripts', days: 7 }))).toEqual({ kind: 'transcripts', days: 7 });
    expect(value(parseRetentionChange({ kind: 'jobs', days: 30 }))).toEqual({ kind: 'jobs', days: 30 });
    expect(value(parseRetentionChange({ kind: 'webhooks', days: 7 }))).toEqual({ kind: 'webhooks', days: 7 });
    expect(value(parseRetentionChange({ kind: 'audit', days: 365 }))).toEqual({ kind: 'audit', days: 365 });
  });

  it('accepts null, which keeps the kind forever', () => {
    expect(value(parseRetentionChange({ kind: 'audit', days: null }))).toEqual({ kind: 'audit', days: null });
  });

  it('refuses a period below the minimum, so a typo cannot remove everything', () => {
    expect(error(parseRetentionChange({ kind: 'transcripts', days: 6 }))).toBe('The period for transcripts is a whole number of days, at least 7, or forever. Nothing was changed.');
    expect(error(parseRetentionChange({ kind: 'jobs', days: 3 }))).toBe('The period for job records is a whole number of days, at least 30, or forever. Nothing was changed.');
    expect(error(parseRetentionChange({ kind: 'webhooks', days: 0 }))).toBe('The period for webhook deliveries is a whole number of days, at least 7, or forever. Nothing was changed.');
    expect(error(parseRetentionChange({ kind: 'audit', days: 9 }))).toBe('The period for the audit log is a whole number of days, at least 90, or forever. Nothing was changed.');
  });

  it('refuses a fraction, a negative number and a period beyond a hundred years', () => {
    expect(error(parseRetentionChange({ kind: 'audit', days: 90.5 }))).toContain('whole number of days');
    expect(error(parseRetentionChange({ kind: 'audit', days: -90 }))).toContain('whole number of days');
    expect(error(parseRetentionChange({ kind: 'audit', days: 40_000 }))).toContain('at most 36500 days');
  });

  it('refuses an unknown kind, a missing period and a period that is not a number', () => {
    expect(error(parseRetentionChange({ kind: 'workspaces', days: 30 }))).toBe(GIVE);
    expect(error(parseRetentionChange({ days: 30 }))).toBe(GIVE);
    expect(error(parseRetentionChange({ kind: 'jobs' }))).toBe(GIVE);
    expect(error(parseRetentionChange({ kind: 'jobs', days: '30' }))).toBe(GIVE);
    expect(error(parseRetentionChange({ kind: 'jobs', days: 'forever' }))).toBe(GIVE);
    expect(error(parseRetentionChange({}))).toBe(GIVE);
  });
});

describe('audit and analytics', () => {
  it('filters the audit log by text, by who, and by day', () => {
    expect(parseAuditFilter({})).toEqual({ text: undefined, who: undefined, from: undefined, to: undefined });
    expect(parseAuditFilter({ q: 'token', who: 'factory', from: '2026-11-01' })).toEqual({ text: 'token', who: 'factory', from: Date.UTC(2026, 10, 1), to: undefined });
    expect(parseAuditFilter({ who: 'everyone' }).who).toBeUndefined();
    expect(parseAuditFilter({ who: 'people' }).who).toBe('people');
  });

  it("filters the audit log by the days of the factory's time zone", () => {
    expect(parseAuditFilter({ from: '2026-11-24', to: '2026-11-24' }, 'Asia/Kolkata')).toMatchObject({ from: Date.parse('2026-11-23T18:30:00Z'), to: Date.parse('2026-11-24T18:30:00Z') - 1 });
  });

  it('pages the audit log 50 at a time unless told otherwise', () => {
    expect(parseAuditPage({})).toEqual({ limit: 50, offset: 0 });
    expect(parseAuditPage({ limit: '10', offset: '20' })).toEqual({ limit: 10, offset: 20 });
    expect(parseAuditPage({ limit: 'all', offset: '-' })).toEqual({ limit: 50, offset: 0 });
  });

  it('shows 14 days of analytics unless asked, and never fewer than 1 or more than 90', () => {
    expect(parseAnalyticsDays({})).toBe(14);
    expect(parseAnalyticsDays({ days: '7' })).toBe(7);
    expect(parseAnalyticsDays({ days: '400' })).toBe(90);
    expect(parseAnalyticsDays({ days: '-3' })).toBe(1);
    expect(parseAnalyticsDays({ days: 'week' })).toBe(14);
  });
});

describe('users', () => {
  it('needs a username, a password and a known role for a new account', () => {
    expect(value(parseNewUser({ username: 'ben', password: 'correct horse battery', role: 'viewer' }))).toEqual({ username: 'ben', password: 'correct horse battery', role: 'viewer' });
    for (const body of [{ username: 'ben', password: 'x' }, { username: 'ben', role: 'viewer' }, { password: 'x', role: 'viewer' }, { username: 'ben', password: 'x', role: 'owner' }]) {
      expect(error(parseNewUser(body)), JSON.stringify(body)).toBe('Give a username, a password and a role (admin, operator or viewer).');
    }
  });

  it('accepts only the three roles, and a password that is text', () => {
    expect(value(parseRole({ role: 'operator' }))).toBe('operator');
    expect(error(parseRole({ role: 'root' }))).toBe('Give a role: admin, operator or viewer.');
    expect(value(parseNewPassword({ password: 'anything at all' }))).toBe('anything at all');
    expect(error(parseNewPassword({}))).toBe('Give the new password.');
  });
});

describe('credentials', () => {
  it('reads the end of a real day in UTC', () => {
    expect(endOfDay('2026-12-31')).toBe(Date.UTC(2026, 11, 31, 23, 59, 59));
    expect(endOfDay('2026-02-30')).toBeUndefined();
    expect(endOfDay('31/12/2026')).toBeUndefined();
    expect(endOfDay('')).toBeUndefined();
  });

  it('trims the value and reads an optional expiry day', () => {
    const stored = 'a-long-enough-credential-value-0123456789';
    expect(value(parseCredential({ value: `  ${stored}\n` }))).toEqual({ value: stored, expiresAt: null });
    expect(value(parseCredential({ value: stored, expiresOn: '2027-01-15' })).expiresAt).toBe(Date.UTC(2027, 0, 15, 23, 59, 59));
    for (const expiresOn of [null, '']) {
      expect(value(parseCredential({ value: stored, expiresOn })).expiresAt).toBeNull();
    }
  });

  it('refuses an empty value or an unreadable day, and says nothing was stored', () => {
    expect(error(parseCredential({}))).toMatch(/Nothing was stored\.$/);
    expect(error(parseCredential({ value: 7 }))).toMatch(/Nothing was stored\.$/);
    const stored = 'a-long-enough-credential-value-0123456789';
    expect(error(parseCredential({ value: stored, expiresOn: 'next year' }))).toBe('Give the expiry date as YYYY-MM-DD, or leave it empty. Nothing was stored.');
    expect(error(parseCredential({ value: stored, expiresOn: 20270115 }))).toContain('YYYY-MM-DD');
  });

  it("holds the Slack bot token to a bot token's form, and no other credential to it", () => {
    expect(value(parseCredential({ value: 'xoxb-1111-2222-a-bot-token-value' }, 'slack-bot-token')).value).toBe('xoxb-1111-2222-a-bot-token-value');
    const refused = error(parseCredential({ value: 'xapp-1-A111-2222-an-app-level-token' }, 'slack-bot-token'));
    expect(refused).toMatch(/^A Slack bot token starts with xoxb-\. .* Nothing was stored\.$/);
    expect(refused).not.toContain('xapp-1');
    expect(error(parseCredential({ value: '' }, 'slack-bot-token'))).toBe('No value was entered. Nothing was stored.');
    // It never expires, so it takes no day; an empty one is no day.
    expect(error(parseCredential({ value: 'xoxb-1111-2222-a-bot-token-value', expiresOn: '2027-01-15' }, 'slack-bot-token'))).toBe('A Slack bot token does not expire, so it takes no expiry date. Nothing was stored.');
    expect(value(parseCredential({ value: 'xoxb-1111-2222-a-bot-token-value', expiresOn: null }, 'slack-bot-token')).expiresAt).toBeNull();
    expect(value(parseCredential({ value: 'xapp-1-A111-2222-an-app-level-token' }, 'claude-api-key')).value).toBe('xapp-1-A111-2222-an-app-level-token');
  });

  it("holds the Slack app-level token to an app-level token's form, with no expiry date", () => {
    expect(value(parseCredential({ value: 'xapp-1-A111-2222-an-app-level-token' }, 'slack-app-token')).value).toBe('xapp-1-A111-2222-an-app-level-token');
    const refused = error(parseCredential({ value: 'xoxb-1111-2222-a-bot-token-value' }, 'slack-app-token'));
    expect(refused).toMatch(/^A Slack app-level token starts with xapp-\. .*connections:write\. Nothing was stored\.$/);
    expect(refused).not.toContain('xoxb-1111');
    expect(error(parseCredential({ value: 'xapp-1-A111-2222-an-app-level-token', expiresOn: '2027-01-15' }, 'slack-app-token'))).toBe('A Slack app-level token does not expire, so it takes no expiry date. Nothing was stored.');
  });
});

describe('the service principal', () => {
  const NOW = Date.parse('2026-11-25T12:00:00Z');
  const ids = { tenantId: '11111111-2222-4333-8444-555555555555', clientId: '66666666-7777-4888-9999-000000000000' };
  const SECRET = 'Abc8Q~test-secret-value_0123456789.WXYZ';

  it('reads a client secret with an optional expiry day', () => {
    const parsed = value(parseServicePrincipal({ ...ids, method: 'secret', secret: SECRET, secretExpiresOn: '2027-06-30' }, NOW));
    expect(parsed).toMatchObject({ principal: { ...ids, method: 'secret', secret: SECRET }, hint: 'WXYZ', expiresAt: Date.UTC(2027, 5, 30, 23, 59, 59) });
    for (const secretExpiresOn of [undefined, null, '']) {
      expect(value(parseServicePrincipal({ ...ids, method: 'secret', secret: SECRET, secretExpiresOn }, NOW)).expiresAt).toBeNull();
    }
  });

  it('reads a certificate, and leaves its checks to the service principal module', () => {
    expect(error(parseServicePrincipal({ ...ids, method: 'certificate', certificate: 'not pem' }, NOW))).toMatch(/^No private key was found\..* Nothing was stored\.$/);
    expect(error(parseServicePrincipal({ ...ids, method: 'certificate' }, NOW))).toContain('No private key was found.');
  });

  it('refuses another way of proving who it is, a bad day, or bad IDs, and never quotes the secret', () => {
    expect(error(parseServicePrincipal({ ...ids, method: 'password', secret: SECRET }, NOW))).toBe(
      'Say how the app proves who it is: with a client secret ("secret") or a certificate ("certificate"). Nothing was stored.',
    );
    expect(error(parseServicePrincipal({ ...ids, method: 'secret', secret: SECRET, secretExpiresOn: 'soon' }, NOW))).toBe('Give the day the client secret expires as YYYY-MM-DD, or leave it empty. Nothing was stored.');
    expect(error(parseServicePrincipal({ ...ids, method: 'secret', secret: SECRET, secretExpiresOn: 20270630 }, NOW))).toContain('YYYY-MM-DD');
    const refused = error(parseServicePrincipal({ tenantId: 7, clientId: ids.clientId, method: 'secret', secret: SECRET }, NOW));
    expect(refused).toContain('Give the directory (tenant) ID');
    expect(refused).not.toContain(SECRET);
  });
});

describe('the reader', () => {
  const NOW = Date.parse('2026-12-11T12:00:00Z');
  const ids = { tenantId: '11111111-2222-4333-8444-555555555555', clientId: '66666666-7777-4888-9999-000000000000' };
  const TOKEN = 'reader-pat-0123456789abcdef-WXYZ';
  const SECRET = 'Abc8Q~reader-secret-value_0123456789.QRST';

  it('reads a token, trimmed, with an optional expiry date, as any token is read', () => {
    expect(value(parseReader({ kind: 'pat', value: ` ${TOKEN} `, expiresOn: '2027-03-01' }, NOW))).toMatchObject({ hint: 'WXYZ', details: { kind: 'pat' }, expiresAt: Date.UTC(2027, 2, 1, 23, 59, 59) });
    expect(value(parseReader({ kind: 'pat', value: TOKEN }, NOW)).expiresAt).toBeNull();
    expect(error(parseReader({ kind: 'pat', value: TOKEN, expiresOn: 'soon' }, NOW))).toBe('Give the expiry date as YYYY-MM-DD, or leave it empty. Nothing was stored.');
  });

  it('reads a service principal with the parts the factory’s own takes', () => {
    expect(value(parseReader({ kind: 'service-principal', ...ids, method: 'secret', secret: SECRET, secretExpiresOn: '2027-06-30' }, NOW))).toMatchObject({
      hint: 'QRST',
      details: { kind: 'service-principal', ...ids, method: 'secret' },
      expiresAt: Date.UTC(2027, 5, 30, 23, 59, 59),
    });
    expect(error(parseReader({ kind: 'service-principal', ...ids, method: 'password', secret: SECRET }, NOW))).toContain('Say how the app proves who it is');
  });

  it('refuses a reader of no known kind, or one that cannot be used, and never quotes the secret', () => {
    expect(error(parseReader({ value: TOKEN }, NOW))).toBe('Say which kind of reader it is: a personal access token ("pat") or a service principal ("service-principal"). Nothing was stored.');
    const refused = error(parseReader({ kind: 'pat', value: `${TOKEN}\n${TOKEN}` }, NOW));
    expect(refused).toMatch(/Nothing was stored\.$/);
    expect(refused).not.toContain(TOKEN);
    const principal = error(parseReader({ kind: 'service-principal', ...ids, method: 'secret', secret: ids.clientId }, NOW));
    expect(principal).toMatch(/^That looks like the secret's ID\..* Nothing was stored\.$/);
  });
});

describe('notifications', () => {
  const SLACK = 'https://hooks.slack.com/services/T000/B000/abcdefghijklmnop';

  it('stores a trimmed webhook address, or removes it with null', () => {
    expect(value(parseChannelTarget('slack', { url: ` ${SLACK} ` }))).toEqual({ kind: 'webhook', url: SLACK });
    expect(value(parseChannelTarget('slack', { url: null }))).toBeNull();
  });

  it('refuses a missing address, and one the channel does not accept', () => {
    expect(error(parseChannelTarget('slack', {}))).toBe('Give the webhook address, or null to remove it.');
    expect(error(parseChannelTarget('slack', { url: 7 }))).toBe('Give the webhook address, or null to remove it.');
    expect(error(parseChannelTarget('teams', { url: SLACK }))).toMatch(/Nothing was stored\.$/);
    expect(error(parseChannelTarget('slack', { url: 'https://hooks.slack.com.evil.example/x' }))).toMatch(/Nothing was stored\.$/);
  });

  it("stores a Slack app channel by its trimmed ID, for Slack only", () => {
    expect(value(parseChannelTarget('slack', { channelId: ' C0123456789 ' }))).toEqual({ kind: 'slack-app', channelId: 'C0123456789' });
    // An ID given with an address is what is stored.
    expect(value(parseChannelTarget('slack', { channelId: 'C0123456789', url: SLACK }))).toEqual({ kind: 'slack-app', channelId: 'C0123456789' });
    expect(error(parseChannelTarget('slack', { channelId: '#factory' }))).toMatch(/^Give the channel's ID, .* Nothing was stored\.$/);
    expect(error(parseChannelTarget('slack', { channelId: null }))).toBe("Give the Slack channel's ID. Nothing was stored.");
    expect(error(parseChannelTarget('teams', { channelId: 'C0123456789' }))).toBe('Only Slack has app channels; give a webhook address for this channel. Nothing was stored.');
  });

  it('names a project or repo, or nothing for the factory', () => {
    expect(parseScope({})).toBeUndefined();
    expect(parseScope({ project: '  ', repo: 'R' })).toBeUndefined();
    expect(parseScope({ project: ' P ' })).toEqual({ project: 'P', repo: null });
    expect(parseScope({ project: 'P', repo: ' R ' })).toEqual({ project: 'P', repo: 'R' });
    expect(parseScope({ project: 7 })).toBeUndefined();
  });
});

describe('service hooks', () => {
  it('reads the event type and the work item number, and nothing else', () => {
    expect(parseHookEvent({ eventType: 'workitem.updated', resource: { workItemId: 42, id: 900 } })).toEqual({ eventType: 'workitem.updated', resource: '42' });
    expect(parseHookEvent({ eventType: 'workitem.created', resource: { id: 43 } })).toEqual({ eventType: 'workitem.created', resource: '43' });
  });

  it('survives anything at all', () => {
    expect(parseHookEvent(undefined)).toEqual({ eventType: 'unknown', resource: null });
    expect(parseHookEvent('ping')).toEqual({ eventType: 'unknown', resource: null });
    expect(parseHookEvent({ eventType: 7, resource: { id: '42; drop table' } })).toEqual({ eventType: 'unknown', resource: null });
    expect(parseHookEvent({ eventType: 'x'.repeat(500) }).eventType).toHaveLength(100);
  });
});

describe('the time zone', () => {
  it('takes a zone under timeZone, with the case of its IANA name', () => {
    expect(parseTimeZoneChange({ timeZone: 'america/new_york' })).toEqual({ ok: true, value: 'America/New_York' });
    expect(parseTimeZoneChange({ timeZone: ' UTC ' })).toEqual({ ok: true, value: 'UTC' });
  });

  it('refuses a body without one, and a name that is not a zone, saying that nothing changed', () => {
    for (const body of [{}, { timeZone: null }, { timeZone: 5 }, { zone: 'Europe/Paris' }]) {
      expect(parseTimeZoneChange(body), JSON.stringify(body)).toEqual({ ok: false, error: 'Give the time zone as text under "timeZone", for example America/New_York, or UTC.' });
    }
    expect(parseTimeZoneChange({ timeZone: 'Mars/Olympus_Mons' })).toEqual({
      ok: false,
      error: '"Mars/Olympus_Mons" is not a time zone this server knows. Give an IANA time zone name such as America/New_York or Europe/Paris, or UTC. Nothing was changed.',
    });
    expect(parseTimeZoneChange({ timeZone: '' })).toMatchObject({ ok: false, error: expect.stringContaining('No time zone was given.') });
  });
});

describe('branding', () => {
  const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const image = (start: number[], length = 48) => Buffer.from(Uint8Array.from({ length }, (_, index) => start[index] ?? 0));

  it('reads the name and the colour, each cleaned, and null or nothing as the default', () => {
    expect(value(parseBrandingChange({ name: '  Acme Forge ', accent: '#1a73e8' }))).toEqual({ name: 'Acme Forge', accent: '#1A73E8' });
    expect(value(parseBrandingChange({ name: null, accent: null }))).toEqual({ name: null, accent: null });
    expect(value(parseBrandingChange({ name: '', accent: ' ' }))).toEqual({ name: null, accent: null });
    expect(value(parseBrandingChange({ name: 'Acme', accent: null }))).toEqual({ name: 'Acme', accent: null });
  });

  it('reads the signature when it is given, cleaned, and leaves it out when it is not', () => {
    expect(value(parseBrandingChange({ name: 'Acme', accent: null, signature: '  Questions to the platform team ' }))).toEqual({ name: 'Acme', accent: null, signature: 'Questions to the platform team' });
    expect(value(parseBrandingChange({ name: null, accent: null, signature: null }))).toEqual({ name: null, accent: null, signature: null });
    expect(value(parseBrandingChange({ name: null, accent: null, signature: '  ' }))).toEqual({ name: null, accent: null, signature: null });
    // Markup is text like any other here: it is made harmless where it is written into a comment.
    expect(value(parseBrandingChange({ name: null, accent: null, signature: '[x](y) <b> _z_' }))).toEqual({ name: null, accent: null, signature: '[x](y) <b> _z_' });
    // Not given: the signature stays as it is, so the answer has none to set.
    expect('signature' in value(parseBrandingChange({ name: 'Acme', accent: null }))).toBe(false);
  });

  it('refuses a signature that is not one line of text of at most 200 characters, and says why', () => {
    for (const signature of [7, ['x'], { text: 'x' }, true]) {
      expect(error(parseBrandingChange({ name: null, accent: null, signature })), JSON.stringify(signature)).toBe('Give the signature as text, or as null for none.');
    }
    expect(value(parseBrandingChange({ name: null, accent: null, signature: 'x'.repeat(200) })).signature).toHaveLength(200);
    expect(error(parseBrandingChange({ name: null, accent: null, signature: 'x'.repeat(201) }))).toBe('The signature can be at most 200 characters.');
    expect(error(parseBrandingChange({ name: null, accent: null, signature: 'one\ntwo' }))).toBe('The signature must be one line of plain text, with no line breaks or control characters.');
    // A name that is refused is refused first, and nothing is read after it.
    expect(error(parseBrandingChange({ name: 'x'.repeat(61), accent: null, signature: 'x'.repeat(201) }))).toBe('The name can be at most 60 characters.');
  });

  it('refuses a body without both, and says why a name or a colour is not one', () => {
    for (const body of [{}, { name: 'Acme' }, { accent: '#1A73E8' }, { name: 7, accent: null }, { name: null, accent: ['#1A73E8'] }]) {
      expect(error(parseBrandingChange(body)), JSON.stringify(body)).toBe('Give the name and the accent colour, each as text or as null for the default.');
    }
    expect(error(parseBrandingChange({ name: 'x'.repeat(61), accent: null }))).toBe('The name can be at most 60 characters.');
    expect(error(parseBrandingChange({ name: 'Acme\nForge', accent: null }))).toContain('one line of plain text');
    expect(error(parseBrandingChange({ name: 'Acme', accent: 'purple' }))).toBe('Give the colour as six hex digits, such as #1A73E8.');
  });

  it('reads a logo from base64 and says what its bytes are', () => {
    const png = image(PNG);
    const parsed = value(parseLogoUpload({ image: png.toString('base64') }, 'light'));
    expect(parsed.type).toBe('png');
    expect(parsed.bytes.equals(png)).toBe(true);
    // Whatever else the request says about the image is not read.
    expect(value(parseLogoUpload({ image: image([0xff, 0xd8, 0xff, 0xe0]).toString('base64'), type: 'image/png', name: 'logo.png' }, 'light')).type).toBe('jpeg');
    // Exactly at the cap, with each amount of padding.
    for (const length of [MAX_LOGO_BYTES, MAX_LOGO_BYTES - 1, MAX_LOGO_BYTES - 2]) {
      expect(value(parseLogoUpload({ image: image(PNG, length).toString('base64') }, 'light')).bytes).toHaveLength(length);
    }
  });

  it('refuses what is not base64', () => {
    for (const body of [{}, { image: 7 }, { image: null }, { image: 'data:image/png;base64,AAAA' }, { image: 'AAA' }, { image: 'AA=A' }, { image: 'AAAA====' }, { image: 'AA AA' }]) {
      expect(error(parseLogoUpload(body, 'light')), JSON.stringify(body)).toBe('Give the logo as base64 under "image".');
    }
  });

  it('refuses a logo over the cap by the size of its own bytes, and one that is not an image', () => {
    for (const length of [MAX_LOGO_BYTES + 1, MAX_LOGO_BYTES + 2, MAX_LOGO_BYTES + 3]) {
      expect(error(parseLogoUpload({ image: image(PNG, length).toString('base64') }, 'light')), String(length)).toBe('The logo is 257 KB. The most a logo can be is 256 KB.');
    }
    expect(error(parseLogoUpload({ image: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64') }, 'light'))).toContain('The logo must be a PNG, JPEG or WebP image.');
    expect(error(parseLogoUpload({ image: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64') }, 'light'))).toContain('SVG is not accepted.');
    expect(error(parseLogoUpload({ image: '' }, 'light'))).toBe('The file for the logo is empty.');
  });

  it('names the logo for dark mode in what it refuses, and holds it to the same rules', () => {
    expect(value(parseLogoUpload({ image: image(PNG).toString('base64') }, 'dark')).type).toBe('png');
    expect(error(parseLogoUpload({}, 'dark'))).toBe('Give the logo for dark mode as base64 under "image".');
    expect(error(parseLogoUpload({ image: image(PNG, MAX_LOGO_BYTES + 1).toString('base64') }, 'dark'))).toBe('The logo for dark mode is 257 KB. The most a logo can be is 256 KB.');
    expect(error(parseLogoUpload({ image: Buffer.from('GIF89a').toString('base64') }, 'dark'))).toContain('The logo for dark mode must be a PNG, JPEG or WebP image.');
    expect(error(parseLogoUpload({ image: '' }, 'dark'))).toBe('The file for the logo for dark mode is empty.');
  });
});

describe('what the audit log is told of a change to the branding', () => {
  it('names each of the name and the colour that changed, old to new', () => {
    expect(brandingChangeDetail({ name: null, accent: null }, { name: 'Acme Forge', accent: '#1A73E8' })).toEqual({ name: 'from Sigil Factory to Acme Forge', accent: 'from the default to #1A73E8' });
    expect(brandingChangeDetail({ name: 'Acme Forge', accent: '#1A73E8' }, { name: null, accent: null })).toEqual({ name: 'from Acme Forge to Sigil Factory', accent: 'from #1A73E8 to the default' });
    expect(brandingChangeDetail({ name: 'Acme Forge', accent: '#1A73E8' }, { name: 'Acme Forge', accent: '#0B8043' })).toEqual({ accent: 'from #1A73E8 to #0B8043' });
    expect(brandingChangeDetail({ name: 'Acme', accent: null }, { name: 'Acme Forge', accent: null })).toEqual({ name: 'from Acme to Acme Forge' });
  });

  it('names the signature when it changed, old to new, and none for no signature', () => {
    expect(brandingChangeDetail({ name: null, accent: null, signature: null }, { name: null, accent: null, signature: 'Questions to the platform team' })).toEqual({ signature: 'from none to Questions to the platform team' });
    expect(brandingChangeDetail({ name: null, accent: null, signature: 'An old line' }, { name: null, accent: null, signature: 'A new line' })).toEqual({ signature: 'from An old line to A new line' });
    expect(brandingChangeDetail({ name: 'Acme', accent: null, signature: 'An old line' }, { name: null, accent: null, signature: null })).toEqual({ name: 'from Acme to Sigil Factory', signature: 'from An old line to none' });
    // A caller that holds no signature says nothing about one.
    expect(brandingChangeDetail({ name: null, accent: null, signature: null }, { name: null, accent: null })).toEqual({});
    expect(brandingChangeDetail({ name: null, accent: null }, { name: null, accent: null, signature: null })).toEqual({});
    expect(brandingChangeDetail({ name: null, accent: null, signature: 'Same' }, { name: null, accent: null, signature: 'Same' })).toEqual({});
  });
});
