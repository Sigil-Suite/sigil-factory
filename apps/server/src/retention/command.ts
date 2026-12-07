// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { RETENTION_LABELS } from '@sigil-factory/shared';
import { ADMIN_COMMAND_ACTOR } from '../credentials/rotate-master-key.js';
import { AuditLog } from '../db/audit.js';
import type { Db } from '../db/client.js';
import { OperationalState } from '../db/operational-state.js';
import { SettingsRepository } from '../db/settings.js';
import { parseRetentionCommand, periodChangeDetail, periodSetMessage, purgeReport, RETENTION_CHANGED_ACTION, retentionReport, type RetentionCommandName } from './policy.js';
import { RetentionRunner } from './runner.js';

/** What was typed cannot be done. The message is for the person at the terminal. */
export class RetentionCommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RetentionCommandError';
  }
}

/**
 * The admin command's `retention`, `set-retention` and `purge`. They work on the same
 * database as the service and are safe while it runs. Setting a period and removing
 * records are recorded in the audit log, as they are from the dashboard.
 */
export async function runRetentionCommand(command: RetentionCommandName, args: string[], deps: { db: Db; workDir: string; out: (line: string) => void }): Promise<void> {
  const asked = parseRetentionCommand(command, args);
  if (asked.action === 'refuse') {
    throw new RetentionCommandError(asked.problem);
  }
  const settings = new SettingsRepository(deps.db);
  const retention = new RetentionRunner({ db: deps.db, workDir: deps.workDir });
  let lines: string[];
  if (asked.action === 'show') {
    lines = retentionReport(await settings.getRetentionPeriods(), await retention.preview(), await new OperationalState(deps.db).getRetentionLastRun(), await retention.auditHeldBack(), await retention.heldByHolds());
  } else if (asked.action === 'purge') {
    const counts = asked.check ? await retention.preview() : await retention.apply(ADMIN_COMMAND_ACTOR);
    // After a purge, what the run kept back; for a check, what a run would keep back now.
    const heldByHolds = asked.check ? await retention.heldByHolds() : ((await new OperationalState(deps.db).getRetentionLastRun())?.heldByHolds ?? 0);
    lines = purgeReport(counts, asked.check, await retention.auditHeldBack(), heldByHolds);
  } else {
    // The period and its audit entry are written together, or neither is.
    const audit = new AuditLog(deps.db);
    await settings.transaction(async (changing, tx) => {
      const before = (await changing.getRetentionPeriods())[asked.kind];
      await changing.setRetentionPeriod(asked.kind, asked.days);
      await audit.record({ actor: ADMIN_COMMAND_ACTOR, action: RETENTION_CHANGED_ACTION, target: RETENTION_LABELS[asked.kind], detail: periodChangeDetail(before, asked.days) }, tx);
    });
    lines = periodSetMessage(asked.kind, asked.days, await settings.getRetentionPeriods());
  }
  lines.forEach((line) => deps.out(line));
}
