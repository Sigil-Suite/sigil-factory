// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { localTimeZone, type AuditAction, type SettingsView, type SetupStatus } from '@sigil-factory/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { modelSuggestions } from '../agent/model-list.js';
import { DEFAULT_MODEL } from '../agent/models.js';
import type { SettingsRepository } from '../db/settings.js';
import { holdoutFolderProblem, tidyHoldoutFolder } from '../stages/holdout.js';
import { brandingSettingsView } from './branding.js';
import { credentialViews } from './credentials.js';
import { answerError } from './http-errors.js';
import { afterPassword, bad, notRunning, type ApiContext } from './route-context.js';
import { factoryChangeRecords, needsPassword, parseSettingsChange, type SettingsChange } from './scoped-settings.js';
import { bodyOf, guidanceChangeDetail, parseGuidanceChange, parseOrganizationUrl, parseProjectChange, parseRepoChange, parseRepoRemoval, parseTimeZoneChange, repoChangeDetail } from './validation.js';
import { setupStatus } from './views.js';

/** The settings as the Settings screen shows them, as they are now. */
export async function settingsView(api: Pick<ApiContext, 'settings' | 'host' | 'organizationUrl' | 'models' | 'capacity'>): Promise<SettingsView> {
  const { settings, host } = api;
  return {
    organizationUrl: await api.organizationUrl(),
    dashboardUrl: await settings.getDashboardUrl(),
    projects: await settings.listProjects(),
    guidance: await settings.getFactoryGuidance(),
    // The whole factory's values for the scoped settings, read the same way as a project's or a repo's.
    factory: await settings.factoryValues(),
    defaultModel: DEFAULT_MODEL,
    // What Claude last listed for the factory's credential, or the built-in list until it has been asked.
    modelSuggestions: modelSuggestions((await api.models.stored())?.models ?? null),
    lastRefreshAt: host.factory?.discovery.lastResult?.finishedAt ?? null,
    refreshNotes: host.factory?.discovery.lastResult?.notes ?? [],
    branding: await brandingSettingsView(settings),
    timeZone: await settings.getTimeZone(),
    serverTimeZone: localTimeZone(),
    capacity: await api.capacity(),
  };
}

/**
 * Routes for the settings: the organization, which projects and repos the factory works in
 * and with what, the guidance, the settings every level can set, the time zone, and what is
 * still to do before the factory can start. Each change is written in one transaction with
 * its audit entry, and is answered with the settings as they now are.
 */
