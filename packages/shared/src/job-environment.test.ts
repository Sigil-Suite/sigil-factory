// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { expandJobValue, jobEnvironment, jobVariableNameProblem, MAX_JOB_VARIABLE_CHARS, MAX_JOB_VARIABLES, parseJobVariable, tidyJobEnvironment } from './job-environment.js';

describe('jobVariableNameProblem', () => {
  it('lets through the variables a toolchain or a cache is pointed at', () => {
    for (const name of ['CARGO_HOME', 'RUSTUP_HOME', 'WGPU_BACKEND', 'PLAYWRIGHT_BROWSERS_PATH', 'npm_config_cache', 'PIP_FIND_LINKS', 'NODE_ENV', 'node_env', '_PRIVATE', 'GOFLAGS']) {
      expect(jobVariableNameProblem(name), name).toBeNull();
    }
  });

  it('refuses what is not a variable name', () => {
    for (const name of ['', '1ABC', 'A-B', 'A B', 'A.B']) {
      expect(jobVariableNameProblem(name), name).toMatch(/is not a variable name/);
    }
  });

  it('refuses what the factory sets, in either spelling, and says why', () => {
    expect(jobVariableNameProblem('PATH')).toMatch(/^PATH cannot be set for a job: .*\/usr\/local\/bin/);
    expect(jobVariableNameProblem('HOME')).toMatch(/job's own home folder/);
    expect(jobVariableNameProblem('http_proxy')).toMatch(/^http_proxy cannot be set for a job: the sandbox's proxy/);
    for (const name of ['TMPDIR', 'TMP', 'TEMP', 'USER', 'LOGNAME', 'SHELL', 'PWD', 'OLDPWD', 'IFS', 'CDPATH', 'ENV', 'SHELLOPTS', 'PS4', 'PROMPT_COMMAND', 'GLOBIGNORE', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'FTP_PROXY', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'CURL_CA_BUNDLE', 'REQUESTS_CA_BUNDLE', 'RIPGREP_CONFIG_PATH', 'PAGER', 'EDITOR', 'VISUAL', 'LESSOPEN', 'LESSCLOSE']) {
      expect(jobVariableNameProblem(name), name).toMatch(/cannot be set for a job: /);
    }
  });

  it('refuses whole families by how they start, Node.js but NODE_ENV among them', () => {
    expect(jobVariableNameProblem('NODE_OPTIONS')).toMatch(/Claude Code runs on Node\.js/);
    expect(jobVariableNameProblem('GIT_SSH_COMMAND')).toBe('GIT_SSH_COMMAND cannot be set for a job (GIT_…): Claude Code and the factory run git outside the sandbox.');
    for (const name of ['SIGIL_FACTORY_DATA_DIR', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'BASH_ENV', 'BASH_MAX_TIMEOUT_MS', 'GIT_CONFIG_COUNT', 'SSH_AUTH_SOCK', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'OTEL_EXPORTER_OTLP_ENDPOINT', 'AWS_SECRET_ACCESS_KEY', 'AZURE_CLIENT_SECRET', 'GOOGLE_APPLICATION_CREDENTIALS', 'CLOUDSDK_CONFIG', 'VERTEX_REGION_CLAUDE', 'git_dir']) {
      expect(jobVariableNameProblem(name), name).toMatch(/cannot be set for a job \(/);
    }
  });
});

describe('parseJobVariable', () => {
  it('takes the name before the first =, without spaces, and the value after it as written', () => {
    expect(parseJobVariable(' CARGO_HOME =/opt/rust/cargo')).toEqual({ ok: true, name: 'CARGO_HOME', value: '/opt/rust/cargo' });
    expect(parseJobVariable('RUSTFLAGS=-C link-arg=-fuse-ld=lld ')).toEqual({ ok: true, name: 'RUSTFLAGS', value: '-C link-arg=-fuse-ld=lld ' });
    expect(parseJobVariable('EMPTY=')).toEqual({ ok: true, name: 'EMPTY', value: '' });
  });

  it('refuses a line without =, a refused name, a line break or NUL, and a value too long', () => {
    expect(parseJobVariable('  CARGO_HOME  ')).toEqual({ ok: false, problem: '"CARGO_HOME" is not NAME=value.' });
    expect(parseJobVariable('PATH=/x')).toMatchObject({ ok: false, problem: expect.stringMatching(/^PATH cannot be set/) });
    expect(parseJobVariable('A=x\ny')).toEqual({ ok: false, problem: 'The value of A holds a line break or a NUL character.' });
    expect(parseJobVariable('A=x\0')).toMatchObject({ ok: false });
    expect(parseJobVariable(`A=${'x'.repeat(MAX_JOB_VARIABLE_CHARS)}`)).toMatchObject({ ok: true });
    expect(parseJobVariable(`A=${'x'.repeat(MAX_JOB_VARIABLE_CHARS + 1)}`)).toEqual({ ok: false, problem: `The value of A is longer than ${MAX_JOB_VARIABLE_CHARS} characters.` });
  });
});

describe('tidyJobEnvironment', () => {
  it('tidies each line and drops blank ones', () => {
    expect(tidyJobEnvironment(['CARGO_HOME = /opt/cargo', '', '  ', 'WGPU_BACKEND=vulkan'])).toEqual({ lines: ['CARGO_HOME= /opt/cargo', 'WGPU_BACKEND=vulkan'], problems: [] });
  });

  it('gives every problem, in order, and refuses a name given twice in either spelling', () => {
    expect(tidyJobEnvironment(['A=1', 'nonsense', 'a=2', 'PATH=/x']).problems).toEqual(['"nonsense" is not NAME=value.', 'a is given more than once.', expect.stringMatching(/^PATH cannot be set/)]);
  });

  it('refuses more variables than a repo may give', () => {
    const lines = Array.from({ length: MAX_JOB_VARIABLES + 1 }, (_, index) => `V${index}=x`);
    expect(tidyJobEnvironment(lines).problems).toEqual([`A repo may give its jobs at most ${MAX_JOB_VARIABLES} variables.`]);
    expect(tidyJobEnvironment(lines.slice(1)).problems).toEqual([]);
  });
});

describe('jobEnvironment', () => {
  it('gives the variables of stored lines', () => {
    expect(jobEnvironment(['CARGO_HOME=/opt/cargo', 'WGPU_BACKEND=vulkan'])).toEqual({ variables: { CARGO_HOME: '/opt/cargo', WGPU_BACKEND: 'vulkan' }, skipped: [], cold: [] });
  });

  it('leaves out, and names, a line the factory no longer takes or a name given again', () => {
    expect(jobEnvironment(['PATH=/x', 'A=1', 'a=2', 'nonsense', '=x'])).toEqual({ variables: { A: '1' }, skipped: ['PATH', 'a', 'nonsense', '=x'], cold: [] });
  });

  it("puts in the job's places and adds to the service's PATH, and leaves out a variable that names a place the job has none of", () => {
    const lines = ['CARGO_HOME=$JOB_HOME/.cargo', 'PLAYWRIGHT_BROWSERS_PATH=${CACHE}/ms-playwright', 'PATH=$PATH:$JOB_HOME/.cargo/bin', 'OUT=$WORKSPACE/target'];
    expect(jobEnvironment(lines, { JOB_HOME: '/w/homes/j1', WORKSPACE: '/w/workspaces/j1', CACHE: '/w/caches/k', PATH: '/usr/bin' })).toEqual({
      variables: { CARGO_HOME: '/w/homes/j1/.cargo', PLAYWRIGHT_BROWSERS_PATH: '/w/caches/k/ms-playwright', PATH: '/usr/bin:/w/homes/j1/.cargo/bin', OUT: '/w/workspaces/j1/target' },
      skipped: [],
      cold: [],
    });
    expect(jobEnvironment(lines, { JOB_HOME: '/h', WORKSPACE: '/ws' })).toEqual({ variables: { CARGO_HOME: '/h/.cargo', PATH: '/h/.cargo/bin', OUT: '/ws/target' }, skipped: [], cold: ['PLAYWRIGHT_BROWSERS_PATH'] });
  });
});

describe('expandJobValue', () => {
  it('replaces each place every time, in either spelling, and leaves a longer name or any other variable as written', () => {
    const places = { CACHE: '/c', JOB_HOME: '/h', WORKSPACE: '/w' };
    expect(expandJobValue('A', '$CACHE:${CACHE}/x', places)).toEqual({ value: '/c:/c/x' });
    expect(expandJobValue('A', '$CACHE_DIR $HOME $PATH ${JOB_HOMEx} $$', places)).toEqual({ value: '$CACHE_DIR $HOME $PATH ${JOB_HOMEx} $$' });
    expect(expandJobValue('A', 'a$-b', places)).toEqual({ value: 'a$-b' });
    expect(expandJobValue('A', '$WORKSPACE', {})).toEqual({ missing: 'WORKSPACE' });
  });

  it("adds to PATH, after the service's own when it has one", () => {
    expect(expandJobValue('PATH', '${PATH}:/opt/bin', { PATH: '/usr/bin' })).toEqual({ value: '/usr/bin:/opt/bin' });
    expect(expandJobValue('PATH', '$PATH:/opt/bin', {})).toEqual({ value: '/opt/bin' });
  });

  it("joins the addition with the separator it is given, Windows' as Windows writes it or as Linux does (bug 696)", () => {
    expect(expandJobValue('PATH', '$PATH;C:\\tools\\bin', { PATH: 'C:\\Windows' }, ';')).toEqual({ value: 'C:\\Windows;C:\\tools\\bin' });
    expect(expandJobValue('PATH', '$PATH:C:\\tools\\bin', { PATH: 'C:\\Windows' }, ';')).toEqual({ value: 'C:\\Windows;C:\\tools\\bin' });
    expect(expandJobValue('PATH', '$PATH;/opt/bin', { PATH: '/usr/bin' })).toEqual({ value: '/usr/bin:/opt/bin' });
    expect(jobEnvironment(['PATH=$PATH;$WORKSPACE\\bin'], { PATH: 'C:\\Windows', WORKSPACE: 'C:\\work\\j1' }, ';').variables).toEqual({ PATH: 'C:\\Windows;C:\\work\\j1\\bin' });
  });
});

describe('PATH', () => {
  it('may only be added to, once, at its start', () => {
    expect(parseJobVariable('PATH=$PATH:/opt/rust/bin')).toEqual({ ok: true, name: 'PATH', value: '$PATH:/opt/rust/bin' });
    expect(parseJobVariable('PATH=${PATH}:$JOB_HOME/.cargo/bin')).toMatchObject({ ok: true });
    expect(parseJobVariable('PATH=$PATH;C:\\tools\\bin')).toEqual({ ok: true, name: 'PATH', value: '$PATH;C:\\tools\\bin' });
    for (const line of ['PATH=/opt/rust/bin:$PATH', 'PATH=$PATH', 'PATH=$PATH:', 'PATH=$PATH;', 'PATH=$PATH::/x', 'PATH=$PATH;;C:\\x', 'PATH=$PATH:;C:\\x', 'PATH=$PATH:/x:$PATH', 'PATH=$PATHS:/x', 'path=$PATH:/x']) {
      expect(parseJobVariable(line), line).toMatchObject({ ok: false, problem: expect.stringMatching(/cannot be set for a job: .*PATH=\$PATH:<folders>/) });
    }
  });
});
