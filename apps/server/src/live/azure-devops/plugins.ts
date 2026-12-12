// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PluginFetcher } from '../../plugins/fetcher.js';
import { adoRemoteUrl } from '../../workspace/workspaces.js';
import type { Check } from '../runner.js';
import { API, service, type AdoLiveContext } from './context.js';

/** The marketplace the check pushes on a branch of its own: one plugin, with one skill. */
const MARKETPLACE_FILES = (runId: string): Record<string, string> => ({
  '.claude-plugin/marketplace.json': `${JSON.stringify({ name: 'live-check', owner: { name: 'Sigil Factory live checks' }, plugins: [{ name: 'live-probe', source: './plugins/live-probe' }] }, null, 2)}\n`,
  'plugins/live-probe/.claude-plugin/plugin.json': `${JSON.stringify({ name: 'live-probe', version: '0.0.1', description: `Written by the Sigil Factory live checks, run ${runId}. Safe to delete.` }, null, 2)}\n`,
  'plugins/live-probe/skills/live-probe/SKILL.md': `---\nname: live-probe\ndescription: A skill the live checks look for, run ${runId}.\n---\nSay that the live check's skill was loaded.\n`,
});

/**
 * A marketplace in a repo of the factory's own organization is cloned with the factory's token
 * (story 848): the check pushes one on a branch of its own in the repo the checks use, has the
 * factory's plugin fetcher clone it for a job whose settings declare it, and looks at what the job
 * was given and what the fetcher kept. The branch is deleted at the end.
 */
export const pluginsMarketplace = ({ target, client, project, repo, runId, workspace }: AdoLiveContext): Check => {
  const branch = `factory/live-check-${runId}-plugins`;
  return {
    id: 'plugins-marketplace',
    service,
    title: "A plugin marketplace in a repo of the factory's own organization is cloned with its token for a job whose settings declare it, and the token is in no file the factory keeps",
    creates: `the branch ${branch} in ${repo}, holding a marketplace of one plugin`,
    run: async (context) => {
      const job = { ...workspace, jobId: `${workspace.jobId}-plugins` };
      const prepared = await target.workspaces.prepare(job, { branch });
      context.cleanup('the local workspace of the marketplace', () => target.workspaces.remove(job));
      for (const [file, content] of Object.entries(MARKETPLACE_FILES(runId))) {
        fs.mkdirSync(path.dirname(path.join(prepared.path, file)), { recursive: true });
        fs.writeFileSync(path.join(prepared.path, file), content);
      }
      const committed = await target.workspaces.commitAll(job, prepared.baseBranch, `Live check ${runId}: a plugin marketplace\n\nWritten by the Sigil Factory live checks.`);
      await target.workspaces.push(job, branch);
      context.cleanup(`the branch ${branch} in ${repo}`, () =>
        client
          .post<unknown>(`git/repositories/${encodeURIComponent(repo)}/refs`, { project, query: { 'api-version': API }, body: [{ name: `refs/heads/${branch}`, oldObjectId: committed.commit, newObjectId: '0'.repeat(40) }] })
          .then(() => undefined),
      );

      const authHeader = target.authHeader;
      if (!authHeader) {
        throw new Error('The checks were given no way to sign git in to the organization.');
      }
      const header = await authHeader();
      const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-factory-live-plugins-')));
      context.cleanup('the local plugin cache', async () => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
      const settingsFolder = path.join(root, 'workspace');
      const folder = path.join(root, 'work', 'plugins', 'job');
      fs.mkdirSync(path.join(settingsFolder, '.claude'), { recursive: true });
      fs.mkdirSync(folder, { recursive: true });
      const url = adoRemoteUrl(target.organizationUrl, project, repo);
      fs.writeFileSync(
        path.join(settingsFolder, '.claude', 'settings.json'),
        JSON.stringify({ extraKnownMarketplaces: { 'live-check': { source: { source: 'git', url, ref: branch } } }, enabledPlugins: { 'live-probe@live-check': true } }),
      );
      const fetcher = new PluginFetcher({ workDir: path.join(root, 'work'), organizationUrl: () => target.organizationUrl, authHeader });
      const given = await fetcher.forJob({ workspace: settingsFolder, folder });
      const record = given.record;
      if (!record || record.notLoaded.length > 0 || record.problem !== undefined) {
        throw new Error(`The plugin was not given: ${JSON.stringify(record)}`);
      }
      const loaded = record.loaded[0]!;
      if (loaded.commit !== committed.commit) {
        throw new Error(`The plugin was taken at ${loaded.commit}, not at the commit pushed, ${committed.commit}.`);
      }
      const skill = path.join(given.paths[0]!, 'skills', 'live-probe', 'SKILL.md');
      if (!fs.existsSync(skill)) {
        throw new Error(`The job's copy of the plugin has no ${path.relative(given.paths[0]!, skill)}.`);
      }
      // Every file the fetcher kept, its bare clone's config included, and the record, without the token.
      const files = fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
      const holding = header ? files.filter((entry) => fs.readFileSync(path.join(entry.parentPath, entry.name), 'latin1').includes(header)) : [];
      if (holding.length > 0 || (header && JSON.stringify(record).includes(header))) {
        throw new Error(`The token was written into ${holding.map((entry) => entry.name).join(', ') || "the job's record"}.`);
      }
      // A second job at the same commit takes it from the cache.
      const again = await fetcher.forJob({ workspace: settingsFolder, folder: path.join(root, 'work', 'plugins', 'job-2') });
      return `cloned ${url} at ${loaded.commit.slice(0, 12)} with the factory's token, which none of the ${files.length} files kept holds; the job's copy has the skill, and a second job took the same commit${again.record?.loaded[0]?.commit === loaded.commit ? '' : ' (not: it took another)'}`;
    },
  };
};
