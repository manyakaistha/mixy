/**
 * Limits probe — conditions OUTSIDE the guaranteed envelope, to report where detection degrades.
 * Not part of `npm test` (skipped unless SCAN_PROBE=1):
 *   SCAN_PROBE=1 npx vitest run src/lib/scan/scan.probe.test.ts --reporter=verbose
 * Each condition modifies the seeded envelope variants (testing/envelope.ts) and reports pass counts.
 */
import { describe, it } from 'vitest';
import { DEFAULT_SHEET } from '../../core/defaults';
import { planSheets } from '../../core/layout';
import type { SheetCodePayload, SheetDetection } from '../../core/types';
import { detectSheetImpl } from './detect';
import { applyH } from './homography';
import { toGray } from './image';
import { readSheetCode } from './qr';
import { trueHomography } from './testing/envelope';
import { damageScan, mulberry32, renderSheet } from './testing/render';
import { warpCellsImpl } from './warp';
import { runVariant, summarize, variantSpec, type VariantSpec } from './testing/envelope';

const PER = Number(process.env.SCAN_PROBE_N ?? 8);

const CONDITIONS: { name: string; mod: (s: VariantSpec, i: number) => VariantSpec }[] = [
  { name: '100 dpi', mod: (s) => ({ ...s, dpi: 100, damage: { ...s.damage, blurSigma: Math.min(s.damage.blurSigma, 0.8) } }) },
  { name: '75 dpi', mod: (s) => ({ ...s, dpi: 75, damage: { ...s.damage, blurSigma: Math.min(s.damage.blurSigma, 0.6) } }) },
  { name: 'blur σ 2 px @150dpi', mod: (s) => ({ ...s, dpi: 150, damage: { ...s.damage, blurSigma: 2 } }) },
  { name: 'perspective 7%', mod: (s) => ({ ...s, damage: { ...s.damage, perspective: 0.07 } }) },
  { name: 'perspective 10%', mod: (s) => ({ ...s, damage: { ...s.damage, perspective: 0.1 } }) },
  { name: 'any rotation (i·47°)', mod: (s, i) => ({ ...s, damage: { ...s.damage, rotationDeg: (i * 47) % 360 } }) },
  { name: 'contrast 0.45', mod: (s) => ({ ...s, damage: { ...s.damage, contrast: 0.45 } }) },
  { name: 'uneven light 45%', mod: (s, i) => ({ ...s, damage: { ...s.damage, shading: 0.45, shadingAngle: i } }) },
  { name: 'noise σ 15', mod: (s) => ({ ...s, damage: { ...s.damage, noiseSigma: 15 } }) },
  { name: 'scale 0.6 (page small in frame) @150dpi', mod: (s) => ({ ...s, dpi: 150, damage: { ...s.damage, scale: 0.6, blurSigma: Math.min(s.damage.blurSigma, 0.6) } }) },
  { name: 'blur σ 1.6 px @150dpi', mod: (s) => ({ ...s, dpi: 150, damage: { ...s.damage, blurSigma: 1.6 } }) },
];

describe.skipIf(!process.env.SCAN_PROBE)('limits probe', () => {
  for (const c of CONDITIONS) {
    it(c.name, () => {
      const results = Array.from({ length: PER }, (_, i) => runVariant(c.mod(variantSpec(i), i)));
      console.log(`PROBE ${c.name}\n${summarize(results)}`);
    }, 600_000);
  }
});

describe.skipIf(!process.env.SCAN_PROBE)('timing (Node, single thread)', () => {
  const plan = planSheets(DEFAULT_SHEET, 48, 16 / 9);
  const med = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1];
  const fmt = (a: number[]) => `median ${med(a).toFixed(0)} ms (min ${Math.min(...a).toFixed(0)}, max ${Math.max(...a).toFixed(0)}, n=${a.length})`;
  it('A4 2×4 at 200 dpi: detectSheet + warpCells; unreadable-code page', () => {
    const det: number[] = [];
    const warp: number[] = [];
    const noCode: number[] = [];
    for (let i = 0; i < 10; i++) {
      const payload: SheetCodePayload = { projectId: 'TIMING', sheetIndex: i, firstFrameIndex: i * 8, geometry: plan.geometry };
      const sheet = renderSheet({ payload, dpi: 200, salt: i, adversarial: i % 2 === 1 });
      const scan = damageScan(sheet.image, { rotationDeg: (i % 4) * 90 + 2, scale: 1, perspective: 0.01, blurSigma: 0.6, noiseSigma: 3, brightness: 0, contrast: 1 }, mulberry32(i));
      let t = performance.now();
      const d = detectSheetImpl(scan.image) as SheetDetection & { payload: SheetCodePayload };
      det.push(performance.now() - t);
      if (!d?.payload) throw new Error('no payload');
      t = performance.now();
      warpCellsImpl(scan.image, d);
      warp.push(performance.now() - t);
      // Same page with the code scribbled out → the slow (all fallbacks fail) path.
      const { code } = plan.layout;
      const k = sheet.pxPerMm;
      for (let y = Math.floor(code.y * k); y < (code.y + code.height) * k; y++)
        for (let x = Math.floor(code.x * k); x < (code.x + code.width) * k; x++) {
          const o = (y * sheet.image.width + x) * 4;
          sheet.image.data[o] = sheet.image.data[o + 1] = sheet.image.data[o + 2] = (x >> 2) % 2 ? 20 : 240;
        }
      const scan2 = damageScan(sheet.image, { rotationDeg: (i % 4) * 90 + 2, scale: 1, perspective: 0.01, blurSigma: 0.6, noiseSigma: 3, brightness: 0, contrast: 1 }, mulberry32(i));
      t = performance.now();
      detectSheetImpl(scan2.image);
      noCode.push(performance.now() - t);
    }
    console.log(`TIMING A4 2×4 200 dpi (scan ≈ 1.9k×2.7k px):\n  detectSheet ${fmt(det)}\n  warpCells (8 cells at scan resolution) ${fmt(warp)}\n  detectSheet, code unreadable ${fmt(noCode)}`);
  }, 600_000);

  it('QR decode vs blur (true homography, 150 dpi, quiet zone 0/2/4)', () => {
    for (const q of [4, 2, 0]) {
      const row: string[] = [];
      for (const blur of [1.0, 1.4, 1.8, 2.2]) {
        let ok = 0;
        for (let s = 0; s < 4; s++) {
          const payload: SheetCodePayload = { projectId: 'QRBLUR', sheetIndex: 3, firstFrameIndex: 24, geometry: plan.geometry };
          const sheet = renderSheet({ payload, dpi: 150, quietModules: q, salt: s, art: false });
          const scan = damageScan(sheet.image, { rotationDeg: 3 + s * 90, scale: 1, perspective: 0.01, blurSigma: blur, noiseSigma: 3, brightness: 0, contrast: 1 }, mulberry32(s));
          const H = trueHomography(sheet.pxPerMm, scan.pageToImage);
          if (readSheetCode(toGray(scan.image), (x, y) => applyH(H, x, y), { x: 13, y: plan.geometry.pageHeightMm - 13 })) ok++;
        }
        row.push(`σ${blur}px ${ok}/4`);
      }
      console.log(`QRBLUR q=${q}: ${row.join('  ')}`);
    }
  }, 600_000);
});
