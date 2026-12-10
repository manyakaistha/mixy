/**
 * Sheet-code reading. jsQR on a whole page tends to lock onto our corner finders, so instead we
 * warp just the code square (located from the BL marker) into a clean, upright patch with a
 * white border and decode that. Several scales and binarisations are tried.
 */
import jsqrModule from 'jsqr';
import { decodeSheetCode } from '../../core/sheetCode';
import type { Point, SheetCodePayload } from '../../core/types';
import { sampleGray, type GrayImage } from './image';

type Corner = { x: number; y: number };
type JsQRResult = { data: string; location: { topLeftCorner: Corner; topRightCorner: Corner; bottomLeftCorner: Corner; bottomRightCorner: Corner } };
type JsQR = (data: Uint8ClampedArray, w: number, h: number, o?: { inversionAttempts?: 'dontInvert' | 'onlyInvert' | 'attemptBoth' | 'invertFirst' }) => JsQRResult | null;

// jsqr ships a webpack UMD bundle whose CommonJS export is { default: jsQR }; bundlers and Node
// disagree on how that surfaces through `import default`, so resolve it defensively.
const jsQR: JsQR = (() => {
  const m = jsqrModule as unknown as JsQR | { default: JsQR | { default: JsQR } };
  if (typeof m === 'function') return m;
  const d = m.default;
  return typeof d === 'function' ? d : d.default;
})();

/** Offsets (mm) of the code square relative to the BL marker centre — fixed by LAYOUT_V1. */
export const CODE_OFFSET_MM = { dx: 9, dy: -11, size: 16 } as const;

export interface CodeReadResult {
  payload: SheetCodePayload;
  text: string;
  /** Centre of the decoded QR in the caller's (provisional) mm frame. */
  centerMm: Point;
}

function renderPatch(gray: GrayImage, mmToPx: (x: number, y: number) => Point, x0: number, y0: number, sizeMm: number, pxPerMm: number): { w: number; h: number; g: Uint8Array } {
  const n = Math.round(sizeMm * pxPerMm);
  const g = new Uint8Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const p = mmToPx(x0 + (i + 0.5) / pxPerMm, y0 + (j + 0.5) / pxPerMm);
      g[j * n + i] = sampleGray(gray, p.x, p.y, 255);
    }
  }
  return { w: n, h: n, g };
}

function toRgba(g: Uint8Array, pad: number, w: number, h: number): { data: Uint8ClampedArray; w: number; h: number } {
  const W = w + 2 * pad;
  const H = h + 2 * pad;
  const out = new Uint8ClampedArray(W * H * 4).fill(255);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const v = g[y * w + x];
      const o = ((y + pad) * W + x + pad) * 4;
      out[o] = out[o + 1] = out[o + 2] = v;
    }
  return { data: out, w: W, h: H };
}

function otsu(g: Uint8Array): number {
  const hist = new Float64Array(256);
  for (const v of g) hist[v]++;
  const total = g.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let thr = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) {
      best = between;
      thr = t;
    }
  }
  return thr;
}

/** Separable box blur (radius r), used for unsharp masking and local means. */
function boxBlur(g: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0;
      let n = 0;
      for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++, n++) s += g[y * w + k];
      tmp[y * w + x] = s / n;
    }
  for (let x = 0; x < w; x++)
    for (let y = 0; y < h; y++) {
      let s = 0;
      let n = 0;
      for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++, n++) s += tmp[k * w + x];
      out[y * w + x] = s / n;
    }
  return out;
}

/** Unsharp mask: g + amount·(g − blur(g)), clamped. Undoes some scanner/camera softness. */
function unsharp(g: Uint8Array, w: number, h: number, r: number, amount: number): Uint8Array {
  const f = Float32Array.from(g);
  const b = boxBlur(boxBlur(f, w, h, r), w, h, r);
  return Uint8Array.from(f, (v, i) => Math.max(0, Math.min(255, v + amount * (v - b[i]))));
}

