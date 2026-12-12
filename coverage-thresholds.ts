// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * The coverage a build must keep, in per cent of lines and of branches; see docs/testing.md.
 *
 * - The unit tier holds every pure module to 95%: the shared package, and each file whose first
 *   line is `// @coverage pure` (scripts/pure-modules.mjs finds them). A new pure module is
 *   declared by that line and nowhere else.
 * - All tiers together hold every folder to a floor: two points under what the folder measured,
 *   rounded down, so that a change which is well tested is not failed by a fraction of a point.
 *   It is not raised as coverage rises; lower one only with the reason in the pull request.
 */
import { markedPureModules, PURE_PACKAGE } from './scripts/pure-modules.mjs';

interface Threshold {
  lines: number;
  branches: number;
}

const PURE: Threshold = { lines: 95, branches: 95 };
const server = (path: string) => `apps/server/src/${path}`;

/** What the unit tier alone must cover: pure logic, each marked module on its own and the shared package as one. */
export const UNIT_THRESHOLDS: Record<string, Threshold> = Object.fromEntries([...markedPureModules(), PURE_PACKAGE].map((glob) => [glob, PURE]));

/** What all tiers together must cover, folder by folder. */
export const ALL_TIERS_THRESHOLDS: Record<string, Partial<Threshold>> = {
  [server('ado/**')]: { lines: 96, branches: 88 },
  [server('agent/**')]: { lines: 93, branches: 83 },
  [server('api/**')]: { lines: 88 },
  [server('audit/**')]: { lines: 96, branches: 95 },
  [server('auth/**')]: { lines: 97, branches: 91 },
  [server('credentials/**')]: { lines: 97, branches: 97 },
  [server('db/**')]: { lines: 95, branches: 93 },
  // New with the discovery tools (story 897): the decisions, the gateway and the tools, two points under what it first measured.
  [server('discovery/**')]: { lines: 96, branches: 88 },
  // New with the drain before a stop: its decisions, the admin command's wait and the audited changes, two points under what it first measured.
  [server('drain/**')]: { lines: 96, branches: 92 },
  // New with Jobs at once: the machine's reading and the measuring of jobs, two points under what it first measured.
  [server('host/**')]: { lines: 97, branches: 90 },
  [server('live/**')]: { lines: 98, branches: 96 },
  [server('notify/**')]: { lines: 95, branches: 87 },
  [server('orchestrator/**')]: { lines: 94, branches: 91 },
  // New with a repo's plugins (story 848): the decisions and the fetcher, two points under what it first measured.
  [server('plugins/**')]: { lines: 94, branches: 90 },
  [server('records/**')]: { lines: 98, branches: 96 },
  [server('reference/**')]: { lines: 94, branches: 90 },
  [server('retention/**')]: { lines: 96, branches: 94 },
  [server('stages/**')]: { lines: 97, branches: 96 },
  [server('warm-up/**')]: { lines: 98, branches: 95 },
  [server('workspace/**')]: { lines: 93, branches: 92 },
  // The server's top-level files: start-up, the admin command, configuration.
  [server('*.ts')]: { lines: 81, branches: 80 },
  // The dashboard. Only the unit tier measures it: the browser tests run in another process.
  'apps/web/src/**': { lines: 93, branches: 91 },
  [PURE_PACKAGE]: { lines: 97, branches: 97 },
};
