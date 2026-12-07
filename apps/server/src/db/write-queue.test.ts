// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { isReadOnly, serialiseWrites, WriteDeadlockError, WriteQueue, type WriteScope } from './write-queue.js';

/** A promise and the function that settles it, to hold a write open for as long as a test wants. */
function gate(): { opened: Promise<void>; open(): void } {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

/** Lets every promise that can settle now do so. */
const settle = async () => {
  for (let index = 0; index < 5; index += 1) {
    await Promise.resolve();
  }
};

describe('the write queue', () => {
  it('runs one write at a time, in the order they came, each holding its turn until it ends', async () => {
    const queue = new WriteQueue();
    const order: string[] = [];
    const first = gate();

    const one = queue.run(null, async () => {
      order.push('one starts');
      await first.opened;
      order.push('one ends');
      return 1;
    });
    const two = queue.run(null, async () => {
      order.push('two');
      return 2;
    });
    const three = queue.run(null, async () => {
      order.push('three');
      return 3;
    });
    await settle();
    expect(order).toEqual(['one starts']);

    first.open();
    expect(await Promise.all([one, two, three])).toEqual([1, 2, 3]);
    expect(order).toEqual(['one starts', 'one ends', 'two', 'three']);
  });

  it('gives the turn on when a write fails, and passes the failure to its caller', async () => {
    const queue = new WriteQueue();

    await expect(queue.run(null, () => Promise.reject(new Error('SQLITE_FULL')))).rejects.toThrow('SQLITE_FULL');
    expect(await queue.run(null, async () => 'next')).toBe('next');
  });

  it('hands the work the scope it holds the turn as, inside the scope it came from', async () => {
    const queue = new WriteQueue();
    const outer: WriteScope = { parent: null };

    const scope = await queue.run(outer, async (held) => held);

    expect(scope.parent).toBe(outer);
  });

  it('refuses at once a write from inside the transaction holding the turn, or from one opened inside it', async () => {
    const queue = new WriteQueue();
    const done = gate();
    let holder!: WriteScope;
    const transaction = queue.run(null, async (scope) => {
      holder = scope;
      await done.opened;
    });
    await settle();

    await expect(queue.run(holder, async () => 'never')).rejects.toBeInstanceOf(WriteDeadlockError);
    await expect(queue.run({ parent: holder }, async () => 'never')).rejects.toThrow('Make the write through the transaction (`tx`), or after it.');

    done.open();
    await transaction;
  });

  it('lets a write from a transaction that has ended wait its turn like any other', async () => {
    const queue = new WriteQueue();
    const ended = await queue.run(null, async (scope) => scope);
    const other = gate();
    const holding = queue.run(null, () => other.opened);
    await settle();

    let wrote = false;
    const late = queue.run(ended, async () => {
      wrote = true;
    });
    await settle();
    expect(wrote).toBe(false);

    other.open();
    await Promise.all([holding, late]);
    expect(wrote).toBe(true);
  });
});

describe('what counts as a read', () => {
  it('is a SELECT or a PRAGMA, in any case, after any white space', () => {
    for (const sql of ['select 1', 'SELECT * from jobs', '\n  select "id" from "jobs"', 'PRAGMA busy_timeout', 'pragma foreign_keys']) {
      expect(isReadOnly(sql), sql).toBe(true);
    }
  });

  it('is nothing else, a common table expression and a backup included', () => {
    for (const sql of ['insert into jobs values (1)', '\n        insert into audit_log select 1', 'update jobs set x = 1', 'delete from jobs', 'with gone as (select 1) delete from jobs', 'VACUUM INTO ?', 'create table t (x)', 'selected', '']) {
      expect(isReadOnly(sql), sql).toBe(false);
    }
  });
});

/** A stand-in for the libsql client: what it was asked, in order, and a private field like the real one's. */
class FakeClient {
  readonly #calls: string[] = [];
  readonly protocol = 'file';
  /** While set, every call waits for it before it finishes. */
  hold: Promise<void> | null = null;

  get calls(): string[] {
    return this.#calls;
  }

  async execute(statement: string | { sql: string }): Promise<string> {
    return this.#record(`execute ${typeof statement === 'string' ? statement : statement.sql}`);
  }

  async batch(statements: (string | { sql: string } | [string, unknown[]])[]): Promise<string> {
    return this.#record(`batch ${statements.length}`);
  }

  async migrate(statements: { sql: string }[]): Promise<string> {
    return this.#record(`migrate ${statements.length}`);
  }

  async executeMultiple(sql: string): Promise<string> {
    return this.#record(`executeMultiple ${sql}`);
  }

  async transaction(): Promise<string> {
    return this.#record('transaction');
  }

  async #record(call: string): Promise<string> {
    this.#calls.push(call);
    await this.hold;
    return call;
  }
}

