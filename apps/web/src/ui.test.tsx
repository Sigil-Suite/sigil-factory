// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { ROLE_REFUSALS } from '@sigil-factory/shared';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deferred, fakeApi, refuse, renderAs, setupUser } from './testing.js';
import { ActionScope, ErrorNote, Info, Titled, useAction, useHeightVariable, useTypingHint } from './ui.js';

/** A bar whose height the page keeps in `--bar-h`. jsdom lays nothing out, so the test says how tall it is. */
function Bar({ shown = true }: { shown?: boolean }) {
  const ref = useHeightVariable('--bar-h');
  return shown ? <header ref={ref}>The bar</header> : null;
}

const variable = () => document.documentElement.style.getPropertyValue('--bar-h');
const heightOf = (pixels: () => number) => vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(pixels);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('useHeightVariable', () => {
  it("puts the element's height in the variable, and takes it away when the element goes", () => {
    heightOf(() => 57);

    const { rerender } = render(<Bar />);
    expect(variable()).toBe('57px');

    rerender(<Bar shown={false} />);
    expect(variable()).toBe('');
  });

  it('measures again when the element changes size, and stops watching when it goes', () => {
    let height = 57;
    heightOf(() => height);
    const watching: { resized: () => void; disconnect: ReturnType<typeof vi.fn> }[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        disconnect = vi.fn();
        constructor(resized: () => void) {
          watching.push({ resized, disconnect: this.disconnect });
        }
        observe() {}
        unobserve() {}
      },
    );

    const { unmount } = render(<Bar />);
    expect(variable()).toBe('57px');

    // The bar wraps onto a second row.
    height = 113;
    watching[0]!.resized();
    expect(variable()).toBe('113px');

    unmount();
    expect(watching[0]!.disconnect).toHaveBeenCalledTimes(1);
    expect(variable()).toBe('');
  });

  it('measures once where the browser cannot watch a size', () => {
    heightOf(() => 57);
    vi.stubGlobal('ResizeObserver', undefined);

    render(<Bar />);

    expect(variable()).toBe('57px');
  });
});

/**
 * A card with two controls: one that pauses the queue (an operator's), one that opens a
 * form to change a setting (an administrator's), and what the card says of its last answer.
 */
function Card({ name, failed }: { name: string; failed?: (message: string) => void }) {
  const action = useAction('The card could not change it.');
  const pause = action.to('/api/queue/pause');
  const setting = action.to('/api/settings/time-zone');
  return (
    <section aria-label={name}>
      <button type="button" {...pause.gate()} onClick={() => void pause.post({ paused: true }, () => action.setError('Paused.'), failed)}>
        Pause from {name}
      </button>
      <button type="button" {...setting.offer()}>
        Open the setting from {name}
      </button>
      <ErrorNote error={action.error} />
    </section>
  );
}

const card = (name: string) => within(screen.getByRole('region', { name }));
const held = (button: HTMLElement) => [(button as HTMLButtonElement).disabled, button.title];

