// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { applyOverrides, buildCommandsOf, buildOutputsOf, buildsOutput, cachePathLine, cacheSizeText, zoneInEffect, type ProjectSettingsView, type RepoGuidance, type RepoSettingsView, type SettingsView, type WarmCacheView, type WarmUp, type WarmUpLines, type WarmUpRunView } from '@sigil-factory/shared';
import { useState, type FormEvent, type ReactNode } from 'react';
import { ago, plural, when } from '../format.js';
import { useResource } from '../resource.js';
import { findSections, findSettings, inForce, marked, ownItems, rowStates, sectionCounts, SET_HERE, warningsAt, type Levels, type OwnItem, type RowState } from '../settings-sections.js';
import { HOLDOUT_WITHOUT_FOLDER, inheritedGuidance, levelHref, levelName, MISSING_REPO, NO_VERIFICATION_WARNING, publishesUnchecked, SECTIONS, selectLevel, type Level, type Section, type Selection } from '../settings-levels.js';
import { ActionScope, AdminTabs, ErrorNote, Titled, useAction, type Sender } from '../ui.js';
import { Branding } from './Branding.js';
import { ScopeChannels } from './Channel.js';
import { GuidanceEditor, GuidanceFromAbove } from './Guidance.js';
import { LevelPicker } from './LevelPicker.js';
import { Notifications, WHERE_SENT } from './Notifications.js';
import { OVERRIDES_PATH, SettingsSection, type SectionLevel } from './Overrides.js';
import { Retention } from './Retention.js';
import { SectionList } from './SectionList.js';
import { ProjectsOverview, ReposOverview } from './SettingsOverview.js';
import { TimeZone } from './TimeZone.js';

const GUIDANCE_PATH = '/api/settings/guidance';
const PROJECTS_PATH = '/api/settings/projects';
const REPOS_PATH = '/api/settings/repos';
const REMOVE_REPO_PATH = '/api/settings/repos/remove';
const REMOVE_CACHES_PATH = '/api/warm-caches/remove';

/** Every change answers with the settings as they now stand, which go to `took`. */
type Took = (view: SettingsView) => void;

/**
 * General settings, in three columns: a picker of levels (the whole factory, each project,
 * each repo), the sections of the chosen level, and the chosen section. `route` is the part
 * of the address after `#`, which says which level and section are chosen, and which row is
 * open; see `settings-levels.ts`. Above the columns, a search of the chosen level's settings
 * takes the place of the section while it holds text. Each card sends its own changes and
 * shows its own refusals.
 */
export function Settings({ route = '/settings' }: { route?: string }) {
  const { data, error, setData } = useResource<SettingsView>('/api/settings', 0);
  // A search belongs to the address it was typed at: choosing a level, a section or a result gives the section back.
  const [search, setSearch] = useState({ route, query: '' });
  const query = search.route === route ? search.query : '';
  const setQuery = (text: string) => setSearch({ route, query: text });

  if (!data) {
    return (
      <main className="wrap">
        <h1>General settings</h1>
        {error ? <ErrorNote error={error} /> : <p className="muted">Loading.</p>}
      </main>
    );
  }

  const selection = selectLevel(route, data.projects);
  const { level, project, repo, section, row, notFound } = selection;
  // The zone a daily cap's day is in, at every level.
  const timeZone = zoneInEffect(data.timeZone);
  const levels: Levels = { view: data, project, repo };
  const rows = rowStates(levels, timeZone);
  const items = ownItems(levels, timeZone);
  // Each section is its own, so a draft typed at one level or in one section is not carried to the next.
  const key = levelHref(level, section, row ?? undefined);

  return (
    <main className="wrap">
      <AdminTabs current="settings" />
      <Titled as="h1" title="General settings" about="Which projects and repos the factory works on, who may start jobs, and what a job may spend. Choose a level (the whole factory, a project or a repo), then one of its sections, or find a setting by its name." />
      <ErrorNote error={error} />
      <div className="search" role="search">
        <input type="search" aria-label="Find a setting" placeholder="Find a setting: cost, model, sandbox, reviewer…" value={query} onChange={(event) => setQuery(event.target.value)} />
        {query !== '' && (
          <button type="button" className="btn" aria-label="Clear the search" onClick={() => setQuery('')}>
            Clear
          </button>
        )}
      </div>
      <div className="levels">
        <LevelPicker projects={data.projects} selected={level} />
        <SectionList level={level} current={section} counts={sectionCounts(items)} />
        <div className="pane">
          {notFound && (
            <p className="card muted" role="status">
              {notFound}
            </p>
          )}
          {query.trim() !== '' ? (
            <SearchResults level={level} rows={rows} query={query} went={() => setQuery('')} />
          ) : (
            <ActionScope key={key}>
              <SectionPane selection={selection} view={data} levels={levels} rows={rows} items={items} timeZone={timeZone} took={setData} />
            </ActionScope>
          )}
        </div>
      </div>
    </main>
  );
}

