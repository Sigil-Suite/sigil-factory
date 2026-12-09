// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { addressedNote, answeredWithoutChangesLead, leftForPerson, parseAddressAnswer, planAddressReplies, threadReply } from './address.js';

describe("the address agent's answer, thread by thread", () => {
  const threads = (...ids: number[]) => ids.map((id) => ({ id }));
  /** What the answer holds for each thread, as `[id, outcome, text]`. */
  const read = (answer: string, ...ids: number[]) => parseAddressAnswer(answer, threads(...ids)).map((entry) => [entry.thread.id, entry.outcome, entry.text]);

  // Two answers from a live run on 25 November 2026: the first line and the entry's heading are as written, the bodies shortened.
  const LABEL_ANSWER = [
    'I changed code for 1 thread, answered 0 and left 0 for a person.',
    '',
    '**Thread 174: changed.** The button used to have a fixed "Dark theme" label, with `aria-pressed` as the only sign of whether dark was on. Now it is a light/dark toggle whose label changes with the theme:',
    '- **Label:** in light mode the button reads "Dark mode", and in dark mode it reads "Light mode".',
    '- **Screen readers:** `aria-label` is "Switch to dark mode" or "Switch to light mode".',
    '',
    'I read "toggle between light mode and dark mode" as a label that switches. If you wanted a switch-style control instead, say so and it can be changed.',
    '',
    '**Verification**',
    '- `npm ci`: installed without problems.',
  ].join('\n');
  const SWITCH_ANSWER = [
    'I changed code for 1 thread, answered 0 and left 0 for a person.',
    '',
    "**Thread 174 (`src/app/app.html`): changed.** You were right: last time I only changed the button's label. The toggle is now a real on/off switch, with a sliding knob in a track.",
    '- **Markup (`src/app/app.html`):** it is still a native `<button>`, now with `role="switch"`.',
    '- **Styles (`src/app/app.css`):**',
    "  - The switch doesn't get the theme's general button background and border.",
    '',
    '**Verification**',
    '- `npx ng test --watch=false`: passes.',
  ].join('\n');

  it('reads the entry of a real answer: its outcome, and its text up to the Verification heading', () => {
    expect(read(LABEL_ANSWER, 174)).toEqual([
      [
        174,
        'changed',
        [
          'The button used to have a fixed "Dark theme" label, with `aria-pressed` as the only sign of whether dark was on. Now it is a light/dark toggle whose label changes with the theme:',
          '- **Label:** in light mode the button reads "Dark mode", and in dark mode it reads "Light mode".',
          '- **Screen readers:** `aria-label` is "Switch to dark mode" or "Switch to light mode".',
          '',
          'I read "toggle between light mode and dark mode" as a label that switches. If you wanted a switch-style control instead, say so and it can be changed.',
        ].join('\n'),
      ],
    ]);
  });

  it('reads a real answer whose heading gives the file, and keeps the nested list of its entry', () => {
    expect(read(SWITCH_ANSWER, 174)).toEqual([
      [
        174,
        'changed',
        [
          "You were right: last time I only changed the button's label. The toggle is now a real on/off switch, with a sliding knob in a track.",
          '- **Markup (`src/app/app.html`):** it is still a native `<button>`, now with `role="switch"`.',
          '- **Styles (`src/app/app.css`):**',
          "  - The switch doesn't get the theme's general button background and border.",
        ].join('\n'),
      ],
    ]);
  });

  it('reads the three outcomes as the prompt shows them, in the order the threads were given', () => {
    const answer = [
      'I changed code for 1 thread, answered 1 and left 1 for a person.',
      '',
      '- **Thread 3 (`src/app/task.service.ts`, line 42): changed.** The loop now stops one earlier.',
      '- **Thread 5: answered.** A service keeps the component free of HTTP.',
      '- **Thread 6: left for a person.** Whether to drop the old endpoint is a product decision.',
      '',
      '**Verification**: `npm test` passes.',
    ].join('\n');

    expect(read(answer, 6, 3, 5)).toEqual([
      [6, 'left', 'Whether to drop the old endpoint is a product decision.'],
      [3, 'changed', 'The loop now stops one earlier.'],
      [5, 'answered', 'A service keeps the component free of HTTP.'],
    ]);
  });

  it.each([
    ['plain text', 'Thread 3: changed. Done.'],
    ['a capital and no full stop', '**Thread 3: Changed** Done.'],
    ['bold around the thread only', '**Thread 3:** changed. Done.'],
    ['bold closed before the colon', '**Thread 3**: changed. Done.'],
    ['bold closed before the place', '**Thread 3** (`a.ts`, line 4): **changed.** Done.'],
    ['bold around the whole line', '**Thread 3: changed. Done.**'],
    ['underscores for emphasis', '__Thread 3: changed.__ Done.'],
    ['a list bullet', '- **Thread 3 (`a.ts`, line 4): changed.** Done.'],
    ['a star for a bullet', '* Thread 3: changed. Done.'],
    ['a numbered list', '1. **Thread 3: changed.** Done.'],
    ['a Markdown heading with the text under it', '### Thread 3: changed\n\nDone.'],
    ['a hash before the number', '**Thread #3: changed.** Done.'],
    ['a dash for the colon', '**Thread 3 - changed.** Done.'],
    ['a long dash after the outcome', '**Thread 3: changed** — Done.'],
    ['a colon after the outcome', 'Thread 3: changed: Done.'],
    ['a place with brackets in the path', '**Thread 3 (`src/app/(shared)/a.ts`, line 4): changed.** Done.'],
    ['a place with brackets outside a code span', '**Thread 3 (src/app/(shared)/a.ts): changed.** Done.'],
    ['fixed for changed', '**Thread 3: fixed.** Done.'],
    ['code changed', '**Thread 3: code changed.** Done.'],
    ['upper case', 'THREAD 3: CHANGED. Done.'],
    ['Windows line ends', 'Summary.\r\n\r\n**Thread 3: changed.**\r\nDone.\r\n'],
  ])('reads a heading written with %s', (_name, answer) => {
    expect(read(answer, 3)).toEqual([[3, 'changed', 'Done.']]);
  });

  it.each([
    ['Thread 5: answered. No.', 'answered'],
    ['Thread 5: not changed. No.', 'answered'],
    ['Thread 5: unchanged. No.', 'answered'],
    ['Thread 5: No change. No.', 'answered'],
    ['Thread 5: left for a person. No.', 'left'],
    ['Thread 5: left. No.', 'left'],
    ['Thread 5: left open: No.', 'left'],
  ])('reads %j as %s', (answer, outcome) => {
    expect(read(answer, 5)).toEqual([[5, outcome, 'No.']]);
  });

  it('gives an entry everything up to the next heading: paragraphs, lists, and code that looks like a heading', () => {
    const answer = [
      '**Thread 3: answered.** The log says it already:',
      '',
      '```',
      'Thread 5: changed. This is output, not a heading.',
      '**Verification**',
      '```',
      '',
      'Thread 5 was about the same line, so see there too.',
      'Verification of the input happens in the service.',
      '',
      '**Thread 5: changed.** Renamed.',
      '',
      '## Verification',
      '',
      '`npm test` passes.',
    ].join('\n');

    expect(read(answer, 3, 5)).toEqual([
      [
        3,
        'answered',
        'The log says it already:\n\n```\nThread 5: changed. This is output, not a heading.\n**Verification**\n```\n\nThread 5 was about the same line, so see there too.\nVerification of the input happens in the service.',
      ],
      [5, 'changed', 'Renamed.'],
    ]);
  });

  it('takes off the indentation the lines of a list item share, and keeps what is nested deeper', () => {
    const answer = ['- **Thread 3: changed.** Two things:', '', '  - one', '    - one and a half', '  - two', '', '  And a last paragraph.', '- **Thread 5: answered.**', '  No.'].join('\n');

    expect(read(answer, 3, 5)).toEqual([
      [3, 'changed', 'Two things:\n\n- one\n  - one and a half\n- two\n\nAnd a last paragraph.'],
      [5, 'answered', 'No.'],
    ]);
  });

  it.each([
    ['**Verification**'],
    ['**Verification.** `npm test` passes.'],
    ['## Verification'],
    ['Verification'],
    ['Verification: `npm test` passes.'],
    ['- **Verification**: `npm test` passes.'],
    ['__verification__'],
  ])('ends the last entry at the Verification heading written as %j', (heading) => {
    expect(read(`**Thread 3: changed.** Done.\n\n${heading}\n- \`npm ci\`: fine.`, 3)).toEqual([[3, 'changed', 'Done.']]);
  });

  it.each([['**Failed pipeline step.** Ran `npm test`: passed.'], ['## Failed pipeline step'], ['- **Failed pipeline step**: could not run it.']])(
    'ends the last entry at the section on the failed pipeline step written as %j, which is not a reply in the thread (bug 738)',
    (heading) => {
      expect(read(`**Thread 3: changed.** Done.\n\n${heading}\nNo Chrome here.\n\n**Verification**\n- \`npm ci\`: fine.`, 3)).toEqual([[3, 'changed', 'Done.']]);
    },
  );

  it('reads an entry that is only its heading, and one that comes after the Verification section', () => {
    expect(read('**Thread 3: changed.**\n\n**Verification**\nFine.\n\n**Thread 5: answered.** Late, but there.', 3, 5)).toEqual([
      [3, 'changed', ''],
      [5, 'answered', 'Late, but there.'],
    ]);
  });

  it.each([
    ['an outcome it does not know', '**Thread 3: done.** Renamed.'],
    ['an outcome with more words, which may say the opposite', '**Thread 3: changed nothing.** It was right as it was.'],
    ['a sentence where the outcome should be', '**Thread 3: changed the label to say what it does.**'],
    ['no outcome at all', '**Thread 3:** Renamed.'],
    ['nothing after the number', '**Thread 3**\n\nchanged. Renamed.'],
    ['a place that is not in brackets', 'Thread 3, `a.ts` line 4: changed. Renamed.'],
    ['several threads under one heading', '**Threads 3 and 4: changed.** Renamed.'],
    ['the outcome before the thread', 'Changed thread 3: renamed.'],
    ['no entry', 'I renamed it as asked.'],
    ['an entry only inside a code block', '```\nThread 3: changed. Renamed.\n```'],
  ])('reads no outcome for a thread whose entry has %s', (_name, answer) => {
    expect(read(answer, 3)).toEqual([[3, null, expect.any(String)]]);
  });

  it('ends an entry at a heading it cannot read, so that no thread is given the entry of another', () => {
    const answer = '**Thread 3: answered.** No.\n\n**Thread 4: see above.**\nThe same.\n\n**Threads 5 and 6: changed.** Renamed both.\n\nThread 7, `a.ts`: changed. Renamed.\n\n**Thread 8: answered.** Yes.\nThreads 3 and 8 were about one line.';

    expect(read(answer, 3, 4, 5, 6, 7, 8)).toEqual([
      [3, 'answered', 'No.'],
      [4, null, 'The same.'],
      [5, null, ''],
      [6, null, ''],
      [7, null, ''],
      [8, 'answered', 'Yes.\nThreads 3 and 8 were about one line.'],
    ]);
  });

  it('skips an entry for a thread that was not given, takes the first of two for one thread, and tells 3 from 30', () => {
    const answer = '**Thread 99: changed.** Not asked for.\n\n**Thread 30: answered.** Thirty.\n\n**Thread 3: changed.** First.\n\n**Thread 3: answered.** Second.';

    expect(read(answer, 3, 30)).toEqual([
      [3, 'changed', 'First.'],
      [30, 'answered', 'Thirty.'],
    ]);
  });

  it('reads nothing from an empty answer, and gives nothing for no threads', () => {
    expect(read('', 3)).toEqual([[3, null, '']]);
    expect(read(LABEL_ANSWER)).toEqual([]);
  });

  it('writes a reply as the outcome, the entry and who wrote it', () => {
    expect(threadReply({ outcome: 'changed', text: 'The loop stops one earlier.\n\n- and a list' }, 'Sigil Factory')).toBe('**Changed.**\n\nThe loop stops one earlier.\n\n- and a list\n\n_Sigil Factory, address stage._');
    expect(threadReply({ outcome: 'answered', text: 'A service keeps it testable.' }, 'Sigil Factory')).toBe('**Answered.**\n\nA service keeps it testable.\n\n_Sigil Factory, address stage._');
    expect(threadReply({ outcome: 'left', text: 'A product decision.' }, 'Sigil Factory')).toBe('**Left for a person.**\n\nA product decision.\n\n_Sigil Factory, address stage._');
    // An entry with no text still says what became of the comment.
    expect(threadReply({ outcome: 'changed', text: '' }, 'Sigil Factory')).toBe('**Changed.**\n\n_Sigil Factory, address stage._');
  });

  describe('what is posted where', () => {
    const ANSWER = 'Changed 1, answered 1, left 1.\n\n**Thread 3: changed.** Fixed.\n\n**Thread 5: answered.** No.\n\n**Thread 6: left for a person.** Decide.\n\n**Verification**\nFine.';
    const given = [{ id: 3, firstCommentId: 11 }, { id: 5 }, { id: 6, firstCommentId: 1 }, { id: 8 }];

    it('replies in every thread with a readable entry, and resolves only what was changed and pushed', () => {
      expect(planAddressReplies(ANSWER, given, 'Sigil Factory', true)).toEqual({
        replies: [
          { threadId: 3, parentCommentId: 11, content: '**Changed.**\n\nFixed.\n\n_Sigil Factory, address stage._', resolve: true },
          { threadId: 5, content: '**Answered.**\n\nNo.\n\n_Sigil Factory, address stage._', resolve: false },
          { threadId: 6, parentCommentId: 1, content: '**Left for a person.**\n\nDecide.\n\n_Sigil Factory, address stage._', resolve: false },
        ],
        unmatched: 1,
        whole: null,
      });
    });

    it('resolves nothing when nothing was pushed, whatever the agent says it changed', () => {
      const plan = planAddressReplies(ANSWER, given, 'Sigil Factory', false);

      expect(plan.replies.map((reply) => [reply.threadId, reply.resolve])).toEqual([[3, false], [5, false], [6, false]]);
    });

    it('posts the whole answer, and nothing in any thread, when no entry can be matched', () => {
      expect(planAddressReplies('I dealt with all of it.', given, 'Acme_Forge', true)).toEqual({ replies: [], unmatched: 4, whole: 'I dealt with all of it.\n\n_Acme\\_Forge, address stage._' });
      // One readable entry is enough to keep the whole answer off the pull request.
      expect(planAddressReplies('**Thread 8: answered.** No.', given, 'Sigil Factory', true)).toMatchObject({ unmatched: 3, whole: null });
    });

    it("posts the agent's entry in its thread as written, without escaping its Markdown or HTML", () => {
      const [reply] = planAddressReplies('**Thread 5: answered.** > Why <b>this</b> & not #12, !7 or @ana?\n\nBecause.', given, 'Sigil Factory', true).replies;

      expect(reply!.content).toBe('**Answered.**\n\n> Why <b>this</b> & not #12, !7 or @ana?\n\nBecause.\n\n_Sigil Factory, address stage._');
    });
  });

  describe('what the work item is told', () => {
    const posted = { replied: 0, resolved: 0, failedReplies: 0, failedResolves: 0, whole: null };

    it('leads with the pull request it answered on when no file was changed', () => {
      const url = 'https://dev.azure.com/example/_git/repo/pullrequest/7';
      expect(answeredWithoutChangesLead({ id: 7, url })).toBe(`Answered the open review comments on pull request [!7](${url}) without changing any files.`);
    });

    it('says how many threads were replied to and how many resolved', () => {
      expect(addressedNote(2, { unmatched: 0 }, { ...posted, replied: 2, resolved: 1 })).toBe('Replied in 2 of 2 threads and resolved 1. A thread that was answered or left for a person stays open.');
      expect(addressedNote(1, { unmatched: 0 }, { ...posted, replied: 1, resolved: 1 })).toBe('Replied in 1 of 1 thread and resolved 1.');
      expect(addressedNote(3, { unmatched: 0 }, { ...posted, replied: 3, resolved: 0 })).toBe('Replied in 3 of 3 threads and resolved 0. A thread that was answered or left for a person stays open.');
    });

    it('says which threads got nothing because their entry could not be read', () => {
      expect(addressedNote(3, { unmatched: 1 }, { ...posted, replied: 2, resolved: 2 })).toBe(
        "Replied in 2 of 3 threads and resolved 2. 1 thread had no entry in the agent's answer that could be read, so nothing was posted there and it stays open.",
      );
      expect(addressedNote(4, { unmatched: 2 }, { ...posted, replied: 2, resolved: 2 })).toContain("2 threads had no entry in the agent's answer that could be read, so nothing was posted there and they stay open.");
    });

    it('says how many replies could not be posted, and how many threads could not be resolved', () => {
      expect(addressedNote(3, { unmatched: 0 }, { ...posted, replied: 2, resolved: 1, failedReplies: 1, failedResolves: 1 })).toBe(
        'Replied in 2 of 3 threads and resolved 1. 1 reply could not be posted; what the agent wrote is below. 1 thread with a change could not be resolved, so it stays open.',
      );
      expect(addressedNote(4, { unmatched: 0 }, { ...posted, replied: 2, resolved: 0, failedReplies: 2, failedResolves: 2 })).toBe(
        'Replied in 2 of 4 threads and resolved 0. 2 replies could not be posted; what the agent wrote is below. 2 threads with a change could not be resolved, so they stay open.',
      );
    });

    it('says when the answer could not be matched to the threads, and where the whole of it went', () => {
      expect(addressedNote(2, { unmatched: 2 }, { ...posted, whole: 'posted' })).toBe(
        "The agent's answer could not be matched to the threads, so nothing was posted in them and they stay open. The whole answer is on the pull request as one closed comment.",
      );
      expect(addressedNote(1, { unmatched: 1 }, { ...posted, whole: 'failed' })).toBe(
        "The agent's answer could not be matched to the thread, so nothing was posted in it and it stays open. The whole answer could not be posted on the pull request either; it is below.",
      );
    });
  });
});

describe('the threads an address job left for a person', () => {
  it('lists each thread the answer left for a person with what it said, in the order given, and none of the others', () => {
    const answer = [
      'I changed code for 0 threads, answered 1 and left 2 for a person.',
      '',
      '**Thread 12: left for a person.** The font files have to be added by hand: the sandbox cannot reach github.com.',
      '',
      '**Thread 13: answered.** The name is right as it is.',
      '',
      '**Thread 14: left for a person.**',
    ].join('\n');

    expect(leftForPerson(answer, [{ id: 14 }, { id: 13 }, { id: 12 }, { id: 15 }])).toEqual([
      { threadId: 14, text: '' },
      { threadId: 12, text: 'The font files have to be added by hand: the sandbox cannot reach github.com.' },
    ]);
    expect(leftForPerson('Nothing that names a thread.', [{ id: 12 }])).toEqual([]);
  });
});
