// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { referenceRunHref, STOPPED_RUN_MINUTES, workItemLabel, type JobView, type ReferenceCaseView, type ReferenceRunDetailView, type ReferenceRunsView, type ReferenceRunSummary, type RunningReferenceRunView } from '@sigil-factory/shared';
import { useState } from 'react';
import { duration, money, plural, shortId, stageLabel, STATUS_LABELS, STATUS_TONES, when } from '../format.js';
import { useResource } from '../resource.js';
import { ErrorNote, Info, Pill, Titled } from '../ui.js';
import { caseTotalsText, shortSha, versionsInFull, versionsShort } from '../validation.js';
import { SuiteRunner } from './ValidationSuite.js';

const EMPTY = 'No run of the reference suite yet. Start one above, or on the factory’s host with the admin command ';

const resultPill = (run: { passed: boolean }) => <Pill tone={run.passed ? 'ok' : 'bad'}>{run.passed ? 'Passed' : 'Failed'}</Pill>;
const workItemHref = (project: string, id: number) => `#/work-items/${encodeURIComponent(project)}/${id}`;
const jobHref = (id: string) => `#/jobs/${encodeURIComponent(id)}`;

/**
 * Every run of the reference suite, newest first, with the runs still going at the top, and the
 * suite run from here (`ValidationSuite.tsx`). Anyone signed in may read it; starting and
 * cancelling a run are an administrator's. The suite also runs from the admin command on the
 * factory's host.
 */
export function ValidationRuns() {
  // A run takes the better part of an hour; a run that is going adds jobs every few minutes.
  const { data, error, reload } = useResource<ReferenceRunsView>('/api/validation/runs', 30_000);
  return (
    <main className="wrap">
      <p className="muted">
        <a href="#/queue">Health</a> / Validation
      </p>
      <div>
        <Titled
          as="h1"
          title="Validation"
          about="Every run of the reference suite, newest first. A run that passed holds the validated versions until a later one passes. Its report is kept for good, and the jobs of the run that holds the validated versions are never removed by the retention policy."
        />
      </div>
      <SuiteRunner reloadRuns={reload} />
      <ErrorNote error={error} />
      {!data && !error && <p className="muted">Loading.</p>}
      {data && data.running.map((run) => <Running key={run.id} run={run} />)}
      {data && data.runs.length === 0 && data.running.length === 0 && (
        <p className="card muted">
          {EMPTY}
          <code>reference-suite</code>; see the Validating playbook.
        </p>
      )}
      {data && data.runs.length > 0 && <RunList runs={data.runs} />}
    </main>
  );
}

function Running({ run }: { run: RunningReferenceRunView }) {
  const label = `Run ${run.id}, ${run.stopped ? 'stopped' : 'running'}`;
  return (
    <section className="card stack" aria-label={label}>
      <div className="row">
        {run.stopped ? <Pill tone="bad">Stopped</Pill> : <Pill tone="run">Running</Pill>}
        <strong>{run.stopped ? `Started ${when(run.startedAt)}, stopped without a report` : `Running since ${when(run.startedAt)}`}</strong>
        <Info about={label}>
          A run is shown here from when it creates its first work item until it records its report. One that stopped before it wrote its report, such as when the service stopped under it or the admin command was interrupted, stays here as stopped once none of its jobs is going and nothing has happened in it for {STOPPED_RUN_MINUTES} minutes. Another run can then start.
        </Info>
      </div>
      <p className="muted">
        Run <span className="mono">{run.id}</span> in {run.project} / {run.repo}: {plural(run.workItems, 'work item')}, {plural(run.jobs.length, 'job')} so far, {money(run.costUsd)}.
      </p>
      {run.jobs.length > 0 && <JobList label={`Jobs of run ${run.id} so far`} jobs={run.jobs} />}
    </section>
  );
}

