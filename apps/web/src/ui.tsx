// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { brandName, localTimeZone, logoFor, referenceRunHref, roleRefusal, sameTimeZone, type UserRole } from '@sigil-factory/shared';
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ElementType, type ReactNode } from 'react';
import { api } from './api.js';
import { useBranding } from './branding.js';
import type { Theme } from './colours.js';

/** The product mark, as drawn in the design. */
export function Logo() {
  return (
    <svg viewBox="0 0 64 64" width="30" height="30" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="4" y="4" width="56" height="56" rx="14" style={{ fill: 'var(--accent)' }} />
      <path d="M12 50V28L25 19V28L38 19V28L52 19V50Z" style={{ fill: 'var(--on-accent)', stroke: 'var(--on-accent)' }} strokeWidth="2" />
      <rect x="14" y="11" width="6" height="18" rx="1" style={{ fill: 'var(--on-accent)' }} />
      <path d="M36.5 31h-6a4 4 0 0 0 0 8h2a4 4 0 0 1 0 8h-6" style={{ stroke: 'var(--accent)' }} strokeWidth="3.5" />
    </svg>
  );
}

/**
 * A logo and a name side by side. Null for either is the Sigil Factory default: the
 * built-in mark, and the name in its two weights. A deployment's own name is plain text.
 */
export function BrandMark({ name, logo }: { name: string | null; logo: string | null }) {
  return (
    <>
      {logo ? <img src={logo} alt={`${brandName(name)} logo`} width="30" height="30" /> : <Logo />}
      {name === null ? (
        <span>
          Sigil <span className="prod">Factory</span>
        </span>
      ) : (
        <span>{name}</span>
      )}
    </>
  );
}

/**
 * The deployment's logo and name, as the header and the sign-in and first-run pages show
 * them: in the dark theme the logo for dark mode where there is one.
 */
export function Brand() {
  const { branding } = useBranding();
  const theme = useShownTheme();
  return <BrandMark name={branding.name} logo={logoFor(branding, theme)} />;
}

/** The header's link home. It is named by the deployment's name alone; the logo beside the name adds nothing to say. */
export function BrandLink() {
  const { branding } = useBranding();
  return (
    <a className="brand" href="#/" aria-label={brandName(branding.name)}>
      <Brand />
    </a>
  );
}

export type Tone = '' | 'run' | 'ok' | 'bad' | 'wait';

export function Pill({ tone = '', children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={`pill ${tone}`.trim()}>
      <i />
      {children}
    </span>
  );
}

/**
 * The label of a job, or a work item, of the reference suite, which links to its run on the
 * Validation screen. Nothing for real work.
 */
export function ReferenceSuitePill({ runId }: { runId: string | null }) {
  // The space before it parts it from text in a cell; in a row of labels it takes no room.
  return runId ? (
    <>
      {' '}
      <a href={referenceRunHref(runId)} className="pill-link" aria-label={`Reference suite, run ${runId}`} title={`Part of run ${runId} of the reference suite`}>
        <Pill>Reference suite</Pill>
      </a>
    </>
  ) : null;
}

export function ErrorNote({ error }: { error: string | null }) {
  return error ? (
    <p role="alert" className="card refusal">
      {error}
    </p>
  ) : null;
}

export const ROLE_LABELS: Record<UserRole, string> = { viewer: 'Viewer', operator: 'Operator', admin: 'Administrator' };

/** What the signed-in user may do, for screens that show or hide controls by it. */
export const RoleContext = createContext<UserRole>('viewer');
export const useRole = () => useContext(RoleContext);

/**
 * The time zone of the person looking: their browser's. A screen compares it with the factory's time zone, in which
 * the factory counts its days, and says which zone a day is in where the two differ. Tests give a zone of their own.
 */
export const ViewerTimeZoneContext = createContext<string>(localTimeZone());
export const useViewerTimeZone = () => useContext(ViewerTimeZoneContext);

/**
 * A line that says which zone a day on this screen is in, for someone whose own zone is another: "Days in
 * America/New_York, the factory's time zone." Nothing when the two are the same zone.
 */
