// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { ROLE_REFUSALS, type JobDetailView, type JobEventView, type JobView } from '@sigil-factory/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { when } from '../format.js';
import { aboutText, deferred, fakeApi, jobView, refuse, renderAs, setupUser } from '../testing.js';
import { JobDetail } from './JobDetail.js';

// The tests here use the controls, so they are an administrator unless a test says who else is looking.
const render = (ui: ReactElement) => renderAs('admin', ui);

/**
 * jsdom has no EventSource, so the job's live stream is this stand-in. A test sends the
 * stream's messages by hand with `say`, and opens or breaks the connection by calling
 * `onopen` and `onerror` as a browser would.
 */
class FakeEventSource {
  static opened: FakeEventSource[] = [];
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  private readonly listeners = new Map<string, ((message: { data: string }) => void)[]>();

  constructor(readonly url: string) {
    FakeEventSource.opened.push(this);
  }

  addEventListener(type: string, listener: (message: { data: string }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  close(): void {
    this.closed = true;
  }

  say(type: 'event' | 'job' | 'end', data: unknown = {}): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ data: JSON.stringify(data) });
    }
  }
}

beforeEach(() => {
  FakeEventSource.opened = [];
  vi.stubGlobal('EventSource', FakeEventSource);
});

afterEach(() => {
  vi.useRealTimers();
});

/** The stream the screen has open. */
const stream = () => FakeEventSource.opened.at(-1)!;
const say = (type: 'event' | 'job' | 'end', data?: unknown) => act(() => stream().say(type, data));

const ID = 'abcdef1234567890';

const detail = (changes: Partial<JobDetailView> = {}): JobDetailView => ({
  ...jobView({
    id: ID,
    project: 'Sigil',
    workItemId: 42,
    workItemTitle: 'Add login',
    repo: 'sandbox',
    stage: 'implement',
    status: 'failed',
    triggeredBy: 'ana',
    triggerTag: 'factory:implement',
    model: 'claude-test',
    promptVersion: 'v3',
    repoCommit: '0123456789abcdef',
    sessionId: 'sess-1234-xyz',
    branch: 'factory/42-add-login',
    pullRequestId: 7,
    costUsd: 1.25,
    inputTokens: 12_345,
    outputTokens: 678,
    cacheReadTokens: 2_500_000,
    numTurns: 3,
    durationMs: 372_000,
    createdAt: 1_780_000_000_000,
    startedAt: 1_780_000_060_000,
    finishedAt: 1_780_000_432_000,
  }),
  maxTurns: 40,
  maxCostUsd: 5,
  workItemUrl: 'https://dev.azure.com/example/Sigil/_workitems/edit/42',
  pullRequestUrl: 'https://dev.azure.com/example/Sigil/_git/sandbox/pullrequest/7',
  transcriptRemovedAt: null,
  rerun: null,
  told: { kept: false, why: 'This job ran before the factory kept what its agent was told.' },
  safetyCritical: false,
  reviewPostSeverity: 'high',
  holdoutOutputKept: false,
  ...changes,
});

const running = (changes: Partial<JobDetailView> = {}) => detail({ status: 'running', durationMs: null, finishedAt: null, ...changes });

/** The job as the stream sends it: the list view, without the detail screen's extras. */
const asUpdate = (job: JobDetailView, changes: Partial<JobView>): JobView => {
  const view: Partial<JobDetailView> = { ...job };
  delete view.maxTurns;
  delete view.maxCostUsd;
  delete view.workItemUrl;
  delete view.pullRequestUrl;
  delete view.rerun;
  delete view.told;
  delete view.safetyCritical;
  delete view.reviewPostSeverity;
  delete view.holdoutOutputKept;
  return { ...(view as JobView), ...changes };
};

const ROUTE = `GET /api/jobs/${ID}`;

/** Each fact in the side panels, by its label: `facts().Model`. */
const facts = (): Record<string, string> => {
  const values = screen.getAllByRole('definition');
  return Object.fromEntries(screen.getAllByRole('term').map((term, index) => [term.textContent, values[index]?.textContent ?? '']));
};

const events: JobEventView[] = [
  { seq: 1, type: 'init', payload: { model: 'claude-test', tools: ['Bash', 'Read'] }, createdAt: 1_780_000_061_000 },
  {
    seq: 2,
    type: 'assistant',
    payload: {
      content: [
        { type: 'text', text: 'I will run the tests.' },
        { type: 'tool_use', name: 'Bash', input: { command: 'npm test' } },
      ],
    },
    createdAt: 1_780_000_062_000,
  },
  { seq: 3, type: 'user', payload: { content: [{ type: 'tool_result', content: 'ok\nall passed' }] }, createdAt: 1_780_000_063_000 },
  { seq: 4, type: 'result', payload: { subtype: 'success' }, createdAt: 1_780_000_064_000 },
];

/** The transcript's lines, each as the text a reader sees; not the items of a list an agent wrote in one. */
const lines = () => {
  const transcript = screen.getByRole('list', { name: 'Transcript lines' });
  return within(transcript)
    .getAllByRole('listitem')
    .filter((line) => line.parentElement === transcript);
};

