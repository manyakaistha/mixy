/**
 * Scan module acceptance in Node (DOM-free).
 *
 * The 48-variant randomized envelope lives in scan.envelope.{0..3}.test.ts (split so vitest runs
 * the quarters in parallel); see testing/envelope.ts for the generator. Envelope:
 *   paper A4 / Letter · grid 2×4 (16:9, portrait) / 3×3 (16:9, 4:3 or 1:1, either orientation)
 *   150 / 300 dpi · rotation k·90° ± 6° · scale 0.9–1.1 · perspective corner jitter 0–4% of the page
 *   blur σ 0–1.2 px @150 dpi (0–2.4 px @300) · noise σ 0–6 · brightness −20…+15 · contrast 0.75–1.1
 *   QR quiet zone 2 or 4 modules · adversarial artwork (fake finders, solid squares, strokes over
 *   borders) in about half.
 *
 * NCC thresholds: NCC is invariant to the global gain/offset the damage applies, so a correctly
 * aligned crop of the same artwork scores close to 1 (blur and noise cost a few %). Crops from a
 * different slot share only the paper and border statistics and score near 0. We require
 * NCC(correct) ≥ 0.85 and NCC(correct) − max NCC(other slot) ≥ 0.25. A 1 mm misregistration on
 * 15 mm blocks already drops NCC to about 0.85, so the first threshold also catches gross
 * misalignment; fine alignment is measured directly as cell-corner reprojection error.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_SHEET } from '../../core/defaults';
import { planSheets } from '../../core/layout';
import type { SheetCodePayload, SheetDetection } from '../../core/types';
import { detectionFromCornersImpl, detectSheetImpl } from './detect';
import { applyH, invertH, scaleH, solveHomography } from './homography';
import { ncc, trueHomography } from './testing/envelope';
import { blankImage, damageScan, mulberry32, renderSheet } from './testing/render';
import { warpCellsImpl } from './warp';


describe('homography', () => {
  it('maps 4 points exactly and inverts', () => {
    const src = [
      { x: 13, y: 13 },
      { x: 197, y: 13 },
      { x: 13, y: 284 },
      { x: 197, y: 284 },
    ];
    const dst = [
      { x: 101.5, y: 87.2 },
      { x: 1520.3, y: 140.9 },
      { x: 60.1, y: 2201.7 },
      { x: 1490.2, y: 2299.4 },
    ];
    const h = solveHomography(src, dst);
    for (let i = 0; i < 4; i++) {
      const p = applyH(h, src[i].x, src[i].y);
      expect(p.x).toBeCloseTo(dst[i].x, 6);
      expect(p.y).toBeCloseTo(dst[i].y, 6);
      const q = applyH(invertH(h), dst[i].x, dst[i].y);
      expect(q.x).toBeCloseTo(src[i].x, 6);
    }
  });
});

describe('detectSheet edge cases', () => {
  const plan = planSheets(DEFAULT_SHEET, 48, 16 / 9);
  const payload: SheetCodePayload = { projectId: 'EDGE01', sheetIndex: 2, firstFrameIndex: 16, geometry: plan.geometry };

  it('returns null on a blank page', () => {
    expect(detectSheetImpl(blankImage(800, 1100, [240, 240, 235]))).toBeNull();
  });

  it('reports corners but no payload when the code is destroyed, and the manual payload path crops correctly', () => {
    const sheet = renderSheet({ payload, dpi: 150, salt: 7 });
    // Scribble over the code square.
    const k = sheet.pxPerMm;
    const { code } = plan.layout;
    for (let y = Math.floor(code.y * k); y < (code.y + code.height) * k; y++)
      for (let x = Math.floor(code.x * k); x < (code.x + code.width) * k; x++) {
        const o = (y * sheet.image.width + x) * 4;
        const v = (x >> 2) % 2 ? 20 : 240;
        sheet.image.data[o] = sheet.image.data[o + 1] = sheet.image.data[o + 2] = v;
      }
    const scan = damageScan(sheet.image, { rotationDeg: 92, scale: 1, perspective: 0.01, blurSigma: 0.5, noiseSigma: 2, brightness: 0, contrast: 1 }, mulberry32(5));
    const det = detectSheetImpl(scan.image);
    expect(det).not.toBeNull();
    expect(det!.payload).toBeNull();
    const Htrue = trueHomography(k, scan.pageToImage);
    const t = applyH(Htrue, 13, 13);
    expect(Math.hypot(t.x - det!.corners.tl.x, t.y - det!.corners.tl.y) / k).toBeLessThan(1);
    const manual = detectionFromCornersImpl(det!.corners, payload);
    const W = plan.geometry.pageWidthMm;
    const H = plan.geometry.pageHeightMm;
    for (const [x, y] of [
      [W / 2, H / 2],
      [20, H - 30],
    ]) {
      const a = applyH(manual.homography, x, y);
      const b = applyH(Htrue, x, y);
      expect(Math.hypot(a.x - b.x, a.y - b.y) / k).toBeLessThan(0.5);
    }
  });

  it('warps the expected content for a clean, unrotated sheet', () => {
    const sheet = renderSheet({ payload, dpi: 150, salt: 3 });
    const det = detectSheetImpl(sheet.image) as SheetDetection & { payload: SheetCodePayload };
    expect(det?.payload).toEqual(payload);
    const cells = warpCellsImpl(sheet.image, det, { pxPerMm: 4 });
    const ref = warpCellsImpl(sheet.image, { ...det, homography: scaleH(sheet.pxPerMm) }, { pxPerMm: 4 });
    expect(cells.length).toBe(8);
    const g = (im: { data: Uint8ClampedArray }) => Float64Array.from({ length: im.data.length / 4 }, (_, i) => im.data[i * 4 + 1]);
    for (let i = 0; i < 8; i++) expect(ncc(g(cells[i].image), g(ref[i].image))).toBeGreaterThan(0.97);
  });
});

/**
 * Mirrors the integrator's roundtrip damage (e2e/harness/roundtrip.ts): A4 2×4 at 200 dpi drawn on
 * a fixed bed 1.15× the sheet, so the 88°/0.85 case clips TR and BL finders' outer rings. JPEG is
 * not available in Node; the Playwright spec repeats these with JPEG.
 */
