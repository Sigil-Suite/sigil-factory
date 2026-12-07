// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { auditVerificationText, referenceRunHref, type AuditEntryView, type AuditIntegrityView, type AuditView } from '@sigil-factory/shared';
import { useState } from 'react';
import { api } from '../api.js';
import { auditRunId, describeAudit, when } from '../format.js';
import { useDebounced, useResource } from '../resource.js';
import { ErrorNote } from '../ui.js';

const PAGE_SIZE = 50;

export function Audit() {
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState('');
  const [who, setWho] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  // The log is asked for once the typing stops, not at every key; the export takes what is typed.
  const searched = useDebounced(search.trim());
  const query = (q: string) => {
    const filters = new URLSearchParams();
    if (q) filters.set('q', q);
    if (who) filters.set('who', who);
    if (from) filters.set('from', from);
    if (to) filters.set('to', to);
    return filters.toString();
  };
  const filtered = query(searched);
  const exported = query(search.trim());
  const filter = <T,>(set: (value: T) => void) => (value: T) => {
    set(value);
    setPage(0);
  };
  const { data, error } = useResource<AuditView>(`/api/audit?limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}${filtered ? `&${filtered}` : ''}`, 15_000);
  const entries = data?.entries ?? [];
  const total = data?.total ?? 0;

  return (
    <main className="wrap">
      <div>
        <h1>Audit log</h1>
        <p className="muted">What people did through the dashboard and what the factory did in Azure DevOps, newest first. Entries cannot be changed or removed here.</p>
      </div>
      <ErrorNote error={error} />
      <Integrity />
      <section className="card stack" aria-label="Entries">
        <div className="row end">
          <label className="field" style={{ flex: '1 1 220px' }}>
            Search
            <input type="search" placeholder="A user, an action, a work item, a repo" value={search} onChange={(event) => filter(setSearch)(event.target.value)} className="full" />
          </label>
          <label className="field">
            Who
            <select value={who} onChange={(event) => filter(setWho)(event.target.value)}>
              <option value="">Everyone</option>
              <option value="people">People</option>
              <option value="factory">The factory</option>
            </select>
          </label>
          <label className="field">
            From
            <input type="date" value={from} onChange={(event) => filter(setFrom)(event.target.value)} />
          </label>
          <label className="field">
            To
            <input type="date" value={to} onChange={(event) => filter(setTo)(event.target.value)} />
          </label>
          <a className="btn" href={`/api/audit/export?format=csv${exported ? `&${exported}` : ''}`} download>
            Export as CSV
          </a>
        </div>
        <div className="scroll">
          <table className="t">
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Who</th>
                <th scope="col">What</th>
                <th scope="col">Details</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <Row key={entry.id} entry={entry} />
              ))}
              {data && entries.length === 0 && (
                <tr>
                  <td colSpan={4} className="muted">
                    {filtered ? 'Nothing matches these filters.' : 'Nothing has been recorded yet.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="row between">
          <span className="muted">{!data ? (error ? '' : 'Loading.') : total === 0 ? 'No entries' : `Showing ${page * PAGE_SIZE + 1} to ${page * PAGE_SIZE + entries.length} of ${total}`}</span>
          <div className="row">
            <button type="button" className="btn" disabled={page === 0} onClick={() => setPage(page - 1)}>
              Newer
            </button>
            <button type="button" className="btn" disabled={(page + 1) * PAGE_SIZE >= total} onClick={() => setPage(page + 1)}>
              Older
            </button>
          </div>
        </div>
      </section>
    </main>
  );
}

const localDay = (time: number) => new Date(time).toLocaleDateString('en-GB', { dateStyle: 'medium' });

/**
 * Tamper evidence: whether the log's hash chain checked out last time, a control to check
 * it now, and where the log is exported. The export folder is shown, not set, here: a path
 * on the server is set with the admin command.
 */
function Integrity() {
  const { data, error, setData } = useResource<AuditIntegrityView>('/api/audit/integrity', 0);
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const check = () => {
    setChecking(true);
    setProblem(null);
    api
      .get<AuditIntegrityView>('/api/audit/verify')
      .then(setData)
      .catch((cause: unknown) => setProblem(cause instanceof Error ? cause.message : 'The audit log could not be checked.'))
      .finally(() => setChecking(false));
  };
  const verification = data?.verification ?? null;
  const exported = data?.export ?? null;

  return (
    <section className="card stack gap-8" aria-label="Tamper evidence">
      <div className="row between start">
        <div>
          <h2>Tamper evidence</h2>
          <p className="muted">
            Every entry carries a hash of the entry before it, so an entry that is changed, removed or inserted shows up here. Someone who can write to the database could rewrite the whole chain; only comparing with the exported copy
            shows that.
          </p>
        </div>
        <button type="button" className="btn" disabled={checking || !data} onClick={check}>
          {checking ? 'Checking' : 'Check now'}
        </button>
      </div>
      <ErrorNote error={problem ?? error} />
      {data &&
        (verification?.problem ? (
          <p role="alert" className="alert">
            {auditVerificationText(verification, localDay)} <span className="muted">Checked {when(verification.at)}.</span>
          </p>
        ) : (
          <p role="status">
            {verification ? (
              <>
                {auditVerificationText(verification, localDay)} <span className="muted">Checked {when(verification.at)}.</span>
              </>
            ) : (
              'The audit log has not been checked yet. It is checked a minute after the service starts, and then once a day.'
            )}
          </p>
        ))}
      {exported && (
        <p className="muted">
          {exported.folder === null ? (
            'The log is not exported. An administrator can set an export folder on the server with the admin command: factory set-audit-export <folder>'
          ) : (
            <>
              Exported once a day to <span className="mono">{exported.folder}</span>.{' '}
              {exported.lastExport ? `Last exported ${when(exported.lastExport.at)}, up to entry ${exported.lastExport.lastId}.` : 'Nothing has been exported there yet.'}
            </>
          )}
        </p>
      )}
      {exported?.failure && (
        <p role="alert" className="alert">
          The last export failed, {when(exported.failure.at)}: {exported.failure.message}
        </p>
      )}
    </section>
  );
}

function Row({ entry }: { entry: AuditEntryView }) {
  const described = describeAudit(entry);
  const runId = auditRunId(entry);
  return (
    <tr>
      <td className="muted" style={{ whiteSpace: 'nowrap' }}>
        {new Date(entry.at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'medium' })}
      </td>
      <td className="mono">{entry.actor}</td>
      <td>
        {described.what}
        {described.jobId && (
          <>
            {' '}
            <a className="mono" href={`#/jobs/${encodeURIComponent(described.jobId)}`}>
              job-{described.jobId.slice(0, 8)}
            </a>
          </>
        )}
        {runId && (
          <>
            {' '}
            <a className="mono" href={referenceRunHref(runId)} aria-label={`Run ${runId} of the reference suite`}>
              run {runId}
            </a>
          </>
        )}
      </td>
      <td className="muted mono anywhere">
        {described.detail}
      </td>
    </tr>
  );
}
