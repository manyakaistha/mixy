/** DOM-free pixel helpers: grayscale, box downsampling, adaptive threshold, bilinear sampling. */
import type { RgbaImage } from '../../core/types';

export interface GrayImage {
  width: number;
  height: number;
  data: Uint8Array;
}

/** Rec.601 luma, integer approximation. */
export function toGray(img: RgbaImage): GrayImage {
  const { width, height, data } = img;
  const out = new Uint8Array(width * height);
  for (let i = 0, j = 0; i < out.length; i++, j += 4) {
    out[i] = (data[j] * 77 + data[j + 1] * 150 + data[j + 2] * 29) >> 8;
  }
  return { width, height, data: out };
}

/** Box-average downsample by an integer factor k. Output pixel i covers input [k·i, k·i + k). */
export function downsample(g: GrayImage, k: number): GrayImage {
  if (k <= 1) return g;
  const w = Math.floor(g.width / k);
  const h = Math.floor(g.height / k);
  const out = new Uint8Array(w * h);
  const acc = new Uint32Array(w);
  const kk = k * k;
  for (let y = 0; y < h; y++) {
    acc.fill(0);
    for (let dy = 0; dy < k; dy++) {
      const row = (y * k + dy) * g.width;
      for (let x = 0; x < w; x++) {
        let s = 0;
        const base = row + x * k;
        for (let dx = 0; dx < k; dx++) s += g.data[base + dx];
        acc[x] += s;
      }
    }
    for (let x = 0; x < w; x++) out[y * w + x] = Math.round(acc[x] / kk);
  }
  return { width: w, height: h, data: out };
}

/**
 * Bradley–Roth adaptive threshold using an integral image. A pixel is dark (1) when it is
 * more than `t` below the mean of the window × window box around it.
 */
export function adaptiveThreshold(g: GrayImage, window: number, t = 0.15): Uint8Array {
  const { width: w, height: h, data } = g;
  const W = w + 1;
  const integral = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    for (let x = 0; x < w; x++) {
      rowSum += data[y * w + x];
      integral[(y + 1) * W + x + 1] = integral[y * W + x + 1] + rowSum;
    }
  }
  const out = new Uint8Array(w * h);
  const r = Math.max(1, Math.floor(window / 2));
  const k = 1 - t;
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w, x + r + 1);
      const count = (x1 - x0) * (y1 - y0);
      const sum = integral[y1 * W + x1] - integral[y0 * W + x1] - integral[y1 * W + x0] + integral[y0 * W + x0];
      out[y * w + x] = data[y * w + x] * count < sum * k ? 1 : 0;
    }
  }
  return out;
}

/** Bilinear gray sample at continuous coords (pixel centres at i + 0.5). Out of bounds → `fill`. */
export function sampleGray(g: GrayImage, x: number, y: number, fill = 255): number {
  const fx = x - 0.5;
  const fy = y - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  if (x0 < -1 || y0 < -1 || x0 >= g.width || y0 >= g.height) return fill;
  const ax = fx - x0;
  const ay = fy - y0;
  const w = g.width;
  const h = g.height;
  const at = (xx: number, yy: number) => (xx < 0 || yy < 0 || xx >= w || yy >= h ? fill : g.data[yy * w + xx]);
  const a = at(x0, y0);
  const b = at(x0 + 1, y0);
  const c = at(x0, y0 + 1);
  const d = at(x0 + 1, y0 + 1);
  return (a * (1 - ax) + b * ax) * (1 - ay) + (c * (1 - ax) + d * ax) * ay;
}
