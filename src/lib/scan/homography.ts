/**
 * Projective maths. A homography is a row-major 3×3 matrix mapping (x, y, 1) → (X, Y, W).
 * Pixel convention used across the scan module: image pixel (i, j) covers [i, i+1) × [j, j+1),
 * so its centre is at (i + 0.5, j + 0.5) in continuous image coordinates.
 */
import type { Homography, Point } from '../../core/types';

export function applyH(h: Homography, x: number, y: number): Point {
  const w = h[6] * x + h[7] * y + h[8];
  return { x: (h[0] * x + h[1] * y + h[2]) / w, y: (h[3] * x + h[4] * y + h[5]) / w };
}

/** Solve A·x = b in place (Gaussian elimination, partial pivoting). Returns null if singular. */
function solveLinear(a: number[][], b: number[]): number[] | null {
  const n = b.length;
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(a[r][col]) > Math.abs(a[piv][col])) piv = r;
    if (Math.abs(a[piv][col]) < 1e-12) return null;
    [a[col], a[piv]] = [a[piv], a[col]];
    [b[col], b[piv]] = [b[piv], b[col]];
    for (let r = col + 1; r < n; r++) {
      const f = a[r][col] / a[col][col];
      if (f === 0) continue;
      for (let c = col; c < n; c++) a[r][c] -= f * a[col][c];
      b[r] -= f * b[col];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r];
    for (let c = r + 1; c < n; c++) s -= a[r][c] * x[c];
    x[r] = s / a[r][r];
  }
  return x;
}

/** Similarity normalisation (Hartley): centroid at 0, mean distance √2. */
function normaliser(pts: Point[]): Homography {
  let mx = 0;
  let my = 0;
  for (const p of pts) {
    mx += p.x;
    my += p.y;
  }
  mx /= pts.length;
  my /= pts.length;
  let d = 0;
  for (const p of pts) d += Math.hypot(p.x - mx, p.y - my);
  d /= pts.length;
  const s = d > 0 ? Math.SQRT2 / d : 1;
  return [s, 0, -s * mx, 0, s, -s * my, 0, 0, 1];
}

export function multiplyH(a: Homography, b: Homography): Homography {
  const r = new Array<number>(9).fill(0);
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) r[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
  return r as Homography;
}

export function invertH(h: Homography): Homography {
  const [a, b, c, d, e, f, g, hh, i] = h;
  const A = e * i - f * hh;
  const B = -(d * i - f * g);
  const C = d * hh - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-18) throw new Error('singular homography');
  const inv = [
    A,
    -(b * i - c * hh),
    b * f - c * e,
    B,
    a * i - c * g,
    -(a * f - c * d),
    C,
    -(a * hh - b * g),
    a * e - b * d,
  ].map((v) => v / det);
  return normalise(inv as Homography);
}

function normalise(h: Homography): Homography {
  const s = h[8];
  return Math.abs(s) > 1e-15 ? (h.map((v) => v / s) as Homography) : h;
}

/**
 * Direct linear transform: homography mapping src[i] → dst[i]. Exact for 4 points,
 * least squares (normal equations on normalised coordinates) for more. With exactly 3 points
 * the result is the affine transform through them.
 */
export function solveHomography(src: Point[], dst: Point[]): Homography {
  if (src.length !== dst.length || src.length < 3) throw new Error('need ≥3 point pairs');
  if (src.length === 3) return solveAffine(src, dst);
  const Ts = normaliser(src);
  const Td = normaliser(dst);
  const s = src.map((p) => applyH(Ts, p.x, p.y));
  const d = dst.map((p) => applyH(Td, p.x, p.y));
  // Rows: [x y 1 0 0 0 -X·x -X·y] h = X ; [0 0 0 x y 1 -Y·x -Y·y] h = Y
  const rows: number[][] = [];
  const rhs: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const { x, y } = s[i];
    const { x: X, y: Y } = d[i];
    rows.push([x, y, 1, 0, 0, 0, -X * x, -X * y]);
    rhs.push(X);
    rows.push([0, 0, 0, x, y, 1, -Y * x, -Y * y]);
    rhs.push(Y);
  }
  let A: number[][];
  let b: number[];
  if (rows.length === 8) {
    A = rows;
    b = rhs;
  } else {
    A = Array.from({ length: 8 }, (_, i) => Array.from({ length: 8 }, (_, j) => rows.reduce((acc, r) => acc + r[i] * r[j], 0)));
    b = Array.from({ length: 8 }, (_, i) => rows.reduce((acc, r, k) => acc + r[i] * rhs[k], 0));
  }
  const x = solveLinear(A, b);
  if (!x) throw new Error('degenerate point configuration');
  const hn: Homography = [x[0], x[1], x[2], x[3], x[4], x[5], x[6], x[7], 1];
  return normalise(multiplyH(invertH(Td), multiplyH(hn, Ts)));
}

export function solveAffine(src: Point[], dst: Point[]): Homography {
  const A = src.map((p) => [p.x, p.y, 1]);
  const ax = solveLinear(A.map((r) => r.slice()), dst.map((p) => p.x));
  const ay = solveLinear(A.map((r) => r.slice()), dst.map((p) => p.y));
  if (!ax || !ay) throw new Error('degenerate point configuration');
  return [ax[0], ax[1], ax[2], ay[0], ay[1], ay[2], 0, 0, 1];
}

/** Local scale (px per source unit) of h at (x, y): sqrt(|det J|). */
export function localScale(h: Homography, x: number, y: number): number {
  const e = 1e-3;
  const p = applyH(h, x, y);
  const px = applyH(h, x + e, y);
  const py = applyH(h, x, y + e);
  const det = ((px.x - p.x) * (py.y - p.y) - (px.y - p.y) * (py.x - p.x)) / (e * e);
  return Math.sqrt(Math.abs(det));
}

export function scaleH(s: number): Homography {
  return [s, 0, 0, 0, s, 0, 0, 0, 1];
}
