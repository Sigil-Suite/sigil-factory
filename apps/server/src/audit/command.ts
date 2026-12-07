// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { ADMIN_COMMAND_ACTOR } from '../credentials/rotate-master-key.js';
import type { Db } from '../db/client.js';
import { AuditExportError, AuditIntegrity } from './integrity.js';
import { exportReport, folderSetMessage, parseAuditCommand, verifyReport, type AuditCommandName } from './report.js';

/** What was typed cannot be done. The message is for the person at the terminal. */
export class AuditCommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuditCommandError';
  }
}

/**
 * The admin command's `verify-audit`, `set-audit-export` and `export-audit`. They work on
 * the same database as the service and are safe while it runs. Returns the exit code: a
 * check that finds a problem ends with 1, so a script can act on it.
 */
export async function runAuditCommand(command: AuditCommandName, args: string[], deps: { db: Db; out: (line: string) => void }): Promise<number> {
  const asked = parseAuditCommand(command, args);
  if (asked.action === 'refuse') {
    throw new AuditCommandError(asked.problem);
  }
  const integrity = new AuditIntegrity({ db: deps.db });
  try {
    if (asked.action === 'verify') {
      const result = asked.against === null ? await integrity.verify() : await integrity.verifyAgainst(asked.against);
      verifyReport(result).forEach((line) => deps.out(line));
      return result.ok ? 0 : 1;
    }
    if (asked.action === 'export') {
      const exported = await integrity.export(ADMIN_COMMAND_ACTOR);
      if (!exported) {
        throw new AuditCommandError('No audit export folder is set. Set one first: factory set-audit-export <folder>');
      }
      exportReport(exported.folder, exported.outcome).forEach((line) => deps.out(line));
      return 0;
    }
    folderSetMessage(await integrity.setExportFolder(asked.folder, ADMIN_COMMAND_ACTOR)).forEach((line) => deps.out(line));
    return 0;
  } catch (error) {
    if (error instanceof AuditExportError) {
      throw new AuditCommandError(error.message);
    }
    throw error;
  }
}