function RunList({ runs }: { runs: ReferenceRunSummary[] }) {
  return (
    <section className="card" aria-label="Runs">
      <div className="scroll">
        <table className="t">
          <thead>
            <tr>
              <th scope="col">Run</th>
              <th scope="col">Finished</th>
              <th scope="col" className="num">
                Took
              </th>
              <th scope="col">Ran by</th>
              <th scope="col">Project / repo</th>
              <th scope="col">Result</th>
              <th scope="col">Cases</th>
              <th scope="col" className="num">
                Est. cost
              </th>
              <th scope="col">Versions</th>
              <th scope="col">Report SHA-256</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((run) => (
              <tr key={run.id}>
                <td>
                  <a className="mono" href={referenceRunHref(run.id)} aria-label={`Run ${run.id}`}>
                    {run.id}
                  </a>
                </td>
                <td className="muted" style={{ whiteSpace: 'nowrap' }}>
                  {when(run.finishedAt)}
                </td>
                <td className="num" style={{ whiteSpace: 'nowrap' }}>
                  {duration(run.finishedAt - run.startedAt)}
                </td>
                <td>{run.ranBy}</td>
                <td>
                  {run.project} / <span className="mono">{run.repo}</span>
                </td>
                <td>
                  <div className="row gap-6">
                    {resultPill(run)}
                    {run.validated && <Pill tone="ok">Validated</Pill>}
                  </div>
                </td>
                <td>{run.totals ? caseTotalsText(run.totals.cases) : <span className="muted">Report not readable</span>}</td>
                <td className="num">{run.totals ? money(run.totals.costUsd) : '–'}</td>
                <td>
                  <span className="row gap-6">
                    <span>{versionsShort(run.versions)}</span>
                    <Info about={`Versions of run ${run.id}`}>
                      {versionsInFull(run.versions).map((line) => (
                        <span key={line} style={{ display: 'block' }}>
                          {line}
                        </span>
                      ))}
                    </Info>
                  </span>
                </td>
                <td>
                  <Sha runId={run.id} sha256={run.reportSha256} short />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** A report's SHA-256, shortened or whole, with a button that copies the whole value. */
function Sha({ runId, sha256, short = false }: { runId: string; sha256: string; short?: boolean }) {
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  const copy = () => {
    // A browser that does not offer the clipboard (one served over plain HTTP from another host) says so.
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (!clipboard) {
      setCopied('no');
      return;
    }
    clipboard.writeText(sha256).then(
      () => setCopied('yes'),
      () => setCopied('no'),
    );
  };
  return (
    <span className="row gap-6">
      <span className="mono anywhere" title={sha256}>
        {short ? shortSha(sha256) : sha256}
      </span>
      <button type="button" className="btn" aria-label={`Copy the SHA-256 of the report of run ${runId}`} onClick={copy}>
        Copy
      </button>
      {copied && (
        <span role="status" className="muted">
          {copied === 'yes' ? 'Copied' : 'This browser cannot copy; select the text instead'}
        </span>
      )}
    </span>
  );
}

function JobList({ label, jobs }: { label: string; jobs: JobView[] }) {
  return (
    <ul aria-label={label} className="plain stack gap-6">
      {jobs.map((job) => (
        <li key={job.id} className="row gap-6">
          <a className="mono" href={jobHref(job.id)}>
            {shortId(job.id)}
          </a>
          <span>{stageLabel(job.stage)}</span>
          <Pill tone={STATUS_TONES[job.status]}>{STATUS_LABELS[job.status]}</Pill>
          <span className="muted">
            {workItemLabel(job.workItemType, job.workItemId)}, {money(job.costUsd)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** One run of the reference suite: its cases and their checks, each case's work item, jobs and pull request, and its report to download. */
export function ValidationRun({ id }: { id: string }) {
  const { data, error } = useResource<ReferenceRunDetailView>(`/api/validation/runs/${encodeURIComponent(id)}`, 0);
  return (
    <main className="wrap">
      <p className="muted">
        <a href="#/queue">Health</a> / <a href="#/validation">Validation</a> / run {id}
      </p>
      <ErrorNote error={error} />
      {!data && !error && <p className="muted">Loading.</p>}
      {data && <RunPage view={data} />}
    </main>
  );
}

function RunPage({ view }: { view: ReferenceRunDetailView }) {
  const { run, report } = view;
  return (
    <>
      <div className="row between">
        <div className="stack gap-8 shrink">
          <h1>Run {run.id}</h1>
          <div className="row">
            <span className="row gap-6" role="group" aria-label="Result">
              {resultPill(run)}
              {run.validated && <Pill tone="ok">Validated</Pill>}
            </span>
            <span className="muted">
              Finished {when(run.finishedAt)} by {run.ranBy}, in {run.project} / {run.repo}. Took {duration(run.finishedAt - run.startedAt)}
              {run.totals ? `, ${money(run.totals.costUsd)}` : ''}.
            </span>
          </div>
        </div>
        <a className="btn" href={`/api/validation/runs/${encodeURIComponent(run.id)}/report`} download={`reference-suite-${run.id}.json`}>
          Download the report
        </a>
      </div>
      {!view.reportMatches && (
        <p role="alert" className="alert">
          The report this page serves does not have the SHA-256 the run recorded, so it is not the report the run wrote, byte for byte. Compare it with the JSON file a run from the admin command wrote on the factory’s host.
        </p>
      )}
      <section className="card stack" aria-label="Report">
        <div className="titled">
          <h2>Report SHA-256</h2>
          <Info about="Report SHA-256">
            The SHA-256 of the report’s JSON file, as the run printed and recorded it. The download is that file again, rebuilt from the copy the factory keeps, and has the same SHA-256.
          </Info>
        </div>
        <Sha runId={run.id} sha256={run.reportSha256} />
        <h3>Versions</h3>
        <ul aria-label="Versions" className="plain stack gap-6">
          {versionsInFull(run.versions).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        {run.totals && (
          <p>
            {caseTotalsText(run.totals.cases)}; {run.totals.checks.failed} of {plural(run.totals.checks.passed + run.totals.checks.failed, 'check')} failed.
          </p>
        )}
      </section>
      {report ? (
        <>
          {report.cases.map((each) => (
            <Case key={each.id} each={each} project={run.project} />
          ))}
          <Lines label="Not covered" items={report.notCovered.map((entry) => `${stageLabel(entry.stage)}: ${entry.reason}.`)} />
          {report.sinceLastRun && <Lines label={`Since run ${report.sinceLastRun.runId}`} items={report.sinceLastRun.changes} />}
          <Lines label="Left behind" items={report.cleanup.leftBehind.map((left) => `${left.what} (${left.reason})`)} />
        </>
      ) : (
        <p className="card muted">The stored report is not one this version of the factory can read, so its cases cannot be shown. It can still be downloaded.</p>
      )}
    </>
  );
}

const STAGE_TONES = { passed: 'ok', failed: 'bad', 'not run': '' } as const;
const CASE_TONES = { passed: 'ok', failed: 'bad', 'not attempted': 'wait', 'not covered': '' } as const;
const CASE_LABELS = { passed: 'Passed', failed: 'Failed', 'not attempted': 'Not attempted', 'not covered': 'Not covered' } as const;

function Case({ each, project }: { each: ReferenceCaseView; project: string }) {
  return (
    <section className="card stack" aria-label={`Case ${each.id}`}>
      <div className="row between">
        <h2>
          {each.id}: {each.title}
        </h2>
        <span role="group" aria-label={`Result of case ${each.id}`}>
          <Pill tone={CASE_TONES[each.status]}>{CASE_LABELS[each.status]}</Pill>
        </span>
      </div>
      {each.reason && <p>{each.reason}</p>}
      <div className="row">
        {each.workItem && <a href={workItemHref(project, each.workItem.id)}>{workItemLabel(each.workItem.type, each.workItem.id)}</a>}
        {each.pullRequestId !== null &&
          (each.pullRequestUrl ? (
            <a href={each.pullRequestUrl} target="_blank" rel="noreferrer">
              Pull request {each.pullRequestId}
            </a>
          ) : (
            <span>Pull request {each.pullRequestId}</span>
          ))}
        <span className="muted">
          {money(each.costUsd)} in {duration(each.durationMs)}
        </span>
      </div>
      {each.stages.length > 0 && (
        <div className="scroll">
          <table className="t" aria-label={`Stages of case ${each.id}`}>
            <thead>
              <tr>
                <th scope="col">Stage</th>
                <th scope="col">Result</th>
                <th scope="col">Job</th>
                <th scope="col">Checks</th>
              </tr>
            </thead>
            <tbody>
              {each.stages.map((stage) => (
                <tr key={stage.stage}>
                  <td>{stageLabel(stage.stage)}</td>
                  <td>
                    <Pill tone={STAGE_TONES[stage.status]}>{stage.status === 'not run' ? 'Not run' : stage.status === 'passed' ? 'Passed' : 'Failed'}</Pill>
                  </td>
                  <td>
                    {stage.jobId === null ? (
                      <span className="muted">None</span>
                    ) : stage.jobKept ? (
                      <a className="mono" href={jobHref(stage.jobId)}>
                        {shortId(stage.jobId)}
                      </a>
                    ) : (
                      <span className="mono muted" title="Its record has been removed under the retention policy">
                        {shortId(stage.jobId)} (removed)
                      </span>
                    )}
                  </td>
                  <td>
                    <ul className="plain" aria-label={`Checks of ${stageLabel(stage.stage)} in case ${each.id}`}>
                      {stage.checks.map((check, index) => (
                        <li key={`${index}-${check.name}`}>
                          {check.passed ? 'Passed' : 'Failed'}: {check.name}
                          {!check.passed && <span className="muted">: {check.detail}</span>}
                        </li>
                      ))}
                    </ul>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {each.jobs.length > 0 && <JobList label={`Jobs of case ${each.id}`} jobs={each.jobs} />}
    </section>
  );
}

function Lines({ label, items }: { label: string; items: string[] }) {
  if (items.length === 0) {
    return null;
  }
  return (
    <section className="card stack" aria-label={label}>
      <h2>{label}</h2>
      <ul>
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </section>
  );
}
