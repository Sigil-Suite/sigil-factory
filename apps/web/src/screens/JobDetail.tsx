// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { memoryWords, roleRefusal, STAGES, type AgentTold, type JobDetailView, type JobEventView, type JobHoldoutView, type JobView, type Stage, workItemInSentence, workItemLabel } from '@sigil-factory/shared';
import { useEffect, useMemo, useState } from 'react';
import { count, duration, errorParts, jobStatusLabel, jobStatusTone, money, planRows, plural, shortId, STAGE_LABELS, stageLabel, startedBy, waitingText, when, type PlanRow } from '../format.js';
import { Markdown } from '../markdown-view.js';
import { SavedRecord, useRecordExports } from '../records.js';
import { useResource } from '../resource.js';
import { pluginsNotLoaded, ranUnsandboxed, toTranscript, type TranscriptEntry } from '../transcript.js';
import { ErrorNote, Info, Pill, ReferenceSuitePill, Titled, useAction, useRole } from '../ui.js';
import { FeatureRunLink } from './FeatureRun.js';

const clock = (timestamp: number) => new Date(timestamp).toLocaleTimeString('en-GB', { hour12: false });

/**
 * Follows a job's event stream. Events arrive as the agent works; the job itself is
 * sent again whenever its status, turns or cost change. A dropped connection is
 * reopened from the last event seen.
 */
function useJobStream(id: string, onJob: (job: JobView) => void): { events: JobEventView[]; live: boolean } {
  const [events, setEvents] = useState<JobEventView[]>([]);
  const [live, setLive] = useState(false);

  useEffect(() => {
    setEvents([]);
    let closed = false;
    let lastSeq = 0;
    let source: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;

    const open = () => {
      source = new EventSource(`/api/jobs/${encodeURIComponent(id)}/stream?after=${lastSeq}`);
      source.onopen = () => setLive(true);
      source.addEventListener('event', (message) => {
        const event = JSON.parse((message as MessageEvent<string>).data) as JobEventView;
        if (event.seq > lastSeq) {
          lastSeq = event.seq;
          setEvents((current) => [...current, event]);
        }
      });
      source.addEventListener('job', (message) => onJob(JSON.parse((message as MessageEvent<string>).data) as JobView));
      source.addEventListener('end', () => {
        closed = true;
        setLive(false);
        source?.close();
      });
      source.onerror = () => {
        source?.close();
        setLive(false);
        if (!closed) {
          retry = setTimeout(open, 3_000);
        }
      };
    };
    open();
    return () => {
      closed = true;
      source?.close();
      if (retry) {
        clearTimeout(retry);
      }
    };
    // onJob is a state setter, the same function for the life of the screen.
  }, [id, onJob]);

  return { events, live };
}

