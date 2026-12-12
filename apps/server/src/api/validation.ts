// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import {
  brandName,
  BULK_STAGES,
  checkLogo,
  CREDENTIAL_NAMES,
  LOGO_NAMES,
  logoSizeProblem,
  parseAccent,
  parseBrandName,
  parseSignature,
  parseTimeZone,
  UTC,
  type LogoTheme,
  type LogoType,
  JOB_STATUSES,
  MAX_BULK_ITEMS,
  MAX_GUIDANCE_CHARS,
  RETENTION_KINDS,
  retentionPeriodProblem,
  SUITE_JOBS_PARAM,
  tidyJobEnvironment,
  tidyWarmUp,
  type WarmUp,
  suiteJobsShown,
  type RetentionKind,
  type JobStatus,
  type NotifyChannel,
  type UserRole,
  type RepoGuidance,
  type Stage,
} from '@sigil-factory/shared';
import { isUserRole } from '../auth/roles.js';
import { storableReader, type ReaderParts, type StorableReader } from '../credentials/reader.js';
import { storableServicePrincipal, type ServicePrincipalParts, type StorableServicePrincipal } from '../credentials/service-principal.js';
import { isSlackToken, namedCredentialProblem } from '../credentials/validate.js';
import { slackChannelProblem, webhookUrlProblem } from '../notify/messages.js';
import { isRetentionKind } from '../retention/policy.js';
import { isStage } from '../stages/definitions.js';
import { dayToTime } from './export.js';

/**
 * Request validation for the dashboard API, as functions with no I/O. Each takes what
 * arrived (a query string or a JSON body) and returns either the parsed input or the
 * message to answer with. Route handlers call one, then do the work.
 */

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });
const refuse = (error: string): Parsed<never> => ({ ok: false, error });

type Query = Record<string, string | undefined>;
type Body = Record<string, unknown>;

/** A request body as an object, whatever arrived. */
export const bodyOf = (raw: unknown): Body => (raw && typeof raw === 'object' ? (raw as Body) : {});

const text = (value: unknown) => (typeof value === 'string' ? value : undefined);
const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every((entry) => typeof entry === 'string');

// Jobs

export interface JobsQuery {
  status: JobStatus[];
  stage?: Stage;
  project?: string;
  repo?: string;
  text?: string;
  /** Whether the reference suite's jobs are listed: only when the query asks for them. */
  referenceSuite: boolean;
  limit?: number;
  offset?: number;
}

export function parseJobsQuery(query: Query): Parsed<JobsQuery> {
  const status = query.status ? query.status.split(',') : [];
  if (status.some((value) => !(JOB_STATUSES as readonly string[]).includes(value))) {
    return refuse(`Unknown status. Use any of: ${JOB_STATUSES.join(', ')}.`);
  }
  if (query.stage && !isStage(query.stage)) {
    return refuse('Unknown stage.');
  }
  return ok({
    status: status as JobStatus[],
    stage: query.stage as Stage | undefined,
    project: query.project || undefined,
    repo: query.repo || undefined,
    text: query.q,
    referenceSuite: suiteJobsShown(query[SUITE_JOBS_PARAM]),
    limit: query.limit ? Number(query.limit) || undefined : undefined,
    offset: query.offset ? Number(query.offset) || undefined : undefined,
  });
}

/** The sequence number to send events after; zero for anything that is not a number. */
export const parseAfter = (query: { after?: string }) => Number(query.after ?? 0) || 0;

export interface ExportQuery {
  format: 'csv' | 'json';
  /** The days as given, for the audit entry. */
  from?: string;
  to?: string;
  createdFrom?: number;
  createdTo?: number;
}

/**
 * A file export never refuses its query: an unreadable day is ignored and the format falls back to CSV. The days
 * are those of `zone`, the factory's time zone, as Analytics counts them.
 */
export function parseExportQuery(query: Query, zone: string = UTC): ExportQuery {
  return { format: query.format === 'json' ? 'json' : 'csv', from: query.from, to: query.to, createdFrom: dayToTime(query.from, false, zone), createdTo: dayToTime(query.to, true, zone) };
}

// Work items

export function parseStartStage(body: Body): Parsed<{ project: string; workItemId: number; stage: Stage }> {
  const project = text(body.project);
  const workItemId = Number(body.workItemId);
  if (!project || !Number.isInteger(workItemId) || workItemId <= 0 || typeof body.stage !== 'string' || !isStage(body.stage)) {
    return refuse('Give a project, a work item ID and a stage.');
  }
  return ok({ project, workItemId, stage: body.stage });
}

