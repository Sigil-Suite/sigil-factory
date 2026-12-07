// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { ADO_CREDENTIAL_CHOICES, BULK_STAGES, PR_OPEN_MODES, PR_REVIEWER_MODES, STAGE_LABELS, STAGES } from './index.js';

describe('the stages', () => {
  it('are the nine a job can run, in the order of a work item: a bug is triaged before anything else', () => {
    expect(STAGES).toEqual(['triage', 'refine', 'plan', 'implement', 'review', 'fix', 'address', 'test', 'release-notes']);
  });

  it('has a name of its own for every stage, for the dashboard and for notifications', () => {
    expect(Object.keys(STAGE_LABELS)).toEqual([...STAGES]);
    expect(new Set(Object.values(STAGE_LABELS)).size).toBe(STAGES.length);
    expect(STAGE_LABELS).toMatchObject({ triage: 'Triage', fix: 'Fix build', address: 'Address review', test: 'Add tests', 'release-notes': 'Release notes' });
  });

  it('starts only triage, refine and plan for many work items at once', () => {
    expect(BULK_STAGES).toEqual(['triage', 'refine', 'plan']);
  });
});

describe('the choices', () => {
  it('opens a pull request as a draft or ready, and adds the work item owner as no reviewer, an optional one or a required one', () => {
    expect(PR_OPEN_MODES).toEqual(['draft', 'ready']);
    expect(PR_REVIEWER_MODES).toEqual(['off', 'optional', 'required']);
  });

  it('signs in to Azure DevOps with the personal access token or the service principal', () => {
    expect(ADO_CREDENTIAL_CHOICES).toEqual(['pat', 'service-principal']);
  });
});
