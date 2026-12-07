// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { cancelledBeforeStartComment, factoryAutoRefusal, factoryNameFrom, notAllowedComment, notQueuedComment, notStartedLead, stageCancelledComment, stageDrainDeadlineComment, stageFailedComment, stageStoppedComment, usageLimitComment, withJobLink } from './notices.js';

const SIGIL = 'Sigil Factory';
/** A name with marks in it that would be markup if it went into a comment as typed. */
const ACME = 'Acme_Forge [QA]';
const ACME_WRITTEN = 'Acme\\_Forge \\[QA\\]';

describe('the notices on a work item', () => {
  it('are word for word what they were while the factory is called Sigil Factory', () => {
    expect(stageCancelledComment(SIGIL, 'plan')).toBe('Sigil Factory cancelled the **plan** stage.');
    expect(stageStoppedComment(ACME, 'implement', 'factory:implement')).toBe(
      `${ACME_WRITTEN} cancelled the **implement** stage because the service was stopping, for an upgrade or a restart. Re-add the \`factory:implement\` tag to run it again.`,
    );
    expect(stageDrainDeadlineComment(ACME, 'review', 'factory:review')).toBe(
      `${ACME_WRITTEN} cancelled the **review** stage because the factory was draining before a stop or an upgrade, and the drain's deadline passed before the job finished. Re-add the \`factory:review\` tag to run it again.`,
    );
    expect(cancelledBeforeStartComment(SIGIL, 'plan', 'ana')).toBe('Sigil Factory cancelled the **plan** stage before it started, at the request of ana.');
    expect(usageLimitComment(SIGIL, 'plan', '14:05 UTC', 5)).toBe(
      "Claude's usage limit was reached during the **plan** stage. Sigil Factory will try again at about 14:05 UTC, and up to 5 times in all before giving up.",
    );
    expect(stageFailedComment(SIGIL, 'plan', 'The agent reached its turn limit.', 'factory:plan')).toBe(
      'Sigil Factory could not finish the **plan** stage.\n\nThe agent reached its turn limit.\n\nRe-add the `factory:plan` tag to retry.',
    );
    expect(notStartedLead(SIGIL, 'plan')).toBe('Sigil Factory did not start **plan**');
    expect(notQueuedComment(SIGIL, 'plan', 'factory:plan', 'factory:planning')).toBe(
      "Sigil Factory could not queue the **plan** stage: its job could not be stored, and the work item's tags could not be put back as they were.\n\nIf the work item still has the `factory:planning` tag, remove it. Then add the `factory:plan` tag again to try again.",
    );
    expect(withJobLink('A comment.', 'https://factory.example.com/#/jobs/abc', SIGIL)).toBe('A comment.\n\n[Open this job in Sigil Factory](https://factory.example.com/#/jobs/abc)');
  });

  it("carry the deployment's name, written so that it is plain text", () => {
    expect(stageCancelledComment(ACME, 'plan')).toBe(`${ACME_WRITTEN} cancelled the **plan** stage.`);
    expect(cancelledBeforeStartComment(ACME, 'review', 'ana')).toBe(`${ACME_WRITTEN} cancelled the **review** stage before it started, at the request of ana.`);
    expect(usageLimitComment(ACME, 'plan', '14:05 UTC', 2)).toBe(
      `Claude's usage limit was reached during the **plan** stage. ${ACME_WRITTEN} will try again at about 14:05 UTC, and up to 2 times in all before giving up.`,
    );
    expect(stageFailedComment(ACME, 'fix', 'It broke.', 'factory:fix')).toBe(`${ACME_WRITTEN} could not finish the **fix** stage.\n\nIt broke.\n\nRe-add the \`factory:fix\` tag to retry.`);
    expect(notStartedLead(ACME, 'implement')).toBe(`${ACME_WRITTEN} did not start **implement**`);
    expect(notQueuedComment(ACME, 'implement', 'factory:implement', 'factory:implementing').split('\n')[0]).toBe(
      `${ACME_WRITTEN} could not queue the **implement** stage: its job could not be stored, and the work item's tags could not be put back as they were.`,
    );
  });

  it('link to the job under the name, which cannot end the link early or point it elsewhere', () => {
    expect(withJobLink('A comment.', 'https://factory.example.com/#/jobs/abc', 'x](https://evil.example) [y')).toBe(
      'A comment.\n\n[Open this job in x\\]\\(https\\:\\/\\/evil\\.example\\) \\[y](https://factory.example.com/#/jobs/abc)',
    );
  });

  it('have no link while the dashboard has no address', () => {
    expect(withJobLink('A comment.', null, ACME)).toBe('A comment.');
    expect(withJobLink('A comment.', '', ACME)).toBe('A comment.');
  });

  it.each(['# Heading', '- item', '1. item', '> quote', '<script>alert(1)</script>', '`code` *bold* _em_', '[//]: # (sigil-factory)'])('cannot be opened as a heading, a list, a quote or a tag by the name %j', (name) => {
    for (const notice of [stageCancelledComment(name, 'plan'), stageFailedComment(name, 'plan', 'Why.', 'factory:plan'), notStartedLead(name, 'plan')]) {
      // The name comes first on the line: every mark in it has a backslash before it.
      const written = notice.slice(0, notice.indexOf(notice.includes(' cancelled') ? ' cancelled' : notice.includes(' could not') ? ' could not' : ' did not'));
      expect(written.replace(/\\[!-/:-@[-`{-~]/g, '')).not.toMatch(/[!-/:-@[-`{-~]/);
      expect(notice.startsWith('\\') || /^[A-Za-z0-9]/.test(notice)).toBe(true);
    }
  });
});

describe('factoryNameFrom', () => {
  const unexpected = (error: unknown) => {
    throw error;
  };

  it('is Sigil Factory when nothing says where to read the name', async () => {
    expect(await factoryNameFrom(undefined, unexpected)).toBe('Sigil Factory');
  });

  it("is the deployment's name, read now or after a wait", async () => {
    expect(await factoryNameFrom(() => 'Acme Forge', unexpected)).toBe('Acme Forge');
    expect(await factoryNameFrom(async () => 'Acme Forge', unexpected)).toBe('Acme Forge');
  });

  it('is Sigil Factory when the name cannot be read, and says what went wrong', async () => {
    const failures: unknown[] = [];
    const broken = new Error('The database is locked.');

    expect(
      await factoryNameFrom(
        async () => {
          throw broken;
        },
        (error) => failures.push(error),
      ),
    ).toBe('Sigil Factory');
    expect(failures).toEqual([broken]);
  });
});

describe('factoryAutoRefusal', () => {
  it('says the trigger was not started because of factory:auto, and how to run the stage on its own', () => {
    expect(factoryAutoRefusal(ACME, 'plan', 'Factory:Plan', 'Contoso Web')).toBe(
      [
        `${ACME_WRITTEN} did not start **plan**: this work item is tagged \`factory:auto\`, and the factory is set not to chain stages by itself for the repo "Contoso Web".`,
        '',
        'To run the stage on its own, remove the `factory:auto` tag and add the `Factory:Plan` tag again. Or an administrator can switch "Work items tagged factory:auto" back on for this repo, its project or the whole factory.',
      ].join('\n'),
    );
  });
});

describe('notAllowedComment', () => {
  it('names who added the tag, or says that nobody is named', () => {
    expect(notAllowedComment(ACME, 'plan', { name: 'stranger@example.com' })).toBe(`${ACME_WRITTEN} did not start **plan**: stranger@example.com is not on the list of people allowed to trigger the factory.`);
    expect(notAllowedComment('Sigil Factory', 'refine', null)).toBe('Sigil Factory did not start **refine**: the user who added the tag is not on the list of people allowed to trigger the factory.');
  });
});
