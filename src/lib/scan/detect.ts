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
import { CODE_OFFSET_MM, readSheetCode } from './qr';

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
  // A square rotated by θ fills 1/(|cos θ|+|sin θ|)² of its bounding box: 0.5 at 45°.
  const fill = b.area / (bw * bh);
  if (fill < 0.42) return 0;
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

/** Best solid-square blob near `pred` (working px) within radius R; optional edge-direction cue. */
function findSolidNear(
  comps: Components,
  grid: BlobGrid,
  bin: Uint8Array,
  finderCores: Set<number>,
  pred: Point,
  R: number,
  module: number,
  edges?: { from1: Point; dir1: Point; from2: Point; dir2: Point },
): Point | null {
  let best: Point | null = null;
  let bestScore = -Infinity;
  for (const b of grid.query(pred.x - R, pred.y - R, pred.x + R, pred.y + R)) {
    if (finderCores.has(b.id)) continue;
    const d = Math.hypot(b.cx - pred.x, b.cy - pred.y);
    if (d > R) continue;
    const q = solidQuality(b, comps, bin, module);
    if (q <= 0) continue;
    let score = q - d / R;
    if (edges) {
      const a1 = angleBetween(unit({ x: b.cx - edges.from1.x, y: b.cy - edges.from1.y }), edges.dir1);
      const a2 = angleBetween(unit({ x: b.cx - edges.from2.x, y: b.cy - edges.from2.y }), edges.dir2);
      score -= (a1 + a2) * 2;
    }
    if (score > bestScore) {
      bestScore = score;
      best = { x: b.cx, y: b.cy };
    }
  }
  return best;
}

function findSolid(comps: Components, grid: BlobGrid, bin: Uint8Array, t: Triple, finderCores: Set<number>): Point | null {
  const m = (t.tl.module + t.tr.module + t.bl.module) / 3;
  const pred = { x: t.tr.x + t.bl.x - t.tl.x, y: t.tr.y + t.bl.y - t.tl.y };
  const R = 0.3 * Math.min(dist(t.tl, t.tr), dist(t.tl, t.bl));
  // Directions along the right and bottom page edges, for an alignment cue under perspective.
  const edges = {
    from1: t.tr,
    dir1: unit({ x: t.bl.x - t.tl.x, y: t.bl.y - t.tl.y }),
    from2: t.bl,
    dir2: unit({ x: t.tr.x - t.tl.x, y: t.tr.y - t.tl.y }),
  };
  return findSolidNear(comps, grid, bin, finderCores, pred, R, m, edges);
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
  triple: Triple;
  detection: SheetDetection;
  haveBr: boolean;
  /** Image px of the decoded QR's centre (when the code was read). */
  codeCenter: Point | null;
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
  if (!cands.length) return null;
  const finderCores = new Set(cands.map((c) => c.coreId));
  const grid = new BlobGrid(comps.blobs, 64);

  // Among triples whose code decodes, the one whose marker spacing best matches the decoded
  // geometry wins; without any decode, the best-scoring geometric triple.
  let best: Attempt | null = null;
  const rank = (a: Attempt) => (a.hasPayload ? (a.consistent ? 2 : 1) : 0);
  const better = (a: Attempt, b: Attempt) =>
    rank(a) !== rank(b) ? rank(a) > rank(b) : a.hasPayload ? a.scaleErr < b.scaleErr : a.detection.confidence > b.detection.confidence;
  const codeCache = new Map<number, CachedCode | null>();
  // Unreadable codes must not stall the page: the first two BL hypotheses get the full decode
  // ladder, later ones a quick one, and all code reading stops after CODE_BUDGET_MS.
  const budget: CodeBudget = { deadline: performance.now() + CODE_BUDGET_MS, fullReads: 2 };
  // A sheet has one code, next to the real BL. Once it is decoded, only triples sharing that BL
  // are worth evaluating (their code read is cached); others would just burn failed reads.
  let decodedBl: number | null = null;
  for (let ti = 0; ti < triples.length; ti++) {
    const t = triples[ti];
    if (decodedBl !== null && t.bl.coreId !== decodedBl) continue;
    if (debug) debug.triplesTried = ti + 1;
    const attempt = evaluateTriple(t, k, gray, comps, grid, bin, finderCores, codeCache, budget);
    if (!best || better(attempt, best)) best = attempt;
    if (debug) (debug.attempts ??= []).push({ score: t.score, tl: [t.tl.x, t.tl.y], tr: [t.tr.x, t.tr.y], bl: [t.bl.x, t.bl.y], br: attempt.detection.corners.br, payload: attempt.hasPayload, consistent: attempt.consistent, scaleErr: attempt.scaleErr });
    if (attempt.hasPayload) decodedBl = t.bl.coreId;
    if (attempt.hasPayload && attempt.scaleErr < 0.06) break;
  }
  lap('triples+code');
  // No decodable triple (e.g. a marker painted over, so no right-angle triple exists): try each
  // finder as BL on its own, using its square's orientation to locate the code.
  if (!best?.hasPayload) {
    const single = singleFinderAttempt(cands, comps, k, gray, codeCache, budget);
    if (single) best = single;
    lap('single-finder');
  }
  if (best?.hasPayload && (!best.consistent || !best.haveBr)) {
    const refit = refitWithPayload(best, cands, k, gray, comps, grid, bin, finderCores);
    if (debug) (debug.attempts ??= []).push({ refit: refit ? refit.detection.confidence : null });
    if (refit && (refit.consistent || !best.consistent)) best = refit;
    lap('refit');
  }
  return best ? best.detection : null;
}