/** What each section of settings says under its heading, given whether it is the whole factory's and the level's name and the level above's. */
const ABOUT: Partial<Record<Section, (top: boolean, name: string, above: string) => string>> = {
  access: (top) => (top ? 'Whose tags on a work item start a job. A project or a repo can choose its own people.' : 'Whose tags on a work item start a job here.'),
  models: () => 'The model each stage runs on, from the next job. A different model for review than for implement gives a second opinion.',
  plans: (top) => `How a plan is written and approved, and how the factory opens and follows up its pull requests.${top ? ' A project or a repo can set its own.' : ''}`,
  safety: () => 'What a change may touch, the sandbox the agent works in, and the records kept of a job.',
  capacity: () => 'How much work the factory takes on at once, on the machine it runs on.',
  spending: (top, name, above) =>
    top
      ? 'Estimated at API rates. The daily cap counts every job, except in a project or a repo that sets a cap of its own. A turn limit stops a job of its stage once its agent has taken that many turns.'
      : `A daily cap set here counts only the jobs of ${name}, and replaces the cap from ${above} for them. A turn limit set here applies to the jobs of ${name}.`,
  notifications: () => 'Which events are sent to Slack or Teams, and where they go.',
};

/** The chosen section of the chosen level. */
function SectionPane({ selection, view, levels, rows, items, timeZone, took }: { selection: Selection; view: SettingsView; levels: Levels; rows: RowState[]; items: OwnItem[]; timeZone: string; took: Took }) {
  const { level, project, repo, section, row } = selection;
  switch (section) {
    case 'overview':
      return project ? <LevelOverview level={level} project={project} repo={repo} levels={levels} items={items} timeZone={timeZone} took={took} /> : <FactoryOverview view={view} took={took} />;
    case 'guidance':
      return <GuidanceSection project={project} repo={repo} factoryGuidance={view.guidance} took={took} />;
    case 'repos':
      return <ReposOverview project={project!} />;
    case 'commands':
      return <CommandsCard project={project!} repo={repo!} took={took} />;
    case 'organization':
      return <OrganizationCard view={view} took={took} />;
    case 'time-zone':
      return <TimeZone timeZone={view.timeZone} serverTimeZone={view.serverTimeZone} took={took} />;
    case 'retention':
      return <Retention />;
    case 'branding':
      return <Branding />;
    default: {
      const top = project === null;
      const at: SectionLevel = {
        scope: project === null ? null : { project: project.name, ...(repo ? { repo: repo.name } : {}) },
        name: levelName(level),
        above: repo ? project!.name : top ? '' : 'the factory',
        // The values in force at the level above; the whole factory is the top level, and its own values are both.
        inherited: repo ? applyOverrides(view.factory, project!.overrides) : view.factory,
        overrides: (repo ?? project)?.overrides ?? view.factory,
        defaultModel: view.defaultModel,
        modelSuggestions: view.modelSuggestions,
        timeZone,
        capacity: view.capacity,
        took,
      };
      return (
        <SettingsSection heading={SECTIONS[section]} about={ABOUT[section]?.(top, at.name, at.above)} note={<SectionNote at={at} />} rows={rows.filter((entry) => entry.section === section)} at={at} opened={row}>
          {section === 'notifications' &&
            (at.scope === null ? (
              <Notifications />
            ) : (
              <div role="group" aria-label={WHERE_SENT} className="stack gap-8 separator">
                <h3>{WHERE_SENT}</h3>
                <ScopeChannels scope={at.scope} above={at.above} />
              </div>
            ))}
        </SettingsSection>
      );
    }
  }
}

/** How to read the rows of a section: what "Default" and "Set here" mean, and for a project or a repo what it sets is used instead of what the level above sets. */
function SectionNote({ at }: { at: SectionLevel }) {
  return at.scope === null ? (
    <>Shown as the whole factory has them. "Default" is the factory's built-in value; "{SET_HERE}" is one someone chose.</>
  ) : (
    <>
      What <span className="mono">{at.name}</span> sets here is used instead of {at.above}'s setting{at.scope.repo ? '' : ', for every repo in the project that does not set its own'}. Anything left as "Same as {at.above}" follows {at.above}, including when it
      changes later.
    </>
  );
}

/** The Overview of the whole factory: the organization it works in, and every project at a glance. */
function FactoryOverview({ view, took }: { view: SettingsView; took: Took }) {
  return (
    <>
      <OrganizationCard view={view} took={took} />
      <ProjectsOverview projects={view.projects} />
    </>
  );
}

/** The Organization card: where the factory works, when it last looked, and a refresh. */
function OrganizationCard({ view, took }: { view: SettingsView; took: Took }) {
  const action = useAction();
  const refresh = action.to('/api/settings/refresh');
  return (
    <section className="card stack" aria-label="Organization">
      <div className="row between">
        <div>
          <h2>Organization</h2>
          {view.organizationUrl ? <p className="mono">{view.organizationUrl}</p> : <OrganizationForm send={action.to('/api/settings/organization')} took={took} />}
          <p className="muted">Projects and repos last read from Azure DevOps {ago(view.lastRefreshAt)}.</p>
          {view.refreshNotes.map((note) => (
            <p key={note} role="status" className="warning">
              {note}
            </p>
          ))}
          <p className="muted">
            {view.dashboardUrl ? (
              <>
                Work item comments link to jobs at <span className="mono">{view.dashboardUrl}</span>.
              </>
            ) : (
              'Work item comments carry no link to the job. Set the dashboard URL on the server with the admin command.'
            )}
          </p>
        </div>
        <button type="button" className="btn" {...refresh.gate()} onClick={() => void refresh.post(undefined, took)}>
          Refresh from Azure DevOps
        </button>
      </div>
      <ErrorNote error={action.error} />
    </section>
  );
}

