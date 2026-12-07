// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { gitEnvironment } from './git-environment.js';

describe('the environment git is run with', () => {
  it('keeps what git needs to find itself, its home and configuration, the network and the locale', () => {
    const env = gitEnvironment({
      PATH: '/usr/bin',
      HOME: '/home/factory',
      LANG: 'en_US.UTF-8',
      TZ: 'Europe/Paris',
      HTTPS_PROXY: 'http://proxy:3128',
      no_proxy: 'localhost',
      SSL_CERT_FILE: '/etc/ssl/ca.pem',
      TMPDIR: '/tmp',
    });

    expect(env).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/factory',
      LANG: 'en_US.UTF-8',
      TZ: 'Europe/Paris',
      HTTPS_PROXY: 'http://proxy:3128',
      no_proxy: 'localhost',
      SSL_CERT_FILE: '/etc/ssl/ca.pem',
      TMPDIR: '/tmp',
      GIT_TERMINAL_PROMPT: '0',
    });
  });

  it('matches names without regard to case, and keeps them as they were written, as Windows has them', () => {
    expect(gitEnvironment({ Path: 'C:\\Windows', SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\factory' })).toEqual({
      Path: 'C:\\Windows',
      SystemRoot: 'C:\\Windows',
      USERPROFILE: 'C:\\Users\\factory',
      GIT_TERMINAL_PROMPT: '0',
    });
  });

  it("leaves out everything else the service holds, git's own variables included", () => {
    const env = gitEnvironment({
      PATH: '/usr/bin',
      SIGIL_FACTORY_MASTER_KEY_FILE: '/etc/sigil/master.key',
      ANTHROPIC_API_KEY: 'not-a-key',
      GIT_DIR: '/somewhere/else',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'core.sshCommand',
      GIT_CONFIG_VALUE_0: 'evil',
      SSH_AUTH_SOCK: '/tmp/agent.sock',
      GIT_ASKPASS: '/usr/bin/askpass',
      UNSET: undefined,
    });

    expect(env).toEqual({ PATH: '/usr/bin', GIT_TERMINAL_PROMPT: '0' });
  });

  it('never lets git prompt, whatever the service had set', () => {
    expect(gitEnvironment({ GIT_TERMINAL_PROMPT: '1' })).toEqual({ GIT_TERMINAL_PROMPT: '0' });
  });
});
