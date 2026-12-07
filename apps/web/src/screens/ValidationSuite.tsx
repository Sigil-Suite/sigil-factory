// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { parseReferenceFieldLines, REFERENCE_KIND_WORDS, REFERENCE_WORK_ITEM_KINDS, referenceRunHref, type ReferenceFields, type ReferenceSuiteLiveView, type ReferenceSuitePlanView, type ReferenceWorkItemKind, type SettingsView } from '@sigil-factory/shared';
import { useState, type FormEvent } from 'react';
import { when } from '../format.js';
import { useResource } from '../resource.js';
import { ErrorNote, Info, Pill, useAction } from '../ui.js';

const RUN_HELP =
  'Runs the reference suite in the chosen repo, as the admin command reference-suite does: it sets the repo up for the suite, creates its work items, waits on the factory’s jobs, and cleans up after itself. It needs the factory running, spends real money on Claude, and takes the better part of an hour. Only repos the factory has switched on are offered. Its report is kept with the run, and its changes are recorded in the audit log under your name.';

const FIELDS_HELP =
  'Fields the suite sets on each work item it creates, besides its own: those your organization’s process requires, such as a custom field on Bug. One a line, as the field’s reference name, an equals sign and the value: Custom.Team=Platform. The plan names any field a type requires that is not given here. The command line’s --requirement-field and --bug-field do the same.';

/** The repos a run may be started in: those switched on, in projects switched on. */
const switchedOn = (settings: SettingsView) => settings.projects.filter((project) => project.enabled).flatMap((project) => project.repos.filter((repo) => repo.enabled).map((repo) => ({ project: project.name, repo: repo.name })));

/**
 * The reference suite run from the dashboard: the run this service started, while it goes and
 * after it ends, with what it has said and a Cancel button; and, while none is going, a form to
 * start one in a repo the factory has switched on, which shows the suite's plan first. Starting
 * and cancelling are an administrator's; anyone else sees the buttons held back, with why.
 */
export function SuiteRunner({ reloadRuns }: { reloadRuns: () => void }) {
  const { data, error, reload } = useResource<ReferenceSuiteLiveView>('/api/validation/current', 5_000);
  const run = data?.run ?? null;
  const going = run !== null && run.state !== 'finished';
  const reloadAll = () => {
    reload();
    reloadRuns();
  };
  return (
    <>
      <ErrorNote error={error} />
      {run && <CurrentRun run={run} reload={reloadAll} />}
      {data && !going && <StartRun started={reloadAll} />}
    </>
  );
}

type LiveRun = NonNullable<ReferenceSuiteLiveView['run']>;

function CurrentRun({ run, reload }: { run: LiveRun; reload: () => void }) {
  const action = useAction('The run could not be cancelled.');
  const cancel = action.to('/api/validation/cancel');
  const going = run.state !== 'finished';
  const label = going ? 'Run from the dashboard' : 'Last run from the dashboard';
  return (
    <section className="card stack" aria-label={label}>
      <div className="row between">
        <div className="row">
          {run.state === 'running' && <Pill tone="run">Running</Pill>}
          {run.state === 'cancelling' && <Pill tone="wait">Cancelling</Pill>}
          {run.state === 'finished' && <Pill tone={run.exitCode === 0 ? 'ok' : 'bad'}>{run.exitCode === 0 ? 'Passed' : run.cancelledBy ? 'Cancelled' : 'Did not pass'}</Pill>}
          <strong>
            {label} in {run.project} / {run.repo}
          </strong>
        </div>
        {going && (
          <button type="button" className="btn" aria-label={`Cancel the run in ${run.project} / ${run.repo}`} {...cancel.gate(run.state === 'cancelling')} onClick={() => void cancel.post({}, reload)}>
            Cancel the run
          </button>
        )}
      </div>
      <p className="muted">
        Started {when(run.startedAt)} by {run.startedBy}
        {run.finishedAt !== null ? `, ended ${when(run.finishedAt)}` : ''}
        {run.cancelledBy ? `; cancelled by ${run.cancelledBy}` : ''}.{' '}
        {run.runId && run.finishedAt !== null && run.exitCode !== null && (
          <a href={referenceRunHref(run.runId)} aria-label={`Run ${run.runId}`}>
            See run {run.runId}
          </a>
        )}
      </p>
      <ErrorNote error={action.error} />
      <pre className="code transcript-body" aria-label={`What the run in ${run.project} / ${run.repo} has said`}>
        {run.lines.join('\n') || 'Nothing yet.'}
      </pre>
    </section>
  );
}

