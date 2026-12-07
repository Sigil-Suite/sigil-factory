// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { FeatureRunRow } from '../db/schema.js';
import type { FeaturePhase, FeatureRunChild } from './feature-runs.js';
import type { WorkItemSnapshot } from './ports.js';

/**
 * Where the phases of a Feature run are plugged in. Intake accepts a phase tag on a Feature
 * (`feature-run-intake.ts`): the run is on record, the Feature is claimed for the phase and
 * its State and owners are set. Then the phase's handler takes over. A phase with no handler
 * is not built yet, and its tag is answered with a comment that says so.
 */

/** What a phase's handler is given when its tag was accepted. */
export interface FeaturePhaseStart {
  /** The run as it is on record: in this phase, running, with the children as just read. */
  run: FeatureRunRow;
  /** The Feature as the claim left it: its trigger gone, the phase's running tag on it. Its State or owner may have been set since, which made later revisions. */
  feature: WorkItemSnapshot;
  phase: FeaturePhase;
  /** The Feature's child stories and bugs, by ID (`run.children`). */
  children: FeatureRunChild[];
  /** Who asked for the phase, as a job records who started it. */
  startedBy: string;
  /** The tag that asked for it, as written on the Feature. */
  triggerTag: string;
  /** Whether the Feature carries `factory:auto`. */
  auto: boolean;
}

/**
 * Starts a phase: queues its first jobs, or does whatever the phase begins with. It leaves the
 * run running; whatever ends the phase moves the run and the Feature's tags on (`featureTags`).
 * A handler that throws stops the run: intake marks it stopped, tags the Feature
 * `factory:failed` and says why on it.
 */
export type FeaturePhaseHandler = (start: FeaturePhaseStart) => Promise<void>;

/** The phases that are built, each with its handler. */
export type FeaturePhaseHandlers = Partial<Record<FeaturePhase, FeaturePhaseHandler>>;

/**
 * The handlers of the running factory, each given what it needs from `factory.ts`. Refine
 * (`FeatureRefiner`), plan (`FeaturePlanner`), implement (`FeatureImplementer`), and review, address, fix and release
 * notes on the Feature's pull request (`FeatureReviewer`) are built; every other phase tag on a Feature
 * is answered with `phaseNotAvailableComment`. The story that builds a phase adds its handler
 * here, and that answer goes for its phase (implement too, when a test leaves it out). A phase with jobs is also routed their ends
 * (`FeatureRunJobRouter` in `feature-run-jobs.ts`).
 */
export function featurePhaseHandlers(built: { refine: FeaturePhaseHandler; plan: FeaturePhaseHandler; implement?: FeaturePhaseHandler; pullRequest?: FeaturePhaseHandler }): FeaturePhaseHandlers {
  return {
    refine: built.refine,
    plan: built.plan,
    ...(built.implement ? { implement: built.implement } : {}),
    // Review, address, fix and release notes work on the Feature's pull request into the default branch (`FeatureReviewer`).
    ...(built.pullRequest ? { review: built.pullRequest, address: built.pullRequest, fix: built.pullRequest, 'release-notes': built.pullRequest } : {}),
  };
}
