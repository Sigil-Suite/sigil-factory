// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import {
  ADO_CREDENTIAL_CHOICES,
  CLAUDE_CHOICES,
  NOTIFY_CHANNELS,
  type AdoCredentialChoice,
  type ProjectSettingsView,
  type RepoSettingsView,
  type ScopeOverrides,
  type ScopeOverridesPatch,
  type ScopeValues,
  type SettingsLevel,
  type SettingsScope,
  type ClaudeChoice,
  type RepoGuidance,
  retentionPeriodProblem,
  type RetentionKind,
  type RetentionPeriods,
  parseAccent,
  parseBrandName,
  parseSignature,
  parseTimeZone,
  zoneInEffect,
  SIMPLE_SETTINGS,
  type LogoTheme,
  type LogoType,
  hasWarmUp,
  NO_WARM_UP,
  type WarmUp,
} from '@sigil-factory/shared';
import { createHash } from 'node:crypto';
import { and, asc, eq, inArray, isNotNull } from 'drizzle-orm';
import { isAdoCredentialChoice, isClaudeChoice } from '../credentials/choices.js';
import { webhookUrlName } from '../notify/notifier.js';
import { retentionSettingKey, storedPeriod } from '../retention/policy.js';
import { cleanGuidance, guidanceToStore, parseStoredGuidance } from '../stages/guidance.js';
import type { DbExecutor, DbTransaction } from './client.js';
import { jobSettingsFrom, valuesAt, type JobSettings } from './job-settings.js';
import { warmCacheView, warmUpRunView, WarmUpRepository } from './warm-ups.js';
import { allowedUsers, brandingLogo, credentials, jobs, projects, repos, settingOverrides, settings, slackChannels } from './schema.js';
import { allowedUsersChange, FACTORY_KEYS, factoryWrites, isLogoType, overrideWrites, readFactoryOverrides, readStoredOverrides } from './stored-settings.js';

/** A repo's settings as they are stored: what the Settings screen is sent for it. */
export type RepoSettings = RepoSettingsView;

/** A project's settings with its repos' as they are stored: what the Settings screen is sent for it. */
export type ProjectSettings = ProjectSettingsView;

export class UnknownSettingError extends Error {
  constructor(what: string) {
    super(`${what} is not known to the factory`);
    this.name = 'UnknownSettingError';
  }
}

/** A change that cannot be made as things stand, such as removing a repo Azure DevOps still lists. The message says why. */
export class SettingConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SettingConflictError';
  }
}

/** A value a setting does not take. The message says what it takes, for the person who gave it. */
export class InvalidSettingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidSettingError';
  }
}

const ORGANIZATION_URL_KEY = 'organization-url';
const DASHBOARD_URL_KEY = 'dashboard-url';
const BRAND_NAME_KEY = 'brand-name';
const BRAND_ACCENT_KEY = 'brand-accent';
const BRAND_SIGNATURE_KEY = 'brand-signature';
/** Each logo's row: the logo, which is the light theme's, is 1, as it was when it was the only one; the logo for dark mode is 2. */
const LOGO_ROWS: Record<LogoTheme, number> = { light: 1, dark: 2 };
const CLAUDE_CHOICE_KEY = 'claude-credential';
const ADO_CREDENTIAL_KEY = 'azure-devops-credential';
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const normaliseUser = (user: string) => user.trim().toLowerCase();

/**
 * The factory's configuration as the database keeps it: which projects and repos the
 * factory may work in, who may trigger it, which organization it talks to, and every
 * setting at every level. Everything starts switched off, so the factory does nothing
 * until someone turns it on. What the factory records about its own running is not here
 * but in `OperationalState`.
 *
 * Given a transaction instead of the database, it reads and writes inside it; see
 * `transaction`.
 */
