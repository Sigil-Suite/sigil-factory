// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { AdoHttpError } from '../../ado/client.js';
import { DISCOVERY_LIMITS } from '../../discovery/rules.js';
import { branchName, titleHasAnyWord } from '../../discovery/shapes.js';
import type { DiscoveredFile, DiscoveredFolder, DiscoveryGateway } from '../../orchestrator/ports.js';
import { Skip, type Check } from '../runner.js';
import { API, service, type AdoLiveContext } from './context.js';

/**
 * What the discovery tools read (story 897), through the factory's own gateway, `AdoDiscovery`:
 * the repos, a file and a folder at a branch, a tag and a commit, a work item, and both searches.
 * Each reads as the identity the suite signs in with, until a reader credential is stored (story
 * 896). Nothing is changed but a tag on the pushed commit, deleted again by the check itself.
 * Story 994 adds the project's wiki, its pipeline runs, the repo's pull requests and the test work
 * item's comments: each only reads, and is skipped, saying why, where the project has nothing to read.
 */

const discoveryOf = ({ target }: AdoLiveContext): DiscoveryGateway => {
  if (!target.discovery) {
    throw new Error('the live checks were not given the discovery gateway');
  }
  return target.discovery;
};

const COMMIT_ID = /^[0-9a-f]{40}$/;
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const describe = (read: DiscoveredFile | DiscoveredFolder) => JSON.stringify('text' in read ? { ...read, text: `${(read.text ?? '').slice(0, 60)}…` } : read);

/** The refusal a call was answered with, or an error saying it was answered. */
async function refusal(call: Promise<unknown>, what: string): Promise<AdoHttpError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof AdoHttpError) {
      return error;
    }
    throw error;
  }
  throw new Error(`${what} was answered, not refused`);
}

export const discoveryRepos = (context: AdoLiveContext): Check => ({
  id: 'discovery-repos',
  service,
  title: `Discovery lists the repos of the project, "${context.repo}" among them with its default branch, and of every project the identity may read`,
  run: async () => {
    const discovery = discoveryOf(context);
    const inProject = await discovery.listRepos(context.project);
    const mine = inProject.find((each) => sameName(each.name, context.repo));
    if (!mine?.defaultBranch) {
      throw new Error(`the project's repos do not include "${context.repo}" with a default branch (${inProject.map((each) => `${each.name}: ${each.defaultBranch ?? 'none'}`).join(', ') || 'none'})`);
    }
    if (inProject.some((each) => !sameName(each.project, context.project))) {
      throw new Error(`the project's repos include another project's: ${inProject.map((each) => `${each.project}/${each.name}`).join(', ')}`);
    }
    const everywhere = await discovery.listRepos(null);
    if (!everywhere.some((each) => sameName(each.project, context.project) && each.name === mine.name) || everywhere.length < inProject.length) {
      throw new Error(`every project's repos (${everywhere.length}) do not include the project's ${inProject.length}`);
    }
    return `${inProject.length} repos in the project and ${everywhere.length} in all; "${mine.name}" on ${mine.defaultBranch}`;
  },
});

