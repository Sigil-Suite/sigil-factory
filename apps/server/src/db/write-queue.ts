// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0

/**
 * The order of the service's writes. SQLite lets one connection write at a time, and a
 * transaction holds that write lock from its `BEGIN IMMEDIATE` until it ends, across every
 * await in it. The libsql client runs a statement synchronously, so a write that SQLite
 * makes wait for the lock blocks the whole process: the transaction holding the lock cannot
 * go on meanwhile, and the write fails with `SQLITE_BUSY` when the busy timeout runs out.
 *
 * So writes in one process take turns here instead, before they reach SQLite: a transaction
 * holds its turn for its whole length, a plain write for its one statement or batch, and a
 * write that comes while another holds the turn waits, without blocking anything, until it is
 * its own. Reads take no turn: in WAL mode they never wait for a writer. Another process (the
 * admin command) is not in this queue, and still waits for the write lock with the busy timeout.
 *
 * Nothing here does I/O; `db/client.ts` puts it between Drizzle and the libsql client.
 */

/**
 * Where a write is made from: inside the transaction that `scope` is, or nowhere in
 * particular. A transaction opened inside another's callback has that one as its `parent`.
 */
export interface WriteScope {
  readonly parent: WriteScope | null;
}

/** A write that would wait for its own transaction to end, which it never would. */
export class WriteDeadlockError extends Error {
  constructor() {
    super(
      'A write was made on the database from inside a transaction, but not through it, so it would wait for that transaction to end, which waits for it. Make the write through the transaction (`tx`), or after it.',
    );
    this.name = 'WriteDeadlockError';
  }
}

/** The writes of one database handle, one at a time, in the order they came. */
export class WriteQueue {
  #holder: WriteScope | null = null;
  readonly #waiting: (() => void)[] = [];

  /**
   * Runs `work` when it is its turn, holding the turn until `work` settles, and hands it the
   * scope it holds the turn as. `within` is where the write is made from. A write from
   * inside the transaction that holds the turn is refused at once with `WriteDeadlockError`,
   * because it would otherwise wait for ever.
   */
  async run<T>(within: WriteScope | null, work: (scope: WriteScope) => Promise<T>): Promise<T> {
    if (this.#heldWithin(within)) {
      throw new WriteDeadlockError();
    }
    const scope: WriteScope = { parent: within };
    await this.#take(scope);
    try {
      return await work(scope);
    } finally {
      this.#release();
    }
  }

  /** Whether the turn is held by `within` or by a transaction it was opened inside. */
  #heldWithin(within: WriteScope | null): boolean {
    for (let scope = within; scope !== null; scope = scope.parent) {
      if (scope === this.#holder) {
        return true;
      }
    }
    return false;
  }

  #take(scope: WriteScope): Promise<void> {
    if (this.#holder === null) {
      this.#holder = scope;
      return Promise.resolve();
    }
    return new Promise((resolve) =>
      this.#waiting.push(() => {
        this.#holder = scope;
        resolve();
      }),
    );
  }

  #release(): void {
    this.#holder = null;
    this.#waiting.shift()?.();
  }
}

/**
 * Whether a statement only reads, and so needs no turn: a `SELECT` (a common table
 * expression is not taken for one, since one can write) or a `PRAGMA`, which here only
 * reads or sets something on its own connection. Anything else is taken for a write.
 */
export function isReadOnly(sql: string): boolean {
  return /^\s*(select|pragma)\b/i.test(sql);
}

/** A statement as the libsql client takes it: its text, the text with its arguments, or the two as a pair. */
type Statement = string | { sql: string } | readonly unknown[];

const sqlOf = (statement: Statement): string => (typeof statement === 'string' ? statement : Array.isArray(statement) ? String(statement[0]) : (statement as { sql: string }).sql);

/** For each method of the client that can write, whether a call to it writes, from its first argument. */
const WRITES: Record<string, (first: unknown) => boolean> = {
  execute: (first) => !isReadOnly(sqlOf(first as Statement)),
  batch: (first) => !(first as Statement[]).every((statement) => isReadOnly(sqlOf(statement))),
  migrate: () => true,
  // Any number of statements in one text: taken for a write, whatever they are.
  executeMultiple: () => true,
};

/**
 * The client, with every write it is asked for outside a transaction run in its turn in
 * `queue`: a call to `execute` or `batch` that does not only read, and every `migrate` and
 * `executeMultiple`. `within` says where the write is made from. Its `transaction` is
 * passed through: the caller takes the turn for the whole of a transaction (see
 * `db/client.ts`), and the transaction's own statements go to the transaction, not here.
 */
export function serialiseWrites<C extends object>(client: C, queue: WriteQueue, within: () => WriteScope | null): C {
  return new Proxy(client, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== 'function') {
        return value;
      }
      const writes = Object.hasOwn(WRITES, property) ? WRITES[property as string]! : null;
      // Called on the client itself, never on this proxy, whose private fields it would not find.
      return (...args: unknown[]): unknown =>
        writes === null || !writes(args[0]) ? Reflect.apply(value, target, args) : queue.run(within(), () => Reflect.apply(value, target, args) as Promise<unknown>);
    },
  });
}
