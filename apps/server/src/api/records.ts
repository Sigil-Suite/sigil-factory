// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { RecordExport } from '@sigil-factory/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { prepareRecord, recordExported } from '../records/export.js';
import { parseRecordSubject, subjectTarget } from '../records/record.js';
import { bad, type ApiContext } from './route-context.js';
import { bodyOf } from './validation.js';

/** The header the record's SHA-256 is sent in as well. */
export const RECORD_SHA256_HEADER = 'x-sigil-record-sha256';

/**
 * The complete record of a work item, or of a pull request the factory opened, as one file.
 * It holds whole transcripts, so it is for operators and administrators (`roles.ts`): a
 * viewer may read each job, but not take everything away at once. The export is recorded in
 * the audit log with the file's hash before the file is sent.
 */
export function registerRecordRoutes(app: FastifyInstance, api: ApiContext): void {
  app.post('/api/records/export', async (request, reply): Promise<RecordExport | FastifyReply> => {
    const parsed = parseRecordSubject(bodyOf(request.body));
    if (!parsed.ok) {
      return bad(reply, parsed.error);
    }
    // The plans' history and the pull requests' reviewers are read through the running factory's own connection to Azure DevOps.
    const ado = api.host.factory?.azureDevOps;
    const azureDevOps = ado ? { gateway: ado, planType: async (project: string) => (await api.settings.effective({ project })).planWorkItemType } : { unavailable: 'the factory is not running, so it has no connection to Azure DevOps' };
    const prepared = await prepareRecord({ db: api.db, credentials: api.credentials, now: api.now, azureDevOps }, parsed.value, request.user!);
    if (!prepared.ok) {
      if (prepared.status === 409) {
        // The refusal names a credential, never its value.
        app.log.warn({ user: request.user, record: subjectTarget(parsed.value), refusal: prepared.error }, 'a record export was refused by the credential check');
      }
      return reply.code(prepared.status).send({ error: prepared.error });
    }
    const { fileName, sha256, bytes, content } = prepared.record;
    await recordExported(api.audit, request.user!, prepared.record);
    app.log.info({ user: request.user, record: subjectTarget(parsed.value), sha256, bytes }, 'a record was exported');
    return reply.header(RECORD_SHA256_HEADER, sha256).header('cache-control', 'no-store').send({ fileName, sha256, bytes, content } satisfies RecordExport);
  });
}
