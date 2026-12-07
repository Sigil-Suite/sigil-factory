// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { and, eq, getTableColumns, inArray, isNotNull, isNull, notInArray, type SQLWrapper } from 'drizzle-orm';
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { appendAuditEntry, FACTORY_ACTOR } from '../audit/writer.js';
import { scopeOfWebhookName, webhookUrlName } from '../notify/notifier.js';
import { formerNamesAfter, type KnownEntry } from '../orchestrator/renames.js';
import type { Db, DbTransaction } from './client.js';
import {
  credentials,
  factoryPullRequests,
  factoryPushes,
  featureProposals,
  featureRuns,
  jobs,
  projects,
  referenceRunItems,
  referenceRuns,
  repos,
  settingOverrides,
  slackChannels,
  slackMessages,
  slackPlanApprovals,
  slackThreads,
} from './schema.js';

/** A project as discovery compares it with Azure DevOps: its name and ID, and its repos'. */
export interface KnownProject extends KnownEntry {
  repos: KnownEntry[];
}

/** Moves a credential to another name inside a transaction; `CredentialStore.renameWithin`. */
export interface CredentialMover {
  renameWithin(within: DbTransaction, from: string, to: string): Promise<boolean>;
}

/** What became of a rename: made, or left for a later refresh because a job in the project or repo is running. */
export type RenameOutcome = 'renamed' | 'waiting';

/**
 * Every table that keeps a project's name, by its project column, and, for those that keep a
 * repo's too, by its repo column. A rename changes them all, so a table added with a project
 * or repo column is added here. Kept for good or not, each is renamed: a job's history, the
 * pull requests the factory watches, the branches it pushed, its Feature runs and their stories' proposals, Slack's threads and channels, the
 * reference suite's runs.
 */
const NAMED: { project: SQLiteColumn; repo?: SQLiteColumn }[] = [
  { project: repos.project, repo: repos.name },
  { project: settingOverrides.project, repo: settingOverrides.repo },
  { project: jobs.project, repo: jobs.repo },
  { project: factoryPullRequests.project, repo: factoryPullRequests.repo },
  { project: factoryPushes.project, repo: factoryPushes.repo },
  { project: featureRuns.project, repo: featureRuns.repo },
  { project: featureProposals.project },
  { project: referenceRuns.project, repo: referenceRuns.repo },
  { project: referenceRunItems.project, repo: referenceRunItems.repo },
  { project: slackChannels.project, repo: slackChannels.repo },
  { project: slackThreads.project },
  { project: slackMessages.project },
  { project: slackPlanApprovals.project },
];

/** A `set` that gives `column` the value `to`, by the column's key in its table, which is not always its name in SQL. */
function assign(column: SQLiteColumn, to: string): Record<string, string> {
  const key = Object.entries(getTableColumns(column.table as SQLiteTable)).find(([, each]) => each === column)?.[0];
  if (!key) {
    throw new Error(`The column ${column.name} is not in its table`);
  }
  return { [key]: to };
}

/**
 * What discovery needs of the database to follow projects and repos renamed in Azure DevOps:
 * the projects and repos the factory knows, with their IDs, and the changes `directoryChanges`
 * (`orchestrator/renames.ts`) decides on. A rename is one transaction: the project's or repo's
 * row, everything kept under its name (`NAMED`), the webhook addresses stored for it, and the
 * audit entry, all together or none.
 */
export class DirectoryRecords {
  constructor(
    private readonly db: Db,
    private readonly credentials: CredentialMover | null,
    private readonly now: () => number = Date.now,
  ) {}

  async known(): Promise<KnownProject[]> {
    const [projectRows, repoRows] = await Promise.all([
      this.db.select({ name: projects.name, adoId: projects.adoId }).from(projects),
      this.db.select({ project: repos.project, name: repos.name, adoId: repos.adoId }).from(repos),
    ]);
    return projectRows.map((project) => ({
      ...project,
      repos: repoRows.filter((repo) => repo.project === project.name).map(({ name, adoId }) => ({ name, adoId })),
    }));
  }

  async identifyProject(name: string, adoId: string): Promise<void> {
    await this.db.update(projects).set({ adoId, updatedAt: this.now() }).where(eq(projects.name, name));
  }

  async identifyRepo(project: string, name: string, adoId: string): Promise<void> {
    await this.db
      .update(repos)
      .set({ adoId, updatedAt: this.now() })
      .where(and(eq(repos.project, project), eq(repos.name, name)));
  }

  /** Records a new project with its ID, unless the factory has one of that name already. */
  async addProject(name: string, adoId: string): Promise<void> {
    const timestamp = this.now();
    await this.db.insert(projects).values({ name, adoId, createdAt: timestamp, updatedAt: timestamp }).onConflictDoNothing();
  }

