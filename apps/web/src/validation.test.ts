// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ValidatedVersions } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import { caseTotalsText, factoryVersionText, shortSha, versionsInFull, versionsShort } from './validation.js';

const versions = (over: Partial<ValidatedVersions> = {}): ValidatedVersions => ({
  factory: { version: '0.2.0', commit: 'f7a7d6312345678' },
  agentSdk: '0.3.330',
  claudeCode: '2.1.330',
  stages: { plan: { model: 'claude-opus-5-5', promptVersion: 'p-plan' }, review: { model: null, promptVersion: null } },
  ...over,
});

describe('the versions of a run', () => {
  it('says them in one short line', () => {
    expect(versionsShort(versions())).toBe('Factory 0.2.0 (f7a7d63), SDK 0.3.330, Claude Code 2.1.330');
    expect(versionsShort(versions({ agentSdk: null, claudeCode: null }))).toBe('Factory 0.2.0 (f7a7d63), SDK unknown, Claude Code unknown');
  });

  it('names the factory by what is known of it', () => {
    expect(factoryVersionText({ version: '0.2.0', commit: null })).toBe('0.2.0');
    expect(factoryVersionText({ version: null, commit: 'f7a7d6312345678' })).toBe('commit f7a7d63');
    expect(factoryVersionText({ version: null, commit: null })).toBe('unknown');
  });

  it('says them in full, with each stage the run reached in the order of the stages', () => {
    expect(versionsInFull(versions())).toEqual([
      'Factory version 0.2.0, commit f7a7d6312345678',
      'Agent SDK 0.3.330',
      'Claude Code 2.1.330',
      'Plan: claude-opus-5-5, prompt p-plan',
      'Review: no model reported, prompt none',
    ]);
    expect(versionsInFull(versions({ factory: { version: null, commit: null }, agentSdk: null, claudeCode: null, stages: {} }))).toEqual(['Factory version unknown, commit unknown', 'Agent SDK unknown', 'Claude Code unknown']);
  });
});

describe('caseTotalsText', () => {
  it('counts the cases each way, leaving out the ways none ended', () => {
    expect(caseTotalsText({ passed: 4, failed: 0, 'not attempted': 0, 'not covered': 1 })).toBe('4 passed, 1 not covered');
    expect(caseTotalsText({ passed: 0, failed: 1, 'not attempted': 3, 'not covered': 0 })).toBe('1 failed, 3 not attempted');
    expect(caseTotalsText({ passed: 0, failed: 0, 'not attempted': 0, 'not covered': 0 })).toBe('no cases');
  });
});

describe('shortSha', () => {
  it('gives the start of a SHA-256', () => {
    expect(shortSha('8de855dd851c8370e55a5d4f71118d649fbb882793f54c72664057fc491944cd')).toBe('8de855dd851c');
  });
});
