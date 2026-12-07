// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// The colour variables, made from the palette in colours.ts by the plugin in vite.config.ts.
import 'virtual:palette.css';
import { App } from './App.js';

const root = document.getElementById('root');
if (!root) {
  throw new Error('Root element not found');
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
