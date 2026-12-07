// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { builtInDefaults, KNOWN_MODELS, type AuditIntegrityView, type ClaudeModelsView, type FeatureRunStoryView, type FeatureRunView, type JobView, type MachineCapacityView, type NotificationsView, type ProjectSettingsView, type RepoSettingsView, type RetentionPreview, type RetentionView, type ScopeValues, type SettingsView, type UserRole, type ValidationView } from '@sigil-factory/shared';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { afterEach, vi } from 'vitest';
import { RoleContext, ViewerTimeZoneContext } from './ui.js';

/**
 * Helpers for component tests. A test renders a screen against a faked API: `fakeApi`
 * replaces `fetch`, answers from a table of routes, and records every request so the
 * test can assert what a control sent. Nothing leaves the process.
 *
 * Find elements the way a screen reader would, by role and accessible name
 * (`screen.getByRole('button', { name: 'Save' })`), so that a control which loses its
 * name fails a test.
 */

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.location.hash = '';
});

/**
 * Renders a screen as someone with `role` sees it. Controls that send a change are offered
 * by role, so a test of a control renders as a role that may use it, and each screen has
 * tests of what the lower roles are shown instead.
 *
 * The viewer's own time zone is `timeZone`, UTC unless a test says otherwise, so that what a
 * screen says about the factory's days does not depend on the machine the test runs on.
 */
export function renderAs(role: UserRole, ui: ReactElement, { timeZone = 'UTC' }: { timeZone?: string } = {}) {
  return render(
    <RoleContext.Provider value={role}>
      <ViewerTimeZoneContext.Provider value={timeZone}>{ui}</ViewerTimeZoneContext.Provider>
    </RoleContext.Provider>,
  );
}

/**
 * Gives the browser a light or dark of its own, as `prefers-color-scheme` reports it, which
 * the System theme follows; jsdom has none. Returns a function that changes it as a person
 * changing their system would, telling the page. Undone after each test.
 */
export function systemScheme(scheme: 'light' | 'dark'): (next: 'light' | 'dark') => void {
  let current = scheme;
  const listeners = new Set<() => void>();
  vi.stubGlobal('matchMedia', (query: string) => ({
    media: query,
    get matches() {
      return query === '(prefers-color-scheme: dark)' ? current === 'dark' : query === '(prefers-color-scheme: light)' && current === 'light';
    },
    addEventListener: (_type: 'change', listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: 'change', listener: () => void) => listeners.delete(listener),
  }));
  return (next) =>
    act(() => {
      current = next;
      listeners.forEach((listener) => listener());
    });
}

/**
 * A user to press, type and paste with. Between keys user-event waits a timer's turn by
 * default, which costs about 13 milliseconds a key on Windows and adds nothing a screen
 * reacts to; `delay: null` types each key straight after the last. The options are
 * user-event's own, such as `applyAccept`.
 */
export function setupUser(options: Parameters<typeof userEvent.setup>[0] = {}) {
  return userEvent.setup({ delay: null, ...options });
}

export type User = ReturnType<typeof setupUser>;

/**
 * The views the API answers with, built for tests: a value for every field, each one plain
 * (nothing set, nothing counted), and a test gives only what it is about. A field added to
 * a view is added here once, and every test that uses the builder has it.
 */

/** A job as the API lists it: a plan of work item 101 that was queued and has not started. */
export const jobView = (over: Partial<JobView> = {}): JobView => ({
  id: 'aaaaaaaa-0000-0000-0000-000000000001',
  project: 'Contoso Web',
  workItemId: 101,
  workItemTitle: 'Add export',
  workItemType: 'User Story',
  repo: 'sandbox-api',
  stage: 'plan',
  status: 'queued',
  triggeredBy: 'ana@example.com',
  triggerTag: 'factory:plan',
  automatic: false,
  model: null,
  promptVersion: null,
  repoCommit: null,
  sessionId: null,
  branch: null,
  pullRequestId: null,
  error: null,
  costUsd: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  numTurns: 0,
  durationMs: null,
  peakMemoryMb: null,
  cpuSeconds: null,
  attempts: 0,
  notBefore: null,
  createdAt: 1_780_000_000_000,
  startedAt: null,
  finishedAt: null,
  referenceRunId: null,
  featureRun: null,
  waiting: null,
  ...over,
});

/** A story of a Feature run, not started yet. */
export const featureRunStoryView = (over: Partial<FeatureRunStoryView> = {}): FeatureRunStoryView => ({
  id: 72,
  title: 'Export as CSV',
  type: 'User Story',
  state: 'New',
  url: 'https://dev.azure.com/acme/Contoso%20Web/_workitems/edit/72',
  progress: 'not-started',
  step: null,
  stuck: null,
  dependsOn: null,
  pullRequestId: null,
  pullRequestUrl: null,
  jobs: [],
  ...over,
});

