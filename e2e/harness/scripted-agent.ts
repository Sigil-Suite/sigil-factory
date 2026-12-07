// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { QueryFunction } from '../../apps/server/dist/agent/runner.js';

/**
 * A stand-in for the Claude agent: a `query` function that plays a script instead of
 * calling Claude. A script can say things, call a tool, pause, wait until it is released,
 * and end in a result or a failure, which is enough to show a transcript filling in, to
 * cancel a run that is under way, and to retry one that failed.
 */

type Message = ReturnType<QueryFunction> extends AsyncIterable<infer T> ? T : never;

export type AgentStep =
  /** The agent says something: one assistant message in the transcript. */
  | { say: string }
  /** The agent calls a tool and gets `output` back: a tool call and a tool result in the transcript. */
  | { tool: string; input: Record<string, unknown>; output: string }
  /** The agent does nothing for a while. */
  | { pauseMs: number }
  /** The agent stops here until `release` is called, or the run is cancelled. */
  | { wait: true };

export interface AgentScript {
  steps?: AgentStep[];
  /** What the agent answers with when it finishes. Ignored when `fail` is set. */
  result?: string;
  /** Ends the run as a failure with this message. */
  fail?: string;
}

export const DEFAULT_SCRIPT: AgentScript = { steps: [{ say: 'Reading the work item.' }], result: '1. Do the work the item describes.' };

const USAGE = { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };

/** The message a real run ends with when it succeeds. */
export function resultMessage(text: string, sessionId = 'scripted-session'): Message {
  return { type: 'result', subtype: 'success', session_id: sessionId, is_error: false, num_turns: 2, total_cost_usd: 0.1, usage: USAGE, result: text } as unknown as Message;
}

export function scriptedAgent() {
  /** Scripts for the runs to come, first in, first out. A run with none queued plays the default. */
  const queue: AgentScript[] = [];
  /** One entry for every run that is stopped at a `wait` step. */
  const waiting = new Set<() => void>();
  let runs = 0;
  /** Goes up at every reset. A run started before the latest reset no longer stops at `wait` steps. */
  let generation = 0;

  /** Releases given while no run was waiting; each lets one later `wait` step straight through. */
  let banked = 0;

  const aborted = () => new Error('The scripted agent was stopped');

  const hold = (signal: AbortSignal | undefined) =>
    new Promise<void>((resolve, reject) => {
      const release = () => {
        waiting.delete(release);
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        waiting.delete(release);
        reject(aborted());
      };
      if (signal?.aborted) {
        reject(aborted());
        return;
      }
      if (banked > 0) {
        banked -= 1;
        resolve();
        return;
      }
      waiting.add(release);
      signal?.addEventListener('abort', onAbort, { once: true });
    });

  const query: QueryFunction = ({ options }) => {
    const script = queue.shift() ?? DEFAULT_SCRIPT;
    const signal = options?.abortController?.signal;
    runs += 1;
    const born = generation;
    const sessionId = `scripted-session-${runs}`;
    return (async function* (): AsyncGenerator<Message> {
      yield {
        type: 'system',
        subtype: 'init',
        session_id: sessionId,
        model: options?.model ?? 'scripted-model',
        tools: ['Read', 'Grep'],
        permissionMode: 'dontAsk',
        claude_code_version: '0.0.0-scripted',
      } as unknown as Message;

      let toolCalls = 0;
      for (const step of script.steps ?? []) {
        if (signal?.aborted) {
          throw aborted();
        }
        if ('say' in step) {
          yield { type: 'assistant', session_id: sessionId, parent_tool_use_id: null, message: { content: [{ type: 'text', text: step.say }] } } as unknown as Message;
        } else if ('tool' in step) {
          toolCalls += 1;
          const id = `scripted-tool-${toolCalls}`;
          yield { type: 'assistant', session_id: sessionId, parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id, name: step.tool, input: step.input }] } } as unknown as Message;
          yield { type: 'user', session_id: sessionId, parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: id, content: step.output }] } } as unknown as Message;
        } else if ('pauseMs' in step) {
          await new Promise((resolve) => setTimeout(resolve, step.pauseMs));
        } else if (born === generation) {
          await hold(signal);
        }
      }
      if (signal?.aborted) {
        throw aborted();
      }

      if (script.fail !== undefined) {
        yield { type: 'result', subtype: 'error_during_execution', session_id: sessionId, is_error: true, num_turns: 1, total_cost_usd: 0.05, usage: USAGE, errors: [script.fail] } as unknown as Message;
      } else {
        yield resultMessage(script.result ?? DEFAULT_SCRIPT.result!, sessionId);
      }
    })();
  };

  return {
    query,
    /** Sets the script for the next run that has none. */
    enqueue: (script: AgentScript) => {
      queue.push(script);
    },
    /**
     * Lets every run stopped at a `wait` step carry on, and returns how many there were. If
     * none has reached its `wait` yet, the next one to do so goes straight through, so a
     * release cannot be lost by arriving early.
     */
    release: () => {
      const held = [...waiting];
      held.forEach((release) => release());
      if (held.length === 0) {
        banked += 1;
      }
      return held.length;
    },
    /** Forgets queued scripts and releases every waiting run, so one test cannot hold up the next. */
    reset: () => {
      queue.length = 0;
      banked = 0;
      generation += 1;
      [...waiting].forEach((release) => release());
    },
    get waiting() {
      return waiting.size;
    },
    get runs() {
      return runs;
    },
  };
}

export type ScriptedAgent = ReturnType<typeof scriptedAgent>;