export const discoveryRead = (context: AdoLiveContext): Check => ({
  id: 'discovery-read',
  service,
  title: 'Discovery reads the pushed file at its branch and at its commit, naming the commit; tells a path not on the default branch, a folder, a file too large and a ref or commit the repo does not have apart; lists the branch\'s root; and is refused a repo that is not there, and a project that is not there at a commit',
  needs: ['push'],
  run: async () => {
    const discovery = discoveryOf(context);
    const { project, repo, runId, branch, found } = context;
    const file = `live-check-${runId}.md`;
    const text = `Written by the Sigil Factory live checks, run ${runId}. Safe to delete.\n`;
    const read = (path: string, ref: string | null, maxBytes: number = DISCOVERY_LIMITS.fileBytes) => discovery.readFile({ project, repo, path, ref, maxBytes });
    const expect = (what: string, got: DiscoveredFile | DiscoveredFolder, ok: boolean) => {
      if (!ok) {
        throw new Error(`${what}: ${describe(got)}`);
      }
    };

    const atBranch = await read(file, branch);
    expect('the file at its branch', atBranch, atBranch.kind === 'file' && atBranch.text === text && atBranch.ref.kind === 'branch' && atBranch.ref.commit === found.pushedCommit);
    const atCommit = await read(`/${file}`, found.pushedCommit);
    expect('the file at its commit', atCommit, atCommit.kind === 'file' && atCommit.text === text && atCommit.ref.kind === 'commit' && atCommit.ref.commit === found.pushedCommit);
    const atDefault = await read(file, null);
    expect('the file on the default branch, where it is not', atDefault, atDefault.kind === 'missing' && atDefault.ref.kind === 'branch' && atDefault.ref.name === branchName(found.baseBranch) && COMMIT_ID.test(atDefault.ref.commit));
    const root = await read('/', branch);
    expect('the root read as a file', root, root.kind === 'folder');
    const tooLarge = await read(file, branch, 8);
    expect('the file read with room for 8 bytes', tooLarge, tooLarge.kind === 'too-large');
    const noBranch = await read(file, `no-such-branch-${runId}`);
    expect('a branch the repo does not have', noBranch, noBranch.kind === 'no-ref');
    const noCommit = await read(file, 'f'.repeat(40));
    expect('a commit the repo does not have', noCommit, noCommit.kind === 'no-ref');

    const listed = await discovery.listFolder({ project, repo, path: '/', ref: branch });
    expect('the root listed at the branch', listed, listed.kind === 'folder' && listed.entries.some((entry) => entry.path === `/${file}` && !entry.folder) && listed.ref.commit === found.pushedCommit);
    const fileListed = await discovery.listFolder({ project, repo, path: file, ref: branch });
    expect('the file listed as a folder', fileListed, fileListed.kind === 'file');
    const nowhere = await discovery.listFolder({ project, repo, path: `no-such-folder-${runId}`, ref: branch });
    expect('a folder that is not there', nowhere, nowhere.kind === 'missing');
    const listedNoCommit = await discovery.listFolder({ project, repo, path: '/', ref: 'f'.repeat(40) });
    expect('the root listed at a commit the repo does not have', listedNoCommit, listedNoCommit.kind === 'no-ref');

    const noRepo = await refusal(discovery.readFile({ project, repo: `no-such-repo-${runId}`, path: file, ref: null, maxBytes: 1_000 }), 'a repo that is not there');
    const noRepoAtCommit = await refusal(discovery.readFile({ project, repo: `no-such-repo-${runId}`, path: file, ref: found.pushedCommit, maxBytes: 1_000 }), 'a repo that is not there, at a commit');
    if (noRepo.status !== 404 || noRepoAtCommit.status !== 404) {
      throw new Error(`a repo that is not there was refused with ${noRepo.status} and, at a commit, ${noRepoAtCommit.status}, not 404`);
    }
    // A commit ID is not looked up first, so a project that is not there is the item read's own refusal, never a missing path.
    const noProject = await refusal(discovery.readFile({ project: `no-such-project-${runId}`, repo, path: file, ref: found.pushedCommit, maxBytes: 1_000 }), 'a project that is not there, at a commit');
    const noProjectListed = await refusal(discovery.listFolder({ project: `no-such-project-${runId}`, repo, path: '/', ref: found.pushedCommit }), 'a project that is not there, listed at a commit');
    return `${listed.kind === 'folder' ? listed.entries.length : 0} entries at the branch's root; a repo that is not there refused (404, ${noRepo.typeKey ?? 'no type'}; at a commit ${noRepoAtCommit.typeKey ?? 'no type'}); a project that is not there, at a commit, refused (${noProject.status}, ${noProject.typeKey ?? 'no type'}; listed ${noProjectListed.status})`;
  },
});

export const discoveryTag = (context: AdoLiveContext): Check => ({
  id: 'discovery-tag',
  service,
  title: 'Discovery reads a file at an annotated tag, at the commit the tag points to',
  creates: 'an annotated tag on the pushed commit, deleted again by the check itself',
  needs: ['push'],
  run: async (check) => {
    const discovery = discoveryOf(context);
    const { client, project, repo, runId, found } = context;
    const tag = `live-check-${runId}`;
    const made = await client.post<{ objectId?: string }>(`git/repositories/${encodeURIComponent(repo)}/annotatedtags`, {
      project,
      query: { 'api-version': API },
      body: { name: tag, taggedObject: { objectId: found.pushedCommit }, message: `Live check ${runId}. Safe to delete.` },
    });
    if (!made.objectId) {
      throw new Error('the tag was made without an object ID');
    }
    check.cleanup(`the tag ${tag} in ${repo}`, () =>
      client
        .post<unknown>(`git/repositories/${encodeURIComponent(repo)}/refs`, { project, query: { 'api-version': API }, body: [{ name: `refs/tags/${tag}`, oldObjectId: made.objectId, newObjectId: '0'.repeat(40) }] })
        .then(() => undefined),
    );
    for (const ref of [tag, `refs/tags/${tag}`]) {
      const read = await discovery.readFile({ project, repo, path: `live-check-${runId}.md`, ref, maxBytes: 1_000 });
      if (read.kind !== 'file' || read.ref.kind !== 'tag' || read.ref.commit !== found.pushedCommit) {
        throw new Error(`the file at ${ref}: ${describe(read)} (the tag's own object is ${made.objectId})`);
      }
    }
    return `the tag's object is ${made.objectId.slice(0, 8)}, read at the commit ${found.pushedCommit.slice(0, 8)}`;
  },
});