export function parseStartMany(body: Body): Parsed<{ project: string; workItemIds: number[]; stage: Stage }> {
  const project = text(body.project);
  // The same item given twice is started once.
  const ids = Array.isArray(body.workItemIds) ? [...new Set(body.workItemIds.map(Number))] : [];
  if (!project || ids.length === 0 || ids.some((id) => !Number.isInteger(id) || id <= 0) || !(BULK_STAGES as readonly unknown[]).includes(body.stage)) {
    return refuse(`Give a project, a list of work item IDs and a stage (${BULK_STAGES.slice(0, -1).join(', ')} or ${BULK_STAGES.at(-1)}).`);
  }
  if (ids.length > MAX_BULK_ITEMS) {
    return refuse(`At most ${MAX_BULK_ITEMS} work items can be started at once; ${ids.length} were given.`);
  }
  return ok({ project, workItemIds: ids, stage: body.stage as Stage });
}

// Switches

/** A body that carries one true-or-false value under `key`. */
export function parseFlag(body: Body, key: string, message: string): Parsed<boolean> {
  const value = body[key];
  return typeof value === 'boolean' ? ok(value) : refuse(message);
}

export const FLAG_MESSAGES = {
  paused: 'Say whether the queue is paused: true or false.',
} as const;

// Settings

export function parseOrganizationUrl(body: Body): Parsed<string> {
  const url = text(body.url)?.trim();
  return url ? ok(url) : refuse('Give the organization URL, for example https://dev.azure.com/my-org.');
}

export function parseProjectChange(body: Body): Parsed<{ project: string; enabled: boolean }> {
  const project = text(body.project);
  if (!project || typeof body.enabled !== 'boolean') {
    return refuse('Give a project and whether it is enabled.');
  }
  return ok({ project, enabled: body.enabled });
}

/** The repo to remove: one Azure DevOps no longer lists. */
export function parseRepoRemoval(body: Body): Parsed<{ project: string; repo: string }> {
  const project = text(body.project);
  const repo = text(body.repo);
  if (!project || !repo) {
    return refuse('Give the project and the repo to remove.');
  }
  return ok({ project, repo });
}

export interface RepoChange {
  project: string;
  repo: string;
  enabled?: boolean;
  verifyCommands?: string[];
  setupCommands?: string[];
  /** The holdout commands; an empty list clears them, which switches the holdout off. */
  holdoutCommands?: string[];
  /** The holdout folder, without the spaces around it; null clears it. Whether the host can keep it from the agent is checked by the route. */
  holdoutFolder?: string | null;
  /** The environment variables for the repo's jobs, one `NAME=value` line each, tidied; an empty list clears them. */
  jobEnvironment?: string[];
  /** The repo's warm-up, tidied; one with no commands clears it. */
  warmUp?: WarmUp;
  guidance?: RepoGuidance;
}

const WARM_UP_MESSAGE = 'The warm-up must be { commands, keyFiles, paths, build, outputs: lists of text lines, probe: a command or null }.';

/** A warm-up as the dashboard sends it: its commands, and its key files, probe, paths and build, which may be left out. */
function isWarmUpLines(value: unknown): value is { commands: string[]; keyFiles?: string[]; probe?: string | null; paths?: string[]; build?: string[]; outputs?: string[] } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const { commands, keyFiles, probe, paths, build, outputs } = value as Record<string, unknown>;
  const optionalList = (list: unknown) => list === undefined || isStringList(list);
  return isStringList(commands) && optionalList(keyFiles) && optionalList(paths) && optionalList(build) && optionalList(outputs) && (probe === undefined || probe === null || typeof probe === 'string');
}

