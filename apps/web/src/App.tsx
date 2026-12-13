// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { FactoryVersionView, Overview, SessionView } from '@sigil-factory/shared';
import { useEffect, useState, type ReactNode } from 'react';
import { api, setSignedOutHandler } from './api.js';
import { BrandingProvider, useBranding } from './branding.js';
import { ago, versionLine } from './format.js';
import { useResource } from './resource.js';
import { PLACES, placeFor, screenFor, type ScreenKey } from './routes.js';
import { Analytics } from './screens/Analytics.js';
import { Audit } from './screens/Audit.js';
import { Credentials } from './screens/Credentials.js';
import { DrainBanner } from './screens/Drain.js';
import { FeatureRun } from './screens/FeatureRun.js';
import { JobDetail } from './screens/JobDetail.js';
import { Jobs } from './screens/Jobs.js';
import { PasswordPrompt } from './screens/PasswordPrompt.js';
import { Queue } from './screens/Queue.js';
import { Settings } from './screens/Settings.js';
import { Setup } from './screens/Setup.js';
import { SignIn } from './screens/SignIn.js';
import { WorkItemPipeline, WorkItems } from './screens/WorkItems.js';
import { Users } from './screens/Users.js';
import { ValidationRun, ValidationRuns } from './screens/ValidationRuns.js';
import { BrandLink, Pill, ROLE_LABELS, RoleContext, shownTheme, ShownThemeContext, ThemeToggle, useHashRoute, useHeightVariable, useSystemDark, useTheme, type ThemeMode } from './ui.js';
import './sf.css';

/** What each screen of the route table in `routes.ts` is, given the parts of the address it reads and the whole address. */
const SCREENS: Record<ScreenKey, (params: string[], route: string) => ReactNode> = {
  job: ([id]) => <JobDetail id={id!} />,
  'feature-run': ([project, id]) => <FeatureRun project={project!} featureId={Number(id)} />,
  'work-item': ([project, id]) => <WorkItemPipeline project={project!} id={Number(id)} />,
  'work-items': () => <WorkItems />,
  analytics: () => <Analytics />,
  queue: () => <Queue />,
  'validation-run': ([id]) => <ValidationRun id={id!} />,
  validation: () => <ValidationRuns />,
  audit: () => <Audit />,
  users: () => <Users />,
  credentials: () => <Credentials />,
  settings: (_, route) => <Settings route={route} />,
  jobs: (_, route) => <Jobs route={route} />,
};

/** The dashboard, inside the deployment's branding: its name, logos and accent colour. */
export function App() {
  return (
    <BrandingProvider>
      <Themed />
    </BrandingProvider>
  );
}

/** Each person's choice of light or dark, and the theme it makes the page show, which picks the logo. */
function Themed() {
  const [mode, setMode] = useTheme();
  const systemDark = useSystemDark();
  return (
    <ShownThemeContext.Provider value={shownTheme(mode, systemDark)}>
      <Dashboard mode={mode} setMode={setMode} />
    </ShownThemeContext.Provider>
  );
}

function Dashboard({ mode, setMode }: { mode: ThemeMode; setMode: (mode: ThemeMode) => void }) {
  const branding = useBranding();
  const [session, setSession] = useState<SessionView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const route = useHashRoute();
  // The top bar stays in view; what sits under it reads the bar's height from this variable.
  const topBar = useHeightVariable('--top-h');
  const themeClass = mode === 'system' ? 'sf' : `sf ${mode}`;

  useEffect(() => {
    setSignedOutHandler(() => setSession((current) => (current ? { ...current, username: null } : current)));
    api
      .get<SessionView>('/api/auth/session')
      .then(setSession)
      .catch((cause: unknown) => setLoadError(cause instanceof Error ? cause.message : 'The factory server cannot be reached.'));
  }, []);

  if (loadError) {
    return (
      <div className={themeClass}>
        <main className="wrap">
          <p role="alert" className="card">
            The factory server cannot be reached: {loadError}
          </p>
        </main>
      </div>
    );
  }
  // The branding is waited for too, so that no page shows one name and then another.
  if (!session || !branding.ready) {
    return <div className={themeClass} aria-busy="true" />;
  }
  if (!session.username && session.setupNeeded && session.available) {
    return <Setup themeClass={themeClass} mode={mode} onMode={setMode} onDone={() => setSession({ ...session, setupNeeded: false })} />;
  }
  if (!session.username) {
    return <SignIn themeClass={themeClass} mode={mode} onMode={setMode} available={session.available} onSignedIn={() => void api.get<SessionView>('/api/auth/session').then(setSession)} />;
  }

  // Signing out is open to every role, so it is not gated: whoever is signed in may end their own session.
  const signOut = () => {
    void api.post('/api/auth/sign-out').finally(() => setSession({ ...session, username: null }));
  };
  const role = session.role ?? 'viewer';
  const place = placeFor(route);
  const { screen, params } = screenFor(route, role);

  return (
    <RoleContext.Provider value={role}>
      <div className={themeClass}>
        <header className="top" ref={topBar}>
          <BrandLink />
          <nav className="nav" aria-label="Main">
            {PLACES.map((item) => (
              <a key={item.href} href={item.href} className={item.label === place ? 'on' : ''} aria-current={item.label === place ? 'page' : undefined}>
                {item.label}
              </a>
            ))}
          </nav>
          <FactoryStatus />
          <ThemeToggle mode={mode} onChange={setMode} />
          <span className="who" title={`Signed in as ${session.username}, ${ROLE_LABELS[role].toLowerCase()}`}>
            <span className="mono">{session.username}</span>
            <span className="muted">{ROLE_LABELS[role]}</span>
          </span>
          <button type="button" className="btn" onClick={signOut}>
            Sign out
          </button>
        </header>
        <FactoryVersion />
        <DrainBanner />
        <PasswordPrompt />
        {SCREENS[screen](params, route)}
      </div>
    </RoleContext.Provider>
  );
}

/** Under the main navigation of every screen: which release of the factory is running, and the commit it was built from. Shown once signed in, to every role. */
function FactoryVersion() {
  const { data } = useResource<FactoryVersionView>('/api/version', 3_600_000);
  const line = data ? versionLine(data) : null;
  return line ? <p className="version muted">{line}</p> : null;
}

/** The pill in the top bar: whether the factory is looking for work. */
function FactoryStatus() {
  const { data } = useResource<Overview>('/api/overview', 10_000);
  if (!data) {
    return null;
  }
  if (!data.factory.running) {
    return (
      <span title={data.factory.reason ?? undefined}>
        <Pill tone="wait">Factory not running</Pill>
      </span>
    );
  }
  if (data.drain) {
    return (
      <a href="#/queue" title="No queued job starts before the stop. See the Queue and health screen.">
        <Pill tone="wait">Draining</Pill>
      </a>
    );
  }
  if (data.paused) {
    return (
      <a href="#/queue" title="New jobs are held. Resume the queue on the Queue and health screen.">
        <Pill tone="wait">Queue paused</Pill>
      </a>
    );
  }
  return (
    <span title={`Last checked Azure DevOps ${ago(data.lastPollAt)}`}>
      <Pill tone="ok">Poller running</Pill>
    </span>
  );
}
