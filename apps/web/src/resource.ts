// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { api } from './api.js';

/**
 * What the dashboard has read from the server, kept by path while a screen shows it. Every
 * part of the page that reads one path shares one copy: one request, one answer, and a
 * change one card makes (`setData`) is seen by every other card that reads the same path.
 * A path is polled at the shortest interval anything showing it asks for, and not at all
 * while the browser tab is hidden; it is read again as soon as the tab is shown. A path
 * nothing shows any more is forgotten, so the next screen to show it reads it afresh.
 */

interface Loaded {
  data: unknown;
  error: string | null;
  /** False until the first answer, or refusal, for the path. */
  loaded: boolean;
}

interface Entry {
  state: Loaded;
  listeners: Set<() => void>;
  /** The interval each part of the page showing the path asked for. */
  intervals: Map<object, number>;
  timer: ReturnType<typeof setInterval> | null;
  every: number;
  /** The request in flight, which a second reader shares. */
  loading: Promise<void> | null;
  /** Counts requests, so an answer overtaken by a later request is not shown. */
  requests: number;
}

const NOTHING: Loaded = { data: null, error: null, loaded: false };
const entries = new Map<string, Entry>();

function change(path: string, entry: Entry, state: Loaded): void {
  entry.state = state;
  if (entries.get(path) === entry) {
    entry.listeners.forEach((listener) => listener());
  }
}

/** Reads the path. A reader that does not `force` shares a request already in flight; `force` starts another, whose answer wins. */
function load(path: string, entry: Entry, force = false): Promise<void> {
  if (entry.loading && !force) {
    return entry.loading;
  }
  const request = ++entry.requests;
  const loading = api
    .get(path)
    .then(
      (data): Loaded => ({ data, error: null, loaded: true }),
      (cause: unknown): Loaded => ({ ...entry.state, error: cause instanceof Error ? cause.message : 'The request failed.', loaded: true }),
    )
    .then((state) => {
      if (request === entry.requests) {
        change(path, entry, state);
      }
    })
    .finally(() => {
      if (entry.loading === loading) {
        entry.loading = null;
      }
    });
  entry.loading = loading;
  return loading;
}

/** Restarts the path's timer at the shortest interval asked for; none when nobody asked for one. */
function schedule(path: string, entry: Entry): void {
  const every = Math.min(...[...entry.intervals.values()].filter((interval) => interval > 0));
  if (every === entry.every) {
    return;
  }
  if (entry.timer) {
    clearInterval(entry.timer);
  }
  entry.every = every;
  entry.timer = Number.isFinite(every) ? setInterval(() => !document.hidden && void load(path, entry), every) : null;
}

/** When the tab is shown again, what is polled is read at once rather than at its next turn. */
function onVisible(): void {
  if (!document.hidden) {
    entries.forEach((entry, path) => entry.timer && void load(path, entry));
  }
}

/** Shows the path to `listener` until the returned function is called. The first to show a path reads it; the last to stop forgets it. */
function watch(path: string, listener: () => void): () => void {
  let entry = entries.get(path);
  if (!entry) {
    entry = { state: NOTHING, listeners: new Set(), intervals: new Map(), timer: null, every: Infinity, loading: null, requests: 0 };
    entries.set(path, entry);
  }
  if (entries.size === 1) {
    // Adding the same listener twice adds it once.
    document.addEventListener('visibilitychange', onVisible);
  }
  entry.listeners.add(listener);
  if (!entry.state.loaded) {
    void load(path, entry);
  }
  const watched = entry;
  return () => {
    watched.listeners.delete(listener);
    if (watched.listeners.size === 0) {
      watched.intervals.clear();
      schedule(path, watched);
      entries.delete(path);
      if (entries.size === 0) {
        document.removeEventListener('visibilitychange', onVisible);
      }
    }
  };
}

/** Asks for the path to be polled every `intervalMs` (none for 0) on behalf of `reader`, until the returned function is called. */
function poll(path: string, reader: object, intervalMs: number): () => void {
  const entry = entries.get(path);
  if (!entry) {
    return () => undefined;
  }
  entry.intervals.set(reader, intervalMs);
  schedule(path, entry);
  return () => {
    entry.intervals.delete(reader);
    schedule(path, entry);
  };
}

const snapshotOf = (path: string): Loaded => entries.get(path)?.state ?? NOTHING;

/**
 * Loads a resource and reloads it on an interval (none for 0), so a screen stays current
 * without a refresh. `reload` reads it again at once, for use after an action; `setData`
 * puts an answer that holds the resource as it now stands, such as the answer to a change,
 * in place of it, for every part of the page that shows it.
 *
 * When the path changes, what the old one held stays shown until the new one answers, so
 * a list being filtered does not empty first.
 */
export function useResource<T>(path: string, intervalMs = 5_000): { data: T | null; error: string | null; reload: () => void; setData: (data: T) => void } {
  const subscribe = useCallback((listener: () => void) => watch(path, listener), [path]);
  const current = useSyncExternalStore(subscribe, () => snapshotOf(path));
  // Who is asking for the path to be polled: this part of the page, for as long as it shows it.
  const [reader] = useState(() => ({}));
  // After the subscription above, which made the path's entry.
  useEffect(() => poll(path, reader, intervalMs), [path, reader, intervalMs]);
  const [shown, setShown] = useState<{ data: T | null; error: string | null }>({ data: null, error: null });
  const data = (current.data as T | null) ?? shown.data;
  const error = current.loaded ? current.error : shown.error;
  if (data !== shown.data || error !== shown.error) {
    setShown({ data, error });
  }
  const reload = useCallback(() => {
    const entry = entries.get(path);
    if (entry) {
      void load(path, entry, true);
    }
  }, [path]);
  const setData = useCallback(
    (next: T) => {
      const entry = entries.get(path);
      if (entry) {
        change(path, entry, { ...entry.state, data: next, loaded: true });
      }
    },
    [path],
  );
  return { data, error, reload, setData };
}

/** The value, once it has stayed the same for `ms`: a search box asks the server once the typing stops, not at every key. */
export function useDebounced<T>(value: T, ms = 300): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}
