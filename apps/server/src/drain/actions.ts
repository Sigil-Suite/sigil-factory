// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { DrainState } from '@sigil-factory/shared';
import type { AuditLog } from '../db/audit.js';
import type { Db } from '../db/client.js';
import { OperationalState } from '../db/operational-state.js';

/**
 * Starting, calling off and clearing a drain, each with its audit entry: the drain and the
 * entry are written together, or neither is. The admin command, the dashboard's routes and the
 * factory's start all go through these, so a drain is recorded the same way whoever acts.
 */

/** The actor the factory's own actions are recorded under, as in `db/audit.ts`. */
const FACTORY = 'factory';

/** Puts the drain in force, in place of any other; returns the one it replaced, or null. Recorded as `drain.start` by whoever started it. */
export async function startDrain(db: Db, audit: AuditLog, drain: DrainState): Promise<DrainState | null> {
  return db.transaction(async (tx) => {
    const state = new OperationalState(tx);
    const replaced = await state.getDrain();
    await state.setDrain(drain);
    await audit.record({ actor: drain.by, action: 'drain.start', detail: { deadline: drain.deadline, reason: drain.reason, ...(replaced ? { replaced: { by: replaced.by, startedAt: replaced.startedAt } } : {}) } }, tx);
    return replaced;
  });
}

/** Ends the drain in force, as `actor`, recorded as `drain.cancel`; returns the drain called off, or null when there was none, and records nothing then. */
export async function callOffDrain(db: Db, audit: AuditLog, actor: string): Promise<DrainState | null> {
  return endDrain(db, audit, actor, 'drain.cancel');
}

/**
 * Ends the drain the factory finds when it starts: a drain always ends in a stop, so the start
 * after it ends it, recorded as `drain.clear` by the factory. Returns the drain, or null.
 */
export async function clearDrainAtStart(db: Db, audit: AuditLog): Promise<DrainState | null> {
  return endDrain(db, audit, FACTORY, 'drain.clear');
}

async function endDrain(db: Db, audit: AuditLog, actor: string, action: 'drain.cancel' | 'drain.clear'): Promise<DrainState | null> {
  return db.transaction(async (tx) => {
    const state = new OperationalState(tx);
    const drain = await state.getDrain();
    if (!drain) {
      return null;
    }
    await state.clearDrain();
    await audit.record({ actor, action, detail: { startedBy: drain.by, startedAt: drain.startedAt, deadline: drain.deadline, reason: drain.reason } }, tx);
    return drain;
  });
}

/** Records that the drain's deadline passed with jobs still running, which the worker has just cancelled. */
export async function recordDrainDeadline(audit: AuditLog, jobs: readonly string[]): Promise<void> {
  await audit.record({ actor: FACTORY, action: 'drain.deadline', detail: { cancelled: [...jobs] } });
}
