// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { FeatureRunStateName, FeatureRunStoryProgress, FeatureRunStoryView, FeatureRunView, JobView } from '@sigil-factory/shared';
import { jobStatusLabel, jobStatusTone, money, plural, shortId, stageLabel, when } from '../format.js';
import { useResource } from '../resource.js';
import { ErrorNote, Pill } from '../ui.js';

const STATE_LABELS: Record<FeatureRunStateName, string> = { running: 'Running', waiting: 'Waiting for a person', stopped: 'Stopped', finished: 'Finished' };
const STATE_TONES: Record<FeatureRunStateName, '' | 'run' | 'ok' | 'bad' | 'wait'> = { running: 'run', waiting: 'wait', stopped: 'bad', finished: 'ok' };

/** A step of a story's build, as a sentence names it. */
const STEP_LABELS: Record<string, string> = { plan: 'its plan', check: 'the check of its plan', implement: 'implement', review: 'review', address: 'address review', fix: 'fix', merge: 'the merge into the Feature branch' };
const stepLabel = (step: string | null) => (step ? (STEP_LABELS[step] ?? step) : '');

const PROGRESS_TONES: Record<FeatureRunStoryProgress, '' | 'run' | 'ok' | 'bad' | 'wait'> = { 'not-started': '', building: 'run', stopped: 'bad', parked: 'wait', merged: 'ok', 'left-out': '' };

/** Where a story stands in the run, in words. */
export function progressText(story: Pick<FeatureRunStoryView, 'progress' | 'step' | 'dependsOn'>): string {
  switch (story.progress) {
    case 'not-started':
      return 'Not started';
    case 'building':
      return `Building: ${stepLabel(story.step)}`;
    case 'stopped':
      return `Stopped at ${stepLabel(story.step) || 'its build'}`;
    case 'parked':
      return story.dependsOn !== null ? `Parked: depends on #${story.dependsOn}` : 'Parked';
    case 'merged':
      return 'Merged into the Feature branch';
    case 'left-out':
      return 'Left out';
  }
}

/**
 * A Feature run's page: its phase and state, the running total of its jobs and their estimated
 * cost, the Feature branch, the Plan it builds by and its pull request into the default branch, its stories in the Build order with where
 * each stands, its jobs and pull request, the bugs it fixes and those nobody has decided on, the
 * stories it parked, and the Feature's own jobs. It
 * changes nothing: the run is moved on by its Feature's tags, and a stopped run is resumed by
 * Retry on its job.
 */
