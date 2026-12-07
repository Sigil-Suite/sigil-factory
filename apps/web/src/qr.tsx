// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import qrcode from 'qrcode-generator';

/** Light modules around the code, which scanners need to find its edge. */
const QUIET_ZONE = 4;

/** The dark squares of a QR code for `text`, row by row. */
export function qrMatrix(text: string): boolean[][] {
  // Type 0 picks the smallest code that fits; M tolerates a smudged or dim screen.
  const code = qrcode(0, 'M');
  code.addData(text);
  code.make();
  const size = code.getModuleCount();
  return Array.from({ length: size }, (_, row) => Array.from({ length: size }, (_, column) => code.isDark(row, column)));
}

/** One SVG path that draws every dark square, each one unit wide. */
export function qrPath(matrix: boolean[][]): string {
  return matrix.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x + QUIET_ZONE} ${y + QUIET_ZONE}h1v1h-1z`] : []))).join('');
}

/**
 * A QR code as an inline drawing. It is always black on white, whatever the theme,
 * because phone cameras read that most reliably.
 */
export function QrCode({ text, label, size = 220 }: { text: string; label: string; size?: number }) {
  const matrix = qrMatrix(text);
  const side = matrix.length + QUIET_ZONE * 2;
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${side} ${side}`} width={size} height={size} shapeRendering="crispEdges" style={{ background: '#fff', borderRadius: 8, maxWidth: '100%', height: 'auto' }}>
      <rect width={side} height={side} fill="#fff" />
      <path d={qrPath(matrix)} fill="#000" />
    </svg>
  );
}