function StartRun({ started }: { started: () => void }) {
  const action = useAction('The run could not be started.');
  const planning = action.to('/api/validation/plan');
  const start = action.to('/api/validation/start');
  const settings = useResource<SettingsView>('/api/settings', 0);
  const [chosen, setChosen] = useState('');
  const [minutes, setMinutes] = useState('60');
  const [keep, setKeep] = useState(false);
  const [fieldText, setFieldText] = useState<Record<ReferenceWorkItemKind, string>>({ requirement: '', bug: '' });
  const [plan, setPlan] = useState<ReferenceSuitePlanView | null>(null);

  const repos = settings.data ? switchedOn(settings.data) : [];
  const target = repos.find((each) => key(each) === chosen) ?? null;
  const timeoutMinutes = Number(minutes);
  const offered = !planning.offer().disabled;
  const choose = (value: string) => {
    setChosen(value);
    setPlan(null);
    action.setError(null);
  };
  const showPlan = (event: FormEvent) => {
    event.preventDefault();
    if (!target) {
      action.setError('Choose the repo to run the suite in.');
      return;
    }
    if (!Number.isInteger(timeoutMinutes) || timeoutMinutes < 1 || timeoutMinutes > 1440) {
      action.setError('The time limit is a whole number of minutes, from 1 to 1440.');
      return;
    }
    const fields: ReferenceFields = { requirement: [], bug: [] };
    for (const kind of REFERENCE_WORK_ITEM_KINDS) {
      const parsed = parseReferenceFieldLines(kind, fieldText[kind]);
      if (!parsed.ok) {
        action.setError(`Fields for each ${REFERENCE_KIND_WORDS[kind].noun}: ${parsed.problem}`);
        return;
      }
      fields[kind] = parsed.values;
    }
    void planning.post<ReferenceSuitePlanView>({ ...target, timeoutMinutes, fields }, setPlan);
  };
  const editFields = (kind: ReferenceWorkItemKind, text: string) => {
    setFieldText((before) => ({ ...before, [kind]: text }));
    setPlan(null);
  };
  const ready = plan !== null && plan.problems.length === 0 && plan.blocked === null && target !== null && plan.project === target.project && plan.repo === target.repo;
  // The run starts as it was planned: with the time limit and the fields the plan was made with.
  const go = () => void start.post({ ...target, timeoutMinutes: plan?.timeoutMinutes, fields: plan?.fields, keep }, () => {
    setPlan(null);
    started();
  });

  return (
    <section className="card stack" aria-label="Run the suite">
      <div className="titled">
        <h2>Run the suite</h2>
        <Info about="Running the suite">{RUN_HELP}</Info>
      </div>
      <ErrorNote error={settings.error} />
      {offered && settings.data && repos.length === 0 && <p className="muted">No repo is switched on, so there is nowhere to run the suite. Switch one on in Settings.</p>}
      <form className="row end" aria-label="The suite’s plan" onSubmit={showPlan}>
        {offered && repos.length > 0 && (
          <>
            <label className="field">
              Repo for the suite
              <select value={chosen} {...planning.offer()} onChange={(event) => choose(event.target.value)}>
                <option value="">Choose a repo</option>
                {repos.map((each) => (
                  <option key={key(each)} value={key(each)}>
                    {each.project} / {each.repo}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Minutes each case may take
              <input type="text" inputMode="numeric" value={minutes} {...planning.offer()} onChange={(event) => { setMinutes(event.target.value); setPlan(null); }} />
            </label>
            <div className="titled">
              <span className="muted">Fields the organization requires</span>
              <Info about="Fields for the suite’s work items">{FIELDS_HELP}</Info>
            </div>
            {REFERENCE_WORK_ITEM_KINDS.map((kind) => (
              <label className="field" key={kind}>
                Fields for each {REFERENCE_KIND_WORDS[kind].noun}
                <textarea rows={2} placeholder="Custom.Team=Platform" value={fieldText[kind]} {...planning.offer()} onChange={(event) => editFields(kind, event.target.value)} />
              </label>
            ))}
          </>
        )}
        <button type="submit" className="btn" {...planning.gate(offered && repos.length === 0)}>
          Show the plan
        </button>
      </form>
      {plan && (
        <div className="stack" role="region" aria-label={`The plan for ${plan.project} / ${plan.repo}`}>
          <pre className="code transcript-body">{plan.text}</pre>
          {plan.problems.length > 0 && (
            <div role="alert" className="alert">
              <p>The suite cannot run as things are:</p>
              <ul>
                {plan.problems.map((problem) => (
                  <li key={problem}>{problem}</li>
                ))}
              </ul>
            </div>
          )}
          {plan.blocked && (
            <p role="alert" className="alert">
              {plan.blocked}
            </p>
          )}
          <div className="row end">
            <label className="row gap-6">
              <input type="checkbox" checked={keep} {...start.offer(!ready)} onChange={(event) => setKeep(event.target.checked)} />
              Leave the pull requests open
            </label>
            <button type="button" className="btn primary" aria-label={`Start the run in ${plan.project} / ${plan.repo}`} {...start.gate(!ready)} onClick={go}>
              Start the run
            </button>
          </div>
        </div>
      )}
      <ErrorNote error={action.error} />
    </section>
  );
}

const key = (each: { project: string; repo: string }) => JSON.stringify([each.project, each.repo]);
