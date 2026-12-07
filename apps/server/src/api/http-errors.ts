// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { FastifyReply } from 'fastify';
import { AccountError } from '../auth/accounts.js';
import { WeakPasswordError } from '../auth/passwords.js';
import { InvalidSettingError, SettingConflictError, UnknownSettingError } from '../db/settings.js';
import { ActionError } from '../orchestrator/actions.js';
import { StartError } from '../orchestrator/intake.js';

/** What a request is answered with when it ends in an error that is the caller's to know about. */
export interface ErrorAnswer {
  status: number;
  message: string;
}

/** One kind of error the API answers, and how. */
const answers =
  <E extends Error>(type: abstract new (...args: never[]) => E, answer: (error: E) => ErrorAnswer) =>
  (error: unknown): ErrorAnswer | null =>
    error instanceof type ? answer(error) : null;

/**
 * The errors a dashboard request may end in that are the caller's to know about, each with
 * the HTTP status and message it is answered with. Anything else is thrown on, and Fastify
 * answers it as a failure of the server. A route that can meet one of these hands it to
 * `answerError`; no error is told by its message.
 */
const KNOWN_ERRORS = [
  answers(UnknownSettingError, (error) => ({ status: 404, message: error.message })),
  answers(InvalidSettingError, (error) => ({ status: 400, message: error.message })),
  answers(SettingConflictError, (error) => ({ status: 409, message: error.message })),
  answers(ActionError, (error) => ({ status: error.kind === 'not-found' ? 404 : 409, message: error.message })),
  answers(StartError, (error) => ({ status: error.kind === 'conflict' ? 409 : 400, message: error.message })),
  // An account's rules are written as clauses; the answer is a sentence.
  answers(AccountError, (error) => ({ status: 400, message: `${error.message}.` })),
  answers(WeakPasswordError, (error) => ({ status: 400, message: `${error.message}.` })),
];

/** The status and message a known error is answered with, or null for one that is not the caller's to know about. */
export function errorAnswer(error: unknown): ErrorAnswer | null {
  for (const known of KNOWN_ERRORS) {
    const answer = known(error);
    if (answer) {
      return answer;
    }
  }
  return null;
}

/** Answers a known error with its status and message (`errorAnswer`), and throws anything else on. */
export function answerError(reply: FastifyReply, error: unknown): FastifyReply {
  const answer = errorAnswer(error);
  if (!answer) {
    throw error;
  }
  return reply.code(answer.status).send({ error: answer.message });
}
