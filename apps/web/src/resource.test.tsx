// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useDebounced, useResource } from './resource.js';
import { deferred, fakeApi, refuse, setupUser } from './testing.js';

interface Count {
  n: number;
}

/** Shows what one part of a page reads from `path`, and offers its `reload` and `setData`. */
function Reader({ name, path, every = 0 }: { name: string; path: string; every?: number }) {
  const { data, error, reload, setData } = useResource<Count>(path, every);
  return (
    <section aria-label={name}>
      <p role="status">{data ? `n is ${data.n}` : 'nothing yet'}</p>
      {error && <p role="alert">{error}</p>}
      <button type="button" onClick={reload}>
        Reload {name}
      </button>
      <button type="button" onClick={() => setData({ n: 99 })}>
        Change {name}
      </button>
    </section>
  );
}

const shown = (name: string) => within(screen.getByRole('region', { name })).getByRole('status').textContent;

/** Makes the tab hidden or shown, as the browser does when someone switches tabs. */
function tab(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event('visibilitychange'));
}

afterEach(() => {
  vi.useRealTimers();
  tab(false);
});

describe('useResource', () => {
  it('asks once for a path two parts of the page show, and a change one makes is shown by both', async () => {
    const api = fakeApi({ 'GET /api/count': { n: 1 } });
    const user = setupUser();
    render(
      <>
        <Reader name="First" path="/api/count" />
        <Reader name="Second" path="/api/count" />
      </>,
    );

    await waitFor(() => expect([shown('First'), shown('Second')]).toEqual(['n is 1', 'n is 1']));
    expect(api.sent('GET /api/count')).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: 'Change First' }));
    expect([shown('First'), shown('Second')]).toEqual(['n is 99', 'n is 99']);
    expect(api.sent('GET /api/count')).toHaveLength(1);
  });

  it('reads a path again when it is shown again after nothing showed it', async () => {
    const api = fakeApi({ 'GET /api/count': { n: 1 } });
    const { unmount } = render(<Reader name="First" path="/api/count" />);
    await waitFor(() => expect(shown('First')).toBe('n is 1'));
    unmount();

    api.answer('GET /api/count', { n: 2 });
    render(<Reader name="First" path="/api/count" />);

    await waitFor(() => expect(shown('First')).toBe('n is 2'));
    expect(api.sent('GET /api/count')).toHaveLength(2);
  });

  it('polls a path at the shortest interval anything showing it asks for, and stops when nothing asks', async () => {
    vi.useFakeTimers();
    const api = fakeApi({ 'GET /api/count': { n: 1 } });
    const { rerender } = render(
      <>
        <Reader name="First" path="/api/count" every={10_000} />
        <Reader name="Second" path="/api/count" every={5_000} />
      </>,
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(api.sent('GET /api/count')).toHaveLength(1);

    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(api.sent('GET /api/count')).toHaveLength(2);
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(api.sent('GET /api/count')).toHaveLength(3);

    // Only the one that asks every ten seconds is left.
    rerender(<Reader name="First" path="/api/count" every={10_000} />);
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(api.sent('GET /api/count')).toHaveLength(3);
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(api.sent('GET /api/count')).toHaveLength(4);

    // One that asks for no polling does not poll.
    rerender(<Reader name="First" path="/api/count" every={0} />);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(api.sent('GET /api/count')).toHaveLength(4);
  });

  it('does not poll while the tab is hidden, and reads again as soon as it is shown', async () => {
    vi.useFakeTimers();
    const api = fakeApi({ 'GET /api/count': { n: 1 } });
    render(<Reader name="First" path="/api/count" every={5_000} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(api.sent('GET /api/count')).toHaveLength(1);

    act(() => tab(true));
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(api.sent('GET /api/count')).toHaveLength(1);

    api.answer('GET /api/count', { n: 2 });
    act(() => tab(false));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(api.sent('GET /api/count')).toHaveLength(2);
    expect(shown('First')).toBe('n is 2');
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(api.sent('GET /api/count')).toHaveLength(3);
  });

  it('keeps showing what the last path held until the new one answers', async () => {
    const second = deferred<Count>();
    fakeApi({ 'GET /api/first': { n: 1 }, 'GET /api/second': () => second.promise });
    function Switching() {
      const [path, setPath] = useState('/api/first');
      return (
        <>
          <Reader name="Shown" path={path} />
          <button type="button" onClick={() => setPath('/api/second')}>
            Switch
          </button>
        </>
      );
    }
    const user = setupUser();
    render(<Switching />);
    await waitFor(() => expect(shown('Shown')).toBe('n is 1'));

    await user.click(screen.getByRole('button', { name: 'Switch' }));
    expect(shown('Shown')).toBe('n is 1');
    second.resolve({ n: 2 });
    await waitFor(() => expect(shown('Shown')).toBe('n is 2'));
  });

  it('reads again on reload, and an answer to an earlier request that comes later is not shown', async () => {
    const first = deferred<Count>();
    let request = 0;
    const api = fakeApi({ 'GET /api/count': () => (++request === 1 ? first.promise : { n: 2 }) });
    const user = setupUser();
    render(<Reader name="First" path="/api/count" />);

    await user.click(screen.getByRole('button', { name: 'Reload First' }));
    await waitFor(() => expect(shown('First')).toBe('n is 2'));
    first.resolve({ n: 1 });
    await act(() => first.promise);
    expect(shown('First')).toBe('n is 2');
    expect(api.sent('GET /api/count')).toHaveLength(2);
  });

  it('says why a read failed, and keeps what it showed before', async () => {
    const api = fakeApi({ 'GET /api/count': { n: 1 } });
    const user = setupUser();
    render(<Reader name="First" path="/api/count" />);
    await waitFor(() => expect(shown('First')).toBe('n is 1'));

    api.answer('GET /api/count', refuse(500, 'The count could not be read.'));
    await user.click(screen.getByRole('button', { name: 'Reload First' }));

    expect((await screen.findByRole('alert')).textContent).toBe('The count could not be read.');
    expect(shown('First')).toBe('n is 1');
    api.answer('GET /api/count', { n: 3 });
    await user.click(screen.getByRole('button', { name: 'Reload First' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(shown('First')).toBe('n is 3');
  });

  it('says a read failed in plain words when the failure has none', async () => {
    fakeApi();
    vi.stubGlobal('fetch', () => Promise.reject('no network'));
    render(<Reader name="First" path="/api/count" />);

    expect((await screen.findByRole('alert')).textContent).toBe('The request failed.');
  });
});

describe('useDebounced', () => {
  /** What a search box holds, given as it changes key by key, and what is asked for. */
  function Settled({ text }: { text: string }) {
    return <p role="status">{useDebounced(text)}</p>;
  }
  const settled = () => screen.getByRole('status').textContent;

  it('gives the value once it has stayed the same for a moment, so typing asks once', async () => {
    vi.useFakeTimers();
    const { rerender } = render(<Settled text="" />);

    for (const text of ['a', 'ab', 'abc']) {
      rerender(<Settled text={text} />);
      await act(() => vi.advanceTimersByTimeAsync(100));
    }
    expect(settled()).toBe('');
    await act(() => vi.advanceTimersByTimeAsync(199));
    expect(settled()).toBe('');
    rerender(<Settled text="abcd" />);
    await act(() => vi.advanceTimersByTimeAsync(299));
    // The last key started the wait again.
    expect(settled()).toBe('');
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(settled()).toBe('abcd');
  });
});