/** A Feature run building in implement, with no story yet and nothing spent. */
export const featureRunView = (over: Partial<FeatureRunView> = {}): FeatureRunView => ({
  id: 'run-1',
  project: 'Contoso Web',
  repo: 'sandbox-api',
  featureId: 70,
  featureTitle: 'Export',
  featureUrl: 'https://dev.azure.com/acme/Contoso%20Web/_workitems/edit/70',
  phase: 'implement',
  state: 'running',
  startedBy: 'ana@example.com',
  createdAt: 1_780_000_000_000,
  updatedAt: 1_780_000_000_000,
  branch: 'feature/70-export',
  branchUrl: 'https://dev.azure.com/acme/Contoso%20Web/_git/sandbox-api?version=GBfeature%2F70-export',
  plan: { id: 90, type: 'Plan', approvedBy: 'ana@example.com', withoutApproval: false, url: 'https://dev.azure.com/acme/Contoso%20Web/_workitems/edit/90' },
  totals: { jobs: 0, costUsd: 0 },
  stories: [],
  bugs: [],
  undecidedBugs: [],
  pullRequest: null,
  autoRounds: 0,
  planWithdrawn: false,
  held: false,
  featureJobs: [],
  ...over,
});

/**
 * What the machine offers the factory, as the server works it out: 8 CPUs and 16 GB with no
 * cgroup limit, each job taken to need the starting assumptions (half a CPU and 1 GB, with one
 * CPU and 1 GB kept), which comes to up to 14 jobs at once.
 */
export const capacityView = (over: Partial<MachineCapacityView> = {}): MachineCapacityView => ({
  cpus: 8,
  memoryMb: 16_384,
  hostCpus: 8,
  hostMemoryMb: 16_384,
  cgroupCpus: null,
  cgroupMemoryMb: null,
  perJob: { cpus: 0.5, memoryMb: 1024 },
  basis: { kind: 'assumed' },
  reserved: { cpus: 1, memoryMb: 1024 },
  recommended: 14,
  tooSmall: false,
  ...over,
});

/** A repo of a project, listed in Azure DevOps and switched on, with no commands, no holdout, guidance or settings of its own. */
export const repoSettingsView = (name: string, over: Partial<RepoSettingsView> = {}): RepoSettingsView => ({ name, formerNames: [], missingSince: null, enabled: true, verifyCommands: [], setupCommands: [], holdoutCommands: [], holdoutFolder: null, jobEnvironment: [], warmUp: { commands: [], keyFiles: [], probe: null, paths: [] }, lastWarmUp: null, warmCaches: [], guidance: {}, overrides: {}, ...over });

/** A project, switched on, with its repos and no guidance or settings of its own. */
export const projectSettingsView = (name: string, repos: RepoSettingsView[] = [], over: Partial<ProjectSettingsView> = {}): ProjectSettingsView => ({ name, formerNames: [], enabled: true, overrides: {}, guidance: {}, repos, ...over });

/**
 * The whole factory's values of the scoped settings, with what the test gives: the
 * built-in defaults (nobody allowed, no limits, the default model for every stage and the
 * default notifications), except the plan approval override off and no reviewer added.
 */
export const factoryValues = (over: Partial<ScopeValues> = {}): ScopeValues => ({
  ...builtInDefaults(),
  planApproval: false,
  prReviewer: 'off',
  ...over,
});

/**
 * The settings as `GET /api/settings` gives them, as a new installation has them: no
 * projects, the factory's values of `factoryValues` with what `factory` gives, and the
 * default branding.
 */
export const settingsView = ({ factory, ...over }: Partial<Omit<SettingsView, 'factory'>> & { factory?: Partial<ScopeValues> } = {}): SettingsView => ({
  organizationUrl: 'https://dev.azure.com/example',
  dashboardUrl: null,
  projects: [],
  guidance: {},
  factory: factoryValues(factory),
  defaultModel: 'claude-sonnet-5-5',
  // What the server suggests while Claude has not been asked for its list: the built-in one, with no names.
  modelSuggestions: KNOWN_MODELS.map((id) => ({ id, name: null })),
  lastRefreshAt: null,
  refreshNotes: [],
  branding: { name: null, accent: null, logo: null, darkLogo: null, signature: null },
  timeZone: null,
  serverTimeZone: 'UTC',
  capacity: capacityView(),
  ...over,
});

/** What `GET /api/notifications` gives when chat is available and no channel has an address, and no level has channels of its own. */
export const notificationsView = (over: Partial<NotificationsView> = {}): NotificationsView => ({
  available: true,
  slackBotToken: false,
  channels: [
    { name: 'slack', configured: false, updatedAt: null, slackChannel: null },
    { name: 'teams', configured: false, updatedAt: null, slackChannel: null },
  ],
  scopes: [],
  ...over,
});

export interface ApiCall {
  method: string;
  /** Path with its query string, as the screen asked for it. */
  path: string;
  body: unknown;
}

/** A refusal from the server: a status, the message it gives, and a code when it has one. */
export interface Refusal {
  status: number;
  error: string;
  code?: string;
}

const REFUSAL = Symbol('refusal');
/** An answer that is a refusal instead of data, for a route in `fakeApi`. */
export const refuse = (status: number, error: string, code?: string): Refusal => ({ status, error, code, [REFUSAL]: true }) as Refusal;
const isRefusal = (value: unknown): value is Refusal => typeof value === 'object' && value !== null && REFUSAL in value;

