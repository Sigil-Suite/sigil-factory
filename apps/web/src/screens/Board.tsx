// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { workItemLabel, type WorkItemSummary } from '@sigil-factory/shared';
import { useState } from 'react';
import { boardColumns, filterItems, jobsText, NO_FILTER, projectsOf, repoAfterProject, reposOf, statusText, type BoardFilter } from '../board.js';
import { ago, money, plural, STAGE_LABELS, STATUS_TONES, when } from '../format.js';
import { Pill, ReferenceSuitePill } from '../ui.js';

const itemHref = (project: string, id: number) => `#/work-items/${encodeURIComponent(project)}/${id}`;

/**
 * The work items as a board: a column for every stage, each work item a card in the column
 * of its latest job's stage. Cards are not dragged: moving one would mean starting a stage,
 * which is done from the work item's own page.
 */
export function Board({ items }: { items: WorkItemSummary[] }) {
  const [filter, setFilter] = useState<BoardFilter>(NO_FILTER);
  const shown = filterItems(items, filter);

  return (
    <>
      <div className="row end" role="group" aria-label="Filter the board" style={{ gap: '8px 16px' }}>
        <label className="field">
          Project
          <select value={filter.project} onChange={(event) => setFilter({ ...filter, project: event.target.value, repo: repoAfterProject(items, event.target.value, filter.repo) })}>
            <option value="">All projects</option>
            {projectsOf(items).map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Repo
          <select value={filter.repo} onChange={(event) => setFilter({ ...filter, repo: event.target.value })}>
            <option value="">{filter.project ? 'All repos in the project' : 'All repos'}</option>
            {reposOf(items, filter.project).map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="sw">
          <input type="checkbox" role="switch" checked={filter.needsPerson} onChange={(event) => setFilter({ ...filter, needsPerson: event.target.checked })} />
          <span>Needs a person</span>
        </label>
        <span className="muted" style={{ marginLeft: 'auto', minHeight: 36, display: 'inline-flex', alignItems: 'center' }}>
          {shown.length === items.length ? plural(items.length, 'work item') : `${shown.length} of ${plural(items.length, 'work item')}`}
        </span>
      </div>
      <div className="board">
        {boardColumns(shown).map((column) => (
          <section key={column.stage} className="col" aria-labelledby={`board-${column.stage}`}>
            <h2>
              <span id={`board-${column.stage}`}>{STAGE_LABELS[column.stage]}</span>
              <span className="count">{column.items.length}</span>
            </h2>
            {column.items.length === 0 ? (
              <p className="muted none">No work items</p>
            ) : (
              <ul>
                {column.items.map((item) => (
                  <li key={`${item.project}/${item.workItemId}`} className="card">
                    <a href={itemHref(item.project, item.workItemId)}>
                      {workItemLabel(item.type, item.workItemId)} {item.title ?? ''}
                    </a>
                    <div className="muted">
                      {item.project} / {item.repo}
                    </div>
                    <div className="row gap-6">
                      <Pill tone={STATUS_TONES[item.latest.status]}>{statusText(item.latest)}</Pill>
                      {item.latest.automatic && <span className="muted">Automatic</span>}
                      <ReferenceSuitePill runId={item.referenceRunId} />
                    </div>
                    <div className="muted">
                      {jobsText(item.jobs)}, {money(item.costUsd)} estimated
                    </div>
                    <div className="muted" title={when(item.lastActivityAt)}>
                      Active {ago(item.lastActivityAt)}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
    </>
  );
}
