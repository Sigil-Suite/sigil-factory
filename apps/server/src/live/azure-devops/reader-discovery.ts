// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { DISCOVERY_LIMITS } from '../../discovery/rules.js';
import type { DiscoveredRepo, DiscoveryGateway } from '../../orchestrator/ports.js';
import { Skip, type Check } from '../runner.js';
import { service, type AdoLiveContext, type ReaderTarget } from './context.js';

/**
 * The stored reader credential as discovery signs in with it (story 900): that the check of
 * Credentials finds a read-only one so, that it searches and reads, and that Azure DevOps keeps
 * it to what its memberships let it read. Skipped when no reader is stored. Nothing is changed.
 *
 *   npm run test:live -- --project <project> --repo <repo> --only reader --yes
 *
 * runs these alone, with the suite's own credential beside them to compare what each can see.
 */

const readerOf = ({ target }: AdoLiveContext): ReaderTarget => {
  if (!target.reader) {
    throw new Skip('no reader credential is stored');
  }
  return target.reader;
};

const key = (repo: Pick<DiscoveredRepo, 'project' | 'name'>) => `${repo.project}/${repo.name}`.toLowerCase();

/** How Azure DevOps refuses an identity a repo it may not read: as one that is not there (404), or forbidden (403). Any other status is not a refusal of that. */
const REFUSED = [403, 404];

/** The longest word of a text, to search for; undefined when it has none. */
const longestWord = (text: string | null) => (text ? [...new Set(text.match(/[A-Za-z]{7,20}/g) ?? [])].sort((a, b) => b.length - a.length)[0] : undefined);

/** The HTTP status a call was refused with (an `AdoHttpError`'s), or null when it was answered. */
async function refusedWith(call: () => Promise<unknown>): Promise<number | null> {
  try {
    await call();
    return null;
  } catch (error) {
    const status = (error as { status?: unknown } | null)?.status;
    if (typeof status === 'number') {
      return status;
    }
    throw error;
  }
}

export const readerReadOnly = (context: AdoLiveContext): Check => ({
  id: 'reader-read-only',
  service,
  title: 'The stored reader credential is found to have no write access, as the Credentials screen shows it: "No write access found"',
  run: async () => {
    const access = await readerOf(context).access();
    if (!access) {
      throw new Error('the check found no reader stored');
    }
    if (access.state !== 'read-only') {
      throw new Error(`the reader was judged ${access.state}: ${access.message}`);
    }
    return `as ${access.owner ?? 'nobody named'}: ${access.message}`;
  },
});

export const readerReads = (context: AdoLiveContext): Check => ({
  id: 'reader-reads',
  service,
  title: "As the reader, discovery lists the repo, reads a file of it at its default branch and again at the commit it named, and finds a word of that file with Code Search and searches the project's work items",
  run: async () => {
    const reader = readerOf(context).discovery;
    const { project, repo } = context;
    const repos = await reader.listRepos(project);
    if (!repos.some((each) => key(each) === key({ project, name: repo }))) {
      throw new Error(`the reader's list of "${project}" has no "${repo}": ${repos.map((each) => each.name).join(', ') || 'none'}; give it a membership that lets it read the repo`);
    }
    const root = await reader.listFolder({ project, repo, path: '/', ref: null });
    if (root.kind !== 'folder') {
      throw new Error(`the default branch's root was read as ${root.kind}`);
    }
    let found: { path: string; word: string; commit: string } | null = null;
    for (const entry of root.entries.filter((each) => !each.folder && /\.(md|txt|json|ts|js|rs|toml|ya?ml)$/i.test(each.path)).slice(0, 5)) {
      const file = await reader.readFile({ project, repo, path: entry.path, ref: null, maxBytes: DISCOVERY_LIMITS.fileBytes });
      const longest = file.kind === 'file' ? longestWord(file.text) : undefined;
      if (file.kind === 'file' && longest) {
        found = { path: entry.path, word: longest, commit: file.ref.commit };
        break;
      }
    }
    if (!found) {
      throw new Error('no text file at the root of the default branch has a word to search for');
    }
    const atCommit = await reader.readFile({ project, repo, path: found.path, ref: found.commit, maxBytes: DISCOVERY_LIMITS.fileBytes });
    if (atCommit.kind !== 'file' || atCommit.ref.kind !== 'commit' || atCommit.ref.commit !== found.commit) {
      throw new Error(`${found.path} at ${found.commit} was read as ${atCommit.kind}`);
    }
    const searched = await reader.searchCode({ text: found.word, project, repo, top: 10 });
    if (searched.total === 0) {
      throw new Error(`a search for "${found.word}" as the reader found nothing in the repo`);
    }
    // Work item search as the reader: in the project only, finding something there when the suite's identity does, and nothing for words in none.
    const items = await reader.searchWorkItems({ text: 'the', project, top: 5 });
    const outside = items.hits.filter((hit) => hit.project.toLowerCase() !== project.toLowerCase());
    if (outside.length > 0) {
      throw new Error(`a work item search in "${project}" as the reader found items of ${[...new Set(outside.map((hit) => hit.project))].join(', ')}`);
    }
    const suiteItems = context.target.discovery ? (await context.target.discovery.searchWorkItems({ text: 'the', project, top: 5 })).total : 0;
    if (suiteItems > 0 && items.total === 0) {
      throw new Error(`a work item search for "the" in "${project}" found nothing as the reader, and ${suiteItems} as the suite's identity; give it a membership that lets it read the project's work items`);
    }
    const none = await reader.searchWorkItems({ text: `zq${context.runId}xv`, project, top: 5 });
    if (none.total !== 0) {
      throw new Error(`a work item search for words in none found ${none.total} as the reader`);
    }
    return `${found.path} read at ${found.commit.slice(0, 12)}; "${found.word}" found ${searched.total} time(s) in the repo; ${items.total} work item(s) for "the" in "${project}" (${suiteItems} as the suite's identity), none for words in none`;
  },
});