/**
 * Orientation (radians, mod π/2) of a square-ish blob about (cx, cy) from its 4th-order angular
 * moment: Σ (dx + i·dy)^4 has phase 4φ + π for a square at angle φ (corners dominate).
 */
function squareOrientation(comps: Components, id: number, cx: number, cy: number): number {
  const b = comps.blobs[id];
  let sr = 0;
  let si = 0;
  for (let y = b.minY; y <= b.maxY; y++)
    for (let x = b.minX; x <= b.maxX; x++) {
      if (comps.labels[y * comps.width + x] !== id) continue;
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const re2 = dx * dx - dy * dy;
      const im2 = 2 * dx * dy;
      sr += re2 * re2 - im2 * im2;
      si += 2 * re2 * im2;
    }
  return (Math.atan2(si, sr) - Math.PI) / 4;
}

function singleFinderAttempt(cands: FinderCandidate[], comps: Components, k: number, gray: GrayImage, codeCache: Map<number, CachedCode | null>, budget: CodeBudget): Attempt | null {
  const maxModule = Math.max(...cands.map((c) => c.module));
  const pool = cands.filter((c) => c.module > 0.6 * maxModule).sort((a, b) => b.score - a.score).slice(0, 8);
  for (const c of pool) {
    if (codeCache.get(c.coreId)) continue; // already decoded as a BL in a triple (and rejected)
    const phi = squareOrientation(comps, c.ringId, c.x, c.y);
    const bl = refineCentroid(gray, c.x * k, c.y * k, 2.0 * c.module * k, 1.0 * c.module * k);
    const pxPerMm = (c.module * k) / MODULE_MM;
    for (let q = 0; q < 4; q++) {
      const a = phi + (q * Math.PI) / 2;
      const ex = { x: Math.cos(a) * pxPerMm, y: Math.sin(a) * pxPerMm };
      const ey = { x: -Math.sin(a) * pxPerMm, y: Math.cos(a) * pxPerMm };
      const map = (x: number, y: number): Point => ({ x: bl.x + x * ex.x + y * ey.x, y: bl.y + x * ex.y + y * ey.y });
      const r = readSheetCode(gray, map, { x: 0, y: 0 }, { level: 'quick', deadline: budget.deadline });
      if (!r) continue;
      const center = map(r.centerMm.x, r.centerMm.y);
      const corners: Record<MarkerCorner, Point> = { tl: map(0, -100), tr: map(100, -100), bl, br: map(100, 0) };
      const triple: Triple = { tl: c, tr: c, bl: c, score: 0, area: 0 };
      return {
        triple,
        haveBr: false,
        codeCenter: center,
        hasPayload: true,
        consistent: false,
        scaleErr: Infinity,
        detection: { corners, homography: solveHomography([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: -100 }], [bl, map(100, 0), map(0, -100)]), payload: r.payload, confidence: 0.3 },
      };
    }
  }
  return null;
}

