// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RecordSubject } from '@sigil-factory/shared';
import { and, asc, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import type { CredentialStore } from '../credentials/store.js';
import type { AuditLog } from '../db/audit.js';
import type { Db } from '../db/client.js';
import { JobRepository, textSha256 } from '../db/jobs.js';
import { PullRequestRecords } from '../db/pull-requests.js';
import { auditLog, credentials, factoryPullRequests, type JobEventRow } from '../db/schema.js';
import { messageOf } from '../errors.js';
import type { PlanItemGateway, PullRequestGateway } from '../orchestrator/ports.js';
import { FALLBACK_TYPE, PLAN_ITEM_TAG } from '../stages/plan-items.js';
import {
  assembleRecord,
  credentialProblem,
  exportAuditDetail,
  factoryVersionFrom,
  jobsOfPullRequest,
  nothingForSubject,
  pullRequestTarget,
  RECORD_EXPORTED_ACTION,
  recordFileName,
  recordText,
  secretValues,
  subjectTarget,
  type AzureDevOpsRead,
  type FactoryVersion,
  type RecordInput,
  type StoredSecret,
} from './record.js';

/**
 * Exports the complete record of a work item or of a pull request the factory opened: reads
 * what it is made of, has `record.ts` put it together and check it for stored credentials,
 * and hashes the bytes. The dashboard's route and the admin command both come here, and each
 * records the export in the audit log with `recordExported` once the file has gone out.
 */

/** Where the install package (`sigil-factory-package.json`) and the root `package.json` are: the root of the checkout or of the installed folder. */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

/** The factory's version and commit: from the install package, or the version alone from `package.json` in a checkout. */
export function readFactoryVersion(root: string = ROOT): FactoryVersion {
  const read = (file: string): unknown => {
    try {
      return JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
    } catch {
      // Not there: a checkout has no install package.
      return null;
    }
  };
  return factoryVersionFrom(read('sigil-factory-package.json'), read('package.json'));
}

let running: FactoryVersion | null = null;
/** The running factory's version and commit, read the first time they are asked for. */
export const factoryVersion = () => (running ??= readFactoryVersion());

/** Where a record reads Azure DevOps from: the work items plans are kept in, and the pull requests. */
export interface RecordAzureDevOpsSource {
  gateway: Pick<PlanItemGateway, 'childrenOfType' | 'changes'> & Pick<PullRequestGateway, 'getState'>;
  /** The plan work item type the project's settings name. */
  planType(project: string): Promise<string> | string;
}

export interface RecordSources {
  db: Db;
  /** Decrypts the stored credentials for the check. Null when there is no master key: then a stored credential cannot be checked, and the export is refused. */
  credentials: CredentialStore | null;
  /**
   * Azure DevOps, for the plans' work items and the pull requests as they are now; or why it
   * cannot be read, which the record then says. Left out, the record says it was not read.
   */
  azureDevOps?: RecordAzureDevOpsSource | { unavailable: string };
  now?: () => number;
  /** The factory's version and commit; read from the install package without it. */
  factoryVersion?: () => FactoryVersion;
}

/** A record ready to go out: the file and what is known of it. */
export interface PreparedRecord {
  subject: RecordSubject;
  fileName: string;
  sha256: string;
  bytes: number;
  content: string;
  jobs: number;
}

export type Prepared = { ok: true; record: PreparedRecord } | { ok: false; status: 404 | 409; error: string };

/**
 * Every stored credential's values, decrypted here and never logged or kept, for the check;
 * a credential that cannot be read is named with why.
 */
export async function storedSecrets(db: Db, store: CredentialStore | null): Promise<StoredSecret[]> {
  const rows = await db.select({ name: credentials.name }).from(credentials).orderBy(asc(credentials.name));
  const secrets: StoredSecret[] = [];
  for (const { name } of rows) {
    if (!store) {
      secrets.push({ name, unreadable: 'no master key is configured' });
      continue;
    }
    try {
      const value = await store.get(name);
      if (value !== null) {
        secrets.push({ name, values: secretValues(name, value) });
      }
    } catch (error) {
      // The message says which credential and why, never its value.
      secrets.push({ name, unreadable: messageOf(error) });
    }
  }
  return secrets;
}

/**
 * What Azure DevOps holds of the change now: the work item's plans, of the project's plan type
 * and the Tasks a plan fell back to, each with its whole history, and each pull request's state
 * with its reviewers and who closed it. Anything that cannot be read makes the read fail as a
 * whole, and the record says why.
 */
async function readAzureDevOps(source: RecordSources['azureDevOps'], workItem: { project: string; id: number }, pullRequests: { project: string; repo: string; pullRequestId: number }[], now: number): Promise<AzureDevOpsRead | undefined> {
  if (!source) {
    return undefined;
  }
  if ('unavailable' in source) {
    return { read: false, why: `Azure DevOps was not read: ${source.unavailable}` };
  }
  try {
    const type = await source.planType(workItem.project);
    const kept = [...(await source.gateway.childrenOfType(workItem.project, workItem.id, type))];
    if (type.toLowerCase() !== FALLBACK_TYPE.toLowerCase()) {
      kept.push(...(await source.gateway.childrenOfType(workItem.project, workItem.id, FALLBACK_TYPE)).filter((task) => task.tags.some((tag) => tag.toLowerCase() === PLAN_ITEM_TAG)));
    }
    const plans = [];
    for (const item of kept) {
      plans.push({ item, changes: await source.gateway.changes(workItem.project, item.id) });
    }
    const states = [];
    for (const location of pullRequests) {
      states.push({ ...location, state: await source.gateway.getState(location) });
    }
    return { read: true, at: now, plans, pullRequests: states };
  } catch (error) {
    return { read: false, why: `Azure DevOps could not be read, so the plans' history and the pull requests' reviewers are not in the record: ${messageOf(error)}` };
  }
}

/** What the record is made of, or null when the factory has nothing for the subject. */
async function gather(db: Db, subject: RecordSubject): Promise<Omit<RecordInput, 'factory' | 'exportedAt' | 'exportedBy'> | null> {
  const jobRepository = new JobRepository(db);
  let input: Pick<RecordInput, 'jobs' | 'pullRequest' | 'pullRequests'>;
  if ('workItemId' in subject) {
    const jobs = await jobRepository.listForWorkItem(subject.project, subject.workItemId);
    if (jobs.length === 0) {
      return null;
    }
    const pullRequests = await db
      .select({ project: factoryPullRequests.project, repo: factoryPullRequests.repo, pullRequestId: factoryPullRequests.pullRequestId })
      .from(factoryPullRequests)
      .where(and(eq(factoryPullRequests.project, subject.project), eq(factoryPullRequests.workItemId, subject.workItemId)));
    input = { jobs, pullRequests };
  } else {
    const pullRequest = await new PullRequestRecords(db).get(subject);
    if (!pullRequest) {
      return null;
    }
    input = { jobs: jobsOfPullRequest(pullRequest, await jobRepository.listForWorkItem(pullRequest.project, pullRequest.workItemId)), pullRequest, pullRequests: [] };
  }
  const events = new Map<string, JobEventRow[]>();
  for (const job of input.jobs) {
    events.set(job.id, await jobRepository.listEvents(job.id));
  }
  const texts = await jobRepository.texts(input.jobs.flatMap((job) => [job.instructionsSha256, job.taskSha256]));
  // Every entry that may be about the subject; `auditAbout` decides which are.
  const ids = input.jobs.map((job) => job.id);
  const targets = [subjectTarget(subject), ...input.pullRequests.map(pullRequestTarget), ...ids];
  const detail = (field: string) => sql`json_extract(${auditLog.detail}, ${`$.${field}`})`;
  const conditions: SQL[] = [inArray(auditLog.target, targets)];
  if (ids.length > 0) {
    conditions.push(inArray(detail('job'), ids), inArray(detail('newJob'), ids));
  }
  if ('workItemId' in subject) {
    conditions.push(sql`${detail('workItemId')} = ${subject.workItemId}`);
  }
  const audit = await db.select().from(auditLog).where(or(...conditions)).orderBy(asc(auditLog.id));
  return { subject, ...input, events, texts, audit };
}

/**
 * The record of the subject, put together, checked and hashed, or why it cannot be given: the
 * factory has nothing for the subject (404), or a stored credential's value is in it or a
 * credential could not be read for the check (409).
 */
export async function prepareRecord(sources: RecordSources, subject: RecordSubject, actor: string): Promise<Prepared> {
  const gathered = await gather(sources.db, subject);
  if (!gathered) {
    return { ok: false, status: 404, error: nothingForSubject(subject) };
  }
  const exportedAt = (sources.now ?? Date.now)();
  const workItem = 'workItemId' in subject ? { project: subject.project, id: subject.workItemId } : { project: subject.project, id: gathered.pullRequest!.workItemId };
  const pullRequests = 'workItemId' in subject ? gathered.pullRequests : [{ project: subject.project, repo: subject.repo, pullRequestId: subject.pullRequestId }];
  const azureDevOps = await readAzureDevOps(sources.azureDevOps, workItem, pullRequests, exportedAt);
  const record = assembleRecord({ ...gathered, factory: (sources.factoryVersion ?? factoryVersion)(), exportedAt, exportedBy: actor, azureDevOps });
  const content = recordText(record);
  const problem = credentialProblem(content, await storedSecrets(sources.db, sources.credentials));
  if (problem) {
    return { ok: false, status: 409, error: problem };
  }
  const sha256 = textSha256(content);
  return { ok: true, record: { subject, fileName: recordFileName(subject, sha256), sha256, bytes: Buffer.byteLength(content, 'utf8'), content, jobs: record.jobs.length } };
}

/** Records in the audit log who exported which record, and its hash and size. */
export async function recordExported(audit: AuditLog, actor: string, record: PreparedRecord): Promise<void> {
  await audit.record({ actor, action: RECORD_EXPORTED_ACTION, target: subjectTarget(record.subject), detail: exportAuditDetail(record.subject, record) });
}