describe('roundtrip-like damage (fixed bed, clipping)', () => {
  const plan = planSheets(DEFAULT_SHEET, 48, 16 / 9);
  const cases = [
    { name: 'straight', rotateDeg: 0, scale: 1, blurPx: 0 },
    { name: 'upside-down + skew', rotateDeg: 183, scale: 0.92, blurPx: 0.6 },
    { name: 'sideways, fit-to-page shrink (clipped)', rotateDeg: 88, scale: 0.85, blurPx: 1 },
  ];
  for (const c of cases) {
    it(c.name, () => {
      const payload: SheetCodePayload = { projectId: 'E2ETST', sheetIndex: 5, firstFrameIndex: 40, geometry: plan.geometry };
      const sheet = renderSheet({ payload, dpi: 200, salt: 11 });
      const bed = { width: Math.round(sheet.image.width * 1.15), height: Math.round(sheet.image.height * 1.15) };
      const scan = damageScan(
        sheet.image,
        { rotationDeg: c.rotateDeg, scale: c.scale, perspective: 0, bedSize: bed, bedColour: [239, 236, 228], blurSigma: c.blurPx, noiseSigma: 2, brightness: 0, contrast: 1 },
        mulberry32(9),
      );
      const det = detectSheetImpl(scan.image);
      expect(det?.payload).toEqual(payload);
      const Htrue = trueHomography(sheet.pxPerMm, scan.pageToImage);
      const pxmm = sheet.pxPerMm * c.scale;
      for (const cell of plan.layout.cells) {
        const a = applyH(det!.homography, cell.x + cell.width / 2, cell.y + cell.height / 2);
        const b = applyH(Htrue, cell.x + cell.width / 2, cell.y + cell.height / 2);
        expect(Math.hypot(a.x - b.x, a.y - b.y) / pxmm).toBeLessThan(0.5);
      }
    });
  }
});
