// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { AuditIntegrityView, AuditView } from '@sigil-factory/shared';
import type { FastifyInstance } from 'fastify';
import { EXPORT_LIMIT, sendFile, toCsv } from './export.js';
import type { ApiContext } from './route-context.js';
import { parseAuditFilter, parseAuditPage } from './validation.js';
import { auditEntryView, auditExportRows } from './views.js';

/** Routes for the audit log: its entries, its tamper evidence, and its export. */
export function registerAuditRoutes(app: FastifyInstance, api: ApiContext): void {
  const { audit, settings, integrity } = api;

  app.get('/api/audit', async (request): Promise<AuditView> => {
    const query = request.query as Record<string, string | undefined>;
    const found = await audit.list({ ...parseAuditFilter(query, await settings.dayZone()), ...parseAuditPage(query) });
    return { entries: found.entries.map(auditEntryView), total: found.total };
  });

  /** The last check of the hash chain and how the export is doing, as stored. Checks nothing. */
  app.get('/api/audit/integrity', (): Promise<AuditIntegrityView> => integrity.status());

  /**
   * Checks the hash chain now, and the database against the export when a folder is set.
   * It reads only the audit log, so like the log it is open to every signed-in user. A
   * problem it finds is logged and recorded once.
   */
  app.get('/api/audit/verify', async (): Promise<AuditIntegrityView> => {
    await integrity.verify();
    return integrity.status();
  });

  /** The audit log as a file, with the same filters as the screen. At most 10,000 entries, newest first. */
  app.get('/api/audit/export', async (request, reply) => {
    const query = request.query as Record<string, string | undefined>;
    const format = query.format === 'json' ? 'json' : 'csv';
    const found = await audit.list({ ...parseAuditFilter(query, await settings.dayZone()), limit: EXPORT_LIMIT, max: EXPORT_LIMIT });
    const rows = auditExportRows(found.entries);
    await audit.record({ actor: request.user!, action: 'export.audit', detail: { format, entries: rows.length } });
    return sendFile(reply, 'sigil-factory-audit', format, format === 'json' ? JSON.stringify(rows, null, 2) : toCsv(['at', 'actor', 'action', 'target', 'detail'], rows));
  });
}
