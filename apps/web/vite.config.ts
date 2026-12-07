// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { paletteCss } from './src/colours.js';

/** The stylesheet of the colour variables, which `main.tsx` imports: made from the palette in `src/colours.ts`, so the colours are written once. */
const PALETTE = 'virtual:palette.css';

function palette(): Plugin {
  return {
    name: 'sigil-factory-palette',
    resolveId: (id) => (id === PALETTE ? `\0${PALETTE}` : null),
    load: (id) => (id === `\0${PALETTE}` ? paletteCss() : null),
  };
}

export default defineConfig({
  plugins: [react(), palette()],
  resolve: {
    alias: {
      // The shared package is used from source, so the dashboard builds without building it first.
      '@sigil-factory/shared': fileURLToPath(new URL('../../packages/shared/src/index.ts', import.meta.url)),
    },
  },
  build: {
    // The owner raised the budget from Vite's 500 kB to 750 kB on 27 November 2026, so that the
    // dashboard's normal growth does not trip the warning. The main bundle was 481 kB then, with
    // the QR code library split out (see qr-lazy.tsx). A bundle past this budget still warns.
    chunkSizeWarningLimit: 750,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8787',
      '/healthz': 'http://127.0.0.1:8787',
    },
  },
});