describe('a client whose writes take turns', () => {
  const setUp = (within: () => WriteScope | null = () => null) => {
    const client = new FakeClient();
    const queue = new WriteQueue();
    return { client, queue, serialised: serialiseWrites(client, queue, within) };
  };

  it('passes every call through to the client, as the client itself, and its other properties as they are', async () => {
    const { client, serialised } = setUp();

    expect(await serialised.execute('insert into jobs values (1)')).toBe('execute insert into jobs values (1)');
    expect(await serialised.execute({ sql: 'select 1' })).toBe('execute select 1');
    expect(await serialised.batch(['select 1', ['insert into jobs values (?)', [1]]])).toBe('batch 2');
    expect(await serialised.migrate([{ sql: 'create table t (x)' }])).toBe('migrate 1');
    expect(await serialised.executeMultiple('select 1; select 2')).toBe('executeMultiple select 1; select 2');
    expect(await serialised.transaction()).toBe('transaction');
    expect(serialised.protocol).toBe('file');
    expect(serialised.calls).toBe(client.calls);
  });

  it('makes a write wait while another holds the turn, and lets a read through at once', async () => {
    const { client, queue, serialised } = setUp();
    const transaction = gate();
    const holding = queue.run(null, () => transaction.opened);
    await settle();

    const writes = [
      serialised.execute('insert into jobs values (1)'),
      serialised.execute({ sql: 'update jobs set x = 1' }),
      serialised.batch(['select 1', 'delete from jobs']),
      serialised.migrate([{ sql: 'select 1' }]),
      serialised.executeMultiple('select 1'),
    ];
    const reads = [serialised.execute('select 1'), serialised.execute({ sql: 'PRAGMA busy_timeout' }), serialised.batch(['select 1', ['select ?', [2]]])];
    await settle();
    expect(client.calls).toEqual(['execute select 1', 'execute PRAGMA busy_timeout', 'batch 2']);
    await Promise.all(reads);

    transaction.open();
    await Promise.all([holding, ...writes]);
    expect(client.calls.slice(3)).toEqual(['execute insert into jobs values (1)', 'execute update jobs set x = 1', 'batch 2', 'migrate 1', 'executeMultiple select 1']);
  });

  it('does not queue the client’s own transaction, whose turn its caller takes', async () => {
    const { client, queue, serialised } = setUp();
    const held = gate();
    const holding = queue.run(null, () => held.opened);
    await settle();

    await serialised.transaction();
    expect(client.calls).toEqual(['transaction']);

    held.open();
    await holding;
  });

  it('holds the turn until a write finishes, not only until it starts', async () => {
    const { client, serialised } = setUp();
    const slow = gate();
    client.hold = slow.opened;

    const first = serialised.execute('insert into jobs values (1)');
    const second = serialised.execute('insert into jobs values (2)');
    await settle();
    expect(client.calls).toEqual(['execute insert into jobs values (1)']);

    slow.open();
    await Promise.all([first, second]);
    expect(client.calls).toEqual(['execute insert into jobs values (1)', 'execute insert into jobs values (2)']);
  });

  it('refuses a write made from inside the transaction that holds the turn', async () => {
    let current: WriteScope | null = null;
    const { client, queue, serialised } = setUp(() => current);
    const done = gate();
    const transaction = queue.run(null, async (scope) => {
      current = scope;
      await done.opened;
    });
    await settle();

    await expect(serialised.execute('insert into jobs values (1)')).rejects.toBeInstanceOf(WriteDeadlockError);
    expect(await serialised.execute('select 1')).toBe('execute select 1');
    expect(client.calls).toEqual(['execute select 1']);

    done.open();
    await transaction;
  });
});