export function parseRepoChange(body: Body): Parsed<RepoChange> {
  const project = text(body.project);
  const repo = text(body.repo);
  const { verifyCommands, setupCommands, holdoutCommands, holdoutFolder, jobEnvironment, warmUp, guidance, enabled } = body;
  const changes = [enabled, verifyCommands, setupCommands, holdoutCommands, holdoutFolder, jobEnvironment, warmUp, guidance];
  if (!project || !repo || changes.every((change) => change === undefined)) {
    return refuse('Give a project, a repo, and what to change.');
  }
  if (verifyCommands !== undefined && !isStringList(verifyCommands)) {
    return refuse('Verification commands must be a list of text lines.');
  }
  if (setupCommands !== undefined && !isStringList(setupCommands)) {
    return refuse('Setup commands must be a list of text lines.');
  }
  if (holdoutCommands !== undefined && !isStringList(holdoutCommands)) {
    return refuse('Holdout commands must be a list of text lines.');
  }
  if (holdoutFolder !== undefined && holdoutFolder !== null && typeof holdoutFolder !== 'string') {
    return refuse('The holdout folder must be a path, or null for none.');
  }
  if (jobEnvironment !== undefined && !isStringList(jobEnvironment)) {
    return refuse('The environment must be a list of NAME=value lines.');
  }
  const environment = jobEnvironment === undefined ? undefined : tidyJobEnvironment(jobEnvironment);
  if (environment && environment.problems.length > 0) {
    return refuse(environment.problems.join(' '));
  }
  let tidiedWarmUp: WarmUp | undefined;
  if (warmUp !== undefined) {
    if (!isWarmUpLines(warmUp)) {
      return refuse(WARM_UP_MESSAGE);
    }
    const tidied = tidyWarmUp({ commands: warmUp.commands, keyFiles: warmUp.keyFiles ?? [], probe: warmUp.probe ?? null, paths: warmUp.paths ?? [], build: warmUp.build ?? [], outputs: warmUp.outputs ?? [] });
    if (tidied.problems.length > 0) {
      return refuse(tidied.problems.join(' '));
    }
    tidiedWarmUp = tidied.value;
  }
  if (guidance !== undefined && !isGuidance(guidance)) {
    return refuse(GUIDANCE_MESSAGE);
  }
  if (enabled !== undefined && typeof enabled !== 'boolean') {
    return refuse('Enabled must be true or false.');
  }
  // An empty folder is none, as an empty list of commands is.
  const folder = typeof holdoutFolder === 'string' ? holdoutFolder.trim() || null : (holdoutFolder as null | undefined);
  return ok({ project, repo, enabled, verifyCommands, setupCommands, holdoutCommands, holdoutFolder: folder, jobEnvironment: environment?.lines, warmUp: tidiedWarmUp, guidance });
}

/** What the audit log records about a change to a repo. Guidance is recorded by which pieces were written, not their text. */
export function repoChangeDetail(change: RepoChange): Record<string, unknown> {
  return {
    enabled: change.enabled,
    verifyCommands: change.verifyCommands,
    setupCommands: change.setupCommands,
    holdoutCommands: change.holdoutCommands,
    holdoutFolder: change.holdoutFolder,
    jobEnvironment: change.jobEnvironment,
    warmUp: change.warmUp,
    guidance: change.guidance === undefined ? undefined : guidancePieces(change.guidance),
  };
}

const GUIDANCE_MESSAGE = `Guidance is text for every stage ("all") or for one stage, each at most ${MAX_GUIDANCE_CHARS} characters.`;

/** Guidance at any level: an object whose every entry is text within the cap. */
const isGuidance = (value: unknown): value is RepoGuidance =>
  value !== null && typeof value === 'object' && !Array.isArray(value) && Object.values(value).every((entry) => typeof entry === 'string' && entry.length <= MAX_GUIDANCE_CHARS);

/** Which pieces a guidance change wrote, for the audit log: their names, never their text. */
const guidancePieces = (guidance: RepoGuidance) => Object.keys(guidance).join(', ') || 'cleared';

export interface GuidanceChange {
  /** The project whose guidance this is; null for the factory's, which every repo is given. */
  project: string | null;
  guidance: RepoGuidance;
}

/** The factory's guidance, or one project's when the request names a project. A repo's is part of a repo change. */
export function parseGuidanceChange(body: Body): Parsed<GuidanceChange> {
  // A project that is named but empty is a mistake, not a request to write for every repo.
  if (body.project !== undefined && !text(body.project)?.trim()) {
    return refuse('Give the project as its name, or leave it out to write guidance for every repository.');
  }
  if (!isGuidance(body.guidance)) {
    return refuse(GUIDANCE_MESSAGE);
  }
  return ok({ project: text(body.project)?.trim() ?? null, guidance: body.guidance });
}

/** What the audit log records about a change to the factory's or a project's guidance: the level and which pieces were written, not their text. */
export function guidanceChangeDetail(change: GuidanceChange): Record<string, unknown> {
  return { level: change.project === null ? 'factory' : 'project', guidance: guidancePieces(change.guidance) };
}

