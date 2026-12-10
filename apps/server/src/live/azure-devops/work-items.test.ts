// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { requiredValues } from './work-items.js';

describe('requiredValues', () => {
  it("fills a required field with a list of values with one of them, and a free one with the run's ID (bug 793)", () => {
    const fields = [
      { referenceName: 'System.Title', alwaysRequired: true },
      { referenceName: 'Microsoft.VSTS.Common.Priority', alwaysRequired: true, allowedValues: [1, 2, 3, 4] },
      { referenceName: 'Custom.RequirementID', alwaysRequired: true },
      { referenceName: 'Custom.RequirementSource', alwaysRequired: false },
      { referenceName: 'Custom.IntroducedIn', alwaysRequired: true, allowedValues: ['0.1.0', '0.2.0'] },
      { referenceName: 'Custom.RetiredIn', alwaysRequired: false, allowedValues: ['0.1.0', '0.2.0'] },
      { referenceName: 'Custom.Empty', alwaysRequired: true, allowedValues: [] },
      { alwaysRequired: true },
    ];
    expect(requiredValues(fields, 'run7')).toEqual([
      { field: 'Custom.RequirementID', value: 'live run7', listed: false },
      { field: 'Custom.IntroducedIn', value: '0.1.0', listed: true },
      { field: 'Custom.Empty', value: 'live run7', listed: false },
    ]);
  });
});