/** A switch. `on` and `off` say in words what each position means, where plain On and Off would be unclear. */
function Switch({ checked, label, disabled, title, onChange, on = 'On', off = 'Off' }: { checked: boolean; label: string; disabled: boolean; /** Why it is disabled, when that is the user's role. */ title?: string; onChange: (checked: boolean) => void; on?: string; off?: string }) {
  return (
    <label className="sw">
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} title={title} aria-label={label} onChange={(event) => onChange(event.target.checked)} />
      <span>{checked ? on : off}</span>
    </label>
  );
}

/**
 * A card that sends changes: its heading, and what it holds, given the card's way to the
 * settings it saves. The card shows its own refusals, under what it holds.
 */
function SettingsCard({ label, heading, about, path, children }: { label: string; heading: string; about?: ReactNode; path: string; children: (send: Sender) => ReactNode }) {
  const action = useAction();
  return (
    <section className="card stack" aria-label={label}>
      <Titled title={heading} about={about} />
      {children(action.to(path))}
      <ErrorNote error={action.error} />
    </section>
  );
}

/** The card at the top of a project's or a repo's Overview: its name, what it is, and the switch that turns it on or off. */
function LevelCard({ label, heading, formerNames, kind, state, path, children }: { label: string; heading: string; /** The names it had before it was renamed in Azure DevOps. */ formerNames: string[]; kind: ReactNode; state: string; path: string; /** The switch. */ children: (send: Sender) => ReactNode }) {
  const action = useAction();
  return (
    <section className="card stack" aria-label={label}>
      <div className="row between">
        <div>
          <h2>{heading}</h2>
          {formerNames.length > 0 && <p className="muted">Formerly {formerNames.join(', ')}</p>}
          <p className="muted">{kind}</p>
          <p className="muted">{state}</p>
        </div>
        {children(action.to(path))}
      </div>
      <ErrorNote error={action.error} />
    </section>
  );
}

/**
 * At the top of the Overview of a repo Azure DevOps no longer lists: since when, and a way to
 * remove it from the factory, asked twice. Removing it goes to its project's Overview, since
 * the repo's own is gone; its job history stays.
 */
function MissingRepoCard({ project, repo, missingSince, took }: { project: string; repo: string; missingSince: number; took: Took }) {
  const action = useAction();
  const remove = action.to(REMOVE_REPO_PATH);
  const [asking, setAsking] = useState(false);
  const removed = (view: SettingsView) => {
    took(view);
    window.location.hash = levelHref({ kind: 'project', project });
  };
  return (
    <section className="card stack" aria-label={`${repo} is not in Azure DevOps`}>
      <h2>{MISSING_REPO}</h2>
      <p role="note" className="warning">
        Azure DevOps no longer lists <span className="mono">{repo}</span>: it was deleted there, or was never there, and the factory cannot work in it. First found missing {ago(missingSince)}.
      </p>
      {asking ? (
        <div role="group" aria-label={`Remove ${repo}`} className="stack gap-8">
          <p>
            Remove <span className="mono">{repo}</span> from the factory, with its commands, guidance, settings and notification channels? Its job history stays. This cannot be undone.
          </p>
          <div className="row">
            <button type="button" className="btn danger" aria-label={`Remove ${repo} for good`} {...remove.gate()} onClick={() => void remove.post({ project, repo }, removed)}>
              Remove
            </button>
            <button type="button" className="btn" aria-label={`Cancel removing ${repo}`} disabled={action.busy} onClick={() => setAsking(false)}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="row">
          <button type="button" className="btn danger" aria-label={`Remove ${repo}`} {...remove.offer()} onClick={() => setAsking(true)}>
            Remove
          </button>
        </div>
      )}
      <ErrorNote error={action.error} />
    </section>
  );
}

/**
 * The Overview of a project or a repo: whether the factory works there, what the level sets
 * for itself, each with a way back to the level above's, what is in force there in short, and
 * what is to be warned of.
 */
function LevelOverview({ level, project, repo, levels, items, timeZone, took }: { level: Level; project: ProjectSettingsView; repo: RepoSettingsView | null; levels: Levels; items: OwnItem[]; timeZone: string; took: Took }) {
  const name = levelName(level);
  const warnings = warningsAt(levels);
  return (
    <>
      {repo?.missingSince != null && <MissingRepoCard project={project.name} repo={repo.name} missingSince={repo.missingSince} took={took} />}
      {repo ? (
        <LevelCard
          label={`Repo ${repo.name} in ${project.name}`}
          heading={repo.name}
          formerNames={repo.formerNames}
          path={REPOS_PATH}
          kind={
            <>
              Repo in <a href={levelHref({ kind: 'project', project: project.name })}>{project.name}</a>
            </>
          }
          state={repo.enabled ? 'The factory may work in this repo.' : 'The factory does not work in this repo.'}
        >
          {(send) => <Switch checked={repo.enabled} {...send.gate()} label={`Allow the factory to work in ${repo.name}`} onChange={(enabled) => void send.post({ project: project.name, repo: repo.name, enabled }, took)} />}
        </LevelCard>
      ) : (
        <LevelCard label={`Project ${project.name}`} heading={project.name} formerNames={project.formerNames} kind="Project" path={PROJECTS_PATH} state={project.enabled ? 'The factory watches this project for tagged work items.' : 'The factory ignores this project.'}>
          {(send) => <Switch checked={project.enabled} {...send.gate()} label={`Watch project ${project.name}`} onChange={(enabled) => void send.post({ project: project.name, enabled }, took)} />}
        </LevelCard>
      )}
      <OwnSettingsCard level={level} name={name} above={repo ? project.name : 'the factory'} kind={repo ? 'repo' : 'project'} items={items} took={took} />
      <div className="ov">
        <section className="card stack" aria-label="In force here">
          <h2>In force here</h2>
          <dl className="kv">
            {inForce(levels, timeZone).map(([term, value, code]) => (
              <div key={term} className="contents">
                <dt>{term}</dt>
                <dd className={code ? 'mono' : undefined}>{value}</dd>
              </div>
            ))}
          </dl>
        </section>
        <section className="card stack" aria-label={`Warnings for ${name}`}>
          <Titled title="Warnings" about="A repo without verification commands, or a stage on a model that is not an exact version, is named here." />
          {warnings.length === 0 ? (
            <p className="muted">None.</p>
          ) : (
            warnings.map((warning) => (
              <p key={warning} role="note" className="warning">
                {warning}
              </p>
            ))
          )}
        </section>
      </div>
    </>
  );
}

