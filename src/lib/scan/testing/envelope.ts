/**
 * Seeded randomized acceptance envelope for the scan module (Node, DOM-free).
 * Each variant renders a synthetic sheet, damages it, runs detectSheet + warpCells, and measures:
 *  - payload decoded exactly
 *  - marker-centre error (mm)
 *  - cell-corner reprojection error (mm): detected vs true homography at every cell corner
 *  - content identity: NCC between each recovered cell and every expected cell (slot confusion)
 */
import { layoutFromGeometry, planSheets } from '../../../core/layout';
import { PAPERS } from '../../../core/paper';
import type { Homography, MarkerCorner, Orientation, PaperSpec, RgbaImage, SheetCodePayload, SheetDetection } from '../../../core/types';
import { detectSheetImpl } from '../detect';
import { applyH, multiplyH, scaleH } from '../homography';
import { warpCellsImpl } from '../warp';
import { damageScan, mulberry32, renderSheet, type DamageOptions } from './render';

export interface VariantSpec {
  seed: number;
  paper: PaperSpec;
  orientation: Orientation;
  cols: number;
  rows: number;
  aspect: number;
  dpi: number;
  quietModules: number;
  adversarial: boolean;
  damage: DamageOptions;
  payload: SheetCodePayload;
}

export interface VariantResult {
  spec: VariantSpec;
  ok: boolean;
  failures: string[];
  payloadOk: boolean;
  markerErrMm: number;
  cellErrMm: number;
  minDiagNcc: number;
  maxOffNcc: number;
  minMargin: number;
  detectMs: number;
  confidence: number;
}

/** Thresholds, justified in scan.test.ts. */
export const NCC_MIN = 0.85;
export const NCC_MARGIN = 0.25;
export const MARKER_TOL_MM = 1;
/** Compare cells at this resolution (keeps the test fast; alignment is measured separately). */
const CMP_PX_PER_MM = 3;

const ID_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export function variantSpec(i: number): VariantSpec {
  const seed = 1000 + i;
  const rng = mulberry32(seed);
  const pick = <T>(a: T[]): T => a[Math.floor(rng() * a.length)];
  const u = (a: number, b: number) => a + rng() * (b - a);
  const paper = i % 2 ? PAPERS.Letter : PAPERS.A4;
  const grid3 = (i >> 1) % 2 === 1;
  const dpi = (i >> 2) % 2 ? 300 : 150;
  const aspect = grid3 ? pick([16 / 9, 4 / 3, 1]) : 16 / 9;
  const orientation: Orientation = grid3 ? pick(['portrait', 'landscape'] as const) : 'portrait';
  const [cols, rows] = grid3 ? [3, 3] : [2, 4];
  const plan = planSheets(
    { paper, orientation, cols, rows, frameWidthMm: null, gutterMm: 5, sourcePrint: 'faded', fadedOpacity: 0.35, showFrameNumbers: true },
    500,
    aspect,
  );
  const sheetIndex = Math.floor(rng() * 40);
  const projectId = Array.from({ length: 6 }, () => ID_CHARS[Math.floor(rng() * 36)]).join('');
  const quarter = Math.floor(rng() * 4);
  const pxScale = dpi / 150; // blur/noise budgets scale with resolution
  const bedGrey = u(185, 240);
  return {
    seed,
    paper,
    orientation,
    cols,
    rows,
    aspect,
    dpi,
    quietModules: rng() < 0.5 ? 2 : 4,
    adversarial: rng() < 0.5,
    payload: { projectId, sheetIndex, firstFrameIndex: sheetIndex * cols * rows, geometry: plan.geometry },
    damage: {
      rotationDeg: quarter * 90 + u(-6, 6),
      scale: u(0.9, 1.1),
      perspective: u(0, 0.04),
      bedColour: [bedGrey, bedGrey - 3, bedGrey - 8],
      blurSigma: u(0, 1.2) * pxScale,
      noiseSigma: u(0, 6),
      brightness: u(-20, 15),
      contrast: u(0.75, 1.1),
    },
  };
}

