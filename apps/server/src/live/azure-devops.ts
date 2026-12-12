// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { Check } from './runner.js';
import { adoLiveContext, type AdoLiveContext, type AzureDevOpsTarget } from './azure-devops/context.js';
import { directory } from './azure-devops/directory.js';
import { DISCOVERY_CHECKS } from './azure-devops/discovery.js';
import { FEATURE_RUN_CHECKS } from './azure-devops/feature-run.js';
import { failedStepCommand, failedSteps, failureLog, latestBuild, timelineIssues } from './azure-devops/pipelines.js';
import {
  authoredAs,
  findOpen,
  mergeConflicts,
  mergeRestart,
  missingPullRequest,
  pullRequest,
  pullRequestAbandoned,
  pullRequestLabel,
  pullRequestState,
  pullRequestVote,
  push,
  threadClosed,
  threadReply,
  threadResolve,
  threads,
} from './azure-devops/pull-requests.js';
import { pluginsMarketplace } from './azure-devops/plugins.js';
import { readerPermissions, readerScopes } from './azure-devops/reader-access.js';
import { READER_CHECKS } from './azure-devops/reader-discovery.js';
import { referenceFiles } from './azure-devops/reference-files.js';
import { webhook } from './azure-devops/service-hooks.js';
import { appComment, appIdentity, appToken, identity } from './azure-devops/sign-in.js';
import { brandedComments, bugFields, childTask, comment, deletedWorkItem, feedbackComments, parentContext, planItem, relatedContext, planTask, runningQuery, tags, whoTagged, workItem, workItemAsOf, workItemContext, workItemOwner, workItemTypes } from './azure-devops/work-items.js';

export type { AzureDevOpsTarget } from './azure-devops/context.js';

/**
 * Live checks of everything the factory does in Azure DevOps, through the same classes the
 * factory uses. They work on a work item, a branch and a pull request that they create
 * for the purpose, and remove them again. Nothing here runs on a pull request build.
 *
 * The checks are in `azure-devops/`, by area, sharing what they find through a typed context
 * (`azure-devops/context.ts`). This list is the order they run in: a check's `needs` may name
 * only checks above it, and the runner refuses a plan where one does not.
 */
const IN_ORDER: ((context: AdoLiveContext) => Check)[] = [
  identity,
  directory,
  workItemTypes,
  workItem,
  workItemContext,
  workItemOwner,
  tags,
  whoTagged,
  runningQuery,
  comment,
  feedbackComments,
  brandedComments,
  deletedWorkItem,
  bugFields,
  parentContext,
  relatedContext,
  workItemAsOf,
  missingPullRequest,
  childTask,
  referenceFiles,
  planItem,
  planTask,
  push,
  pullRequest,
  findOpen,
  pullRequestLabel,
  pullRequestState,
  pullRequestVote,
  threads,
  threadReply,
  threadResolve,
  threadClosed,
  authoredAs,
  appToken,
  appIdentity,
  appComment,
  // The reader credential's check that it cannot write (story 896): read-only, it changes nothing.
  readerScopes,
  readerPermissions,
  latestBuild,
  // The last check that uses the pull request: the ones above need it open.
  pullRequestAbandoned,
  // A pull request of its own, between two branches of its own, in conflict.
  mergeConflicts,
  mergeRestart,
  failureLog,
  timelineIssues,
  failedSteps,
  failedStepCommand,
  webhook,
  // A plugin marketplace on a branch of its own, cloned with the factory's token (story 848).
  pluginsMarketplace,
  // What the discovery tools read, on the branch the push check made, and a tag of their own (story 897).
  ...DISCOVERY_CHECKS,
  // The stored reader credential as discovery signs in with it, skipped when none is stored (story 900).
  ...READER_CHECKS,
  // A Feature run's calls, on the reference Feature filed for them (story 683): last, since they make the most.
  ...FEATURE_RUN_CHECKS,
];

export function azureDevOpsChecks(target: AzureDevOpsTarget): Check[] {
  const context = adoLiveContext(target);
  return IN_ORDER.map((check) => check(context));
}

/** The reader's checks alone (`--only reader`): read-only, they need no check before them. */
export function readerChecks(target: AzureDevOpsTarget): Check[] {
  const context = adoLiveContext(target);
  return READER_CHECKS.map((check) => check(context));
}
