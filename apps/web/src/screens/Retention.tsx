// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import {
  auditHeldBackText,
  RETENTION_KINDS,
  RETENTION_LABELS,
  retentionCountsText,
  retentionCountText,
  retentionHoldText,
  retentionPeriodProblem,
  type RetentionApplied,
  type RetentionKind,
  type RetentionPreview,
  type RetentionView,
} from '@sigil-factory/shared';
import { useState, type FormEvent } from 'react';
import { plural, when } from '../format.js';
import { useResource } from '../resource.js';
import { ErrorNote, Titled, useAction, useDraft, useTypingHint, type Sender } from '../ui.js';

const KINDS: Record<RetentionKind, { title: string; help: string }> = {
  transcripts: {
    title: 'Transcripts',
    help: 'Every message and tool call of a job. The job itself stays, with its cost and outcome and the lines of its plan’s sources that it pinned or was given, and its page says that the transcript was removed.',
  },
  jobs: {
    title: 'Job records',
    help: 'Whole jobs that have finished, with their transcripts. A job that is queued or running is never removed. Removed jobs no longer appear under Jobs or Work items, or count in Analytics.',
  },
  webhooks: {
    title: 'Webhook deliveries',
    help: 'The record of each notification received from Azure DevOps, which the Health screen counts.',
  },
  audit: {
    title: 'Audit log',
    help: 'What people and the factory did. When entries are removed, a new entry records how many there were and the days they covered. While an audit export folder is set, entries are removed only once they have been exported.',
  },
};

const periodText = (days: number | null) => (days === null ? 'Kept forever.' : `Kept for ${plural(days, 'day')}.`);
/** What a run says of the jobs a retention hold kept back from it. */
const keptBackText = (jobs: number) => `It kept back ${plural(jobs, 'job')} because of retention holds.`;

/** The Retention card on the Settings screen: how long each kind of record is kept, and what applying that now would remove. */
export function Retention() {
  const { data, error, setData } = useResource<RetentionView>('/api/retention', 0);
  const preview = useResource<RetentionPreview>('/api/retention/preview', 0);
  const [applied, setApplied] = useState<string | null>(null);
  const action = useAction();
  const period = action.to('/api/retention');
  const apply = action.to('/api/retention/apply');

  /** Sends a change; what would be removed depends on the periods and on what was just removed, so that is read again. */
  const send = <T,>(sender: Sender, body: unknown, done: (result: T) => void) => {
    setApplied(null);
    return sender.post<T>(body, (result) => {
      done(result);
      preview.reload();
    });
  };

  if (!data) {
    return error ? <ErrorNote error={error} /> : null;
  }
  const wouldRemove = preview.data?.wouldRemove ?? null;
  const applyNow = () =>
    void send<RetentionApplied>(apply, undefined, (result) => {
      setData(result.retention);
      const removed = retentionCountsText(result.removed);
      const held = result.retention.lastRun?.heldByHolds ?? 0;
      setApplied(`${removed ? `Removed: ${removed}.` : 'Nothing was past its period, so nothing was removed.'}${held > 0 ? ` ${keptBackText(held)}` : ''}`);
    });

  return (
    <section className="card stack" aria-label="Retention">
      <div className="stack gap-6">
        <Titled title="Retention" about="How long the factory keeps its records. Everything is kept forever until you set a period. Once a day the factory removes what is older than its period. The jobs and transcripts of the reference suite's run that holds the validated versions are never removed, while other runs' jobs follow the periods and every run's report is kept for good." />
        <p>
          Removal is permanent. If the records may be needed later, export them first: the Jobs and Audit screens each have an export.
        </p>
      </div>
      <ErrorNote error={action.error} />
      {RETENTION_KINDS.map((kind) => (
        <Period
          key={kind}
          kind={kind}
          days={data.periods[kind]}
          minimum={data.minimumDays[kind]}
          wouldRemove={wouldRemove ? wouldRemove[kind] : null}
          heldBack={kind === 'audit' ? (preview.data?.auditHeldBack ?? 0) : 0}
          send={period}
          refuse={action.setError}
          save={(days) => send<RetentionView>(period, { kind, days }, setData)}
        />
      ))}
      {data.notes.length > 0 && (
        <ul className="muted" aria-label="How these periods work together" style={{ margin: 0, paddingLeft: 18 }}>
          {data.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      <div className="stack gap-8 separator">
        <h3>Applying the policy</h3>
        <p className="muted">
          {data.lastRun
            ? `Last applied ${when(data.lastRun.at)}: ${retentionCountsText(data.lastRun.removed) ?? 'nothing'} removed.${data.lastRun.heldByHolds > 0 ? ` ${keptBackText(data.lastRun.heldByHolds)}` : ''}`
            : 'Not applied yet.'}
        </p>
        {preview.data && preview.data.heldByHolds > 0 && <p role="note">{retentionHoldText(preview.data.heldByHolds)} Switch the hold off in General settings, under Records, to let the policy remove them.</p>}
        {preview.error && <p className="muted">What applying it now would remove could not be worked out: {preview.error}</p>}
        {wouldRemove && wouldRemove.workspaces > 0 && (
          <p className="muted">Applying it also removes {retentionCountText('workspaces', wouldRemove.workspaces)}: folders on the server left by jobs that have finished.</p>
        )}
        {applied && <p role="status">{applied}</p>}
        <div>
          <button type="button" className="btn" {...apply.gate()} onClick={applyNow}>
            Apply now
          </button>
        </div>
      </div>
    </section>
  );
}

function Period({
  kind,
  days,
  minimum,
  wouldRemove,
  heldBack,
  send,
  refuse,
  save,
}: {
  kind: RetentionKind;
  days: number | null;
  minimum: number;
  /** Null until the server has counted. */
  wouldRemove: number | null;
  /** Audit entries past the period that wait for the export. */
  heldBack: number;
  send: Sender;
  refuse: (problem: string | null) => void;
  save: (days: number | null) => Promise<boolean>;
}) {
  const stored = days === null ? '' : String(days);
  const [text, setText] = useDraft(stored);
  const label = RETENTION_LABELS[kind];
  const hint = useTypingHint(text.trim() !== stored);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const wanted = text.trim() === '' ? null : Number(text.trim());
    // The same rule the server applies, so a typo is caught before anything is sent.
    const problem = retentionPeriodProblem(kind, wanted);
    if (problem) {
      refuse(`${problem} Nothing was changed.`);
      return;
    }
    void save(wanted);
  };

  return (
    <form onSubmit={submit} className="stack gap-8 separator">
      <Titled as="h3" title={KINDS[kind].title} about={KINDS[kind].help} />
      <p>
        {periodText(days)}
        {days !== null && wouldRemove !== null && ` Applying the policy now would remove ${retentionCountText(kind, wouldRemove)}.`}
        {days !== null && heldBack > 0 && ` ${auditHeldBackText(heldBack)}`}
      </p>
      <div className="row end">
        <label className="field grow">
          Days to keep {label}
          <input type="text" inputMode="numeric" placeholder="Keep forever" value={text} {...send.offer()} onChange={(event) => setText(event.target.value)} className="full" {...hint.box} />
        </label>
        <button type="submit" className="btn" aria-label={`Save how long to keep ${label}`} {...send.gate(text.trim() === stored)}>
          Save
        </button>
      </div>
      {hint.shown && (
        <span className="muted">
          At least {minimum} days. Leave it empty to keep {kind === 'audit' ? 'it' : 'them'} forever.
        </span>
      )}
    </form>
  );
}
