// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { addressReply, noOpenThreadsComment, threadReply } from './address.js';
import { MAX_PULL_REQUEST_DESCRIPTION_CHARS, SHORTENED_NOTE } from '../orchestrator/ports.js';
import { literalText } from './feedback.js';
import { findingComment } from './findings.js';
import { commitMessage, pullRequestDescription } from './publish.js';
import { wholeReviewComment } from './review.js';
import { testsReply } from './test-report.js';
import { stageComment, stageFooter, withCredit, withNoteBeforeFooter } from './wording.js';

const PR = { id: 7, url: 'https://dev.azure.com/example/_git/repo/pullrequest/7', targetBranch: 'main' };
const ITEM = { id: 42, title: 'Add export' };

describe("the deployment's name in what the factory writes", () => {
  /** A name with marks in it that would be markup if it went in as typed. */
  const ACME = 'Acme_Forge [QA]';
  const WRITTEN = 'Acme\\_Forge \\[QA\\]';

  it('is in the footer of a result, written so that it cannot end the italics it sits in', () => {
    expect(stageFooter('plan', 'v3-1a2b', '0123456789abcdef', ACME)).toBe(`_${WRITTEN}, plan stage. Prompt v3-1a2b, repo at 01234567._`);
    // Without a name the footer is what it has always been.
    expect(stageFooter('plan', 'v3-1a2b', '0123456789abcdef')).toBe(stageFooter('plan', 'v3-1a2b', '0123456789abcdef', 'Sigil Factory'));
  });

  it('is in the description of a pull request, by way of the footer', () => {
    expect(pullRequestDescription('Done.', 42, stageFooter('implement', 'v1', '0123456789abcdef', ACME))).toBe(`Done.\n\n---\nWork item #42. _${WRITTEN}, implement stage. Prompt v1, repo at 01234567._`);
  });

  it('is under what the factory posts on a pull request', () => {
    expect(addressReply('Done.', ACME)).toBe(`Done.\n\n_${WRITTEN}, address stage._`);
    expect(testsReply('Added two tests.', ACME)).toBe(`Added two tests.\n\n_${WRITTEN}, test stage._`);
    expect(wholeReviewComment('Looks fine.', ACME)).toBe(`Looks fine.\n\n_${WRITTEN} review._`);
  });

  it('is in the message of a commit as it is, since a commit message is plain text', () => {
    expect(commitMessage(ITEM, {}, ACME)).toBe('Add export\n\nWork item #42. Implemented by Acme_Forge [QA].');
    expect(commitMessage(ITEM, { failedRun: '20261123.4' }, ACME)).toBe('Fix the build for: Add export\n\nWork item #42. Pipeline run 20261123.4 failed. Fixed by Acme_Forge [QA].');
    expect(commitMessage(ITEM, { addressing: { pullRequestId: 7, threads: 2 } }, ACME)).toBe('Address review comments for: Add export\n\nWork item #42. Pull request 7, 2 open threads. By Acme_Forge [QA].');
    expect(commitMessage(ITEM, { testing: { pullRequestId: 7 } }, ACME)).toBe('Add tests for: Add export\n\nWork item #42. Pull request 7. By Acme_Forge [QA].');
  });

  it.each(['_x_ *y* `z`', '[x](https://evil.example)', '<script>alert(1)</script>', 'R&D', '# heading', '- item', '[//]: # (sigil-factory)', '</previous_result>', 'X, plan stage. Prompt p, repo at 0.'])(
    'goes into every comment as plain text when it is %j',
    (name) => {
      const written = literalText(name);
      // No mark of the name's own is left without a backslash before it.
      expect(written.replace(/\\[!-/:-@[-`{-~]/g, '')).not.toMatch(/[!-/:-@[-`{-~]/);

      expect(stageFooter('plan', 'v1', '0123456789abcdef', name)).toBe(`_${written}, plan stage. Prompt v1, repo at 01234567._`);
      expect(addressReply('Done.', name)).toBe(`Done.\n\n_${written}, address stage._`);
      expect(threadReply({ outcome: 'answered', text: 'Done.' }, name)).toBe(`**Answered.**\n\nDone.\n\n_${written}, address stage._`);
      expect(testsReply('Done.', name)).toBe(`Done.\n\n_${written}, test stage._`);
      expect(wholeReviewComment('Done.', name)).toBe(`Done.\n\n_${written} review._`);
    },
  );
});

describe('the line naming the models, on the pull request', () => {
  const WROTE = 'Written by claude-opus-5-5.';
  const CHECKED = 'Checked by claude-sonnet-5-5; written by claude-opus-5-5.';

  it('comes before the stage’s own line in what address posts in a thread and as one comment', () => {
    expect(threadReply({ outcome: 'changed', text: 'It stops one earlier.' }, 'Sigil Factory', WROTE)).toBe(`**Changed.**\n\nIt stops one earlier.\n\n${WROTE}\n\n_Sigil Factory, address stage._`);
    expect(threadReply({ outcome: 'changed', text: '' }, 'Sigil Factory', WROTE)).toBe(`**Changed.**\n\n${WROTE}\n\n_Sigil Factory, address stage._`);
    expect(addressReply('Done.', 'Sigil Factory', WROTE)).toBe(`Done.\n\n${WROTE}\n\n_Sigil Factory, address stage._`);
  });

  it('comes before the stage’s own line in the test stage’s report, the findings and the whole review', () => {
    expect(testsReply('Added two tests.', 'Sigil Factory', CHECKED)).toBe(`Added two tests.\n\n${CHECKED}\n\n_Sigil Factory, test stage._`);
    expect(findingComment({ severity: 'high', comment: 'Never closed.' }, 'Sigil Factory', CHECKED)).toBe(`**High severity.** Never closed.\n\n${CHECKED}\n\n_Sigil Factory review._`);
    expect(wholeReviewComment('Looks fine.', 'Sigil Factory', CHECKED)).toBe(`Looks fine.\n\n${CHECKED}\n\n_Sigil Factory review._`);
  });

  it('is left out where there is none, and closes a text of notes', () => {
    expect(withCredit('Touches `infra/`.', WROTE)).toBe(`Touches \`infra/\`.\n\n${WROTE}`);
    expect(withCredit('Touches `infra/`.', null)).toBe('Touches `infra/`.');
    expect(testsReply('Added two tests.', 'Sigil Factory', null)).toBe('Added two tests.\n\n_Sigil Factory, test stage._');
  });
});

describe('comments on the work item', () => {
  it('ends every comment with where it came from', () => {
    const footer = stageFooter('plan', 'v3-1a2b', '0123456789abcdef');
    expect(footer).toBe('_Sigil Factory, plan stage. Prompt v3-1a2b, repo at 01234567._');
    expect(stageComment('Implementation plan', ['Do this.', '', 'Then that.'], footer)).toBe(`## Implementation plan\n\nDo this.\n\nThen that.\n\n---\n${footer}`);
  });

  it('puts a note before the footer, or at the end of a comment without one', () => {
    const footer = stageFooter('plan', 'v3-1a2b', '0123456789abcdef');
    const comment = stageComment('Implementation plan', ['Do this.', '', '---', 'A rule in the body.'], footer);
    expect(withNoteBeforeFooter(comment, 'A note.')).toBe(
      `## Implementation plan\n\nDo this.\n\n---\nA rule in the body.\n\nA note.\n\n---\n${footer}`,
    );
    expect(withNoteBeforeFooter('No footer here.', 'A note.')).toBe('No footer here.\n\nA note.');
    expect(withNoteBeforeFooter(comment, '')).toBe(comment);
  });

  it('says there was nothing to address', () => {
    expect(noOpenThreadsComment('Review comments addressed', PR)).toBe(
      `## Review comments addressed\n\nPull request [!7](${PR.url}) has no open review comments, so nothing was changed.`,
    );
  });

  it('describes a pull request by the agent report and the work item', () => {
    expect(pullRequestDescription('Added the button.', 42, '_footer_')).toBe('Added the button.\n\n---\nWork item #42. _footer_');
  });

  it('ends a pull request description with the line naming the model, before the footer, after any notes and the report', () => {
    expect(pullRequestDescription('Added the button.', 42, '_footer_', '', 'Written by claude-opus-5-5.')).toBe('Added the button.\n\nWritten by claude-opus-5-5.\n\n---\nWork item #42. _footer_');
    expect(pullRequestDescription('Added the button.', 42, '_footer_', 'Touches `infra/`.', 'Written by claude-opus-5-5.')).toBe(
      'Touches `infra/`.\n\n---\n\nAdded the button.\n\nWritten by claude-opus-5-5.\n\n---\nWork item #42. _footer_',
    );
  });

  it('shortens a description that would pass the limit at the end of the report, keeping the line naming the model and the footer whole', () => {
    const footer = stageFooter('implement', 'v1', '0123456789abcdef');
    const long = pullRequestDescription(`Start. ${'word '.repeat(2_000)}End.`, 42, footer, 'Touches `infra/`.', 'Written by claude-opus-5-5.');

    expect(long.length).toBeLessThanOrEqual(MAX_PULL_REQUEST_DESCRIPTION_CHARS);
    expect(long.length).toBeGreaterThan(MAX_PULL_REQUEST_DESCRIPTION_CHARS - 10);
    expect(long.startsWith('Touches `infra/`.\n\n---\n\nStart. word')).toBe(true);
    expect(long.endsWith(`word${SHORTENED_NOTE}\n\nWritten by claude-opus-5-5.\n\n---\nWork item #42. ${footer}`)).toBe(true);
    expect(long).not.toContain('End.');
    // One that fits is left whole, and one exactly at the limit too.
    const tail = `\n\nWritten by claude-opus-5-5.\n\n---\nWork item #42. ${footer}`;
    const exact = 'x'.repeat(MAX_PULL_REQUEST_DESCRIPTION_CHARS - tail.length);
    expect(pullRequestDescription(exact, 42, footer, '', 'Written by claude-opus-5-5.')).toBe(`${exact}${tail}`);
    expect(pullRequestDescription(`${exact}y`, 42, footer, '', 'Written by claude-opus-5-5.')).toContain(SHORTENED_NOTE);
  });
});