export function DayZoneNote({ zone }: { zone: string }) {
  const viewer = useViewerTimeZone();
  return sameTimeZone(zone, viewer) ? null : (
    <p className="muted" role="note">
      Days in {zone}, the factory's time zone.
    </p>
  );
}

/**
 * For a control that sends a change: `gate(path)` gives the props that offer it or hold it
 * back, by the same rule the server applies to the request (`requiredRole` in the shared
 * package). A control the server would refuse is shown disabled, with the server's own
 * reason as its tooltip and description, so nobody learns from a refusal that a button was
 * not for them. `also` is any other reason to disable it, such as a request in flight.
 */
export function useGate(): (path: string, also?: boolean) => { disabled: boolean; title?: string } {
  const role = useRole();
  return (path, also = false) => {
    const refusal = roleRefusal(role, 'POST', path);
    return refusal ? { disabled: true, title: refusal } : { disabled: also };
  };
}

/** The props that offer a control, or hold it back with the reason as its tooltip. */
export type Gated = { disabled: boolean; title?: string };

/** A control's way to the server: the props that offer it by the role rule for its path, and the request to that same path. */
export interface Sender {
  /** For a control that sends: held back by the role rule, while any request of the card is in flight, and when `also`. */
  gate: (also?: boolean) => Gated;
  /** For a control that leads to the change without sending it, such as a box typed into or a button that opens a form: held back by the role rule and when `also`. */
  offer: (also?: boolean) => Gated;
  /**
   * Posts `body` to the path. `done` is given the answer; the promise says whether the
   * change was accepted. A refusal goes to `failed` when it is given, and otherwise is the
   * card's `error`.
   */
  post: <T>(body?: unknown, done?: (answer: T) => void, failed?: (message: string) => void) => Promise<boolean>;
}

/** What a card that sends changes keeps: whether a request is in flight, and the last refusal, which it shows beside its controls. */
export interface Action {
  busy: boolean;
  error: string | null;
  /** Says why something cannot be sent, as a refusal would, or clears it with null. */
  setError: (error: string | null) => void;
  /** The control that sends to `path`: the path it is gated by is the path it posts to. */
  to: (path: string) => Sender;
}

const ScopeContext = createContext<{ busy: boolean; track: (pending: Promise<unknown>) => void } | null>(null);

/**
 * Cards that change one thing between them, such as the settings of one level: while a
 * request of any of them is in flight, every one of them holds its controls, so that one
 * change is made at a time. Each still shows its own refusal. A scope inside another is a
 * scope of its own.
 */
export function ActionScope({ children }: { children: ReactNode }) {
  const [inFlight, setInFlight] = useState(0);
  const track = useCallback((pending: Promise<unknown>) => {
    setInFlight((count) => count + 1);
    void pending.finally(() => setInFlight((count) => count - 1));
  }, []);
  const value = useMemo(() => ({ busy: inFlight > 0, track }), [inFlight, track]);
  return <ScopeContext.Provider value={value}>{children}</ScopeContext.Provider>;
}

/**
 * The busy flag and the refusal of one card, and its controls' way to the server. Each
 * control is made with `to(path)`, which gives both the props that gate it by the shared
 * role rule (`useGate`) and the request it sends, from the one path. Inside an
 * `ActionScope` the card is busy while any card of the scope is. `fallback` is said when a
 * request fails without a message of its own.
 */