/**
 * What a project or a repo sets for itself, one line each: its value, what the level above
 * would give, the section it is in, and Reset, which puts it back to the same as the level
 * above as choosing "Same as …" does. Guidance and commands, which add to the level above's
 * instead of replacing it, are changed in their section.
 */
function OwnSettingsCard({ level, name, above, kind, items, took }: { level: Level; name: string; above: string; kind: 'project' | 'repo'; items: OwnItem[]; took: Took }) {
  const action = useAction();
  const send = action.to(OVERRIDES_PATH);
  const scope = level.kind === 'repo' ? { project: level.project, repo: level.repo } : level.kind === 'project' ? { project: level.project } : {};
  return (
    <section className="card stack" aria-label={`What ${name} sets for itself`}>
      <div>
        <h2>What this {kind} sets for itself</h2>
        <p className="muted">{items.length === 0 ? `Everything is the same as ${above}.` : `Everything else is the same as ${above}, and follows it when it changes.`}</p>
      </div>
      {items.length > 0 && (
        <div className="srows">
          {items.map((item) => (
            <div key={item.id} role="group" aria-label={item.label} className="srow">
              <span className="name">{item.label}</span>
              <span className="val">
                <span className={item.code ? 'mono' : undefined}>{item.value}</span>
                {item.above !== null && (
                  <span className="muted">
                    {' '}
                    ({above}: {item.above})
                  </span>
                )}
              </span>
              <span className="src">
                <a href={levelHref(level, item.section)}>{SECTIONS[item.section]}</a>
              </span>
              <span className="act">
                {item.reset ? (
                  <button type="button" className="btn" aria-label={`Reset: ${item.label}, for ${name}`} {...send.gate()} onClick={() => void send.post<SettingsView>({ ...scope, overrides: item.reset }, took)}>
                    Reset
                  </button>
                ) : (
                  <a className="btn" href={levelHref(level, item.section)} aria-label={`Change: ${item.label}, for ${name}`}>
                    Change
                  </a>
                )}
              </span>
            </div>
          ))}
        </div>
      )}
      <ErrorNote error={action.error} />
    </section>
  );
}

/** The guidance of a level: for the whole factory, what every repository is given; for a project or a repo, what the levels above say and its own. */
function GuidanceSection({ project, repo, factoryGuidance, took }: { project: ProjectSettingsView | null; repo: RepoSettingsView | null; factoryGuidance: RepoGuidance; took: Took }) {
  if (!project) {
    return <FactoryGuidance guidance={factoryGuidance} took={took} />;
  }
  if (!repo) {
    return (
      <SettingsCard label="Guidance for this project" heading="Guidance for this project" path={GUIDANCE_PATH}>
        {(send) => (
          <>
            <GuidanceFromAbove above={inheritedGuidance({ kind: 'project', project: project.name }, factoryGuidance)} />
            <GuidanceEditor guidance={project.guidance} target={`the project ${project.name}`} send={send} where={{ project: project.name }} took={took}>
              Guidance for this project is added to the agent's instructions in every repo of <span className="mono">{project.name}</span>, after the guidance for every repository and before the repo's own. It cannot override the factory's rules. Leave a box empty to say nothing.
            </GuidanceEditor>
          </>
        )}
      </SettingsCard>
    );
  }
  return (
    <SettingsCard label="Guidance for this repo" heading="Guidance for this repo" path={REPOS_PATH}>
      {(send) => (
        <>
          <GuidanceFromAbove above={inheritedGuidance({ kind: 'repo', project: project.name, repo: repo.name }, factoryGuidance, project.guidance)} />
          <GuidanceEditor guidance={repo.guidance} target={repo.name} send={send} where={{ project: project.name, repo: repo.name }} took={took}>
            Guidance is added to the agent's instructions for <span className="mono">{repo.name}</span>: conventions, commands to prefer, places not to touch. It comes after the guidance for every repository and for this project, which apply here too. It adds to the repo's own <span className="mono">CLAUDE.md</span>, and cannot override the factory's rules. Leave a box empty to say nothing.
          </GuidanceEditor>
        </>
      )}
    </SettingsCard>
  );
}

