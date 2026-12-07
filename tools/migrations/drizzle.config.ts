// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from 'drizzle-kit';

// The schema and the migrations belong to the server. This package holds only the tool
// that writes them, so that an install which builds and runs the factory can leave it out.
export default defineConfig({
  dialect: 'sqlite',
  schema: '../../apps/server/src/db/schema.ts',
  out: '../../apps/server/drizzle',
});