describe('useAction', () => {
  it('gates each control by the role rule for the path it posts to', () => {
    fakeApi();
    renderAs('operator', <Card name="One" />);

    expect(held(card('One').getByRole('button', { name: 'Pause from One' }))).toEqual([false, '']);
    expect(held(card('One').getByRole('button', { name: 'Open the setting from One' }))).toEqual([true, ROLE_REFUSALS.admin]);
  });

  it('sends to that path, holds the controls that send while it is on its way, and hands over the answer', async () => {
    const pending = deferred<unknown>();
    const api = fakeApi({ 'POST /api/queue/pause': () => pending.promise });
    const user = setupUser();
    renderAs('admin', <Card name="One" />);

    await user.click(screen.getByRole('button', { name: 'Pause from One' }));
    expect(api.sent('POST /api/queue/pause')).toEqual([{ method: 'POST', path: '/api/queue/pause', body: { paused: true } }]);
    expect(held(screen.getByRole('button', { name: 'Pause from One' }))).toEqual([true, '']);
    // A control that only opens a form is not held by a request.
    expect(held(screen.getByRole('button', { name: 'Open the setting from One' }))).toEqual([false, '']);

    pending.resolve({ paused: true });
    await waitFor(() => expect(held(screen.getByRole('button', { name: 'Pause from One' }))).toEqual([false, '']));
    expect(screen.getByRole('alert').textContent).toBe('Paused.');
  });

  it('shows a refusal beside the card that sent it, or hands it to the control that asked for it', async () => {
    fakeApi({ 'POST /api/queue/pause': refuse(409, 'The queue is already paused.') });
    const failed = vi.fn();
    const user = setupUser();
    renderAs(
      'admin',
      <>
        <Card name="One" />
        <Card name="Two" failed={failed} />
      </>,
    );

    await user.click(screen.getByRole('button', { name: 'Pause from One' }));
    expect((await card('One').findByRole('alert')).textContent).toBe('The queue is already paused.');
    expect(card('Two').queryByRole('alert')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Pause from Two' }));
    await waitFor(() => expect(failed).toHaveBeenCalledWith('The queue is already paused.'));
    expect(card('Two').queryByRole('alert')).toBeNull();
  });

  it('says the change failed in its own words when the failure has none', async () => {
    fakeApi();
    vi.stubGlobal('fetch', () => Promise.reject('no network'));
    const user = setupUser();
    renderAs('admin', <Card name="One" />);

    await user.click(screen.getByRole('button', { name: 'Pause from One' }));

    expect((await screen.findByRole('alert')).textContent).toBe('The card could not change it.');
  });

  it('holds the controls of every card of a scope while one of them sends, and of no card outside it', async () => {
    const pending = deferred<unknown>();
    fakeApi({ 'POST /api/queue/pause': () => pending.promise });
    const user = setupUser();
    renderAs(
      'admin',
      <>
        <ActionScope>
          <Card name="One" />
          <Card name="Two" />
        </ActionScope>
        <Card name="Three" />
      </>,
    );

    await user.click(screen.getByRole('button', { name: 'Pause from One' }));
    expect(held(screen.getByRole('button', { name: 'Pause from Two' }))).toEqual([true, '']);
    expect(held(screen.getByRole('button', { name: 'Pause from Three' }))).toEqual([false, '']);

    pending.resolve({ paused: true });
    await waitFor(() => expect(held(screen.getByRole('button', { name: 'Pause from Two' }))).toEqual([false, '']));
    // The answer is the card's that sent it.
    expect(card('One').getByRole('alert').textContent).toBe('Paused.');
    expect(card('Two').queryByRole('alert')).toBeNull();
  });
});

describe('Info', () => {
  const TEXT = 'Every message and tool call of a job.';
  /** The button beside a heading, and a box elsewhere on the page to move to. */
  const show = () => {
    render(
      <>
        <Titled title="Transcripts" about={TEXT} />
        <input aria-label="Elsewhere" />
      </>,
    );
    return { user: setupUser(), info: screen.getByRole('button', { name: 'About: Transcripts' }) };
  };
  /** Whether the popover is shown, and the button described by it and marked expanded. */
  const open = (info: HTMLElement) => {
    const tip = screen.queryByRole('tooltip');
    if (tip === null) {
      expect(info.getAttribute('aria-describedby')).toBeNull();
      expect(info.getAttribute('aria-expanded')).toBe('false');
      return false;
    }
    expect(tip.textContent).toBe(TEXT);
    expect(info.getAttribute('aria-describedby')).toBe(tip.id);
    expect(info.getAttribute('aria-expanded')).toBe('true');
    return true;
  };

  it('keeps the explanation hidden beside the heading until the button is used', () => {
    const { info } = show();

    expect(screen.getByRole('heading', { name: 'Transcripts' })).toBeTruthy();
    expect(screen.queryByText(TEXT)).toBeNull();
    expect(open(info)).toBe(false);
  });

  it('shows it while the pointer is over the button', async () => {
    const { user, info } = show();

    await user.hover(info);
    expect(open(info)).toBe(true);
    expect(screen.getByRole('button', { description: TEXT }).getAttribute('aria-label')).toBe('About: Transcripts');
    await user.unhover(info);
    expect(open(info)).toBe(false);
  });

  it('shows it while the button has the focus from the keyboard, and closes on Escape', async () => {
    const { user, info } = show();

    await user.tab();
    expect(document.activeElement).toBe(info);
    expect(open(info)).toBe(true);
    await user.keyboard('{Escape}');
    expect(open(info)).toBe(false);
    await user.tab();
    expect(open(info)).toBe(false);
  });

  it('stays open after a click, until a second click, Escape or a click elsewhere', async () => {
    const { user, info } = show();

    await user.click(info);
    await user.unhover(info);
    expect(open(info)).toBe(true);
    await user.click(info);
    expect(open(info)).toBe(false);

    await user.click(info);
    await user.keyboard('{Escape}');
    expect(open(info)).toBe(false);

    await user.click(info);
    await user.click(screen.getByLabelText('Elsewhere'));
    expect(open(info)).toBe(false);
  });

  it('stays open when the popover itself is pressed', async () => {
    const { user, info } = show();

    await user.click(info);
    await user.click(screen.getByRole('tooltip'));
    expect(open(info)).toBe(true);
  });

  it('is moved left to stay inside the window when it would run past its right edge', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.getAttribute('role') === 'tooltip' ? ({ left: 900, right: 1300 } as DOMRect) : ({ left: 0, right: 0 } as DOMRect);
    });
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1024);
    const { user, info } = show();

    await user.click(info);
    expect(screen.getByRole('tooltip').style.transform).toBe('translateX(-284px)');
  });

  it('is a heading alone where there is nothing to explain', () => {
    render(<Titled as="h3" title="Applying the policy" />);

    expect(screen.getByRole('heading', { name: 'Applying the policy', level: 3 })).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('can stand beside anything, named by what it explains', async () => {
    render(<Info about="Guidance for Sigil Docs">What the level is.</Info>);

    await setupUser().click(screen.getByRole('button', { name: 'About: Guidance for Sigil Docs' }));
    expect(screen.getByRole('tooltip').textContent).toBe('What the level is.');
  });
});

describe('useTypingHint', () => {
  function Box({ stored }: { stored: string }) {
    const [text, setText] = useState(stored);
    const hint = useTypingHint(text !== stored);
    return (
      <>
        <input aria-label="Days" value={text} onChange={(event) => setText(event.target.value)} {...hint.box} />
        <input aria-label="Other" />
        {hint.shown && <span>At least 7 days.</span>}
      </>
    );
  }

  it('shows a hint while the box has the focus or holds text that is not saved', async () => {
    render(<Box stored="30" />);
    const user = setupUser();

    expect(screen.queryByText('At least 7 days.')).toBeNull();
    await user.click(screen.getByLabelText('Days'));
    expect(screen.getByText('At least 7 days.')).toBeTruthy();
    await user.click(screen.getByLabelText('Other'));
    expect(screen.queryByText('At least 7 days.')).toBeNull();
    await user.type(screen.getByLabelText('Days'), '0');
    await user.click(screen.getByLabelText('Other'));
    expect(screen.getByText('At least 7 days.')).toBeTruthy();
  });
});