/** The guidance every repo is given. Unlike the other settings here, a project's and a repo's own add to it instead of replacing it. */
function FactoryGuidance({ guidance, took }: { guidance: RepoGuidance; took: Took }) {
  return (
    <SettingsCard label="Guidance for every repository" heading="Guidance for every repository" about="Text the team writes for the agent, such as a definition of ready. A project's and a repo's guidance add to it; they do not replace it." path={GUIDANCE_PATH}>
      {(send) => (
        <GuidanceEditor guidance={guidance} target="every repository" send={send} took={took}>
          Guidance for every repository is added to the agent's instructions in every job, before the project's guidance and the repo's own. It cannot override the factory's rules. Leave a box empty to say nothing.
        </GuidanceEditor>
      )}
    </SettingsCard>
  );
}

/** A repo's setup, verification and holdout commands, and the environment its jobs run with. */
function CommandsCard({ project, repo, took }: { project: ProjectSettingsView; repo: RepoSettingsView; took: Took }) {
  const where = { project: project.name, repo: repo.name };
  return (
    <SettingsCard label="Commands" heading="Commands" path={REPOS_PATH}>
      {(send) => (
        <div className="columns">
          <div role="group" aria-label="Setup commands" className="stack gap-6">
            <h3>Setup commands</h3>
            <CommandList commands={repo.setupCommands} label={`Setup commands for ${repo.name}`} placeholder="npm ci" hint="One command per line. They run in order before the agent changes code." send={send} save={(commands) => send.post({ ...where, setupCommands: commands }, took)} />
          </div>
          <div role="group" aria-label="Verification commands" className="stack gap-6">
            <h3>Verification commands</h3>
            {publishesUnchecked(repo) && (
              <p role="note" className="warning">
                {NO_VERIFICATION_WARNING}
              </p>
            )}
            <CommandList commands={repo.verifyCommands} label={`Verification commands for ${repo.name}`} placeholder={'npm run lint\nnpm test'} hint="One command per line. All must pass before a change is pushed." send={send} save={(commands) => send.post({ ...where, verifyCommands: commands }, took)} />
          </div>
          <div role="group" aria-label="Holdout suite" className="stack gap-6">
            <Titled as="h3" title="Holdout suite" about={HOLDOUT_ABOUT} />
            {repo.holdoutCommands.length > 0 && repo.holdoutFolder === null && (
              <p role="note" className="warning">
                {HOLDOUT_WITHOUT_FOLDER}
              </p>
            )}
            <h4>Commands</h4>
            <CommandList
              commands={repo.holdoutCommands}
              label={`Holdout commands for ${repo.name}`}
              placeholder={'pytest "$SIGIL_HOLDOUT_DIR" --junitxml "$SIGIL_HOLDOUT_REPORT"'}
              hint="One command per line. They run after verification passes, before a change is pushed. None switches the holdout off."
              send={send}
              save={(commands) => send.post({ ...where, holdoutCommands: commands }, took)}
            />
            <h4>Folder</h4>
            <FolderBox
              folder={repo.holdoutFolder}
              label={`Holdout folder for ${repo.name}`}
              placeholder="/srv/holdout/my-repo"
              hint="An absolute path on the factory's machine, outside its data and work folders. Leave it empty for none."
              send={send}
              save={(folder) => send.post({ ...where, holdoutFolder: folder }, took)}
            />
          </div>
          <div role="group" aria-label="Environment" className="stack gap-6">
            <Titled as="h3" title="Environment" about={ENVIRONMENT_ABOUT} />
            <CommandList
              commands={repo.jobEnvironment}
              label={`Environment for ${repo.name}`}
              placeholder={'CARGO_HOME=/opt/rust/cargo\nRUSTUP_HOME=/opt/rust/rustup'}
              hint="One variable per line, as NAME=value. Every job in this repo is given them. Shown here and in the audit log, so never a credential."
              send={send}
              save={(lines) => send.post({ ...where, jobEnvironment: lines }, took)}
            />
          </div>
          <div role="group" aria-label="Warm-up" className="stack gap-6">
            <Titled as="h3" title="Warm-up" about={WARM_UP_ABOUT} />
            <WarmUpEditor warmUp={repo.warmUp} repo={repo.name} send={send} save={(warmUp) => send.post({ ...where, warmUp }, took)} />
            {repo.lastWarmUp && <LastWarmUp run={repo.lastWarmUp} repo={repo.name} />}
            {repo.warmCaches.length > 0 && <WarmCaches project={project.name} repo={repo.name} caches={repo.warmCaches} took={took} />}
          </div>
        </div>
      )}
    </SettingsCard>
  );
}

/** What the holdout suite is, behind its info button. */
const HOLDOUT_ABOUT =
  "Scenario tests kept outside the repo, in a folder on the factory's machine that no agent can read, in any stage: not with its file tools, not with its commands, and not through the setup and verification commands. Once verification passes, the factory runs these commands on the committed change, with the folder's path in SIGIL_HOLDOUT_DIR, before anything is pushed; a command may write a JUnit XML report to SIGIL_HOLDOUT_REPORT. They run with no network, with the checkout read-only, and may write only a fresh HOME and TMPDIR of their own, removed afterwards, so whatever they need must be installed by the setup or verification commands. On a failure nothing is pushed, and the work item and the job say only that the suite failed, its exit code and the failing scenarios the report names. The output is kept on the job's page for operators and administrators. The holdout is off while there are no holdout commands.";

