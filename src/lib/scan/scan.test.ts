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
import type { MarkerCorner, RgbaImage, SheetCodePayload, SheetDetection } from '../../core/types';
import { detectionFromCornersImpl, detectSheetImpl } from './detect';
import { applyH, invertH, scaleH, solveHomography } from './homography';
import { ncc, trueHomography } from './testing/envelope';
import { blankImage, cellArt, damageScan, mulberry32, renderSheet } from './testing/render';
import { warpCellsImpl } from './warp';
import { AUTO_CROP_MIN_CONFIDENCE } from './core';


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
  for (const c of cases)
   for (const q of [0, 2, 4]) {
    it(`${c.name} (QR quiet zone ${q} modules)`, () => {
      const payload: SheetCodePayload = { projectId: 'E2ETST', sheetIndex: 5, firstFrameIndex: 40, geometry: plan.geometry };
      const sheet = renderSheet({ payload, dpi: 200, salt: 11, quietModules: q });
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

/** Paint an opaque, irregular dark blot over a marker (an artist painting over it). */
function blot(img: RgbaImage, pxPerMm: number, cx: number, cy: number, rMm: number) {
  const r = rMm * pxPerMm;
  for (let y = Math.floor(cy * pxPerMm - r * 1.3); y < cy * pxPerMm + r * 1.3; y++)
    for (let x = Math.floor(cx * pxPerMm - r * 1.3); x < cx * pxPerMm + r * 1.3; x++) {
      if (x < 0 || y < 0 || x >= img.width || y >= img.height) continue;
      const a = Math.atan2(y - cy * pxPerMm, x - cx * pxPerMm);
      if (Math.hypot(x - cx * pxPerMm, y - cy * pxPerMm) > r * (1 + 0.2 * Math.sin(5 * a))) continue;
      const o = (y * img.width + x) * 4;
      img.data[o] = 45;
      img.data[o + 1] = 30;
      img.data[o + 2] = 70;
    }
}

/**
 * One marker painted over. TL/TR/BR hidden → recovered from the other three + the decoded geometry
 * (affine for the hidden one, so exact for flatbed scans; this is why perspective is 0 here).
 * BL anchors the code, so BL hidden → no payload (never a wrong one).
 */
describe('occluded markers (flatbed, perspective 0)', () => {
  const plan = planSheets(DEFAULT_SHEET, 48, 16 / 9);
  const { pageWidthMm: W, pageHeightMm: H } = plan.geometry;
  const pos: Record<MarkerCorner, [number, number]> = { tl: [13, 13], tr: [W - 13, 13], bl: [13, H - 13], br: [W - 13, H - 13] };
  for (const hidden of ['tl', 'tr', 'br', 'bl'] as const)
    for (const adversarial of [false, true]) {
      it(`${hidden} hidden${adversarial ? ' + adversarial art' : ''}`, () => {
        const payload: SheetCodePayload = { projectId: 'OCCL01', sheetIndex: 6, firstFrameIndex: 48, geometry: plan.geometry };
        // salt 21: adversarial art whose strokes stay off the other three markers (some salts paint
        // over a second marker, which is unrecoverable and reported with confidence < 0.4).
        const sheet = renderSheet({ payload, dpi: 150, adversarial, salt: adversarial ? 21 : 5 });
        blot(sheet.image, sheet.pxPerMm, pos[hidden][0], pos[hidden][1], 7);
        const scan = damageScan(sheet.image, { rotationDeg: 93, scale: 1, perspective: 0, blurSigma: 0.6, noiseSigma: 3, brightness: 0, contrast: 1 }, mulberry32(4));
        const det = detectSheetImpl(scan.image);
        if (hidden === 'bl') {
          expect(det?.payload ?? null).toBeNull();
          return;
        }
        expect(det?.payload).toEqual(payload);
        const Htrue = trueHomography(sheet.pxPerMm, scan.pageToImage);
        for (const cell of plan.layout.cells)
          for (const [x, y] of [
            [cell.x, cell.y],
            [cell.x + cell.width, cell.y + cell.height],
          ]) {
            const a = applyH(det!.homography, x, y);
            const b = applyH(Htrue, x, y);
            expect(Math.hypot(a.x - b.x, a.y - b.y) / sheet.pxPerMm).toBeLessThan(0.5);
          }
        expect(det!.confidence).toBeLessThan(0.8); // 3 of 4 markers → flagged for review
      });
    }
});

describe('warp content vs the artwork function', () => {
  it('cell centre colours match cellArt(slot) directly (not via warpRect)', () => {
    const plan = planSheets(DEFAULT_SHEET, 48, 16 / 9);
    const payload: SheetCodePayload = { projectId: 'ARTFN1', sheetIndex: 0, firstFrameIndex: 0, geometry: plan.geometry };
    const sheet = renderSheet({ payload, dpi: 200, salt: 9 });
    const scan = damageScan(sheet.image, { rotationDeg: 181, scale: 1, perspective: 0.01, blurSigma: 0, noiseSigma: 0, brightness: 0, contrast: 1 }, mulberry32(2));
    const det = detectSheetImpl(scan.image) as SheetDetection & { payload: SheetCodePayload };
    const inset = 0.8;
    const cells = warpCellsImpl(scan.image, det, { insetMm: inset, pxPerMm: 6 });
    for (const c of cells) {
      const spec = plan.layout.cells[c.slot];
      const art = cellArt(c.slot, 9);
      let bad = 0;
      let n = 0;
      // Sample block centres of the 6×5 grid (away from block edges) and the disc-free area.
      for (let bj = 0; bj < 5; bj++)
        for (let bi = 0; bi < 6; bi++) {
          const u = (bi + 0.5) / 6;
          const v = ((bj + 0.5) / 5) * 0.86;
          const want = art(u, v);
          const xMm = spec.x + u * spec.width - (spec.x + inset);
          const yMm = spec.y + v * spec.height - (spec.y + inset);
          const px = Math.floor(xMm * 6);
          const py = Math.floor(yMm * 6);
          const o = (py * c.image.width + px) * 4;
          const got = [c.image.data[o], c.image.data[o + 1], c.image.data[o + 2]];
          n++;
          if (Math.hypot(got[0] - want[0], got[1] - want[1], got[2] - want[2]) > 25) bad++;
        }
      // A few block centres can sit under the slot's disc; everything else must match exactly.
      expect(bad).toBeLessThanOrEqual(4);
      expect(n).toBe(30);
    }
  });
});

describe('two markers painted over', () => {
  it('never yields confident wrong crops', () => {
    const plan = planSheets(DEFAULT_SHEET, 48, 16 / 9);
    const { pageWidthMm: W } = plan.geometry;
    const payload: SheetCodePayload = { projectId: 'OCCL02', sheetIndex: 1, firstFrameIndex: 8, geometry: plan.geometry };
    const sheet = renderSheet({ payload, dpi: 150, adversarial: true, salt: 1003 });
    blot(sheet.image, sheet.pxPerMm, 13, 13, 7);
    blot(sheet.image, sheet.pxPerMm, W - 13, 13, 7);
    const scan = damageScan(sheet.image, { rotationDeg: 93, scale: 1, perspective: 0, blurSigma: 0.6, noiseSigma: 3, brightness: 0, contrast: 1 }, mulberry32(4));
    const det = detectSheetImpl(scan.image);
    // Either nothing, no payload, or a payload flagged below the auto-crop threshold.
    if (det?.payload) expect(det.confidence).toBeLessThan(AUTO_CROP_MIN_CONFIDENCE);
  });
});
