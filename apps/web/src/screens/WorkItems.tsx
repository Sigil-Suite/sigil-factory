// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { BULK_STAGES, MAX_BULK_ITEMS, STAGES, type BulkStartResult, type JobView, type SettingsView, type Stage, type WorkItemDetailView, type WorkItemList, type WorkItemSummary, workItemInSentence, workItemLabel } from '@sigil-factory/shared';
import { useState, type FormEvent } from 'react';
import { limitNote, rememberedView, statusText, VIEW_KEY, viewFromRoute, viewHref, type WorkItemsView } from '../board.js';
import { duration, money, plural, shortId, STAGE_LABELS, startedBy, STATUS_LABELS, STATUS_TONES, when } from '../format.js';
import { SavedRecord, useRecordExports, type RecordExports } from '../records.js';
import { useResource } from '../resource.js';
import { ErrorNote, Pill, ReferenceSuitePill, useAction, useGate, useHashRoute } from '../ui.js';
import { Board } from './Board.js';

const itemHref = (project: string, id: number) => `#/work-items/${encodeURIComponent(project)}/${id}`;
const START = '/api/work-items/start';
const START_MANY = '/api/work-items/start-many';

const VIEW_LABELS: Record<WorkItemsView, string> = { list: 'List', board: 'Board' };
const EMPTY = 'No work items yet. Tag one with factory:plan to start.';

/** The view chosen last time in this browser. A browser that keeps nothing shows the list. */
function storedView(): WorkItemsView {
  try {
    return rememberedView(localStorage.getItem(VIEW_KEY));
  } catch {
    return 'list';
  }
}

/**
 * Every work item the factory has run a job for, as a list or as a board by stage. The
 * address says which (`#/work-items/board`, `#/work-items/list`); `#/work-items` alone
 * shows the one chosen last time in this browser.
 */
export function WorkItems() {
  const { data, error } = useResource<WorkItemList>('/api/work-items', 10_000);
  const route = useHashRoute();
  const [remembered, setRemembered] = useState(storedView);
  const view = viewFromRoute(route) ?? remembered;
  const items = data?.items ?? [];
  const limited = data ? limitNote(items.length, data.total) : null;
  // A form that shows nothing and only collects what a refused request would carry is left out.
  const mayStartMany = !useGate()(START_MANY).disabled;
  const records = useRecordExports();

  const choose = (next: WorkItemsView) => {
    setRemembered(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      // The choice still applies for this visit, and the address carries it.
    }
    window.location.hash = viewHref(next);
  };

  return (
    <main className="wrap">
      <div className="row between">
        <div>
          <h1>Work items</h1>
          <p className="muted">
            {view === 'board'
              ? 'Every work item the factory has worked on, by the stage of its latest job. Open one to see its stages and to run one.'
              : 'Every work item the factory has worked on, most recently active first. Open one to see its stages.'}
          </p>
        </div>
        <div className="seg" role="group" aria-label="View">
          {(['list', 'board'] as const).map((option) => (
            <button key={option} type="button" className={view === option ? 'on' : ''} aria-pressed={view === option} onClick={() => choose(option)}>
              {VIEW_LABELS[option]}
            </button>
          ))}
        </div>
      </div>
      <ErrorNote error={error} />
      {mayStartMany && <BulkStart />}
      {!data && !error && <p className="muted">Loading.</p>}
      {limited && <p className="muted">{limited}</p>}
      <ErrorNote error={records.action.error} />
      <SavedRecord saved={records.saved} />
      {view === 'board' ? data && (items.length === 0 ? <p className="card muted">{EMPTY}</p> : <Board items={items} />) : <List loaded={data !== null} items={items} records={records} />}
    </main>
  );
}