/** What the environment is, behind its info button. */
const ENVIRONMENT_ABOUT =
  "Variables every job in this repo is given: its agent, the commands the agent runs, and the setup, verification and holdout commands. Use them to point a job at a toolchain or a cache installed on the factory's machine, such as CARGO_HOME and RUSTUP_HOME for Rust. Values are taken as written, but for $JOB_HOME (the job's home folder), $WORKSPACE (its checkout) and $CACHE (the repo's warm cache; a variable naming it is left out of a job that has none). PATH may only be added to, as PATH=$PATH:<folders> (on Windows PATH=$PATH;<folders>). The factory refuses a name it sets itself, such as HOME or a proxy, and one that would change what runs outside the sandbox, such as NODE_OPTIONS or a GIT_ variable. Saving them asks for your password again, since Claude Code itself reads them.";

/** What the warm-up is, behind its info button. */
const WARM_UP_ABOUT =
  "A cache the factory fills for this repo and its jobs only read, so that a job need not download and build the same dependencies again. The factory runs the warm-up commands in a clean checkout of the default branch, in the sandbox, with SIGIL_CACHE_DIR the cache's folder, which is all they may write. The cache is keyed by the content of the key files on the default branch, the commands and the probe's output: a new lockfile or toolchain fills a new cache, and none is changed in place. Each cache path is given to jobs to read where it is, or copied into the job's home folder or workspace first, for a tool that writes where it reads (cargo). Optionally, build commands run after the warm-up commands, in the same checkout, and the output folders they leave there (target) are kept in the cache and copied into the workspace of each job that changes code, with their times, so its first build rebuilds only what is newer. A build runs the default branch's build scripts. The environment's values may name $CACHE, $JOB_HOME and $WORKSPACE. A job with no cache for its key starts as it would with none. Saving asks for your password again.";

/** The parts of a warm-up as the editor's boxes hold them, one line each. */
const warmUpText = (warmUp: WarmUp) => ({
  commands: warmUp.commands.join('\n'),
  keyFiles: warmUp.keyFiles.join('\n'),
  probe: warmUp.probe ?? '',
  paths: warmUp.paths.map(cachePathLine).join('\n'),
  build: buildCommandsOf(warmUp).join('\n'),
  outputs: buildOutputsOf(warmUp).join('\n'),
});
const linesOf = (text: string) => text.split('\n').map((line) => line.trim()).filter(Boolean);

