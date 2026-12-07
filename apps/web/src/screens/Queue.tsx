// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import {
  auditProblemText,
  capacityFigures,
  capacityWarning,
  machineWords,
  type AuditIntegrityView,
  type HealthView,
  type JobView,
  type MachineCapacityView,
  type PlanTypesView,
  type PlanTypeView,
  type SlackConnectionView,
  workItemLabel,
} from '@sigil-factory/shared';
import { type ReactNode } from 'react';
import { ago, credentialLabel, duration, expiry, jobStatusLabel, jobStatusTone, money, plural, shortId, stageLabel, when } from '../format.js';
import { useResource } from '../resource.js';
import { levelHref } from '../settings-levels.js';
import { DayZoneNote, ErrorNote, Info, Pill, ReferenceSuitePill, useAction, type Tone } from '../ui.js';
import { ClaudeModels } from './ClaudeModels.js';
import { DrainControl } from './Drain.js';
import { OVERRIDES_PATH } from './Overrides.js';
import { Validation } from './Validation.js';

/** The audit log's card: whether its hash chain checked out last time, and whether its export is working. */
function auditHealth(audit: AuditIntegrityView): { tone: Tone; value: string; note: string } {
  const { verification } = audit;
  if (verification?.problem) {
    return { tone: 'bad', value: 'Check failed', note: auditProblemText(verification.problem) };
  }
  if (audit.export.failure) {
    return { tone: 'bad', value: 'Export failing', note: audit.export.failure.message };
  }
  if (!verification) {
    return { tone: '', value: 'Not checked yet', note: 'Checked a minute after the service starts, then once a day' };
  }
  const checked = `${plural(verification.entries, 'entry', 'entries')} checked ${ago(verification.at)}`;
  return { tone: 'ok', value: 'Intact', note: audit.export.folder ? `${checked}, exported to ${audit.export.folder}` : `${checked}, not exported` };
}

/** Where one project's plans go, in words, with the tone of its pill. */
function planWhere(entry: PlanTypeView): { tone: Tone; value: string; note: string } {
  switch (entry.found) {
    case 'type':
      return { tone: 'ok', value: `In a ${entry.type}`, note: `Approved by moving the ${entry.type} to Approved; implement then starts by itself.` };
    case 'task':
      return { tone: '', value: 'In a Task', note: `The process has no work item type ${entry.type}, so plans go into a child Task, approved by adding factory:implement.` };
    case 'refused':
      return { tone: 'bad', value: 'Refused', note: `The process has no work item type ${entry.type}, and the fallback to a Task is off: plan jobs here are refused.` };
    case 'unknown':
      return { tone: 'bad', value: 'Not known', note: `Its work item types could not be read: ${entry.error ?? 'no reason was given'}.` };
  }
}

/**
 * Where each enabled project's plans go: into a work item of the type its setting names, or
 * into a child Task where its process has none, or nowhere, as the factory last found.
 */
