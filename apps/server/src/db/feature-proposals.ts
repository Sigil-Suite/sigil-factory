// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import type { Db } from './client.js';
import { featureProposals, type FeatureProposalRow } from './schema.js';

/** A story's proposal as a refine job of a Feature run made it. */
export interface NewFeatureProposal {
  runId: string;
  project: string;
  storyId: number;
  jobId: string;
  /** Markdown; null to leave the story's Description as it is. */
  description: string | null;
  /** Markdown; null to leave the story's Acceptance Criteria as they are. */
  acceptanceCriteria: string | null;
  /** The story's revision the proposal was written against. */
  rev: number;
}

/** What became of a pending proposal when plan started on its Feature. */
export type ProposalDecision = { status: 'applied'; appliedRev: number } | { status: 'skipped'; reason: string };

/**
 * The proposals a Feature run's refine made for its stories (`feature_proposals`): one row
 * for each story of a run, which a later refine of the story replaces. Every read and write
 * of a proposal goes through this class.
 */
export class FeatureProposalRepository {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  /** Records a story's proposal as pending, in place of any the run had for the story, in one statement. */
  async propose(proposal: NewFeatureProposal): Promise<FeatureProposalRow> {
    const made = { jobId: proposal.jobId, description: proposal.description, acceptanceCriteria: proposal.acceptanceCriteria, rev: proposal.rev, proposedAt: this.now(), status: 'pending' as const, reason: null, decidedAt: null, appliedRev: null };
    const [row] = await this.db
      .insert(featureProposals)
      .values({ id: randomUUID(), runId: proposal.runId, project: proposal.project, storyId: proposal.storyId, ...made })
      .onConflictDoUpdate({ target: [featureProposals.runId, featureProposals.storyId], set: made })
      .returning();
    return row!;
  }

  /** Takes back the run's pending proposal for a story, when a later refine found the story needs nothing. One that was applied or skipped stays as it is. */
  async withdraw(runId: string, storyId: number): Promise<void> {
    await this.db
      .update(featureProposals)
      .set({ status: 'withdrawn', decidedAt: this.now() })
      .where(and(eq(featureProposals.runId, runId), eq(featureProposals.storyId, storyId), eq(featureProposals.status, 'pending')));
  }

  /** The run's proposals that wait to be applied, by story. */
  async pending(runId: string): Promise<FeatureProposalRow[]> {
    return this.db
      .select()
      .from(featureProposals)
      .where(and(eq(featureProposals.runId, runId), eq(featureProposals.status, 'pending')))
      .orderBy(asc(featureProposals.storyId));
  }

  /** Every proposal of the run, whatever became of it, by story. */
  async forRun(runId: string): Promise<FeatureProposalRow[]> {
    return this.db.select().from(featureProposals).where(eq(featureProposals.runId, runId)).orderBy(asc(featureProposals.storyId));
  }

  /** Records what became of a pending proposal: written to its story, or left out and why. False when it was not pending any more. */
  async decide(id: string, decision: ProposalDecision): Promise<boolean> {
    const decided = await this.db
      .update(featureProposals)
      .set({ status: decision.status, decidedAt: this.now(), reason: decision.status === 'skipped' ? decision.reason : null, appliedRev: decision.status === 'applied' ? decision.appliedRev : null })
      .where(and(eq(featureProposals.id, id), eq(featureProposals.status, 'pending')))
      .returning({ id: featureProposals.id });
    return decided.length > 0;
  }
}
