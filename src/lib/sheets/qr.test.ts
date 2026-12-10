import jsQR from 'jsqr';
import { describe, expect, it } from 'vitest';
import { encodeSheetCode } from '../../core/sheetCode';
import { DEFAULT_SHEET } from '../../core/defaults';
import { planSheets } from '../../core/layout';
import { sheetCodeMatrix } from './index';
import { matrixToSvgPath } from './qr';

/** Rasterise a module matrix to RGBA with a 4-module quiet zone. */
function rasterise(m: boolean[][], px = 4, quiet = 4) {
  const n = m.length;
  const size = (n + 2 * quiet) * px;
  const data = new Uint8ClampedArray(size * size * 4).fill(255);
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) {
      if (!m[r][c]) continue;
      for (let y = 0; y < px; y++)
        for (let x = 0; x < px; x++) {
          const o = (((quiet + r) * px + y) * size + (quiet + c) * px + x) * 4;
          data[o] = data[o + 1] = data[o + 2] = 0;
        }
    }
  return { data, width: size, height: size };
}

describe('sheetCodeMatrix', () => {
  const plan = planSheets(DEFAULT_SHEET, 48, 16 / 9);
  const codes = [
    encodeSheetCode({ projectId: 'E2ETST', sheetIndex: 0, firstFrameIndex: 0, geometry: plan.geometry }),
    encodeSheetCode({ projectId: 'ZZ9Z99', sheetIndex: 1295, firstFrameIndex: 46655, geometry: plan.geometry }),
  ];

  it.each(codes)('is a square version-2 matrix that jsQR decodes back to %s', (code) => {
    const m = sheetCodeMatrix(code);
    expect(m.length).toBe(25); // 32 alphanumeric chars at EC level M → version 2
    for (const row of m) expect(row.length).toBe(25);
    // Finder pattern at the top-left: row 0 is 7 dark modules, then a light separator.
    expect(m[0].slice(0, 8)).toEqual([true, true, true, true, true, true, true, false]);
    const img = rasterise(m);
    const res = jsQR(img.data, img.width, img.height);
    expect(res?.data).toBe(code);
  });

  it('svg path covers exactly the dark modules', () => {
    const m = sheetCodeMatrix(codes[0]);
    const dark = m.flat().filter(Boolean).length;
    let covered = 0;
    for (const x of matrixToSvgPath(m).matchAll(/M(\d+) (\d+)H(\d+)/g)) covered += +x[3] - +x[1];
    expect(covered).toBe(dark);
  });
});
