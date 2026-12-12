// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { parseArguments } from './options.js';

describe('the live checks command line', () => {
  it('shows the plan unless told to go ahead', () => {
    expect(parseArguments(['--project', 'Contoso Labs', '--repo', 'Contoso Web'])).toEqual({ project: 'Contoso Labs', repo: 'Contoso Web', yes: false });
    expect(parseArguments(['--repo', 'Contoso Web', '--yes', '--project', 'Contoso Labs'])).toEqual({ project: 'Contoso Labs', repo: 'Contoso Web', yes: true });
  });

  it('needs to be told which project and repo the Azure DevOps checks may use', () => {
    const problem = 'Give the project and the repo the Azure DevOps checks may use: --project <project> --repo <repo>.';
    expect(parseArguments([])).toEqual({ problem });
    expect(parseArguments(['--project', 'Contoso Labs', '--yes'])).toEqual({ problem });
    expect(parseArguments(['--only', 'azure-devops', '--repo', 'Contoso Web'])).toEqual({ problem });
    expect(parseArguments(['--only', 'reader', '--project', 'Contoso Labs'])).toEqual({ problem });
  });

  it('runs one part on its own, and the other parts need no project or repo', () => {
    expect(parseArguments(['--only', 'claude'])).toEqual({ only: 'claude', yes: false });
    expect(parseArguments(['--only', 'chat', '--yes'])).toEqual({ only: 'chat', yes: true });
    expect(parseArguments(['--only', 'azure-devops', '--project', 'P', '--repo', 'R'])).toEqual({ only: 'azure-devops', project: 'P', repo: 'R', yes: false });
    expect(parseArguments(['--only', 'reader', '--project', 'P', '--repo', 'R', '--yes'])).toEqual({ only: 'reader', project: 'P', repo: 'R', yes: true });
  });

  it('runs the Azure DevOps checks with the credential named, instead of the one in use', () => {
    expect(parseArguments(['--project', 'P', '--repo', 'R', '--ado-credential', 'service-principal'])).toEqual({ project: 'P', repo: 'R', adoCredential: 'service-principal', yes: false });
    expect(parseArguments(['--ado-credential', 'pat', '--project', 'P', '--repo', 'R'])).toEqual({ project: 'P', repo: 'R', adoCredential: 'pat', yes: false });
    expect(parseArguments(['--project', 'P', '--repo', 'R', '--ado-credential', 'auto'])).toEqual({ problem: '--ado-credential takes pat or service-principal.' });
    expect(parseArguments(['--ado-credential'])).toEqual({ problem: '--ado-credential needs a value.' });
  });

  it('names the person the Slack direct message check writes to, by an email address', () => {
    expect(parseArguments(['--only', 'chat', '--slack-dm', 'ana@example.com'])).toEqual({ only: 'chat', slackDm: 'ana@example.com', yes: false });
    expect(parseArguments(['--only', 'chat', '--slack-dm', 'ana'])).toEqual({ problem: '--slack-dm takes the email address of someone in the Slack workspace.' });
    expect(parseArguments(['--only', 'chat', '--slack-dm'])).toEqual({ problem: '--slack-dm needs a value.' });
  });

  it('refuses what it does not understand', () => {
    expect(parseArguments(['--only', 'everything'])).toEqual({ problem: '--only takes azure-devops, reader, claude or chat.' });
    expect(parseArguments(['--project'])).toEqual({ problem: '--project needs a value.' });
    expect(parseArguments(['--force'])).toEqual({ problem: 'Unknown option: --force' });
  });
});