/** A repo's warm-up, shown as text until Edit is chosen, and saved whole. */
function WarmUpEditor({ warmUp, repo, send, save }: { warmUp: WarmUp; repo: string; send: Sender; save: (warmUp: WarmUpLines) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const stored = warmUpText(warmUp);
  const [text, setText] = useState(stored);
  // While the warm-up is not being edited, the boxes follow what is stored.
  if (!editing && JSON.stringify(text) !== JSON.stringify(stored)) {
    setText(stored);
  }
  const label = `Warm-up for ${repo}`;

  if (!editing) {
    return (
      <div className="row">
        {warmUp.commands.length === 0 ? (
          <span className="muted">None</span>
        ) : (
          <dl className="stack gap-6">
            <dt>Commands</dt>
            <dd className="mono pre">{stored.commands}</dd>
            <dt>Key files</dt>
            <dd className="mono pre">{stored.keyFiles}</dd>
            <dt>Probe</dt>
            <dd className={warmUp.probe ? 'mono' : 'muted'}>{warmUp.probe ?? 'None'}</dd>
            <dt>Cache paths</dt>
            <dd className="mono pre">{stored.paths}</dd>
            {buildsOutput(warmUp) && (
              <>
                <dt>Build commands</dt>
                <dd className="mono pre">{stored.build}</dd>
                <dt>Build output folders</dt>
                <dd className="mono pre">{stored.outputs}</dd>
              </>
            )}
          </dl>
        )}
        <button type="button" className="btn" aria-label={`Edit: ${label}`} {...send.offer()} onClick={() => setEditing(true)}>
          Edit
        </button>
      </div>
    );
  }
  const box = (key: 'commands' | 'keyFiles' | 'paths' | 'build' | 'outputs', name: string, placeholder: string) => (
    <label className="stack gap-6">
      <span>{name}</span>
      <textarea className="code box commands" rows={Math.max(2, text[key].split('\n').length)} aria-label={`${name} for ${repo}, one per line`} placeholder={placeholder} value={text[key]} {...send.offer()} onChange={(event) => setText({ ...text, [key]: event.target.value })} />
    </label>
  );
  return (
    <div className="stack gap-8">
      {box('commands', 'Warm-up commands', 'cargo fetch --locked')}
      {box('keyFiles', 'Key files', 'Cargo.lock\nrust-toolchain.toml')}
      <label className="stack gap-6">
        <span>Probe</span>
        <input type="text" className="code box" aria-label={`Probe for ${repo}`} placeholder="rustc -V" value={text.probe} {...send.offer()} onChange={(event) => setText({ ...text, probe: event.target.value })} />
      </label>
      {box('paths', 'Cache paths', 'copy cargo to home\nread ms-playwright')}
      {box('build', 'Build commands (optional)', 'cargo build --locked --tests')}
      {box('outputs', 'Build output folders', 'target')}
      <div className="row">
        <button
          type="button"
          className="btn primary"
          aria-label={`Save: ${label}`}
          {...send.gate()}
          onClick={() =>
            void save({ commands: linesOf(text.commands), keyFiles: linesOf(text.keyFiles), probe: text.probe.trim() || null, paths: linesOf(text.paths), build: linesOf(text.build), outputs: linesOf(text.outputs) }).then(
              (saved) => saved && setEditing(false),
            )
          }
        >
          Save
        </button>
        <button type="button" className="btn" aria-label={`Cancel: ${label}`} onClick={() => setEditing(false)}>
          Cancel
        </button>
      </div>
      <span className="muted">One command, key file or cache path per line. Key files are paths from the repo's root; a cache path is "read &lt;path&gt;" or "copy &lt;path&gt; to home" or "to workspace". Build output folders are paths from the repo's root, and need build commands. No commands removes the warm-up.</span>
    </div>
  );
}

/** What each state of a warm-up is called. */
const WARM_UP_STATES: Record<WarmUpRunView['status'], string> = {
  queued: 'Queued: it starts when the factory has room and no job to start',
  running: 'Running',
  succeeded: 'Filled the cache',
  failed: 'Failed: jobs start without a cache for this key',
  cancelled: 'Cancelled',
};

/** The newest run of the repo's warm-up: its state, when, at which key and commit, of which Feature branch if not the default (bug 708), and why it did not succeed. */
function LastWarmUp({ run, repo }: { run: WarmUpRunView; repo: string }) {
  const at = run.finishedAt ?? run.startedAt ?? run.queuedAt;
  return (
    <section aria-label={`Last warm-up of ${repo}`} className="stack gap-6">
      <span>
        Last warm-up: <strong>{WARM_UP_STATES[run.status]}</strong>
        <span className="muted">
          {' '}
          · {when(at)} · key <span className="mono">{run.key}</span> at <span className="mono">{run.commit.slice(0, 8)}</span>
          {run.branch !== null && (
            <>
              {' '}
              of <span className="mono">{run.branch}</span>
            </>
          )}
        </span>
      </span>
      {run.error && <span className="muted anywhere">{run.error}</span>}
      {run.refusedHosts.length > 0 && <span className="muted anywhere">The sandbox refused: {run.refusedHosts.join(', ')}. Add one to "Hosts the agent's commands may reach" if the warm-up needs it.</span>}
      {run.outputTail && (
        <details>
          <summary>What it printed last</summary>
          <pre className="mono pre box">{run.outputTail}</pre>
        </details>
      )}
    </section>
  );
}

/**
 * The repo's warm caches on disk, newest first, the newest of the default branch being the one
 * jobs are given, and a Feature branch's given only to its run's jobs (bug 708); and a way for an
 * operator to remove them all, asked twice, which looks for a fresh warm-up.
 */
function WarmCaches({ project, repo, caches, took }: { project: string; repo: string; caches: WarmCacheView[]; took: Took }) {
  const action = useAction();
  const remove = action.to(REMOVE_CACHES_PATH);
  const [asking, setAsking] = useState(false);
  return (
    <section aria-label={`Warm caches of ${repo}`} className="stack gap-6">
      <h4>Caches</h4>
      <ul className="stack gap-6">
        {caches.map((cache, index) => (
          <li key={cache.key}>
            <span className="mono">{cache.key}</span>
            <span className="muted">
              {' '}
              · {cache.sizeBytes === null ? 'size not measured' : cacheSizeText(cache.sizeBytes)} · filled {when(cache.filledAt)}
              {cache.branch !== null ? (
                <>
                  {' '}
                  · from <span className="mono">{cache.branch}</span>, for its Feature run's jobs
                </>
              ) : index === caches.findIndex((each) => each.branch === null) ? (
                ' · given to new jobs'
              ) : (
                ''
              )}
            </span>
          </li>
        ))}
      </ul>
      {asking ? (
        <div role="group" aria-label={`Remove the warm caches of ${repo}`} className="stack gap-8">
          <p>Remove every warm cache of {repo}? New jobs start without one until a fresh warm-up fills it; a cache a running job uses goes when the job ends.</p>
          <div className="row">
            <button
              type="button"
              className="btn danger"
              aria-label={`Remove the warm caches of ${repo} now`}
              {...remove.gate()}
              onClick={() =>
                void remove.post({ project, repo }, (view: SettingsView) => {
                  setAsking(false);
                  took(view);
                })
              }
            >
              Remove
            </button>
            <button type="button" className="btn" aria-label={`Cancel removing the warm caches of ${repo}`} disabled={action.busy} onClick={() => setAsking(false)}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="row">
          <button type="button" className="btn" aria-label={`Remove the warm caches of ${repo}`} {...remove.offer()} onClick={() => setAsking(true)}>
            Remove the caches
          </button>
        </div>
      )}
      <ErrorNote error={action.error} />
    </section>
  );
}

/** One path, shown as text until Edit is chosen. An empty box clears it. */
function FolderBox({ folder, label, placeholder, hint, send, save }: { folder: string | null; label: string; placeholder: string; hint: string; send: Sender; save: (folder: string | null) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(folder ?? '');
  // While the path is not being edited, the box follows what is stored.
  if (!editing && text !== (folder ?? '')) {
    setText(folder ?? '');
  }

  if (!editing) {
    return (
      <div className="row">
        <span className={folder ? 'mono anywhere' : 'muted'}>{folder ?? 'None'}</span>
        <button type="button" className="btn" aria-label={`Edit: ${label}`} {...send.offer()} onClick={() => setEditing(true)}>
          Edit
        </button>
      </div>
    );
  }
  return (
    <div className="stack gap-8">
      <input type="text" className="code box" aria-label={label} placeholder={placeholder} value={text} {...send.offer()} onChange={(event) => setText(event.target.value)} />
      <div className="row">
        <button type="button" className="btn primary" aria-label={`Save: ${label}`} {...send.gate()} onClick={() => void save(text.trim() || null).then((saved) => saved && setEditing(false))}>
          Save
        </button>
        <button type="button" className="btn" aria-label={`Cancel: ${label}`} onClick={() => setEditing(false)}>
          Cancel
        </button>
      </div>
      <span className="muted">{hint}</span>
    </div>
  );
}

/** A list of shell commands, shown as text until Edit is chosen. */
function CommandList({ commands, label, placeholder, hint, send, save }: { commands: string[]; label: string; placeholder: string; hint: string; send: Sender; save: (commands: string[]) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(commands.join('\n'));
  const stored = commands.join('\n');
  // While the list is not being edited, the box follows what is stored.
  if (!editing && text !== stored) {
    setText(stored);
  }

  if (!editing) {
    return (
      <div className="row">
        <span className={commands.length ? 'mono pre' : 'muted pre'}>{commands.length ? stored : 'None'}</span>
        <button type="button" className="btn" aria-label={`Edit: ${label}`} {...send.offer()} onClick={() => setEditing(true)}>
          Edit
        </button>
      </div>
    );
  }
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  return (
    <div className="stack gap-8">
      <textarea className="code box commands" rows={Math.max(3, text.split('\n').length)} aria-label={`${label}, one per line`} placeholder={placeholder} value={text} {...send.offer()} onChange={(event) => setText(event.target.value)} />
      <div className="row">
        <button type="button" className="btn primary" aria-label={`Save: ${label}`} {...send.gate()} onClick={() => void save(lines).then((saved) => saved && setEditing(false))}>
          Save
        </button>
        <button type="button" className="btn" aria-label={`Cancel: ${label}`} onClick={() => setEditing(false)}>
          Cancel
        </button>
      </div>
      <span className="muted">{hint}</span>
    </div>
  );
}

function OrganizationForm({ send, took }: { send: Sender; took: Took }) {
  const [url, setUrl] = useState('');
  const save = (event: FormEvent) => {
    event.preventDefault();
    void send.post({ url: url.trim() }, took);
  };
  return (
    <form className="row end" style={{ margin: '8px 0' }} onSubmit={save}>
      <label className="field">
        Azure DevOps organization URL
        <input type="url" required placeholder="https://dev.azure.com/my-org" value={url} onChange={(event) => setUrl(event.target.value)} style={{ minWidth: 300 }} />
      </label>
      <button type="submit" className="btn primary" aria-label="Save the organization URL" {...send.gate(!url.trim())}>
        Save
      </button>
    </form>
  );
}

/** Text with each place that holds what was searched for marked. */
function Marked({ text, query }: { text: string; query: string }) {
  return (
    <>
      {marked(text, query).map((part, at) => (part.mark ? <mark key={at}>{part.text}</mark> : part.text))}
    </>
  );
}

/**
 * What a search of the chosen level's settings found: each setting whose name holds the
 * text, with its value and where it comes from, or whose help does; and each section whose
 * name holds it. Each leads to its section, a setting's with its row open; `went` is told,
 * so that the search gives way to the section.
 */
function SearchResults({ level, rows, query, went }: { level: Level; rows: RowState[]; query: string; went: () => void }) {
  const found = findSettings(rows, query);
  const sections = findSections(level.kind, query);
  const wanted = query.trim();
  const at = levelName(level);
  return (
    <section className="card stack" aria-label="Settings found">
      <p className="muted" role="status">
        {found.length === 0 ? `No setting at ${at} matches "${wanted}".` : `${plural(found.length, 'setting')} at ${at} ${found.length === 1 ? 'matches' : 'match'} "${wanted}".`}
      </p>
      {found.length > 0 && (
        <div className="results">
          {found.map(({ row, in: where }) => (
            <div key={row.id} className="result">
              <span>
                <Marked text={row.label} query={wanted} />
              </span>
              {where === 'name' ? (
                <span>
                  <span className={row.code ? 'mono' : undefined}>{row.value}</span> <span className={row.source === SET_HERE ? 'src here' : 'src'}>{row.source}</span>
                </span>
              ) : (
                <span className="muted">
                  help mentions "<mark>{wanted}</mark>"
                </span>
              )}
              <a href={levelHref(level, row.section, row.id)} aria-label={`${row.label}, in ${SECTIONS[row.section]}`} onClick={went}>
                {SECTIONS[row.section]}
              </a>
            </div>
          ))}
        </div>
      )}
      {sections.length > 0 && (
        <p>
          Sections:{' '}
          {sections.map((section, at) => (
            <span key={section}>
              {at > 0 && ', '}
              <a href={levelHref(level, section)} onClick={went}>
                <Marked text={SECTIONS[section]} query={wanted} />
              </a>
            </span>
          ))}
        </p>
      )}
    </section>
  );
}