export const readerMemberships = (context: AdoLiveContext): Check => ({
  id: 'reader-memberships',
  service,
  title: "Azure DevOps keeps the reader to its memberships: the repos it lists are among the suite's, and a repo only the suite sees is refused to the reader (403 or 404), read and listed, at its default branch and at a commit, and Code Search finds nothing of it",
  run: async () => {
    const reader = readerOf(context).discovery;
    const suite: DiscoveryGateway | undefined = context.target.discovery;
    if (!suite) {
      throw new Error('the live checks were not given the discovery gateway');
    }
    const [theirs, ours] = [await reader.listRepos(null), await suite.listRepos(null)];
    const seen = new Set(ours.map(key));
    const extra = theirs.filter((each) => !seen.has(key(each)));
    if (extra.length > 0) {
      throw new Error(`the reader lists ${extra.length} repo(s) the suite's credential does not: ${extra.slice(0, 3).map(key).join(', ')}`);
    }
    const readable = new Set(theirs.map(key));
    const hidden = ours.find((each) => !readable.has(key(each)) && each.defaultBranch !== null);
    if (!hidden) {
      throw new Skip(`the reader lists every one of the ${ours.length} repo(s) the suite's credential does, so no refusal can be seen; remove it from one project's Readers group (or a repo's Read permission) to see one`);
    }
    // The commit the suite reads at the default branch's root, which the reader may not reach.
    const head = await suite.listFolder({ project: hidden.project, repo: hidden.name, path: '/', ref: null });
    if (head.kind === 'no-ref') {
      throw new Error(`the suite could not read "${hidden.name}" at its default branch`);
    }
    const calls = {
      read: () => reader.readFile({ project: hidden.project, repo: hidden.name, path: '/', ref: null, maxBytes: 1_000 }),
      list: () => reader.listFolder({ project: hidden.project, repo: hidden.name, path: '/', ref: null }),
      readAtCommit: () => reader.readFile({ project: hidden.project, repo: hidden.name, path: '/', ref: head.ref.commit, maxBytes: 1_000 }),
      listAtCommit: () => reader.listFolder({ project: hidden.project, repo: hidden.name, path: '/', ref: head.ref.commit }),
    };
    const statuses: Record<string, number | null> = {};
    for (const [name, call] of Object.entries(calls)) {
      statuses[name] = await refusedWith(call);
    }
    const answered = Object.entries(statuses).filter(([, status]) => status === null);
    if (answered.length > 0) {
      throw new Error(`the reader was answered, not refused, for ${answered.map(([name]) => name).join(', ')} of a repo it does not list`);
    }
    const otherwise = Object.entries(statuses).filter(([, status]) => status !== null && !REFUSED.includes(status));
    if (otherwise.length > 0) {
      throw new Error(`the reader's calls of a repo it does not list were refused with ${otherwise.map(([name, status]) => `${status} (${name})`).join(', ')}, not 403 or 404`);
    }
    // Code Search finds nothing of it for the reader: a word of one of its files is not found in it as the reader, in the whole organization.
    let searched = 'Code Search not compared: no text file at its root has a word to search for';
    for (const entry of head.kind === 'folder' ? head.entries.filter((each) => !each.folder).slice(0, 5) : []) {
      const file = await suite.readFile({ project: hidden.project, repo: hidden.name, path: entry.path, ref: null, maxBytes: DISCOVERY_LIMITS.fileBytes });
      const word = file.kind === 'file' ? longestWord(file.text) : undefined;
      if (!word) {
        continue;
      }
      const inHidden = (answer: { hits: { project: string; repo: string }[] }) => answer.hits.filter((hit) => key({ project: hit.project, name: hit.repo }) === key(hidden)).length;
      const suiteFound = inHidden(await suite.searchCode({ text: word, project: hidden.project, repo: hidden.name, top: 25 }));
      const readerFound = inHidden(await reader.searchCode({ text: word, top: 25 }));
      if (readerFound > 0) {
        throw new Error(`Code Search as the reader found "${word}" in ${readerFound} file(s) of "${hidden.name}", a repo it does not list`);
      }
      searched = suiteFound > 0 ? `"${word}" found in it as the suite's identity and not as the reader` : `"${word}" found in it as neither (not indexed yet, so nothing shown)`;
      break;
    }
    return `${theirs.length} of the suite's ${ours.length} repo(s) listed; a repo it does not list refused with ${[...new Set(Object.values(statuses))].join(', ')} (read, list, and both at a commit); ${searched}`;
  },
});

