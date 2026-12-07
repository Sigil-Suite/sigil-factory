// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import qrcode from 'qrcode-generator';

const QUIET_ZONE = 2;

/**
 * A QR code for `text` drawn with block characters, for a terminal. Each line of text
 * carries two rows of the code. Light squares are drawn as blocks and dark squares left
 * empty, which reads as dark-on-light on the usual dark terminal background.
 */
export function terminalQr(text: string): string[] {
  const code = qrcode(0, 'M');
  code.addData(text);
  code.make();
  const size = code.getModuleCount();
  const side = size + QUIET_ZONE * 2;
  const light = (row: number, column: number) => {
    const r = row - QUIET_ZONE;
    const c = column - QUIET_ZONE;
    return r < 0 || c < 0 || r >= size || c >= size || !code.isDark(r, c);
  };
  const lines: string[] = [];
  for (let row = 0; row < side; row += 2) {
    let line = '';
    for (let column = 0; column < side; column += 1) {
      const top = light(row, column);
      const bottom = row + 1 >= side || light(row + 1, column);
      line += top && bottom ? '█' : top ? '▀' : bottom ? '▄' : ' ';
    }
    lines.push(line);
  }
  return lines;
}
