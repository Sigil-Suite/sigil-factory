// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * Every action the audit log records, by its stored name. The server types what it writes
 * with `AuditAction`, and the dashboard keys its labels by it, so an action without a label
 * fails the type check instead of showing as a raw key.
 */
export const AUDIT_ACTIONS = [
  // Signing in, and the role check.
  'sign-in',
  'sign-in.refused',
  'password.confirm',
  'password.refused',
  'account.create',
  'access.refused',
  // What the factory itself did in Azure DevOps.
  'factory.tags',
  'factory.comment',
  'factory.task',
  'factory.plan',
  // A work item's State, and its owner (Assigned To), set by the factory.
  'factory.state',
  'factory.owner',
  // A story's Description and Acceptance Criteria, written from what a Feature run's refine proposed.
  'factory.story-text',
  'factory.push',
  // A Feature branch the factory deleted once a person completed the Feature's pull request.
  'factory.branch-delete',
  'factory.pull-request',
  // A pull request into a Feature branch, which the factory completed itself.
  'factory.pull-request-complete',
  'factory.pull-request-publish',
  // The description of a Feature's pull request into the default branch, written again.
  'factory.pull-request-description',
  'factory.pull-request-comment',
  'factory.pull-request-thread',
  'factory.pull-request-label',
  'factory.auto-review',
  'factory.auto-address',
  'factory.auto-fix',
  'factory.stuck-tag',
  'factory.reference-file',
  // A project or repo renamed in Azure DevOps, which discovery renamed in the factory too.
  'factory.rename',
  // A warm-up of a repo's cache, run by the factory outside any job: its start, and how it ended.
  'factory.warm-up-start',
  'factory.warm-up-end',
  // Warm caches the factory removed itself: a repo's older keys, and the caches of repos switched off or without a warm-up.
  'factory.cache-remove',
  // Exports.
  'export.audit',
  'export.jobs',
  'export.job',
  'export.record',
  // People.
  'user.create',
  'user.role',
  'user.password',
  'user.remove',
  // A repo's warm caches, removed by a person, which queues a fresh warm-up.
  'cache.remove',
  // Jobs and the queue.
  'job.cancel',
  'job.start',
  'job.start-many',
  'job.retry',
  'queue.pause',
  'queue.resume',
  // A drain before a stop: started and called off by a person, and its deadline and its clearing at a start by the factory.
  'drain.start',
  'drain.cancel',
  'drain.deadline',
  'drain.clear',
  // Credentials.
  'credential.store',
  'credential.delete',
  'credential.refused',
  'credential.claude-choice',
  'credential.azure-devops-choice',
  'master-key.rotate',
  // Settings.
  'settings.project',
  'settings.repo',
  // A repo Azure DevOps no longer lists, removed from the factory with its settings; its job history stays.
  'settings.remove-repo',
  'settings.guidance',
  'settings.allow-user',
  'settings.disallow-user',
  'settings.plan-approval',
  'settings.allow-anyone',
  'settings.pr-reviewer',
  'settings.pr-open-as',
  'settings.plan-tasks',
  'settings.plan-work-item-type',
  'settings.plan-fallback-to-task',
  'settings.related-work-items',
  'settings.requirement-types',
  'settings.discovery',
  'settings.discovery-log-lines',
  'settings.auto-review',
  'settings.review-post-severity',
  'settings.pipeline-wait-minutes',
  'settings.auto-address',
  'settings.auto-fix-conflicts',
  'settings.fix-and-address-rounds',
  'settings.stuck-retries',
  'settings.stuck-action',
  'settings.safety-critical',
  'settings.allowed-hosts',
  'settings.unsandboxed-agents',
  'settings.agent-command-minutes',
  'settings.command-minutes',
  'settings.warm-cache-gb',
  'settings.warm-caches-gb',
  'settings.jobs-at-once',
  'settings.allow-factory-auto',
  'settings.protected-paths',
  'settings.watched-paths',
  'settings.require-verification',
  'settings.dependency-files',
  'settings.refuse-new-dependencies',
  'settings.retention-hold',
  'settings.require-exact-models',
  'settings.independent-checking',
  'settings.direct-message-owner',
  'settings.model',
  'settings.limits',
  'settings.turn-limits',
  'settings.overrides',
  'settings.organization',
  'settings.branding',
  'settings.branding-logo',
  'settings.branding-dark-logo',
  'settings.branding-reset',
  'settings.time-zone',
  'settings.refresh',
  'claude-models.refresh',
  'settings.change',
  'settings.retention',
  'settings.audit-export',
  'notifications.set-channel',
  'notifications.remove-channel',
  'notifications.event',
  // A button pressed on one of the factory's Slack messages: what it did, or why it was refused. Each names the Slack user and the person matched by their email.
  'chat.approve-plan',
  'chat.advance',
  'chat.retry',
  'chat.cancel',
  'chat.refused',
  // The retention policy and the audit log's own tamper evidence.
  'retention.apply',
  'retention.audit',
  'audit.chain-start',
  'audit.export',
  'audit.verify-failed',
  // The reference suite, run with the admin command: its report's hash, and whether every case passed.
  'reference-suite.run',
  'reference-suite.start',
  'reference-suite.cancel',
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];