// The change of a level's scoped settings, the whole factory's included, is read in scoped-settings.ts.

// Retention

/** One kind's retention period: a whole number of days at or above the kind's minimum, or null to keep it forever. */
export function parseRetentionChange(body: Body): Parsed<{ kind: RetentionKind; days: number | null }> {
  const { kind, days } = body;
  if (!isRetentionKind(kind) || (days !== null && typeof days !== 'number')) {
    return refuse(`Give a kind (${RETENTION_KINDS.join(', ')}) and days: a number of days, or null to keep them forever.`);
  }
  const problem = retentionPeriodProblem(kind, days);
  return problem ? refuse(`${problem} Nothing was changed.`) : ok({ kind, days });
}

// Audit and analytics

export interface AuditFilter {
  text?: string;
  who?: 'people' | 'factory';
  from?: number;
  to?: number;
}

/** The audit log's filters. The days are those of `zone`, the factory's time zone. */
export function parseAuditFilter(query: Query, zone: string = UTC): AuditFilter {
  return {
    text: query.q,
    who: query.who === 'people' || query.who === 'factory' ? query.who : undefined,
    from: dayToTime(query.from, false, zone),
    to: dayToTime(query.to, true, zone),
  };
}

export const parseAuditPage = (query: Query) => ({ limit: Number(query.limit) || 50, offset: Number(query.offset) || 0 });

/** How many days of analytics to show: 14 unless asked, and between 1 and 90. */
export const parseAnalyticsDays = (query: { days?: string }) => Math.min(Math.max(Number(query.days) || 14, 1), 90);

// Users

export function parseNewUser(body: Body): Parsed<{ username: string; password: string; role: UserRole }> {
  if (typeof body.username !== 'string' || typeof body.password !== 'string' || !isUserRole(body.role)) {
    return refuse('Give a username, a password and a role (admin, operator or viewer).');
  }
  return ok({ username: body.username, password: body.password, role: body.role });
}

export const parseRole = (body: Body): Parsed<UserRole> => (isUserRole(body.role) ? ok(body.role) : refuse('Give a role: admin, operator or viewer.'));

export const parseNewPassword = (body: Body): Parsed<string> => (typeof body.password === 'string' ? ok(body.password) : refuse('Give the new password.'));

// Credentials

/** The last instant of a `YYYY-MM-DD` day in UTC, or undefined when the text is not a real day. */
export function endOfDay(day: string): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    return undefined;
  }
  const time = Date.parse(`${day}T23:59:59Z`);
  return Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== day ? undefined : time;
}

/** A credential to store: its value, trimmed, and when it expires if a day was given. `name` is the credential's, whose own form the value must have. */
export function parseCredential(body: Body, name = ''): Parsed<{ value: string; expiresAt: number | null }> {
  const value = typeof body.value === 'string' ? body.value.trim() : '';
  const problem = namedCredentialProblem(name, value);
  if (problem) {
    return refuse(`${problem} Nothing was stored.`);
  }
  let expiresAt: number | null = null;
  if (body.expiresOn !== undefined && body.expiresOn !== null && body.expiresOn !== '') {
    if (isSlackToken(name)) {
      // A bot token expires only when the app turns token rotation on, and the factory does not follow a rotated token. An app-level token does not expire.
      return refuse(`A Slack ${name === CREDENTIAL_NAMES.slackBotToken ? 'bot' : 'app-level'} token does not expire, so it takes no expiry date. Nothing was stored.`);
    }
    const parsed = typeof body.expiresOn === 'string' ? endOfDay(body.expiresOn) : undefined;
    if (parsed === undefined) {
      return refuse('Give the expiry date as YYYY-MM-DD, or leave it empty. Nothing was stored.');
    }
    expiresAt = parsed;
  }
  return ok({ value, expiresAt });
}

/**
 * The service principal to store: the tenant and client IDs, and either a client secret
 * with the day it expires if one was given, or the certificate and its private key as PEM.
 * Checked as the admin command checks it; no refusal contains any part of a secret.
 */
export function parseServicePrincipal(body: Body, now: number): Parsed<StorableServicePrincipal> {
  const parts = servicePrincipalParts(body);
  if (!parts.ok) {
    return parts;
  }
  const storable = storableServicePrincipal(parts.value, now);
  return 'problem' in storable ? refuse(`${storable.problem} Nothing was stored.`) : ok(storable);
}

