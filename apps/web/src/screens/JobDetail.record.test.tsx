// @vitest-environment jsdom
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { ROLE_REFUSALS, type AgentTold, type JobDetailView, type RecordExport, type UserRole } from '@sigil-factory/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeApi, jobView, refuse, renderAs, setupUser, type Answer } from '../testing.js';
import { JobDetail } from './JobDetail.js';

/**
 * The Job detail screen's record of a change: what the agent was told, and exporting the
 * record of the job's work item and of its pull request. The rest of the screen is tested in
 * `JobDetail.test.tsx`.
 */

/** jsdom has no EventSource; the screen's live stream opens one and hears nothing from it here. */
class SilentEventSource {
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  addEventListener(): void {}
  close(): void {}
}

/** What the browser was asked to save: each file's name and its contents. */
let saved: { name: string; blob: Blob }[];
let blobs: Blob[];

beforeEach(() => {
  vi.stubGlobal('EventSource', SilentEventSource);
  saved = [];
  blobs = [];
  // jsdom makes no object URLs and does not download: the file the screen saves is caught here instead.
  URL.createObjectURL = vi.fn((blob: Blob) => {
    blobs.push(blob);
    return `blob:record-${blobs.length}`;
  });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    saved.push({ name: this.download, blob: blobs[Number(this.href.split('-').at(-1)) - 1]! });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(URL, 'createObjectURL');
  Reflect.deleteProperty(URL, 'revokeObjectURL');
});

const ID = 'abcdef1234567890';
const SHA = '1f'.repeat(32);
const TASK_SHA = '2e'.repeat(32);

const INSTRUCTIONS = 'You are the implement stage.\n\n## Guidance for every repository\nWrite tests first.';
const TASK = 'Work item 42 in the project "Sigil" is ready for the implement stage.';
const KEPT: AgentTold = { kept: true, instructions: { sha256: SHA, text: INSTRUCTIONS }, task: { sha256: TASK_SHA, text: TASK } };

/** A block of text whose whole content, line breaks and all, is `text`. */
const block = (text: string) => (_: string, element: Element | null) => element?.tagName === 'PRE' && element.textContent === text;

const detail = (changes: Partial<JobDetailView> = {}): JobDetailView => ({
  ...jobView({ id: ID, project: 'Sigil', workItemId: 42, repo: 'sandbox', stage: 'implement', status: 'succeeded', pullRequestId: 7, startedAt: 1_780_000_060_000, finishedAt: 1_780_000_432_000 }),
  maxTurns: 40,
  maxCostUsd: null,
  workItemUrl: null,
  pullRequestUrl: null,
  transcriptRemovedAt: null,
  rerun: null,
  told: KEPT,
  safetyCritical: false,
  reviewPostSeverity: 'high',
  holdoutOutputKept: false,
  ...changes,
});

const EXPORTED: RecordExport = { fileName: 'sigil-factory-record-sigil-work-item-42-1f1f1f1f1f1f.json', sha256: SHA, bytes: 18, content: '{\n  "format": 1\n}\n' };

const show = async (job: JobDetailView = detail(), role: UserRole = 'operator', routes: Record<string, Answer> = {}) => {
  const api = fakeApi({ [`GET /api/jobs/${ID}`]: job, ...routes });
  const user = setupUser();
  renderAs(role, <JobDetail id={ID} />);
  await screen.findByRole('heading', { level: 1 });
  return { api, user };
};

const told = () => within(screen.getByRole('region', { name: 'What the agent was told' }));
const exportItem = () => screen.getByRole('button', { name: 'Export the record of User Story #42' });
const exportPullRequest = () => screen.getByRole('button', { name: 'Export the record of pull request 7' });