export const discoveryWorkItem = (context: AdoLiveContext): Check => ({
  id: 'discovery-work-item',
  service,
  title: 'Discovery reads the test work item whole by its ID alone, with its project and links, and is refused one that is not there',
  needs: ['work-item'],
  run: async () => {
    const discovery = discoveryOf(context);
    const read = await discovery.readWorkItem(context.found.itemId);
    if (read.id !== context.found.itemId || !sameName(read.project, context.project) || !read.title || !read.type || !read.state || read.rev < 1 || !read.stateCategory) {
      throw new Error(`the work item was read as ${JSON.stringify({ ...read, fields: read.fields.length })}`);
    }
    const unread = read.links.filter((link) => link.id !== null && !link.title);
    if (unread.length > 0) {
      throw new Error(`these linked work items were not read with their titles: ${unread.map((link) => link.id).join(', ')}`);
    }
    const missing = await refusal(discovery.readWorkItem(2_000_000_000), 'a work item that is not there');
    if (missing.status !== 404) {
      throw new Error(`a work item that is not there was refused with ${missing.status}, not 404`);
    }
    return `a ${read.type} in ${read.stateCategory}, ${read.fields.length} fields with text, ${read.links.length} links (${[...new Set(read.links.map((link) => link.relation))].join(', ') || 'none'}); one not there refused (404, ${missing.typeKey ?? 'no type'})`;
  },
});

export const discoveryWorkItemRevision = (context: AdoLiveContext): Check => ({
  id: 'discovery-work-item-revision',
  service,
  title: "Discovery reads the test work item as it was at its first revision and at its latest, the latest as the item reads now, and is refused a revision it never had (story 898)",
  needs: ['work-item'],
  run: async () => {
    const discovery = discoveryOf(context);
    const now = await discovery.readWorkItem(context.found.itemId);
    const first = await discovery.readWorkItemAt(context.found.itemId, 1);
    if (first.id !== now.id || first.rev !== 1 || !sameName(first.project, context.project) || !first.title || !first.type) {
      throw new Error(`the first revision was read as ${JSON.stringify({ ...first, fields: first.fields.length })}`);
    }
    const latest = await discovery.readWorkItemAt(context.found.itemId, now.rev);
    const same = (read: typeof now) => JSON.stringify([read.rev, read.title, read.state, read.fields, read.links.map((link) => [link.relation, link.id])]);
    if (same(latest) !== same(now)) {
      throw new Error(`the latest revision was read as ${same(latest)}, and the item now as ${same(now)}`);
    }
    const never = await refusal(discovery.readWorkItemAt(context.found.itemId, now.rev + 1), 'a revision the work item never had');
    if (never.status !== 404) {
      throw new Error(`a revision the work item never had was refused with ${never.status}, not 404`);
    }
    return `revision 1 of ${now.rev} read (${first.fields.length} fields with text then, ${now.fields.length} now), the latest as the item reads now; revision ${now.rev + 1} refused (404, ${never.typeKey ?? 'no type'})`;
  },
});