/** The parts of a service principal a request gives, before they are checked. */
function servicePrincipalParts(body: Body): Parsed<ServicePrincipalParts> {
  const text = (key: string) => (typeof body[key] === 'string' ? (body[key] as string) : '');
  const ids = { tenantId: text('tenantId'), clientId: text('clientId') };
  if (body.method === 'secret') {
    let secretExpiresAt: number | null = null;
    if (body.secretExpiresOn !== undefined && body.secretExpiresOn !== null && body.secretExpiresOn !== '') {
      const parsed = typeof body.secretExpiresOn === 'string' ? endOfDay(body.secretExpiresOn) : undefined;
      if (parsed === undefined) {
        return refuse('Give the day the client secret expires as YYYY-MM-DD, or leave it empty. Nothing was stored.');
      }
      secretExpiresAt = parsed;
    }
    return ok({ ...ids, method: 'secret', secret: text('secret'), secretExpiresAt });
  }
  if (body.method === 'certificate') {
    return ok({ ...ids, method: 'certificate', pem: text('certificate') });
  }
  return refuse('Say how the app proves who it is: with a client secret ("secret") or a certificate ("certificate"). Nothing was stored.');
}

/**
 * The reader credential to store: a personal access token (`kind: "pat"`, with `value` and
 * `expiresOn` as any token has them), or a service principal (`kind: "service-principal"`, with
 * the parts the factory's own takes). Checked as the admin command checks it; no refusal
 * contains any part of a secret.
 */
export function parseReader(body: Body, now: number): Parsed<StorableReader> {
  let parts: ReaderParts;
  if (body.kind === 'pat') {
    const token = parseCredential(body);
    if (!token.ok) {
      return token;
    }
    parts = { kind: 'pat', token: token.value.value, expiresAt: token.value.expiresAt };
  } else if (body.kind === 'service-principal') {
    const principal = servicePrincipalParts(body);
    if (!principal.ok) {
      return principal;
    }
    parts = { kind: 'service-principal', ...principal.value };
  } else {
    return refuse('Say which kind of reader it is: a personal access token ("pat") or a service principal ("service-principal"). Nothing was stored.');
  }
  const storable = storableReader(parts, now);
  return 'problem' in storable ? refuse(`${storable.problem} Nothing was stored.`) : ok(storable);
}

// Notifications

/**
 * Where a level's channel is to post: a webhook address (`url`), or for Slack a Slack app
 * channel by its ID (`channelId`), each trimmed; null (`url: null`) to remove whichever the
 * level has.
 */
export type ChannelTarget = { kind: 'webhook'; url: string } | { kind: 'slack-app'; channelId: string } | null;

export function parseChannelTarget(channel: NotifyChannel, body: Body): Parsed<ChannelTarget> {
  if ('channelId' in body) {
    if (channel !== 'slack') {
      return refuse('Only Slack has app channels; give a webhook address for this channel. Nothing was stored.');
    }
    if (typeof body.channelId !== 'string') {
      return refuse("Give the Slack channel's ID. Nothing was stored.");
    }
    const channelId = body.channelId.trim();
    const problem = slackChannelProblem(channelId);
    return problem ? refuse(`${problem} Nothing was stored.`) : ok({ kind: 'slack-app', channelId });
  }
  const { url } = body;
  if (url !== null && typeof url !== 'string') {
    return refuse('Give the webhook address, or null to remove it.');
  }
  if (url === null) {
    return ok(null);
  }
  const problem = webhookUrlProblem(channel, url.trim());
  return problem ? refuse(`${problem} Nothing was stored.`) : ok({ kind: 'webhook', url: url.trim() });
}

/** The project or repo a notification request names, as given; undefined for the factory's own channel. */
export function parseScope(body: Body): { project: string; repo: string | null } | undefined {
  const project = typeof body.project === 'string' ? body.project.trim() : '';
  const repo = typeof body.repo === 'string' ? body.repo.trim() : '';
  return project ? { project, repo: repo || null } : undefined;
}

// Azure DevOps service hooks

/** What a service-hook delivery is about. Nothing in it is trusted beyond its type and the work item's number. */
export function parseHookEvent(raw: unknown): { eventType: string; resource: string | null } {
  const body = bodyOf(raw) as { eventType?: unknown; resource?: { id?: unknown; workItemId?: unknown } };
  const eventType = typeof body.eventType === 'string' ? body.eventType.slice(0, 100) : 'unknown';
  const workItemId = body.resource?.workItemId ?? body.resource?.id;
  return { eventType, resource: typeof workItemId === 'number' ? String(workItemId) : null };
}

