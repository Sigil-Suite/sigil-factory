// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.js';

describe('loadConfig', () => {
  it('applies defaults when nothing is set', () => {
    const config = loadConfig({});
    expect(config.host).toBe('127.0.0.1');
    expect(config.port).toBe(8787);
    expect(config.logLevel).toBe('info');
    expect(config.dataDir).toBe(path.resolve('./data'));
    expect(config.databasePath).toBe(path.join(path.resolve('./data'), 'factory.db'));
    expect(config.workDir).toBe(path.resolve('./data-work'));
    expect(config.agentDeniedPaths).toHaveLength(4);
  });

  it('puts the work folder where it is set, and denies the agent the data folder, the key and the credentials folder systemd gives it', () => {
    const config = loadConfig(
      {
        SIGIL_FACTORY_DATA_DIR: '/srv/factory/data',
        SIGIL_FACTORY_WORK_DIR: '/srv/factory/work',
        SIGIL_FACTORY_MASTER_KEY_FILE: '/etc/sigil-factory/master.key',
        CREDENTIALS_DIRECTORY: '/run/credentials/sigil-factory.service',
      },
      'linux',
    );

    expect(config.workDir).toBe('/srv/factory/work');
    expect(config.agentDeniedPaths).toEqual([
      'Read(//srv/factory/data)',
      'Read(//srv/factory/data/**)',
      'Edit(//srv/factory/data)',
      'Edit(//srv/factory/data/**)',
      'Read(//etc/sigil-factory/master.key)',
      'Edit(//etc/sigil-factory/master.key)',
      'Read(//run/credentials/sigil-factory.service)',
      'Read(//run/credentials/sigil-factory.service/**)',
      'Edit(//run/credentials/sigil-factory.service)',
      'Edit(//run/credentials/sigil-factory.service/**)',
    ]);
  });

  it('refuses a work folder that is the data folder, is inside it or holds it, naming the variables', () => {
    const data = path.resolve('/srv/factory/data');
    for (const work of [data, path.join(data, 'work'), path.resolve('/srv/factory')]) {
      expect(() => loadConfig({ SIGIL_FACTORY_DATA_DIR: data, SIGIL_FACTORY_WORK_DIR: work })).toThrow(/SIGIL_FACTORY_WORK_DIR: .*SIGIL_FACTORY_DATA_DIR/);
    }
  });

  it('refuses a master key file inside the work folder', () => {
    expect(() => loadConfig({ SIGIL_FACTORY_DATA_DIR: '/srv/factory/data', SIGIL_FACTORY_MASTER_KEY_FILE: '/srv/factory/data-work/master.key' })).toThrow(
      /SIGIL_FACTORY_MASTER_KEY_FILE: .* is inside the work folder/,
    );
  });

  it('refuses a data folder no permission rule can name, saying why', () => {
    try {
      loadConfig({ SIGIL_FACTORY_DATA_DIR: '/srv/factory/data[1]' });
      expect.unreachable('loadConfig should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).issues).toEqual([expect.stringMatching(/^The data folder .* holds "\[", which a permission rule would read as a pattern/)]);
    }
  });

  it('reads values from the environment', () => {
    const config = loadConfig({
      SIGIL_FACTORY_HOST: '0.0.0.0',
      SIGIL_FACTORY_PORT: '9000',
      SIGIL_FACTORY_DATA_DIR: '/var/lib/sigil-factory',
      SIGIL_FACTORY_LOG_LEVEL: 'debug',
    });
    expect(config.host).toBe('0.0.0.0');
    expect(config.port).toBe(9000);
    expect(config.logLevel).toBe('debug');
    expect(config.dataDir).toBe(path.resolve('/var/lib/sigil-factory'));
  });

  it('treats empty values as unset', () => {
    expect(loadConfig({ SIGIL_FACTORY_PORT: '' }).port).toBe(8787);
  });

  it('reports every invalid setting by its environment variable name', () => {
    try {
      loadConfig({ SIGIL_FACTORY_PORT: 'abc', SIGIL_FACTORY_LOG_LEVEL: 'loud' });
      expect.unreachable('loadConfig should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      const issues = (error as ConfigError).issues.join('\n');
      expect(issues).toContain('SIGIL_FACTORY_PORT');
      expect(issues).toContain('SIGIL_FACTORY_LOG_LEVEL');
    }
  });
});