/** Local-mean binarisation with a window of ~`r` px radius. */
function localBinarize(g: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const m = boxBlur(Float32Array.from(g), w, h, r);
  return Uint8Array.from(g, (v, i) => (v > m[i] - 2 ? 255 : 0));
}

const PAD = 8;

type Variant = (g: Uint8Array, w: number, h: number, pxPerMm: number) => Uint8Array;

const raw: Variant = (g) => g;
const otsuBin: Variant = (g) => {
  const t = otsu(g);
  return g.map((v) => (v > t ? 255 : 0));
};
// A code module is ≥ ~0.48 mm; sharpen at about that scale, then (optionally) binarise locally.
const sharp =
  (amount: number, local: boolean): Variant =>
  (g, w, h, s) => {
    const u = unsharp(g, w, h, Math.max(1, Math.round(0.3 * s)), amount);
    return local ? localBinarize(u, w, h, Math.round(1.5 * s)) : u;
  };

/** Cheapest/most likely first. 'quick' is used for long-shot hypotheses. */
const VARIANTS_QUICK: Variant[] = [raw, otsuBin, sharp(1.5, true), sharp(3, true)];
const VARIANTS_FULL: Variant[] = [raw, otsuBin, sharp(1.5, false), sharp(1.5, true), sharp(3, false), sharp(3, true), sharp(6, false), sharp(6, true)];

function tryDecode(
  g: Uint8Array,
  w: number,
  h: number,
  pxPerMm: number,
  variants: Variant[],
  deadline: number,
): { payload: SheetCodePayload; text: string; center: Point } | null {
  for (const make of variants) {
    if (performance.now() > deadline) return null;
    const v = make(g, w, h, pxPerMm);
    const rgba = toRgba(v, PAD, w, h);
    const res = jsQR(rgba.data, rgba.w, rgba.h, { inversionAttempts: 'dontInvert' });
    if (res?.data) {
      const payload = decodeSheetCode(res.data);
      if (payload) {
        const L = res.location;
        const cx = (L.topLeftCorner.x + L.topRightCorner.x + L.bottomLeftCorner.x + L.bottomRightCorner.x) / 4 - PAD;
        const cy = (L.topLeftCorner.y + L.topRightCorner.y + L.bottomLeftCorner.y + L.bottomRightCorner.y) / 4 - PAD;
        return { payload, text: res.data, center: { x: cx, y: cy } };
      }
    }
  }
  return null;
}

export interface ReadOptions {
  /** 'full' tries 2 margins × 4 scales × 8 preprocessings; 'quick' 1 × 1 × 4. */
  level?: 'full' | 'quick';
  /** performance.now() timestamp after which no more decode attempts are made. */
  deadline?: number;
}

/**
 * Read the sheet code given a mapping from (provisional) sheet mm to image px and the BL
 * marker centre in the same mm frame. The mapping only needs to be locally right near BL.
 */
export function readSheetCode(gray: GrayImage, mmToPx: (x: number, y: number) => Point, bl: Point, opts: ReadOptions = {}): CodeReadResult | null {
  const { dx, dy, size } = CODE_OFFSET_MM;
  const quick = opts.level === 'quick';
  const deadline = opts.deadline ?? Infinity;
  for (const margin of quick ? [2.5] : [2.5, 1.5]) {
    const x0 = bl.x + dx - margin;
    const y0 = bl.y + dy - margin;
    for (const s of quick ? [8] : [8, 6, 10, 12]) {
      if (performance.now() > deadline) return null;
      const p = renderPatch(gray, mmToPx, x0, y0, size + 2 * margin, s);
      const r = tryDecode(p.g, p.w, p.h, s, quick ? VARIANTS_QUICK : VARIANTS_FULL, deadline);
      if (r) return { payload: r.payload, text: r.text, centerMm: { x: x0 + r.center.x / s, y: y0 + r.center.y / s } };
    }
  }
  return null;
}
