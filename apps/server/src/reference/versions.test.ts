// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { STAGES, type ReferenceRunView, type Stage, type ValidatedVersions } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import { inexactModels, validationView, versionDifferences, type ModelsAtLevel, type VersionsInForce } from './versions.js';

const models = (over: Partial<Record<Stage, string>> = {}) => ({ ...(Object.fromEntries(STAGES.map((stage) => [stage, 'claude-opus-5-5'])) as Record<Stage, string>), ...over });
const prompts = (over: Partial<Record<Stage, string | null>> = {}) => ({ ...(Object.fromEntries(STAGES.map((stage) => [stage, `p-${stage}`])) as Record<Stage, string | null>), ...over });

const validated = (over: Partial<ValidatedVersions> = {}): ValidatedVersions => ({
  factory: { version: '0.2.0', commit: 'abcdef0123456789' },
  agentSdk: '0.3.330',
  claudeCode: '2.1.330',
  stages: { review: { model: 'claude-opus-5-5', promptVersion: 'p-review' }, plan: { model: 'claude-opus-5-5', promptVersion: 'p-plan' } },
  ...over,
});

const now = (over: Partial<VersionsInForce> = {}, levels: ModelsAtLevel[] = [{ where: null, parent: null, models: models() }]): VersionsInForce => ({
  factory: { version: '0.2.0', commit: 'abcdef0123456789' },
  agentSdk: '0.3.330',
  claudeCode: '2.1.330',
  prompts: prompts(),
  levels,
  ...over,
});

describe('versionDifferences', () => {
  it('finds none when everything in force is what was validated', () => {
    expect(versionDifferences(validated(), now())).toEqual([]);
  });

  it('names a different commit, agent SDK, Claude Code and prompt', () => {
    expect(versionDifferences(validated(), now({ factory: { version: '0.2.0', commit: '1234567890abcdef' }, agentSdk: '0.3.331', claudeCode: '2.1.331', prompts: prompts({ review: 'p-review-2' }) }))).toEqual([
      'The factory is at commit 1234567890ab but was validated at commit abcdef012345.',
      'The agent SDK is 0.3.331 but was validated with 0.3.330.',
      'Claude Code is 2.1.331 but was validated with 2.1.330.',
      'The review prompt is version p-review-2 but was validated with version p-review.',
    ]);
  });

  it('compares the version when a commit is not known, and says so when only that differs', () => {
    expect(versionDifferences(validated({ factory: { version: '0.1.0', commit: null } }), now())).toEqual(['The factory is version 0.2.0 but was validated at version 0.1.0.']);
    expect(versionDifferences(validated(), now({ factory: { version: '0.2.0', commit: null } }))).toEqual(["The factory's commit cannot be read now, so only its version, 0.2.0, is compared."]);
    expect(versionDifferences(validated({ factory: { version: '0.2.0', commit: null } }), now())).toEqual(["The factory's commit could not be read when it was validated, so only its version, 0.2.0, is compared."]);
    expect(versionDifferences(validated({ factory: { version: null, commit: null }, agentSdk: null, claudeCode: null }), now({ factory: { version: null, commit: null }, agentSdk: 'x', claudeCode: 'y' }))).toEqual([
      'The agent SDK is x but was validated with an unknown version.',
      'Claude Code is y but was validated with an unknown version.',
    ]);
    expect(versionDifferences(validated(), now({ factory: { version: null, commit: null }, agentSdk: null, claudeCode: null, prompts: prompts({ review: null }) }))).toEqual([
      'The factory is version unknown but was validated at version 0.2.0.',
      'The agent SDK is unknown but was validated with 0.3.330.',
      'Claude Code is unknown but was validated with 2.1.330.',
      'The review prompt is version none but was validated with version p-review.',
    ]);
  });

  it('says unknown for a version or prompt that was not known when it was validated', () => {
    expect(versionDifferences(validated({ factory: { version: null, commit: null } }), now())).toEqual(['The factory is version 0.2.0 but was validated at version unknown.']);
    expect(versionDifferences(validated({ factory: { version: null, commit: 'abc' } }), now({ factory: { version: null, commit: null } }))).toEqual(["The factory's commit cannot be read now, so only its version, unknown, is compared."]);
    expect(versionDifferences(validated({ stages: { review: { model: 'claude-opus-5-5', promptVersion: null } } }), now())).toEqual(['The review prompt is version p-review but was validated with version none.']);
  });

  it('names a model that differs at the level that chose it: the factory, a project or a repo', () => {
    const levels: ModelsAtLevel[] = [
      { where: null, parent: null, models: models({ plan: 'claude-sonnet-5-5' }) },
      { where: 'Contoso Labs', parent: 0, models: models({ plan: 'claude-sonnet-5-5', review: 'claude-sonnet-5-5' }) },
      { where: 'Contoso Labs / Web', parent: 1, models: models({ plan: 'claude-sonnet-5-5', review: 'claude-sonnet-5-5' }) },
      { where: 'Contoso Labs / Api', parent: 1, models: models({ plan: 'claude-opus-5-5', review: 'claude-haiku-4-5-20251001' }) },
    ];
    expect(versionDifferences(validated(), now({}, levels))).toEqual([
      'plan runs on claude-sonnet-5-5 but was validated on claude-opus-5-5.',
      'review runs on claude-sonnet-5-5 in Contoso Labs but was validated on claude-opus-5-5.',
      'review runs on claude-haiku-4-5-20251001 in Contoso Labs / Api but was validated on claude-opus-5-5.',
    ]);
  });

  it('compares only the stages the run validated, and a stage that reported no model as such', () => {
    expect(versionDifferences(validated({ stages: { review: { model: null, promptVersion: null } } }), now({ prompts: prompts({ review: null }) }))).toEqual(['review runs on claude-opus-5-5 but was validated on no reported model.']);
  });
});