export function registerSettingsRoutes(app: FastifyInstance, api: ApiContext): void {
  const { settings, audit, host, accounts } = api;

  /**
   * Runs a settings change and answers with the settings as they now are. The change is
   * made with the repository `apply` is given, in one transaction with its audit entry:
   * both are written, or, when either fails, neither is.
   */
  const change = async (reply: FastifyReply, user: string, what: string, apply: (changing: SettingsRepository) => Promise<void>, record?: { action: AuditAction; target?: string; detail?: Record<string, unknown> }) => {
    try {
      await settings.transaction(async (changing, tx) => {
        await apply(changing);
        await audit.record({ actor: user, action: record?.action ?? 'settings.change', target: record?.target ?? what, detail: record?.detail }, tx);
      });
    } catch (error) {
      return answerError(reply, error);
    }
    app.log.info({ user, change: what }, 'settings changed from the dashboard');
    return api.settingsView();
  };

  app.get('/api/settings', () => api.settingsView());

  /**
   * Sets the organization URL. Only while the factory is not running: a running factory
   * is bound to its organization, and moving it needs the admin command and a restart.
   */
  app.post('/api/settings/organization', async (request, reply): Promise<SettingsView | FastifyReply> => {
    const parsed = parseOrganizationUrl(bodyOf(request.body));
    if (!parsed.ok) {
      return bad(reply, parsed.error);
    }
    const url = parsed.value;
    return afterPassword(accounts, request, reply, async () => {
      if (host.factory) {
        return reply.code(409).send({ error: 'The factory is running against its organization. To move it, set the URL with the admin command and restart the service.' });
      }
      let stored: string | null;
      try {
        // The URL and its audit entry are written together, or neither is.
        stored = await settings.transaction(async (changing, tx) => {
          await changing.setOrganizationUrl(url);
          const organization = await changing.getOrganizationUrl();
          await audit.record({ actor: request.user!, action: 'settings.organization', target: organization ?? undefined }, tx);
          return organization;
        });
      } catch (error) {
        return answerError(reply, error);
      }
      app.log.info({ user: request.user, organizationUrl: stored }, 'organization URL set from the dashboard');
      await host.ensureStarted();
      return api.settingsView();
    });
  });

  /** What is still to do before the factory can pick up its first work item. */
  app.get('/api/setup/status', async (): Promise<SetupStatus> => {
    const factory = await settings.factoryValues();
    return setupStatus({
      organizationUrl: await api.organizationUrl(),
      credentials: await credentialViews(api.credentials),
      azureDevOpsChoice: await settings.getAdoCredentialChoice(),
      anyoneAllowed: factory.allowAnyone,
      allowedUsers: factory.allowedUsers,
      projects: await settings.listProjects(),
      factory: api.factoryState(),
    });
  });

  app.post('/api/settings/projects', async (request, reply): Promise<SettingsView | FastifyReply> => {
    const parsed = parseProjectChange(bodyOf(request.body));
    if (!parsed.ok) {
      return bad(reply, parsed.error);
    }
    const { project, enabled } = parsed.value;
    // Switching something on widens what the factory may touch, so it needs the password again.
    return afterPassword(
      accounts,
      request,
      reply,
      () =>
        change(reply, request.user!, `project ${project} ${enabled ? 'on' : 'off'}`, (changing) => changing.setProjectEnabled(project, enabled), {
          action: 'settings.project',
          target: project,
          detail: { enabled },
        }),
      enabled,
    );
  });

  app.post('/api/settings/repos', async (request, reply): Promise<SettingsView | FastifyReply> => {
    const parsed = parseRepoChange(bodyOf(request.body));
    if (!parsed.ok) {
      return bad(reply, parsed.error);
    }
    const host = api.folders ?? { platform: process.platform, service: null };
    // A holdout folder is one the agent can be kept out of on this host, stored in one spelling.
    const folder = parsed.value.holdoutFolder;
    const folderProblem = typeof folder === 'string' ? holdoutFolderProblem(folder, host) : null;
    if (folderProblem) {
      return bad(reply, folderProblem);
    }
    const wanted = typeof folder === 'string' ? { ...parsed.value, holdoutFolder: tidyHoldoutFolder(folder, host.platform) } : parsed.value;
    const { project, repo } = wanted;
    // Switching a repo on lets the factory work in it, and guidance changes what its agents are told: both need the password again.
    // So does any change to its holdout, which decides what is checked out of the agent's sight and what the holdout commands may read,
    // and to its jobs' environment, which Claude Code itself reads, outside the sandbox, and to its warm-up, whose commands write a cache every job reads.
    return afterPassword(
      accounts,
      request,
      reply,
      () =>
        change(
          reply,
          request.user!,
          `repo ${project}/${repo}`,
          async (changing) => {
            if (wanted.enabled !== undefined) {
              await changing.setRepoEnabled(project, repo, wanted.enabled);
            }
            if (wanted.verifyCommands !== undefined) {
              await changing.setVerifyCommands(project, repo, wanted.verifyCommands);
            }
            if (wanted.setupCommands !== undefined) {
              await changing.setSetupCommands(project, repo, wanted.setupCommands);
            }
            if (wanted.holdoutCommands !== undefined) {
              await changing.setHoldoutCommands(project, repo, wanted.holdoutCommands);
            }
            if (wanted.holdoutFolder !== undefined) {
              await changing.setHoldoutFolder(project, repo, wanted.holdoutFolder);
            }
            if (wanted.jobEnvironment !== undefined) {
              await changing.setJobEnvironment(project, repo, wanted.jobEnvironment);
            }
            if (wanted.warmUp !== undefined) {
              await changing.setWarmUp(project, repo, wanted.warmUp);
            }
            if (wanted.guidance !== undefined) {
              await changing.setGuidance(project, repo, wanted.guidance);
            }
          },
          { action: 'settings.repo', target: `${project}/${repo}`, detail: repoChangeDetail(wanted) },
        ),
      wanted.enabled === true || wanted.guidance !== undefined || wanted.holdoutCommands !== undefined || wanted.holdoutFolder !== undefined || wanted.jobEnvironment !== undefined || wanted.warmUp !== undefined,
    );
  });

  /**
   * Removes a repo Azure DevOps no longer lists, with what is set for it alone; its job history
   * stays (`SettingsRepository.removeMissingRepo`). For administrators, the default for a POST.
   * It cannot widen what the factory may touch, so it does not ask for the password again.
   */
  app.post('/api/settings/repos/remove', async (request, reply): Promise<SettingsView | FastifyReply> => {
    const parsed = parseRepoRemoval(bodyOf(request.body));
    if (!parsed.ok) {
      return bad(reply, parsed.error);
    }
    const { project, repo } = parsed.value;
    return change(reply, request.user!, `removed repo ${project}/${repo}`, (changing) => changing.removeMissingRepo(project, repo), { action: 'settings.remove-repo', target: `${project}/${repo}` });
  });

  /**
   * Removes a repo's warm caches (story 654), for an operator, with the password again: no job is
   * given one again, each goes once no running job uses it, and a fresh warm-up is looked for. It
   * changes what jobs are given, never what they may reach.
   */
  app.post('/api/warm-caches/remove', async (request, reply): Promise<SettingsView | FastifyReply> => {
    const parsed = parseRepoRemoval(bodyOf(request.body));
    if (!parsed.ok) {
      return bad(reply, parsed.error);
    }
    const factory = host.factory;
    if (!factory) {
      return notRunning(api, reply, "it cannot remove the repo's warm caches");
    }
    const { project, repo } = parsed.value;
    return afterPassword(accounts, request, reply, async () => {
      const { keys, requeued } = await factory.warmCaches.remove({ project, repo });
      app.log.info({ user: request.user, project, repo, keys: keys.length, requeued }, "repo's warm caches removed from the dashboard");
      await audit.record({ actor: request.user!, action: 'cache.remove', target: `${project}/${repo}`, detail: { keys: keys.map((key) => key.slice(0, 12)), requeued } });
      return api.settingsView();
    });
  });

  /**
   * Sets the guidance every repo is given, or with a project the guidance every repo in
   * that project is given. A repo's own guidance is set with the repo. Like a repo's, it
   * needs an administrator and the password again: it cannot override the factory's
   * rules, but it changes what agents are told, and some of them have a shell.
   */
  app.post('/api/settings/guidance', async (request, reply): Promise<SettingsView | FastifyReply> => {
    const parsed = parseGuidanceChange(bodyOf(request.body));
    if (!parsed.ok) {
      return bad(reply, parsed.error);
    }
    const { project, guidance } = parsed.value;
    return afterPassword(accounts, request, reply, () =>
      change(
        reply,
        request.user!,
        project === null ? 'guidance for every repository' : `guidance for project ${project}`,
        (changing) => (project === null ? changing.setFactoryGuidance(guidance) : changing.setProjectGuidance(project, guidance)),
        { action: 'settings.guidance', target: project ?? 'every repository', detail: guidanceChangeDetail(parsed.value) },
      ),
    );
  });

  /**
   * Makes a change to the scoped settings of one level. A change to the whole factory is
   * recorded under each setting's own action name, as it always has been; a project's or a
   * repo's under `settings.overrides`. Either way the change and its audit entries are
   * written together, or none of them is.
   */
  const applySettingsChange = async (user: string, wanted: SettingsChange): Promise<void> => {
    const level = wanted.level;
    if (level === null) {
      const records = await settings.transaction(async (changing, tx) => {
        const before = await changing.factoryValues();
        await changing.setOverrides(null, wanted.patch);
        const made = factoryChangeRecords(wanted.patch, before);
        for (const record of made) {
          await audit.record({ actor: user, action: record.action, target: record.target, detail: record.detail }, tx);
        }
        return made;
      });
      for (const record of records) {
        app.log.info({ user, change: record.said }, 'settings changed from the dashboard');
      }
      return;
    }
    await settings.transaction(async (changing, tx) => {
      await changing.setOverrides(level, wanted.patch);
      await audit.record({ actor: user, action: 'settings.overrides', target: wanted.target, detail: wanted.patch as Record<string, unknown> }, tx);
    });
    app.log.info({ user, change: `overrides for ${wanted.target}` }, 'settings changed from the dashboard');
  };

  /**
   * Changes what one level sets of the settings that every level can set: the whole
   * factory when the body names no project, a project, or a repo in it. A project or a
   * repo takes a value or "inherit" for each key; the whole factory takes values only.
   * Asks for the password first when the change needs it (`needsPassword`).
   */
  app.post('/api/settings/overrides', async (request, reply): Promise<SettingsView | FastifyReply> => {
    const parsed = parseSettingsChange(bodyOf(request.body));
    if (!parsed.ok) {
      return bad(reply, parsed.error);
    }
    const wanted = parsed.value;
    return afterPassword(
      accounts,
      request,
      reply,
      async () => {
        try {
          await applySettingsChange(request.user!, wanted);
        } catch (error) {
          return answerError(reply, error);
        }
        // A change can let a queued job start, a higher Jobs at once or a higher daily cap: the worker looks at once, not at its next look.
        void host.factory?.worker.pump().catch((error: unknown) => app.log.warn({ err: error }, 'could not look at the queue after a settings change'));
        return api.settingsView();
      },
      needsPassword(wanted),
    );
  });

  /**
   * Sets the factory's time zone, which every day the factory counts is in: today on the Jobs screen, the daily
   * cost cap, the Queue's spend today and the days of Analytics. For administrators only, the default for a POST.
   */
  app.post('/api/settings/time-zone', async (request, reply): Promise<SettingsView | FastifyReply> => {
    const parsed = parseTimeZoneChange(bodyOf(request.body));
    if (!parsed.ok) {
      return bad(reply, parsed.error);
    }
    // The zone and its audit entry are written together, or neither is.
    const changed = await settings.transaction(async (changing, tx) => {
      const before = await changing.getTimeZone();
      if (before === parsed.value) {
        return false;
      }
      await changing.setTimeZone(parsed.value);
      await audit.record({ actor: request.user!, action: 'settings.time-zone', target: parsed.value, detail: { from: before, to: parsed.value } }, tx);
      return true;
    });
    if (changed) {
      app.log.info({ user: request.user, timeZone: parsed.value }, 'time zone set from the dashboard');
    }
    return api.settingsView();
  });

  app.post('/api/settings/refresh', async (request, reply): Promise<SettingsView | FastifyReply> => {
    if (!host.factory) {
      return notRunning(api, reply, 'it cannot ask Azure DevOps');
    }
    const result = await host.factory.discovery.refresh();
    app.log.info({ user: request.user, ...result }, 'project and repo list refreshed from the dashboard');
    await audit.record({ actor: request.user!, action: 'settings.refresh', detail: { projects: result.projects, repos: result.repos, renamed: result.renamed, missing: result.missing } });
    return api.settingsView();
  });
}