function grayOf(img: RgbaImage): Float64Array {
  const g = new Float64Array(img.width * img.height);
  for (let i = 0; i < g.length; i++) g[i] = img.data[i * 4] * 0.299 + img.data[i * 4 + 1] * 0.587 + img.data[i * 4 + 2] * 0.114;
  return g;
}

/** Zero-mean normalized cross-correlation of two equal-length signals. */
export function ncc(a: Float64Array, b: Float64Array): number {
  const n = Math.min(a.length, b.length);
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] - ma;
    const y = b[i] - mb;
    sab += x * y;
    saa += x * x;
    sbb += y * y;
  }
  return sab / Math.sqrt(saa * sbb + 1e-9);
}

/** True sheet-mm → image-px homography for a rendered + damaged sheet. */
export function trueHomography(pxPerMm: number, pageToImage: Homography): Homography {
  return multiplyH(pageToImage, scaleH(pxPerMm));
}

export function runVariant(spec: VariantSpec): VariantResult {
  const failures: string[] = [];
  const sheet = renderSheet({ payload: spec.payload, dpi: spec.dpi, quietModules: spec.quietModules, adversarial: spec.adversarial, salt: spec.seed });
  const scan = damageScan(sheet.image, spec.damage, mulberry32(spec.seed * 7 + 3));
  const Htrue = trueHomography(sheet.pxPerMm, scan.pageToImage);
  const t0 = performance.now();
  const det = detectSheetImpl(scan.image);
  const detectMs = performance.now() - t0;
  const res: VariantResult = { spec, ok: false, failures, payloadOk: false, markerErrMm: Infinity, cellErrMm: Infinity, minDiagNcc: -1, maxOffNcc: 1, minMargin: -1, detectMs, confidence: det?.confidence ?? 0 };
  if (!det) {
    failures.push('no sheet detected');
    return res;
  }
  res.payloadOk = JSON.stringify(det.payload) === JSON.stringify(spec.payload);
  if (!res.payloadOk) failures.push(`payload ${JSON.stringify(det.payload)}`);
  // Scan resolution, px per sheet mm (for converting px errors to mm).
  const pxmm = sheet.pxPerMm * spec.damage.scale;
  const layoutMarkers = { tl: [13, 13], tr: [spec.payload.geometry.pageWidthMm - 13, 13], bl: [13, spec.payload.geometry.pageHeightMm - 13], br: [spec.payload.geometry.pageWidthMm - 13, spec.payload.geometry.pageHeightMm - 13] } as const;
  let mErr = 0;
  for (const k of Object.keys(layoutMarkers) as MarkerCorner[]) {
    const [x, y] = layoutMarkers[k];
    const t = applyH(Htrue, x, y);
    const d = det.corners[k];
    mErr = Math.max(mErr, Math.hypot(t.x - d.x, t.y - d.y) / pxmm);
  }
  res.markerErrMm = mErr;
  if (!(mErr <= MARKER_TOL_MM)) failures.push(`marker error ${mErr.toFixed(2)} mm`);
  if (det.confidence < 0.8) failures.push(`confidence ${det.confidence.toFixed(2)} < 0.8 (expected all 4 markers)`);
  if (!det.payload) return res;
  const detection = det as SheetDetection & { payload: SheetCodePayload };

  // Alignment at every cell corner.
  const layout = layoutFromGeometry(detection.payload.geometry).cells;
  let cErr = 0;
  for (const c of layout) {
    for (const [x, y] of [
      [c.x, c.y],
      [c.x + c.width, c.y],
      [c.x, c.y + c.height],
      [c.x + c.width, c.y + c.height],
    ]) {
      const t = applyH(Htrue, x, y);
      const d = applyH(det.homography, x, y);
      cErr = Math.max(cErr, Math.hypot(t.x - d.x, t.y - d.y) / pxmm);
    }
  }
  res.cellErrMm = cErr;

  // Content identity.
  const got = warpCellsImpl(scan.image, detection, { pxPerMm: CMP_PX_PER_MM }).map((c) => grayOf(c.image));
  const want = warpCellsImpl(sheet.image, { ...detection, homography: scaleH(sheet.pxPerMm) }, { pxPerMm: CMP_PX_PER_MM }).map((c) => grayOf(c.image));
  let minDiag = 1;
  let maxOff = -1;
  let minMargin = 2;
  for (let i = 0; i < got.length; i++) {
    const row = want.map((w) => ncc(got[i], w));
    const diag = row[i];
    const off = Math.max(...row.filter((_, j) => j !== i));
    minDiag = Math.min(minDiag, diag);
    maxOff = Math.max(maxOff, off);
    minMargin = Math.min(minMargin, diag - off);
  }
  res.minDiagNcc = minDiag;
  res.maxOffNcc = maxOff;
  res.minMargin = minMargin;
  if (minDiag < NCC_MIN) failures.push(`min NCC ${minDiag.toFixed(3)} < ${NCC_MIN}`);
  if (minMargin < NCC_MARGIN) failures.push(`NCC margin ${minMargin.toFixed(3)} < ${NCC_MARGIN}`);
  res.ok = failures.length === 0;
  return res;
}

