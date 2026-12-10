/**
 * Finder-pattern candidates. Seeds come from connected components (every dark blob that could be
 * a 3×3-module core); each seed is verified by casting rays through its centroid in 4 directions
 * (0°, 45°, 90°, 135°). Concentric squares keep the 1:1:3:1:1 run ratio along *any* line through
 * the centre, so this works at any rotation and under mild perspective. The ring hit on every ray
 * must be the same connected component (a closed ring), different from the core.
 *
 * A ray that leaves the image before the outer ring ends is "clipped": it may still pass on its
 * inner runs, so a finder cut by the scanner edge is still found (scored lower).
 */
import type { Blob, Components } from './components';

export interface FinderCandidate {
  /** Centre (core centroid), working-image px. */
  x: number;
  y: number;
  /** Estimated module size, px. */
  module: number;
  /** 0..1, higher = cleaner 1:1:3:1:1 profile. */
  score: number;
  coreId: number;
  ringId: number;
  clipped: boolean;
}

interface Ray {
  /** distance core→light, light→dark (ring start), dark→light (ring end); NaN if not reached */
  t1: number;
  t2: number;
  t3: number;
  ringLabel: number;
  clipped: boolean;
}

function castRay(c: Components, bin: Uint8Array, x0: number, y0: number, dx: number, dy: number, maxLen: number, coreId: number): Ray | null {
  const { width: w, height: h, labels } = c;
  const step = 0.5;
  let state = 0; // 0 in core, 1 in gap, 2 in ring
  let t1 = NaN;
  let t2 = NaN;
  let ringLabel = -1;
  for (let t = 0; t <= maxLen; t += step) {
    const x = Math.floor(x0 + dx * t);
    const y = Math.floor(y0 + dy * t);
    if (x < 0 || y < 0 || x >= w || y >= h) {
      if (state === 0) return null;
      return { t1, t2, t3: NaN, ringLabel, clipped: true };
    }
    const i = y * w + x;
    const dark = bin[i] === 1;
    if (state === 0) {
      if (!dark) {
        t1 = t;
        state = 1;
      } else if (labels[i] !== coreId) return null; // core blob must be the one we started from
    } else if (state === 1) {
      if (dark) {
        t2 = t;
        ringLabel = labels[i];
        if (ringLabel === coreId) return null;
        state = 2;
      }
    } else if (!dark) {
      return { t1, t2, t3: t, ringLabel, clipped: false };
    } else if (labels[i] !== ringLabel) return null;
  }
  return null;
}

/** Relative deviation of observed runs from expected module multiples. Lower is better. */
function runError(runs: number[], expect: number[], u: number): number {
  let e = 0;
  for (let i = 0; i < runs.length; i++) {
    const want = expect[i] * u;
    e = Math.max(e, Math.abs(runs[i] - want) / Math.max(want, 1.5));
  }
  return e;
}

export function findFinderCandidates(c: Components, bin: Uint8Array, minModule = 1.2): FinderCandidate[] {
  const out: FinderCandidate[] = [];
  const dirs = [
    [1, 0],
    [Math.SQRT1_2, Math.SQRT1_2],
    [0, 1],
    [-Math.SQRT1_2, Math.SQRT1_2],
  ];
  const seen = new Set<number>();
  for (const b of c.blobs) {
    if (!isCoreShape(b, minModule)) continue;
    const coreSide = Math.sqrt(b.area);
    const maxLen = (coreSide / 3) * 6 + 4;
    const lines: { a: Ray; b: Ray }[] = [];
    let fail = false;
    for (const [dx, dy] of dirs) {
      const ra = castRay(c, bin, b.cx, b.cy, dx, dy, maxLen, b.id);
      const rb = castRay(c, bin, b.cx, b.cy, -dx, -dy, maxLen, b.id);
      if (!ra || !rb || Number.isNaN(ra.t2) || Number.isNaN(rb.t2)) {
        fail = true;
        break;
      }
      lines.push({ a: ra, b: rb });
    }
    if (fail) continue;
    const ringIds = new Set(lines.flatMap((l) => [l.a.ringLabel, l.b.ringLabel]));
    if (ringIds.size !== 1) continue;
    const ringId = [...ringIds][0];
    let worst = 0;
    let uSum = 0;
    let uN = 0;
    let clipped = false;
    for (const { a, b: r } of lines) {
      if (!a.clipped && !r.clipped) {
        const runs = [a.t3 - a.t2, a.t2 - a.t1, a.t1 + r.t1, r.t2 - r.t1, r.t3 - r.t2];
        const u = (a.t3 + r.t3) / 7;
        worst = Math.max(worst, runError(runs, [1, 1, 3, 1, 1], u));
        uSum += u;
        uN++;
      } else {
        clipped = true;
        const full = a.clipped ? r : a;
        const cut = a.clipped ? a : r;
        if (full.clipped) {
          worst = Infinity;
          break;
        }
        const u = full.t3 / 3.5;
        const runs = [full.t3 - full.t2, full.t2 - full.t1, full.t1 + cut.t1, cut.t2 - cut.t1];
        worst = Math.max(worst, runError(runs, [1, 1, 3, 1], u));
        uSum += u;
        uN++;
      }
    }
    if (!(worst < 0.75) || uN === 0) continue;
    const module = uSum / uN;
    if (module < minModule) continue;
    if (seen.has(ringId)) continue;
    seen.add(ringId);
    out.push({
      x: b.cx,
      y: b.cy,
      module,
      score: Math.max(0, 1 - worst) * (clipped ? 0.8 : 1),
      coreId: b.id,
      ringId,
      clipped,
    });
  }
  return out;
}

function isCoreShape(b: Blob, minModule: number): boolean {
  const bw = b.maxX - b.minX + 1;
  const bh = b.maxY - b.minY + 1;
  if (bw < 3 * minModule - 1 || bh < 3 * minModule - 1) return false;
  if (Math.max(bw, bh) > 2 * Math.min(bw, bh)) return false;
  return b.area / (bw * bh) >= 0.4;
}
