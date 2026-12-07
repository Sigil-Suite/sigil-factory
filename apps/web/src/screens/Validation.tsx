// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ReferenceRunView, ValidationView } from '@sigil-factory/shared';
import { stageLabel, when } from '../format.js';
import { useResource } from '../resource.js';
import { ErrorNote, Pill } from '../ui.js';

/**
 * The Health screen's Validation card: when the reference suite last passed, who ran it and
 * the SHA-256 of its report, and whether the versions in force are the ones it validated,
 * each difference named. It also names every model in force that is not an exact version.
 * It only shows: the suite runs from the admin command on the factory's host. Every run is on
 * the Validation screen, which "All runs" leads to.
 */
export function Validation() {
  // A run takes the better part of an hour, and the versions change with a deployment: once a minute is often enough.
  const { data, error } = useResource<ValidationView>('/api/validation', 60_000);
  return (
    <section className="card stack" aria-label="Validation">
      <div className="row between">
        <h2>Validation</h2>
        <a href="#/validation">All runs</a>
      </div>
      {data ? <Shown view={data} /> : error ? <ErrorNote error={error} /> : <p className="muted">Loading.</p>}
    </section>
  );
}

const ranText = (run: ReferenceRunView) => `${when(run.finishedAt)} by ${run.ranBy}, in ${run.project} / ${run.repo}`;

function Shown({ view }: { view: ValidationView }) {
  const { validated, lastRun } = view;
  const laterFailure = lastRun && !lastRun.passed && lastRun.id !== validated?.id ? lastRun : null;
  return (
    <>
      {validated ? (
        <>
          <div>
            <Pill tone={view.differences.length === 0 ? 'ok' : 'bad'}>{view.differences.length === 0 ? 'Versions match' : 'Versions differ'}</Pill>
          </div>
          <p>Last validated {ranText(validated)}.</p>
          <p className="muted">
            Report SHA-256 <span className="mono anywhere">{validated.reportSha256}</span>
          </p>
        </>
      ) : (
        <>
          <div>
            <Pill tone="wait">Never validated</Pill>
          </div>
          <p className="muted">
            No run of the reference suite has passed yet. It runs on the factory&apos;s host, with the admin command <code>reference-suite</code>.
          </p>
        </>
      )}
      {laterFailure && <p>The last run, {ranText(laterFailure)}, did not pass.</p>}
      <List label="What differs from the validated versions" items={view.differences} />
      <List label="Not validated by the suite" items={view.notCovered.map((entry) => `${stageLabel(entry.stage)}: ${entry.reason}.`)} />
      <List label="Models that are not an exact version" items={view.inexactModels} />
    </>
  );
}

function List({ label, items }: { label: string; items: string[] }) {
  if (items.length === 0) {
    return null;
  }
  return (
    <div>
      <h3>{label}</h3>
      <ul aria-label={label}>
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
}