/** What a route answers with: data, a refusal, or a function of the request that returns either. A promise keeps the screen loading until it settles. */
export type Answer = unknown | ((call: ApiCall) => unknown);

export interface FakeApi {
  /** Every request made so far, oldest first. */
  calls: ApiCall[];
  /** The requests to one route, e.g. `sent('POST /api/queue/pause')`. */
  sent(route: string): ApiCall[];
  /** Changes what a route answers from now on. */
  answer(route: string, answer: Answer): void;
  /** Requests no route was given for. A test should end with none. */
  unanswered: string[];
}

/**
 * Replaces `fetch` with a table of routes. A key is a method and a path without its
 * query string: `'GET /api/jobs'`. A request to a route that is not in the table is
 * answered with a 500 and listed in `unanswered`.
 */
export function fakeApi(routes: Record<string, Answer> = {}): FakeApi {
  const table = new Map(Object.entries(routes));
  const api: FakeApi = {
    calls: [],
    unanswered: [],
    sent: (route) => api.calls.filter((call) => `${call.method} ${call.path.split('?')[0]}` === route),
    answer: (route, answer) => void table.set(route, answer),
  };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    const call: ApiCall = { method, path, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined };
    api.calls.push(call);
    const route = `${method} ${path.split('?')[0]}`;
    if (!table.has(route)) {
      api.unanswered.push(route);
      return json(500, { error: `The test gave no answer for ${route}.` });
    }
    const configured = table.get(route);
    const answer = await (typeof configured === 'function' ? (configured as (call: ApiCall) => unknown)(call) : configured);
    return isRefusal(answer) ? json(answer.status, { error: answer.error, code: answer.code }) : json(200, answer);
  });
  return api;
}

/**
 * What the Retention card on the Settings screen loads, with nothing set and nothing to
 * remove, for tests of that screen that are about something else. The card's own tests
 * are in `screens/Retention.test.tsx`.
 */
export const RETENTION_ROUTES: Record<string, Answer> = {
  'GET /api/retention': {
    periods: { transcripts: null, jobs: null, webhooks: null, audit: null },
    minimumDays: { transcripts: 7, jobs: 30, webhooks: 7, audit: 90 },
    notes: [],
    lastRun: null,
  } satisfies RetentionView,
  'GET /api/retention/preview': { wouldRemove: { transcripts: 0, jobs: 0, webhooks: 0, audit: 0, workspaces: 0 }, auditHeldBack: 0, heldByHolds: 0 } satisfies RetentionPreview,
};

/** Tamper evidence with nothing checked and nothing exported yet, as a new installation has it. */
export const NOT_CHECKED: AuditIntegrityView = { verification: null, export: { folder: null, lastExport: null, lastRunAt: null, failure: null } };

/**
 * What the tamper-evidence card on the Audit screen loads, for tests of that screen that
 * are about something else. The card's own tests are in `screens/Audit.test.tsx`.
 */
export const INTEGRITY_ROUTES: Record<string, Answer> = { 'GET /api/audit/integrity': NOT_CHECKED };

/** What the Validation card on the Health screen shows, with what the test gives: by default, a factory never validated, with no model that is not exact. */
export const validationView = (over: Partial<ValidationView> = {}): ValidationView => ({ validated: null, lastRun: null, differences: [], notCovered: [], inexactModels: [], ...over });

/**
 * What the Validation card loads, for tests of the Health screen that are about something
 * else. The card's own tests are in `screens/Validation.test.tsx`.
 */
export const VALIDATION_ROUTES: Record<string, Answer> = { 'GET /api/validation': validationView() };

/**
 * What the Claude models card on the Health screen shows, with what the test gives: by default,
 * a list never fetched, so the built-in one, nothing refreshed yet and nothing to warn of.
 */
export const claudeModelsView = (over: Partial<ClaudeModelsView> = {}): ClaudeModelsView => ({
  fetchedAt: null,
  credentialKind: null,
  models: KNOWN_MODELS.map((id) => ({ id, name: null })),
  lastRefresh: null,
  nextRefreshAt: null,
  defaultModel: 'claude-opus-5-5',
  notOffered: [],
  newer: [],
  ...over,
});

/**
 * What the Claude models card loads, for tests of the Health screen that are about something
 * else. The card's own tests are in `screens/ClaudeModels.test.tsx`.
 */
export const CLAUDE_MODELS_ROUTES: Record<string, Answer> = { 'GET /api/claude-models': claudeModelsView() };

/** A promise a test settles by hand, to hold a screen in its loading state. */
export function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/**
 * The explanation behind an Info button, by what it explains ("About: <name>"): the button is
 * pressed, unless its popover is open already, and the popover's text is given.
 */
export async function aboutText(name: string): Promise<string | null> {
  const info = screen.getByRole('button', { name: `About: ${name}` });
  if (info.getAttribute('aria-expanded') !== 'true') {
    await setupUser().click(info);
  }
  return document.getElementById(info.getAttribute('aria-describedby') ?? '')?.textContent ?? null;
}
