// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { addDays, localDate, sameTimeZone, UTC, type AnalyticsView } from '@sigil-factory/shared';
import { useState } from 'react';
import { count, money, plural, stageLabel } from '../format.js';
import { useResource } from '../resource.js';
import { ErrorNote, useViewerTimeZone } from '../ui.js';

const RANGES = [7, 14, 30] as const;

const dayLabel = (day: string) => {
  const date = new Date(`${day}T00:00:00Z`);
  return `${date.getUTCDate()} ${date.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })}`;
};

export function Analytics() {
  const [days, setDays] = useState<number>(14);
  const { data, error } = useResource<AnalyticsView>(`/api/analytics?days=${days}`, 30_000);
  // The figures on screen stay until the answer for a newly chosen period arrives, so they say whose they are.
  const stale = data !== null && data.days !== days;
  // The days are the factory's time zone's, which the server names; UTC until it has answered, as it is until a zone is set.
  const zone = data?.timeZone ?? UTC;
  const viewer = useViewerTimeZone();

  return (
    <main className="wrap">
      <div className="row between">
        <div>
          <h1>Analytics</h1>
          <p className="muted">
            What the factory ran and what it would have cost at API rates.
            {data && ` Days are counted in ${zone}, the factory's time zone${sameTimeZone(zone, viewer) ? '' : `, not in yours (${viewer})`}.`}
          </p>
        </div>
        <div className="row">
          {/* The export's days are read in the factory's time zone too, so it holds the jobs of the days shown. */}
          <a className="btn" href={`/api/jobs/export?format=csv&from=${addDays(localDate(Date.now(), zone), 1 - days)}`} download>
            Export these jobs as CSV
          </a>
          <div className="seg" role="group" aria-label="Period">
          {RANGES.map((range) => (
            <button key={range} type="button" className={days === range ? 'on' : ''} aria-pressed={days === range} onClick={() => setDays(range)}>
              {range} days
            </button>
          ))}
        </div>
        </div>
      </div>
      <ErrorNote error={error} />
      {stale && !error && (
        <p className="muted" role="status">
          Loading the last {days} days. The figures below are still those of the last {data.days} days.
        </p>
      )}
      {!data ? (
        !error && <p className="muted">Loading.</p>
      ) : (
        // Figures for another period than the one chosen are dimmed until the answer for it arrives.
        <div aria-busy={stale} className="stack" style={{ opacity: stale ? 0.55 : undefined }}>
          <Report data={data} />
        </div>
      )}
    </main>
  );
}