export const discoverySearchWorkItems = (context: AdoLiveContext): Check => ({
  id: 'discovery-search-work-items',
  service,
  title: "Discovery's work item search finds work items of the project, each with its ID, type, state, title and the passages that matched, without the search's highlighting, and finds none for words in none",
  run: async () => {
    const discovery = discoveryOf(context);
    const found = await discovery.searchWorkItems({ text: 'the', project: context.project, top: 5 });
    if (found.total < 1 || found.hits.length === 0) {
      throw new Error(`a search for "the" found ${found.total} work items in the project`);
    }
    const wrong = found.hits.filter((hit) => !(hit.id > 0 && sameName(hit.project, context.project) && hit.type && hit.state && hit.title));
    if (wrong.length > 0 || found.hits.some((hit) => hit.highlights.some((passage) => /highlighthit/i.test(passage)))) {
      throw new Error(`the hits were read as ${JSON.stringify(found.hits.map((hit) => ({ ...hit, highlights: hit.highlights.length })))}`);
    }
    const none = await discovery.searchWorkItems({ text: `zq${context.runId}xv`, project: context.project, top: 5 });
    if (none.total !== 0 || none.hits.length !== 0) {
      throw new Error(`a search for words in no work item found ${none.total}`);
    }
    return `${found.total} found, ${found.hits.length} given, information code ${found.infoCode}; ${found.hits.reduce((sum, hit) => sum + hit.highlights.length, 0)} passages`;
  },
});

export const discoverySearchCode = (context: AdoLiveContext): Check => ({
  id: 'discovery-search-code',
  service,
  title: "Discovery's Code Search finds a word of a file on the repo's default branch in that repo, with the file's branch and commit, and in the whole organization, and finds none for words in none",
  run: async () => {
    const discovery = discoveryOf(context);
    const { project, repo, runId } = context;
    // A word from a text file at the root of the default branch, which Code Search has had time to index.
    const root = await discovery.listFolder({ project, repo, path: '/', ref: null });
    if (root.kind !== 'folder') {
      throw new Error(`the default branch's root was read as ${describe(root)}`);
    }
    let word: { path: string; word: string } | null = null;
    for (const entry of root.entries.filter((each) => !each.folder && /\.(md|txt|json|ts|js|rs|toml|ya?ml)$/i.test(each.path)).slice(0, 5)) {
      const file = await discovery.readFile({ project, repo, path: entry.path, ref: null, maxBytes: 64 * 1024 });
      const longest = file.kind === 'file' && file.text ? [...new Set(file.text.match(/[A-Za-z]{7,20}/g) ?? [])].sort((a, b) => b.length - a.length)[0] : undefined;
      if (longest) {
        word = { path: entry.path, word: longest };
        break;
      }
    }
    if (!word) {
      throw new Error(`no text file at the root of the default branch has a word to search for (${root.entries.map((each) => each.path).join(', ') || 'empty'})`);
    }
    const inRepo = await discovery.searchCode({ text: word.word, project, repo, top: 10 });
    const own = inRepo.hits.find((hit) => hit.path.toLowerCase() === word.path.toLowerCase());
    if (inRepo.hits.length === 0 || inRepo.hits.some((hit) => !sameName(hit.repo, repo) || !sameName(hit.project, project))) {
      throw new Error(`a search for "${word.word}" in the repo found ${JSON.stringify(inRepo)}`);
    }
    if (inRepo.hits.some((hit) => hit.matches < 1 || !hit.branch || (hit.commit !== null && !COMMIT_ID.test(hit.commit)))) {
      throw new Error(`the hits were read without their branch, commit or matches: ${JSON.stringify(inRepo.hits)}`);
    }
    const everywhere = await discovery.searchCode({ text: word.word, top: 10 });
    if (everywhere.total < inRepo.total) {
      throw new Error(`a search of the whole organization found ${everywhere.total}, fewer than the repo's ${inRepo.total}`);
    }
    const none = await discovery.searchCode({ text: `zq${runId}xv`, project, top: 5 });
    if (none.total !== 0) {
      throw new Error(`a search for words in no file found ${none.total}`);
    }
    return `"${word.word}" from ${word.path}: ${inRepo.total} in the repo${own ? ', that file among them' : ', that file not among them yet'}, on ${inRepo.hits[0]!.branch}${inRepo.hits[0]!.commit ? ' with a commit' : ' with no commit'}; ${everywhere.total} in the organization; information code ${inRepo.infoCode}`;
  },
});

/** The status a call was refused with, failing unless it was 404. */
async function notFound(call: Promise<unknown>, what: string): Promise<string> {
  const refused = await refusal(call, what);
  if (refused.status !== 404) {
    throw new Error(`${what} was refused with ${refused.status}, not 404`);
  }
  return refused.typeKey ?? 'no type';
}

