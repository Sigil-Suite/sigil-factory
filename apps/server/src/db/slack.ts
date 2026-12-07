// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { SettingsScope } from '@sigil-factory/shared';
import { and, asc, eq } from 'drizzle-orm';
import type { DbExecutor } from './client.js';
import { slackChannels, slackMessages, slackPlanApprovals, slackThreads, type SlackMessageRow, type SlackPlanApprovalRow, type SlackThreadRow } from './schema.js';

/** A level's key in `slack_channels`: the empty strings for the whole factory, and `repo` for a project's own. */
const levelOf = (scope: SettingsScope | null | undefined) => ({ project: scope?.project ?? '', repo: scope?.repo ?? '' });

/** A level with a Slack app channel of its own: null `project` for the whole factory's. */
export interface SlackChannelLevel {
  project: string | null;
  repo: string | null;
  channelId: string;
  updatedAt: number;
}

/** A message the factory posted to a Slack app channel about a work item. */
export type SlackMessage = Omit<SlackMessageRow, 'postedAt' | 'note'>;

/** A plan approved from Slack, as it is recorded. */
export type SlackPlanApproval = SlackPlanApprovalRow;

/**
 * What the factory keeps about the Slack app: which levels post to a Slack app channel and
 * which one, the thread each work item has in each channel, each message it posted there, and
 * each plan approved from Slack. The tokens are credentials, in the credential store.
 */
export class SlackStore {
  constructor(
    private readonly db: DbExecutor,
    private readonly now: () => number = Date.now,
  ) {}

  /** The Slack app channel a level posts to, by its own choice; null when it has none. */
  async channelAt(scope: SettingsScope | null | undefined): Promise<string | null> {
    const { project, repo } = levelOf(scope);
    const [row] = await this.db.select({ channelId: slackChannels.channelId }).from(slackChannels).where(and(eq(slackChannels.project, project), eq(slackChannels.repo, repo)));
    return row?.channelId ?? null;
  }

  async setChannel(scope: SettingsScope | null | undefined, channelId: string): Promise<void> {
    const updatedAt = this.now();
    await this.db
      .insert(slackChannels)
      .values({ ...levelOf(scope), channelId, updatedAt })
      .onConflictDoUpdate({ target: [slackChannels.project, slackChannels.repo], set: { channelId, updatedAt } });
  }

  /** Returns false when the level had no Slack app channel. */
  async removeChannel(scope: SettingsScope | null | undefined): Promise<boolean> {
    const { project, repo } = levelOf(scope);
    const deleted = await this.db.delete(slackChannels).where(and(eq(slackChannels.project, project), eq(slackChannels.repo, repo))).returning({ channelId: slackChannels.channelId });
    return deleted.length > 0;
  }

  /** Every level with a Slack app channel, the whole factory's first. */
  async listChannels(): Promise<SlackChannelLevel[]> {
    const rows = await this.db.select().from(slackChannels).orderBy(asc(slackChannels.project), asc(slackChannels.repo));
    return rows.map((row) => ({ project: row.project || null, repo: row.repo || null, channelId: row.channelId, updatedAt: row.updatedAt }));
  }

  /** The thread a work item has in a channel, or null before its first message there. */
  async thread(project: string, workItemId: number, channelId: string): Promise<SlackThreadRow | null> {
    const [row] = await this.db
      .select()
      .from(slackThreads)
      .where(and(eq(slackThreads.project, project), eq(slackThreads.workItemId, workItemId), eq(slackThreads.channelId, channelId)));
    return row ?? null;
  }

  /** Makes `threadTs` the work item's thread in the channel, in place of any it had. */
  async startThread(project: string, workItemId: number, channelId: string, threadTs: string): Promise<void> {
    const at = this.now();
    await this.db
      .insert(slackThreads)
      .values({ project, workItemId, channelId, threadTs, startedAt: at, lastPostedAt: at })
      .onConflictDoUpdate({ target: [slackThreads.project, slackThreads.workItemId, slackThreads.channelId], set: { threadTs, startedAt: at, lastPostedAt: at } });
  }

  /** Says that a reply was posted in the work item's thread. */
  async touchThread(project: string, workItemId: number, channelId: string): Promise<void> {
    await this.db
      .update(slackThreads)
      .set({ lastPostedAt: this.now() })
      .where(and(eq(slackThreads.project, project), eq(slackThreads.workItemId, workItemId), eq(slackThreads.channelId, channelId)));
  }

  async recordMessage(message: SlackMessage): Promise<void> {
    await this.db.insert(slackMessages).values({ ...message, postedAt: this.now() }).onConflictDoNothing();
  }

  /** The messages posted about a job, oldest first: what a later change finds a job's message by. */
  async messagesForJob(jobId: string): Promise<SlackMessageRow[]> {
    return this.db.select().from(slackMessages).where(eq(slackMessages.jobId, jobId)).orderBy(asc(slackMessages.postedAt), asc(slackMessages.ts));
  }

  /** The message the factory posted at `ts` in a channel: what a button press is checked against. Null for one it has no record of. */
  async messageAt(channelId: string, ts: string): Promise<SlackMessageRow | null> {
    const [row] = await this.db.select().from(slackMessages).where(and(eq(slackMessages.channelId, channelId), eq(slackMessages.ts, ts)));
    return row ?? null;
  }

  /** Keeps the line that replaced a message's buttons. */
  async setNote(channelId: string, ts: string, note: string): Promise<void> {
    await this.db.update(slackMessages).set({ note }).where(and(eq(slackMessages.channelId, channelId), eq(slackMessages.ts, ts)));
  }

  /** Records a plan approved from Slack, by the revision the factory's move to Approved made. */
  async recordApproval(approval: Omit<SlackPlanApproval, 'approvedAt'>): Promise<void> {
    const approvedAt = this.now();
    await this.db
      .insert(slackPlanApprovals)
      .values({ ...approval, approvedAt })
      .onConflictDoUpdate({ target: [slackPlanApprovals.project, slackPlanApprovals.planId, slackPlanApprovals.approvedRev], set: { ...approval, approvedAt } });
  }

  /** The approval from Slack whose move to Approved made revision `approvedRev` of the plan; null when the factory made no such move. */
  async approvalAt(project: string, planId: number, approvedRev: number): Promise<SlackPlanApproval | null> {
    const [row] = await this.db
      .select()
      .from(slackPlanApprovals)
      .where(and(eq(slackPlanApprovals.project, project), eq(slackPlanApprovals.planId, planId), eq(slackPlanApprovals.approvedRev, approvedRev)));
    return row ?? null;
  }
}
