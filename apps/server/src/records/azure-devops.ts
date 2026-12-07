// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { PlanItemGateway, PullRequestGateway } from '../orchestrator/ports.js';
import type { RecordAzureDevOpsSource } from './export.js';

/**
 * What the record of a change reads from Azure DevOps, through the factory's own gateways: the
 * work items plans are kept in, their history, and the pull requests' state. Reads only, so
 * nothing here is audited. The running factory and the admin command each make one.
 */
export function recordSource(workItems: Pick<PlanItemGateway, 'childrenOfType' | 'changes'>, pullRequests: Pick<PullRequestGateway, 'getState'>): RecordAzureDevOpsSource['gateway'] {
  return {
    childrenOfType: (project, parentId, type) => workItems.childrenOfType(project, parentId, type),
    changes: (project, id) => workItems.changes(project, id),
    getState: (location) => pullRequests.getState(location),
  };
}
