// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { BuildInfo } from '../orchestrator/ports.js';
import { KIND_RULES } from './definitions.js';
import { buildRefs } from './pipeline.js';
import { buildRefusal, checkoutError, fixAttemptsRefusal, missingPullRequestError, modelNotExactRefusal, noSandboxError, notFactoryBranchError, notFactoryPullRequestError, setupFailedError, verificationRequiredRefusal } from './refusals.js';

const BRANCH = 'factory/wi-42';
const FAILED: BuildInfo = { id: 900, number: '20261123.4', pipeline: 'Sandbox CI', finished: true, succeeded: false, result: 'failed', commit: 'abc' };

describe('refusals before the agent starts', () => {
  it('names what the missing pull request was needed for', () => {
    const wantedFor = (kind: 'review' | 'fix' | 'address' | 'test') => {
      const rule = KIND_RULES[kind].pullRequest;
      return rule.use === 'required' ? rule.wantedFor : `${kind} does not need one`;
    };
    expect(missingPullRequestError(wantedFor('review'), BRANCH, 'Contoso Web')).toBe(
      'There is no open pull request for this work item to review (looked for the branch `factory/wi-42` in "Contoso Web"). Run the implement stage first.',
    );
    expect(missingPullRequestError(wantedFor('fix'), BRANCH, 'r')).toContain('whose build or conflicts could be fixed');
    expect(missingPullRequestError(wantedFor('address'), BRANCH, 'r')).toContain('whose review comments could be addressed');
    expect(missingPullRequestError(wantedFor('test'), BRANCH, 'Contoso Web')).toBe(
      'There is no open pull request for this work item to add tests to (looked for the branch `factory/wi-42` in "Contoso Web"). Run the implement stage first.',
    );
  });

  it("refuses a pull request the factory did not open, saying what it leaves undone and what to do", () => {
    const pullRequest = { id: 12, url: 'https://dev.azure.com/example/_git/repo/pullrequest/12' };
    expect(notFactoryPullRequestError('review', pullRequest, BRANCH, 'Contoso Web')).toBe(
      [
        'Pull request [!12](https://dev.azure.com/example/_git/repo/pullrequest/12) is open on the branch `factory/wi-42` in "Contoso Web", but the factory did not open it, so the factory does not review it. The factory works only on pull requests it opened itself, whatever their branch is called.',
        '',
        'To have the factory do this work, abandon pull request 12 and delete or rename the branch `factory/wi-42`, then run the implement stage so that the factory opens a pull request of its own.',
      ].join('\n'),
    );
    const undone = (['read', 'write', 'fix', 'address', 'test', 'notes'] as const).map((kind) => /so the factory ([^.]+)\./.exec(notFactoryPullRequestError(kind, pullRequest, BRANCH, 'r'))![1]);
    expect(undone).toEqual(['does nothing with it', 'pushes nothing to it', 'does not fix its build', 'does not address its review comments', 'adds no tests to it', 'writes no release notes from it']);
  });

  it('refuses a branch on the remote that the factory has no record of, and says what to do', () => {
    expect(notFactoryBranchError(BRANCH, 'Contoso Web')).toBe(
      'The branch `factory/wi-42` already exists in "Contoso Web", and the factory has no record of pushing it or of opening a pull request from it, so nothing was pushed onto it.\n\nIf the branch is not needed, delete or rename it. The factory then starts the branch afresh.',
    );
  });

  it('allows a fix until the limit is reached', () => {
    expect(fixAttemptsRefusal(0, 3, 7)).toBeNull();
    expect(fixAttemptsRefusal(2, 3, 7)).toBeNull();
    expect(fixAttemptsRefusal(3, 3, 7)).toBe(
      'The factory has already tried to fix this build 3 times since the work item was implemented, which is the limit. A person needs to look at pull request 7.',
    );
    expect(fixAttemptsRefusal(5, 3, 7)).toContain('5 times');
  });

  it('fixes only a pipeline run that has finished and failed', () => {
    expect(buildRefusal(FAILED, 7, BRANCH)).toBeNull();
    expect(buildRefusal({ ...FAILED, result: 'canceled' }, 7, BRANCH)).toBeNull();
    expect(buildRefusal(null, 7, BRANCH)).toBe('No pipeline run was found for pull request 7 or its branch `factory/wi-42`, so there is nothing to fix.');
    expect(buildRefusal({ ...FAILED, finished: false, result: 'inProgress' }, 7, BRANCH)).toBe(
      'Pipeline run 20261123.4 for pull request 7 is still in progress. Re-add the tag when it has finished.',
    );
    expect(buildRefusal({ ...FAILED, succeeded: true, result: 'succeeded' }, 7, BRANCH)).toBe(
      'The latest pipeline run for pull request 7, 20261123.4, succeeded, so there is nothing to fix.',
    );
  });

  it('looks for the run on the branch and on the merge ref', () => {
    expect(buildRefs(BRANCH, 7)).toEqual(['refs/heads/factory/wi-42', 'refs/pull/7/merge']);
  });

  it('explains a checkout or setup that failed', () => {
    expect(checkoutError('Contoso Web', 'not found')).toBe('The repo "Contoso Web" could not be checked out: not found');
    expect(setupFailedError('`npm ci` exited with 1')).toBe("The repo's setup commands did not finish, so the agent was not started.\n\n`npm ci` exited with 1");
  });

  it('explains why a stage that runs any command is not started where there is no sandbox, and what to do', () => {
    expect(noSandboxError('fix', 'win32')).toBe(
      [
        "The fix stage was not started. Its agent runs shell commands of its own choosing, and the sandbox that confines them does not run on native Windows, where this factory runs: they would run unconfined, as the service's account, with its network access.",
        '',
        'To run it, move the factory to Linux or macOS, or run it under WSL2 on this machine, where the sandbox runs. Or, to accept running these stages unconfined here, an administrator can switch on "Agents on a machine with no sandbox" in the factory\'s settings (`sigil-factory allow-unsandboxed-agents on`), then retry the job.',
      ].join('\n'),
    );
    expect(noSandboxError('test', 'freebsd')).toContain('does not run on freebsd, where');
  });
});

