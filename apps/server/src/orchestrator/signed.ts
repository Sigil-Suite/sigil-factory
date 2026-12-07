// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { Logger } from '../logger.js';
import { signComment } from '../stages/feedback.js';
import type { PullRequestGateway, WorkItemGateway } from './ports.js';

/** Where the deployment's signature is read from: the settings, in the running factory. Null for none. */
export type Signature = () => string | null | Promise<string | null>;

type Method = (...args: unknown[]) => Promise<unknown>;

/** The names of the methods of `P` that return a promise. */
type AsyncMethodsOf<P> = { [K in keyof P]-?: P[K] extends (...args: never[]) => Promise<unknown> ? K : never }[keyof P];

/**
 * Replacements for methods of the port `P`, keyed by the method's name: each is handed the
 * original, bound to its object, and returns a method of the same type. A key that is not a
 * method of the port is a type error, so a renamed method cannot silently lose its signature.
 */
export type Replacements<P> = { [K in AsyncMethodsOf<P>]?: (original: P[K]) => P[K] };

/** The same object with some methods replaced; everything else passes straight through. */
export function replacing<T extends object, P>(target: T, replacements: Replacements<P>): T {
  const replaced = new Map<string | symbol, (original: Method) => Method>(
    Object.entries(replacements).map(([name, replacement]) => [name, replacement as (original: Method) => Method]),
  );
  return new Proxy(target, {
    get(object, property, receiver) {
      const value = Reflect.get(object, property, receiver) as unknown;
      if (typeof value !== 'function') {
        return value;
      }
      const bound = (value as Method).bind(object);
      const replacement = replaced.get(property);
      return replacement ? replacement(bound) : bound;
    },
  });
}

/**
 * The signature for one comment. One that cannot be read is no reason to lose the comment,
 * which is then posted without it, and the failure is logged.
 */
async function read(signature: Signature, logger: Logger): Promise<string | null> {
  try {
    return await signature();
  } catch (error) {
    logger.warn({ err: error }, "could not read the comment signature; the comment is posted without it");
    return null;
  }
}

/**
 * Wraps the work item gateway so that every comment the factory posts ends with the
 * deployment's signature, when it has one: a stage's result, a notice, a refusal. The
 * signature is added here, in one place, so that no comment can be posted without it; the
 * gateway underneath then adds the marker below it. See `signComment`.
 */
export function signedWorkItems<T extends Pick<WorkItemGateway, 'addComment'>>(gateway: T, signature: Signature, logger: Logger): T {
  return replacing<T, WorkItemGateway>(gateway, {
    addComment: (addComment) => async (project, id, markdown) => addComment(project, id, signComment(markdown, await read(signature, logger))),
  });
}

/**
 * The same for the pull request gateway: every thread the factory starts, a finding or a
 * report, and every reply it adds to a thread someone else started, ends with the signature.
 */
export function signedPullRequests<T extends Pick<PullRequestGateway, 'addThread' | 'replyToThread'>>(gateway: T, signature: Signature, logger: Logger): T {
  return replacing<T, PullRequestGateway>(gateway, {
    addThread: (addThread) => async (location, thread) => addThread(location, { ...thread, content: signComment(thread.content, await read(signature, logger)) }),
    replyToThread: (replyToThread) => async (location, reply) => replyToThread(location, { ...reply, content: signComment(reply.content, await read(signature, logger)) }),
  });
}