describe('JobDetail: what the agent was told', () => {
  it('is folded to begin with, and says what it holds', async () => {
    await show();
    expect(told().getByText('The instructions added to Claude Code’s system prompt, with the guidance of every level, and the task message, exactly as they were given.')).toBeTruthy();
    expect(told().queryByText(/Write tests first/)).toBeNull();
    expect(told().getByRole('button', { name: 'Show what the agent was told' }).getAttribute('aria-expanded')).toBe('false');
  });

  it('shows the instructions and the task exactly as given, each with its hash, and folds them again', async () => {
    const { user } = await show();
    await user.click(told().getByRole('button', { name: 'Show what the agent was told' }));

    expect(told().getByText(block(INSTRUCTIONS))).toBeTruthy();
    expect(told().getByText(block(TASK))).toBeTruthy();
    expect(told().getByText(`SHA-256 ${SHA}`)).toBeTruthy();
    expect(told().getByText(`SHA-256 ${TASK_SHA}`)).toBeTruthy();

    await user.click(told().getByRole('button', { name: 'Hide what the agent was told' }));
    expect(told().queryByText(`SHA-256 ${SHA}`)).toBeNull();
  });

  it('says so when the agent had no instructions beyond Claude Code’s own', async () => {
    const { user } = await show(detail({ told: { kept: true, instructions: null, task: { sha256: TASK_SHA, text: 'The task.' } } }));
    await user.click(told().getByRole('button', { name: 'Show what the agent was told' }));
    expect(told().getByText('None: the agent had Claude Code’s system prompt alone.')).toBeTruthy();
    expect(told().getByText('The task.')).toBeTruthy();
  });

  it('says plainly why a job has none, with nothing to unfold', async () => {
    await show(detail({ told: { kept: false, why: 'This job ran before the factory kept what its agent was told, so that is not on record.' } }));
    expect(told().getByText('This job ran before the factory kept what its agent was told, so that is not on record.')).toBeTruthy();
    expect(told().queryByRole('button')).toBeNull();
  });

  it('is shown to a viewer too', async () => {
    const { user } = await show(detail(), 'viewer');
    await user.click(told().getByRole('button', { name: 'Show what the agent was told' }));
    expect(told().getByText(`SHA-256 ${TASK_SHA}`)).toBeTruthy();
  });
});

describe('JobDetail: exporting the record', () => {
  it('exports the record of the job’s work item, saves the file the server sent, and says its hash', async () => {
    const { api, user } = await show(detail(), 'operator', { 'POST /api/records/export': EXPORTED });
    await user.click(exportItem());

    expect((await screen.findByRole('status')).textContent).toBe(`Saved ${EXPORTED.fileName} (18 bytes). Its SHA-256 is ${SHA}, which the audit log records with the export.`);
    expect(api.sent('POST /api/records/export').map((call) => call.body)).toEqual([{ project: 'Sigil', workItemId: 42 }]);
    expect(saved.map((file) => file.name)).toEqual([EXPORTED.fileName]);
    expect(await saved[0]!.blob.text()).toBe(EXPORTED.content);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:record-1');
    expect(api.unanswered).toEqual([]);
  });

  it('exports the record of the job’s pull request', async () => {
    const { api, user } = await show(detail(), 'admin', { 'POST /api/records/export': { ...EXPORTED, fileName: 'pr.json' } });
    await user.click(exportPullRequest());

    await waitFor(() => expect(saved.map((file) => file.name)).toEqual(['pr.json']));
    expect(api.sent('POST /api/records/export').map((call) => call.body)).toEqual([{ project: 'Sigil', repo: 'sandbox', pullRequestId: 7 }]);
  });

  it('offers only the work item’s record for a job with no pull request, while it runs too', async () => {
    await show(detail({ pullRequestId: null, status: 'running', finishedAt: null }));
    expect(exportItem().hasAttribute('disabled')).toBe(false);
    expect(screen.queryByRole('button', { name: /Export the record of pull request/ })).toBeNull();
  });

  it('shows why the server refused, and saves nothing', async () => {
    const refusal = 'The record was not exported: it contains the value of the stored credential "claude-api-key". Nothing was written.';
    const { user } = await show(detail(), 'operator', { 'POST /api/records/export': refuse(409, refusal) });
    await user.click(exportItem());

    expect((await screen.findByRole('alert')).textContent).toBe(refusal);
    expect(saved).toEqual([]);
    expect(screen.queryByRole('status')).toBeNull();
  });

  describe('by role', () => {
    it('shows a viewer both exports disabled, and why', async () => {
      await show(detail(), 'viewer');
      for (const button of [exportItem(), exportPullRequest()]) {
        expect(button.hasAttribute('disabled')).toBe(true);
        expect(button.getAttribute('title')).toBe(ROLE_REFUSALS.operator);
      }
    });

    it('lets an operator and an administrator export', async () => {
      for (const role of ['operator', 'admin'] as const) {
        const { api } = await show(detail(), role);
        expect([exportItem(), exportPullRequest()].map((button) => button.hasAttribute('disabled'))).toEqual([false, false]);
        expect(api.unanswered).toEqual([]);
        document.body.innerHTML = '';
      }
    });
  });
});
