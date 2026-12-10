/**
 * Sheet detection: finders → TL/TR/BL triple → BR solid square → sheet code → homography.
 * Everything here is DOM-free.
 */
import { LAYOUT_V1 } from '../../core/layout';
import type { MarkerCorner, Point, RgbaImage, SheetCodePayload, SheetDetection } from '../../core/types';
import { BlobGrid, connectedComponents, type Blob, type Components } from './components';
import { findFinderCandidates, type FinderCandidate } from './finders';
import { applyH, solveHomography } from './homography';
import { adaptiveThreshold, downsample, toGray, type GrayImage } from './image';
import { readSheetCode } from './qr';

/** Working resolution for marker search (longest edge, px). */
const WORK_MAX = 2000;
const MODULE_MM = LAYOUT_V1.markerMm / 7;
/** Marker centre inset from the paper edge, mm (13 for LAYOUT_V1). */
const MARKER_INSET = LAYOUT_V1.marginMm + LAYOUT_V1.markerMm / 2;

export interface DetectDebug {
  workScale: number;
  candidates: FinderCandidate[];
  triplesTried: number;
  attempts?: unknown[];
  timings: Record<string, number>;
}

interface Triple {
  tl: FinderCandidate;
  tr: FinderCandidate;
  bl: FinderCandidate;
  score: number;
  /** Triangle size in module² (d1·d2 / m²). */
  area: number;
}

function dist(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Rank TL/TR/BL assignments of finder candidates by geometric plausibility. */
export function rankTriples(cands: FinderCandidate[], max = 12): Triple[] {
  const top = [...cands].sort((a, b) => b.score - a.score).slice(0, 40);
  const out: Triple[] = [];
  for (const a of top) {
    for (let i = 0; i < top.length; i++) {
      const b = top[i];
      if (b === a) continue;
      for (let j = i + 1; j < top.length; j++) {
        const c = top[j];
        if (c === a) continue;
        const ms = [a.module, b.module, c.module];
        const mMax = Math.max(...ms);
        const mMin = Math.min(...ms);
        if (mMax / mMin > 1.6) continue;
        const mAvg = (ms[0] + ms[1] + ms[2]) / 3;
        const v1 = { x: b.x - a.x, y: b.y - a.y };
        const v2 = { x: c.x - a.x, y: c.y - a.y };
        const d1 = Math.hypot(v1.x, v1.y);
        const d2 = Math.hypot(v2.x, v2.y);
        // Real markers are ≥ ~70 modules apart (A5 short side); the sheet code's own QR finders
        // are only ~18 of *their* modules apart and ~2.6× smaller, so both rules reject them.
        if (d1 < 40 * mAvg || d2 < 40 * mAvg) continue;
        const ratio = d1 / d2;
        if (ratio < 0.3 || ratio > 3.4) continue;
        const cos = (v1.x * v2.x + v1.y * v2.y) / (d1 * d2);
        if (Math.abs(cos) > 0.35) continue;
        const cross = v1.x * v2.y - v1.y * v2.x;
        const [tr, bl] = cross > 0 ? [b, c] : [c, b];
        const score = (a.score + b.score + c.score) / 3 - Math.abs(cos) * 1.5 - (mMax / mMin - 1) * 0.5;
        out.push({ tl: a, tr, bl, score, area: (d1 * d2) / (mAvg * mAvg) });
      }
    }
  }
  // Prefer the biggest plausible triangle: real markers sit at the page corners, fake
  // finder-like artwork can only be inside them.
  const maxArea = Math.max(1, ...out.map((t) => t.area));
  for (const t of out) t.score += 0.5 * (t.area / maxArea);
  out.sort((x, y) => y.score - x.score);
  return out.slice(0, max);
}

/** Intensity-weighted centroid of dark pixels inside a circle, iterated. Full-res gray. */
export function refineCentroid(g: GrayImage, x: number, y: number, radius: number, maxShift: number): Point {
  let cx = x;
  let cy = y;
  for (let iter = 0; iter < 4; iter++) {
    const r = radius;
    const x0 = Math.max(0, Math.floor(cx - r));
    const x1 = Math.min(g.width - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r));
    const y1 = Math.min(g.height - 1, Math.ceil(cy + r));
    const vals: number[] = [];
    for (let yy = y0; yy <= y1; yy++)
      for (let xx = x0; xx <= x1; xx++) {
        const dx = xx + 0.5 - cx;
        const dy = yy + 0.5 - cy;
        if (dx * dx + dy * dy <= r * r) vals.push(g.data[yy * g.width + xx]);
      }
    if (vals.length < 9) return { x, y };
    vals.sort((p, q) => p - q);
    const lo = vals[Math.floor(vals.length * 0.05)];
    const hi = vals[Math.floor(vals.length * 0.95)];
    if (hi - lo < 20) return { x: cx, y: cy };
    const mid = (lo + hi) / 2;
    let sw = 0;
    let sx = 0;
    let sy = 0;
    for (let yy = y0; yy <= y1; yy++)
      for (let xx = x0; xx <= x1; xx++) {
        const dx = xx + 0.5 - cx;
        const dy = yy + 0.5 - cy;
        if (dx * dx + dy * dy > r * r) continue;
        const w = mid - g.data[yy * g.width + xx];
        if (w <= 0) continue;
        sw += w;
        sx += w * (xx + 0.5);
        sy += w * (yy + 0.5);
      }
    if (sw === 0) break;
    const nx = sx / sw;
    const ny = sy / sw;
    if (Math.hypot(nx - x, ny - y) > maxShift) return { x, y };
    const moved = Math.hypot(nx - cx, ny - cy);
    cx = nx;
    cy = ny;
    if (moved < 0.05) break;
  }
  return { x: cx, y: cy };
}

