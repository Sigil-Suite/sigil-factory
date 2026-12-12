// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { withFactorySection } from '../stages/prompt-sections.js';
import type { StagePrompt } from '../stages/prompts.js';
import type { FileChange } from '../workspace/changes.js';
import { repoFileWords, workItemWords, type PinnedSource, type SourceFile, type SourcesManifest } from './sources.js';

/**
 * The review's check of generated text against the plan's sources (story 899), with no I/O:
 * whether a review's change writes documents, decided from the files it changes alone; whether
 * the check runs, which it does when the review was given copies of sources from its plan;
 * and what the review's summary says of it. A review without the discovery tools, one given no
 * sources from the plan, and one whose change writes no document are told and say nothing of the
 * check: they are as they were before it.
 */

/**
 * The extensions of the files taken for documents: prose markup, not code. Not `.txt`, which as
 * often holds data or a build's input (`CMakeLists.txt`, `requirements.txt`, `robots.txt`, a
 * test's fixture) as prose.
 */
export const DOCUMENT_EXTENSIONS: readonly string[] = ['.md', '.markdown', '.mdx', '.rst', '.adoc', '.asciidoc', '.org'];

/** The names of the plain-text files taken for documents too, with no extension or `.txt`: a repo's own prose by convention. */
export const DOCUMENT_NAMES: readonly string[] = ['readme', 'changelog', 'contributing'];

/** Whether a path is a document's, by its extension or its name, in any case. */
export const isDocument = (path: string) => {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  const plain = name.endsWith('.txt') ? name.slice(0, -'.txt'.length) : name;
  return DOCUMENT_NAMES.includes(plain) || DOCUMENT_EXTENSIONS.some((extension) => name.endsWith(extension) && name.length > extension.length);
};

/** Whether a change leaves no text of its own: a deletion, or a rename with the text unchanged (git's score 100). */
const writesNothing = (change: FileChange) => change.status === 'deleted' || (change.status === 'renamed' && change.similarity === 100);

/** The documents a change writes: each one it adds, changes, renames or copies, by its new path, and none it only deletes or only moves. */
export const documentsWritten = (changes: readonly FileChange[]): string[] => [...new Set(changes.filter((change) => !writesNothing(change) && isDocument(change.path)).map((change) => change.path))];

/**
 * What a review does about the check, given sources from the plan: it runs when at least one of
 * them was copied, against those (`checked`), and the summary names the rest as not checked
 * (`uncopied`); it does not, and the summary says so, when none could be copied.
 */
export type SourceCheck = { ran: true; checked: PinnedSource[]; uncopied: PinnedSource[] } | { ran: false; why: 'not-copied' };

const within = (path: string, under: string) => {
  const [inner, outer] = [path.toLowerCase(), under.toLowerCase().replace(/\/$/, '')];
  return inner === outer || inner.startsWith(`${outer}/`);
};

/**
 * Whether a copy is of a source: a work item's by its words (`workItemWords`), and a repo's by
 * the words `source-fetch.ts` gives each copy (`repoFileWords`): this repo, project and commit,
 * and a path the source names or one within a folder it names.
 */
export function copyOf(file: Pick<SourceFile, 'source'>, source: PinnedSource): boolean {
  if (source.kind === 'work-item') {
    return file.source === workItemWords(source);
  }
  const rest = repoFileWords(source, '');
  if (!file.source.endsWith(rest)) {
    return false;
  }
  const path = file.source.slice(0, file.source.length - rest.length);
  return source.paths.some((each) => within(path, each));
}

/**
 * Whether a review checks its change against the plan's sources. Null, and nothing is said,
 * when the review was not given the discovery tools (`tools`: the setting is off, or no reader
 * credential is stored), its change writes no document, or it was given no sources from the plan;
 * `given` is what the runner gave the review of the sources (`giveSources`), null for none.
 */
export function sourceCheck(tools: boolean, documents: readonly string[], given: { pinned: readonly PinnedSource[]; manifest: SourcesManifest } | null): SourceCheck | null {
  if (!tools || documents.length === 0 || !given || given.pinned.length === 0) {
    return null;
  }
  const copied = (source: PinnedSource) => given.manifest.files.some((file) => copyOf(file, source));
  const checked = given.pinned.filter(copied);
  if (checked.length === 0) {
    return { ran: false, why: 'not-copied' };
  }
  return { ran: true, checked, uncopied: given.pinned.filter((source) => !copied(source)) };
}

/** Adds the review's instructions for the check, `text`, to its prompt when the check runs. Its version gains `+source-check-`. */
export const withSourceCheck = (prompt: StagePrompt, check: SourceCheck | null, text: string | null): StagePrompt => (check?.ran ? withFactorySection(prompt, 'source-check', text) : prompt);

/** The most sources the summary names one by one, and the most paths of one source. */
export const MAX_NAMED_SOURCES = 10;
export const MAX_NAMED_PATHS = 3;

/**
 * Text as a Markdown code span that shows it exactly: fenced by one backtick more than its
 * longest run of them, and padded with a space on each side when it starts or ends with a
 * backtick or a space, which the reader takes off again.
 */
export const codeSpan = (text: string) => {
  const fence = '`'.repeat(Math.max(0, ...[...text.matchAll(/`+/g)].map((run) => run[0].length)) + 1);
  const pad = /^[` ]|[` ]$/.test(text) ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
};

/** A source's paths as the summary names them: the first `MAX_NAMED_PATHS`, the rest counted. */
const pathsWords = (paths: readonly string[]) =>
  [...paths.slice(0, MAX_NAMED_PATHS).map(codeSpan), ...(paths.length > MAX_NAMED_PATHS ? [`and ${paths.length - MAX_NAMED_PATHS} more`] : [])].join(', ');

/** A pinned source as the summary names it. */
export const sourceWords = (source: PinnedSource) =>
  source.kind === 'work-item' ? `work item #${source.id} at revision ${source.rev}` : `${pathsWords(source.paths)} of "${source.repo}" in "${source.project}" at commit ${codeSpan(source.commit.slice(0, 12))}`;

/** Sources as the summary lists them: the first `MAX_NAMED_SOURCES` one by one, the rest counted. */
const listed = (sources: readonly PinnedSource[]) => [
  ...sources.slice(0, MAX_NAMED_SOURCES).map((source) => `- ${sourceWords(source)}`),
  ...(sources.length > MAX_NAMED_SOURCES ? [`- and ${sources.length - MAX_NAMED_SOURCES} more, which the job's record lists`] : []),
];

/** What the review's summary says of the check: that it ran and on which sources, or why it did not. Empty when nothing is said (`sourceCheck` gave null). */
export function sourceCheckNote(check: SourceCheck | null): string {
  if (!check) {
    return '';
  }
  if (!check.ran) {
    return "**Not checked against sources.** This change writes documents, but none of the sources from the plan that the review was given could be copied, so what they say about other repos and work items was not checked against them; the job's record says why.";
  }
  const count = check.checked.length;
  const missed = check.uncopied.length;
  return [
    `**Checked against the plan's sources.** This change writes documents, so the review checked what they say about other repos and work items against the ${count === 1 ? 'source' : `${count} sources`} from the plan that it was given and could be copied:`,
    '',
    ...listed(check.checked),
    ...(missed > 0 ? ['', `${missed === 1 ? 'One source' : `${missed} sources`} from the plan had nothing copied, so nothing was checked against ${missed === 1 ? 'it' : 'them'}; the job's record says why:`, '', ...listed(check.uncopied)] : []),
  ].join('\n');
}