export const discoveryWiki = (context: AdoLiveContext): Check => ({
  id: 'discovery-wiki',
  service,
  title: "Discovery reads the project's own wiki, found by its type: its top pages, a page with its text and the pages under it, a page wiki search found by the path it gave; tells a page that is not there apart; and is refused a wiki that is not there (story 994)",
  run: async () => {
    const discovery = discoveryOf(context);
    const { project, runId } = context;
    const root = await discovery.readWikiPage({ project, wiki: null, path: '/' });
    if (root.kind === 'no-wiki') {
      throw new Skip(`the project has no wiki of its own${root.wikis.length > 0 ? ` (it has ${root.wikis.length} code wiki(s))` : ''}, so there is no page to read`);
    }
    if (root.kind !== 'page' || root.content !== '' || root.subPages.length === 0) {
      throw new Error(`the wiki's root was read as ${JSON.stringify(root.kind === 'page' ? { ...root, content: root.content.length } : root)}`);
    }
    const top = await discovery.readWikiPage({ project, wiki: root.wiki, path: root.subPages[0]! });
    if (top.kind !== 'page' || top.path !== root.subPages[0] || top.wiki !== root.wiki) {
      throw new Error(`the top page ${root.subPages[0]} was read as ${JSON.stringify(top.kind === 'page' ? { ...top, content: top.content.length } : top)}`);
    }
    // A word of that page, which wiki search finds; the page it names is read back by the path it gave, which is not the path of its file.
    const word = [...new Set(top.content.match(/[A-Za-z]{7,20}/g) ?? [])].sort((a, b) => b.length - a.length)[0];
    let searched = 'no word in the top page to search for';
    if (word) {
      const found = await discovery.searchWiki({ text: word, project, top: 10 });
      const hit = found.hits.find((each) => sameName(each.wiki, root.wiki));
      if (!hit) {
        throw new Error(`wiki search for "${word}" found no page of the wiki "${root.wiki}" (${found.total} in all)`);
      }
      if (/\.md$/i.test(hit.path) || found.hits.some((each) => each.highlights.some((passage) => /highlighthit/i.test(passage)))) {
        throw new Error(`wiki search gave ${JSON.stringify(found.hits.map((each) => ({ ...each, highlights: each.highlights.length })))}`);
      }
      const read = await discovery.readWikiPage({ project, wiki: hit.wiki, path: hit.path });
      if (read.kind !== 'page') {
        throw new Error(`the page wiki search named, ${hit.path}, was read as ${read.kind}`);
      }
      searched = `"${word}" found ${found.total} time(s), ${hit.path} read back`;
    }
    const missing = await discovery.readWikiPage({ project, wiki: root.wiki, path: `/no-such-page-${runId}` });
    if (missing.kind !== 'missing') {
      throw new Error(`a page that is not there was read as ${missing.kind}`);
    }
    const noWiki = await notFound(discovery.readWikiPage({ project, wiki: `no-such-wiki-${runId}`, path: '/' }), 'a wiki that is not there');
    return `the wiki "${root.wiki}" has ${root.subPages.length} top page(s); ${top.path} has ${top.content.split('\n').length} line(s) and ${top.subPages.length} page(s) under it; ${searched}; a page not there told apart; a wiki not there refused (404, ${noWiki})`;
  },
});

