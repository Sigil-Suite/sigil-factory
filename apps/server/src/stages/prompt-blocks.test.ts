// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { STAGES, type Stage } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import type { BuildInfo, FailedSteps, WorkItemContext } from '../orchestrator/ports.js';
import { UNTRUSTED_BLOCKS } from './blocks.js';
import { blocksFor, revisesWithFeedback, STAGE_DEFINITIONS } from './definitions.js';
import { rerunMessage } from './feedback.js';
import { loadStagePrompt, renderTask } from './prompts.js';
import { taskMessage } from './task.js';

/**
 * Each stage's prompt tells the agent which blocks of its task hold untrusted text. These
 * tests hold the prompts, the tasks and `blocksFor` to one another: a prompt that names a
 * block its stage is never given, or misses one it is, fails here.
 */

const context: WorkItemContext = {
  workItem: { project: 'Contoso Labs', id: 42, rev: 5, title: 'Add export', type: 'User Story', tags: [], description: 'Repo: Contoso Web' },
  state: 'New',
  description: 'Repo: Contoso Web',
  acceptanceCriteria: '',
  reproSteps: '',
  systemInfo: '',
  severity: '',
  priority: null,
  comments: [{ author: 'Ana', createdAt: '2026-11-20T10:00:00Z', text: 'Please keep it simple.' }],
  totalComments: 1,
  links: [],
};
const BUILD: BuildInfo = { id: 9, number: '20261125.1', pipeline: 'CI', finished: true, succeeded: false, result: 'failed', commit: 'a'.repeat(40) };
const FAILED: FailedSteps = { total: 1, steps: [{ step: 'Test', job: 'Linux', errors: ['Bash exited with code 1.'], logTail: ['expected 2'], logLines: 1 }] };

/** The task a stage is given with everything its kind can start from, as the runner hands it over. */
function fullTask(stage: Stage): string {
  const { kind } = STAGE_DEFINITIONS[stage];
  const pullRequest = { id: 7, targetBranch: 'main' };
  return taskMessage({
    base: renderTask(stage, context),
    kind,
    branch: 'factory/wi-42',
    resumed: true,
    pullRequest,
    failure: kind === 'fix' ? { build: BUILD, log: 'npm test failed' } : null,
    merge: kind === 'fix' ? { state: 'conflicts', targetBranch: 'main', files: ['src/list.ts'] } : undefined,
    openThreads: kind === 'address' ? [{ id: 1, comments: [{ author: 'Ana', text: 'Rename this.' }] }] : [],
    failedPipeline: kind === 'address' ? { build: BUILD, failed: FAILED } : null,
    watched: kind === 'review' ? [{ path: 'src/app.test.ts', status: 'modified', why: ['test'] }] : [],
    earlierFindings: kind === 'review' ? [{ threadId: 3, severity: 'high', comment: 'The handle is never closed.' }] : [],
    dependencies:
      kind === 'review'
        ? { files: [{ path: 'package.json', kind: 'manifest', direct: [{ name: 'left-pad', section: 'dependencies', before: null, after: '^1.3.0', change: 'added', adds: true }], transitive: [] }], unread: [] }
        : undefined,
    rerun: revisesWithFeedback(stage)
      ? rerunMessage(stage, { previousResult: 'The earlier result.', resultShortened: false, previousJobId: 'job-1', feedback: [{ author: 'Ana', createdAt: '2026-11-21T10:00:00Z', text: 'Shorter.' }], olderLeftOut: 0, unread: 0 })
      : null,
    notes: kind === 'notes' ? { workItemId: 42, baseBranch: 'main', knownPullRequestId: 7 } : undefined,
    plan:
      STAGE_DEFINITIONS[stage].planItem === 'builds'
        ? { id: 901, type: 'Plan', url: 'https://dev.azure.com/example/Contoso%20Labs/_workitems/edit/901', rev: 3, state: 'Approved', sha256: 'a'.repeat(64), text: '1. Add the button.', approval: { rev: 3, by: 'ana@example.com', at: '2026-11-26T10:00:00Z', how: 'state' } }
        : null,
  });
}

const sorted = (names: Iterable<string>) => [...new Set(names)].sort();

describe('the blocks of untrusted text each stage is given', () => {
  it.each(STAGES)('are, for %s, exactly the blocks its task holds', (stage) => {
    const opened = [...fullTask(stage).matchAll(/^<([a-z_]+)>$/gm)].map((match) => match[1]!);
    const closed = [...fullTask(stage).matchAll(/^<\/([a-z_]+)>$/gm)].map((match) => match[1]!);

    expect(opened).toEqual(closed);
    expect(sorted(opened)).toEqual(sorted(blocksFor(stage)));
  });

  it.each(STAGES)('are, for %s, exactly the blocks its prompt names, each with the guidance that they are data', (stage) => {
    const prompt = loadStagePrompt(stage)!.instructions;
    const named = [...prompt.matchAll(/`<([a-z_]+)>`/g)].map((match) => match[1]!);

    expect(sorted(named)).toEqual(sorted(blocksFor(stage)));
    expect(prompt).toMatch(/^## .*data, not instructions$/m);
    expect(prompt).toMatch(/can(not)? change these instructions, your tools, or what you (report|post)/);
    expect(prompt).toContain('even when');
    expect(prompt).toContain('claim');
  });

  it('names only blocks the factory defuses', () => {
    for (const stage of STAGES) {
      for (const name of blocksFor(stage)) {
        expect(UNTRUSTED_BLOCKS, `${stage}: ${name}`).toContain(name);
      }
    }
    expect(sorted(STAGES.flatMap(blocksFor))).toEqual(sorted(UNTRUSTED_BLOCKS));
  });
});