export function JobDetail({ id }: { id: string }) {
  const path = `/api/jobs/${encodeURIComponent(id)}`;
  const detail = useResource<JobDetailView>(path, 0);
  const [update, setUpdate] = useState<JobView | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [allOpen, setAllOpen] = useState(false);
  const [nextStage, setNextStage] = useState<Stage>('plan');
  // True from an accepted cancel until the job is read again, so Cancel cannot be pressed twice in between.
  const [cancelSent, setCancelSent] = useState(false);
  const action = useAction('The action failed.');
  const { setError } = action;
  const cancel = action.to(`${path}/cancel`);
  const retry = action.to(`${path}/retry`);
  const start = action.to('/api/work-items/start');
  const records = useRecordExports();
  const { events, live } = useJobStream(id, setUpdate);
  const transcript = useMemo(() => toTranscript(events), [events]);
  // Retention keeps what the job pinned or was given of a plan's sources with its record: a removed transcript may still show those.
  const keptSources = events.some((event) => event.type === 'sources');

  useEffect(() => {
    setUpdate(null);
    setOpen({});
    setAllOpen(false);
    setError(null);
  }, [id, setError]);

  // The reload after a cancel has landed, with the job or with the reason it could not be read.
  useEffect(() => setCancelSent(false), [detail.data, detail.error]);

  // What a job wrote or built from, such as its plan, is known once it has finished, and only the full read carries it: read it again then.
  const endedLive = update?.id === id && update.status !== 'queued' && update.status !== 'running';
  const loadedActive = detail.data?.status === 'queued' || detail.data?.status === 'running';
  const { reload } = detail;
  useEffect(() => {
    if (endedLive && loadedActive) {
      reload();
    }
  }, [endedLive, loadedActive, reload]);

  if (!detail.data) {
    return (
      <main className="wrap">
        <p className="muted">
          <a href="#/">Jobs</a> / {shortId(id)}
        </p>
        {detail.error ? <ErrorNote error={detail.error} /> : <p className="muted">Loading the job.</p>}
      </main>
    );
  }
  const job: JobDetailView = { ...detail.data, ...(update && update.id === id ? update : {}) };
  const active = job.status === 'queued' || job.status === 'running';

  const showJob = (job: JobView) => {
    window.location.hash = `#/jobs/${encodeURIComponent(job.id)}`;
  };
  const retryJob = () =>
    void retry.post<{ job?: JobView }>(undefined, (result) => {
      if (result.job) {
        showJob(result.job);
        return;
      }
      // The server accepted the retry without naming the job it started, so there is nowhere to go.
      setError('The retry was accepted, but the server did not say which job it started. Look for the new job on the work item’s page.');
      detail.reload();
    });
  const cancelJob = () =>
    void cancel.post(undefined, () => {
      setCancelSent(true);
      detail.reload();
    });
  const startStage = () => void start.post<{ job: JobView }>({ project: job.project, workItemId: job.workItemId, stage: nextStage }, (result) => showJob(result.job));

  const isOpen = (entry: TranscriptEntry) => open[entry.key] ?? allOpen;
  /** How much of a limit is used, in per cent. Nothing when there is no limit. */
  const share = (value: number, limit: number | null) => (limit && limit > 0 ? Math.min(100, Math.round((value / limit) * 100)) : 0);
  const turnsText = `${job.numTurns} of ${job.maxTurns}`;
  const costText = job.maxCostUsd ? `${money(job.costUsd)} of ${money(job.maxCostUsd)}` : money(job.costUsd);

  return (
    <main className="wrap">
      <p className="muted">
        <a href="#/">Jobs</a> / {shortId(job.id)}
      </p>
      <div className="row between">
        <div className="stack gap-8 shrink">
          <h1>
            {stageLabel(job.stage)}: {job.workItemTitle ?? workItemLabel(job.workItemType, job.workItemId)}
          </h1>
          <div className="row">
            <Pill tone={jobStatusTone(job)}>{job.status === 'queued' && job.notBefore ? `Waiting to retry at ${when(job.notBefore)}` : jobStatusLabel(job)}</Pill>
            <Pill>
              {job.workItemUrl ? (
                <a href={job.workItemUrl} target="_blank" rel="noreferrer">
                  {workItemLabel(job.workItemType, job.workItemId)}
                </a>
              ) : (
                workItemLabel(job.workItemType, job.workItemId)
              )}
            </Pill>
            <Pill>
              {job.project} / {job.repo}
            </Pill>
            {job.featureRun && (
              <Pill>
                <FeatureRunLink job={job} />
              </Pill>
            )}
            <ReferenceSuitePill runId={job.referenceRunId} />
            {ranUnsandboxed(events) && <Pill tone="bad">Ran without a sandbox</Pill>}
            {pluginsNotLoaded(events) && <Pill tone="bad">Plugins not loaded</Pill>}
            <span className="muted">
              {startedBy(job).sentence}
            </span>
          </div>
        </div>
        <div className="row end">
          {!active && (
            <form
              className="row end"
              onSubmit={(event) => {
                event.preventDefault();
                startStage();
              }}
            >
              <label className="field">
                Run a stage on this work item
                <select value={nextStage} onChange={(event) => setNextStage(event.target.value as Stage)}>
                  {STAGES.map((stage) => (
                    <option key={stage} value={stage}>
                      {STAGE_LABELS[stage]}
                    </option>
                  ))}
                </select>
              </label>
              <button type="submit" className="btn primary" {...start.gate()}>
                Start
              </button>
            </form>
          )}
          {!active && job.status !== 'succeeded' && (
            <button type="button" className="btn" {...retry.gate()} onClick={retryJob}>
              Retry
            </button>
          )}
          {!active && (
            <a className="btn" href={`/api/jobs/${encodeURIComponent(job.id)}/export`} download title="The job, its provenance and its whole transcript, as JSON">
              Download record
            </a>
          )}
          <button
            type="button"
            className="btn"
            {...records.sender.gate()}
            aria-label={`Export the record of ${workItemInSentence(job.workItemType, job.workItemId)}`}
            onClick={() => records.exportRecord({ project: job.project, workItemId: job.workItemId })}
          >
            Export work item record
          </button>
          {job.pullRequestId !== null && (
            <button
              type="button"
              className="btn"
              {...records.sender.gate()}
              aria-label={`Export the record of pull request ${job.pullRequestId}`}
              onClick={() => records.exportRecord({ project: job.project, repo: job.repo, pullRequestId: job.pullRequestId! })}
            >
              Export pull request record
            </button>
          )}
          {active && (
            <button type="button" className="btn danger" {...cancel.gate(cancelSent)} onClick={cancelJob}>
              Cancel job
            </button>
          )}
        </div>
      </div>
      <ErrorNote error={action.error} />
      <ErrorNote error={records.action.error} />
      <SavedRecord saved={records.saved} />
      {job.status === 'running' && job.waiting && (
        <p role="status" aria-label="What the job is waiting for" className="card row">
          <span>{waitingText(job.waiting)}</span>
          <Info about="Waiting for the pipeline run">
            The review’s agent has finished. The factory posts the review once the pull request’s pipeline run of the commit it reviewed has finished, so that the review says what the run came to: a run that failed is a finding. While it waits the job takes no worker slot, so another job can start. The longest it waits, counted from when the review started, is the setting “Longest a review waits for the pull request’s pipeline”; a run still going then is reported as no result yet. Cancel job ends the wait at once, and nothing is posted.
          </Info>
        </p>
      )}
      {job.error && <WhyItEnded key={`why-${job.id}`} error={job.error} stopped={job.status === 'cancelled'} />}
      {job.holdoutOutputKept && <HoldoutOutputCard key={`holdout-${job.id}`} jobId={job.id} />}
      <div className="detail-grid">
        <section className="card stack shrink">
          <div className="row between">
            <div className="row">
              <h2>Transcript</h2>
              {transcript.some((entry) => entry.kind === 'Thinking') && (
                <Info about="Thinking">
                  A Thinking line is Claude’s summary of the agent’s reasoning, which came before the answer or tool call below it: why it did what it did. It is a summary, not the model’s raw reasoning. It is kept, redacted and removed with the rest of the transcript, and goes with it into the job’s record.
                </Info>
              )}
            </div>
            <div className="row">
              {live && <Pill tone="run">Live</Pill>}
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setAllOpen(!allOpen);
                  setOpen({});
                }}
              >
                {allOpen ? 'Collapse all' : 'Expand all'}
              </button>
            </div>
          </div>
          {job.transcriptRemovedAt ? (
            <p role="note">
              This job’s transcript was removed under the retention policy on {when(job.transcriptRemovedAt)}.{' '}
              {keptSources ? 'The job’s record, its cost, its outcome and what it pinned or was given of its plan’s sources are kept.' : 'The job’s record, its cost and its outcome are kept.'}
            </p>
          ) : (
            transcript.length === 0 && <p className="muted">{job.status === 'queued' ? 'The job has not started yet.' : active ? 'Waiting for the agent’s first message.' : 'This job recorded no messages.'}</p>
          )}
          <ol className="plain stack gap-10" aria-label="Transcript lines">
            {transcript.map((entry) => (
              <li key={entry.key} className="transcript-entry">
                <div className="row">
                  <span className="mono muted">{clock(entry.createdAt)}</span>
                  <Pill tone={entry.tone}>{entry.kind}</Pill>
                  <span className={entry.kind === 'Tool call' ? 'mono grow shrink anywhere' : 'grow shrink anywhere'}>
                    {entry.title}
                  </span>
                  {/* A command that ran and did not return 0: a fact about the call, in the plain tone, not a failure of it. */}
                  {entry.note && <Pill>{entry.note}</Pill>}
                  {entry.body !== undefined && (
                    <button type="button" className="btn" aria-expanded={isOpen(entry)} aria-label={`${isOpen(entry) ? 'Hide' : 'Show'} the ${entry.kind.toLowerCase()}: ${entry.title}`} onClick={() => setOpen({ ...open, [entry.key]: !isOpen(entry) })}>
                      {isOpen(entry) ? 'Hide' : 'Show'}
                    </button>
                  )}
                </div>
                {/* What the agent wrote is Markdown, drawn as such; the factory's own lines are plain text. */}
                {entry.text && (entry.kind === 'Assistant' ? <Markdown text={entry.text} className="transcript-text" /> : <p className="transcript-text">{entry.text}</p>)}
                {/* The summary of the agent's thinking is prose, shown muted: why it did what follows, not what it did. */}
                {entry.body !== undefined && isOpen(entry) && entry.kind === 'Thinking' && <Markdown text={entry.body} className="transcript-text transcript-thinking" />}
                {entry.body !== undefined && isOpen(entry) && entry.kind !== 'Thinking' && (
                  <pre className="code transcript-body">
                    {entry.body}
                  </pre>
                )}
              </li>
            ))}
          </ol>
        </section>
        <aside className="stack gap-16">
          <section className="card" aria-label="Run">
            <h2>Run</h2>
            <dl className="kv">
              <dt>Stage</dt>
              <dd>{stageLabel(job.stage)}</dd>
              <dt>Model</dt>
              <dd className="mono">{job.model ?? '–'}</dd>
              <dt>Started</dt>
              <dd>{job.startedAt ? when(job.startedAt) : 'Waiting'}</dd>
              <dt>Duration</dt>
              <dd>{duration(job.durationMs ?? (job.startedAt && active ? Date.now() - job.startedAt : null))}</dd>
              <dt>Peak memory</dt>
              <dd>{job.peakMemoryMb === null ? 'Not measured' : memoryWords(job.peakMemoryMb)}</dd>
              <dt>CPU time</dt>
              <dd>{job.cpuSeconds === null ? 'Not measured' : `${job.cpuSeconds.toFixed(1)} s`}</dd>
              <dt>Session</dt>
              <dd className="mono">{job.sessionId ? job.sessionId.slice(0, 8) : '–'}</dd>
              <dt>Prompt</dt>
              <dd className="mono">{job.promptVersion ?? '–'}</dd>
              <dt>Commit</dt>
              <dd className="mono">{job.repoCommit ? job.repoCommit.slice(0, 8) : '–'}</dd>
              {job.rerun && (
                <>
                  <dt>Rerun</dt>
                  <dd>
                    {job.rerun.feedbackComments === 0
                      ? 'With feedback: no new comments'
                      : `With feedback from ${plural(job.rerun.feedbackComments, 'comment')}`}
                    {'. '}
                    {job.rerun.previousJobId ? (
                      <a href={`#/jobs/${encodeURIComponent(job.rerun.previousJobId)}`}>Previous {stageLabel(job.stage).toLowerCase()} job</a>
                    ) : (
                      'The previous job is no longer on record.'
                    )}
                  </dd>
                </>
              )}
            </dl>
            <div className="spaced">
              <div className="row between">
                <span className="muted">Turns</span>
                <span>{turnsText}</span>
              </div>
              <div className="track" role="progressbar" aria-label="Turns used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={share(job.numTurns, job.maxTurns)} aria-valuetext={turnsText}>
                <div className="fill" style={{ width: `${share(job.numTurns, job.maxTurns)}%` }} />
              </div>
            </div>
            <div className="spaced">
              <div className="row between">
                <span className="muted">Estimated cost</span>
                <span>{costText}</span>
              </div>
              <div className="track" role="progressbar" aria-label="Estimated cost used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={share(job.costUsd, job.maxCostUsd)} aria-valuetext={job.maxCostUsd ? costText : `${costText}, no limit`}>
                <div className="fill" style={{ width: `${share(job.costUsd, job.maxCostUsd)}%` }} />
              </div>
            </div>
          </section>
          <AgentToldCard key={job.id} told={job.told} />
          <section className="card" aria-label="Tokens">
            <h2>Tokens</h2>
            <dl className="kv">
              <dt>Input</dt>
              <dd>{count(job.inputTokens)}</dd>
              <dt>Output</dt>
              <dd>{count(job.outputTokens)}</dd>
              <dt>Cache read</dt>
              <dd>{count(job.cacheReadTokens)}</dd>
              <dt>Cache write</dt>
              <dd>{count(job.cacheWriteTokens)}</dd>
            </dl>
          </section>
          <section className="card" aria-label="Outputs">
            <h2>Outputs</h2>
            <dl className="kv">
              <dt>Branch</dt>
              <dd className="mono">{job.branch ?? '–'}</dd>
              <dt>Pull request</dt>
              <dd>
                {job.pullRequestId === null ? (
                  '–'
                ) : job.pullRequestUrl ? (
                  <a href={job.pullRequestUrl} target="_blank" rel="noreferrer">
                    #{job.pullRequestId}
                  </a>
                ) : (
                  `#${job.pullRequestId}`
                )}
              </dd>
              {planRows(job).map((row) => (
                <PlanRowView key={row.label} row={row} />
              ))}
              <dt>Work item</dt>
              <dd>{job.status !== 'succeeded' ? '–' : job.workItemUrl ? <a href={job.workItemUrl} target="_blank" rel="noreferrer">Comment posted</a> : 'Comment posted'}</dd>
            </dl>
          </section>
        </aside>
      </div>
    </main>
  );
}

