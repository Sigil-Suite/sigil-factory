// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { addDays, startOfDate, UTC, type JobView } from '@sigil-factory/shared';
import type { FastifyReply } from 'fastify';

/**
 * The first instant (or, with `end`, the last millisecond) of a `YYYY-MM-DD` day in `zone`, the factory's time zone;
 * undefined for anything else. The day ends where the next one starts, so it may be 23 or 25 hours long.
 */
export function dayToTime(text: string | undefined, end = false, zone: string = UTC): number | undefined {
  const start = text === undefined ? null : startOfDate(text, zone);
  if (start === null) {
    return undefined;
  }
  return end ? startOfDate(addDays(text!, 1), zone)! - 1 : start;
}

/**
 * One CSV cell. Quotes anything with a comma, quote or line break. A cell that a
 * spreadsheet would run as a formula gets a leading apostrophe, because the text in an
 * export (work item titles, error messages) was written by other people.
 */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  let text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(columns: readonly string[], rows: Record<string, unknown>[]): string {
  return [columns.join(','), ...rows.map((row) => columns.map((column) => csvCell(row[column])).join(','))].join('\r\n') + '\r\n';
}

/**
 * The columns of the job export as CSV, in order: each a field of the job as the JSON export
 * has it. `peakMemoryMb` and `cpuSeconds` are what the job's own processes were measured to
 * use, empty where nothing was measured (off Linux, and for older jobs).
 */
export const JOB_EXPORT_COLUMNS = [
  'id', 'project', 'workItemId', 'workItemTitle', 'workItemType', 'repo', 'stage', 'status', 'triggeredBy', 'triggerTag', 'automatic', 'model', 'promptVersion', 'repoCommit', 'sessionId',
  'branch', 'pullRequestId', 'costUsd', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'numTurns', 'durationMs', 'peakMemoryMb', 'cpuSeconds', 'attempts',
  'createdAt', 'startedAt', 'finishedAt', 'error',
] as const satisfies readonly (keyof JobView)[];

/** The most rows one export holds. */
export const EXPORT_LIMIT = 10_000;

/** Sends `body` as a file the browser saves instead of showing. */
export function sendFile(reply: FastifyReply, name: string, format: 'csv' | 'json', body: string): FastifyReply {
  return reply
    .header('content-type', format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8')
    .header('content-disposition', `attachment; filename="${name}.${format}"`)
    .header('cache-control', 'no-store')
    .send(body);
}
