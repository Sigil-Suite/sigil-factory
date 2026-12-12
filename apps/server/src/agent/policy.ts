// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { Stage } from '@sigil-factory/shared';

/**
 * What an agent may do in one stage. `tools` is the full set the agent can see;
 * `allowedTools` are the permission rules that run without approval. The agent runs
 * with no one to ask, so anything not allowed here is denied. How many turns a job of the
 * stage may take is a setting, its turn limit (`TURN_LIMIT_KEYS` in the settings registry).
 */
export interface StagePolicy {
  tools: string[];
  allowedTools: string[];
}

/**
 * Reading, and the skills of the plugins a repo turns on (story 848), which are text the agent
 * reads: a skill cannot widen what a stage may do, as the factory takes `allowed-tools` out of
 * the job's copy of every plugin (`plugins/job-copy.ts`). No stage gets the Agent tool, so a
 * plugin's agents are not run.
 */
const READ_ONLY = ['Read', 'Glob', 'Grep', 'Skill'];
/** Git commands that only read history, for stages that must not change the workspace. */
const GIT_READ_ONLY = ['Bash(git diff:*)', 'Bash(git log:*)', 'Bash(git show:*)', 'Bash(git status:*)'];

/**
 * Tool limits per stage. Triage, refine and plan only read, and use skills. Review and release notes read and
 * may inspect git history. Implement, fix, address and test may edit files and run commands,
 * because they have to build and test. No stage gets web access.
 */
export const STAGE_POLICIES: Record<Stage, StagePolicy> = {
  triage: { tools: READ_ONLY, allowedTools: READ_ONLY },
  refine: { tools: READ_ONLY, allowedTools: READ_ONLY },
  plan: { tools: READ_ONLY, allowedTools: READ_ONLY },
  implement: {
    tools: [...READ_ONLY, 'Edit', 'Write', 'Bash'],
    allowedTools: [...READ_ONLY, 'Edit', 'Write', 'Bash'],
  },
  review: { tools: [...READ_ONLY, 'Bash'], allowedTools: [...READ_ONLY, ...GIT_READ_ONLY] },
  fix: {
    tools: [...READ_ONLY, 'Edit', 'Write', 'Bash'],
    allowedTools: [...READ_ONLY, 'Edit', 'Write', 'Bash'],
  },
  address: {
    tools: [...READ_ONLY, 'Edit', 'Write', 'Bash'],
    allowedTools: [...READ_ONLY, 'Edit', 'Write', 'Bash'],
  },
  test: {
    tools: [...READ_ONLY, 'Edit', 'Write', 'Bash'],
    allowedTools: [...READ_ONLY, 'Edit', 'Write', 'Bash'],
  },
  'release-notes': { tools: [...READ_ONLY, 'Bash'], allowedTools: [...READ_ONLY, ...GIT_READ_ONLY] },
};