/** Register variants [from, to) as vitest cases and print a summary for them. */
export function defineEnvelope(vitest: typeof import('vitest'), from: number, to: number): void {
  const { afterAll, describe, expect, it } = vitest;
  describe(`randomized envelope variants ${from}–${to - 1}`, () => {
    const results: VariantResult[] = [];
    afterAll(() => console.log(summarize(results)));
    for (let i = from; i < to; i++) {
      const spec = variantSpec(i);
      const d = spec.damage;
      const name = `#${i} seed ${spec.seed} ${spec.paper.id} ${spec.orientation} ${spec.cols}x${spec.rows} ${spec.dpi}dpi rot ${d.rotationDeg.toFixed(1)} persp ${(d.perspective * 100).toFixed(1)}% blur ${d.blurSigma.toFixed(2)}${spec.adversarial ? ' adversarial' : ''} q${spec.quietModules}`;
      it(name, () => {
        const r = runVariant(spec);
        results.push(r);
        expect(r.failures).toEqual([]);
      }, 60_000);
    }
  });
}

export function summarize(results: VariantResult[]): string {
  if (!results.length) return 'ENVELOPE (no results)';
  const fmt = (n: number) => n.toFixed(3);
  const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / Math.max(1, a.length);
  const pass = results.filter((r) => r.ok).length;
  const fin = (f: (r: VariantResult) => number) => results.map(f).filter(Number.isFinite);
  return [
    `ENVELOPE seeds ${results[0].spec.seed}–${results[results.length - 1].spec.seed}: pass ${pass}/${results.length}`,
    `  max marker error       ${fmt(Math.max(...results.map((r) => r.markerErrMm)))} mm`,
    `  max cell-corner error  ${fmt(Math.max(...results.map((r) => r.cellErrMm)))} mm (mean ${fmt(mean(fin((r) => r.cellErrMm)))})`,
    `  min NCC (correct slot) ${fmt(Math.min(...results.map((r) => r.minDiagNcc)))}`,
    `  max NCC (other slot)   ${fmt(Math.max(...results.map((r) => r.maxOffNcc)))}`,
    `  min NCC margin         ${fmt(Math.min(...results.map((r) => r.minMargin)))}`,
    `  confidence min ${fmt(Math.min(...results.map((r) => r.confidence)))} (all 4 markers expected ≥ 0.8)`,
    `  detectSheet ms mean: 150dpi ${fmt(mean(results.filter((r) => r.spec.dpi === 150).map((r) => r.detectMs)))}, 300dpi ${fmt(mean(results.filter((r) => r.spec.dpi === 300).map((r) => r.detectMs)))}`,
    ...results.filter((r) => !r.ok).map((r) => `  FAIL seed ${r.spec.seed}: ${r.failures.join('; ')}`),
  ].join('\n');
}
