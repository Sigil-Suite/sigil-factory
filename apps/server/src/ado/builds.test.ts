// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { AdoBuilds, VALIDATION_STEP } from './builds.js';
import { fakeAdo, type CannedResponse, type RecordedRequest } from './testing.js';

const PROJECT = 'Contoso Labs';

function buildsWith(respond: (request: RecordedRequest, index: number) => CannedResponse) {
  const ado = fakeAdo(respond);
  return { ...ado, builds: new AdoBuilds(ado.client) };
}

describe('AdoBuilds', () => {
  describe('latest', () => {
    it('returns the most recently queued run across the refs', async () => {
      const { builds, requests } = buildsWith((request) =>
        request.url.searchParams.get('branchName') === 'refs/pull/7/merge'
          ? { json: { value: [{ id: 31, buildNumber: '20261123.4', status: 'completed', result: 'failed', sourceVersion: 'abc', definition: { name: 'CI' }, queueTime: '2026-11-23T03:00:00Z' }] } }
          : { json: { value: [{ id: 30, status: 'completed', result: 'succeeded', queueTime: '2026-11-23T02:00:00Z' }] } },
      );

      const build = await builds.latest(PROJECT, ['refs/heads/factory/wi-42', 'refs/pull/7/merge']);

      expect(build).toEqual({ id: 31, number: '20261123.4', pipeline: 'CI', finished: true, succeeded: false, result: 'failed', commit: 'abc' });
      expect(requests[0]!.url.pathname).toBe('/example/Contoso%20Labs/_apis/build/builds');
      expect(requests[0]!.url.searchParams.get('queryOrder')).toBe('queueTimeDescending');
    });

    it('reports a run that is still going as not finished', async () => {
      const { builds } = buildsWith(() => ({ json: { value: [{ id: 5, status: 'inProgress' }] } }));

      expect(await builds.latest(PROJECT, ['refs/heads/x'])).toMatchObject({ finished: false, succeeded: false, result: 'inProgress' });
    });

    it('gives the ref a run was queued on, and for a run of a pull request the head commit that was merged', async () => {
      const merge = { id: 31, status: 'completed', result: 'succeeded', sourceBranch: 'refs/pull/7/merge', sourceVersion: 'mergecommit', triggerInfo: { 'pr.sourceSha': 'headcommit', 'pr.number': '7' } };
      const branch = { id: 32, status: 'completed', result: 'succeeded', sourceBranch: 'refs/heads/factory/wi-42', sourceVersion: 'headcommit', triggerInfo: {} };

      expect(await buildsWith(() => ({ json: { value: [merge] } })).builds.latest(PROJECT, ['refs/pull/7/merge'])).toMatchObject({ commit: 'mergecommit', ref: 'refs/pull/7/merge', sourceCommit: 'headcommit' });
      const onBranch = await buildsWith(() => ({ json: { value: [branch] } })).builds.latest(PROJECT, ['refs/heads/factory/wi-42']);
      expect(onBranch).toMatchObject({ commit: 'headcommit', ref: 'refs/heads/factory/wi-42' });
      expect(onBranch).not.toHaveProperty('sourceCommit');
    });

    it("takes the merged head commit from the run's variables when triggerInfo does not give it", async () => {
      // As build 324 was read on 27 November 2026: a pull request run cancelled as it started.
      const parameters = JSON.stringify({ 'system.pullRequest.pullRequestId': '181', 'system.pullRequest.sourceCommitId': 'headcommit' });
      const cancelled = { id: 324, status: 'completed', result: 'canceled', sourceBranch: 'refs/pull/181/merge', sourceVersion: 'mergecommit', triggerInfo: { 'pr.number': '181' }, parameters };

      expect(await buildsWith(() => ({ json: { value: [cancelled] } })).builds.latest(PROJECT, ['refs/pull/181/merge'])).toMatchObject({ commit: 'mergecommit', sourceCommit: 'headcommit' });
      for (const unreadable of ['not json', '[]', '{"system.pullRequest.sourceCommitId": 7}', 'null']) {
        expect(await buildsWith(() => ({ json: { value: [{ ...cancelled, parameters: unreadable }] } })).builds.latest(PROJECT, ['refs/pull/181/merge'])).not.toHaveProperty('sourceCommit');
      }
    });

    it('returns null when the refs have no runs', async () => {
      const { builds } = buildsWith(() => ({ json: { value: [] } }));

      expect(await builds.latest(PROJECT, ['refs/heads/x'])).toBeNull();
    });
  });

  describe('failureLog', () => {
    it('gives the errors and the end of the log of each failed step', async () => {
      const lines = Array.from({ length: 250 }, (_, index) => `2026-11-23T03:00:00.0000000Z line ${index + 1}`);
      const { builds, requests } = buildsWith((request) =>
        request.url.pathname.endsWith('/timeline')
          ? {
              json: {
                records: [
                  { type: 'Task', name: 'Install', result: 'succeeded', log: { id: 3 } },
                  { type: 'Task', name: 'Test', result: 'failed', log: { id: 7 }, issues: [{ type: 'error', message: 'Bash exited with code 1' }, { type: 'warning', message: 'ignored' }] },
                  { type: 'Job', name: 'Job', result: 'failed' },
                ],
              },
            }
          : { json: { count: lines.length, value: lines } },
      );

      const log = await builds.failureLog(PROJECT, 31);

      expect(log).toContain('### Failed step: Test\nErrors:\n- Bash exited with code 1\nLog:\n(the last 200 of 250 log lines)\nline 51\n');
      expect(log.endsWith('line 250')).toBe(true);
      expect(log).not.toContain('Install');
      expect(log).not.toContain('ignored');
      expect(requests.map((request) => request.url.pathname)).toEqual([
        '/example/Contoso%20Labs/_apis/build/builds/31/timeline',
        '/example/Contoso%20Labs/_apis/build/builds/31/logs/7',
      ]);
    });

    it('says so when no step failed', async () => {
      const { builds } = buildsWith(() => ({ json: { records: [{ type: 'Task', name: 'Test', result: 'succeeded' }] } }));

      expect(await builds.failureLog(PROJECT, 31)).toBe('Azure DevOps reports no failed step for this run.');
    });

    it('handles a failed step without a log', async () => {
      const { builds } = buildsWith(() => ({ json: { records: [{ type: 'Task', name: 'Checkout', result: 'failed' }] } }));

      expect(await builds.failureLog(PROJECT, 31)).toBe('### Failed step: Checkout\nLog:\n(no log is available for this step)');
    });

    it('gives why Azure DevOps refused to start a run that has no timeline', async () => {
      // As build 321 was read on 27 November 2026: it failed when it was queued, and its timeline answered with no body.
      const message = 'The pipeline is not valid. Job Job: Step deployKey input secureFile references secure file sigil-factory-deploy.key which could not be found.';
      const { builds, requests } = buildsWith((request) =>
        request.url.pathname.endsWith('/timeline') ? { status: 204 } : { json: { id: 321, status: 'completed', result: 'failed', validationResults: [{ result: 'error', message }, { result: 'ok', message: 'fine' }] } },
      );

      expect(await builds.failureLog(PROJECT, 321)).toBe(`The run stopped before any step ran, so it has no steps or logs. Azure DevOps refused to start it:\n- error: ${message}`);
      expect(requests.map((request) => request.url.pathname)).toEqual(['/example/Contoso%20Labs/_apis/build/builds/321/timeline', '/example/Contoso%20Labs/_apis/build/builds/321']);

      const silent = buildsWith((request) => (request.url.pathname.endsWith('/timeline') ? { status: 204 } : { json: { id: 322 } }));
      expect(await silent.builds.failureLog(PROJECT, 322)).toBe('The run stopped before any step ran, so it has no steps or logs. Azure DevOps gives no reason.');
    });
  });

  describe('failedSteps (story 712)', () => {
    it("gives each failed step with its job, its errors and the end of its log, reading only the logs it passes on", async () => {
      const lines = Array.from({ length: 300 }, (_, index) => `2026-12-06T03:00:00.0000000Z line ${index + 1}`);
      const { builds, requests } = buildsWith((request) =>
        request.url.pathname.endsWith('/timeline')
          ? {
              json: {
                records: [
                  { id: 'stage', type: 'Stage', name: '__default' },
                  { id: 'phase', parentId: 'stage', type: 'Phase', name: 'Tests' },
                  { id: 'linux', parentId: 'phase', type: 'Job', name: 'Unit tests linux', result: 'succeeded' },
                  { id: 'windows', parentId: 'phase', type: 'Job', name: 'Unit tests windows', result: 'failed' },
                  { id: 't1', parentId: 'linux', type: 'Task', name: 'cargo test', result: 'succeeded', log: { id: 4 } },
                  { id: 't2', parentId: 'windows', type: 'Task', name: 'cargo test', result: 'failed', log: { id: 9 }, issues: [{ type: 'error', message: "Bash exited with code '101'." }, { type: 'warning', message: 'ignored' }] },
                  { id: 't3', parentId: 'gone', type: 'Task', name: 'Publish', result: 'failed' },
                  { id: 't4', parentId: 'windows', type: 'Task', name: 'Clippy', result: 'failed', log: { id: 11 } },
                ],
              },
            }
          : { json: { count: lines.length, value: lines } },
      );

      const failed = await builds.failedSteps(PROJECT, 538, { steps: 2, lines: 150 });

      expect(failed.total).toBe(3);
      expect(failed.steps).toEqual([
        { step: 'cargo test', job: 'Unit tests windows', errors: ["Bash exited with code '101'."], logTail: Array.from({ length: 150 }, (_, index) => `line ${151 + index}`), logLines: 300, command: null },
        // A step whose parent is not a job it can name, and with no log.
        { step: 'Publish', job: null, errors: [], logTail: [], logLines: 0, command: null },
      ]);
      expect(requests.map((request) => request.url.pathname)).toEqual(['/example/Contoso%20Labs/_apis/build/builds/538/timeline', '/example/Contoso%20Labs/_apis/build/builds/538/logs/9']);
    });

    it('gives the command the head of the whole log shows, though only its end is passed on (bug 738)', async () => {
      const lines = [
        '2026-12-06T23:19:18.4544437Z Generating script.',
        '2026-12-06T23:19:18.4550821Z Script contents:',
        '2026-12-06T23:19:18.4552805Z npm run test:browser',
        '2026-12-06T23:19:18.4554410Z ========================== Starting Command Output ===========================',
        ...Array.from({ length: 300 }, (_, index) => `2026-12-06T23:19:19.0000000Z line ${index + 1}`),
      ];
      const { builds } = buildsWith((request) =>
        request.url.pathname.endsWith('/timeline') ? { json: { records: [{ id: 't', type: 'Task', name: 'Browser tests', result: 'failed', log: { id: 9 } }] } } : { json: { count: lines.length, value: lines } },
      );

      const [step] = (await builds.failedSteps(PROJECT, 551, { steps: 5, lines: 150 })).steps;
      expect(step!.command).toBe('npm run test:browser');
      expect(step!.logTail).not.toContain('npm run test:browser');
      expect(await builds.failureLog(PROJECT, 551)).toContain('### Failed step: Browser tests\nCommand, as its log shows it:\nnpm run test:browser\nLog:\n(the last 200 of 304 log lines)\n');
    });

    it('gives none for a run that stopped before any step ran, or one with no failed step', async () => {
      expect(await buildsWith(() => ({ status: 204 })).builds.failedSteps(PROJECT, 321, { steps: 5, lines: 150 })).toEqual({ steps: [], total: 0 });
      expect(await buildsWith(() => ({ json: { records: [{ type: 'Task', name: 'Test', result: 'succeeded' }] } })).builds.failedSteps(PROJECT, 31, { steps: 5, lines: 150 })).toEqual({ steps: [], total: 0 });
    });
  });

  describe('issues', () => {
    it('gives the errors and warnings of every step that has any, whatever the step or the run came to, and reads no log', async () => {
      const { builds, requests } = buildsWith(() => ({
        json: {
          records: [
            { type: 'Stage', name: 'Build', result: 'failed', issues: [] },
            { type: 'Job', name: 'Job', result: 'failed', issues: [{ type: 'error', message: 'The job ran longer than the maximum time of 60 minutes.' }] },
            { type: 'Task', name: 'Install', result: 'succeeded', log: { id: 3 }, issues: [] },
            {
              type: 'Task',
              name: 'Lint',
              result: 'succeededWithIssues',
              log: { id: 5 },
              issues: [{ type: 'warning', message: 'src/app.ts(3,7): warning no-unused-vars', data: { sourcepath: 'src/app.ts', linenumber: '3', columnnumber: '7' } }],
            },
            { type: 'Task', name: 'Test', result: 'failed', log: { id: 7 }, issues: [{ type: 'error', message: 'Bash exited with code 1' }, { type: 'warning', message: 'Node 16 is deprecated.' }] },
            { type: 'Task', name: 'Publish', result: 'skipped' },
          ],
        },
      }));

      const steps = await builds.issues(PROJECT, 31);

      expect(steps).toEqual([
        { step: 'Job', result: 'failed', issues: [{ type: 'error', message: 'The job ran longer than the maximum time of 60 minutes.' }] },
        { step: 'Lint', result: 'succeededWithIssues', issues: [{ type: 'warning', message: 'src/app.ts(3,7): warning no-unused-vars' }] },
        { step: 'Test', result: 'failed', issues: [{ type: 'error', message: 'Bash exited with code 1' }, { type: 'warning', message: 'Node 16 is deprecated.' }] },
      ]);
      expect(requests.map((request) => `${request.method} ${request.url.pathname}`)).toEqual(['GET /example/Contoso%20Labs/_apis/build/builds/31/timeline']);
      expect(requests[0]!.url.searchParams.get('api-version')).toBe('7.1');
    });

    it('leaves out an issue of another kind or with no message, and a step left with none', async () => {
      const { builds } = buildsWith(() => ({
        json: {
          records: [
            { type: 'Task', issues: [{ type: 'error', message: 'No name.' },{ type: 'error' }, { type: 'error', message: '' }] },
            { type: 'Task', name: 'Scan', issues: [{ type: 'info', message: 'Scanned 12 files.' }, { message: 'No type.' }] },
          ],
        },
      }));

      expect(await builds.issues(PROJECT, 31)).toEqual([{ step: 'unnamed', result: '', issues: [{ type: 'error', message: 'No name.' }] }]);
    });

    it('gives nothing for a run with no issues, or with no timeline', async () => {
      const green = buildsWith(() => ({ json: { records: [{ type: 'Task', name: 'Test', result: 'succeeded', issues: [] }] } }));
      const empty = buildsWith(() => ({ json: {} }));

      expect(await green.builds.issues(PROJECT, 31)).toEqual([]);
      expect(await empty.builds.issues(PROJECT, 32)).toEqual([]);
    });

    it('gives what refused a run that has no timeline as the issues of one step', async () => {
      const { builds } = buildsWith((request) =>
        request.url.pathname.endsWith('/timeline')
          ? { status: 204 }
          : { json: { id: 321, validationResults: [{ result: 'error', message: 'The pipeline is not valid.' }, { result: 'warning', message: 'A variable is unused.' }, { result: 'error' }] } },
      );

      expect(await builds.issues(PROJECT, 321)).toEqual([
        { step: VALIDATION_STEP, result: 'failed', issues: [{ type: 'error', message: 'The pipeline is not valid.' }, { type: 'warning', message: 'A variable is unused.' }] },
      ]);
    });
  });
});
