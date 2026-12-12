// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { JobEventView } from '@sigil-factory/shared';

/** One line of the transcript as the job detail screen shows it. */
export interface TranscriptEntry {
  key: string;
  createdAt: number;
  kind: 'System' | 'Assistant' | 'Thinking' | 'Tool call' | 'Tool result' | 'Error';
  tone: '' | 'ok' | 'run' | 'bad';
  title: string;
  /** Prose shown in full. */
  text?: string;
  /** Detail shown on request: tool input or output, or the summary of the agent's thinking. */
  body?: string;
  /** A plain fact about the line, shown beside its title: the exit code of a command that did not return 0. */
  note?: string;
}

interface Block {
  type?: string;
  text?: string;
  /** Of a thinking block: the summary of the agent's reasoning, empty where none was shown. */
  thinking?: string;
  /** Of a tool call: its ID, which its result names in `tool_use_id`. */
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
}

/** The tool that runs a shell command. */
const SHELL_TOOL = 'Bash';
/** How the agent's shell tool begins the result of a command that ran and did not return 0. */
const EXIT_CODE = /^Exit code (\d+)(?:\r?\n|$)/;

/**
 * The exit code of a shell command that ran to its end and did not return 0, or null for
 * every other tool result. The agent's SDK marks such a result as an error and begins it
 * with "Exit code 1", but the command did run: `grep` that found nothing, a formatter's
 * check that found a file to format. So the code is a fact about the call, not a failure
 * of it.
 *
 * Null, and so still a failed call when the result is marked as an error: a tool other
 * than the shell, or a result whose call is not known; a result that does not begin with
 * "Exit code" and a number (a command that was blocked, denied or timed out); and exit
 * code 0, which is never an error by itself.
 */
export function exitCodeOf(tool: string | undefined, isError: unknown, content: unknown): number | null {
  if (tool !== SHELL_TOOL || isError !== true) {
    return null;
  }
  const code = EXIT_CODE.exec(resultText(content))?.[1];
  return code === undefined || Number(code) === 0 ? null : Number(code);
}

const asBlocks = (content: unknown): Block[] => (Array.isArray(content) ? (content as Block[]) : typeof content === 'string' ? [{ type: 'text', text: content }] : []);

/** A one-line label for a tool call: the tool and the argument that identifies it. */
function toolTitle(name: string, input: unknown): string {
  const args = (input ?? {}) as Record<string, unknown>;
  const key = ['file_path', 'path', 'pattern', 'command', 'query', 'url'].find((candidate) => typeof args[candidate] === 'string');
  const value = key ? String(args[key]).split('\n')[0]! : '';
  return value ? `${name} ${value.length > 90 ? `${value.slice(0, 90)}…` : value}` : name;
}

function resultText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  return asBlocks(content)
    .map((block) => (typeof block.text === 'string' ? block.text : JSON.stringify(block)))
    .join('\n');
}

const lineCount = (text: string) => {
  const lines = text.split('\n').length;
  return lines === 1 ? '1 line' : `${lines} lines`;
};

const wordCount = (text: string) => {
  const words = text.split(/\s+/).filter(Boolean).length;
  return words === 1 ? '1 word' : `${words} words`;
};

/** A block of an assistant message that is the agent's thinking, which is not a turn of its own. */
const isThinking = (block: Block) => block.type === 'thinking' || block.type === 'redacted_thinking';

/** True when the job's events say its agent ran its commands without a sandbox. */
export const ranUnsandboxed = (events: JobEventView[]) => events.some((event) => event.type === 'sandbox' && (event.payload as { sandboxed?: unknown } | null)?.sandboxed === false);

/** The texts of a list in an event's payload, leaving out anything that is not one. */
const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter((each): each is string => typeof each === 'string') : []);

/** The entries of a list of objects in an event's payload. */
const records = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter((each): each is Record<string, unknown> => typeof each === 'object' && each !== null) : []);

/** Whether a `plugins` event says the job was not given a plugin its repo's settings turn on, or could not read them at all. */
const pluginsMissing = (payload: Record<string, unknown>) => records(payload.notLoaded).length > 0 || typeof payload.problem === 'string';