/** One row of the Outputs card naming a plan's work item, linked to it when its page is known. */
function PlanRowView({ row }: { row: PlanRow }) {
  return (
    <>
      <dt>{row.label}</dt>
      <dd>
        {row.url ? (
          <a href={row.url} target="_blank" rel="noreferrer">
            {row.text}
          </a>
        ) : (
          row.text
        )}
      </dd>
    </>
  );
}

/**
 * The whole output of the repo's holdout suite, which failed the job's change. The job's error
 * says only that it failed, so that no agent learns the suite from it; the output is for
 * operators and administrators, by the same rule the server reads it by (`roleRefusal`), and
 * a viewer is told so. Folded until asked for, and read from the server only then.
 */
/**
 * Why a job failed or stopped: the error's opening always shown, and the rest of it, most often
 * a command's output, behind a button, wrapped and held to a height of its own when shown.
 */
function WhyItEnded({ error, stopped }: { error: string; stopped: boolean }) {
  const [open, setOpen] = useState(false);
  const { opening, rest } = useMemo(() => errorParts(error), [error]);
  const title = `Why it ${stopped ? 'stopped' : 'failed'}`;
  return (
    <section className="card problem stack gap-8" aria-label={title}>
      <div className="row between">
        <h2>{title}</h2>
        {rest !== '' && (
          <button type="button" className="btn" aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} the rest of why it ${stopped ? 'stopped' : 'failed'}`} onClick={() => setOpen(!open)}>
            {open ? 'Hide the rest' : 'Show the rest'}
          </button>
        )}
      </div>
      <p className="pre">{opening}</p>
      {open && (
        <pre className="code transcript-body" aria-label={`The rest of why it ${stopped ? 'stopped' : 'failed'}`}>
          {rest}
        </pre>
      )}
    </section>
  );
}

function HoldoutOutputCard({ jobId }: { jobId: string }) {
  const role = useRole();
  const path = `/api/jobs/${encodeURIComponent(jobId)}/holdout`;
  const refusal = roleRefusal(role, 'GET', path);
  const [open, setOpen] = useState(false);
  return (
    <section className="card stack gap-8" aria-label="Holdout suite output">
      <div className="row between">
        <Titled
          title="Holdout suite output"
          about="The holdout suite is a repo's scenario tests kept outside the repo, where no agent can read them. This job's change failed it, so nothing was pushed. The work item, the job's error and every later run are told only that it failed, its exit code and the failing scenarios; what its commands printed is kept here, for operators and administrators."
        />
        {refusal === null && (
          <button type="button" className="btn" aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} the holdout suite's output`} onClick={() => setOpen(!open)}>
            {open ? 'Hide' : 'Show'}
          </button>
        )}
      </div>
      {refusal !== null ? (
        <p className="muted" role="note">
          Only operators and administrators can read the holdout suite's output.
        </p>
      ) : open ? (
        <HoldoutOutput path={path} />
      ) : (
        <p className="muted">What the holdout commands printed, which is not to be passed on to an agent.</p>
      )}
    </section>
  );
}