/** Max wall time spent reading the sheet code on one page (only matters when it is unreadable). */
const CODE_BUDGET_MS = 1500;

interface CodeBudget {
  deadline: number;
  fullReads: number;
}

interface CachedCode {
  payload: SheetCodePayload;
  /** QR centre in image px. */
  center: Point;
}

/**
 * Once the code is decoded we know the page geometry exactly. Anchor on BL and the QR centre
 * (both reliable: the code was found at its fixed offset from BL), predict where the other
 * markers must be, and pick the matching finder / solid candidates near those predictions.
 * This recovers from a marker hidden by paint (its fake-finder replacement is then rejected)
 * and from a BR the parallelogram guess missed. Needs ≥ 3 markers; the 4th is predicted.
 */
function refitWithPayload(
  att: Attempt,
  cands: FinderCandidate[],
  k: number,
  gray: GrayImage,
  comps: Components,
  grid: BlobGrid,
  bin: Uint8Array,
  finderCores: Set<number>,
): Attempt | null {
  const payload = att.detection.payload!;
  const { pageWidthMm: W, pageHeightMm: H } = payload.geometry;
  const mm = markerMm(W, H);
  const codeMm = { x: MARKER_INSET + CODE_OFFSET_MM.dx + CODE_OFFSET_MM.size / 2, y: H - MARKER_INSET + CODE_OFFSET_MM.dy + CODE_OFFSET_MM.size / 2 };
  const blModule = att.triple.bl.module; // working px
  // A spacing-consistent triple is trusted as is (only BR is searched); otherwise start from BL.
  const found = new Map<MarkerCorner, Point>([['bl', att.detection.corners.bl]]);
  if (att.consistent) {
    found.set('tl', att.detection.corners.tl);
    found.set('tr', att.detection.corners.tr);
  }
  const anchors = (): { src: Point[]; dst: Point[] } => {
    const keys = [...found.keys()];
    const src = keys.map((c) => mm[c]);
    const dst = keys.map((c) => found.get(c)!);
    if (keys.length < 2 && att.codeCenter) {
      src.push(codeMm);
      dst.push(att.codeCenter);
    }
    return { src, dst };
  };
  const predict = (c: MarkerCorner): Point | null => {
    const { src, dst } = anchors();
    if (src.length < 2) return null;
    if (src.length >= 3) return applyH(solveHomography(src.slice(0, 3), dst.slice(0, 3)), mm[c].x, mm[c].y);
    return applySimilarity(src[0], src[1], dst[0], dst[1], mm[c]);
  };
  const blImg = att.detection.corners.bl;
  const findFinder = (c: MarkerCorner, frac: number) => {
    const p = predict(c);
    if (!p) return;
    const R = Math.max(10 * blModule * k, frac * dist(p, blImg));
    let bestC: FinderCandidate | null = null;
    let bestD = Infinity;
    for (const f of cands) {
      const r = f.module / blModule;
      if (r > 1.6 || r < 1 / 1.6) continue;
      const d = Math.hypot(f.x * k - p.x, f.y * k - p.y);
      if (d < R && d < bestD) {
        bestD = d;
        bestC = f;
      }
    }
    if (bestC) found.set(c, refineCentroid(gray, bestC.x * k, bestC.y * k, 2.0 * bestC.module * k, 1.0 * bestC.module * k));
  };
  let haveBr = false;
  const findBr = (frac: number) => {
    const p = predict('br');
    if (!p) return;
    const R = Math.max(10 * blModule, (frac * dist(p, blImg)) / k);
    const solid = findSolidNear(comps, grid, bin, finderCores, { x: p.x / k, y: p.y / k }, R, blModule);
    if (solid) {
      found.set('br', refineCentroid(gray, solid.x * k, solid.y * k, 2.6 * blModule * k, blModule * k));
      haveBr = true;
    }
  };
  // Pass 1: loose radii from the short-baseline similarity; pass 2: tighter, from 3 markers.
  if (!found.has('tl')) findFinder('tl', 0.15);
  if (!found.has('tr')) findFinder('tr', 0.15);
  if (found.size < 3 || att.consistent) findBr(0.15);
  if (found.size >= 3) {
    if (!found.has('tl')) findFinder('tl', 0.06);
    if (!found.has('tr')) findFinder('tr', 0.06);
    if (!found.has('br')) findBr(0.06);
  }
  if (found.size < 3) return null;
  const corners = {} as Record<MarkerCorner, Point>;
  for (const c of ['tl', 'tr', 'bl', 'br'] as const) corners[c] = found.get(c) ?? predict(c)!;
  const homography = solveHomography(
    [...found.keys()].map((c) => mm[c]),
    [...found.keys()].map((c) => found.get(c)!),
  );
  // Re-check: every found pair's spacing (in finder-size units) must match the printed geometry.
  const pxPerMm = (blModule * k) / MODULE_MM;
  const keys = [...found.keys()];
  let scaleErr = 0;
  for (let i = 0; i < keys.length; i++)
    for (let j = i + 1; j < keys.length; j++) {
      const meas = dist(found.get(keys[i])!, found.get(keys[j])!) / pxPerMm;
      scaleErr = Math.max(scaleErr, Math.abs(Math.log(meas / dist(mm[keys[i]], mm[keys[j]]))));
    }
  const consistent = scaleErr < 0.18;
  const confidence = (found.size === 4 ? 0.85 : 0.65) * (consistent ? 1 : 0.3);
  return { ...att, haveBr, consistent, scaleErr, detection: { corners, homography, payload, confidence } };
}