/** Is the blob a solid, square-ish, isolated dark patch? Returns a 0..1 quality or 0. */
function solidQuality(b: Blob, comps: Components, bin: Uint8Array, module: number): number {
  const bw = b.maxX - b.minX + 1;
  const bh = b.maxY - b.minY + 1;
  if (Math.max(bw, bh) > 1.7 * Math.min(bw, bh)) return 0;
  const fill = b.area / (bw * bh);
  if (fill < 0.55) return 0;
  const expected = 9 * module * module;
  const sizeErr = Math.abs(Math.log(b.area / expected));
  if (sizeErr > Math.log(2.6)) return 0;
  // Isolation: no other dark pixels within ~1.2 modules of its bounding box.
  const pad = Math.ceil(module * 1.2);
  const { width: w, height: h, labels } = comps;
  let foreign = 0;
  for (let y = Math.max(0, b.minY - pad); y <= Math.min(h - 1, b.maxY + pad); y++)
    for (let x = Math.max(0, b.minX - pad); x <= Math.min(w - 1, b.maxX + pad); x++) {
      const i = y * w + x;
      if (bin[i] && labels[i] !== b.id) foreign++;
    }
  if (foreign > Math.max(2, b.area * 0.03)) return 0;
  return Math.max(0, 1 - sizeErr) * fill;
}

function findSolid(comps: Components, grid: BlobGrid, bin: Uint8Array, t: Triple, finderCores: Set<number>): Point | null {
  const m = (t.tl.module + t.tr.module + t.bl.module) / 3;
  const pred = { x: t.tr.x + t.bl.x - t.tl.x, y: t.tr.y + t.bl.y - t.tl.y };
  const R = 0.3 * Math.min(dist(t.tl, t.tr), dist(t.tl, t.bl));
  // Directions along the right and bottom page edges, for an alignment cue under perspective.
  const eRight = unit({ x: t.bl.x - t.tl.x, y: t.bl.y - t.tl.y });
  const eBottom = unit({ x: t.tr.x - t.tl.x, y: t.tr.y - t.tl.y });
  let best: Point | null = null;
  let bestScore = -Infinity;
  for (const b of grid.query(pred.x - R, pred.y - R, pred.x + R, pred.y + R)) {
    if (finderCores.has(b.id)) continue;
    const d = Math.hypot(b.cx - pred.x, b.cy - pred.y);
    if (d > R) continue;
    const q = solidQuality(b, comps, bin, m);
    if (q <= 0) continue;
    const a1 = angleBetween(unit({ x: b.cx - t.tr.x, y: b.cy - t.tr.y }), eRight);
    const a2 = angleBetween(unit({ x: b.cx - t.bl.x, y: b.cy - t.bl.y }), eBottom);
    const score = q - d / R - (a1 + a2) * 2;
    if (score > bestScore) {
      bestScore = score;
      best = { x: b.cx, y: b.cy };
    }
  }
  return best;
}

