// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { ALL_TIERS_THRESHOLDS, UNIT_THRESHOLDS } from './coverage-thresholds.js';

// Thresholds apply to one kind of coverage run at a time: the unit tier alone, or all tiers
// merged. The run says which with COVERAGE_THRESHOLDS; without it nothing is enforced, so a
// coverage run of the integration tier on its own does not fail for being low.
const thresholds = process.env.COVERAGE_THRESHOLDS === 'unit' ? UNIT_THRESHOLDS : process.env.COVERAGE_THRESHOLDS === 'all' ? ALL_TIERS_THRESHOLDS : undefined;

export default defineConfig({
  resolve: {
    alias: {
      '@sigil-factory/shared': fileURLToPath(new URL('./packages/shared/src/index.ts', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    coverage: {
      provider: 'v8',
      // Every source file counts, whether or not a test loads it.
      include: ['apps/*/src/**/*.{ts,tsx}', 'packages/*/src/**/*.ts'],
      exclude: ['**/*.test.{ts,tsx}', '**/*.contract.ts', '**/*.d.ts', '**/dist/**', 'apps/server/drizzle/**', 'apps/server/src/db/testing.ts', 'apps/server/src/credentials/testing.ts', 'apps/server/src/auth/testing.ts', 'apps/server/src/agent/testing.ts', 'apps/server/src/notify/testing.ts', 'apps/server/src/discovery/testing.ts', 'apps/server/src/orchestrator/fakes.ts', 'apps/server/src/ado/process-shapes.ts', 'apps/web/src/main.tsx', 'apps/web/src/testing.tsx', 'apps/web/src/**/*.testing.tsx',
        // The live checks run only against the real services, by hand. Their runner, their options and the order of
        // the Azure DevOps checks (azure-devops.ts) are unit-tested.
        'apps/server/src/live/main.ts', 'apps/server/src/live/azure-devops/**', 'apps/server/src/live/services.ts',
      ],
      reporter: ['text-summary', 'json-summary', 'cobertura', 'html'],
      reportsDirectory: 'coverage/all',
      ...(thresholds ? { thresholds } : {}),
    },
    // A test's tier is in its file name. See docs/testing.md.
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          // Component tests of the dashboard (*.test.tsx) are unit tests too. Each asks for a browser-like
          // environment with `// @vitest-environment jsdom` on its first line.
          include: ['apps/**/src/**/*.test.{ts,tsx}', 'packages/**/src/**/*.test.ts'],
          exclude: ['**/node_modules/**', '**/*.integration.test.{ts,tsx}', '**/*.e2e.test.{ts,tsx}'],
        },
      },
      {
        extends: true,
        // A test here that runs real git takes about a second alone on Windows, and several times that
        // when the three tiers run side by side, as the pipeline and `npm run test:coverage` run them. The
        // limit is a guard against a hang, so it is set well clear of that. Nothing is retried.
        test: { name: 'integration', include: ['apps/**/src/**/*.integration.test.ts', 'packages/**/src/**/*.integration.test.ts'], testTimeout: 20_000 },
      },
      {
        extends: true,
        // A test here runs the whole factory with real git, several jobs in a row: about three seconds
        // alone for the longest, and over the default five when every tier runs at once. The limit is a
        // guard against a hang, so it is set well clear of that. Nothing is retried.
        test: { name: 'e2e', include: ['apps/**/src/**/*.e2e.test.ts', 'packages/**/src/**/*.e2e.test.ts'], testTimeout: 20_000 },
      },
    ],
  },
});
