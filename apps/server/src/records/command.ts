// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import path from 'node:path';
import { ADMIN_COMMAND_ACTOR } from '../credentials/rotate-master-key.js';
import type { CredentialStore } from '../credentials/store.js';
import { AuditLog } from '../db/audit.js';
import type { Db } from '../db/client.js';
import { prepareRecord, recordExported, type RecordSources } from './export.js';
import { exportedLines, parseExportRecordArgs } from './record.js';

/** What was typed cannot be done, or the record cannot be exported. The message is for the person at the terminal. */
export class RecordCommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecordCommandError';
  }
}

/**
 * The admin command's `export-record`: the same file the dashboard gives, written to `--out`
 * or, without it, under its own name in the current folder. An existing file is never
 * replaced. The export is recorded in the audit log, as from the dashboard, once the file
 * is written.
 */
export async function runExportRecordCommand(
  args: string[],
  deps: { db: Db; credentials: CredentialStore | null; out: (line: string) => void; cwd?: string; now?: () => number; azureDevOps?: RecordSources['azureDevOps'] },
): Promise<void> {
  const asked = parseExportRecordArgs(args);
  if (!asked.ok) {
    throw new RecordCommandError(asked.problem);
  }
  const prepared = await prepareRecord({ db: deps.db, credentials: deps.credentials, now: deps.now, azureDevOps: deps.azureDevOps }, asked.subject, ADMIN_COMMAND_ACTOR);
  if (!prepared.ok) {
    throw new RecordCommandError(prepared.error);
  }
  const { record } = prepared;
  const file = path.resolve(deps.cwd ?? process.cwd(), asked.out ?? record.fileName);
  try {
    // `wx` fails if the file exists: an earlier export is never overwritten.
    fs.writeFileSync(file, record.content, { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new RecordCommandError(code === 'EEXIST' ? `${file} already exists and was left alone; nothing was exported. Give another file with --out.` : `Could not write ${file} (${code ?? 'unknown error'}); nothing was exported.`);
  }
  await recordExported(new AuditLog(deps.db), ADMIN_COMMAND_ACTOR, record);
  exportedLines(asked.subject, file, record).forEach((line) => deps.out(line));
}