/** What a reader token needs to read each kind of thing beyond code and work items (story 994). */
const SCOPE = { wiki: 'Wiki (Read)', runs: 'Build (Read)' } as const;

/** A call's answer, or the scope the reader lacks when Azure DevOps refuses it with 401 or 403. */
async function asReader<T>(call: () => Promise<T>, scope: string | null): Promise<T> {
  try {
    return await call();
  } catch (error) {
    const status = (error as { status?: unknown } | null)?.status;
    if (status === 401 || status === 403) {
      throw new Error(`the reader was refused (${status})${scope ? `: give its token the scope ${scope}` : ''}`, { cause: error });
    }
    throw error;
  }
}

export const readerOtherReads = (context: AdoLiveContext): Check => ({
  id: 'reader-other-reads',
  service,
  title: "As the reader, discovery reads the project's wiki, its pipeline runs and a failed run's steps with the end of their logs, the repo's pull requests and the newest with its threads, and a work item's comments; a refusal names the scope its token lacks (story 994)",
  run: async () => {
    const reader = readerOf(context).discovery;
    const { project, repo } = context;
    const said: string[] = [];
    const root = await asReader(() => reader.readWikiPage({ project, wiki: null, path: '/' }), SCOPE.wiki);
    if (root.kind === 'page') {
      const top = root.subPages[0];
      const page = top ? await asReader(() => reader.readWikiPage({ project, wiki: root.wiki, path: top }), SCOPE.wiki) : root;
      if (page.kind !== 'page') {
        throw new Error(`the wiki's page ${top} was read as ${page.kind}`);
      }
      said.push(`the wiki "${root.wiki}": ${root.subPages.length} top page(s), ${page.path} of ${page.content.length} characters`);
    } else {
      said.push(root.kind === 'no-wiki' ? "no wiki of the project's own" : `the wiki's root read as ${root.kind}`);
    }
    const runs = await asReader(() => reader.listPipelineRuns({ project, pipeline: null, branch: null, result: null, top: 10 }), SCOPE.runs);
    const failed = runs.find((run) => run.result === 'failed');
    if (failed) {
      const read = await asReader(() => reader.readPipelineRun({ project, run: failed.id, steps: DISCOVERY_LIMITS.runSteps, lines: 5 }), SCOPE.runs);
      if (read.failed.steps.some((step) => step.logLines > 0 && step.logTail.length === 0)) {
        throw new Error(`the failed run ${failed.id} was read with no log text of a step that has some`);
      }
      said.push(`${runs.length} pipeline run(s); failed run ${failed.id} with ${read.failed.total} failed step(s), ${read.failed.steps.reduce((sum, step) => sum + step.logTail.length, 0)} log line(s) given`);
    } else {
      said.push(`${runs.length} pipeline run(s), none failed among them`);
    }
    const pulls = await asReader(() => reader.listPullRequests({ project, repo, status: 'all', title: null, top: 10 }), null);
    if (pulls[0]) {
      const read = await asReader(() => reader.readPullRequest({ project, repo, id: pulls[0]!.id }), null);
      said.push(`${pulls.length} pull request(s); ${read.id} with ${read.threads.length} thread(s) people wrote`);
    } else {
      said.push('no pull request in the repo');
    }
    const item = (await reader.searchWorkItems({ text: 'the', project, top: 1 })).hits[0];
    if (item) {
      const comments = await asReader(() => reader.readWorkItemComments(item.id, 5), null);
      if (comments.id !== item.id || comments.comments.length > Math.min(5, comments.total)) {
        throw new Error(`the comments of #${item.id} were read as ${JSON.stringify({ ...comments, comments: comments.comments.length })}`);
      }
      said.push(`#${item.id}: ${comments.comments.length} of ${comments.total} comment(s)`);
    } else {
      said.push('no work item found to read the comments of');
    }
    return said.join('; ');
  },
});

/** The reader's checks, in the order they run. */
export const READER_CHECKS = [readerReadOnly, readerReads, readerMemberships, readerOtherReads];
