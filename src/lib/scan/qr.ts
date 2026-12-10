/**
 * Sheet-code reading. jsQR on a whole page tends to lock onto our corner finders, so instead we
 * warp just the code square (located from the BL marker) into a clean, upright patch with a
 * white border and decode that. Several scales and binarisations are tried.
 */
import jsqrModule from 'jsqr';
import { decodeSheetCode } from '../../core/sheetCode';
import type { Point, SheetCodePayload } from '../../core/types';
import { sampleGray, type GrayImage } from './image';

type JsQR = (data: Uint8ClampedArray, w: number, h: number, o?: { inversionAttempts?: 'dontInvert' | 'onlyInvert' | 'attemptBoth' | 'invertFirst' }) => { data: string } | null;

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

function tryDecode(g: Uint8Array, w: number, h: number): CodeReadResult | null {
  const variants: Uint8Array[] = [g];
  const t = otsu(g);
  variants.push(g.map((v) => (v > t ? 255 : 0)));
  // Contrast stretch between the 2nd and 98th percentile.
  const sorted = Uint8Array.from(g).sort();
  const lo = sorted[Math.floor(sorted.length * 0.02)];
  const hi = sorted[Math.floor(sorted.length * 0.98)];
  if (hi - lo > 10) variants.push(g.map((v) => Math.max(0, Math.min(255, ((v - lo) * 255) / (hi - lo)))));
  for (const v of variants) {
    const rgba = toRgba(v, 8, w, h);
    const res = jsQR(rgba.data, rgba.w, rgba.h, { inversionAttempts: 'dontInvert' });
    if (res?.data) {
      const payload = decodeSheetCode(res.data);
      if (payload) return { payload, text: res.data };
    }
  }
  return null;
}

/**
 * Read the sheet code given a mapping from (provisional) sheet mm to image px and the BL
 * marker centre in the same mm frame. The mapping only needs to be locally right near BL.
 */
export function readSheetCode(gray: GrayImage, mmToPx: (x: number, y: number) => Point, bl: Point): CodeReadResult | null {
  const { dx, dy, size } = CODE_OFFSET_MM;
  for (const margin of [2.5, 1.5]) {
    const x0 = bl.x + dx - margin;
    const y0 = bl.y + dy - margin;
    for (const s of [8, 6, 10, 12]) {
      const p = renderPatch(gray, mmToPx, x0, y0, size + 2 * margin, s);
      const r = tryDecode(p.g, p.w, p.h);
      if (r) return r;
    }
  }
  return null;
}
