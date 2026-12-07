// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { AuditVerification } from '@sigil-factory/shared';
import { eq } from 'drizzle-orm';
import type { DbExecutor } from '../db/client.js';
import { OperationalState } from '../db/operational-state.js';
import { settings } from '../db/schema.js';
import { EXPORT_FOLDER_KEY, EXPORT_STATE_KEY, parseExportState, parseVerification, VERIFICATION_KEY, type ExportState } from './report.js';

/**
 * What the database keeps about tamper evidence between runs: the export folder, which is
 * configuration and a row of `settings`, and how the export is doing and the last check,
 * which are the factory's own record of its running and rows of `operational_state`.
 */
export class AuditStore {
  private readonly state: OperationalState;

  constructor(
    private readonly db: DbExecutor,
    private readonly now: () => number = Date.now,
  ) {
    this.state = new OperationalState(db, now);
  }

  /** Where the audit log is exported; null while it is not. */
  async exportFolder(): Promise<string | null> {
    const [row] = await this.db.select().from(settings).where(eq(settings.key, EXPORT_FOLDER_KEY));
    return row?.value ?? null;
  }

  async setExportFolder(folder: string | null): Promise<void> {
    if (folder === null) {
      await this.db.delete(settings).where(eq(settings.key, EXPORT_FOLDER_KEY));
      return;
    }
    const updatedAt = this.now();
    await this.db.insert(settings).values({ key: EXPORT_FOLDER_KEY, value: folder, updatedAt }).onConflictDoUpdate({ target: settings.key, set: { value: folder, updatedAt } });
  }

  /** How the export to `folder` is doing. A folder nothing has been exported to yet starts from nothing. */
  async exportState(folder: string): Promise<ExportState> {
    return parseExportState(await this.state.get(EXPORT_STATE_KEY), folder);
  }

  async setExportState(state: ExportState): Promise<void> {
    await this.state.put(EXPORT_STATE_KEY, JSON.stringify(state));
  }

  /**
   * The newest audit entry the retention policy may remove: null when no export folder is
   * set (no limit), otherwise the last entry known to be exported, and 0 when nothing has
   * been exported to the folder yet.
   */
  async retentionBound(): Promise<number | null> {
    const folder = await this.exportFolder();
    return folder === null ? null : ((await this.exportState(folder)).lastId ?? 0);
  }

  async verification(): Promise<AuditVerification | null> {
    return parseVerification(await this.state.get(VERIFICATION_KEY));
  }

  async setVerification(result: AuditVerification): Promise<void> {
    await this.state.put(VERIFICATION_KEY, JSON.stringify(result));
  }
}
