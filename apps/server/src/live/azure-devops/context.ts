// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { AdoCredentialChoice } from '@sigil-factory/shared';
import { AdoBuilds } from '../../ado/builds.js';
import type { AdoClient } from '../../ado/client.js';
import type { ConnectionIdentity } from '../../ado/identity.js';
import type { ReaderAccess } from '../../credentials/reader-access.js';
import { AdoPullRequests } from '../../ado/pull-requests.js';
import { AdoWorkItemGateway } from '../../ado/work-items.js';
import { createLogger, type Logger } from '../../logger.js';
import type { DiscoveryGateway, OpenReviewThread, PullRequestRef } from '../../orchestrator/ports.js';
import type { WorkspaceManager } from '../../workspace/workspaces.js';
import type { ReferenceFeature } from '../reference-feature.js';

/**
 * What the live checks of Azure DevOps share: where they run, the factory's own classes they
 * run through, and what each check found for the checks after it. The checks are in the
 * files beside this one, by area, and `../azure-devops.ts` puts them in the order they run.
 */

export interface AzureDevOpsTarget {
  client: AdoClient;
  organizationUrl: string;
  project: string;
  /** A repo the checks may push a branch to and open a pull request in. */
  repo: string;
  workspaces: Pick<WorkspaceManager, 'prepare' | 'commitAll' | 'push' | 'remove' | 'ensureBranch' | 'remoteHeads' | 'deleteBranch'>;
  /** The header git signs in to the organization with, as the factory's clones send it; left out, the plugin marketplace check fails saying so. */
  authHeader?: () => Promise<string | null>;
  /** The reference Feature the Feature run's checks file (`../reference-feature.ts`), or what is wrong with its files; left out, those checks fail saying so. */
  referenceFeature?: { feature: ReferenceFeature } | { problems: string[] };
  /**
   * What the discovery tools read through (`AdoDiscovery`, story 897), signing in as `credential`,
   * so that the discovery checks run whether a reader is stored or not; left out, they fail saying so.
   */
  discovery?: DiscoveryGateway;
  /** The stored reader credential, for the reader's own checks (story 900); null or left out when none is stored, and they are skipped. */
  reader?: ReaderTarget | null;
  /** Makes names unique to this run, so two runs never collide. */
  runId: string;
  /** The credential `client` and `workspaces` sign in with. Every check runs as whoever it belongs to. */
  credential: AdoCredentialChoice;
  /**
   * The stored service principal, for the checks of its own that run whichever credential
   * the suite uses; null when none is stored, and they are skipped.
   */
  servicePrincipal: { tenantId: string; clientId: string; token(): Promise<string>; client: AdoClient } | null;
}

/** Discovery as the factory signs it in, with the stored reader credential, and the factory's check of that credential. */
export interface ReaderTarget {
  discovery: DiscoveryGateway;
  /** The check the Credentials screen shows (`checkReaderAccess`). */
  access(): Promise<ReaderAccess | null>;
}

export const API = '7.1';
export const TAG = 'factory:live-check';
export const service = 'Azure DevOps' as const;

/** A pull request thread as Azure DevOps stores it, read without the gateway to see what a call left behind. */
export interface RawStoredThread {
  id: number;
  status?: string | number;
  threadContext?: { filePath?: string } | null;
  comments?: { id?: number; parentCommentId?: number; content?: string; commentType?: string | number; author?: { id?: string; displayName?: string } }[];
}

export interface RawSubscription {
  id: string;
  consumerInputs?: { url?: string };
}

/** What earlier checks found, for the later ones. Each is set by the check named beside it, and read only by checks that need it. */
export interface Found {
  /** Who the suite signs in as: `identity`. */
  me: ConnectionIdentity | null;
  /** Who Azure DevOps says the service principal is, when one is stored: `app-identity`. */
  app: ConnectionIdentity | null;
  /** The test work item: `work-item`. */
  itemId: number;
  /** Its owner as the factory reads it: `context`. */
  owner: { id: string; name: string } | null;
  /** The branch the test branch was made from: `push`. */
  baseBranch: string;
  /** The commit the push check made, which a pipeline run of the branch must name: `push`. */
  pushedCommit: string;
  /** The draft pull request: `pull-request`. */
  pullRequest: PullRequestRef | null;
  /** Whether `pull-request-abandoned` abandoned it, so that the clean-up need not. */
  abandoned: boolean;
  /** The general thread and the thread on a line: `threads`. */
  generalThread: OpenReviewThread | null;
  lineThread: OpenReviewThread | null;
  /** The reference Feature as filed (`feature-run-file`), and what the Feature run's checks after it found. */
  featureRun: FiledFeatureRun | null;
}

/** The reference Feature as the Feature run's checks filed and worked on it (`feature-run.ts`). */
export interface FiledFeatureRun {
  featureId: number;
  /** The stories' IDs, in the order the Feature lists them. */
  stories: number[];
  bugId: number;
  /** The Feature branch and the default branch it was made from: `feature-run-branch`. */
  branch: string;
  defaultBranch: string;
  /** The story merged into the Feature branch, the file it added, and the branch's head after: `feature-run-story-merge`. */
  merged: { storyId: number; file: string; featureHead: string } | null;
  /** The pull request from the Feature branch into the default branch: `feature-run-pull-request`. */
  pullRequestId: number | null;
}

export interface AdoLiveContext {
  target: AzureDevOpsTarget;
  client: AdoClient;
  project: string;
  repo: string;
  runId: string;
  gateway: AdoWorkItemGateway;
  pullRequests: AdoPullRequests;
  builds: AdoBuilds;
  branch: string;
  workspace: { jobId: string; project: string; repo: string };
  hookUrl: string;
  /** The signature here is a value, so reading it cannot fail and there is nothing to log. */
  quiet: Logger;
  /** The marker of the comment the service principal posted. */
  appMarker: string;
  found: Found;
  threadsPath(pullRequestId: number): string;
  removeWorkItem(id: number): () => Promise<void>;
}

export function adoLiveContext(target: AzureDevOpsTarget): AdoLiveContext {
  const { client, project, repo, runId } = target;
  return {
    target,
    client,
    project,
    repo,
    runId,
    gateway: new AdoWorkItemGateway(client),
    pullRequests: new AdoPullRequests(client, target.organizationUrl),
    builds: new AdoBuilds(client),
    branch: `factory/live-check-${runId}`,
    workspace: { jobId: `live-check-${runId}`, project, repo },
    hookUrl: `https://sigil-factory-live-check.example.com/hooks/azure-devops?run=${runId}`,
    quiet: createLogger('silent'),
    appMarker: `posted as the app, live check ${runId}`,
    found: { me: null, app: null, itemId: 0, owner: null, baseBranch: '', pushedCommit: '', pullRequest: null, abandoned: false, generalThread: null, lineThread: null, featureRun: null },
    threadsPath: (pullRequestId) => `git/repositories/${encodeURIComponent(repo)}/pullrequests/${pullRequestId}/threads`,
    removeWorkItem: (id) => () => client.request<unknown>('DELETE', `wit/workitems/${id}`, { project, query: { 'api-version': API } }).then(() => undefined),
  };
}
