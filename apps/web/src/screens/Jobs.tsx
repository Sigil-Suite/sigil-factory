// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { JOB_STATUSES, sameTimeZone, STAGES, SUITE_JOBS_PARAM, SUITE_JOBS_SHOWN, type JobList, type Overview, type SettingsView, workItemLabel } from '@sigil-factory/shared';
import { useState } from 'react';
import { duration, jobStatusLabel, jobStatusTone, money, plural, shortId, STAGE_LABELS, STATUS_LABELS, waitingJobsNote, when } from '../format.js';
import { useDebounced, useResource } from '../resource.js';
import { jobsHref, suiteJobsInRoute } from '../routes.js';
import { DayZoneNote, ErrorNote, Pill, ReferenceSuitePill, useRole, useViewerTimeZone } from '../ui.js';
import { FeatureRunLink } from './FeatureRun.js';
import { GettingStarted } from './Setup.js';

const PAGE_SIZE = 25;

/**
 * Every job, newest first, with the day's figures above. The reference suite's jobs are left
 * out of the list and of the figures unless the filter asks for them, which the address keeps
 * (`#/jobs?suite=shown`); the suite's spend today is shown apart.
 */
export function Jobs({ route = '/' }: { route?: string }) {
  const suiteShown = suiteJobsInRoute(route);
  const [status, setStatus] = useState<string>('');
  const [stage, setStage] = useState('');
  const [project, setProject] = useState('');
  const [repo, setRepo] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  // The list is asked for once the typing stops, not at every key.
  const searched = useDebounced(search.trim());

  const query = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(page * PAGE_SIZE) });
  if (status) query.set('status', status);
  if (stage) query.set('stage', stage);
  if (project) query.set('project', project);
  if (repo) query.set('repo', repo);
  if (searched) query.set('q', searched);
  if (suiteShown) query.set(SUITE_JOBS_PARAM, SUITE_JOBS_SHOWN);

  const overview = useResource<Overview>('/api/overview');
  const list = useResource<JobList>(`/api/jobs?${query.toString()}`);
  const settings = useResource<SettingsView>('/api/settings', 0);
  const filter = <T,>(set: (value: T) => void) => (value: T) => {
    set(value);
    setPage(0);
  };

  // The repos to choose from: those of the chosen project, or every repo when none is chosen.
  const projects = settings.data?.projects ?? [];
  const repoNames = [...new Set(projects.filter((entry) => !project || entry.name === project).flatMap((entry) => entry.repos.map((candidate) => candidate.name)))].sort((a, b) => a.localeCompare(b));
  const chooseProject = (value: string) => {
    filter(setProject)(value);
    // A repo that is not in the newly chosen project would match nothing.
    if (value && repo && !projects.find((entry) => entry.name === value)?.repos.some((candidate) => candidate.name === repo)) {
      setRepo('');
    }
  };

  const showSuite = (shown: boolean) => {
    setPage(0);
    window.location.hash = jobsHref(shown);
  };

  const o = overview.data;
  const jobs = list.data?.jobs ?? [];
  const total = list.data?.total ?? 0;
  const first = total === 0 ? 0 : page * PAGE_SIZE + 1;
  // Nothing is known until the first answer arrives, and a refusal is already shown above the list.
  const footer = !list.data ? (list.error ? '' : 'Loading.') : total === 0 ? 'No jobs to show' : `Showing ${first} to ${first + jobs.length - 1} of ${plural(total, 'job')}`;

  return (
    <main className="wrap">
      <div className="row between">
        <div>
          <h1>Jobs</h1>
          <p className="muted">Every agent run the factory has started, newest first.</p>
        </div>
        <span className="muted">Updated every few seconds</span>
      </div>
      <ErrorNote error={overview.error ?? list.error} />
      <GettingStarted />
      <section className="kpis" aria-label="Today">
        {/* A job that waits for its pipeline run takes no worker slot: it is counted under the slots, not in them. */}
        <Kpi label="Running" value={o ? String(Math.max(0, o.running - o.waiting)) : '–'} note={o ? `of ${plural(o.concurrency, 'worker slot')}` : ''} extra={o ? waitingJobsNote(o.waiting) : null} />
        <Kpi label="Queued" value={o ? String(o.queued) : '–'} note={o?.paused ? 'the queue is paused' : 'next starts when a slot frees'} />
        <Kpi label="Succeeded today" value={o ? String(o.succeededToday) : '–'} note="their work items await review" />
        <Kpi label="Failed today" value={o ? String(o.failedToday) : '–'} note="retry from the job, or re-add the tag" />
        <Kpi label="Estimated spend today" value={o ? money(o.spendTodayUsd) : '–'} note="at API rates" extra={o && o.referenceSuiteSpendTodayUsd > 0 ? `Reference suite: ${money(o.referenceSuiteSpendTodayUsd)}` : null} />
      </section>
      {o && <TodayZone zone={o.timeZone} set={o.timeZoneSet} />}
      <section className="card stack">
        <div className="row end">
          <div className="row grow" role="group" aria-label="Filter by status">
            <button type="button" className={status === '' ? 'btn on' : 'btn'} aria-pressed={status === ''} onClick={() => filter(setStatus)('')}>
              All
            </button>
            {JOB_STATUSES.map((value) => (
              <button key={value} type="button" className={status === value ? 'btn on' : 'btn'} aria-pressed={status === value} onClick={() => filter(setStatus)(value)}>
                {STATUS_LABELS[value]}
              </button>
            ))}
          </div>
          <label className="field">
            Stage
            <select value={stage} onChange={(event) => filter(setStage)(event.target.value)}>
              <option value="">All stages</option>
              {STAGES.map((value) => (
                <option key={value} value={value}>
                  {STAGE_LABELS[value]}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Project
            <select value={project} onChange={(event) => chooseProject(event.target.value)}>
              <option value="">All projects</option>
              {projects.map((entry) => (
                <option key={entry.name} value={entry.name}>
                  {entry.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Repo
            <select value={repo} onChange={(event) => filter(setRepo)(event.target.value)}>
              <option value="">{project ? 'All repos in the project' : 'All repos'}</option>
              {repoNames.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Search
            <input type="search" placeholder="Work item ID or title" value={search} onChange={(event) => filter(setSearch)(event.target.value)} />
          </label>
          <label className="sw">
            <input type="checkbox" role="switch" checked={suiteShown} onChange={(event) => showSuite(event.target.checked)} />
            <span>Show reference suite jobs</span>
          </label>
        </div>
        <div className="scroll">
          <table className="t">
            <thead>
              <tr>
                <th scope="col">Job</th>
                <th scope="col">Work item</th>
                <th scope="col">Feature run</th>
                <th scope="col">Project</th>
                <th scope="col">Repo</th>
                <th scope="col">Stage</th>
                <th scope="col">Status</th>
                <th scope="col" className="num">
                  Turns
                </th>
                <th scope="col" className="num">
                  Est. cost
                </th>
                <th scope="col" className="num">
                  Duration
                </th>
                <th scope="col">Started</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((job) => (
                <tr key={job.id}>
                  <td>
                    <a className="mono" href={`#/jobs/${encodeURIComponent(job.id)}`}>
                      {shortId(job.id)}
                    </a>
                  </td>
                  <td>
                    <a href={`#/work-items/${encodeURIComponent(job.project)}/${job.workItemId}`}>
                      {workItemLabel(job.workItemType, job.workItemId)} {job.workItemTitle ?? ''}
                    </a>
                    <ReferenceSuitePill runId={job.referenceRunId} />
                  </td>
                  <td>
                    <FeatureRunLink job={job} />
                  </td>
                  <td>{job.project}</td>
                  <td className="mono">{job.repo}</td>
                  <td>
                    {STAGE_LABELS[job.stage] ?? job.stage}
                    {job.automatic && <span className="muted"> (automatic)</span>}
                  </td>
                  <td>
                    <Pill tone={jobStatusTone(job)}>{job.status === 'queued' && job.notBefore ? 'Waiting to retry' : jobStatusLabel(job)}</Pill>
                  </td>
                  <td className="num">{job.numTurns}</td>
                  <td className="num">{money(job.costUsd)}</td>
                  <td className="num">{duration(job.durationMs)}</td>
                  <td className="muted">{job.startedAt ? when(job.startedAt) : 'Waiting'}</td>
                </tr>
              ))}
              {list.data && jobs.length === 0 && (
                <tr>
                  <td colSpan={11} className="muted">
                    {total === 0 && !status && !stage && !project && !repo && !searched && !suiteShown
                      ? 'No jobs yet. Tag a work item with factory:plan to start one.'
                      : 'No jobs match these filters.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="row between">
          <span className="muted">{footer}</span>
          <div className="row">
            <button type="button" className="btn" disabled={page === 0} onClick={() => setPage(page - 1)}>
              Previous
            </button>
            <button type="button" className="btn" disabled={(page + 1) * PAGE_SIZE >= total} onClick={() => setPage(page + 1)}>
              Next
            </button>
          </div>
        </div>
      </section>
    </main>
  );
}

/**
 * Which zone "today" on the cards is in, for someone whose own zone is another. While the factory's time zone is not
 * set, an administrator is told that today is UTC's and where to change that; everyone else is told the zone.
 */
function TodayZone({ zone, set }: { zone: string; set: boolean }) {
  const viewer = useViewerTimeZone();
  const role = useRole();
  if (set || role !== 'admin' || sameTimeZone(zone, viewer)) {
    return <DayZoneNote zone={zone} />;
  }
  return (
    <p className="muted" role="note">
      Today is counted in UTC, not in your time zone ({viewer}). <a href="#/settings/factory/time-zone">Set the factory's time zone</a>
    </p>
  );
}

function Kpi({ label, value, note, extra = null }: { label: string; value: string; note: string; extra?: string | null }) {
  return (
    <div className="card" role="group" aria-label={label}>
      <div className="k">{label}</div>
      <div className="v">{value}</div>
      <div className="muted">{note}</div>
      {extra && <div className="muted">{extra}</div>}
    </div>
  );
}
