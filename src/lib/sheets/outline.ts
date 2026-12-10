/**
 * "Outline" source-print mode: light grey edge lines traced from a frame, so the artist
 * gets a guide without the full photo. Edge detection is DOM-free (RgbaImage in/out);
 * only `outlinePngFromBlob` needs a browser canvas for decode/encode.
 */
import type { RgbaImage } from '../../core/types';

export interface OutlineOptions {
  /** Grey level of the strongest line (0 = black, 255 = white). */
  lineGrey?: number;
}

/**
 * Smoothed Sobel edge magnitude, thresholded adaptively (from the image's own gradient
 * statistics) and mapped to soft grey lines on white. Output is opaque RGBA.
 */
export function outlineFromRgba(img: RgbaImage, opts: OutlineOptions = {}): RgbaImage {
  const { width: w, height: h, data } = img;
  const lineGrey = opts.lineGrey ?? 150;
  const n = w * h;
  // Luma (Rec. 601), alpha composited over white.
  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = data[i * 4 + 3] / 255;
    const y = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    lum[i] = y * a + 255 * (1 - a);
  }
  // Separable [1 2 1]/4 blur to suppress JPEG noise before differentiating.
  const tmp = new Float32Array(n);
  const blur = new Float32Array(n);
  const cx = (x: number) => (x < 0 ? 0 : x >= w ? w - 1 : x);
  const cy = (y: number) => (y < 0 ? 0 : y >= h ? h - 1 : y);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      tmp[y * w + x] = (lum[y * w + cx(x - 1)] + 2 * lum[y * w + x] + lum[y * w + cx(x + 1)]) / 4;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      blur[y * w + x] = (tmp[cy(y - 1) * w + x] + 2 * tmp[y * w + x] + tmp[cy(y + 1) * w + x]) / 4;

  // Sobel magnitude.
  const mag = new Float32Array(n);
  let sum = 0;
  let sumSq = 0;
  for (let y = 0; y < h; y++) {
    const y0 = cy(y - 1) * w;
    const y1 = y * w;
    const y2 = cy(y + 1) * w;
    for (let x = 0; x < w; x++) {
      const x0 = cx(x - 1);
      const x2 = cx(x + 1);
      const gx = blur[y0 + x2] + 2 * blur[y1 + x2] + blur[y2 + x2] - blur[y0 + x0] - 2 * blur[y1 + x0] - blur[y2 + x0];
      const gy = blur[y2 + x0] + 2 * blur[y2 + x] + blur[y2 + x2] - blur[y0 + x0] - 2 * blur[y0 + x] - blur[y0 + x2];
      const m = Math.hypot(gx, gy);
      mag[y1 + x] = m;
      sum += m;
      sumSq += m * m;
    }
  }
  const mean = sum / n;
  const std = Math.sqrt(Math.max(0, sumSq / n - mean * mean));
  // Adaptive band: weak gradients vanish, strong ones saturate to lineGrey.
  const lo = Math.max(40, mean + 1.5 * std);
  const hi = lo * 2;

  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const v = Math.min(1, Math.max(0, (mag[i] - lo) / (hi - lo)));
    const g = 255 - v * (255 - lineGrey);
    out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = g;
    out[i * 4 + 3] = 255;
  }
  return { width: w, height: h, data: out };
}

/** Browser only: decode an image blob, trace its outline, and return PNG bytes. */
export async function outlinePngFromBlob(blob: Blob, maxDimension = 1200): Promise<Uint8Array> {
  if (typeof createImageBitmap !== 'function') {
    throw new Error('Outline source print needs a browser canvas (createImageBitmap is unavailable).');
  }
  const bmp = await createImageBitmap(blob);
  try {
    const s = Math.min(1, maxDimension / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * s));
    const h = Math.max(1, Math.round(bmp.height * s));
    const canvas = makeCanvas(w, h);
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!ctx) throw new Error('2D canvas unavailable');
    ctx.drawImage(bmp, 0, 0, w, h);
    const src = ctx.getImageData(0, 0, w, h);
    const edges = outlineFromRgba({ width: w, height: h, data: src.data });
    ctx.putImageData(new ImageData(edges.data as Uint8ClampedArray<ArrayBuffer>, w, h), 0, 0);
    const png = await canvasToBlob(canvas, 'image/png');
    return new Uint8Array(await png.arrayBuffer());
  } finally {
    bmp.close();
  }
}

/** Browser only: re-encode any decodable image blob as PNG (for formats pdf-lib can't embed). */
export async function toPngBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof createImageBitmap !== 'function') {
    throw new Error(`Cannot embed ${blob.type || 'unknown'} images without a browser canvas; use JPEG or PNG.`);
  }
  const bmp = await createImageBitmap(blob);
  try {
    const canvas = makeCanvas(bmp.width, bmp.height);
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!ctx) throw new Error('2D canvas unavailable');
    ctx.drawImage(bmp, 0, 0);
    const png = await canvasToBlob(canvas, 'image/png');
    return new Uint8Array(await png.arrayBuffer());
  } finally {
    bmp.close();
  }
}

function makeCanvas(w: number, h: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function canvasToBlob(canvas: OffscreenCanvas | HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type, quality });
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('canvas.toBlob failed'))), type, quality));
}
