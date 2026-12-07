// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TaskList } from './tasks.js';

test('adds tasks with numbers from one, in order', () => {
  const tasks = new TaskList();
  assert.equal(tasks.add('Write the notes'), 1);
  assert.equal(tasks.add('  Send them  '), 2);
  assert.deepEqual(tasks.list(), [
    { id: 1, title: 'Write the notes', done: false },
    { id: 2, title: 'Send them', done: false },
  ]);
});

test('refuses a task without a title', () => {
  assert.throws(() => new TaskList().add('   '), /needs a title/);
});

test('completes a task by its number, and says when there is none', () => {
  const tasks = new TaskList();
  const id = tasks.add('Write the notes');
  assert.equal(tasks.complete(id), true);
  assert.equal(tasks.complete(99), false);
  assert.equal(tasks.list()[0].done, true);
});