function PlanTypes({ view }: { view: PlanTypesView }) {
  return (
    <section className="card stack" aria-label="Plans as work items">
      <h2>Plans as work items</h2>
      {view.projects.length === 0 ? (
        <p className="muted">{view.checkedAt === null ? 'Not checked yet: the factory checks each enabled project when it starts.' : 'No project is switched on.'}</p>
      ) : (
        <div className="scroll">
          <table className="t">
            <thead>
              <tr>
                <th scope="col">Project</th>
                <th scope="col">Plans go</th>
                <th scope="col">Why</th>
              </tr>
            </thead>
            <tbody>
              {view.projects.map((entry) => {
                const where = planWhere(entry);
                return (
                  <tr key={entry.project}>
                    <td>{entry.project}</td>
                    <td>
                      <Pill tone={where.tone}>{where.value}</Pill>
                    </td>
                    <td className="muted anywhere">{where.note}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted">
        {view.checkedAt === null ? '' : `Checked ${ago(view.checkedAt)}. `}The type is set under Plans and pull requests in General settings; an organization administrator adds it to the process, as the playbook Plans as work items says.
      </p>
    </section>
  );
}

/** A list in words: `a`, `a and b`, `a, b and c`. */
const listed = (items: readonly string[]) => (items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

/** The Slack connection's card: whether the buttons on the factory's Slack messages can be answered, and if not why. */
function slackHealth(view: SlackConnectionView): { tone: Tone; value: string; note: string } {
  switch (view.state) {
    case 'not-set-up':
      return { tone: '', value: 'Not set up', note: view.missing.length > 0 ? `Optional. Needs ${listed(view.missing)}` : 'Optional. Needs the Slack app' };
    case 'connecting':
      return { tone: 'wait', value: 'Connecting', note: `Since ${ago(view.since)}` };
    case 'connected':
      return { tone: 'ok', value: 'Connected', note: `Since ${ago(view.since)}` };
    case 'reconnecting':
      return { tone: 'bad', value: 'Reconnecting', note: view.lastError ? `Since ${ago(view.since)}: ${view.lastError}` : `Since ${ago(view.since)}` };
  }
}

function SlackButtons({ view }: { view: SlackConnectionView }) {
  return (
    <Health label="Slack buttons" {...slackHealth(view)}>
      <Info about="Slack buttons">
        The buttons on the factory&apos;s Slack messages (approve a plan, start the next stage, retry, cancel) answer over a connection the factory opens to Slack itself, Socket Mode, so it needs no public address. It is open while the Slack app-level token and the bot token are stored and some level posts to a Slack app channel, and it connects again by itself when it drops.
      </Info>
    </Health>
  );
}

/**
 * How many jobs at once the machine is good for, with the figures behind it behind its Info
 * button, and a warning when Jobs at once is above that or the machine is too small even for
 * one job. Whoever may change the setting is led to its row; anyone else is told who can.
 */
function Capacity({ capacity, jobs }: { capacity: MachineCapacityView; jobs: number }) {
  const warning = capacityWarning(jobs, capacity);
  const change = useAction().to(OVERRIDES_PATH);
  return (
    <Health label="Capacity" tone={warning ? 'bad' : 'ok'} value={`Up to ${plural(capacity.recommended, 'job')} at once`} note={machineWords(capacity)}>
      <Info about="Capacity">{capacityFigures(capacity)}</Info>
      {warning && (
        <>
          <p role="note" aria-label="Jobs at once is more than this machine is recommended for" className="warning">
            {warning}
          </p>
          {change.offer().disabled ? (
            <p className="muted">An administrator can change Jobs at once in General settings.</p>
          ) : (
            <a href={levelHref({ kind: 'factory' }, 'capacity', 'jobsAtOnce')}>Change Jobs at once</a>
          )}
        </>
      )}
    </Health>
  );
}

export function Queue() {
  const { data, error, reload } = useResource<HealthView>('/api/health');
  const action = useAction('The queue could not be changed.');
  const pause = action.to('/api/queue/pause');
  if (!data) {
    return (
      <main className="wrap">
        <h1>Queue and health</h1>
        {error ? <ErrorNote error={error} /> : <p className="muted">Loading.</p>}
      </main>
    );
  }
  const pollLate = data.poller.lastPollAt !== null && Date.now() - data.poller.lastPollAt > data.poller.intervalMs * 4;
  const cap = data.limits.dailyCostCapUsd;
  const overCap = cap !== null && data.spendTodayUsd >= cap;

  return (
    <main className="wrap">
      <div>
        <h1>Queue and health</h1>
        <p className="muted">What the factory is doing now, and whether it can reach what it needs.</p>
      </div>
      <ErrorNote error={error} />
      {data.audit.verification?.problem && (
        <p role="alert" className="card refusal">
          The audit log failed its check. {auditProblemText(data.audit.verification.problem)} See the <a href="#/audit">Audit</a> screen.
        </p>
      )}
      <section className="kpis" aria-label="Health">
        <Health
          label="Factory"
          tone={data.factory.running ? 'ok' : 'bad'}
          value={data.factory.running ? 'Running' : 'Not running'}
          note={data.factory.reason ?? `${data.workers.busy} of ${plural(data.workers.concurrency, 'worker slot')} busy`}
        />
        <Capacity capacity={data.capacity} jobs={data.workers.concurrency} />
        <Health
          label="Azure DevOps poller"
          tone={!data.factory.running || data.poller.lastErrors > 0 || pollLate ? 'bad' : 'ok'}
          value={data.poller.lastErrors > 0 ? `${plural(data.poller.lastErrors, 'error')} last pass` : pollLate ? 'Late' : data.factory.running ? 'Checking' : 'Stopped'}
          note={`Last pass ${ago(data.poller.lastPollAt)}, every ${Math.round(data.poller.intervalMs / 1000)} s`}
        />
        <Health
          label="Projects and repos"
          tone={data.discovery.errors > 0 ? 'bad' : 'ok'}
          value={`${plural(data.discovery.projects, 'project')}, ${plural(data.discovery.repos, 'repo')}`}
          note={`Refreshed ${ago(data.discovery.lastRefreshAt)}${data.discovery.errors > 0 ? `, ${plural(data.discovery.errors, 'error')}` : ''}`}
        />
        <Health
          label="Webhooks"
          tone={data.webhooks.configured ? 'ok' : ''}
          value={data.webhooks.configured ? 'On' : 'Not set up'}
          note={data.webhooks.configured ? `${data.webhooks.receivedLastDay} in the last day, last ${ago(data.webhooks.lastReceivedAt)}` : 'Optional. The poller finds tags within 30 seconds without them'}
        />
        <Health
          label="Credential store"
          tone={data.credentialStore === 'unlocked' ? 'ok' : 'bad'}
          value={data.credentialStore === 'unlocked' ? 'Unlocked' : 'Locked'}
          note={`${plural(data.credentials.filter((entry) => entry.stored).length, 'credential')} stored`}
        />
        <Health
          label="Spend today"
          tone={overCap ? 'bad' : 'ok'}
          value={cap === null ? money(data.spendTodayUsd) : `${money(data.spendTodayUsd)} of ${money(cap)}`}
          note={overCap ? `Daily cap reached: new jobs wait until tomorrow (${data.timeZone})` : cap === null ? 'No daily cap set' : 'Estimated at API rates'}
        >
          <DayZoneNote zone={data.timeZone} />
        </Health>
        <Health label="Audit log" {...auditHealth(data.audit)} />
        <SlackButtons view={data.slack} />
      </section>
      <Validation />
      <ClaudeModels />
      <PlanTypes view={data.planTypes} />
      <section className="card stack" aria-label="Credentials">
        <h2>Credentials</h2>
        <div className="scroll">
          <table className="t">
            <thead>
              <tr>
                <th scope="col">Credential</th>
                <th scope="col">State</th>
                <th scope="col">Ends in</th>
                <th scope="col">Stored</th>
                <th scope="col">Expires</th>
              </tr>
            </thead>
            <tbody>
              {data.credentials.map((entry) => (
                <tr key={entry.name}>
                  <td>{credentialLabel(entry.name)}</td>
                  <td>
                    <Pill tone={!entry.stored ? '' : entry.readable ? 'ok' : 'bad'}>{!entry.stored ? 'Not stored' : entry.readable ? 'Stored' : 'Cannot be read'}</Pill>
                  </td>
                  <td className="mono">{entry.hint ? `…${entry.hint}` : '–'}</td>
                  <td className="muted">{when(entry.updatedAt)}</td>
                  <td className="muted">
                    {entry.expiresAt === null ? '–' : new Date(entry.expiresAt).toISOString().slice(0, 10)} {expiry(entry.expiresAt) && <Pill tone={expiry(entry.expiresAt)!.tone}>{expiry(entry.expiresAt)!.text}</Pill>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted">
          Store, replace and test them on the <a href="#/credentials">Credentials</a> screen. Their values are never shown.
        </p>
      </section>
      <section className="card stack" aria-label="Queue">
        <div className="row between">
          <div>
            <h2>Queue</h2>
            {data.paused && <p className="muted">Paused: tagged work items are still queued, but no new job starts. Running jobs carry on.</p>}
          </div>
          <button type="button" className={data.paused ? 'btn primary' : 'btn'} {...pause.gate()} onClick={() => void pause.post({ paused: !data.paused }, reload)}>
            {data.paused ? 'Resume the queue' : 'Pause new jobs'}
          </button>
        </div>
        <ErrorNote error={action.error} />
        <DrainControl drain={data.drain} running={data.queue.filter((job) => job.status === 'running').length} timeZone={data.timeZone} reload={reload} />
        <JobTable jobs={data.queue} empty="Nothing is running or waiting." last="Waiting since" lastValue={(job) => (job.status === 'running' && job.waiting ? `Waiting ${duration(Date.now() - job.waiting.since)}, with no worker slot` : job.status === 'running' ? `Running ${duration(job.startedAt ? Date.now() - job.startedAt : null)}` : data.drain ? `Held for the drain, queued ${when(job.createdAt)}` : job.notBefore ? `Retries ${when(job.notBefore)}` : when(job.createdAt))} />
      </section>
      <section className="card stack" aria-label="Recent problems">
        <h2>Recent problems</h2>
        <JobTable jobs={data.problems} empty="No failed jobs." last="What happened" lastValue={(job) => job.error?.split('\n')[0] ?? '–'} />
      </section>
    </main>
  );
}

function Health({ label, tone, value, note, children }: { label: string; tone: Tone; value: string; note: string; /** Anything more the card says, under its note. */ children?: ReactNode }) {
  return (
    <div className="card" role="group" aria-label={label}>
      <div className="k">{label}</div>
      <div style={{ margin: '6px 0' }}>
        <Pill tone={tone}>{value}</Pill>
      </div>
      <div className="muted">{note}</div>
      {children}
    </div>
  );
}

function JobTable({ jobs, empty, last, lastValue }: { jobs: JobView[]; empty: string; last: string; lastValue: (job: JobView) => string }) {
  if (jobs.length === 0) {
    return <p className="muted">{empty}</p>;
  }
  return (
    <div className="scroll">
      <table className="t">
        <thead>
          <tr>
            <th scope="col">Job</th>
            <th scope="col">Work item</th>
            <th scope="col">Stage</th>
            <th scope="col">Status</th>
            <th scope="col">{last}</th>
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
                {workItemLabel(job.workItemType, job.workItemId)} {job.workItemTitle ?? ''}
                <ReferenceSuitePill runId={job.referenceRunId} />
                <div className="muted">
                  {job.project} / {job.repo}
                </div>
              </td>
              <td>{stageLabel(job.stage)}</td>
              <td>
                <Pill tone={jobStatusTone(job)}>{jobStatusLabel(job)}</Pill>
              </td>
              <td className="muted anywhere">
                {lastValue(job)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