describe('inexactModels', () => {
  it('names each model that is not an exact version, once, where it was chosen', () => {
    const levels: ModelsAtLevel[] = [
      { where: null, parent: null, models: models({ review: 'sonnet' }) },
      { where: 'Contoso Labs', parent: 0, models: models({ review: 'sonnet', plan: 'claude-sonnet-4-5' }) },
    ];
    expect(inexactModels(now({}, levels))).toEqual([
      'plan runs on claude-sonnet-4-5 in Contoso Labs, which is not an exact version: before version 4.6 an ID with no date is an alias, which moves to each new dated snapshot.',
      'review runs on sonnet, which is not an exact version: it is a Claude Code shorthand, which moves to a newer model as one comes out.',
    ]);
    expect(inexactModels(now())).toEqual([]);
  });
});

describe('validationView', () => {
  const run: ReferenceRunView = { id: 'run-1', finishedAt: 1, ranBy: 'olga', project: 'Contoso Labs', repo: 'Reference', passed: true, reportSha256: 'ab'.repeat(32) };

  it('says never validated when no run passed, and still names a model that is not exact', () => {
    const levels: ModelsAtLevel[] = [{ where: null, parent: null, models: models({ review: 'opus' }) }];
    expect(validationView({ validated: null, lastRun: { ...run, passed: false }, now: now({}, levels) })).toEqual({
      validated: null,
      lastRun: { ...run, passed: false },
      differences: [],
      notCovered: [],
      inexactModels: ['review runs on opus, which is not an exact version: it is a Claude Code shorthand, which moves to a newer model as one comes out.'],
    });
  });

  it('gives the validated run, what differs from it, and what it did not cover', () => {
    const view = validationView({ validated: { run, versions: validated({ agentSdk: '0.3.1' }), notCovered: [{ stage: 'fix', reason: 'no pipeline' }] }, lastRun: run, now: now() });
    expect(view).toEqual({ validated: run, lastRun: run, differences: ['The agent SDK is 0.3.330 but was validated with 0.3.1.'], notCovered: [{ stage: 'fix', reason: 'no pipeline' }], inexactModels: [] });
  });
});