export const discoveryPipelineRuns = (context: AdoLiveContext): Check => ({
  id: 'discovery-pipeline-runs',
  service,
  title: "Discovery lists the project's pipeline runs newest first, of one pipeline, on one branch and of a failed result, and reads a failed run with its failed steps and the end of each step's log, and with no log at all for no lines; and is refused a run that is not there (story 994)",
  run: async () => {
    const discovery = discoveryOf(context);
    const { project } = context;
    const list = (query: { pipeline?: number; branch?: string; result?: string }, top = 10) => discovery.listPipelineRuns({ project, pipeline: query.pipeline ?? null, branch: query.branch ?? null, result: query.result ?? null, top });
    const runs = await list({});
    if (runs.length === 0) {
      throw new Skip('the project has no pipeline run to list');
    }
    const wrong = runs.filter((run) => !(run.id > 0 && run.pipeline.id > 0 && run.pipeline.name && run.status && run.number && run.queued));
    const ordered = runs.every((run, index) => index === 0 || (runs[index - 1]!.queued ?? '') >= (run.queued ?? ''));
    if (wrong.length > 0 || !ordered) {
      throw new Error(`the runs were listed as ${JSON.stringify(runs.slice(0, 3))}${ordered ? '' : ', not newest first'}`);
    }
    const first = runs[0]!;
    const ofPipeline = await list({ pipeline: first.pipeline.id });
    const onBranch = first.branch ? await list({ branch: first.branch }) : [];
    if (ofPipeline.some((run) => run.pipeline.id !== first.pipeline.id) || onBranch.some((run) => run.branch !== first.branch)) {
      throw new Error(`the runs of pipeline ${first.pipeline.id} and on ${first.branch ?? 'no branch'} include others: ${JSON.stringify([...ofPipeline, ...onBranch].map((run) => [run.id, run.pipeline.id, run.branch]))}`);
    }
    const failed = await list({ result: 'failed' }, 5);
    if (failed.some((run) => run.result !== 'failed')) {
      throw new Error(`the failed runs include ${failed.filter((run) => run.result !== 'failed').map((run) => `${run.id} (${run.result})`).join(', ')}`);
    }
    const missing = await notFound(discovery.readPipelineRun({ project, run: 2_000_000_000, steps: DISCOVERY_LIMITS.runSteps, lines: 30 }), 'a run that is not there');
    const listed = `${runs.length} run(s), the newest ${first.id} of "${first.pipeline.name}"; ${ofPipeline.length} of its pipeline, ${onBranch.length} on its branch; a run not there refused (404, ${missing})`;
    if (failed.length === 0) {
      return `${listed}; no failed run among the latest, so none read`;
    }
    const target = failed[0]!;
    const read = await discovery.readPipelineRun({ project, run: target.id, steps: DISCOVERY_LIMITS.runSteps, lines: 30 });
    if (read.id !== target.id || read.result !== 'failed' || (read.failed.total === 0 && read.refused.length === 0)) {
      throw new Error(`the failed run ${target.id} was read as ${JSON.stringify({ ...read, failed: read.failed.total })}`);
    }
    if (read.failed.steps.length !== Math.min(read.failed.total, DISCOVERY_LIMITS.runSteps) || read.failed.steps.some((step) => step.logTail.length > 30 || step.logTail.length > step.logLines)) {
      throw new Error(`the failed steps were read as ${JSON.stringify(read.failed.steps.map((step) => ({ step: step.step, tail: step.logTail.length, lines: step.logLines })))}`);
    }
    const bare = await discovery.readPipelineRun({ project, run: target.id, steps: DISCOVERY_LIMITS.runSteps, lines: 0 });
    if (bare.failed.total !== read.failed.total || bare.failed.steps.some((step) => step.logTail.length > 0 || step.logLines > 0)) {
      throw new Error(`with no log lines asked for, the run was read as ${JSON.stringify(bare.failed.steps.map((step) => ({ step: step.step, tail: step.logTail.length, lines: step.logLines })))}`);
    }
    return `${listed}; failed run ${target.id}: ${read.failed.total} failed step(s), ${read.failed.steps.map((step) => `"${step.step}" ${step.logTail.length} of ${step.logLines} lines`).join(', ') || 'none'}${read.refused.length > 0 ? `, refused to start: ${read.refused.length}` : ''}; with no lines, no log read`;
  },
});