describe('verificationRequiredRefusal', () => {
  it('refuses a stage that changes code when verification is required and the repo has no commands, saying how to go on', () => {
    expect(verificationRequiredRefusal('implement', 'Contoso Web', { changesCode: true, required: true, commands: [] })).toBe(
      [
        'The implement stage was not started: the repo "Contoso Web" has no verification commands, and the factory is set to change code only where it can check the result itself before pushing it.',
        '',
        `Set the repo's verification commands in General settings, in the repo's Commands section, then retry the job. Or an administrator can switch off "A repo with no verification commands" for this repo, its project or the whole factory.`,
      ].join('\n'),
    );
  });

  it('lets it run when the repo has commands, when they are not required, or when the stage changes no code', () => {
    expect(verificationRequiredRefusal('implement', 'r', { changesCode: true, required: true, commands: ['npm test'] })).toBeNull();
    expect(verificationRequiredRefusal('implement', 'r', { changesCode: true, required: false, commands: [] })).toBeNull();
    expect(verificationRequiredRefusal('plan', 'r', { changesCode: false, required: true, commands: [] })).toBeNull();
  });
});

describe('modelNotExactRefusal', () => {
  it('refuses a stage whose model is an alias when exact versions are required, naming the stage and the model, why, and how to go on', () => {
    expect(modelNotExactRefusal('review', 'sonnet', true)).toBe(
      [
        'The review stage was not started: it would run on the model sonnet, which is not an exact version: it is a Claude Code shorthand, which moves to a newer model as one comes out. The factory is set to run only on exact model versions, so that a stage\'s model changes only when someone chooses it.',
        '',
        'Choose an exact model ID for the review stage, for example claude-opus-5-5, on the Settings screen under Models, or with the admin command (`sigil-factory set-model review claude-opus-5-5`, or `override` for a project or a repo), then retry the job. Or an administrator can switch off "Require exact model versions" for this repo, its project or the whole factory.',
      ].join('\n'),
    );
  });

  it('says why each kind of alias is refused', () => {
    expect(modelNotExactRefusal('plan', 'claude-sonnet-4-5', true)).toContain('the model claude-sonnet-4-5, which is not an exact version: before version 4.6 an ID with no date is an alias');
    expect(modelNotExactRefusal('plan', 'claude-3-5-sonnet-latest', true)).toContain('an ID ending in -latest moves to each new snapshot');
    expect(modelNotExactRefusal('plan', 'my-model', true)).toContain('it is not recognised as an exact version');
  });

  it('lets it run on an exact version, and on any model while exact versions are not required', () => {
    expect(modelNotExactRefusal('implement', 'claude-opus-5-5', true)).toBeNull();
    expect(modelNotExactRefusal('implement', 'claude-haiku-4-5-20251001', true)).toBeNull();
    expect(modelNotExactRefusal('implement', 'sonnet', false)).toBeNull();
  });
});