export function useAction(fallback = 'The change failed.'): Action {
  const [own, setOwn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scope = useContext(ScopeContext);
  const gate = useGate();
  const busy = own || (scope?.busy ?? false);
  const to = (path: string): Sender => ({
    gate: (also = false) => gate(path, busy || also),
    offer: (also = false) => gate(path, also),
    post: <T,>(body?: unknown, done?: (answer: T) => void, failed?: (message: string) => void) => {
      setOwn(true);
      setError(null);
      const sent = api
        .post<T>(path, body)
        .then((answer) => {
          done?.(answer);
          return true;
        })
        .catch((cause: unknown) => {
          const message = cause instanceof Error ? cause.message : fallback;
          if (failed) {
            failed(message);
          } else {
            setError(message);
          }
          return false;
        })
        .finally(() => setOwn(false));
      scope?.track(sent);
      return sent;
    },
  });
  return { busy, error, setError, to };
}

/** The tabs shared by the three screens that set the factory up. Users is for administrators. */
export function AdminTabs({ current }: { current: 'settings' | 'credentials' | 'users' }) {
  const role = useRole();
  const tabs = [
    { key: 'settings', label: 'General', href: '#/settings' },
    { key: 'credentials', label: 'Credentials', href: '#/credentials' },
    ...(role === 'admin' ? [{ key: 'users', label: 'Users', href: '#/users' }] : []),
  ];
  return (
    <>
      <nav className="nav tabs" aria-label="Setup">
        {tabs.map((tab) => (
          <a key={tab.key} href={tab.href} className={tab.key === current ? 'on' : ''} aria-current={tab.key === current ? 'page' : undefined}>
            {tab.label}
          </a>
        ))}
      </nav>
      {role !== 'admin' && (
        <p className="card muted" role="note">
          You are signed in as {role === 'operator' ? 'an operator' : 'a viewer'}, so you can see what is set here but not change it. Changes need an administrator.
        </p>
      )}
    </>
  );
}

export type ThemeMode = 'system' | 'light' | 'dark';
const THEME_KEY = 'sf-theme';

/** The theme choice, remembered in this browser. System follows the operating system. */
export function useTheme(): [ThemeMode, (mode: ThemeMode) => void] {
  const [mode, setMode] = useState<ThemeMode>(() => {
    try {
      const stored = localStorage.getItem(THEME_KEY);
      return stored === 'light' || stored === 'dark' ? stored : 'system';
    } catch {
      return 'system';
    }
  });
  const choose = useCallback((next: ThemeMode) => {
    setMode(next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // The choice still applies for this visit.
    }
  }, []);
  return [mode, choose];
}

/** Whether the system asks for dark, which System follows; null where the browser cannot say. */
const darkQuery = () => (typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null);

/** Whether the system asks for dark, kept up to date as it changes. False where the browser cannot say. */
export function useSystemDark(): boolean {
  const [dark, setDark] = useState(() => darkQuery()?.matches ?? false);
  useEffect(() => {
    const list = darkQuery();
    if (!list) {
      return;
    }
    const changed = () => setDark(list.matches);
    changed();
    list.addEventListener('change', changed);
    return () => list.removeEventListener('change', changed);
  }, []);
  return dark;
}

/** The theme the page shows: the one chosen, or with System the one the system asks for. The stylesheet decides the same way (`paletteCss` in `colours.ts`). */
export const shownTheme = (mode: ThemeMode, systemDark: boolean): Theme => (mode === 'system' ? (systemDark ? 'dark' : 'light') : mode);

/** The theme the page is showing, for what draws differently in each, such as the logo. Light where nothing says otherwise. */
export const ShownThemeContext = createContext<Theme>('light');
export const useShownTheme = () => useContext(ShownThemeContext);

export function ThemeToggle({ mode, onChange }: { mode: ThemeMode; onChange: (mode: ThemeMode) => void }) {
  return (
    <div className="seg" role="group" aria-label="Theme">
      {(['system', 'light', 'dark'] as const).map((option) => (
        <button key={option} type="button" className={mode === option ? 'on' : ''} aria-pressed={mode === option} onClick={() => onChange(option)}>
          {option[0]!.toUpperCase() + option.slice(1)}
        </button>
      ))}
    </div>
  );
}

/**
 * The text of a box, which becomes `stored` whenever that changes: when a card loads, after
 * a save and after a reset. It changes in the same render as `stored` does, so the box is
 * never shown, or typed into, with an older value in it.
 */
export function useDraft(stored: string): [string, (text: string) => void] {
  const [from, setFrom] = useState(stored);
  const [text, setText] = useState(stored);
  if (from !== stored) {
    setFrom(stored);
    setText(stored);
  }
  return [text, setText];
}

/**
 * Keeps a CSS variable on the page at the height of one element, for as long as the
 * element is there. The top bar stays in view while a page scrolls, and wraps onto more
 * rows in a narrow window, so what sits under it (a panel that also stays in view, the
 * place a jump to a section stops) reads its height from the variable. Give the returned
 * function to the element as its `ref`.
 */
export function useHeightVariable(name: string): (element: HTMLElement | null) => void {
  const [element, setElement] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!element) {
      return;
    }
    const root = document.documentElement;
    const measure = () => root.style.setProperty(name, `${element.offsetHeight}px`);
    measure();
    // Without an observer (an old browser) the height is measured once, which is right until the bar wraps.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(element);
    return () => {
      observer?.disconnect();
      root.style.removeProperty(name);
    };
  }, [element, name]);
  return setElement;
}