/** The plugins Claude Code could not load, as the `init` event lists them: each with why. */
const pluginErrors = (payload: Record<string, unknown>) => records(payload.pluginErrors).map((each) => `${String(each.plugin ?? 'a plugin')} (${String(each.message ?? each.type ?? 'no reason was given')})`);

/**
 * True when the job's events say a plugin its repo's settings turn on was not given to it, or one
 * it was given did not load in Claude Code (story 848).
 */
export const pluginsNotLoaded = (events: JobEventView[]) =>
  events.some((event) => {
    const payload = (event.payload ?? {}) as Record<string, unknown>;
    return (event.type === 'plugins' && pluginsMissing(payload)) || (event.type === 'init' && pluginErrors(payload).length > 0);
  });

/**
 * The line of a `plugins` event: each plugin the repo's settings turn on that the job was given,
 * from where, at which commit and without what, and each it was not, with why.
 */
function pluginsEntry(base: Pick<TranscriptEntry, 'createdAt' | 'key'>, payload: Record<string, unknown>): TranscriptEntry {
  const loaded = records(payload.loaded).map((each) => {
    const leftOut = texts(each.leftOut);
    const commit = typeof each.commit === 'string' ? ` at ${each.commit.slice(0, 12)}` : '';
    const folder = typeof each.path === 'string' ? `, ${each.path}` : '';
    return `Given ${String(each.plugin ?? 'a plugin')}, from ${String(each.from ?? 'an unknown repo')}${folder}${commit}${leftOut.length > 0 ? `, without its ${leftOut.join(', ')}` : ''}.`;
  });
  const missing = records(payload.notLoaded).map((each) => `Not given ${String(each.plugin ?? 'a plugin')}: ${String(each.reason ?? 'no reason was given')}.`);
  const lines = [...(typeof payload.problem === 'string' ? [`${payload.problem.charAt(0).toUpperCase()}${payload.problem.slice(1)}.`] : []), ...missing, ...loaded];
  const warn = pluginsMissing(payload);
  return { ...base, kind: 'System', tone: warn ? 'bad' : '', title: warn ? 'Plugins not loaded' : 'Plugins', text: lines.join('\n') || 'No plugin was declared.' };
}

/** What became of a discovery tool's call, as its `discovery` event says (story 897). */
const DISCOVERY_OUTCOMES: Record<string, string> = {
  answered: 'Answered',
  'not-found': 'Nothing was there',
  refused: 'Refused by Azure DevOps',
  'no-search': "Not searched, as the factory knows no address of the organization's search service",
  failed: 'Azure DevOps did not answer',
  'timed-out': 'Given up, as Azure DevOps took too long',
  invalid: 'Not called, as its arguments were not taken',
  limit: "Not called, as the job's discovery limit was reached",
};

/** The outcomes that say a call did not work, for the factory or the agent, rather than what Azure DevOps holds. */
const DISCOVERY_FAILED = new Set(['failed', 'timed-out', 'invalid']);

/** How many of a discovery call's arguments are shown, and how long each may be: the agent wrote them, and a record from before the factory cut them may hold any amount. */
const SHOWN_ARGUMENTS = 8;
const SHOWN_ARGUMENT_CHARS = 300;

/** A discovery call's argument as shown: its name and its value as JSON, each cut short. */
const shownArgument = ([name, value]: [string, unknown]) => {
  const json = JSON.stringify(value) ?? String(value);
  const cut = (text: string, length: number) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);
  return `${cut(name, 64)} ${cut(json, SHOWN_ARGUMENT_CHARS)}`;
};

/**
 * The line of a `discovery` event: which discovery tool the agent called and with what, what
 * became of the call, and how many characters of what Azure DevOps gave it was given (story 897).
 */
