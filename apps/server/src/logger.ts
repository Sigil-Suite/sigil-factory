// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { pino, type DestinationStream, type Logger } from 'pino';

export type { Logger };

/** Field names that must never reach the logs, wherever they appear in a logged object. */
const REDACTED_PATHS = [
  'token',
  'password',
  'pat',
  'secret',
  'authorization',
  '*.token',
  '*.password',
  '*.pat',
  '*.secret',
  '*.authorization',
  'req.headers.authorization',
  'req.headers.cookie',
];

export function createLogger(level: string, destination?: DestinationStream): Logger {
  return pino(
    {
      level,
      base: { service: 'sigil-factory' },
      redact: { paths: REDACTED_PATHS, censor: '[redacted]' },
      timestamp: pino.stdTimeFunctions.isoTime,
    },
    destination,
  );
}

export interface JobLogContext {
  jobId: string;
  workItemId: number;
  stage?: string;
  project?: string;
  repo?: string;
}

/** A child logger whose every line carries the job and work item it belongs to. */
export function jobLogger(logger: Logger, context: JobLogContext): Logger {
  return logger.child(context);
}
