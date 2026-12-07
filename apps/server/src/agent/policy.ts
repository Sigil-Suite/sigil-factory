// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { Stage } from '@sigil-factory/shared';

/**
 * What an agent may do in one stage. `tools` is the full set the agent can see;
 * `allowedTools` are the permission rules that run without approval. The agent runs
 * with no one to ask, so anything not allowed here is denied.
 */
export interface StagePolicy {
  tools: string[];
  allowedTools: string[];
  /** Turn limit for one job. Story 40 will make this configurable. */
  maxTurns: number;
}

const READ_ONLY = ['Read', 'Glob', 'Grep'];
/** Git commands that only read history, for stages that must not change the workspace. */
const GIT_READ_ONLY = ['Bash(git diff:*)', 'Bash(git log:*)', 'Bash(git show:*)', 'Bash(git status:*)'];

/**
 * Tool limits per stage. Triage, refine and plan only read. Review and release notes read and
 * may inspect git history. Implement, fix, address and test may edit files and run commands,
 * because they have to build and test. No stage gets web access.
 */
export const STAGE_POLICIES: Record<Stage, StagePolicy> = {
  triage: { tools: READ_ONLY, allowedTools: READ_ONLY, maxTurns: 30 },
  refine: { tools: READ_ONLY, allowedTools: READ_ONLY, maxTurns: 30 },
  plan: { tools: READ_ONLY, allowedTools: READ_ONLY, maxTurns: 60 },
  implement: {
    tools: [...READ_ONLY, 'Edit', 'Write', 'Bash'],
    allowedTools: [...READ_ONLY, 'Edit', 'Write', 'Bash'],
    maxTurns: 200,
  },
  review: { tools: [...READ_ONLY, 'Bash'], allowedTools: [...READ_ONLY, ...GIT_READ_ONLY], maxTurns: 60 },
  fix: {
    tools: [...READ_ONLY, 'Edit', 'Write', 'Bash'],
    allowedTools: [...READ_ONLY, 'Edit', 'Write', 'Bash'],
    maxTurns: 100,
  },
  address: {
    tools: [...READ_ONLY, 'Edit', 'Write', 'Bash'],
    allowedTools: [...READ_ONLY, 'Edit', 'Write', 'Bash'],
    maxTurns: 100,
  },
  test: {
    tools: [...READ_ONLY, 'Edit', 'Write', 'Bash'],
    allowedTools: [...READ_ONLY, 'Edit', 'Write', 'Bash'],
    maxTurns: 150,
  },
  'release-notes': { tools: [...READ_ONLY, 'Bash'], allowedTools: [...READ_ONLY, ...GIT_READ_ONLY], maxTurns: 40 },
};
