// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * A list of tasks kept in memory: each has a number, a title, and whether it is done.
 */
export class TaskList {
  #tasks = [];
  #next = 1;

  /** Adds a task and returns its number. A title of only spaces is refused. */
  add(title) {
    const trimmed = String(title).trim();
    if (trimmed.length === 0) {
      throw new Error('A task needs a title.');
    }
    const task = { id: this.#next, title: trimmed, done: false };
    this.#next += 1;
    this.#tasks.push(task);
    return task.id;
  }

  /** Marks a task done. Returns false when there is no task with that number. */
  complete(id) {
    const task = this.#tasks.find((each) => each.id === id);
    if (!task) {
      return false;
    }
    task.done = true;
    return true;
  }

  /** Every task, in the order they were added, as copies. */
  list() {
    return this.#tasks.map((task) => ({ ...task }));
  }
}