function discoveryEntry(base: Pick<TranscriptEntry, 'createdAt' | 'key'>, payload: Record<string, unknown>): TranscriptEntry {
  const outcome = typeof payload.outcome === 'string' ? payload.outcome : 'unknown';
  const args = typeof payload.arguments === 'object' && payload.arguments !== null && !Array.isArray(payload.arguments) ? Object.entries(payload.arguments) : [];
  const characters = typeof payload.characters === 'number' ? payload.characters : 0;
  const more = args.length - SHOWN_ARGUMENTS;
  const lines = [
    `${DISCOVERY_OUTCOMES[outcome] ?? `Ended as ${outcome}`}: ${characters.toLocaleString('en-US')} ${characters === 1 ? 'character' : 'characters'} given${payload.cut === true ? ', cut to the limits' : ''}.`,
    `Arguments: ${[...args.slice(0, SHOWN_ARGUMENTS).map(shownArgument), ...(more > 0 ? [`and ${more} more`] : [])].join(', ') || 'none'}.`,
  ];
  return { ...base, kind: 'System', tone: DISCOVERY_FAILED.has(outcome) ? 'bad' : '', title: `Discovery: ${String(payload.tool ?? 'a tool')}`, text: lines.join('\n') };
}

/** Why one of the plan's sources was not copied for a job, by the reason its `sources` event gives. */
const SOURCE_NOT_COPIED: Record<string, string> = {
  'not-pinned': 'not pinned',
  'no-credential': 'no reader credential is stored',
  'not-text': 'not text',
  subfolder: 'a subfolder, which is a source of its own',
  size: 'larger than a reference file may be',
  total: "more than the job's reference files had room left for",
  count: 'the job had as many reference files as it may',
  'not-found': 'not there at that commit or revision',
  'no-permission': 'the reader identity may not read it',
  failed: 'it could not be read',
  'not-listed': 'not listed one by one',
  'not-recorded': "not among those the plan job pinned, as the factory's record holds them",
  unrecorded: 'no record of what implement was given',
};

/**
 * The line of a `sources` event (story 898): for a plan, each source it pinned and each it could
 * not, with why; for implement and review, each copy of them the job was given and each not copied.
 */
function sourcesEntry(base: Pick<TranscriptEntry, 'createdAt' | 'key'>, payload: Record<string, unknown>): TranscriptEntry {
  const pinned = texts(payload.pinned);
  if (payload.stage === 'plan') {
    const notPinned = records(payload.notPinned).map((each) => `Not pinned: ${String(each.line ?? '')}: ${String(each.why ?? 'no reason was given')}.`);
    return { ...base, kind: 'System', tone: notPinned.length > 0 ? 'bad' : '', title: notPinned.length > 0 ? 'Sources not all pinned' : 'Sources pinned', text: [...pinned.map((line) => `Pinned ${line}`), ...notPinned].join('\n') || 'No source was named.' };
  }
  const files = records(payload.files).map((each) => `Copied ${String(each.path ?? '')}, ${String(each.source ?? '')}.`);
  const skipped = records(payload.skipped).map((each) => `Not copied: ${String(each.source ?? '')}: ${SOURCE_NOT_COPIED[String(each.reason)] ?? 'no reason was given'}${typeof each.detail === 'string' ? ` (${each.detail})` : ''}.`);
  return { ...base, kind: 'System', tone: skipped.length > 0 ? 'bad' : '', title: skipped.length > 0 ? 'Sources not all copied' : "The plan's sources", text: [...skipped, ...files].join('\n') || 'No source was copied.' };
}

/** The line of a `sandbox` event: where the agent's shell commands ran, and what they could reach. */
function sandboxEntry(base: { key: string; createdAt: number }, payload: Record<string, unknown>): TranscriptEntry {
  if (payload.sandboxed === false) {
    return { ...base, kind: 'System', tone: 'bad', title: 'Ran without a sandbox', text: `The agent's shell commands ran unconfined, as the service's account, with its network access: ${String(payload.reason ?? 'no reason was given')}.` };
  }
  const hosts = Array.isArray(payload.allowedHosts) ? payload.allowedHosts.map(String) : [];
  return {
    ...base,
    kind: 'System',
    tone: '',
    title: 'Commands run in the sandbox',
    text: hosts.length === 0 ? "The agent's shell commands run in its sandbox, with no network." : `The agent's shell commands run in its sandbox, and can reach only ${hosts.join(', ')}.`,
  };
}

