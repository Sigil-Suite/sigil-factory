// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
// Runs the tests with coverage and writes one report per tier, plus one for all tiers
// together, under coverage/. Then prints coverage by folder: one table, a column per tier.
//
//   node scripts/coverage.mjs                     every tier at once, then the merged report in coverage/all
//   node scripts/coverage.mjs unit                the unit tier only, in coverage/unit
//   node scripts/coverage.mjs --junit <folder>    as the pipeline runs it: also a JUnit file per tier in <folder>
//
// The tiers run side by side, each in its own Vitest process, and each one's output is
// printed whole when it ends (scripts/tiers.mjs). The unit tier is held to the unit
// thresholds in coverage-thresholds.ts (the pure modules), and the merged report to the
// all-tiers ones (every folder). Exits non-zero, naming the tier, when a tier fails; the
// merged report is then not made.
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { coverageByFolder, formatTable, TIER_REPORTS, tierReports } from './coverage-by-folder.mjs';
import { runTiers, TIER_NAMES } from './tiers.mjs';

const TIERS = ['unit', 'integration', 'e2e'];
const args = process.argv.slice(2);
const junitAt = args.indexOf('--junit');
const junit = junitAt >= 0 ? args[junitAt + 1] : undefined;
const rest = junitAt >= 0 ? args.filter((_, index) => index !== junitAt && index !== junitAt + 1) : args;
const only = rest[0];
if ((junitAt >= 0 && !junit) || rest.length > 1 || (only && !TIERS.includes(only))) {
  console.error(`Usage: node scripts/coverage.mjs [${TIERS.join('|')}] [--junit <folder>]`);
  process.exit(2);
}

/** The environment that says which set in coverage-thresholds.ts a run is held to, if any. */
const held = (thresholds) => (thresholds ? { COVERAGE_THRESHOLDS: thresholds } : {});

rmSync('coverage', { recursive: true, force: true });
const tiers = only ? [only] : TIERS;
const failed = await runTiers(
  tiers.map((tier) => ({
    tier,
    args: [
      'run',
      '--project',
      tier,
      '--coverage',
      `--coverage.reportsDirectory=coverage/${tier}`,
      ...(junit ? ['--reporter=default', '--reporter=junit', `--outputFile.junit=${path.join(junit, `${tier}.xml`)}`] : ['--reporter=dot']),
      '--reporter=blob',
      `--outputFile.blob=coverage/blobs/${tier}.json`,
    ],
    env: held(tier === 'unit' ? 'unit' : undefined),
  })),
);
if (failed.length > 0) {
  console.error(`\n${failed.map((tier) => TIER_NAMES[tier]).join(', ')} failed${only ? '' : ', so coverage of all tiers together was not measured'}.`);
  process.exit(1);
}

if (!only) {
  // The three tiers' coverage merged into one report, without running the tests again.
  console.log('\n=== Coverage of all tiers together ===');
  const merged = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', '--merge-reports=coverage/blobs', '--coverage', '--coverage.reportsDirectory=coverage/all', '--reporter=dot'], {
    stdio: 'inherit',
    env: { ...process.env, ...held('all') },
  });
  if (merged.status !== 0) {
    if (process.env.TF_BUILD) {
      console.log('##vso[task.logissue type=error]Coverage of all tiers together is below a threshold in coverage-thresholds.ts; the folder and the figure are in this step\'s log.');
    }
    process.exit(merged.status ?? 1);
  }
}

console.log('\nCovered by folder, lines / branches in per cent');
console.log(formatTable(only ? [{ name: TIER_REPORTS.find(([folder]) => folder === only)[1], rows: coverageByFolder(`coverage/${only}/coverage-summary.json`) }] : tierReports()));
console.log(`\nOpen coverage/<tier>/index.html for the full report.${only ? '' : ' To put these figures in docs/testing.md, run npm run coverage:docs.'}`);
