/**
 * Sheet-code QR matrix (DOM-free).
 */
import qrcode from 'qrcode-generator';

/**
 * QR module matrix for a sheet code: `matrix[row][col]`, true = dark.
 * Modules only — NO quiet zone is included; callers add their own (the PDF writer uses
 * 2 modules inside `layout.code`, and the page margin adds more white outside it).
 * Type number auto (a 32-char MX1 code → version 2, 25×25), error correction M,
 * alphanumeric mode (so the input must be [0-9A-Z $%*+\-./:]).
 */
export function sheetCodeMatrix(code: string): boolean[][] {
  const qr = qrcode(0, 'M');
  qr.addData(code, 'Alphanumeric');
  qr.make();
  const n = qr.getModuleCount();
  const m: boolean[][] = [];
  for (let r = 0; r < n; r++) {
    const row: boolean[] = new Array(n);
    for (let c = 0; c < n; c++) row[c] = qr.isDark(r, c);
    m.push(row);
  }
  return m;
}

/**
 * The dark modules as one SVG path (unit = 1 module, y down), horizontal runs merged.
 * Filled in a single operation so abutting modules never show anti-aliasing seams.
 */
export function matrixToSvgPath(m: boolean[][]): string {
  const parts: string[] = [];
  for (let r = 0; r < m.length; r++) {
    const row = m[r];
    let c = 0;
    while (c < row.length) {
      if (!row[c]) {
        c++;
        continue;
      }
      const c0 = c;
      while (c < row.length && row[c]) c++;
      parts.push(`M${c0} ${r}H${c}V${r + 1}H${c0}Z`);
    }
  }
  return parts.join('');
}
