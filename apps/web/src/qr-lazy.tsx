// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { lazy, Suspense } from 'react';

/**
 * The QR code drawing, fetched only when a screen shows one: the QR code library is needed
 * only on the first-run setup and when an administrator creates an account, so it is kept out
 * of the bundle every screen loads.
 */
const Drawing = lazy(() => import('./qr.js').then((module) => ({ default: module.QrCode })));

/** A QR code as an inline drawing, as `qr.tsx` draws it, with a line in its place while it loads. */
export function QrCode(props: { text: string; label: string; size?: number }) {
  return (
    <Suspense fallback={<p className="muted">Drawing the QR code.</p>}>
      <Drawing {...props} />
    </Suspense>
  );
}
