// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
// Runs Vitest for several test tiers at once, each in a process of its own. Their output
// would mix if it were passed straight through, so each tier's is held and printed whole,
// under a heading, once that tier has finished. Says which tiers failed.
//
//   import { runTiers } from './tiers.mjs';
//   const failed = await runTiers([{ tier: 'unit', args: [...], env: {...} }, ...]);
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';

export const TIER_NAMES = { unit: 'Unit tests', integration: 'Integration tests', e2e: 'End-to-end tests' };

/** In an Azure Pipelines build, a line that puts an error on the build's summary page. */
const inPipeline = Boolean(process.env.TF_BUILD);

/**
 * Runs `node node_modules/vitest/vitest.mjs <args>` for each tier, all at once, and prints
 * each tier's output whole when it ends. Resolves to the tiers that failed, in the order given.
 */
export async function runTiers(runs) {
  const startedAt = Date.now();
  const results = await Promise.all(
    runs.map(
      ({ tier, args, env }) =>
        new Promise((resolve) => {
          const chunks = [];
          const child = spawn(process.execPath, ['node_modules/vitest/vitest.mjs', ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
          child.stdout.on('data', (chunk) => chunks.push(chunk));
          child.stderr.on('data', (chunk) => chunks.push(chunk));
          let finished = false;
          const finish = (code, problem) => {
            // A process that could not start reports an error and may close as well.
            if (finished) {
              return;
            }
            finished = true;
            const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
            const outcome = code === 0 ? 'passed' : `FAILED (${problem ?? `exit code ${code}`})`;
            process.stdout.write(`\n=== ${TIER_NAMES[tier] ?? tier}: ${outcome}, ${seconds} s after the start ===\n`);
            process.stdout.write(Buffer.concat(chunks));
            if (code !== 0 && inPipeline) {
              process.stdout.write(`\n##vso[task.logissue type=error]${TIER_NAMES[tier] ?? tier} failed. Its output is in this step's log, under "=== ${TIER_NAMES[tier] ?? tier}".\n`);
            }
            resolve({ tier, code });
          };
          child.on('error', (error) => finish(1, error.message));
          child.on('close', (code, signal) => finish(code ?? 1, signal ? `stopped by ${signal}` : undefined));
        }),
    ),
  );
  const failed = results.filter((result) => result.code !== 0).map((result) => result.tier);
  process.stdout.write(`\n${failed.length === 0 ? `All ${runs.length} tiers passed.` : `Failed: ${failed.map((tier) => TIER_NAMES[tier] ?? tier).join(', ')}.`}\n`);
  return failed;
}