function unit(v: Point): Point {
  const n = Math.hypot(v.x, v.y) || 1;
  return { x: v.x / n, y: v.y / n };
}

function angleBetween(a: Point, b: Point): number {
  return Math.acos(Math.max(-1, Math.min(1, a.x * b.x + a.y * b.y)));
}

/** Marker centres in sheet mm for a page of the given size. */
export function markerMm(pageWidthMm: number, pageHeightMm: number): Record<MarkerCorner, Point> {
  return {
    tl: { x: MARKER_INSET, y: MARKER_INSET },
    tr: { x: pageWidthMm - MARKER_INSET, y: MARKER_INSET },
    bl: { x: MARKER_INSET, y: pageHeightMm - MARKER_INSET },
    br: { x: pageWidthMm - MARKER_INSET, y: pageHeightMm - MARKER_INSET },
  };
}

/** Homography sheet mm → image px from marker centres (4 points, or affine from 3 when BR is unknown). */
export function homographyFromCorners(corners: Record<MarkerCorner, Point>, pageWidthMm: number, pageHeightMm: number, haveBr = true) {
  const mm = markerMm(pageWidthMm, pageHeightMm);
  const keys: MarkerCorner[] = haveBr ? ['tl', 'tr', 'bl', 'br'] : ['tl', 'tr', 'bl'];
  return solveHomography(
    keys.map((k) => mm[k]),
    keys.map((k) => corners[k]),
  );
}

interface Attempt {
  detection: SheetDetection;
  hasPayload: boolean;
  /** Marker spacing agrees with the decoded page geometry. */
  consistent: boolean;
  /** max |log(measured / printed)| of the marker spacings (in finder-size units). */
  scaleErr: number;
}

export function detectSheetImpl(image: RgbaImage, debug?: DetectDebug): SheetDetection | null {
  const T: Record<string, number> = {};
  let t0 = performance.now();
  const lap = (k: string) => {
    const t = performance.now();
    T[k] = t - t0;
    t0 = t;
  };
  const gray = toGray(image);
  const k = Math.max(1, Math.ceil(Math.max(image.width, image.height) / WORK_MAX));
  const work = downsample(gray, k);
  lap('gray');
  let window = Math.round(Math.max(work.width, work.height) / 12) | 1;
  window = Math.max(15, Math.min(401, window));
  const bin = adaptiveThreshold(work, window, 0.15);
  lap('threshold');
  const comps = connectedComponents(bin, work.width, work.height);
  lap('components');
  const cands = findFinderCandidates(comps, bin);
  lap('finders');
  const triples = rankTriples(cands);
  if (debug) {
    debug.workScale = k;
    debug.candidates = cands;
    debug.triplesTried = 0;
    debug.timings = T;
  }
  if (!triples.length) return null;
  const finderCores = new Set(cands.map((c) => c.coreId));
  const grid = new BlobGrid(comps.blobs, 64);

  // Among triples whose code decodes, the one whose marker spacing best matches the decoded
  // geometry wins; without any decode, the best-scoring geometric triple.
  let best: Attempt | null = null;
  const rank = (a: Attempt) => (a.hasPayload ? (a.consistent ? 2 : 1) : 0);
  const better = (a: Attempt, b: Attempt) =>
    rank(a) !== rank(b) ? rank(a) > rank(b) : a.hasPayload ? a.scaleErr < b.scaleErr : a.detection.confidence > b.detection.confidence;
  const codeCache = new Map<number, ReturnType<typeof readSheetCode>>();
  for (let ti = 0; ti < triples.length; ti++) {
    const t = triples[ti];
    if (debug) debug.triplesTried = ti + 1;
    const attempt = evaluateTriple(t, k, gray, comps, grid, bin, finderCores, codeCache);
    if (!best || better(attempt, best)) best = attempt;
    if (debug) (debug.attempts ??= []).push({ score: t.score, tl: [t.tl.x, t.tl.y], tr: [t.tr.x, t.tr.y], bl: [t.bl.x, t.bl.y], br: attempt.detection.corners.br, payload: attempt.hasPayload, consistent: attempt.consistent, scaleErr: attempt.scaleErr });
    if (attempt.hasPayload && attempt.scaleErr < 0.06) break;
  }
  lap('triples+code');
  return best ? best.detection : null;
}