describe('JobDetail', () => {
  describe('a change that failed its holdout suite', () => {
    const HOLDOUT = `GET /api/jobs/${ID}/holdout`;
    const failed = () => detail({ error: "The change did not pass the repo's holdout suite, so nothing was pushed.", holdoutOutputKept: true });
    const card = () => screen.getByRole('region', { name: 'Holdout suite output' });

    it('shows an operator the output once asked for, read only then, and hides it again', async () => {
      const api = fakeApi({ [ROUTE]: failed(), [HOLDOUT]: { output: '$ pytest\nassert refund == 41.17\n(exited with code 1)' } });
      const user = setupUser();
      renderAs('operator', <JobDetail id={ID} />);

      await screen.findByRole('heading', { level: 1 });
      expect(within(card()).getByText('What the holdout commands printed, which is not to be passed on to an agent.')).toBeTruthy();
      expect(api.sent(HOLDOUT)).toEqual([]);

      await user.click(within(card()).getByRole('button', { name: "Show the holdout suite's output" }));

      expect((await within(card()).findByLabelText('What the holdout commands printed')).textContent).toBe('$ pytest\nassert refund == 41.17\n(exited with code 1)');
      expect(api.sent(HOLDOUT)).toEqual([{ method: 'GET', path: `/api/jobs/${ID}/holdout`, body: undefined }]);
      expect(within(card()).getByRole('button', { name: "Hide the holdout suite's output" }).getAttribute('aria-expanded')).toBe('true');

      await user.click(within(card()).getByRole('button', { name: "Hide the holdout suite's output" }));
      expect(within(card()).queryByLabelText('What the holdout commands printed')).toBeNull();
    });

    it('says it is loading the output, and shows the reason when the server refuses it', async () => {
      const pending = deferred<unknown>();
      fakeApi({ [ROUTE]: failed(), [HOLDOUT]: () => pending.promise });
      const user = setupUser();
      render(<JobDetail id={ID} />);
      await screen.findByRole('heading', { level: 1 });

      await user.click(within(card()).getByRole('button', { name: "Show the holdout suite's output" }));
      expect(within(card()).getByText('Loading the output.')).toBeTruthy();
      pending.resolve(refuse(500, 'The output could not be read.'));

      expect((await within(card()).findByRole('alert')).textContent).toBe('The output could not be read.');
    });

    it('tells a viewer that only operators and administrators can read it, and reads nothing', async () => {
      const api = fakeApi({ [ROUTE]: failed() });
      renderAs('viewer', <JobDetail id={ID} />);
      await screen.findByRole('heading', { level: 1 });

      expect(within(card()).getByRole('note').textContent).toBe("Only operators and administrators can read the holdout suite's output.");
      expect(within(card()).queryByRole('button', { name: /holdout suite's output/ })).toBeNull();
      expect(api.sent(HOLDOUT)).toEqual([]);
      expect(api.unanswered).toEqual([]);
    });

    it('explains the holdout behind its info button', async () => {
      fakeApi({ [ROUTE]: failed() });
      render(<JobDetail id={ID} />);
      await screen.findByRole('heading', { level: 1 });

      expect(await aboutText('Holdout suite output')).toContain('no agent can read them');
    });

    it('has no such card for a job that kept no holdout output', async () => {
      fakeApi({ [ROUTE]: detail({ error: 'Tests did not pass.' }) });
      render(<JobDetail id={ID} />);
      await screen.findByRole('heading', { level: 1 });

      expect(screen.queryByRole('region', { name: 'Holdout suite output' })).toBeNull();
    });
  });

  it('says it is loading the job, with a way back to the jobs', async () => {
    const pending = deferred<JobDetailView>();
    const api = fakeApi({ [ROUTE]: () => pending.promise });
    render(<JobDetail id={ID} />);

    expect(screen.getByText('Loading the job.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Jobs' }).getAttribute('href')).toBe('#/');
    expect(screen.getByText('/ job-abcdef12', { exact: false })).toBeTruthy();
    expect(screen.queryByRole('heading')).toBeNull();

    pending.resolve(detail());
    expect(await screen.findByRole('heading', { level: 1, name: 'Implement: Add login' })).toBeTruthy();
    expect(screen.queryByText('Loading the job.')).toBeNull();
    expect(api.sent(ROUTE)).toEqual([{ method: 'GET', path: `/api/jobs/${ID}`, body: undefined }]);
    expect(api.unanswered).toEqual([]);
  });

  it('shows the reason when the server refuses the job', async () => {
    fakeApi({ [ROUTE]: refuse(500, 'The job could not be read.') });
    render(<JobDetail id={ID} />);

    expect((await screen.findByRole('alert')).textContent).toBe('The job could not be read.');
    expect(screen.queryByText('Loading the job.')).toBeNull();
    expect(screen.getByRole('link', { name: 'Jobs' }).getAttribute('href')).toBe('#/');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says a review the factory started by itself is automatic, not who triggered it', async () => {
    fakeApi({ [ROUTE]: detail({ stage: 'review', status: 'succeeded', triggeredBy: 'factory', triggerTag: 'factory:review', automatic: true }) });
    render(<JobDetail id={ID} />);

    expect(await screen.findByText('Started automatically after implement. It posts only high-severity findings; the rest are listed in its summary.')).toBeTruthy();
    expect(screen.queryByText(/Triggered by/)).toBeNull();
  });

  it('says an automatic review of a safety-critical repo posts every finding', async () => {
    fakeApi({ [ROUTE]: detail({ stage: 'review', status: 'succeeded', triggeredBy: 'factory', triggerTag: 'factory:review', automatic: true, safetyCritical: true }) });
    render(<JobDetail id={ID} />);

    expect(await screen.findByText('Started automatically after implement. Its repo is safety-critical, so it posts every finding.')).toBeTruthy();
    expect(screen.queryByText(/only high-severity/)).toBeNull();
  });

  it('names the lowest severity the review ran with, for an automatic review and one someone asked for', async () => {
    fakeApi({ [ROUTE]: detail({ stage: 'review', status: 'succeeded', triggeredBy: 'factory', triggerTag: 'factory:review', automatic: true, reviewPostSeverity: 'medium' }) });
    const { unmount } = render(<JobDetail id={ID} />);
    expect(await screen.findByText('Started automatically after implement. It posts only findings of medium severity or higher; the rest are listed in its summary.')).toBeTruthy();
    unmount();

    fakeApi({ [ROUTE]: detail({ stage: 'review', status: 'succeeded', triggeredBy: 'ana', triggerTag: 'factory:review', automatic: false, reviewPostSeverity: 'low' }) });
    render(<JobDetail id={ID} />);
    expect(await screen.findByText('Triggered by ana with factory:review. It posts every finding.')).toBeTruthy();
  });

  it("shows what the job's own processes used, where they were measured", async () => {
    fakeApi({ [ROUTE]: detail({ peakMemoryMb: 1600, cpuSeconds: 9.46 }) });
    render(<JobDetail id={ID} />);

    await screen.findByRole('heading', { level: 1, name: 'Implement: Add login' });
    expect(facts()).toMatchObject({ 'Peak memory': '1.6 GB', 'CPU time': '9.5 s' });
  });

  it('shows what the job is, who started it and how it went', async () => {
    const job = detail();
    fakeApi({ [ROUTE]: job });
    render(<JobDetail id={ID} />);

    expect(await screen.findByRole('heading', { level: 1, name: 'Implement: Add login' })).toBeTruthy();
    expect(screen.getByText('Failed')).toBeTruthy();
    expect(screen.getByText('Sigil / sandbox')).toBeTruthy();
    expect(screen.getByText('Triggered by ana with factory:implement')).toBeTruthy();
    expect(facts()).toEqual({
      Stage: 'Implement',
      Model: 'claude-test',
      Started: when(job.startedAt),
      Duration: '6m 12s',
      'Peak memory': 'Not measured',
      'CPU time': 'Not measured',
      Session: 'sess-123',
      Prompt: 'v3',
      Commit: '01234567',
      Input: '12,345',
      Output: '678',
      'Cache read': '2.5M',
      'Cache write': '0',
      Branch: 'factory/42-add-login',
      'Pull request': '#7',
      'Work item': '–',
    });
    expect(screen.getByText('3 of 40')).toBeTruthy();
    expect(screen.getByText('$1.25 of $5.00')).toBeTruthy();
  });

  /** A progress bar as a screen reader is told of it: how full, out of what, and in words. */
  const bar = (name: string) => {
    const found = screen.getByRole('progressbar', { name });
    return ['aria-valuemin', 'aria-valuenow', 'aria-valuemax', 'aria-valuetext'].map((attribute) => found.getAttribute(attribute));
  };

  it('shows the turns and the cost used as progress bars that say how much of the limit is used', async () => {
    fakeApi({ [ROUTE]: detail() });
    render(<JobDetail id={ID} />);
    await screen.findByRole('heading', { level: 1, name: 'Implement: Add login' });

    expect(bar('Turns used')).toEqual(['0', '8', '100', '3 of 40']);
    expect(bar('Estimated cost used')).toEqual(['0', '25', '100', '$1.25 of $5.00']);
    // Each side panel is a region named for its heading.
    expect(within(screen.getByRole('region', { name: 'Run' })).getAllByRole('progressbar')).toHaveLength(2);
    expect(within(screen.getByRole('region', { name: 'Tokens' })).getByText('12,345')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Outputs' })).getByText('factory/42-add-login')).toBeTruthy();
  });

  it('shows an empty cost bar that says there is no limit when the job has none, and a full bar at most', async () => {
    fakeApi({ [ROUTE]: detail({ maxCostUsd: null, numTurns: 55 }) });
    render(<JobDetail id={ID} />);
    await screen.findByRole('heading', { level: 1, name: 'Implement: Add login' });

    expect(bar('Estimated cost used')).toEqual(['0', '0', '100', '$1.25, no limit']);
    expect(bar('Turns used')).toEqual(['0', '100', '100', '55 of 40']);
  });

  describe('by role', () => {
    const held = (name: string) => {
      const button = screen.getByRole('button', { name }) as HTMLButtonElement;
      return [button.disabled, button.title];
    };

    it('shows a viewer a running job with Cancel disabled and why', async () => {
      const api = fakeApi({ [ROUTE]: running() });
      const user = setupUser();
      renderAs('viewer', <JobDetail id={ID} />);

      await screen.findByRole('button', { name: 'Cancel job' });
      expect(held('Cancel job')).toEqual([true, ROLE_REFUSALS.operator]);
      await user.click(screen.getByRole('button', { name: 'Cancel job' }));
      expect(api.calls.filter((call) => call.method === 'POST')).toEqual([]);
      expect(screen.getByText('Running')).toBeTruthy();
    });

    it('shows a viewer a failed job with Retry and starting a stage disabled and why, and the record still to download', async () => {
      const api = fakeApi({ [ROUTE]: detail() });
      const user = setupUser();
      renderAs('viewer', <JobDetail id={ID} />);

      await screen.findByRole('button', { name: 'Retry' });
      expect(held('Retry')).toEqual([true, ROLE_REFUSALS.operator]);
      expect(held('Start')).toEqual([true, ROLE_REFUSALS.operator]);
      await user.click(screen.getByRole('button', { name: 'Retry' }));
      await user.click(screen.getByRole('button', { name: 'Start' }));
      expect(api.calls.filter((call) => call.method === 'POST')).toEqual([]);
      expect(screen.getByRole('link', { name: 'Download record' }).getAttribute('href')).toBe(`/api/jobs/${ID}/export`);
    });

    it.each(['operator', 'admin'] as const)('holds nothing back from an %s', async (role) => {
      fakeApi({ [ROUTE]: detail() });
      const first = renderAs(role, <JobDetail id={ID} />);

      await screen.findByRole('button', { name: 'Retry' });
      expect(held('Retry')).toEqual([false, '']);
      expect(held('Start')).toEqual([false, '']);
      first.unmount();

      fakeApi({ [ROUTE]: running() });
      renderAs(role, <JobDetail id={ID} />);
      await screen.findByRole('button', { name: 'Cancel job' });
      expect(held('Cancel job')).toEqual([false, '']);
    });
  });

  it('links to the work item and the pull request in Azure DevOps, in a new tab', async () => {
    fakeApi({ [ROUTE]: detail() });
    render(<JobDetail id={ID} />);

    const workItem = await screen.findByRole('link', { name: 'User Story #42' });
    expect(workItem.getAttribute('href')).toBe('https://dev.azure.com/example/Sigil/_workitems/edit/42');
    expect(workItem.getAttribute('target')).toBe('_blank');
    const pullRequest = screen.getByRole('link', { name: '#7' });
    expect(pullRequest.getAttribute('href')).toBe('https://dev.azure.com/example/Sigil/_git/sandbox/pullrequest/7');
    expect(pullRequest.getAttribute('target')).toBe('_blank');
  });

  it('names the work item and the pull request without links when the organization is not known, and a work item of unknown type as a work item', async () => {
    // A job from before the factory kept a work item's type has none.
    fakeApi({ [ROUTE]: detail({ workItemType: null, workItemUrl: null, pullRequestUrl: null }) });
    render(<JobDetail id={ID} />);

    expect(await screen.findByText('Work item #42')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Work item #42' })).toBeNull();
    expect(screen.queryByRole('link', { name: '#7' })).toBeNull();
    expect(facts()['Pull request']).toBe('#7');
  });

  it('shows dashes for what a job that has not started does not have yet', async () => {
    fakeApi({ [ROUTE]: detail({ status: 'queued', workItemTitle: null, model: null, promptVersion: null, repoCommit: null, sessionId: null, branch: null, pullRequestId: null, pullRequestUrl: null, startedAt: null, finishedAt: null, durationMs: null, numTurns: 0, costUsd: 0, maxCostUsd: null }) });
    render(<JobDetail id={ID} />);

    expect(await screen.findByRole('heading', { level: 1, name: 'Implement: User Story #42' })).toBeTruthy();
    expect(screen.getByText('Queued')).toBeTruthy();
    expect(facts()).toMatchObject({ Model: '–', Started: 'Waiting', Duration: '–', Session: '–', Prompt: '–', Commit: '–', Branch: '–', 'Pull request': '–', 'Work item': '–' });
    expect(screen.getByText('0 of 40')).toBeTruthy();
    expect(screen.getByText('$0.00')).toBeTruthy();
    expect(screen.getByText('The job has not started yet.')).toBeTruthy();
  });

  it('says when a job put back after a usage limit will be tried again', async () => {
    const job = detail({ status: 'queued', notBefore: 1_780_000_900_000, attempts: 1 });
    fakeApi({ [ROUTE]: job });
    render(<JobDetail id={ID} />);

    expect(await screen.findByText(`Waiting to retry at ${when(job.notBefore)}`)).toBeTruthy();
    expect(screen.queryByText('Queued')).toBeNull();
  });

  describe('a review waiting for its pull request’s pipeline run', () => {
    const waiting = { for: 'pipeline' as const, since: 1_780_000_300_000, until: 1_780_002_760_000, run: '20261206.3' };
    const review = (changes: Partial<JobDetailView> = {}) => running({ stage: 'review', waiting, ...changes });
    const wait = () => screen.queryByRole('status', { name: 'What the job is waiting for' });

    it('says that it waits, for which run, since when and until when at the latest, in place of Running', async () => {
      fakeApi({ [ROUTE]: review() });
      render(<JobDetail id={ID} />);

      expect(await screen.findByText('Waiting for the pipeline run')).toBeTruthy();
      expect(screen.queryByText('Running')).toBeNull();
      expect(wait()?.textContent).toContain(
        `Waiting for the pull request’s pipeline run 20261206.3 to finish, before the review is posted. Waiting since ${when(waiting.since)}, until ${when(waiting.until)} at the latest.`,
      );
      // It is still a job that runs: it can be cancelled, and nothing else is offered.
      expect(screen.getByRole('button', { name: 'Cancel job' })).toHaveProperty('disabled', false);
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    });

    it('says the run of the commit reviewed has not started yet while the server names none', async () => {
      fakeApi({ [ROUTE]: review({ waiting: { ...waiting, run: null } }) });
      render(<JobDetail id={ID} />);

      await screen.findByText('Waiting for the pipeline run');
      expect(wait()?.textContent).toContain('Waiting for a pipeline run of the commit it reviewed to start on the pull request, before the review is posted.');
    });

    it('explains the wait behind its info button, and that the job takes no worker slot meanwhile', async () => {
      fakeApi({ [ROUTE]: review() });
      render(<JobDetail id={ID} />);
      await screen.findByText('Waiting for the pipeline run');

      const about = await aboutText('Waiting for the pipeline run');
      expect(about).toContain('The review’s agent has finished.');
      expect(about).toContain('While it waits the job takes no worker slot, so another job can start.');
      expect(about).toContain('Cancel job ends the wait at once, and nothing is posted.');
    });

    it('says nothing of a wait for a job the server does not say is waiting, running or ended', async () => {
      fakeApi({ [ROUTE]: running({ stage: 'review' }) });
      const first = render(<JobDetail id={ID} />);
      expect(await screen.findByText('Running')).toBeTruthy();
      expect(wait()).toBeNull();
      first.unmount();

      // A job that has ended waits for nothing, whatever its view carries.
      fakeApi({ [ROUTE]: detail({ stage: 'review', status: 'cancelled', waiting }) });
      render(<JobDetail id={ID} />);
      expect(await screen.findByText('Cancelled')).toBeTruthy();
      expect(wait()).toBeNull();
      expect(screen.queryByText('Waiting for the pipeline run')).toBeNull();
    });

    it('starts saying so when the stream sends the job waiting, follows the run it waits for, and stops when the wait is over', async () => {
      const job = running({ stage: 'review' });
      fakeApi({ [ROUTE]: job });
      render(<JobDetail id={ID} />);
      expect(await screen.findByText('Running')).toBeTruthy();

      say('job', asUpdate(job, { waiting: { ...waiting, run: null } }));
      expect(screen.getByText('Waiting for the pipeline run')).toBeTruthy();
      expect(wait()?.textContent).toContain('to start on the pull request');

      say('job', asUpdate(job, { waiting }));
      expect(wait()?.textContent).toContain('pipeline run 20261206.3 to finish');

      say('job', asUpdate(job, { waiting: null }));
      expect(wait()).toBeNull();
      expect(screen.getByText('Running')).toBeTruthy();

      say('job', asUpdate(job, { status: 'succeeded', durationMs: 2_700_000, finishedAt: 1_780_002_760_000 }));
      expect(screen.getByText('Succeeded')).toBeTruthy();
      expect(wait()).toBeNull();
    });

    it('shows a viewer the wait too, with Cancel held back', async () => {
      fakeApi({ [ROUTE]: review() });
      renderAs('viewer', <JobDetail id={ID} />);

      expect(await screen.findByText('Waiting for the pipeline run')).toBeTruthy();
      expect(wait()?.textContent).toContain('pipeline run 20261206.3 to finish');
      expect(screen.getByRole('button', { name: 'Cancel job' })).toHaveProperty('disabled', true);
    });
  });

  it('says a comment was posted on the work item once the job has succeeded', async () => {
    fakeApi({ [ROUTE]: detail({ status: 'succeeded' }) });
    render(<JobDetail id={ID} />);

    expect(await screen.findByText('Succeeded')).toBeTruthy();
    expect(facts()['Work item']).toBe('Comment posted');
  });

  it('says nothing about a rerun for a job that is a first run', async () => {
    fakeApi({ [ROUTE]: detail() });
    render(<JobDetail id={ID} />);

    expect(await screen.findByText('Failed')).toBeTruthy();
    expect(facts()).not.toHaveProperty('Rerun');
  });

  it('says a job was a rerun with feedback, from how many comments, and links to the previous job of the stage', async () => {
    fakeApi({ [ROUTE]: detail({ stage: 'plan', status: 'succeeded', rerun: { feedbackComments: 3, previousJobId: 'earlier/job' } }) });
    render(<JobDetail id={ID} />);

    const previous = await screen.findByRole('link', { name: 'Previous plan job' });
    expect(previous.getAttribute('href')).toBe('#/jobs/earlier%2Fjob');
    expect(facts().Rerun).toBe('With feedback from 3 comments. Previous plan job');
  });

  it('says so when a rerun had one comment, or none, and when the previous job is no longer on record', async () => {
    fakeApi({ [ROUTE]: detail({ stage: 'refine', rerun: { feedbackComments: 1, previousJobId: null } }) });
    const first = render(<JobDetail id={ID} />);

    expect(await screen.findByText('Failed')).toBeTruthy();
    expect(facts().Rerun).toBe('With feedback from 1 comment. The previous job is no longer on record.');
    expect(screen.queryByRole('link', { name: /Previous/ })).toBeNull();
    first.unmount();

    fakeApi({ [ROUTE]: detail({ stage: 'refine', rerun: { feedbackComments: 0, previousJobId: 'earlier' } }) });
    render(<JobDetail id={ID} />);

    expect(await screen.findByRole('link', { name: 'Previous refine job' })).toBeTruthy();
    expect(facts().Rerun).toBe('With feedback: no new comments. Previous refine job');
  });

  it('keeps saying a job is a rerun when the stream sends the job again', async () => {
    const job = running({ stage: 'plan', rerun: { feedbackComments: 2, previousJobId: 'earlier' } });
    fakeApi({ [ROUTE]: job });
    render(<JobDetail id={ID} />);
    await screen.findByText('Running');

    say('job', asUpdate(job, { status: 'succeeded' }));

    expect(await screen.findByText('Succeeded')).toBeTruthy();
    expect(facts().Rerun).toBe('With feedback from 2 comments. Previous plan job');
  });

  it('shows why a job failed, a message of one paragraph whole, with nothing to show or hide', async () => {
    fakeApi({ [ROUTE]: detail({ error: 'The verify command failed: npm test' }) });
    render(<JobDetail id={ID} />);

    const card = within(await screen.findByRole('region', { name: 'Why it failed' }));
    expect(card.getByRole('heading', { name: 'Why it failed' })).toBeTruthy();
    expect(card.getByText('The verify command failed: npm test')).toBeTruthy();
    expect(card.queryByRole('button')).toBeNull();
  });

  describe('a failure message with output after its opening', () => {
    const opening = "The change did not pass the repo's verification, so nothing was pushed. `cargo test --locked` exited with code 101. Passed before it: `cargo fmt --check`.";
    const output = `error: could not write output: No space left on device\nrustc --crate-name sigil ${'--extern serde=/work/target/debug/deps/libserde.rlib '.repeat(3)}`;
    const error = `${opening}\n\n\`\`\`\n${output}\n\`\`\`\n\nThe agent's report:\n\nI changed list.ts.`;

    it('shows the opening, and the rest only when asked, and hides it again', async () => {
      fakeApi({ [ROUTE]: detail({ error }) });
      const user = setupUser();
      render(<JobDetail id={ID} />);

      const card = within(await screen.findByRole('region', { name: 'Why it failed' }));
      expect(card.getByText(opening)).toBeTruthy();
      expect(card.queryByText(/No space left on device/)).toBeNull();
      const show = card.getByRole('button', { name: 'Show the rest of why it failed' });
      expect(show.getAttribute('aria-expanded')).toBe('false');

      await user.click(show);

      const hide = card.getByRole('button', { name: 'Hide the rest of why it failed' });
      expect(hide.getAttribute('aria-expanded')).toBe('true');
      expect(card.getByLabelText('The rest of why it failed').textContent).toBe(`\`\`\`\n${output}\n\`\`\`\n\nThe agent's report:\n\nI changed list.ts.`);
      expect(card.getByText(opening)).toBeTruthy();

      await user.click(hide);

      expect(card.queryByLabelText('The rest of why it failed')).toBeNull();
      expect(card.getByRole('button', { name: 'Show the rest of why it failed' }).getAttribute('aria-expanded')).toBe('false');
    });

    it('is the same for a viewer, who may read it', async () => {
      fakeApi({ [ROUTE]: detail({ error }) });
      const user = setupUser();
      renderAs('viewer', <JobDetail id={ID} />);

      const card = within(await screen.findByRole('region', { name: 'Why it failed' }));
      await user.click(card.getByRole('button', { name: 'Show the rest of why it failed' }));

      expect(card.getByLabelText('The rest of why it failed').textContent).toContain('No space left on device');
    });
  });

  it('shows why a cancelled job stopped, and the rest of a longer message on asking', async () => {
    fakeApi({ [ROUTE]: detail({ status: 'cancelled', error: 'Cancelled by ana.' }) });
    const first = render(<JobDetail id={ID} />);

    const card = within(await screen.findByRole('region', { name: 'Why it stopped' }));
    expect(card.getByRole('heading', { name: 'Why it stopped' })).toBeTruthy();
    expect(card.getByText('Cancelled by ana.')).toBeTruthy();
    expect(card.queryByRole('button')).toBeNull();
    first.unmount();

    fakeApi({ [ROUTE]: detail({ status: 'cancelled', error: 'The job was stopped when the factory stopped.\n\nIt had run for 3 minutes.' }) });
    const user = setupUser();
    render(<JobDetail id={ID} />);

    const stopped = within(await screen.findByRole('region', { name: 'Why it stopped' }));
    expect(stopped.getByText('The job was stopped when the factory stopped.')).toBeTruthy();
    await user.click(stopped.getByRole('button', { name: 'Show the rest of why it stopped' }));
    expect(stopped.getByLabelText('The rest of why it stopped').textContent).toBe('It had run for 3 minutes.');
  });

  it('offers only Cancel while a job is queued or running', async () => {
    fakeApi({ [ROUTE]: running() });
    render(<JobDetail id={ID} />);

    expect(await screen.findByRole('button', { name: 'Cancel job' })).toHaveProperty('disabled', false);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    expect(screen.queryByLabelText('Run a stage on this work item')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Download record' })).toBeNull();
    expect(screen.queryByRole('heading', { name: /Why it/ })).toBeNull();
  });

  it('offers a retry, another stage and the record to download once a job has failed', async () => {
    fakeApi({ [ROUTE]: detail() });
    render(<JobDetail id={ID} />);

    expect(await screen.findByRole('button', { name: 'Retry' })).toHaveProperty('disabled', false);
    expect(screen.getByRole('button', { name: 'Start' })).toHaveProperty('disabled', false);
    const record = screen.getByRole('link', { name: 'Download record' });
    expect(record.getAttribute('href')).toBe(`/api/jobs/${ID}/export`);
    expect(record.hasAttribute('download')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Cancel job' })).toBeNull();
  });

  it('does not offer a retry of a job that succeeded', async () => {
    fakeApi({ [ROUTE]: detail({ status: 'succeeded' }) });
    render(<JobDetail id={ID} />);

    expect(await screen.findByRole('button', { name: 'Start' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Download record' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel job' })).toBeNull();
  });

  it('cancels the job and loads it again to show what became of it', async () => {
    const api = fakeApi({ [ROUTE]: running(), [`POST /api/jobs/${ID}/cancel`]: {} });
    const user = setupUser();
    render(<JobDetail id={ID} />);

    const cancel = await screen.findByRole('button', { name: 'Cancel job' });
    api.answer(ROUTE, detail({ status: 'cancelled', error: 'Cancelled by ana.' }));
    await user.click(cancel);

    expect(await screen.findByText('Cancelled')).toBeTruthy();
    expect(api.sent(`POST /api/jobs/${ID}/cancel`)).toEqual([{ method: 'POST', path: `/api/jobs/${ID}/cancel`, body: {} }]);
    expect(api.sent(ROUTE)).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Cancel job' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.unanswered).toEqual([]);
  });

  it('cannot be cancelled twice while the server has not answered', async () => {
    const pending = deferred<object>();
    const api = fakeApi({ [ROUTE]: running(), [`POST /api/jobs/${ID}/cancel`]: () => pending.promise });
    const user = setupUser();
    render(<JobDetail id={ID} />);

    await user.click(await screen.findByRole('button', { name: 'Cancel job' }));
    expect(screen.getByRole('button', { name: 'Cancel job' })).toHaveProperty('disabled', true);

    pending.resolve({});
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel job' })).toHaveProperty('disabled', false));
    expect(api.sent(`POST /api/jobs/${ID}/cancel`)).toHaveLength(1);
  });

  it('keeps Cancel held after the server accepts it, until the job has been read again', async () => {
    const reloaded = deferred<JobDetailView>();
    const api = fakeApi({ [ROUTE]: running(), [`POST /api/jobs/${ID}/cancel`]: {} });
    const user = setupUser();
    render(<JobDetail id={ID} />);

    const cancel = await screen.findByRole('button', { name: 'Cancel job' });
    api.answer(ROUTE, () => reloaded.promise);
    await user.click(cancel);

    // The cancel has been answered and the job is being read again: a second click must not be possible in between.
    await waitFor(() => expect(api.sent(ROUTE)).toHaveLength(2));
    expect(screen.getByRole('button', { name: 'Cancel job' })).toHaveProperty('disabled', true);
    await user.click(screen.getByRole('button', { name: 'Cancel job' }));
    expect(api.sent(`POST /api/jobs/${ID}/cancel`)).toHaveLength(1);

    // A job that is still stopping when it is read again can be cancelled again.
    reloaded.resolve(running());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel job' })).toHaveProperty('disabled', false));
  });

  it('lets go of Cancel when the job cannot be read again after a cancel, and says why', async () => {
    const api = fakeApi({ [ROUTE]: running(), [`POST /api/jobs/${ID}/cancel`]: {} });
    const user = setupUser();
    render(<JobDetail id={ID} />);

    const cancel = await screen.findByRole('button', { name: 'Cancel job' });
    api.answer(ROUTE, refuse(500, 'The job could not be read.'));
    await user.click(cancel);

    await waitFor(() => expect(api.sent(ROUTE)).toHaveLength(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel job' })).toHaveProperty('disabled', false));
  });

  it('shows the reason when the server refuses to cancel', async () => {
    const api = fakeApi({ [ROUTE]: running(), [`POST /api/jobs/${ID}/cancel`]: refuse(403, 'Cancelling a job needs an operator.') });
    const user = setupUser();
    render(<JobDetail id={ID} />);

    await user.click(await screen.findByRole('button', { name: 'Cancel job' }));

    expect((await screen.findByRole('alert')).textContent).toBe('Cancelling a job needs an operator.');
    expect(screen.getByRole('button', { name: 'Cancel job' })).toHaveProperty('disabled', false);
    expect(screen.getByText('Running')).toBeTruthy();
    expect(api.sent(ROUTE)).toHaveLength(1);
  });

  it('retries the job and goes to the new job', async () => {
    const api = fakeApi({ [ROUTE]: detail(), [`POST /api/jobs/${ID}/retry`]: { job: asUpdate(detail(), { id: 'new job/1', status: 'queued' }) } });
    const user = setupUser();
    render(<JobDetail id={ID} />);

    await user.click(await screen.findByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(window.location.hash).toBe('#/jobs/new%20job%2F1'));
    expect(api.sent(`POST /api/jobs/${ID}/retry`)).toEqual([{ method: 'POST', path: `/api/jobs/${ID}/retry`, body: {} }]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.unanswered).toEqual([]);
  });

  it('says so, stays on the job and reads it again when a retry is accepted without naming the new job', async () => {
    const api = fakeApi({ [ROUTE]: detail(), [`POST /api/jobs/${ID}/retry`]: {} });
    const user = setupUser();
    render(<JobDetail id={ID} />);

    await user.click(await screen.findByRole('button', { name: 'Retry' }));

    expect((await screen.findByRole('alert')).textContent).toBe('The retry was accepted, but the server did not say which job it started. Look for the new job on the work item’s page.');
    expect(window.location.hash).toBe('');
    await waitFor(() => expect(api.sent(ROUTE)).toHaveLength(2));
    expect(screen.getByRole('heading', { level: 1, name: 'Implement: Add login' })).toBeTruthy();
  });

  it('shows the reason when the server refuses to retry, and stays on the job', async () => {
    fakeApi({ [ROUTE]: detail(), [`POST /api/jobs/${ID}/retry`]: refuse(409, 'The work item already has a job waiting.') });
    const user = setupUser();
    render(<JobDetail id={ID} />);

    await user.click(await screen.findByRole('button', { name: 'Retry' }));

    expect((await screen.findByRole('alert')).textContent).toBe('The work item already has a job waiting.');
    expect(window.location.hash).toBe('');
    expect(screen.getByRole('button', { name: 'Retry' })).toHaveProperty('disabled', false);
  });

  it('offers every stage to run on the work item, with Plan chosen to begin with', async () => {
    fakeApi({ [ROUTE]: detail() });
    render(<JobDetail id={ID} />);

    const stage = await screen.findByLabelText('Run a stage on this work item');
    expect(within(stage).getAllByRole('option').map((option) => option.textContent)).toEqual(['Triage', 'Refine', 'Plan', 'Implement', 'Review', 'Fix build', 'Address review', 'Add tests', 'Release notes']);
    expect(stage).toHaveProperty('value', 'plan');
  });

  it('starts the chosen stage for the job’s work item and goes to the new job', async () => {
    const api = fakeApi({ [ROUTE]: detail(), 'POST /api/work-items/start': { job: asUpdate(detail(), { id: 'fedcba9876543210', stage: 'review', status: 'queued' }) } });
    const user = setupUser();
    render(<JobDetail id={ID} />);

    await user.selectOptions(await screen.findByLabelText('Run a stage on this work item'), 'Review');
    await user.click(screen.getByRole('button', { name: 'Start' }));

    await waitFor(() => expect(window.location.hash).toBe('#/jobs/fedcba9876543210'));
    expect(api.sent('POST /api/work-items/start')).toEqual([{ method: 'POST', path: '/api/work-items/start', body: { project: 'Sigil', workItemId: 42, stage: 'review' } }]);
    expect(api.unanswered).toEqual([]);
  });

  it('starts the plan stage when no other stage is chosen', async () => {
    const api = fakeApi({ [ROUTE]: detail({ status: 'succeeded' }), 'POST /api/work-items/start': { job: asUpdate(detail(), { id: 'fedcba9876543210', stage: 'plan', status: 'queued' }) } });
    const user = setupUser();
    render(<JobDetail id={ID} />);

    await user.click(await screen.findByRole('button', { name: 'Start' }));

    await waitFor(() => expect(api.sent('POST /api/work-items/start').map((call) => call.body)).toEqual([{ project: 'Sigil', workItemId: 42, stage: 'plan' }]));
  });

  it('shows the reason when the server refuses to start a stage, and stays on the job', async () => {
    fakeApi({ [ROUTE]: detail(), 'POST /api/work-items/start': refuse(409, 'The repo is switched off.') });
    const user = setupUser();
    render(<JobDetail id={ID} />);

    await user.click(await screen.findByRole('button', { name: 'Start' }));

    expect((await screen.findByRole('alert')).textContent).toBe('The repo is switched off.');
    expect(window.location.hash).toBe('');
    expect(screen.getByRole('button', { name: 'Start' })).toHaveProperty('disabled', false);
  });

  it('follows the job’s stream from the beginning and says when it is live', async () => {
    fakeApi({ [ROUTE]: running() });
    render(<JobDetail id={ID} />);
    await screen.findByRole('heading', { level: 1 });

    expect(FakeEventSource.opened.map((source) => source.url)).toEqual([`/api/jobs/${ID}/stream?after=0`]);
    expect(screen.queryByText('Live')).toBeNull();
    expect(screen.getByText('Waiting for the agent’s first message.')).toBeTruthy();

    act(() => stream().onopen?.());
    expect(screen.getByText('Live')).toBeTruthy();
  });

  it('says a finished job recorded no messages when its stream is empty', async () => {
    fakeApi({ [ROUTE]: detail() });
    render(<JobDetail id={ID} />);

    expect(await screen.findByText('This job recorded no messages.')).toBeTruthy();
    expect(screen.queryByRole('listitem')).toBeNull();
  });

  it('says plainly that the transcript was removed under the retention policy, and when, instead of that nothing was recorded', async () => {
    const removedAt = 1_790_000_000_000;
    fakeApi({ [ROUTE]: detail({ transcriptRemovedAt: removedAt }) });
    render(<JobDetail id={ID} />);

    const note = await screen.findByRole('note');
    expect(note.textContent).toBe(`This job’s transcript was removed under the retention policy on ${when(removedAt)}. The job’s record, its cost and its outcome are kept.`);
    expect(screen.queryByText('This job recorded no messages.')).toBeNull();
    expect(screen.queryByText('Waiting for the agent’s first message.')).toBeNull();
    // The job itself is still shown.
    expect(screen.getByRole('heading', { level: 1, name: 'Implement: Add login' })).toBeTruthy();
  });

  it('adds each message to the transcript as it arrives', async () => {
    fakeApi({ [ROUTE]: running() });
    render(<JobDetail id={ID} />);
    await screen.findByRole('heading', { level: 1 });

    say('event', events[0]);
    expect(screen.queryByText('Waiting for the agent’s first message.')).toBeNull();
    expect(lines()).toHaveLength(1);
    expect(lines()[0]!.textContent).toContain('SystemJob started');
    expect(screen.getByText('Model claude-test. Tools: Bash, Read.')).toBeTruthy();

    say('event', events[1]);
    say('event', events[2]);
    say('event', events[3]);
    expect(lines()).toHaveLength(5);
    expect(lines()[1]!.textContent).toContain('AssistantTurn 1');
    expect(within(lines()[1]!).getByText('I will run the tests.')).toBeTruthy();
    expect(lines()[2]!.textContent).toContain('Tool callBash npm test');
    expect(lines()[3]!.textContent).toContain('Tool result2 lines');
    expect(lines()[4]!.textContent).toContain('SystemRun finished');
  });

  it('says where the agent ran its commands: in the sandbox with the hosts they could reach, or without one, marked on the job', async () => {
    fakeApi({ [ROUTE]: running() });
    render(<JobDetail id={ID} />);
    await screen.findByRole('heading', { level: 1 });

    say('event', { seq: 1, type: 'sandbox', payload: { sandboxed: true, allowedHosts: ['registry.npmjs.org', 'pypi.org'] }, createdAt: 1 });
    expect(lines()[0]!.textContent).toContain('SystemCommands run in the sandbox');
    expect(screen.getByText("The agent's shell commands run in its sandbox, and can reach only registry.npmjs.org, pypi.org.")).toBeTruthy();
    expect(screen.queryByText('Ran without a sandbox')).toBeNull();

    say('event', { seq: 2, type: 'sandbox', payload: { sandboxed: true, allowedHosts: [] }, createdAt: 2 });
    expect(screen.getByText("The agent's shell commands run in its sandbox, with no network.")).toBeTruthy();

    say('event', { seq: 3, type: 'sandbox', payload: { sandboxed: false, reason: 'no sandbox runs on this machine' }, createdAt: 3 });
    expect(lines()[2]!.textContent).toContain('SystemRan without a sandbox');
    expect(screen.getByText("The agent's shell commands ran unconfined, as the service's account, with its network access: no sandbox runs on this machine.")).toBeTruthy();
    // Marked beside the job's status too, where it is seen without reading the transcript.
    expect(screen.getAllByText('Ran without a sandbox')).toHaveLength(2);
  });

  it('says only that a job ran without a sandbox when its event gives no reason or no hosts', async () => {
    fakeApi({ [ROUTE]: running() });
    render(<JobDetail id={ID} />);
    await screen.findByRole('heading', { level: 1 });

    say('event', { seq: 1, type: 'sandbox', payload: { sandboxed: false }, createdAt: 1 });
    say('event', { seq: 2, type: 'sandbox', payload: null, createdAt: 2 });

    expect(screen.getByText("The agent's shell commands ran unconfined, as the service's account, with its network access: no reason was given.")).toBeTruthy();
    expect(screen.getByText("The agent's shell commands run in its sandbox, with no network.")).toBeTruthy();
  });

  it('shows a message once when the stream sends it twice', async () => {
    fakeApi({ [ROUTE]: running() });
    render(<JobDetail id={ID} />);
    await screen.findByRole('heading', { level: 1 });

    say('event', events[0]);
    say('event', events[0]);

    expect(lines()).toHaveLength(1);
  });

  it('keeps a tool’s input and output folded until Show is pressed', async () => {
    fakeApi({ [ROUTE]: running() });
    const user = setupUser();
    render(<JobDetail id={ID} />);
    await screen.findByRole('heading', { level: 1 });
    say('event', events[1]);
    say('event', events[2]);

    const call = lines()[1]!;
    const result = lines()[2]!;
    expect(within(lines()[0]!).queryByRole('button')).toBeNull();
    expect(within(call).getByRole('button', { name: 'Show the tool call: Bash npm test' }).getAttribute('aria-expanded')).toBe('false');
    expect(call.textContent).not.toContain('"command": "npm test"');
    expect(result.textContent).not.toContain('all passed');

    await user.click(within(call).getByRole('button', { name: 'Show the tool call: Bash npm test' }));
    expect(within(call).getByRole('button', { name: 'Hide the tool call: Bash npm test' }).getAttribute('aria-expanded')).toBe('true');
    expect(call.textContent).toContain('"command": "npm test"');
    expect(result.textContent).not.toContain('all passed');

    await user.click(within(call).getByRole('button', { name: 'Hide the tool call: Bash npm test' }));
    expect(call.textContent).not.toContain('"command": "npm test"');
    expect(within(call).getByRole('button', { name: 'Show the tool call: Bash npm test' }).getAttribute('aria-expanded')).toBe('false');
  });

  describe('what the agent wrote, in Markdown', () => {
    const answer = (text: string, seq = 2): JobEventView => ({ seq, type: 'assistant', payload: { content: [{ type: 'text', text }] }, createdAt: 1_780_000_062_000 });

    it('shows its headings, lists, bold text, code and links formatted, with none of their marks', async () => {
      fakeApi({ [ROUTE]: running() });
      render(<JobDetail id={ID} />);
      await screen.findByRole('heading', { level: 1 });
      say('event', events[0]);
      say('event', answer('I added `remaining()`.\n\n## Changes\n\n- **`lib/tasks.js`**: the method\n  - a nested item\n\n```js\nconst a = 1;\n```\n\nSee [the docs](https://example.com/docs).'));

      const turn = lines()[1]!;
      // The agent's "##" is a heading below the screen's own, which go to level 2.
      expect(within(turn).getByRole('heading', { name: 'Changes', level: 4 })).toBeTruthy();
      const items = within(turn).getAllByRole('listitem');
      expect(items.map((item) => item.textContent)).toEqual(['lib/tasks.js: the methoda nested item', 'a nested item']);
      expect(within(items[0]!).getByText('lib/tasks.js').closest('strong')).not.toBeNull();
      expect(within(turn).getByText('remaining()').tagName).toBe('CODE');
      expect(within(turn).getByText('const a = 1;').tagName).toBe('PRE');
      const link = within(turn).getByRole('link', { name: 'the docs' });
      expect(link.getAttribute('href')).toBe('https://example.com/docs');
      expect(link.getAttribute('target')).toBe('_blank');
      expect(turn.textContent).not.toMatch(/##|\*\*|`/);
    });

    it('shows HTML as text and a link to anything but a web address as written, never as markup or a link', async () => {
      fakeApi({ [ROUTE]: running() });
      render(<JobDetail id={ID} />);
      await screen.findByRole('heading', { level: 1 });
      say('event', events[0]);
      say('event', answer('<img src=x onerror="alert(1)"> and [click](javascript:alert(1))'));

      const turn = lines()[1]!;
      expect(turn.querySelector('img')).toBeNull();
      expect(within(turn).queryByRole('link')).toBeNull();
      expect(within(turn).getByText('<img src=x onerror="alert(1)"> and [click](javascript:alert(1))')).toBeTruthy();
    });

    it('formats the summary of its thinking too, and leaves the factory’s own lines as plain text', async () => {
      fakeApi({ [ROUTE]: running() });
      const user = setupUser();
      render(<JobDetail id={ID} />);
      await screen.findByRole('heading', { level: 1 });
      say('event', events[0]);
      say('event', { seq: 2, type: 'assistant', payload: { content: [{ type: 'thinking', thinking: 'The **tests** pass.' }] }, createdAt: 1_780_000_061_500 });
      say('event', { seq: 3, type: 'error', payload: { message: 'Failed with **stars**' }, createdAt: 1_780_000_062_500 });

      await user.click(screen.getByRole('button', { name: 'Show the thinking: 3 words' }));
      expect(within(lines()[1]!).getByText('tests').tagName).toBe('STRONG');
      expect(within(lines()[2]!).getByText('Failed with **stars**')).toBeTruthy();
    });
  });

  describe("the agent's thinking", () => {
    const SUMMARY = 'The tests have not run yet, so I will run them before changing anything.';
    const thinking: JobEventView[] = [
      events[0]!,
      { seq: 2, type: 'assistant', payload: { content: [{ type: 'thinking', thinking: SUMMARY }] }, createdAt: 1_780_000_061_500 },
      { ...events[1]!, seq: 3 },
      { seq: 4, type: 'assistant', payload: { content: [{ type: 'thinking', thinking: 'They passed.' }, { type: 'text', text: 'All tests pass.' }] }, createdAt: 1_780_000_063_500 },
    ];

    it('shows each summary as a folded Thinking line before the answer or tool call it led to', async () => {
      fakeApi({ [ROUTE]: running() });
      const user = setupUser();
      render(<JobDetail id={ID} />);
      await screen.findByRole('heading', { level: 1 });
      thinking.forEach((event) => say('event', event));

      expect(lines().map((line) => line.textContent)).toEqual([
        expect.stringContaining('SystemJob started'),
        expect.stringContaining('Thinking14 words'),
        expect.stringContaining('AssistantTurn 1'),
        expect.stringContaining('Tool callBash npm test'),
        expect.stringContaining('Thinking2 words'),
        expect.stringContaining('AssistantTurn 2'),
      ]);
      const first = lines()[1]!;
      const show = within(first).getByRole('button', { name: 'Show the thinking: 14 words' });
      expect(show.getAttribute('aria-expanded')).toBe('false');
      expect(screen.queryByText(SUMMARY)).toBeNull();

      await user.click(show);
      expect(within(first).getByRole('button', { name: 'Hide the thinking: 14 words' }).getAttribute('aria-expanded')).toBe('true');
      expect(within(first).getByText(SUMMARY)).toBeTruthy();
      // Only the line opened is open.
      expect(screen.queryByText('They passed.')).toBeNull();

      await user.click(within(first).getByRole('button', { name: 'Hide the thinking: 14 words' }));
      expect(screen.queryByText(SUMMARY)).toBeNull();
      // What a Thinking line is, behind the transcript's Info button.
      expect(await aboutText('Thinking')).toContain('summary of the agent’s reasoning, which came before the answer or tool call below it');
    });

    it('opens with every other line when all are unfolded', async () => {
      fakeApi({ [ROUTE]: running() });
      const user = setupUser();
      render(<JobDetail id={ID} />);
      await screen.findByRole('heading', { level: 1 });
      thinking.forEach((event) => say('event', event));

      await user.click(screen.getByRole('button', { name: 'Expand all' }));
      expect(within(lines()[1]!).getByText(SUMMARY)).toBeTruthy();
      expect(within(lines()[4]!).getByText('They passed.')).toBeTruthy();
      expect(screen.getAllByRole('button', { name: /^Hide the thinking: / })).toHaveLength(2);
    });

    it('shows nothing for thinking with no text, as an older job has, and no Thinking line in a job without thinking', async () => {
      fakeApi({ [ROUTE]: running() });
      render(<JobDetail id={ID} />);
      await screen.findByRole('heading', { level: 1 });
      say('event', events[0]);
      say('event', { seq: 2, type: 'assistant', payload: { content: [{ type: 'thinking', thinking: '', signature: 'opaque' }] }, createdAt: 1_780_000_061_500 });
      say('event', { ...events[1]!, seq: 3 });

      expect(lines().map((line) => line.textContent)).toEqual([expect.stringContaining('SystemJob started'), expect.stringContaining('AssistantTurn 1'), expect.stringContaining('Tool callBash npm test')]);
      expect(screen.queryByText('Thinking')).toBeNull();
      expect(screen.queryByRole('button', { name: /thinking/i })).toBeNull();
    });
  });

  it('unfolds and folds every line at once', async () => {
    fakeApi({ [ROUTE]: running() });
    const user = setupUser();
    render(<JobDetail id={ID} />);
    await screen.findByRole('heading', { level: 1 });
    say('event', events[1]);
    say('event', events[2]);

    await user.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(lines()[1]!.textContent).toContain('"command": "npm test"');
    expect(lines()[2]!.textContent).toContain('all passed');
    expect(screen.getAllByRole('button', { name: /^Hide the tool (call|result): / })).toHaveLength(2);

    // One line folded by hand stays folded; the rest stay open.
    await user.click(within(lines()[2]!).getByRole('button', { name: 'Hide the tool result: 2 lines' }));
    expect(lines()[1]!.textContent).toContain('"command": "npm test"');
    expect(lines()[2]!.textContent).not.toContain('all passed');

    await user.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(lines()[1]!.textContent).not.toContain('"command": "npm test"');
    expect(lines()[2]!.textContent).not.toContain('all passed');
    expect(screen.getAllByRole('button', { name: /^Show the tool (call|result): / })).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Expand all' })).toBeTruthy();
  });

  it('marks a tool that failed and a run that ended with an error', async () => {
    fakeApi({ [ROUTE]: running() });
    render(<JobDetail id={ID} />);
    await screen.findByRole('heading', { level: 1 });

    say('event', { seq: 1, type: 'user', payload: { content: [{ type: 'tool_result', content: 'exit code 1', is_error: true }] }, createdAt: 1_780_000_063_000 });
    say('event', { seq: 2, type: 'error', payload: { message: 'The agent stopped answering.' }, createdAt: 1_780_000_064_000 });
    say('event', { seq: 3, type: 'result', payload: { subtype: 'error_max_turns', errors: ['Turn limit reached.'] }, createdAt: 1_780_000_065_000 });

    expect(lines()[0]!.textContent).toContain('Tool resultFailed');
    expect(lines()[1]!.textContent).toContain('ErrorError');
    expect(within(lines()[1]!).getByText('The agent stopped answering.')).toBeTruthy();
    expect(lines()[2]!.textContent).toContain('SystemRun ended with an error');
    expect(within(lines()[2]!).getByText('Turn limit reached.')).toBeTruthy();
  });

  it('shows a command that returned a non-zero exit code as a finished call with the code, not as a failed one', async () => {
    fakeApi({ [ROUTE]: running() });
    const user = setupUser();
    render(<JobDetail id={ID} />);
    await screen.findByRole('heading', { level: 1 });

    say('event', { seq: 1, type: 'assistant', payload: { content: [{ type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'npx prettier --check src' } }] }, createdAt: 1_780_000_062_000 });
    say('event', { seq: 2, type: 'user', payload: { content: [{ type: 'tool_result', tool_use_id: 'tool-1', is_error: true, content: 'Exit code 1\n[warn] src/app.ts' }] }, createdAt: 1_780_000_063_000 });
    // A command that could not run at all is still a failed call.
    say('event', { seq: 3, type: 'assistant', payload: { content: [{ type: 'tool_use', id: 'tool-2', name: 'Bash', input: { command: 'curl example.org' } }] }, createdAt: 1_780_000_064_000 });
    say('event', { seq: 4, type: 'user', payload: { content: [{ type: 'tool_result', tool_use_id: 'tool-2', is_error: true, content: 'Permission to use Bash has been denied.' }] }, createdAt: 1_780_000_065_000 });

    const finished = lines()[1]!;
    expect(finished.textContent).toContain('Tool result2 lines');
    expect(finished.textContent).not.toContain('Failed');
    expect(within(finished).getByText('exit code 1')).toBeTruthy();
    await user.click(within(finished).getByRole('button', { name: 'Show the tool result: 2 lines' }));
    expect(finished.textContent).toContain('[warn] src/app.ts');

    expect(lines()[3]!.textContent).toContain('Tool resultFailed');
    expect(within(lines()[3]!).queryByText(/exit code/)).toBeNull();
    expect(screen.getAllByText(/^exit code/)).toHaveLength(1);
  });

  it('keeps the job’s status, turns and cost current from the stream, and changes what it offers', async () => {
    const job = running();
    fakeApi({ [ROUTE]: job });
    render(<JobDetail id={ID} />);
    expect(await screen.findByText('Running')).toBeTruthy();
    expect(screen.getByText('3 of 40')).toBeTruthy();

    say('job', asUpdate(job, { numTurns: 9, costUsd: 2.5 }));
    expect(screen.getByText('9 of 40')).toBeTruthy();
    expect(screen.getByText('$2.50 of $5.00')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel job' })).toBeTruthy();

    say('job', asUpdate(job, { status: 'succeeded', numTurns: 11, costUsd: 3, durationMs: 45_000, finishedAt: 1_780_000_105_000 }));
    expect(screen.getByText('Succeeded')).toBeTruthy();
    expect(screen.getByText('11 of 40')).toBeTruthy();
    expect(facts()).toMatchObject({ Duration: '45s', 'Work item': 'Comment posted' });
    expect(screen.queryByRole('button', { name: 'Cancel job' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Start' })).toBeTruthy();
    // What only the first load carries is kept: the links into Azure DevOps.
    expect(screen.getByRole('link', { name: 'User Story #42' })).toBeTruthy();
  });

  it('ignores a job the stream sends that is not this one', async () => {
    const job = running();
    fakeApi({ [ROUTE]: job });
    render(<JobDetail id={ID} />);
    await screen.findByText('Running');

    say('job', asUpdate(job, { id: 'fedcba9876543210', status: 'failed', numTurns: 30 }));

    expect(screen.getByText('Running')).toBeTruthy();
    expect(screen.getByText('3 of 40')).toBeTruthy();
  });

  it('stops being live and closes the stream when the stream says it has ended', async () => {
    fakeApi({ [ROUTE]: running() });
    render(<JobDetail id={ID} />);
    await screen.findByRole('heading', { level: 1 });
    act(() => stream().onopen?.());
    expect(screen.getByText('Live')).toBeTruthy();

    say('end');

    expect(screen.queryByText('Live')).toBeNull();
    expect(stream().closed).toBe(true);
    expect(FakeEventSource.opened).toHaveLength(1);
  });

  it('reopens a dropped stream after three seconds, from the last message it saw', async () => {
    fakeApi({ [ROUTE]: running() });
    render(<JobDetail id={ID} />);
    await screen.findByRole('heading', { level: 1 });
    act(() => stream().onopen?.());
    say('event', events[0]);
    say('event', events[1]);
    const first = stream();

    vi.useFakeTimers();
    act(() => first.onerror?.());
    expect(screen.queryByText('Live')).toBeNull();
    expect(first.closed).toBe(true);
    act(() => void vi.advanceTimersByTime(2_999));
    expect(FakeEventSource.opened).toHaveLength(1);
    act(() => void vi.advanceTimersByTime(1));

    expect(FakeEventSource.opened.map((source) => source.url)).toEqual([`/api/jobs/${ID}/stream?after=0`, `/api/jobs/${ID}/stream?after=2`]);
    // The messages already shown stay, and new ones are added after them.
    say('event', events[2]);
    expect(lines()).toHaveLength(4);
  });

  it('does not reopen a stream that has ended', async () => {
    fakeApi({ [ROUTE]: running() });
    render(<JobDetail id={ID} />);
    await screen.findByRole('heading', { level: 1 });
    const first = stream();

    vi.useFakeTimers();
    say('end');
    act(() => first.onerror?.());
    act(() => void vi.advanceTimersByTime(10_000));

    expect(FakeEventSource.opened).toHaveLength(1);
  });

  it('closes the stream when the screen is left, and does not reopen one that had dropped', async () => {
    fakeApi({ [ROUTE]: running() });
    const { unmount } = render(<JobDetail id={ID} />);
    await screen.findByRole('heading', { level: 1 });
    const first = stream();
    expect(first.closed).toBe(false);

    vi.useFakeTimers();
    act(() => first.onerror?.());
    unmount();
    act(() => void vi.advanceTimersByTime(10_000));

    expect(first.closed).toBe(true);
    expect(FakeEventSource.opened).toHaveLength(1);
  });

  it('asks for a job and its stream by an ID made safe for an address', async () => {
    const api = fakeApi({ 'GET /api/jobs/a%2Fb%20c': detail({ id: 'a/b c' }) });
    render(<JobDetail id="a/b c" />);

    expect(await screen.findByRole('link', { name: 'Download record' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Download record' }).getAttribute('href')).toBe('/api/jobs/a%2Fb%20c/export');
    expect(FakeEventSource.opened.map((source) => source.url)).toEqual(['/api/jobs/a%2Fb%20c/stream?after=0']);
    expect(api.unanswered).toEqual([]);
  });
});

describe('JobDetail: a job of the reference suite', () => {
  it("is labelled as the suite's, linking to its run", async () => {
    fakeApi({ [ROUTE]: detail({ referenceRunId: 'gywjx' }) });
    render(<JobDetail id={ID} />);

    expect((await screen.findByRole('link', { name: 'Reference suite, run gywjx' })).getAttribute('href')).toBe('#/validation/gywjx');
  });

  it('has no label for real work', async () => {
    fakeApi({ [ROUTE]: detail() });
    render(<JobDetail id={ID} />);

    await screen.findByRole('heading', { level: 1, name: 'Implement: Add login' });
    expect(screen.queryByRole('link', { name: /Reference suite/ })).toBeNull();
  });
});
