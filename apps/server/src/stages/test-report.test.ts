// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { alreadyCoveredLead, noTestsAddedError, parseTestReport, testBlockedError } from './test-report.js';

describe("the test stage's answer", () => {
  it('reads how a test run ended from the last block of the answer, and takes the block out of the report', () => {
    expect(parseTestReport('**Summary.** Covered the export.\n\n```outcome\nadded\n```\n')).toEqual({ report: '**Summary.** Covered the export.', outcome: 'added' });
    expect(parseTestReport('Already covered.\r\n\r\n```outcome\r\n  Covered \r\n```')).toEqual({ report: 'Already covered.', outcome: 'covered' });
    expect(parseTestReport('Found a bug in list.ts.\n\n```outcome\nblocked\n```')).toEqual({ report: 'Found a bug in list.ts.', outcome: 'blocked' });
  });

  it('takes a test run with no readable outcome as undeclared', () => {
    expect(parseTestReport('  I added two tests.  ')).toEqual({ report: 'I added two tests.', outcome: null });
    // Another word is not an outcome, and the block still goes.
    expect(parseTestReport('Report.\n\n```outcome\npassed\n```')).toEqual({ report: 'Report.', outcome: null });
    // Only the block that ends the answer counts.
    const early = '```outcome\nblocked\n```\n\nThen I carried on and added tests.';
    expect(parseTestReport(early)).toEqual({ report: early, outcome: null });
    // An answer that is only the block is kept whole, so the comment is never empty.
    expect(parseTestReport('```outcome\ncovered\n```')).toEqual({ report: '```outcome\ncovered\n```', outcome: 'covered' });
  });

  it('says why a test job failed, with the agent report', () => {
    expect(testBlockedError('list.ts line 12 is off by one.')).toBe(
      'The agent could not add tests that pass without changing the code under test, so nothing was pushed. It may have found a bug. Its report:\n\nlist.ts line 12 is off by one.',
    );
    expect(noTestsAddedError('Report.')).toBe('The agent finished without adding any tests, and did not say that the change is already covered. Its report:\n\nReport.');
    expect(alreadyCoveredLead({ id: 7, url: 'https://dev.azure.com/example/_git/repo/pullrequest/7' })).toBe('No tests were added to pull request [!7](https://dev.azure.com/example/_git/repo/pullrequest/7): the agent found its change already covered by the tests that are there.');
  });
});
