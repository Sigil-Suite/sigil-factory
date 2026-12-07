// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { CONTROL_URL } from '../harness/addresses.js';
import type { AgentScript } from '../harness/scripted-agent.js';

export type { AgentScript };

export interface WorkItemState {
  id: number;
  title: string;
  rev: number;
  tags: string[];
  /** Every comment posted to the work item, oldest first. */
  comments: string[];
  /** Its children, oldest first: a plan kept in a work item of its own among them. */
  children: { id: number; type: string; title: string; state: string; description: string; markdown: boolean }[];
}

export type Role = 'viewer' | 'operator' | 'admin';

async function call<T>(method: 'GET' | 'POST', route: string, body?: unknown): Promise<T> {
  const response = await fetch(`${CONTROL_URL}${route}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  const answer = (await response.json()) as T & { error?: string };
  if (!response.ok) {
    throw new Error(`The harness refused ${method} ${route}: ${answer.error ?? response.status}`);
  }
  return answer;
}

/**
 * The outside world, as the tests play it through the harness's control API: the people
 * who edit work items in Azure DevOps, the agent, and whoever reads the server's log.
 */
export const control = {
  /** The one-time code the server announced at start-up, as an operator would read it from the log. */
  setupCode: async () => (await call<{ code: string | null }>('GET', '/setup-code')).code,

  /** Creates a dashboard account the way the admin command does. */
  createAccount: (role: Role, password: string) => call<{ username: string; totpSecret: string }>('POST', '/accounts', { role, password }),

  /** Adds a work item whose description names a repo. It carries no tags yet. */
  addWorkItem: (title: string, repo?: string) => call<WorkItemState>('POST', '/work-items', { title, repo }),

  /** Sets a work item's tags, as a person editing it in Azure DevOps would. */
  tagWorkItem: (id: number, tags: string[], by?: string) => call<WorkItemState>('POST', `/work-items/${id}/tags`, { tags, by }),

  /** The work item as it now stands: its tags, and the comments the factory posted. */
  workItem: (id: number) => call<WorkItemState>('GET', `/work-items/${id}`),

  /** Says what the agent does on its next run. Without this it says one thing and finishes. */
  scriptAgent: (script: AgentScript) => call<{ queued: boolean }>('POST', '/agent/scripts', script),

  /** Lets a run that is stopped at a `wait` step carry on. */
  releaseAgent: () => call<{ released: number }>('POST', '/agent/release'),

  /** Forgets queued scripts and lets every waiting run finish. */
  resetAgent: () => call<{ reset: boolean }>('POST', '/agent/reset'),

  /** Calls the fake Azure DevOps had no answer for. */
  unexpectedAzureDevOpsCalls: async () => (await call<{ calls: string[] }>('GET', '/azure-devops/unexpected')).calls,
};