function evaluateTriple(
  t: Triple,
  k: number,
  gray: GrayImage,
  comps: Components,
  grid: BlobGrid,
  bin: Uint8Array,
  finderCores: Set<number>,
  codeCache: Map<number, ReturnType<typeof readSheetCode>>,
): Attempt {
  const module = ((t.tl.module + t.tr.module + t.bl.module) / 3) * k;
  const refineF = (c: FinderCandidate) => refineCentroid(gray, c.x * k, c.y * k, 2.0 * c.module * k, 1.0 * c.module * k);
  const corners: Record<MarkerCorner, Point> = {
    tl: refineF(t.tl),
    tr: refineF(t.tr),
    bl: refineF(t.bl),
    br: { x: 0, y: 0 },
  };
  const solid = findSolid(comps, grid, bin, t, finderCores);
  const haveBr = solid != null;
  if (solid) {
    corners.br = refineCentroid(gray, solid.x * k, solid.y * k, 2.6 * module, 1.0 * module);
  } else {
    corners.br = { x: corners.tr.x + corners.bl.x - corners.tl.x, y: corners.tr.y + corners.bl.y - corners.tl.y };
  }

  // Provisional frame: page size from marker spacing and finder scale.
  const pxPerMm = module / MODULE_MM;
  const wProv = round01(2 * MARKER_INSET + (dist(corners.tl, corners.tr) + dist(corners.bl, corners.br)) / 2 / pxPerMm);
  const hProv = round01(2 * MARKER_INSET + (dist(corners.tl, corners.bl) + dist(corners.tr, corners.br)) / 2 / pxPerMm);
  const hp = homographyFromCorners(corners, wProv, hProv, haveBr);
  // The code sits next to BL, so its read depends (almost) only on which candidate is BL.
  let code = codeCache.get(t.bl.coreId);
  if (code === undefined) {
    code = readSheetCode(gray, (x, y) => applyH(hp, x, y), markerMm(wProv, hProv).bl);
    codeCache.set(t.bl.coreId, code);
  }

  const finderScore = (t.tl.score + t.tr.score + t.bl.score) / 3;
  let confidence = Math.max(0, Math.min(1, 0.5 + 0.5 * t.score)) * (0.6 + 0.4 * finderScore) * (haveBr ? 1 : 0.8);
  if (!code) {
    return {
      hasPayload: false,
      consistent: false,
      scaleErr: Infinity,
      detection: { corners, homography: hp, payload: null, confidence: confidence * 0.6 },
    };
  }
  const payload: SheetCodePayload = code.payload;
  const { pageWidthMm: W, pageHeightMm: H } = payload.geometry;
  // Consistency between the printed geometry and the measured marker spacing (in finder-size
  // units, so independent of scan resolution). Perspective up to a few % stays well inside ±18%.
  const errW = Math.abs(Math.log((wProv - 2 * MARKER_INSET) / (W - 2 * MARKER_INSET)));
  const errH = Math.abs(Math.log((hProv - 2 * MARKER_INSET) / (H - 2 * MARKER_INSET)));
  const scaleErr = Math.max(errW, errH);
  const consistent = scaleErr < 0.18;
  if (!consistent) confidence *= 0.3;
  const homography = homographyFromCorners(corners, W, H, haveBr);
  return { hasPayload: true, consistent, scaleErr, detection: { corners, homography, payload, confidence } };
}

function round01(n: number): number {
  return Math.round(n * 10) / 10;
}

/** Build a detection from user-supplied marker centres and a known payload. */
export function detectionFromCornersImpl(corners: Record<MarkerCorner, Point>, payload: SheetCodePayload): SheetDetection {
  const { pageWidthMm: W, pageHeightMm: H } = payload.geometry;
  return {
    corners: { ...corners },
    homography: homographyFromCorners(corners, W, H, true),
    payload,
    confidence: 1,
  };
}

