// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { AdoClient } from '../ado/client.js';
import { azureDevOpsChecks, readerChecks, type AzureDevOpsTarget } from './azure-devops.js';
import { planProblems } from './runner.js';
import { chatChecks, claudeChecks } from './services.js';

/** Anything the checks would touch, refusing to be touched: building the plan must use none of it. */
const untouchable = new Proxy(
  {},
  {
    get: (_target, name) => () => {
      throw new Error(`building the plan touched ${String(name)}`);
    },
  },
);

const target = (credential: AzureDevOpsTarget['credential'], withPrincipal: boolean): AzureDevOpsTarget => ({
  client: untouchable as AdoClient,
  organizationUrl: 'https://dev.azure.com/example',
  project: 'Contoso Labs',
  repo: 'Contoso Web',
  workspaces: untouchable as AzureDevOpsTarget['workspaces'],
  runId: 'run1',
  credential,
  servicePrincipal: withPrincipal ? { tenantId: 'tenant', clientId: 'client', token: () => Promise.reject(new Error('touched')), client: untouchable as AdoClient } : null,
});

/** The order the checks have run in since they were written, before they were split by area, with the ones added since in their place. */
const ORDER = [
  'identity',
  'directory',
  'work-item-types',
  'work-item',
  'context',
  'work-item-owner',
  'tags',
  'who-tagged',
  'running-query',
  'comment',
  'feedback-comments',
  'branded-comments',
  'deleted-work-item',
  'bug-fields',
  'parent-context',
  'related-context',
  'work-item-as-of',
  'missing-pull-request',
  'child-task',
  'reference-files',
  'plan-item',
  'plan-task',
  'push',
  'pull-request',
  'find-open',
  'pull-request-label',
  'pull-request-state',
  'pull-request-vote',
  'threads',
  'thread-reply',
  'thread-resolve',
  'thread-closed',
  'authored-as',
  'app-token',
  'app-identity',
  'app-comment',
  'reader-scopes',
  'reader-permissions',
  'builds',
  'pull-request-abandoned',
  'merge-conflicts',
  'merge-restart',
  'failure-log',
  'timeline-issues',
  'failed-steps',
  'failed-step-command',
  'webhook',
  'plugins-marketplace',
  'discovery-repos',
  'discovery-read',
  'discovery-tag',
  'discovery-work-item',
  'discovery-work-item-revision',
  'discovery-search-work-items',
  'discovery-search-code',
  'discovery-wiki',
  'discovery-pipeline-runs',
  'discovery-pull-requests',
  'discovery-work-item-comments',
  'reader-read-only',
  'reader-reads',
  'reader-memberships',
  'reader-other-reads',
  'feature-run-file',
  'feature-run-children',
  'feature-run-state-and-owner',
  'feature-run-story-text',
  'feature-run-query-link',
  'feature-run-plan',
  'feature-run-branch',
  'feature-run-story-merge',
  'feature-run-built-on-merged',
  'feature-run-pull-request',
  'feature-run-states',
  'feature-run-branch-delete',
];

describe('the Azure DevOps live checks', () => {
  it.each([
    ['pat', false],
    ['pat', true],
    ['service-principal', false],
    ['service-principal', true],
  ] as const)('are planned in their order, each needing only checks before it, without touching anything (%s, service principal stored: %s)', (credential, withPrincipal) => {
    const checks = azureDevOpsChecks(target(credential, withPrincipal));

    expect(checks.map((check) => check.id)).toEqual(ORDER);
    expect(planProblems(checks)).toEqual([]);
  });

  it("run the reader's checks alone, as --only reader does, needing nothing before them", () => {
    const checks = readerChecks(target('pat', false));

    expect(checks.map((check) => check.id)).toEqual(['reader-read-only', 'reader-reads', 'reader-memberships', 'reader-other-reads']);
    expect(planProblems(checks)).toEqual([]);
    expect(checks.filter((check) => check.creates || check.leaves)).toEqual([]);
  });

  it('say whom they sign in as, and what they create', () => {
    const asApp = azureDevOpsChecks(target('service-principal', true));
    const asOwner = azureDevOpsChecks(target('pat', false));

    expect(asApp[0]!.title).toBe('The stored service principal signs in, and Azure DevOps says it is the app, not a person');
    expect(asOwner[0]!.title).toBe('The stored token signs in, and Azure DevOps says who it is: a person');
    expect(asOwner.filter((check) => check.creates).map((check) => check.id)).toEqual(['work-item', 'deleted-work-item', 'bug-fields', 'parent-context', 'related-context', 'work-item-as-of', 'reference-files', 'push', 'pull-request', 'pull-request-vote', 'merge-conflicts', 'merge-restart', 'webhook', 'plugins-marketplace', 'discovery-tag', 'feature-run-file', 'feature-run-branch', 'feature-run-story-merge', 'feature-run-pull-request']);
    expect(asOwner.find((check) => check.id === 'push')!.creates).toBe("the branch factory/live-check-run1 in Contoso Web (if the repo's pipeline builds factory/* branches, the push starts a run of it)");
  });

  it('make a valid plan with the Claude and chat checks after them', () => {
    const checks = [...azureDevOpsChecks(target('pat', true)), ...claudeChecks(untouchable as Parameters<typeof claudeChecks>[0]), ...chatChecks(untouchable as Parameters<typeof chatChecks>[0])];

    expect(planProblems(checks)).toEqual([]);
    expect(checks.slice(ORDER.length).map((check) => check.id)).toEqual([
      'claude-subscription-token',
      'claude-api-key',
      'claude-models-subscription-token',
      'claude-models-api-key',
      'claude-thinking-subscription-token',
      'claude-thinking-api-key',
      'claude-denied-paths',
      'claude-sandbox',
      'claude-plugins',
      'claude-discovery-tools',
      'chat-slack',
      'chat-teams',
      'chat-slack-app-thread',
      'chat-slack-app-thread-gone',
      'chat-slack-feature-run-thread',
      'chat-slack-socket-mode',
      'chat-slack-update',
      'chat-slack-users-info',
      'chat-slack-users-lookup',
      'chat-slack-permalink',
      'chat-slack-direct-message',
    ]);
  });
});