  /** Records a new repo with its ID, unless the project has one of that name already. */
  async addRepo(project: string, name: string, adoId: string): Promise<void> {
    const timestamp = this.now();
    await this.db.insert(repos).values({ project, name, adoId, createdAt: timestamp, updatedAt: timestamp }).onConflictDoNothing();
  }

  /**
   * Records which of a project's repos Azure DevOps no longer lists (`missingNames`): each named
   * in `missing` is marked from now, unless it was marked already and keeps the time it was first
   * found missing; every other repo of the project is listed again, so its mark is cleared.
   */
  async markMissing(project: string, missing: readonly string[]): Promise<void> {
    const timestamp = this.now();
    const inProject = eq(repos.project, project);
    if (missing.length > 0) {
      await this.db
        .update(repos)
        .set({ missingSince: timestamp, updatedAt: timestamp })
        .where(and(inProject, inArray(repos.name, [...missing]), isNull(repos.missingSince)));
    }
    await this.db
      .update(repos)
      .set({ missingSince: null, updatedAt: timestamp })
      .where(and(inProject, isNotNull(repos.missingSince), ...(missing.length > 0 ? [notInArray(repos.name, [...missing])] : [])));
  }

  /**
   * Renames a project and everything kept under its name. The row is copied under the new name
   * and the old one removed, since its repos and overrides refer to it by name; nothing else
   * about it changes, so it stays switched on or off as it was.
   */
  async renameProject(from: string, to: string, adoId: string): Promise<RenameOutcome> {
    return this.db.transaction(async (tx) => {
      if (await this.running(tx, eq(jobs.project, from))) {
        return 'waiting';
      }
      const [row] = await tx.select().from(projects).where(eq(projects.name, from));
      if (!row) {
        return 'renamed';
      }
      // The ID moves with the row; it is unique, so the old row gives it up first.
      await tx.update(projects).set({ adoId: null }).where(eq(projects.name, from));
      await tx.insert(projects).values({ ...row, name: to, adoId, formerNames: formerNamesAfter(row.formerNames ?? [], from, to), updatedAt: this.now() });
      for (const table of NAMED) {
        await tx.update(table.project.table).set(assign(table.project, to)).where(eq(table.project, from));
      }
      await tx.delete(projects).where(eq(projects.name, from));
      await this.moveWebhooks(tx, (scope) => (scope.project === from ? { project: to, repo: scope.repo } : null));
      await appendAuditEntry(tx, { at: this.now(), actor: FACTORY_ACTOR, action: 'factory.rename', target: to, detail: { kind: 'project', from, adoId } });
      return 'renamed';
    });
  }

  /** Renames a repo and everything kept under its name. */
  async renameRepo(project: string, from: string, to: string, adoId: string): Promise<RenameOutcome> {
    return this.db.transaction(async (tx) => {
      if (await this.running(tx, and(eq(jobs.project, project), eq(jobs.repo, from))!)) {
        return 'waiting';
      }
      const [row] = await tx
        .select({ formerNames: repos.formerNames })
        .from(repos)
        .where(and(eq(repos.project, project), eq(repos.name, from)));
      if (!row) {
        return 'renamed';
      }
      for (const table of NAMED) {
        if (table.repo) {
          await tx
            .update(table.project.table)
            .set(assign(table.repo, to))
            .where(and(eq(table.project, project), eq(table.repo, from)));
        }
      }
      await tx
        .update(repos)
        .set({ adoId, formerNames: formerNamesAfter(row.formerNames ?? [], from, to), updatedAt: this.now() })
        .where(and(eq(repos.project, project), eq(repos.name, to)));
      await this.moveWebhooks(tx, (scope) => (scope.project === project && scope.repo === from ? { project, repo: to } : null));
      await appendAuditEntry(tx, { at: this.now(), actor: FACTORY_ACTOR, action: 'factory.rename', target: `${project}/${to}`, detail: { kind: 'repo', from, adoId } });
      return 'renamed';
    });
  }

  private async running(tx: DbTransaction, where: SQLWrapper): Promise<boolean> {
    const [found] = await tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.status, 'running'), where))
      .limit(1);
    return found !== undefined;
  }

  /**
   * Moves the Slack and Teams webhook addresses stored for a level to its new name. One stored
   * with another master key cannot be opened, so it stays under the old name: the Notifications
   * screen shows it there, to be entered again.
   */
  private async moveWebhooks(tx: DbTransaction, renamed: (scope: { project: string; repo: string | null }) => { project: string; repo: string | null } | null): Promise<void> {
    if (!this.credentials) {
      return;
    }
    for (const { name } of await tx.select({ name: credentials.name }).from(credentials)) {
      const scope = scopeOfWebhookName(name);
      const to = scope ? renamed(scope) : null;
      if (scope && to) {
        await this.credentials.renameWithin(tx, name, webhookUrlName(scope.channel, { project: to.project, repo: to.repo ?? undefined }));
      }
    }
  }
}