export class SettingsRepository {
  constructor(
    private readonly db: DbExecutor,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Runs `work` in one transaction, with a repository that reads and writes inside it,
   * and the transaction itself for anything else that must be committed with the change:
   * its audit entry. Everything is committed together, or, when anything throws, nothing
   * is. The transaction takes SQLite's write lock when it begins, so `work` awaits only its
   * own statements; see `openDatabase`.
   */
  transaction<T>(work: (settings: SettingsRepository, tx: DbTransaction) => Promise<T>): Promise<T> {
    return this.db.transaction((tx) => work(new SettingsRepository(tx, this.now), tx));
  }

  // Projects and repos

  /** Records a project if it is new. An existing project keeps its settings. */
  async addProject(name: string): Promise<void> {
    const timestamp = this.now();
    await this.db.insert(projects).values({ name, createdAt: timestamp, updatedAt: timestamp }).onConflictDoNothing();
  }

  /** Records a repo, and its project, if they are new. Existing ones keep their settings. */
  async addRepo(project: string, name: string): Promise<void> {
    await this.addProject(project);
    const timestamp = this.now();
    await this.db.insert(repos).values({ project, name, createdAt: timestamp, updatedAt: timestamp }).onConflictDoNothing();
  }

  async listProjects(): Promise<ProjectSettings[]> {
    const warmUpRepository = new WarmUpRepository(this.db);
    const [projectRows, repoRows, overrideRows, warmUpRows, cacheRows] = await Promise.all([
      this.db.select().from(projects).orderBy(asc(projects.name)),
      this.db.select().from(repos).orderBy(asc(repos.name)),
      this.db.select().from(settingOverrides),
      warmUpRepository.latest(),
      warmUpRepository.presentCaches(),
    ]);
    // A key filled twice, by two warm-ups that raced, is one cache: the newest row stands for it.
    const cachesOf = (project: string, repo: string) =>
      cacheRows.filter((row, index) => row.project === project && row.repo === repo && cacheRows.findIndex((other) => other.project === project && other.repo === repo && other.key === row.key) === index).map(warmCacheView);
    const overridesOf = (project: string, repo: string) => readStoredOverrides(overrideRows.filter((row) => row.project === project && row.repo === repo), repo === '' ? 'below' : 'repo');
    return projectRows.map((project) => ({
      name: project.name,
      formerNames: project.formerNames ?? [],
      enabled: project.enabled,
      overrides: overridesOf(project.name, ''),
      guidance: cleanGuidance(project.guidance),
      repos: repoRows
        .filter((repo) => repo.project === project.name)
        .map((repo) => ({
          name: repo.name,
          formerNames: repo.formerNames ?? [],
          missingSince: repo.missingSince,
          enabled: repo.enabled,
          verifyCommands: repo.verifyCommands ?? [],
          setupCommands: repo.setupCommands ?? [],
          holdoutCommands: repo.holdoutCommands ?? [],
          holdoutFolder: repo.holdoutDir,
          jobEnvironment: repo.jobEnvironment ?? [],
          warmUp: repo.warmUp ?? NO_WARM_UP,
          lastWarmUp: warmUpRunView(warmUpRows.get(`${project.name}/${repo.name}`)),
          warmCaches: cachesOf(project.name, repo.name),
          guidance: cleanGuidance(repo.guidance),
          overrides: overridesOf(project.name, repo.name),
        })),
    }));
  }

  async setProjectEnabled(name: string, enabled: boolean): Promise<void> {
    const updated = await this.db
      .update(projects)
      .set({ enabled, updatedAt: this.now() })
      .where(eq(projects.name, name))
      .returning({ name: projects.name });
    if (updated.length === 0) {
      throw new UnknownSettingError(`The project "${name}"`);
    }
  }

  async setRepoEnabled(project: string, name: string, enabled: boolean): Promise<void> {
    const updated = await this.db
      .update(repos)
      .set({ enabled, updatedAt: this.now() })
      .where(and(eq(repos.project, project), eq(repos.name, name)))
      .returning({ name: repos.name });
    if (updated.length === 0) {
      throw new UnknownSettingError(`The repo "${name}" in "${project}"`);
    }
  }

  /**
   * Removes a repo that Azure DevOps no longer lists, with what is set for it alone: its row,
   * its overrides, its Slack app channel and the Slack and Teams webhook addresses stored for
   * it. Its job history, pull requests, pushes, reference runs and audit entries stay, under
   * its name. Refused, changing nothing, while Azure DevOps lists the repo or while it has a
   * queued or running job. Call it inside `transaction`, so every part goes or none does.
   */
  async removeMissingRepo(project: string, name: string): Promise<void> {
    const [row] = await this.db
      .select({ missingSince: repos.missingSince })
      .from(repos)
      .where(and(eq(repos.project, project), eq(repos.name, name)));
    if (!row) {
      throw new UnknownSettingError(`The repo "${name}" in "${project}"`);
    }
    if (row.missingSince === null) {
      throw new SettingConflictError(`The repo "${name}" in "${project}" is still in Azure DevOps, so it cannot be removed. Switch it off instead.`);
    }
    const [active] = await this.db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.project, project), eq(jobs.repo, name), inArray(jobs.status, ['queued', 'running'])))
      .limit(1);
    if (active) {
      throw new SettingConflictError(`The repo "${name}" in "${project}" has a queued or running job. Wait for it to finish, or cancel it, then remove the repo.`);
    }
    const webhooks = NOTIFY_CHANNELS.map((channel) => webhookUrlName(channel, { project, repo: name }));
    await this.db.delete(credentials).where(inArray(credentials.name, webhooks));
    await this.db.delete(slackChannels).where(and(eq(slackChannels.project, project), eq(slackChannels.repo, name)));
    await this.db.delete(settingOverrides).where(and(eq(settingOverrides.project, project), eq(settingOverrides.repo, name)));
    await this.db.delete(repos).where(and(eq(repos.project, project), eq(repos.name, name)));
  }

  /**
   * Sets the commands that must pass before the factory publishes a change to the repo.
   * An empty list clears them.
   */
  async setVerifyCommands(project: string, name: string, commands: string[]): Promise<void> {
    const cleaned = commands.map((command) => command.trim()).filter((command) => command.length > 0);
    const updated = await this.db
      .update(repos)
      .set({ verifyCommands: cleaned.length > 0 ? cleaned : null, updatedAt: this.now() })
      .where(and(eq(repos.project, project), eq(repos.name, name)))
      .returning({ name: repos.name });
    if (updated.length === 0) {
      throw new UnknownSettingError(`The repo "${name}" in "${project}"`);
    }
  }

  /**
   * Sets the commands the factory runs in a job's workspace before the agent starts work
   * that changes code, such as installing dependencies. An empty list clears them.
   */
  async setSetupCommands(project: string, name: string, commands: string[]): Promise<void> {
    const cleaned = commands.map((command) => command.trim()).filter((command) => command.length > 0);
    const updated = await this.db
      .update(repos)
      .set({ setupCommands: cleaned.length > 0 ? cleaned : null, updatedAt: this.now() })
      .where(and(eq(repos.project, project), eq(repos.name, name)))
      .returning({ name: repos.name });
    if (updated.length === 0) {
      throw new UnknownSettingError(`The repo "${name}" in "${project}"`);
    }
  }

  /**
   * Sets the repo's holdout commands, which the factory runs after its verification commands
   * pass, before a change is pushed. An empty list clears them, which switches the holdout off.
   */
  async setHoldoutCommands(project: string, name: string, commands: string[]): Promise<void> {
    const cleaned = commands.map((command) => command.trim()).filter((command) => command.length > 0);
    await this.updateRepo(project, name, { holdoutCommands: cleaned.length > 0 ? cleaned : null });
  }

  /**
   * Sets the folder that holds the repo's holdout suite, or clears it with null. The folder is
   * stored as it is given: whether it may be one (`holdoutFolderProblem`) is decided by whoever
   * sets it, who knows the host's folders.
   */
  async setHoldoutFolder(project: string, name: string, folder: string | null): Promise<void> {
    await this.updateRepo(project, name, { holdoutDir: folder });
  }

  /** The repo's holdout commands and folder; none of either when the repo sets none, or is not known. */
  async getHoldout(project: string, name: string): Promise<{ commands: string[]; folder: string | null }> {
    const [row] = await this.db
      .select({ commands: repos.holdoutCommands, folder: repos.holdoutDir })
      .from(repos)
      .where(and(eq(repos.project, project), eq(repos.name, name)));
    return { commands: row?.commands ?? [], folder: row?.folder ?? null };
  }

  /**
   * Sets the repo's environment variables for its jobs, one `NAME=value` line each, as given:
   * whether each may be one (`tidyJobEnvironment`) is decided by whoever sets them. An empty list
   * clears them.
   */
  async setJobEnvironment(project: string, name: string, lines: string[]): Promise<void> {
    await this.updateRepo(project, name, { jobEnvironment: lines.length > 0 ? lines : null });
  }

  /**
   * Sets the repo's warm-up, as given: whether it may be one (`tidyWarmUp`) is decided by whoever
   * sets it. One with no commands clears it.
   */
  async setWarmUp(project: string, name: string, warmUp: WarmUp): Promise<void> {
    await this.updateRepo(project, name, { warmUp: hasWarmUp(warmUp) ? warmUp : null });
  }

  /** The repos whose warm caches are kept (story 654): switched on, in a project switched on, with a warm-up. */
  async warmUpRepos(): Promise<{ project: string; repo: string }[]> {
    const rows = await this.db
      .select({ project: repos.project, repo: repos.name, warmUp: repos.warmUp })
      .from(repos)
      .innerJoin(projects, eq(projects.name, repos.project))
      .where(and(eq(projects.enabled, true), eq(repos.enabled, true), isNotNull(repos.warmUp)));
    return rows.filter((row) => hasWarmUp(row.warmUp ?? NO_WARM_UP)).map(({ project, repo }) => ({ project, repo }));
  }

  /** The repo's warm-up, in one small read: none for a repo with none, or one the factory does not know. */
  async warmUpOf(project: string, name: string): Promise<WarmUp> {
    const [row] = await this.db.select({ warmUp: repos.warmUp }).from(repos).where(and(eq(repos.project, project), eq(repos.name, name)));
    return row?.warmUp ?? NO_WARM_UP;
  }

  private async updateRepo(project: string, name: string, values: Partial<Pick<typeof repos.$inferInsert, 'holdoutCommands' | 'holdoutDir' | 'jobEnvironment' | 'warmUp'>>): Promise<void> {
    const updated = await this.db
      .update(repos)
      .set({ ...values, updatedAt: this.now() })
      .where(and(eq(repos.project, project), eq(repos.name, name)))
      .returning({ name: repos.name });
    if (updated.length === 0) {
      throw new UnknownSettingError(`The repo "${name}" in "${project}"`);
    }
  }

  /**
   * Sets the guidance for a repo: text added to the agent's instructions, for every stage
   * (`all`) or for one. Empty pieces are dropped, so an empty object clears it.
   */
  async setGuidance(project: string, name: string, guidance: RepoGuidance): Promise<void> {
    const cleaned = guidanceToStore(guidance);
    const updated = await this.db
      .update(repos)
      .set({ guidance: Object.keys(cleaned).length > 0 ? cleaned : null, updatedAt: this.now() })
      .where(and(eq(repos.project, project), eq(repos.name, name)))
      .returning({ name: repos.name });
    if (updated.length === 0) {
      throw new UnknownSettingError(`The repo "${name}" in "${project}"`);
    }
  }

  async getGuidance(project: string, name: string): Promise<RepoGuidance> {
    const [row] = await this.db
      .select({ guidance: repos.guidance })
      .from(repos)
      .where(and(eq(repos.project, project), eq(repos.name, name)));
    return cleanGuidance(row?.guidance);
  }

  /**
   * Sets the guidance for a project, which every repo in it is given before its own. The
   * same shape and the same cap as a repo's; an empty object clears it.
   */
  async setProjectGuidance(project: string, guidance: RepoGuidance): Promise<void> {
    const cleaned = guidanceToStore(guidance);
    const updated = await this.db
      .update(projects)
      .set({ guidance: Object.keys(cleaned).length > 0 ? cleaned : null, updatedAt: this.now() })
      .where(eq(projects.name, project))
      .returning({ name: projects.name });
    if (updated.length === 0) {
      throw new UnknownSettingError(`The project "${project}"`);
    }
  }

  async getProjectGuidance(project: string): Promise<RepoGuidance> {
    const [row] = await this.db.select({ guidance: projects.guidance }).from(projects).where(eq(projects.name, project));
    return cleanGuidance(row?.guidance);
  }

  /**
   * Sets the factory's guidance, which every repo is given before its project's and its
   * own. The same shape and the same cap as a repo's; an empty object clears it.
   */
  async setFactoryGuidance(guidance: RepoGuidance): Promise<void> {
    const cleaned = guidanceToStore(guidance);
    if (Object.keys(cleaned).length === 0) {
      await this.db.delete(settings).where(eq(settings.key, FACTORY_KEYS.guidance));
      return;
    }
    await this.put(FACTORY_KEYS.guidance, JSON.stringify(cleaned));
  }

  async getFactoryGuidance(): Promise<RepoGuidance> {
    const [row] = await this.db.select().from(settings).where(eq(settings.key, FACTORY_KEYS.guidance));
    return parseStoredGuidance(row?.value);
  }

  // Branding

  /** The deployment's own name, or null while it is the default. A stored name that no longer passes the rules reads as none. */
  async getBrandName(): Promise<string | null> {
    const [row] = await this.db.select().from(settings).where(eq(settings.key, BRAND_NAME_KEY));
    const parsed = parseBrandName(row?.value ?? '');
    return parsed.ok ? parsed.value : null;
  }

  /** The deployment's accent colour as `#RRGGBB`, or null while it is the default. */
  async getBrandAccent(): Promise<string | null> {
    const [row] = await this.db.select().from(settings).where(eq(settings.key, BRAND_ACCENT_KEY));
    const parsed = parseAccent(row?.value ?? '');
    return parsed.ok ? parsed.value : null;
  }

  /**
   * The line the deployment has added under the comments the factory posts in Azure DevOps, or null
   * while there is none. A stored signature that no longer passes the rules reads as none.
   */
  async getBrandSignature(): Promise<string | null> {
    const [row] = await this.db.select().from(settings).where(eq(settings.key, BRAND_SIGNATURE_KEY));
    const parsed = parseSignature(row?.value ?? '');
    return parsed.ok ? parsed.value : null;
  }

  /**
   * Sets the name, the accent colour and the signature, each already checked; null puts one back to
   * the default. A signature that is not given is left as it is.
   */
  async setBrand(brand: { name: string | null; accent: string | null; signature?: string | null }): Promise<void> {
    const values: [string, string | null][] = [[BRAND_NAME_KEY, brand.name], [BRAND_ACCENT_KEY, brand.accent]];
    if (brand.signature !== undefined) {
      values.push([BRAND_SIGNATURE_KEY, brand.signature]);
    }
    for (const [key, value] of values) {
      if (value === null) {
        await this.db.delete(settings).where(eq(settings.key, key));
      } else {
        await this.put(key, value);
      }
    }
  }

  /** The stored kind and version of the logo of `theme`, without its bytes, or null when there is none. */
  async getBrandLogoVersion(theme: LogoTheme): Promise<{ type: LogoType; version: string } | null> {
    const [row] = await this.db.select({ type: brandingLogo.type, version: brandingLogo.version }).from(brandingLogo).where(eq(brandingLogo.id, LOGO_ROWS[theme]));
    return row && isLogoType(row.type) ? { type: row.type, version: row.version } : null;
  }

  /** The stored logo of `theme`, or null when there is none. */
  async getBrandLogo(theme: LogoTheme): Promise<{ type: LogoType; version: string; bytes: Buffer } | null> {
    const [row] = await this.db.select().from(brandingLogo).where(eq(brandingLogo.id, LOGO_ROWS[theme]));
    return row && isLogoType(row.type) ? { type: row.type, version: row.version, bytes: Buffer.from(row.bytes) } : null;
  }

  /** Stores the logo of `theme` in place of any there was. The kind is what its bytes were found to be. Returns its version. */
  async setBrandLogo(theme: LogoTheme, type: LogoType, bytes: Buffer): Promise<string> {
    const version = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
    const updatedAt = this.now();
    await this.db
      .insert(brandingLogo)
      .values({ id: LOGO_ROWS[theme], type, bytes, version, updatedAt })
      .onConflictDoUpdate({ target: brandingLogo.id, set: { type, bytes, version, updatedAt } });
    return version;
  }

  /** Deletes the stored logo of `theme`. Returns false when there was none. */
  async removeBrandLogo(theme: LogoTheme): Promise<boolean> {
    const removed = await this.db.delete(brandingLogo).where(eq(brandingLogo.id, LOGO_ROWS[theme])).returning({ id: brandingLogo.id });
    return removed.length > 0;
  }

  /** The repo's setup commands, in order; empty when none are configured. */
  async getSetupCommands(project: string, name: string): Promise<string[]> {
    const [row] = await this.db
      .select({ setupCommands: repos.setupCommands })
      .from(repos)
      .where(and(eq(repos.project, project), eq(repos.name, name)));
    return row?.setupCommands ?? [];
  }

  /** The repo's verification commands, in order; empty when none are configured. */
  async getVerifyCommands(project: string, name: string): Promise<string[]> {
    const [row] = await this.db
      .select({ verifyCommands: repos.verifyCommands })
      .from(repos)
      .where(and(eq(repos.project, project), eq(repos.name, name)));
    return row?.verifyCommands ?? [];
  }

  /** Names of the projects that are switched on; the poller searches only these. */
  async enabledProjects(): Promise<string[]> {
    const rows = await this.db
      .select({ name: projects.name })
      .from(projects)
      .where(eq(projects.enabled, true))
      .orderBy(asc(projects.name));
    return rows.map((row) => row.name);
  }

  /**
   * Checks the repo a work item names. Returns the repo's stored name if the project and
   * that repo are both switched on, and null otherwise. Names are matched without regard
   * to case, and a repo renamed in Azure DevOps is found by its former names too, unless
   * another repo has that name now. There is no default repo: a work item has to say which
   * repo it is for.
   */
  async resolveRepo(project: string, name: string): Promise<string | null> {
    const [projectRow] = await this.db.select({ enabled: projects.enabled }).from(projects).where(eq(projects.name, project));
    if (!projectRow?.enabled) {
      return null;
    }
    const rows = await this.db
      .select({ name: repos.name, enabled: repos.enabled, formerNames: repos.formerNames })
      .from(repos)
      .where(eq(repos.project, project));
    const repo = rows.find((candidate) => same(candidate.name, name)) ?? rows.find((candidate) => (candidate.formerNames ?? []).some((former) => same(former, name)));
    return repo?.enabled ? repo.name : null;
  }

  /** The repos switched on in a project; empty when the project itself is off or unknown. */
  async enabledRepos(project: string): Promise<string[]> {
    const [projectRow] = await this.db.select().from(projects).where(eq(projects.name, project));
    if (!projectRow?.enabled) {
      return [];
    }
    const rows = await this.db
      .select({ name: repos.name })
      .from(repos)
      .where(and(eq(repos.project, project), eq(repos.enabled, true)))
      .orderBy(asc(repos.name));
    return rows.map((row) => row.name);
  }

  // The scoped settings, at every level: the whole factory (null), a project, or a repo

  private async overrideRows(project: string, repo: string) {
    return this.db
      .select()
      .from(settingOverrides)
      .where(and(eq(settingOverrides.project, project), eq(settingOverrides.repo, repo)));
  }

  /**
   * What a level sets: for a project or a repo, what it sets differently from the level
   * above; for the whole factory (null), what it sets differently from the built-in
   * defaults, read from the rows it has always been stored in.
   */
  async getOverrides(level: SettingsLevel): Promise<ScopeOverrides> {
    if (level === null) {
      return readFactoryOverrides(await this.db.select().from(settings), await this.listAllowedUsers());
    }
    return readStoredOverrides(await this.overrideRows(level.project, level.repo ?? ''), level.repo ? 'repo' : 'below');
  }

  /**
   * Changes what a level sets. For a project or a repo a key given as `inherit` goes back
   * to the level above. The whole factory has nothing above it, so its change carries
   * values only. Keys left out are not touched.
   */
  async setOverrides(level: null, patch: ScopeOverrides): Promise<void>;
  async setOverrides(level: SettingsScope, patch: ScopeOverridesPatch): Promise<void>;
  async setOverrides(level: SettingsLevel, patch: ScopeOverridesPatch): Promise<void> {
    if (level === null) {
      return this.setFactory(patch as ScopeOverrides);
    }
    const scope = level;
    const repo = scope.repo ?? '';
    const [known] = repo
      ? await this.db.select({ name: repos.name }).from(repos).where(and(eq(repos.project, scope.project), eq(repos.name, repo)))
      : await this.db.select({ name: projects.name }).from(projects).where(eq(projects.name, scope.project));
    if (!known) {
      throw new UnknownSettingError(repo ? `The repo "${repo}" in "${scope.project}"` : `The project "${scope.project}"`);
    }
    const updatedAt = this.now();
    for (const [key, value] of overrideWrites(patch)) {
      if (value === null) {
        await this.db
          .delete(settingOverrides)
          .where(and(eq(settingOverrides.project, scope.project), eq(settingOverrides.repo, repo), eq(settingOverrides.key, key)));
      } else {
        await this.db
          .insert(settingOverrides)
          .values({ project: scope.project, repo, key, value, updatedAt })
          .onConflictDoUpdate({ target: [settingOverrides.project, settingOverrides.repo, settingOverrides.key], set: { value, updatedAt } });
      }
    }
  }

  /** Writes a change to the whole factory to the rows it is stored in: the `settings` table, and the list of people in its own table. */
  private async setFactory(patch: ScopeOverrides): Promise<void> {
    for (const [key, value] of factoryWrites(patch)) {
      if (value === null) {
        await this.db.delete(settings).where(eq(settings.key, key));
      } else {
        await this.put(key, value);
      }
    }
    if (patch.allowedUsers !== undefined) {
      const { added, removed } = allowedUsersChange(await this.listAllowedUsers(), patch.allowedUsers);
      for (const user of added) {
        await this.allowUser(user);
      }
      for (const user of removed) {
        await this.disallowUser(user);
      }
    }
  }

  /** The factory's own values for the scoped settings: what it sets, applied to the built-in defaults. */
  async factoryValues(): Promise<ScopeValues> {
    return valuesAt([await this.getOverrides(null)]);
  }

  /**
   * How many jobs may run at once, as the whole factory sets it, or the default: one row, read
   * each time the worker looks at the queue, so that a change applies without a restart.
   */
  async jobsAtOnce(): Promise<number> {
    const entry = SIMPLE_SETTINGS.jobsAtOnce;
    const [row] = await this.db.select().from(settings).where(eq(settings.key, entry.stored));
    return readStoredOverrides(row ? [row] : [], 'factory').jobsAtOnce ?? entry.default;
  }

  /**
   * The values in force at a level: for a repo, the repo's own where it sets one,
   * otherwise its project's, otherwise the factory's, otherwise the built-in default.
   * The same `applyOverrides` runs once for each level, from the top.
   */
  async effective(level: SettingsLevel): Promise<ScopeValues> {
    const levels = [await this.getOverrides(null)];
    if (level) {
      levels.push(await this.getOverrides({ project: level.project }));
      if (level.repo) {
        levels.push(await this.getOverrides(level));
      }
    }
    return valuesAt(levels);
  }

  /**
   * Everything a job in this repo runs with (see `job-settings.ts`), read at once: the
   * six reads go to the database as one batch, which SQLite runs in one read
   * transaction, so a change committed meanwhile is either all in it or not in it at all.
   * The holdout folders are every repo's, which every agent is kept out of.
   */
  async jobSettings(scope: SettingsScope): Promise<JobSettings> {
    const repo = scope.repo ?? '';
    const reads = [
      this.db.select({ key: settings.key, value: settings.value }).from(settings),
      this.db.select({ user: allowedUsers.user }).from(allowedUsers).orderBy(asc(allowedUsers.user)),
      this.db
        .select({ repo: settingOverrides.repo, key: settingOverrides.key, value: settingOverrides.value })
        .from(settingOverrides)
        .where(and(eq(settingOverrides.project, scope.project), inArray(settingOverrides.repo, ['', repo]))),
      this.db.select({ guidance: projects.guidance }).from(projects).where(eq(projects.name, scope.project)),
      this.db
        .select({ guidance: repos.guidance, verifyCommands: repos.verifyCommands, setupCommands: repos.setupCommands, holdoutCommands: repos.holdoutCommands, holdoutDir: repos.holdoutDir, jobEnvironment: repos.jobEnvironment, warmUp: repos.warmUp })
        .from(repos)
        .where(and(eq(repos.project, scope.project), eq(repos.name, repo))),
      this.db.select({ folder: repos.holdoutDir }).from(repos).where(isNotNull(repos.holdoutDir)).orderBy(asc(repos.holdoutDir)),
    ] as const;
    // Inside a transaction the reads are on its one connection already, and a batch cannot be opened there.
    const [factoryRows, users, overrideRows, [project], [repoRow], holdouts] = 'batch' in this.db ? await this.db.batch(reads) : await Promise.all(reads);
    const holdoutFolders = holdouts.map((row) => row.folder).filter((folder): folder is string => folder !== null);
    return jobSettingsFrom({ factoryRows, allowedUsers: users.map((row) => row.user), overrideRows, project, repo: repoRow, holdoutFolders }, scope);
  }

  /** Whether a tag this user added may start a job at this level: a project or a repo, or the whole factory with null. */
  async isAllowedUserFor(user: string, level: SettingsLevel): Promise<boolean> {
    const values = await this.effective(level);
    return values.allowAnyone || values.allowedUsers.includes(normaliseUser(user));
  }

  // Allowlist

  async allowUser(user: string): Promise<void> {
    await this.db.insert(allowedUsers).values({ user: normaliseUser(user), addedAt: this.now() }).onConflictDoNothing();
  }

  /** Returns false if the user was not on the list. */
  async disallowUser(user: string): Promise<boolean> {
    const removed = await this.db
      .delete(allowedUsers)
      .where(eq(allowedUsers.user, normaliseUser(user)))
      .returning({ user: allowedUsers.user });
    return removed.length > 0;
  }

  async listAllowedUsers(): Promise<string[]> {
    const rows = await this.db.select().from(allowedUsers).orderBy(asc(allowedUsers.user));
    return rows.map((row) => row.user);
  }

  /** Whether a tag this user added may start a job anywhere the factory's own rule applies: they are on its list, or everyone is allowed. */
  async isAllowedUser(user: string): Promise<boolean> {
    return this.isAllowedUserFor(user, null);
  }

  // Organization

  async getOrganizationUrl(): Promise<string | null> {
    const [row] = await this.db.select().from(settings).where(eq(settings.key, ORGANIZATION_URL_KEY));
    return row?.value ?? null;
  }

  // Retention

  /** How long each kind of record is kept, in days; null keeps it forever, which is the default. */
  async getRetentionPeriods(): Promise<RetentionPeriods> {
    const rows = await this.db.select().from(settings);
    const read = (kind: RetentionKind) => storedPeriod(kind, rows.find((row) => row.key === retentionSettingKey(kind))?.value);
    return { transcripts: read('transcripts'), jobs: read('jobs'), webhooks: read('webhooks'), audit: read('audit') };
  }

  /** Sets how long one kind of record is kept, or keeps it forever with null. A period below the kind's minimum is refused. */
  async setRetentionPeriod(kind: RetentionKind, days: number | null): Promise<void> {
    const problem = retentionPeriodProblem(kind, days);
    if (problem) {
      throw new InvalidSettingError(problem);
    }
    if (days === null) {
      await this.db.delete(settings).where(eq(settings.key, retentionSettingKey(kind)));
      return;
    }
    await this.put(retentionSettingKey(kind), String(days));
  }

  private async put(key: string, value: string): Promise<void> {
    const updatedAt = this.now();
    await this.db.insert(settings).values({ key, value, updatedAt }).onConflictDoUpdate({ target: settings.key, set: { value, updatedAt } });
  }

  /** Which Claude credential jobs use; `auto` until someone chooses. */
  async getClaudeChoice(): Promise<ClaudeChoice> {
    const [row] = await this.db.select().from(settings).where(eq(settings.key, CLAUDE_CHOICE_KEY));
    return isClaudeChoice(row?.value) ? row.value : 'auto';
  }

  async setClaudeChoice(choice: ClaudeChoice): Promise<void> {
    if (!isClaudeChoice(choice)) {
      throw new InvalidSettingError(`Choose one of: ${CLAUDE_CHOICES.join(', ')}`);
    }
    const updatedAt = this.now();
    await this.db
      .insert(settings)
      .values({ key: CLAUDE_CHOICE_KEY, value: choice, updatedAt })
      .onConflictDoUpdate({ target: settings.key, set: { value: choice, updatedAt } });
  }

  /** Which credential the factory signs in to Azure DevOps with; the personal access token until someone chooses. */
  async getAdoCredentialChoice(): Promise<AdoCredentialChoice> {
    const [row] = await this.db.select().from(settings).where(eq(settings.key, ADO_CREDENTIAL_KEY));
    return isAdoCredentialChoice(row?.value) ? row.value : 'pat';
  }

  async setAdoCredentialChoice(choice: AdoCredentialChoice): Promise<void> {
    if (!isAdoCredentialChoice(choice)) {
      throw new InvalidSettingError(`Choose one of: ${ADO_CREDENTIAL_CHOICES.join(', ')}`);
    }
    const updatedAt = this.now();
    await this.db
      .insert(settings)
      .values({ key: ADO_CREDENTIAL_KEY, value: choice, updatedAt })
      .onConflictDoUpdate({ target: settings.key, set: { value: choice, updatedAt } });
  }

  /**
   * The factory's time zone, an IANA name, or null while none is set and days are counted in
   * UTC. A stored name this server no longer knows reads as none.
   */
  async getTimeZone(): Promise<string | null> {
    const [row] = await this.db.select().from(settings).where(eq(settings.key, FACTORY_KEYS.timeZone));
    const parsed = parseTimeZone(row?.value);
    return parsed.ok ? parsed.value : null;
  }

  /** The zone every day the factory counts is in: its own, or UTC while none is set. */
  async dayZone(): Promise<string> {
    return zoneInEffect(await this.getTimeZone());
  }

  /** Sets the factory's time zone, already checked with `parseTimeZone`. */
  async setTimeZone(zone: string): Promise<void> {
    await this.put(FACTORY_KEYS.timeZone, zone);
  }

  /** The address people open the dashboard at, without a trailing slash; null when not set. */
  async getDashboardUrl(): Promise<string | null> {
    const [row] = await this.db.select().from(settings).where(eq(settings.key, DASHBOARD_URL_KEY));
    return row?.value ?? null;
  }

  /** Sets the dashboard's address, used for links in work item comments. Null clears it. */
  async setDashboardUrl(url: string | null): Promise<void> {
    if (url === null) {
      await this.db.delete(settings).where(eq(settings.key, DASHBOARD_URL_KEY));
      return;
    }
    const parsed = URL.canParse(url.trim()) ? new URL(url.trim()) : null;
    if (!parsed || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password) {
      throw new InvalidSettingError('The dashboard URL must be an http or https URL, for example https://factory.example.com');
    }
    const value = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
    const updatedAt = this.now();
    await this.db
      .insert(settings)
      .values({ key: DASHBOARD_URL_KEY, value, updatedAt })
      .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt } });
  }

  async setOrganizationUrl(url: string): Promise<void> {
    const parsed = URL.canParse(url) ? new URL(url) : null;
    if (parsed?.protocol !== 'https:') {
      throw new InvalidSettingError('The organization URL must be an https URL, for example https://dev.azure.com/my-org');
    }
    const value = url.trim().replace(/\/+$/, '');
    const updatedAt = this.now();
    await this.db
      .insert(settings)
      .values({ key: ORGANIZATION_URL_KEY, value, updatedAt })
      .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt } });
  }
}