function HoldoutOutput({ path }: { path: string }) {
  const holdout = useResource<JobHoldoutView>(path, 0);
  if (holdout.error) {
    return <ErrorNote error={holdout.error} />;
  }
  return holdout.data ? (
    <pre className="code transcript-body" aria-label="What the holdout commands printed">
      {holdout.data.output}
    </pre>
  ) : (
    <p className="muted">Loading the output.</p>
  );
}

/**
 * What the job's agent was told, exactly as it was given: the instructions added to Claude
 * Code's system prompt, which hold the stage's prompt and the guidance of every level, and
 * the task message. Folded until asked for: both are long.
 */
function AgentToldCard({ told }: { told: AgentTold }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="card stack gap-8" aria-label="What the agent was told">
      <div className="row between">
        <h2>What the agent was told</h2>
        {told.kept && (
          <button type="button" className="btn" aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} what the agent was told`} onClick={() => setOpen(!open)}>
            {open ? 'Hide' : 'Show'}
          </button>
        )}
      </div>
      {!told.kept ? (
        <p className="muted">{told.why}</p>
      ) : !open ? (
        <p className="muted">The instructions added to Claude Code’s system prompt, with the guidance of every level, and the task message, exactly as they were given.</p>
      ) : (
        <>
          <h3>Instructions</h3>
          {told.instructions ? (
            <>
              <p className="muted mono anywhere">SHA-256 {told.instructions.sha256}</p>
              <pre className="code transcript-body">
                {told.instructions.text}
              </pre>
            </>
          ) : (
            <p className="muted">None: the agent had Claude Code’s system prompt alone.</p>
          )}
          <h3>Task</h3>
          <p className="muted mono anywhere">SHA-256 {told.task.sha256}</p>
          <pre className="code transcript-body">
            {told.task.text}
          </pre>
        </>
      )}
    </section>
  );
}