export function FeatureRun({ project, featureId }: { project: string; featureId: number }) {
  const run = useResource<FeatureRunView>(`/api/feature-runs/${encodeURIComponent(project)}/${featureId}`);
  const crumbs = (
    <p className="muted">
      <a href="#/">Jobs</a> / Feature #{featureId}
    </p>
  );
  if (!run.data) {
    return (
      <main className="wrap">
        {crumbs}
        {run.error ? <ErrorNote error={run.error} /> : <p className="muted">Loading the Feature run.</p>}
      </main>
    );
  }
  const view = run.data;
  const parked = [...view.stories, ...view.bugs].filter((story) => story.progress === 'parked');
  return (
    <main className="wrap">
      {crumbs}
      <div className="stack gap-8">
        <h1>Feature run: {view.featureTitle || `Feature #${view.featureId}`}</h1>
        <div className="row" role="group" aria-label="Where the run stands">
          <Pill tone={STATE_TONES[view.state]}>{STATE_LABELS[view.state]}</Pill>
          <Pill>Phase: {stageLabel(view.phase)}</Pill>
          <Pill>
            {view.featureUrl ? (
              <a href={view.featureUrl} target="_blank" rel="noreferrer">
                Feature #{view.featureId}
              </a>
            ) : (
              `Feature #${view.featureId}`
            )}
          </Pill>
          <Pill>
            {view.project} / {view.repo}
          </Pill>
          <span className="muted">
            Started by {view.startedBy}, {when(view.createdAt)}
          </span>
        </div>
      </div>
      <ErrorNote error={run.error} />
      <section className="kpis" aria-label="Running total">
        <div className="card" role="group" aria-label="Jobs run">
          <div className="k">Jobs run</div>
          <div className="v">{view.totals.jobs}</div>
          <div className="muted">so far, in every phase of the run</div>
        </div>
        <div className="card" role="group" aria-label="Estimated cost so far">
          <div className="k">Estimated cost so far</div>
          <div className="v">{money(view.totals.costUsd)}</div>
          <div className="muted">at API rates; a Feature has no cost limit of its own</div>
        </div>
      </section>
      <section className="card stack" aria-label="Feature branch">
        <h2>Feature branch</h2>
        {view.branch ? (
          <p>
            Stories are merged into{' '}
            {view.branchUrl ? (
              <a className="mono" href={view.branchUrl} target="_blank" rel="noreferrer">
                {view.branch}
              </a>
            ) : (
              <span className="mono">{view.branch}</span>
            )}
            .
          </p>
        ) : (
          <p className="muted">None yet: the Feature branch is made when implement starts.</p>
        )}
        {view.plan ? (
          <p>
            Built by{' '}
            {view.plan.url ? (
              <a href={view.plan.url} target="_blank" rel="noreferrer">
                {view.plan.type} #{view.plan.id}
              </a>
            ) : (
              `${view.plan.type} #${view.plan.id}`
            )}
            {view.plan.withoutApproval ? ', as written: factory:auto took it with plan approval off, approved by nobody.' : `, approved by ${view.plan.approvedBy}.`}
          </p>
        ) : (
          <p className="muted">No Plan is approved yet.</p>
        )}
        {view.pullRequest ? (
          <p>
            Into the default branch by{' '}
            {view.pullRequest.url ? (
              <a href={view.pullRequest.url} target="_blank" rel="noreferrer">
                Pull request {view.pullRequest.id}
              </a>
            ) : (
              `Pull request ${view.pullRequest.id}`
            )}
            , which a person completes.
            {view.autoRounds > 0 && ` factory:auto has started ${view.autoRounds === 1 ? '1 fix or address round' : `${view.autoRounds} fix and address rounds`} on it.`}
          </p>
        ) : (
          <p className="muted">No pull request into the default branch yet: the run opens one once every story is merged.</p>
        )}
      </section>
      <section className="card stack" aria-label="Stories in build order">
        <h2>Stories in build order</h2>
        {view.planWithdrawn && <p role="status">The run starts no further story: its Plan was taken back from Approved. Approve it again to carry on.</p>}
        {view.held && <p role="status">The factory's queue is paused or draining, so the next story starts once it is not.</p>}
        {view.stories.length === 0 ? <p className="muted">The run has no stories yet.</p> : <BuildTable items={view.stories} label="Story" />}
      </section>
      <section className="card stack" aria-label="Bugs the run fixes">
        <h2>Bugs the run fixes</h2>
        {view.bugs.length === 0 ? <p className="muted">None: a bug under the Feature is fixed in the run once a person sets it to Active.</p> : <BuildTable items={view.bugs} label="Bug" />}
      </section>
      <section className="card stack" aria-label="Undecided bugs">
        <h2>Undecided bugs</h2>
        {view.undecidedBugs.length === 0 ? (
          <p className="muted">No bug under the Feature is waiting for a decision.</p>
        ) : (
          <>
            <p className="muted">Set a bug to Active for the run to fix it after the story in progress; leave it New and the run leaves it alone.</p>
            <ul>
              {view.undecidedBugs.map((bug) => (
                <li key={bug.id}>
                  {bug.url ? (
                    <a href={bug.url} target="_blank" rel="noreferrer">
                      #{bug.id} {bug.title}
                    </a>
                  ) : (
                    `#${bug.id} ${bug.title}`
                  )}
                  {`, ${bug.state}: `}
                  {bug.triaged ? 'triaged' : 'not triaged yet'}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
      <section className="card stack" aria-label="Parked stories">
        <h2>Parked stories</h2>
        {parked.length === 0 ? (
          <p className="muted">No story is parked.</p>
        ) : (
          <ul>
            {parked.map((story) => (
              <li key={story.id}>
                #{story.id} {story.title}: {story.dependsOn !== null ? `depends on #${story.dependsOn}, which is stuck` : (story.stuck ?? 'stuck')}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="card stack" aria-label="The Feature's own jobs">
        <h2>The Feature's own jobs</h2>
        {view.featureJobs.length === 0 ? <p className="muted">None: the Feature's refine and plan have not run in this run.</p> : <JobLinks jobs={view.featureJobs} />}
      </section>
    </main>
  );
}

/** The Feature run a job is part of, as a link to the run's page; nothing for a job of no run. */
export function FeatureRunLink({ job }: { job: Pick<JobView, 'project' | 'featureRun'> }) {
  if (!job.featureRun) {
    return null;
  }
  const { featureId, featureTitle } = job.featureRun;
  return (
    <a href={`#/feature-runs/${encodeURIComponent(job.project)}/${featureId}`} aria-label={`Feature run of Feature #${featureId}${featureTitle ? ` ${featureTitle}` : ''}`}>
      Feature #{featureId}
    </a>
  );
}

/** Stories or bugs of the run, in the order it builds them: each with its State, where it stands, its pull request and its jobs. */
function BuildTable({ items, label }: { items: FeatureRunStoryView[]; label: string }) {
  return (
    <div className="scroll">
      <table className="t">
        <thead>
          <tr>
            <th scope="col">{label}</th>
            <th scope="col">State</th>
            <th scope="col">In the run</th>
            <th scope="col">Pull request</th>
            <th scope="col">Jobs</th>
          </tr>
        </thead>
        <tbody>
          {items.map((story) => (
            <tr key={story.id}>
              <td>
                {story.url ? (
                  <a href={story.url} target="_blank" rel="noreferrer">
                    #{story.id} {story.title}
                  </a>
                ) : (
                  `#${story.id} ${story.title}`
                )}
              </td>
              <td>{story.state}</td>
              <td>
                <Pill tone={PROGRESS_TONES[story.progress]}>{progressText(story)}</Pill>
                {story.stuck && <div className="muted">{story.stuck}</div>}
              </td>
              <td>
                {story.pullRequestId === null ? (
                  <span className="muted">None yet</span>
                ) : story.pullRequestUrl ? (
                  <a href={story.pullRequestUrl} target="_blank" rel="noreferrer">
                    Pull request {story.pullRequestId}
                  </a>
                ) : (
                  `Pull request ${story.pullRequestId}`
                )}
              </td>
              <td>
                <JobLinks jobs={story.jobs} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A list of jobs, each a link to its page with its stage and how it stands. */
function JobLinks({ jobs }: { jobs: JobView[] }) {
  if (jobs.length === 0) {
    return <span className="muted">None yet</span>;
  }
  return (
    <ul className="plain" aria-label={plural(jobs.length, 'job')}>
      {jobs.map((job) => (
        <li key={job.id}>
          <a className="mono" href={`#/jobs/${encodeURIComponent(job.id)}`} aria-label={`${shortId(job.id)}: ${stageLabel(job.stage)}, ${jobStatusLabel(job)}`}>
            {shortId(job.id)}
          </a>{' '}
          {stageLabel(job.stage)} <Pill tone={jobStatusTone(job)}>{jobStatusLabel(job)}</Pill>
        </li>
      ))}
    </ul>
  );
}