function Report({ data }: { data: AnalyticsView }) {
  const { totals } = data;
  const finished = totals.succeeded + totals.failed;
  // The reference suite's spend is drawn on top of real work's, so a day's bar is as high as both.
  const peak = Math.max(...data.byDay.map((entry) => entry.costUsd + entry.referenceSuiteCostUsd), 0);
  const suite = data.referenceSuite;
  const stagePeak = Math.max(...data.byStage.map((entry) => entry.costUsd), 0);
  const modelPeak = Math.max(...data.byModel.map((entry) => entry.costUsd), 0);
  const projectPeak = Math.max(...data.byProject.map((entry) => entry.costUsd), 0);
  const width = (value: number, most: number) => (most > 0 ? `${Math.round((value / most) * 100)}%` : '0%');

  return (
    <>
      <section className="kpis" aria-label="Totals">
        <Kpi label="Jobs" value={count(totals.jobs)} note={`in the last ${data.days} days`} />
        <Kpi label="Success rate" value={finished > 0 ? `${Math.round((totals.succeeded / finished) * 100)}%` : '–'} note={`${totals.succeeded} succeeded, ${totals.failed} failed`} />
        <Kpi label="Estimated spend" value={money(totals.costUsd)} note="at API rates" extra={suite.jobs > 0 ? `Reference suite: ${money(suite.costUsd)}, ${plural(suite.jobs, 'job')}` : null} />
        <Kpi label="Average per job" value={totals.jobs > 0 ? money(totals.costUsd / totals.jobs) : '–'} note="estimated" />
        <Kpi label="Output tokens" value={count(totals.outputTokens)} note={`${count(totals.inputTokens)} input`} />
      </section>
      <section className="card stack" aria-label="Estimated spend per day">
        <h2>Estimated spend per day</h2>
        {peak === 0 ? (
          <p className="muted">No spend in this period.</p>
        ) : (
          <div role="img" aria-label={`Estimated spend per day, highest ${money(peak)}${suite.costUsd > 0 ? `, the reference suite's apart from real work's` : ''}`} className="chart">
            {data.byDay.map((entry) => (
              <div
                key={entry.day}
                title={`${dayLabel(entry.day)}: ${money(entry.costUsd)}, ${plural(entry.jobs, 'job')}${entry.referenceSuiteCostUsd > 0 ? `; reference suite ${money(entry.referenceSuiteCostUsd)}` : ''}`}
                className="day"
              >
                {entry.referenceSuiteCostUsd > 0 && <div className="bar suite" style={{ height: `${Math.max(2, (entry.referenceSuiteCostUsd / peak) * 100)}%` }} />}
                <div className="bar" style={{ height: `${Math.max(entry.costUsd > 0 ? 2 : 0, (entry.costUsd / peak) * 100)}%` }} />
              </div>
            ))}
          </div>
        )}
        {suite.costUsd > 0 && (
          <ul className="legend muted small" aria-label="Series">
            <li>
              <span className="swatch" /> Real work
            </li>
            <li>
              <span className="swatch suite" /> Reference suite
            </li>
          </ul>
        )}
        <div className="row muted between small">
          <span>{data.byDay[0] ? dayLabel(data.byDay[0].day) : ''}</span>
          <span>{data.byDay.length > 0 ? dayLabel(data.byDay[data.byDay.length - 1]!.day) : ''}</span>
        </div>
        <details>
          <summary className="muted">Show as a table</summary>
          <div className="scroll">
            <table className="t">
              <thead>
                <tr>
                  <th scope="col">Day</th>
                  <th scope="col" className="num">
                    Jobs
                  </th>
                  <th scope="col" className="num">
                    Est. cost
                  </th>
                  {suite.costUsd > 0 && (
                    <th scope="col" className="num">
                      Reference suite
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {data.byDay.map((entry) => (
                  <tr key={entry.day}>
                    <td>{dayLabel(entry.day)}</td>
                    <td className="num">{entry.jobs}</td>
                    <td className="num">{money(entry.costUsd)}</td>
                    {suite.costUsd > 0 && <td className="num">{money(entry.referenceSuiteCostUsd)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </section>
      <div className="columns wide">
        <section className="card stack" aria-label="By stage">
          <h2>By stage</h2>
          {data.byStage.length === 0 && <p className="muted">No jobs in this period.</p>}
          {data.byStage.map((entry) => (
            <Bar key={entry.stage} label={stageLabel(entry.stage)} value={money(entry.costUsd)} note={`${plural(entry.jobs, 'job')}, ${entry.succeeded} succeeded, ${entry.failed} failed, ${entry.averageTurns.toFixed(1)} turns on average`} width={width(entry.costUsd, stagePeak)} />
          ))}
        </section>
        <section className="card stack" aria-label="By model">
          <h2>By model</h2>
          {data.byModel.length === 0 && <p className="muted">No jobs in this period.</p>}
          {data.byModel.map((entry) => (
            <Bar key={entry.model} label={entry.model} mono value={money(entry.costUsd)} note={plural(entry.jobs, 'job')} width={width(entry.costUsd, modelPeak)} />
          ))}
        </section>
        <section className="card stack" aria-label="By project">
          <h2>By project</h2>
          {data.byProject.length === 0 && <p className="muted">No jobs in this period.</p>}
          {data.byProject.map((entry) => (
            <Bar key={entry.project} label={entry.project} value={money(entry.costUsd)} note={plural(entry.jobs, 'job')} width={width(entry.costUsd, projectPeak)} />
          ))}
        </section>
        <section className="card" aria-label="Quality">
          <h2>Quality</h2>
          <dl className="kv">
            <dt>Work items worked on</dt>
            <dd>{data.quality.workItems}</dd>
            <dt>Rework rate</dt>
            <dd>{data.quality.reworkRate === null ? '–' : `${Math.round(data.quality.reworkRate * 100)}% (${data.quality.reworked} of ${data.quality.implemented})`}</dd>
            <dt>Code jobs that passed</dt>
            <dd>{data.quality.codeJobs === 0 ? '–' : `${Math.round((data.quality.codeJobsSucceeded / data.quality.codeJobs) * 100)}% (${data.quality.codeJobsSucceeded} of ${data.quality.codeJobs})`}</dd>
            <dt>Build fixes</dt>
            <dd>{data.quality.fixJobs}</dd>
            <dt>Review rounds addressed</dt>
            <dd>{data.quality.addressJobs}</dd>
            <dt>Cost per pull request</dt>
            <dd>{data.quality.costPerPullRequestUsd === null ? '–' : `${money(data.quality.costPerPullRequestUsd)} (${data.quality.pullRequests})`}</dd>
            <dt>Jobs per work item</dt>
            <dd>{data.quality.jobsPerWorkItem ?? '–'}</dd>
          </dl>
          <p className="muted" style={{ marginTop: 8 }}>
            Reworked means implemented and then implemented again, fixed after a failed build, or changed after review. Whether a pull request was merged is not known here.
          </p>
        </section>
        <section className="card" aria-label="Tokens">
          <h2>Tokens</h2>
          <dl className="kv">
            <dt>Input</dt>
            <dd>{count(totals.inputTokens)}</dd>
            <dt>Output</dt>
            <dd>{count(totals.outputTokens)}</dd>
            <dt>Cache read</dt>
            <dd>{count(totals.cacheReadTokens)}</dd>
            <dt>Cache write</dt>
            <dd>{count(totals.cacheWriteTokens)}</dd>
          </dl>
        </section>
        <section className="card" aria-label="Outcomes">
          <h2>Outcomes</h2>
          <dl className="kv">
            <dt>Succeeded</dt>
            <dd>{count(totals.succeeded)}</dd>
            <dt>Failed</dt>
            <dd>{count(totals.failed)}</dd>
            <dt>Cancelled</dt>
            <dd>{count(totals.cancelled)}</dd>
            <dt>Still queued or running</dt>
            <dd>{count(Math.max(0, totals.jobs - totals.succeeded - totals.failed - totals.cancelled))}</dd>
          </dl>
        </section>
      </div>
    </>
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

function Bar({ label, value, note, width, mono }: { label: string; value: string; note: string; width: string; mono?: boolean }) {
  return (
    <div>
      <div className="row between">
        <span className={mono ? 'mono' : ''}>{label}</span>
        <span>{value}</span>
      </div>
      <div className="track">
        <div className="fill" style={{ width }} />
      </div>
      <div className="muted small">
        {note}
      </div>
    </div>
  );
}
