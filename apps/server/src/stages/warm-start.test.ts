// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { NO_WARM_UP, STAGES } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import { ALLOW_DEPENDENCIES_TAG } from '../orchestrator/tags.js';
import { asksForWarmCache, coldForDependencies, DEPENDENCIES_COLD_NOTE, DEPENDENCIES_COLD_REASON, keyFilesColdNote, withWarmCache } from './warm-start.js';

const WARM_UP = { commands: ['CARGO_HOME=$SIGIL_CACHE_DIR/cargo cargo fetch --locked'], keyFiles: ['Cargo.lock'], probe: null, paths: [{ path: 'cargo', mode: 'read' as const }] };

describe('coldForDependencies', () => {
  it('starts a job cold when it may add a dependency: a stage that changes code, on a work item tagged factory:allow-dependencies, in any case, of a repo with a warm-up', () => {
    expect(coldForDependencies(WARM_UP, ['mvp', ALLOW_DEPENDENCIES_TAG], 'implement')).toBe(true);
    expect(coldForDependencies(WARM_UP, [' Factory:Allow-Dependencies '], 'fix')).toBe(true);
    // A warm-up that builds too.
    expect(coldForDependencies({ ...WARM_UP, build: ['cargo build --offline'], outputs: ['target'] }, [ALLOW_DEPENDENCIES_TAG], 'address')).toBe(true);
    expect(STAGES.filter((stage) => coldForDependencies(WARM_UP, [ALLOW_DEPENDENCIES_TAG], stage))).toEqual(['implement', 'fix', 'address', 'test']);
  });

  it('gives the cache to the stages that change no code on such a work item, as to any job (bug 708)', () => {
    for (const stage of ['refine', 'plan', 'review', 'triage'] as const) {
      expect(coldForDependencies(WARM_UP, [ALLOW_DEPENDENCIES_TAG], stage)).toBe(false);
    }
  });

  it('leaves a job on any other work item to its cache as before', () => {
    expect(coldForDependencies(WARM_UP, [], 'implement')).toBe(false);
    expect(coldForDependencies(WARM_UP, ['factory:implement', 'factory:allow-dependency', 'factory:allow-dependencies-later'], 'implement')).toBe(false);
  });

  it('changes nothing for a repo with no warm-up, whose jobs start cold for that', () => {
    expect(coldForDependencies(NO_WARM_UP, [ALLOW_DEPENDENCIES_TAG], 'implement')).toBe(false);
  });
});

describe('what a job that started cold for its dependencies says', () => {
  it('names the tag, in the record and in the comment, and says what the job was not given', () => {
    expect(DEPENDENCIES_COLD_REASON).toBe('the work item allows new dependencies (it is tagged factory:allow-dependencies), which a job reading the warm cache could not fetch');
    expect(DEPENDENCIES_COLD_NOTE).toContain('started cold, without the repo\'s warm cache or its build output');
    expect(DEPENDENCIES_COLD_NOTE).toContain('`factory:allow-dependencies`');
  });
});

describe('withWarmCache', () => {
  const prompt = { stage: 'implement' as const, version: 'abcdef012345', instructions: 'Implement it.' };

  it('is asked for by the stages that change code', () => {
    expect(STAGES.filter(asksForWarmCache)).toEqual(['implement', 'fix', 'address', 'test']);
  });

  it('adds the text after the instructions for a job given the cache, and marks the version', () => {
    const told = withWarmCache(prompt, true, '## A dependency the warm cache does not have\r\n\r\nStop.\n');

    expect(told.instructions).toBe('Implement it.\n\n## A dependency the warm cache does not have\n\nStop.');
    expect(told.version).toMatch(/^abcdef012345\+warm-cache-[0-9a-f]{8}$/);
    expect(withWarmCache(prompt, true, 'Another wording.').version).not.toBe(told.version);
  });

  it('leaves the prompt as it is for a job with no cache, or a stage with no text', () => {
    expect(withWarmCache(prompt, false, 'Stop.')).toBe(prompt);
    expect(withWarmCache(prompt, true, null)).toBe(prompt);
  });

  it("names the key files in the note of a job whose branch matched no cache (bug 701), without saying the default branch differs from itself (bug 703)", () => {
    expect(keyFilesColdNote(['Cargo.lock'])).toBe(
      "This job started cold, without the repo's warm cache or its build output: the branch it works from has a different `Cargo.lock` from every warm cache it may be given, which warm-ups fill from the default branch, and from a Feature branch for its run, as each was when the warm-up ran, so a cache could lack what the branch needs.",
    );
    expect(keyFilesColdNote(['Cargo.lock'])).not.toContain("from the default branch's");
    expect(keyFilesColdNote(['Cargo.lock', 'rust-toolchain.toml'])).toContain('a different `Cargo.lock` and `rust-toolchain.toml` from');
  });
});