/** The part of the address after `#`, kept in step with the browser's back and forward buttons. */
export function useHashRoute(): string {
  const [route, setRoute] = useState(() => window.location.hash.slice(1) || '/');
  useEffect(() => {
    const onChange = () => setRoute(window.location.hash.slice(1) || '/');
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}

/**
 * An explanation kept out of the way: a round "i" button beside what it explains, named
 * "About: <what>", that shows the text in a small popover. Hovering or focusing the button
 * shows it; a click or a tap pins it open, and a second click closes it; Escape or a click
 * elsewhere closes it too. While it is shown the popover is the button's description, so a
 * screen reader reads it with the button. It is kept inside the window's width.
 */
export function Info({ about, children }: { about: string; children: ReactNode }) {
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [shift, setShift] = useState(0);
  const shown = pinned || hovered || focused;
  const id = useId();
  const holder = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const close = useCallback(() => {
    setPinned(false);
    setHovered(false);
    setFocused(false);
  }, []);

  useEffect(() => {
    if (!shown) {
      return;
    }
    const key = (event: KeyboardEvent) => event.key === 'Escape' && close();
    const press = (event: Event) => !holder.current?.contains(event.target as Node) && close();
    document.addEventListener('keydown', key);
    document.addEventListener('pointerdown', press);
    return () => {
      document.removeEventListener('keydown', key);
      document.removeEventListener('pointerdown', press);
    };
  }, [shown, close]);

  // Kept inside the window: a popover that would run past its right edge is moved left, as far as its left edge allows.
  useLayoutEffect(() => {
    const box = tip.current?.getBoundingClientRect();
    if (!shown || !box) {
      setShift(0);
      return;
    }
    // Measured as it opens, before it is moved.
    const over = box.right - (document.documentElement.clientWidth - 8);
    setShift(over > 0 ? Math.min(over, Math.max(0, box.left - 8)) : 0);
  }, [shown]);

  return (
    <span ref={holder} className="info" onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
      <button
        type="button"
        className={shown ? 'q on' : 'q'}
        aria-label={`About: ${about}`}
        aria-expanded={shown}
        aria-describedby={shown ? id : undefined}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onClick={() => (pinned ? close() : setPinned(true))}
      >
        i
      </button>
      {shown && (
        <span ref={tip} id={id} role="tooltip" className="tip" style={shift ? { transform: `translateX(-${shift}px)` } : undefined}>
          {children}
        </span>
      )}
    </span>
  );
}

/** A heading with the explanation of what is under it behind an Info button beside it; with no explanation, the heading alone. */
export function Titled({ as: Heading = 'h2', title, about }: { as?: ElementType; title: string; about?: ReactNode }) {
  return about ? (
    <div className="titled">
      <Heading>{title}</Heading>
      <Info about={title}>{about}</Info>
    </div>
  ) : (
    <Heading>{title}</Heading>
  );
}

/**
 * For a hint needed only while typing, such as the shortest period a box takes: shown while
 * the box has the focus or holds text that is not saved. Give `box` to the box.
 */
export function useTypingHint(unsaved: boolean): { shown: boolean; box: { onFocus: () => void; onBlur: () => void } } {
  const [focused, setFocused] = useState(false);
  return { shown: focused || unsaved, box: { onFocus: () => setFocused(true), onBlur: () => setFocused(false) } };
}