/**
 * Turns the stored events of a job into transcript lines: one per message from the
 * agent, per summary of its thinking, per tool call and per tool result, in the order they
 * came. A summary of thinking comes before the message or tool call it led to, and is
 * folded, like a tool's input and output; a message that holds only thinking is not counted
 * as a turn. Thinking blocks with no text (an older job's, or a model's that shows none) and
 * redacted ones are left out. A shell command that returned something other than 0 is a
 * finished call with its exit code as a note (`exitCodeOf`); any other result marked as an
 * error is a failed call.
 */
/** Whether a job's copies of its warm cache were clones, which share the cache's data, or every byte read and written (bug 735); nothing for a record that does not say. */
const copiedHow = (cloned: unknown) =>
  cloned === true ? ', as clones of the cache' : cloned === false ? ", byte by byte, as the work folder's file system cannot clone files" : '';

/** The job's warm cache: the key it was given and how long its copies took, and how they were made, or why it started cold; and what it was not given. */
function warmCacheEntry(base: Pick<TranscriptEntry, 'createdAt' | 'key'>, payload: Record<string, unknown>): TranscriptEntry {
  const key = typeof payload.key === 'string' ? payload.key : null;
  const missing = Array.isArray(payload.missing) ? payload.missing.filter((each): each is string => typeof each === 'string') : [];
  const lines = [
    key === null ? `Started cold: ${String(payload.cold ?? 'no cache')}.` : `Given the repo's warm cache ${key.slice(0, 12)}${typeof payload.copyMs === 'number' ? `; its copies took ${(payload.copyMs / 1000).toFixed(1)} s${copiedHow(payload.cloned)}` : ''}.`,
    ...(missing.length > 0 ? [`Not in the cache, so not given: ${missing.join(', ')}.`] : []),
    ...(payload.readOnly === false ? ['No sandbox runs here: nothing kept the paths read in the cache read-only.'] : []),
  ];
  return { ...base, kind: 'System', tone: payload.readOnly === false ? 'bad' : '', title: key === null ? 'Started cold' : 'Warm cache', text: lines.join('\n') };
}

/**
 * The Feature branch a job worked from, and whether the job created it. An event written before
 * the branch came from a Feature run names no Feature: it says the branch alone.
 */
function featureBranchEntry(base: Pick<TranscriptEntry, 'createdAt' | 'key'>, payload: Record<string, unknown>): TranscriptEntry {
  const branch = String(payload.branch ?? 'unknown');
  const defaultBranch = String(payload.defaultBranch ?? 'unknown');
  const whose = typeof payload.featureId === 'number' ? `, the Feature branch of Feature #${payload.featureId}` : '';
  const lines = [`Worked from ${branch}${whose}, not the default branch ${defaultBranch}.`, ...(payload.created === true ? [`The branch was not in the remote: this job created it from ${defaultBranch}.`] : [])];
  return { ...base, kind: 'System', tone: '', title: 'Feature branch', text: lines.join('\n') };
}

