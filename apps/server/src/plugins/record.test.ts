// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { pluginsLogLine, pluginsWarn, withoutSecret, type PluginsRecord } from './record.js';

const LOADED = { plugin: 'lint@tools', from: 'https://github.com/contoso/tools.git', commit: 'a'.repeat(40) };
const MISSING = { plugin: 'deploy@tools', code: 'not-in-marketplace' as const, reason: 'the marketplace lists no plugin named "deploy"' };

describe('a job’s plugins', () => {
  it('warns when a declared plugin was not given, or the settings could not be read, and not when every one was given', () => {
    expect(pluginsWarn({ loaded: [LOADED], notLoaded: [] })).toBe(false);
    expect(pluginsWarn({ loaded: [LOADED], notLoaded: [MISSING] })).toBe(true);
    expect(pluginsWarn({ loaded: [], notLoaded: [], problem: 'not JSON' })).toBe(true);
  });

  it('says in the log how many of the plugins the job was given', () => {
    const record = (loaded: number, missing: number): PluginsRecord => ({ loaded: Array(loaded).fill(LOADED), notLoaded: Array(missing).fill(MISSING) });

    expect(pluginsLogLine(record(1, 0))).toBe("the job was given 1 of the 1 plugin its repo's settings turn on");
    expect(pluginsLogLine(record(2, 1))).toBe("the job was given 2 of the 3 plugins its repo's settings turn on; it runs without the others");
    expect(pluginsLogLine({ loaded: [], notLoaded: [], problem: "the repo's .claude/settings.json is not valid JSON" })).toBe("the repo's .claude/settings.json is not valid JSON; the job runs without its plugins");
  });

  it('takes a secret out of a reason, and leaves a text alone when there is none', () => {
    expect(withoutSecret('failed with Authorization: Basic c2VjcmV0 and Authorization: Basic c2VjcmV0', 'Authorization: Basic c2VjcmV0')).toBe('failed with [redacted] and [redacted]');
    expect(withoutSecret('failed', null)).toBe('failed');
    expect(withoutSecret('failed', '')).toBe('failed');
  });
});