/** Similarity (rotation + uniform scale + translation) through two point pairs, applied to p. */
function applySimilarity(s0: Point, s1: Point, d0: Point, d1: Point, p: Point): Point {
  const sx = s1.x - s0.x;
  const sy = s1.y - s0.y;
  const dx = d1.x - d0.x;
  const dy = d1.y - d0.y;
  const den = sx * sx + sy * sy;
  // complex z = (dx + i dy) / (sx + i sy)
  const zr = (dx * sx + dy * sy) / den;
  const zi = (dy * sx - dx * sy) / den;
  const px = p.x - s0.x;
  const py = p.y - s0.y;
  return { x: d0.x + zr * px - zi * py, y: d0.y + zi * px + zr * py };
}

function evaluateTriple(
  t: Triple,
  k: number,
  gray: GrayImage,
  comps: Components,
  grid: BlobGrid,
  bin: Uint8Array,
  finderCores: Set<number>,
  codeCache: Map<number, CachedCode | null>,
  budget: CodeBudget,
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
    const level = budget.fullReads-- > 0 ? 'full' : 'quick';
    const r = readSheetCode(gray, (x, y) => applyH(hp, x, y), markerMm(wProv, hProv).bl, { level, deadline: budget.deadline });
    code = r ? { payload: r.payload, center: applyH(hp, r.centerMm.x, r.centerMm.y) } : null;
    codeCache.set(t.bl.coreId, code);
  }

  // Confidence bands (see REVIEW_CONFIDENCE / AUTO_CROP_MIN_CONFIDENCE in index.ts):
  //   4 consistent markers 0.8–1 · 3 markers (BR predicted) 0.6–0.75 · inconsistent < 0.3.
  const quality = Math.max(0, Math.min(1, (t.tl.score + t.tr.score + t.bl.score) / 3));
  let confidence = haveBr ? 0.8 + 0.2 * quality : 0.6 + 0.15 * quality;
  if (!code) {
    return {
      triple: t,
      haveBr,
      codeCenter: null,
      hasPayload: false,
      consistent: false,
      scaleErr: Infinity,
      detection: { corners, homography: hp, payload: null, confidence: confidence * 0.5 },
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
  return { triple: t, haveBr, codeCenter: code.center, hasPayload: true, consistent, scaleErr, detection: { corners, homography, payload, confidence } };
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