function List({ loaded, items, records }: { loaded: boolean; items: WorkItemSummary[]; records: RecordExports }) {
  return (
    <section className="card">
      <div className="scroll">
        <table className="t">
          <thead>
            <tr>
              <th scope="col">Work item</th>
              <th scope="col">Latest stage</th>
              <th scope="col">Status</th>
              <th scope="col" className="num">
                Jobs
              </th>
              <th scope="col" className="num">
                Est. cost
              </th>
              <th scope="col">Last activity</th>
              <th scope="col">Record</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={`${item.project}/${item.workItemId}`}>
                <td>
                  <a href={itemHref(item.project, item.workItemId)}>
                    {workItemLabel(item.type, item.workItemId)} {item.title ?? ''}
                  </a>
                  <ReferenceSuitePill runId={item.referenceRunId} />
                  <div className="muted">
                    {item.project} / {item.repo}
                  </div>
                </td>
                <td>{STAGE_LABELS[item.latest.stage] ?? item.latest.stage}</td>
                <td>
                  <Pill tone={STATUS_TONES[item.latest.status]}>{statusText(item.latest)}</Pill>
                  {item.latest.automatic && <span className="muted"> Automatic</span>}
                </td>
                <td className="num">{item.jobs}</td>
                <td className="num">{money(item.costUsd)}</td>
                <td className="muted">{when(item.lastActivityAt)}</td>
                <td>
                  <button
                    type="button"
                    className="btn"
                    {...records.sender.gate()}
                    aria-label={`Export the record of ${workItemInSentence(item.type, item.workItemId)}`}
                    onClick={() => records.exportRecord({ project: item.project, workItemId: item.workItemId })}
                  >
                    Export
                  </button>
                </td>
              </tr>
            ))}
            {loaded && items.length === 0 && (
              <tr>
                <td colSpan={7} className="muted">
                  {EMPTY}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Starts triage, refine or plan for a list of work items the user types or pastes in. */
function BulkStart() {
  const settings = useResource<SettingsView>('/api/settings', 0);
  const [project, setProject] = useState('');
  const [ids, setIds] = useState('');
  const [stage, setStage] = useState<(typeof BULK_STAGES)[number]>('refine');
  const [outcome, setOutcome] = useState<BulkStartResult | null>(null);
  const action = useAction('The work items could not be started.');
  const startMany = action.to(START_MANY);
  const projects = (settings.data?.projects ?? []).filter((entry) => entry.enabled);
  const chosen = project || projects[0]?.name || '';
  const numbers = [...new Set((ids.match(/\d+/g) ?? []).map(Number))];

  const start = (event: FormEvent) => {
    event.preventDefault();
    setOutcome(null);
    void startMany.post<BulkStartResult>({ project: chosen, workItemIds: numbers, stage }, (result) => {
      setOutcome(result);
      setIds('');
    });
  };

  return (
    <details className="card">
      <summary className="heading">Triage, refine or plan several work items at once</summary>
      <form onSubmit={start} className="stack spaced">
        <p className="muted">Type or paste work item IDs, separated however you like. Each is started on its own, as if you had tagged it; one that cannot start is reported and does not stop the others. At most {MAX_BULK_ITEMS} at a time.</p>
        <div className="row end">
          <label className="field">
            Project
            <select value={chosen} onChange={(event) => setProject(event.target.value)}>
              {projects.map((entry) => (
                <option key={entry.name} value={entry.name}>
                  {entry.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Stage
            <select value={stage} onChange={(event) => setStage(event.target.value as (typeof BULK_STAGES)[number])}>
              {BULK_STAGES.map((entry) => (
                <option key={entry} value={entry}>
                  {STAGE_LABELS[entry]}
                </option>
              ))}
            </select>
          </label>
          <label className="field" style={{ flex: '1 1 260px' }}>
            Work item IDs
            <input type="text" inputMode="numeric" placeholder="101, 102, 105" value={ids} onChange={(event) => setIds(event.target.value)} className="full" />
          </label>
          <button type="submit" className="btn primary" {...startMany.gate(numbers.length === 0 || numbers.length > MAX_BULK_ITEMS || !chosen)}>
            {numbers.length > 0 ? `Start ${numbers.length}` : 'Start'}
          </button>
        </div>
        {projects.length === 0 && settings.data && <p className="muted">No project is switched on yet.</p>}
        <ErrorNote error={action.error} />
        {outcome && (
          <ul role="status" className="plain stack gap-6">
            {outcome.results.map((result) => (
              <li key={result.workItemId} className="row">
                <Pill tone={result.started ? 'ok' : 'bad'}>{result.started ? 'Started' : 'Not started'}</Pill>
                <span>{workItemLabel(result.workItemType, result.workItemId)}</span>
                {result.jobId ? (
                  <a className="mono" href={`#/jobs/${encodeURIComponent(result.jobId)}`}>
                    {shortId(result.jobId)}
                  </a>
                ) : (
                  <span className="muted">{result.reason}</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </form>
    </details>
  );
}

/** One work item: where it stands in each stage, and every job run for it. */
export function WorkItemPipeline({ project, id }: { project: string; id: number }) {
  const { data, error, reload } = useResource<WorkItemDetailView>(`/api/work-items/${encodeURIComponent(project)}/${id}`, 5_000);
  const action = useAction('The stage could not be started.');
  const startStage = action.to(START);

  if (!data) {
    return (
      <main className="wrap">
        <p className="muted">
          <a href="#/work-items">Work items</a> / #{id}
        </p>
        {error ? <ErrorNote error={error} /> : <p className="muted">Loading.</p>}
      </main>
    );
  }
  const latestFor = (stage: Stage): JobView | undefined => [...data.jobs].reverse().find((job) => job.stage === stage);
  const active = data.jobs.some((job) => job.status === 'queued' || job.status === 'running');
  const start = (stage: Stage) => void startStage.post({ project, workItemId: id, stage }, reload);

  return (
    <main className="wrap">
      <p className="muted">
        <a href="#/work-items">Work items</a> / {workItemLabel(data.type, id)}
      </p>
      <div>
        <h1>
          {workItemLabel(data.type, id)} {data.title ?? ''}
        </h1>
        <div className="row">
          <Pill>
            {data.project} / {data.repo}
          </Pill>
          <ReferenceSuitePill runId={data.jobs.find((job) => job.referenceRunId)?.referenceRunId ?? null} />
          {data.workItemUrl && (
            <a href={data.workItemUrl} target="_blank" rel="noreferrer">
              Open in Azure DevOps
            </a>
          )}
          <span className="muted">
            {plural(data.jobs.length, 'job')}, {money(data.costUsd)} estimated
          </span>
        </div>
      </div>
      <ErrorNote error={action.error ?? error} />
      <section aria-label="Stages" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12 }}>
        {STAGES.map((stage) => {
          const job = latestFor(stage);
          const runs = data.jobs.filter((entry) => entry.stage === stage).length;
          return (
            <div key={stage} className="card stack gap-8" role="group" aria-label={STAGE_LABELS[stage]}>
              <div className="k">{STAGE_LABELS[stage]}</div>
              <div>{job ? <Pill tone={STATUS_TONES[job.status]}>{STATUS_LABELS[job.status]}</Pill> : <Pill>Not run</Pill>}</div>
              <div className="muted grow">
                {job ? (
                  <>
                    <a className="mono" href={`#/jobs/${encodeURIComponent(job.id)}`}>
                      {shortId(job.id)}
                    </a>
                    {runs > 1 ? `, ${runs} runs` : ''}
                    <br />
                    {when(job.finishedAt ?? job.startedAt ?? job.createdAt)}
                  </>
                ) : (
                  'No job yet'
                )}
              </div>
              <button type="button" className="btn" {...startStage.gate(active)} onClick={() => start(stage)} aria-label={`${job ? 'Run again' : 'Run'}: ${STAGE_LABELS[stage]}`}>
                {job ? 'Run again' : 'Run'}
              </button>
            </div>
          );
        })}
      </section>
      {active && <p className="muted">A job is running or queued for this work item, so another stage cannot start yet.</p>}
      <section className="card stack" aria-label="Run history">
        <h2>Run history</h2>
        <div className="scroll">
          <table className="t">
            <thead>
              <tr>
                <th scope="col">Job</th>
                <th scope="col">Stage</th>
                <th scope="col">Status</th>
                <th scope="col">Started by</th>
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
              {[...data.jobs].reverse().map((job) => (
                <tr key={job.id}>
                  <td>
                    <a className="mono" href={`#/jobs/${encodeURIComponent(job.id)}`}>
                      {shortId(job.id)}
                    </a>
                  </td>
                  <td>{STAGE_LABELS[job.stage] ?? job.stage}</td>
                  <td>
                    <Pill tone={STATUS_TONES[job.status]}>{STATUS_LABELS[job.status]}</Pill>
                  </td>
                  <td className="muted">{startedBy(job).who}</td>
                  <td className="num">{job.numTurns}</td>
                  <td className="num">{money(job.costUsd)}</td>
                  <td className="num">{duration(job.durationMs)}</td>
                  <td className="muted">{job.startedAt ? when(job.startedAt) : 'Waiting'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}
