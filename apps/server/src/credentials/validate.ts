// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { CREDENTIAL_NAMES } from '@sigil-factory/shared';

/** Minimum length of a repeated piece for a value to count as pasted more than once. */
const MIN_REPEATED_PIECE = 16;
const MAX_CREDENTIAL_LENGTH = 8_192;

/**
 * How many times `value` repeats one piece end to end: 1 for an ordinary value, more
 * when a secret was pasted several times at a prompt that does not show what is typed.
 */
export function repeatedCopies(value: string): number {
  for (let pieceLength = MIN_REPEATED_PIECE; pieceLength <= value.length / 2; pieceLength += 1) {
    if (value.length % pieceLength === 0 && value.slice(0, pieceLength).repeat(value.length / pieceLength) === value) {
      return value.length / pieceLength;
    }
  }
  return 1;
}

/**
 * Why a value cannot be a credential, or null when it can. The explanation never
 * contains any part of the value.
 */
export function credentialProblem(value: string): string | null {
  if (value.length === 0) {
    return 'No value was entered.';
  }
  if (value.length > MAX_CREDENTIAL_LENGTH) {
    return `The value is ${value.length} characters, which is too long to be a token or key.`;
  }
  // Tokens and keys are printable text with no spaces or line breaks.
  if (!/^[\x21-\x7e]+$/.test(value)) {
    return 'The value contains a space, a line break or a character that tokens and keys do not use. Paste the token on its own.';
  }
  const copies = repeatedCopies(value);
  if (copies > 1) {
    return `The value is the same ${value.length / copies} characters repeated ${copies} times, which usually means it was pasted more than once. Paste it once.`;
  }
  return null;
}

/** The Slack app's two tokens, each with the start its value must have and where it is found. */
const SLACK_TOKEN_FORMS: Record<string, { prefix: string; problem: string }> = {
  [CREDENTIAL_NAMES.slackBotToken]: {
    prefix: 'xoxb-',
    problem: 'A Slack bot token starts with xoxb-. It is on the app\'s "OAuth & Permissions" page once the app is installed in the workspace, as the "Bot User OAuth Token".',
  },
  [CREDENTIAL_NAMES.slackAppToken]: {
    prefix: 'xapp-',
    problem: 'A Slack app-level token starts with xapp-. Make one on the app\'s "Basic Information" page, under "App-Level Tokens", with the scope connections:write.',
  },
};

/** True for the Slack app's tokens, which never expire unless the app turns token rotation on, and which have a form of their own. */
export const isSlackToken = (name: string): boolean => name in SLACK_TOKEN_FORMS;

/**
 * Why a value cannot be the credential called `name`, or null when it can: what
 * `credentialProblem` says of any value, and what one credential's own form needs. Only the
 * Slack app's tokens have a form the factory checks: the bot token is `xoxb-…` and the
 * app-level token `xapp-…`, so neither can be stored as the other, nor a user's (`xoxp-…`) as
 * either. The explanation never contains any part of it.
 */
export function namedCredentialProblem(name: string, value: string): string | null {
  const problem = credentialProblem(value);
  const form = SLACK_TOKEN_FORMS[name];
  if (problem || !form || value.startsWith(form.prefix)) {
    return problem;
  }
  return form.problem;
}