export function toTranscript(events: JobEventView[]): TranscriptEntry[] {
  const entries: TranscriptEntry[] = [];
  /** The tool of each call seen so far, by the call's ID, so that a result can be read as its tool's. */
  const tools = new Map<string, string>();
  let turn = 0;
  /**
   * Whether the agent's reply being read has been counted as a turn yet. The SDK sends one reply
   * as several messages, its text in one and each tool call in another, and the reply ends when
   * the results of its calls come back: so a turn is counted once per reply, as the job's turns
   * are, not once per message.
   */
  let counted = false;
  for (const event of events) {
    const payload = (event.payload ?? {}) as Record<string, unknown>;
    const base = { createdAt: event.createdAt };
    const key = (index: number) => `${event.seq}-${index}`;

    if (event.type === 'init') {
      const plugins = records(payload.plugins).map((each) => String(each.name ?? 'unnamed'));
      const pluginText = plugins.length > 0 ? ` Plugins: ${plugins.join(', ')}.` : '';
      const errors = pluginErrors(payload);
      const errorText = errors.length > 0 ? ` Plugins Claude Code could not load: ${errors.join(', ')}.` : '';
      entries.push({ ...base, key: key(0), kind: 'System', tone: errors.length > 0 ? 'bad' : '', title: 'Job started', text: `Model ${String(payload.model ?? 'unknown')}. Tools: ${(Array.isArray(payload.tools) ? payload.tools : []).join(', ') || 'none'}.${pluginText}${errorText}` });
    } else if (event.type === 'assistant') {
      const blocks = asBlocks(payload.content);
      if (!counted && (blocks.length === 0 || !blocks.every(isThinking))) {
        turn += 1;
        counted = true;
      }
      blocks.forEach((block, index) => {
        if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim()) {
          const thinking = block.thinking.trim();
          entries.push({ ...base, key: key(index), kind: 'Thinking', tone: '', title: wordCount(thinking), body: thinking });
        } else if (block.type === 'text' && block.text?.trim()) {
          entries.push({ ...base, key: key(index), kind: 'Assistant', tone: 'ok', title: `Turn ${turn}`, text: block.text.trim() });
        } else if (block.type === 'tool_use') {
          if (typeof block.id === 'string' && typeof block.name === 'string') {
            tools.set(block.id, block.name);
          }
          entries.push({ ...base, key: key(index), kind: 'Tool call', tone: 'run', title: toolTitle(block.name ?? 'Tool', block.input), body: JSON.stringify(block.input ?? {}, null, 2) });
        }
      });
    } else if (event.type === 'user') {
      counted = false;
      asBlocks(payload.content).forEach((block, index) => {
        if (block.type === 'tool_result') {
          const output = resultText(block.content);
          const exitCode = exitCodeOf(typeof block.tool_use_id === 'string' ? tools.get(block.tool_use_id) : undefined, block.is_error, block.content);
          const failed = block.is_error && exitCode === null;
          entries.push({
            ...base,
            key: key(index),
            kind: 'Tool result',
            tone: failed ? 'bad' : '',
            title: failed ? 'Failed' : lineCount(output),
            body: output || '(no output)',
            ...(exitCode === null ? {} : { note: `exit code ${exitCode}` }),
          });
        }
      });
    } else if (event.type === 'result') {
      const failed = payload.subtype !== 'success' || payload.isError === true;
      entries.push({ ...base, key: key(0), kind: 'System', tone: failed ? 'bad' : 'ok', title: failed ? 'Run ended with an error' : 'Run finished', text: Array.isArray(payload.errors) && payload.errors.length > 0 ? payload.errors.join('\n') : undefined });
    } else if (event.type === 'error') {
      entries.push({ ...base, key: key(0), kind: 'Error', tone: 'bad', title: 'Error', text: String(payload.message ?? '') });
    } else if (event.type === 'sandbox') {
      // Written before the agent starts, for a stage that runs shell commands: in the sandbox, or without one.
      entries.push(sandboxEntry({ ...base, key: key(0) }, payload));
    } else if (event.type === 'warm-cache') {
      // Written once the workspace is prepared, for a job whose repo has a warm-up (story 652).
      entries.push(warmCacheEntry({ ...base, key: key(0) }, payload));
    } else if (event.type === 'target-branch') {
      // Written once the workspace is prepared, for a job that worked from its Feature's branch in place of the default branch.
      entries.push(featureBranchEntry({ ...base, key: key(0) }, payload));
    } else if (event.type === 'plugins') {
      // Written before the agent starts, for a job whose repo's settings turn plugins on (story 848).
      entries.push(pluginsEntry({ ...base, key: key(0) }, payload));
    } else if (event.type === 'discovery') {
      // Written by the discovery tools for each call the agent made of them (story 897).
      entries.push(discoveryEntry({ ...base, key: key(0) }, payload));
    } else if (event.type === 'sources') {
      // Written once a plan's sources are pinned, and before implement or review starts with copies of them (story 898).
      entries.push(sourcesEntry({ ...base, key: key(0) }, payload));
    } else if (event.type === 'interrupted') {
      // Written when the factory found the job running after a crash or a kill, and started it again.
      entries.push({ ...base, key: key(0), kind: 'System', tone: '', title: 'Interrupted, started again', text: String(payload.message ?? '') });
    }
  }
  return entries;
}