export const discoveryPullRequests = (context: AdoLiveContext): Check => ({
  id: 'discovery-pull-requests',
  service,
  title: "Discovery lists the repo's pull requests newest first, by status and words of the title, finding the suite's own, and reads it with its whole description and its general thread, leaving out what Azure DevOps wrote itself; and is refused one that is not there (story 994)",
  needs: ['threads'],
  run: async () => {
    const discovery = discoveryOf(context);
    const { project, repo, runId, found } = context;
    const mine = found.pullRequest;
    if (!mine) {
      throw new Error('the suite opened no pull request');
    }
    const list = (status: 'active' | 'completed' | 'abandoned' | 'all', title: string | null = null) => discovery.listPullRequests({ project, repo, status, title, top: 10 });
    const all = await list('all');
    const ordered = all.every((pull, index) => index === 0 || all[index - 1]!.id > pull.id);
    if (!all.some((pull) => pull.id === mine.id) || !ordered) {
      throw new Error(`the repo's pull requests were listed as ${all.map((pull) => pull.id).join(', ') || 'none'}${ordered ? '' : ', not newest first'}, without ${mine.id}`);
    }
    // Any one of the words finds a title, whole and in any case: the run's ID, with a word in no title, finds this run's pull requests alone; a part of it finds none of them.
    const byTitle = await list('all', `zq${runId}xv ${runId.toUpperCase()}`);
    const ofRun = (pull: { title: string }) => titleHasAnyWord(pull.title, runId);
    const part = await list('all', runId.slice(0, -1));
    if (!byTitle.some((pull) => pull.id === mine.id) || !byTitle.every(ofRun) || part.some(ofRun)) {
      throw new Error(`a search of the titles for this run's ID found ${byTitle.map((pull) => `${pull.id} "${pull.title}"`).join(', ') || 'none'}, and for a part of it ${part.map((pull) => pull.id).join(', ') || 'none'}`);
    }
    const listedMine = byTitle.find((pull) => pull.id === mine.id)!;
    const status = listedMine.status as 'active' | 'abandoned';
    const other = status === 'active' ? 'completed' : 'active';
    const [same, others] = [await list(status, runId), await list(other, runId)];
    if (!same.some((pull) => pull.id === mine.id) || same.some((pull) => pull.status !== status) || others.some((pull) => pull.id === mine.id || pull.status !== other)) {
      throw new Error(`the pull request, ${status}, was not listed by its status alone: ${JSON.stringify([...same, ...others].map((pull) => [pull.id, pull.status]))}`);
    }
    const read = await discovery.readPullRequest({ project, repo, id: mine.id });
    const general = read.threads.find((thread) => thread.comments.some((comment) => comment.text.includes(`General comment from live check ${runId}`)));
    if (!read.description || read.title !== listedMine.title || !general || read.threads.some((thread) => thread.comments.length === 0) || !read.author) {
      throw new Error(`the pull request was read as ${JSON.stringify({ ...read, description: read.description.length, threads: read.threads.map((thread) => [thread.status, thread.filePath, thread.comments.length]) })}`);
    }
    const missing = await notFound(discovery.readPullRequest({ project, repo, id: 2_000_000_000 }), 'a pull request that is not there');
    return `${all.length} listed, ${mine.id} (${status}) found with ${byTitle.length - 1} other(s) of this run by its ID in the title, none by a part of it; read with ${read.description.length} characters of description, ${read.threads.length} thread(s) people wrote (${[...new Set(read.threads.map((thread) => thread.status ?? 'none'))].join(', ')}), ${read.reviewers.length} reviewer(s); one not there refused (404, ${missing})`;
  },
});

export const discoveryWorkItemComments = (context: AdoLiveContext): Check => ({
  id: 'discovery-work-item-comments',
  service,
  title: "Discovery reads the test work item's comments by its ID alone, newest first, with how many it has, the suite's own among them; and is refused a work item that is not there (story 994)",
  needs: ['comment'],
  run: async () => {
    const discovery = discoveryOf(context);
    const { project, runId, found } = context;
    const read = await discovery.readWorkItemComments(found.itemId, 25);
    if (read.id !== found.itemId || !sameName(read.project, project) || read.total < 1 || read.comments.length === 0 || read.comments.length > read.total) {
      throw new Error(`the comments were read as ${JSON.stringify({ ...read, comments: read.comments.length })}`);
    }
    const newestFirst = read.comments.every((comment, index) => index === 0 || read.comments[index - 1]!.created >= comment.created);
    if (!newestFirst || !read.comments.some((comment) => comment.text.includes(`live check ${runId}`)) || read.comments.some((comment) => !comment.author || /<\/?(div|p|br)\b/i.test(comment.text))) {
      throw new Error(`the comments were read as ${JSON.stringify(read.comments.map((comment) => ({ author: comment.author, created: comment.created, text: comment.text.slice(0, 60) })))}`);
    }
    const missing = await notFound(discovery.readWorkItemComments(2_000_000_000, 5), 'a work item that is not there');
    return `${read.comments.length} of ${read.total} comment(s), newest first, the suite's among them; one not there refused (404, ${missing})`;
  },
});

/** The discovery checks, in the order they run. */
export const DISCOVERY_CHECKS = [
  discoveryRepos,
  discoveryRead,
  discoveryTag,
  discoveryWorkItem,
  discoveryWorkItemRevision,
  discoverySearchWorkItems,
  discoverySearchCode,
  discoveryWiki,
  discoveryPipelineRuns,
  discoveryPullRequests,
  discoveryWorkItemComments,
];
