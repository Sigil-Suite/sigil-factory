// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  holdoutEnvironment,
  holdoutFailedError,
  holdoutFailure,
  holdoutFolderProblem,
  holdoutOutputText,
  holdoutRefusal,
  holdoutPaths,
  MAX_HOLDOUT_OUTPUT_CHARS,
  MAX_NAMED_SCENARIOS,
  MAX_REPORT_CHARS,
  MAX_SCENARIO_NAME_CHARS,
  parseHoldoutReport,
  tidyHoldoutFolder,
  type HoldoutHost,
} from './holdout.js';

const linux: HoldoutHost = {
  platform: 'linux',
  service: { dataDir: '/var/lib/sigil-factory', workDir: '/var/lib/sigil-factory-work', masterKeyFile: '/etc/sigil-factory/master.key', credentialsDirectory: '/run/credentials/sigil-factory.service' },
};
const windows: HoldoutHost = {
  platform: 'win32',
  service: { dataDir: 'C:\\ProgramData\\SigilFactory\\data', workDir: 'C:\\ProgramData\\SigilFactory\\work', masterKeyFile: null, credentialsDirectory: null },
};

describe('holdoutFolderProblem', () => {
  it('takes an absolute folder of its own', () => {
    expect(holdoutFolderProblem('/srv/holdout/sandbox-api', linux)).toBeNull();
    expect(holdoutFolderProblem('  /srv/holdout/sandbox-api/  ', linux)).toBeNull();
    expect(holdoutFolderProblem('D:\\holdout\\sandbox-api', windows)).toBeNull();
  });

  it('refuses no folder and a relative path', () => {
    expect(holdoutFolderProblem('  ', linux)).toMatch(/^Give the holdout folder as an absolute path/);
    expect(holdoutFolderProblem('holdout/sandbox-api', linux)).toBe(
      "The holdout folder holdout/sandbox-api is not an absolute path. Give the whole path on the factory's machine, such as /srv/holdout/my-repo.",
    );
  });

  it('refuses the work folder, a folder inside it, where every workspace is, and one around it', () => {
    expect(holdoutFolderProblem('/var/lib/sigil-factory-work', linux)).toMatch(/^The holdout folder \/var\/lib\/sigil-factory-work is the factory's work folder \(\/var\/lib\/sigil-factory-work\)\. Every repo's clone/);
    expect(holdoutFolderProblem('/var/lib/sigil-factory-work/workspaces/job-1/tests', linux)).toMatch(/is inside the factory's work folder .* where the agent works\. Give a folder of its own/);
    expect(holdoutFolderProblem('/var/lib', linux)).toMatch(/^The holdout folder \/var\/lib holds the factory's work folder \(\/var\/lib\/sigil-factory-work\)\. The agent could not be kept out of it without being kept out of its own workspace\./);
  });

  it('refuses the data folder, inside it and around it, and systemd’s credentials folder', () => {
    expect(holdoutFolderProblem('/var/lib/sigil-factory/holdout', linux)).toMatch(/is inside the factory's data folder \(\/var\/lib\/sigil-factory\)\. It holds the factory's secrets/);
    expect(holdoutFolderProblem('/run/credentials/sigil-factory.service/x', linux)).toMatch(/is inside systemd's credentials folder/);
    expect(holdoutFolderProblem('/run', linux)).toMatch(/holds systemd's credentials folder/);
  });

  it('refuses a folder that holds the master key', () => {
    expect(holdoutFolderProblem('/etc/sigil-factory', linux)).toBe(
      'The holdout folder /etc/sigil-factory holds the master key /etc/sigil-factory/master.key, which the holdout commands would then be able to read. Give a folder of its own.',
    );
  });

  it('compares Windows paths without regard to case', () => {
    expect(holdoutFolderProblem('c:\\programdata\\sigilfactory\\WORK\\x', windows)).toMatch(/is inside the factory's work folder/);
  });

  it('refuses a folder the agent’s rules or its sandbox could not name', () => {
    expect(holdoutFolderProblem('/srv/holdout/[draft]', linux)).toMatch(/holds "\["/);
    expect(holdoutFolderProblem('\\\\server\\share\\holdout', windows)).toMatch(/is not on a drive letter/);
    expect(holdoutFolderProblem('/', linux)).toMatch(/is the root of a drive/);
  });
});

describe('tidyHoldoutFolder', () => {
  it('stores a folder without the spaces around it or a trailing separator', () => {
    expect(tidyHoldoutFolder(' /srv/holdout//api/ ', 'linux')).toBe('/srv/holdout/api');
    expect(tidyHoldoutFolder('D:\\holdout\\', 'win32')).toBe('D:\\holdout');
  });
});

describe('holdoutRefusal', () => {
  it('lets a repo with no holdout commands run, whatever its folder', () => {
    expect(holdoutRefusal('sandbox-api', { holdoutCommands: [], holdoutFolder: '/var/lib/sigil-factory' }, linux)).toBeNull();
  });

  it('refuses holdout commands with no folder', () => {
    expect(holdoutRefusal('sandbox-api', { holdoutCommands: ['pytest "$SIGIL_HOLDOUT_DIR"'], holdoutFolder: null }, linux)).toMatch(/^sandbox-api has holdout commands but no holdout folder/);
  });

  it('refuses a folder the host cannot keep from the agent, and takes one it can', () => {
    expect(holdoutRefusal('sandbox-api', { holdoutCommands: ['pytest'], holdoutFolder: '/var/lib/sigil-factory-work/x' }, linux)).toMatch(/^The holdout suite of sandbox-api cannot run, so the factory did not start: The holdout folder .* Change it in the repo's Commands section\.$/);
    expect(holdoutRefusal('sandbox-api', { holdoutCommands: ['pytest'], holdoutFolder: '/srv/holdout/api' }, linux)).toBeNull();
    expect(holdoutRefusal('sandbox-api', { holdoutCommands: ['pytest'], holdoutFolder: '/var/lib/sigil-factory-work/x' }, { platform: 'linux', service: null })).toBeNull();
    expect(holdoutRefusal('sandbox-api', { holdoutCommands: ['pytest'], holdoutFolder: 'relative' }, { platform: 'linux', service: null })).toMatch(/is not an absolute path/);
  });
});

describe('holdoutPaths and holdoutEnvironment', () => {
  it('gives the commands a home of their own and a folder for the report, in the job’s home folder', () => {
    expect(holdoutPaths('/work/homes/job-1', 'linux')).toEqual({ home: '/work/homes/job-1/holdout-home', reportFolder: '/work/homes/job-1/holdout-report', report: '/work/homes/job-1/holdout-report/junit.xml' });
    expect(holdoutPaths('C:\\work\\homes\\job-1', 'win32').report).toBe('C:\\work\\homes\\job-1\\holdout-report\\junit.xml');
  });

  it('adds the folder and the report to the commands’ environment', () => {
    expect(holdoutEnvironment({ PATH: '/usr/bin' }, '/srv/holdout/api', '/h/junit.xml')).toEqual({ PATH: '/usr/bin', SIGIL_HOLDOUT_DIR: '/srv/holdout/api', SIGIL_HOLDOUT_REPORT: '/h/junit.xml' });
  });
});

const report = (cases: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<!-- written by the runner -->\n<testsuites name="holdout">\n  <testsuite name="checkout" tests="3">\n${cases}\n  </testsuite>\n</testsuites>\n`;

describe('parseHoldoutReport', () => {
  it('says there is none when no report was written', () => {
    expect(parseHoldoutReport(null)).toEqual({ kind: 'none' });
  });

  it('names each failed and errored test case once, as classname.name, in order', () => {
    const text = report(
      [
        '<testcase classname="checkout" name="pays with a saved card"/>',
        '<testcase classname="checkout" name="refuses an expired card"><failure message="expected refusal"><![CDATA[assert <refused> == ok]]></failure><system-out>card 4111 &amp; more</system-out></testcase>',
        "<testcase name='totals &lt;VAT&gt; &#x26; &#38; &unknown; &#0;'><error type=\"Timeout\"/></testcase>",
        '<testcase classname="checkout" name="refuses an expired card"><failure/></testcase>',
        '<testcase classname="checkout" name="skipped one"><skipped/></testcase>',
      ].join('\n'),
    );
    expect(parseHoldoutReport(text)).toEqual({ kind: 'read', failed: ['checkout.refuses an expired card', 'totals <VAT> & & &unknown; &#0;'] });
  });

  it('reads a report whose root is one testsuite, with a byte order mark and a doctype', () => {
    expect(parseHoldoutReport('\uFEFF<!DOCTYPE testsuite>\n<testsuite><testcase classname="only.a.class"><failure/></testcase></testsuite>')).toEqual({ kind: 'read', failed: ['only.a.class'] });
  });

  it('names none of a report where everything passed', () => {
    expect(parseHoldoutReport(report('<testcase name="a"/><testcase name="b"></testcase>'))).toEqual({ kind: 'read', failed: [] });
    // Only a failure that is a child of its test case counts, not one deeper in what the case wrote.
    expect(parseHoldoutReport(report('<testcase name="logs"><system-out><failure>quoted</failure></system-out></testcase>'))).toEqual({ kind: 'read', failed: [] });
  });

  it('puts a name on one line, without backticks, cut to its length, and calls a nameless case so', () => {
    const long = 'x'.repeat(MAX_SCENARIO_NAME_CHARS + 50);
    const parsed = parseHoldoutReport(report(`<testcase name="two&#10;lines\tand \`ticks\`"><failure/></testcase><testcase name="${long}"><failure/></testcase><testcase><error/></testcase>`));
    expect(parsed).toEqual({ kind: 'read', failed: ["two lines and 'ticks'", `${'x'.repeat(MAX_SCENARIO_NAME_CHARS - 1)}…`, '(a test case with no name)'] });
  });

  it.each([
    ['plain text', 'everything passed'],
    ['another root', '<results><testcase name="a"><failure/></testcase></results>'],
    ['an unclosed element', '<testsuites><testsuite>'],
    ['elements closed out of order', '<testsuites><testsuite></testsuites></testsuite>'],
    ['a closing tag with attributes', '<testsuite></testsuite name="x">'],
    ['a stray <', report('<testcase name="a"><failure/></testcase> 1 < 2')],
    ['an attribute without quotes', '<testsuite><testcase name=a/></testsuite>'],
    ['a test case inside a test case', report('<testcase name="a"><testcase name="b"/></testcase>')],
    ['two roots', '<testsuite/><testsuite/>'],
    ['text after the root', '<testsuite/>trailing'],
    ['an unclosed comment', '<testsuite><!-- never closed</testsuite>'],
    ['character data outside the root', '<![CDATA[x]]><testsuite/>'],
    ['nothing at all', '   '],
  ])('cannot read %s', (_, text) => {
    expect(parseHoldoutReport(text)).toEqual({ kind: 'unreadable' });
  });

  it('does not read a report longer than the limit', () => {
    expect(parseHoldoutReport(`<testsuite>${' '.repeat(MAX_REPORT_CHARS)}</testsuite>`)).toEqual({ kind: 'unreadable' });
  });
});

describe('holdoutFailure', () => {
  const tail = "The holdout's output is not shown here, so that no later run can learn the suite from it. Operators and administrators can read it on the job's page.";

  it('says only that it failed and with what exit code when there is no report', () => {
    expect(holdoutFailure({ exitCode: 3, timedOut: false }, { kind: 'none' })).toBe(`The holdout suite failed: a holdout command exited with code 3.\n\n${tail}`);
  });

  it('names the failing scenarios as code, at most the limit of them, and counts the rest', () => {
    const failed = Array.from({ length: MAX_NAMED_SCENARIOS + 2 }, (_, index) => `case ${index + 1}`);
    const said = holdoutFailure({ exitCode: 1, timedOut: false }, { kind: 'read', failed });
    expect(said).toContain(`Failing scenarios (${MAX_NAMED_SCENARIOS + 2}):\n\n- \`case 1\`\n`);
    expect(said).toContain(`- \`case ${MAX_NAMED_SCENARIOS}\`\n- and 2 more\n`);
    expect(said).not.toContain(`case ${MAX_NAMED_SCENARIOS + 1}`);
  });

  it('says when the report names no failing scenario, and when it could not be read', () => {
    expect(holdoutFailure({ exitCode: 1, timedOut: false }, { kind: 'read', failed: [] })).toContain('\n\nIts report names no failing scenario.\n\n');
    expect(holdoutFailure({ exitCode: 1, timedOut: false }, { kind: 'unreadable' })).toContain('\n\nIts report could not be read, so no scenario is named.\n\n');
  });

  it('says when the sandbox refused the command the network, and what to do about it', () => {
    expect(holdoutFailure({ exitCode: 1, timedOut: false, networkRefused: true }, { kind: 'none' })).toBe(
      `The holdout suite failed: a holdout command exited with code 1.\n\nThe sandbox refused that command the network. Holdout commands have none: whatever they need must already be installed in the checkout by the repo's setup or verification commands.\n\n${tail}`,
    );
    expect(holdoutFailure({ exitCode: 1, timedOut: false, networkRefused: false }, { kind: 'none' })).not.toContain('network');
  });

  it('says how a command that did not exit ended', () => {
    expect(holdoutFailure({ exitCode: null, timedOut: true }, { kind: 'none' })).toMatch(/^The holdout suite failed: a holdout command did not finish in time and was stopped\./);
    expect(holdoutFailure({ exitCode: null, timedOut: false }, { kind: 'none' })).toMatch(/^The holdout suite failed: a holdout command could not be run\./);
  });

  it('is the job’s error with the agent’s report after it', () => {
    expect(holdoutFailedError('FAILURE', 'I changed the checkout.')).toBe("The change did not pass the repo's holdout suite, so nothing was pushed.\n\nFAILURE\n\nThe agent's report:\n\nI changed the checkout.");
  });
});

describe('holdoutOutputText', () => {
  it('keeps each command, its output and how it ended', () => {
    expect(
      holdoutOutputText([
        { command: 'pytest "$SIGIL_HOLDOUT_DIR"', output: 'collected 3\r\nFAILED test_refund\n', exitCode: 1, timedOut: false },
        { command: 'slow', output: '', exitCode: null, timedOut: true },
        { command: 'missing', output: 'not found', exitCode: null, timedOut: false },
      ]),
    ).toBe('$ pytest "$SIGIL_HOLDOUT_DIR"\ncollected 3\nFAILED test_refund\n(exited with code 1)\n\n$ slow\n(did not finish in time and was stopped)\n\n$ missing\nnot found\n(could not be run)');
  });

  it('keeps only the end of very long output, and says so', () => {
    const text = holdoutOutputText([{ command: 'noisy', output: 'y'.repeat(MAX_HOLDOUT_OUTPUT_CHARS + 10), exitCode: 1, timedOut: false }]);
    expect(text.startsWith(`(the last ${MAX_HOLDOUT_OUTPUT_CHARS} characters)\n`)).toBe(true);
    expect(text.endsWith('(exited with code 1)')).toBe(true);
    expect(text.length).toBe(`(the last ${MAX_HOLDOUT_OUTPUT_CHARS} characters)\n`.length + MAX_HOLDOUT_OUTPUT_CHARS);
  });
});