// Branding

export interface BrandingChange {
  /** Null puts the name back to Sigil Factory. */
  name: string | null;
  /** `#RRGGBB`, or null for the built-in colour. */
  accent: string | null;
  /** The line under the factory's comments in Azure DevOps, or null for none. Absent when the request does not give one, which leaves it as it is. */
  signature?: string | null;
}

/**
 * The name, the accent colour and the signature a request sets. Each is text, or null (or
 * empty) for the default. The name and the colour must be given. The signature may be
 * left out, which leaves it as it is, so that a request written before there was a
 * signature cannot clear one.
 */
export function parseBrandingChange(body: Body): Parsed<BrandingChange> {
  const given = (value: unknown) => value === null || typeof value === 'string';
  if (!given(body.name) || !given(body.accent)) {
    return refuse('Give the name and the accent colour, each as text or as null for the default.');
  }
  if (body.signature !== undefined && !given(body.signature)) {
    return refuse('Give the signature as text, or as null for none.');
  }
  const name = parseBrandName((body.name as string | null) ?? '');
  if (!name.ok) {
    return refuse(name.error);
  }
  const accent = parseAccent((body.accent as string | null) ?? '');
  if (!accent.ok) {
    return refuse(accent.error);
  }
  if (body.signature === undefined) {
    return ok({ name: name.value, accent: accent.value });
  }
  const signature = parseSignature((body.signature as string | null) ?? '');
  if (!signature.ok) {
    return refuse(signature.error);
  }
  return ok({ name: name.value, accent: accent.value, signature: signature.value });
}

const said = (value: string | null, unset: string) => value ?? unset;

/** What is recorded about a deployment's branding: the name, the colour and, where the caller holds it, the signature. */
export interface BrandingRecord {
  name: string | null;
  accent: string | null;
  signature?: string | null;
}

/**
 * What the audit log records about a change of name, colour or signature: each one that
 * changed, old to new. Empty when nothing changed.
 */
export function brandingChangeDetail(before: BrandingRecord, after: BrandingRecord): Record<string, string> {
  const detail: Record<string, string> = {};
  if (before.name !== after.name) {
    detail.name = `from ${brandName(before.name)} to ${brandName(after.name)}`;
  }
  if (before.accent !== after.accent) {
    detail.accent = `from ${said(before.accent, 'the default')} to ${said(after.accent, 'the default')}`;
  }
  if ((before.signature ?? null) !== (after.signature ?? null)) {
    detail.signature = `from ${said(before.signature ?? null, 'none')} to ${said(after.signature ?? null, 'none')}`;
  }
  return detail;
}

/** The factory's time zone a request sets, under `timeZone`: an IANA name, or UTC, with the case of its IANA name. */
export function parseTimeZoneChange(body: Body): Parsed<string> {
  if (typeof body.timeZone !== 'string') {
    return refuse('Give the time zone as text under "timeZone", for example America/New_York, or UTC.');
  }
  const zone = parseTimeZone(body.timeZone);
  return zone.ok ? ok(zone.value) : refuse(`${zone.error} Nothing was changed.`);
}

/**
 * The logo of `theme` a request carries, as base64 under `image`. What kind of image it is
 * comes from its own first bytes; nothing the request says about it is believed. The size
 * is checked on the image's bytes, not on the text that carries them. Both logos are held to
 * the same rules; a refusal names the one it is about.
 */
export function parseLogoUpload(body: Body, theme: LogoTheme): Parsed<{ type: LogoType; bytes: Buffer }> {
  const image = text(body.image);
  if (image === undefined || image.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(image)) {
    return refuse(`Give the ${LOGO_NAMES[theme]} as base64 under "image".`);
  }
  // Refused by its length before it is decoded, so an oversized upload costs nothing.
  const tooBig = logoSizeProblem(Math.floor((image.length / 4) * 3) - (image.endsWith('==') ? 2 : image.endsWith('=') ? 1 : 0), theme);
  if (tooBig) {
    return refuse(tooBig);
  }
  const bytes = Buffer.from(image, 'base64');
  const checked = checkLogo(bytes, theme);
  return checked.ok ? ok({ type: checked.value, bytes }) : refuse(checked.error);
}
