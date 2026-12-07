// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { DirectoryRecords, KnownProject } from '../db/renames.js';
import type { Logger } from '../logger.js';
import { Periodic } from './periodic.js';
import { conflictNote, directoryChanges, missingNames, type DirectoryChange, type ListedEntry } from './renames.js';

/** Where the list of projects and repos comes from; Azure DevOps in production. */
export interface DirectorySource {
  listProjects(): Promise<ListedEntry[]>;
  listRepos(project: string): Promise<(ListedEntry & { disabled: boolean })[]>;
}

/** What discovery records in the database: `DirectoryRecords`. */
export type DirectoryStore = Pick<DirectoryRecords, 'known' | 'identifyProject' | 'identifyRepo' | 'addProject' | 'addRepo' | 'renameProject' | 'renameRepo' | 'markMissing'>;

export interface DiscoveryResult {
  projects: number;
  repos: number;
  /** Projects whose repos could not be listed, or 1 if the project list itself failed. */
  errors: number;
  /** Projects and repos renamed in the factory because they were renamed in Azure DevOps. */
  renamed: number;
  /** Repos the factory has that Azure DevOps no longer lists, in the projects that were listed. Settings offers to remove them. */
  missing: number;
  /** Renames not made, each a sentence for the Settings screen: one waiting for a running job, or one whose new name the factory has already. */
  notes: string[];
  finishedAt: number;
}

/**
 * Keeps the factory's list of projects and repos in step with Azure DevOps, on demand and on a
 * schedule. It knows each by its Azure DevOps ID, so a project or repo renamed there is renamed
 * here, with its settings and history (`db/renames.ts`). Otherwise it only adds: new projects
 * and repos arrive switched off, and nothing that disappears from Azure DevOps is removed, so
 * its settings and job history stay intact. A repo that disappears is marked missing instead,
 * and Settings offers to remove it (`SettingsRepository.removeMissingRepo`).
 */
export class Discovery {
  private readonly refreshes = new Periodic(() => this.run());
  private last: DiscoveryResult | null = null;

  constructor(
    private readonly source: DirectorySource,
    private readonly store: DirectoryStore,
    private readonly logger: Logger,
    private readonly now: () => number = Date.now,
  ) {}

  /** The outcome of the most recent completed refresh, for the settings screen. */
  get lastResult(): DiscoveryResult | null {
    return this.last;
  }

  start(intervalMs: number): void {
    this.refreshes.start(intervalMs);
  }

  /** Stops the schedule and waits for a refresh that is under way. */
  async stop(): Promise<void> {
    await this.refreshes.stop();
  }

  /** Refreshes now. If a refresh is already running, returns that one. */
  refresh(): Promise<DiscoveryResult> {
    return this.refreshes.run();
  }

  private async run(): Promise<DiscoveryResult> {
    const result: DiscoveryResult = { projects: 0, repos: 0, errors: 0, renamed: 0, missing: 0, notes: [], finishedAt: 0 };
    let listed: ListedEntry[] = [];
    try {
      listed = await this.source.listProjects();
      await this.apply(directoryChanges(await this.store.known(), listed), null, result);
    } catch (error) {
      result.errors += 1;
      this.logger.error({ err: error }, 'could not list the projects in Azure DevOps');
    }

    for (const project of listed) {
      try {
        // The project as the factory has it now, by its ID: under its new name once renamed, or its old one while the rename waits.
        const known = await this.knownAs(project);
        if (!known) {
          continue;
        }
        result.projects += 1;
        const repos = await this.source.listRepos(project.name);
        await this.apply(directoryChanges(known.repos, repos), known.name, result);
        // Only from a listing that succeeded: a project whose repos could not be listed marks none missing.
        const missing = missingNames(known.repos, repos);
        await this.store.markMissing(known.name, missing);
        result.missing += missing.length;
        for (const repo of repos.filter((each) => !each.disabled)) {
          if (!known.repos.some((each) => each.adoId === repo.id)) {
            await this.store.addRepo(known.name, repo.name, repo.id);
          }
          result.repos += 1;
        }
      } catch (error) {
        result.errors += 1;
        this.logger.error({ err: error, project: project.name }, 'could not list the repos of the project');
      }
    }

    result.finishedAt = this.now();
    this.last = result;
    this.logger.info({ ...result }, 'project and repo discovery finished');
    return result;
  }

  /** The project the factory has for `project`, added if it is new; null when its name is taken by another the factory has. */
  private async knownAs(project: ListedEntry): Promise<KnownProject | null> {
    const find = async () => (await this.store.known()).find((each) => each.adoId === project.id) ?? null;
    const found = await find();
    if (found) {
      return found;
    }
    await this.store.addProject(project.name, project.id);
    const added = await find();
    if (!added) {
      this.logger.warn({ project: project.name }, 'a project of that name is already known by another ID; its repos are not listed');
    }
    return added;
  }

  /** Makes the changes to the projects (`project` null) or to one project's repos. */
  private async apply(changes: DirectoryChange[], project: string | null, result: DiscoveryResult): Promise<void> {
    for (const change of changes) {
      if (change.kind === 'identify') {
        await (project === null ? this.store.identifyProject(change.name, change.adoId) : this.store.identifyRepo(project, change.name, change.adoId));
      } else if (change.kind === 'conflict') {
        result.notes.push(conflictNote(change, project));
        this.logger.warn({ project, from: change.from, to: change.to }, 'a rename in Azure DevOps could not be followed: the factory has the new name already');
      } else {
        const outcome = await (project === null ? this.store.renameProject(change.from, change.to, change.adoId) : this.store.renameRepo(project, change.from, change.to, change.adoId));
        if (outcome === 'renamed') {
          result.renamed += 1;
          this.logger.info({ project, from: change.from, to: change.to }, 'followed a rename in Azure DevOps');
        } else {
          const what = project === null ? `The project "${change.from}"` : `The repo "${change.from}" in "${project}"`;
          result.notes.push(`${what} is called "${change.to}" in Azure DevOps now. It is renamed at the first refresh after its running job finishes.`);
        }
      }
    }
  }
}
