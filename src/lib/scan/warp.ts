/** Perspective-correct cell extraction: bilinear inverse warp of each cell rect. */
import { layoutFromGeometry } from '../../core/layout';
import type { Homography, Rect, RgbaImage, SheetCodePayload, SheetDetection } from '../../core/types';
import { localScale } from './homography';

export const MAX_PX_PER_MM = 12;

/** The scan's own resolution (px per mm) at the sheet centre, from the homography. */
export function scanPxPerMm(h: Homography, pageWidthMm: number, pageHeightMm: number): number {
  return localScale(h, pageWidthMm / 2, pageHeightMm / 2);
}

/** Warp an arbitrary sheet-mm rect into an upright RGBA image at `pxPerMm`. */
export function warpRect(image: RgbaImage, h: Homography, rect: Rect, pxPerMm: number, fill: [number, number, number] = [255, 255, 255]): RgbaImage {
  const w = Math.max(1, Math.round(rect.width * pxPerMm));
  const hh = Math.max(1, Math.round(rect.height * pxPerMm));
  const out = new Uint8ClampedArray(w * hh * 4);
  const src = image.data;
  const W = image.width;
  const H = image.height;
  const sx = rect.width / w;
  const sy = rect.height / hh;
  const [h0, h1, h2, h3, h4, h5, h6, h7, h8] = h;
  for (let j = 0; j < hh; j++) {
    const my = rect.y + (j + 0.5) * sy;
    for (let i = 0; i < w; i++) {
      const mx = rect.x + (i + 0.5) * sx;
      const iw = 1 / (h6 * mx + h7 * my + h8);
      const fx = (h0 * mx + h1 * my + h2) * iw - 0.5;
      const fy = (h3 * mx + h4 * my + h5) * iw - 0.5;
      const o = (j * w + i) * 4;
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      if (x0 < 0 || y0 < 0 || x0 >= W - 1 || y0 >= H - 1) {
        // Edge / outside: clamp-sample if just at the border, else fill.
        if (fx < -1 || fy < -1 || fx > W || fy > H) {
          out[o] = fill[0];
          out[o + 1] = fill[1];
          out[o + 2] = fill[2];
          out[o + 3] = 255;
          continue;
        }
        const cx = Math.min(W - 1, Math.max(0, Math.round(fx)));
        const cy = Math.min(H - 1, Math.max(0, Math.round(fy)));
        const p = (cy * W + cx) * 4;
        out[o] = src[p];
        out[o + 1] = src[p + 1];
        out[o + 2] = src[p + 2];
        out[o + 3] = 255;
        continue;
      }
      const ax = fx - x0;
      const ay = fy - y0;
      const p00 = (y0 * W + x0) * 4;
      const p10 = p00 + 4;
      const p01 = p00 + W * 4;
      const p11 = p01 + 4;
      const w00 = (1 - ax) * (1 - ay);
      const w10 = ax * (1 - ay);
      const w01 = (1 - ax) * ay;
      const w11 = ax * ay;
      out[o] = src[p00] * w00 + src[p10] * w10 + src[p01] * w01 + src[p11] * w11;
      out[o + 1] = src[p00 + 1] * w00 + src[p10 + 1] * w10 + src[p01 + 1] * w01 + src[p11 + 1] * w11;
      out[o + 2] = src[p00 + 2] * w00 + src[p10 + 2] * w10 + src[p01 + 2] * w01 + src[p11 + 2] * w11;
      out[o + 3] = 255;
    }
  }
  return { width: w, height: hh, data: out };
}

export function warpCellsImpl(
  image: RgbaImage,
  detection: SheetDetection & { payload: SheetCodePayload },
  opts: { insetMm?: number; pxPerMm?: number } = {},
): { slot: number; image: RgbaImage }[] {
  const insetMm = opts.insetMm ?? 0.8;
  const geometry = detection.payload.geometry;
  const layout = layoutFromGeometry(geometry);
  const pxPerMm = opts.pxPerMm ?? Math.min(MAX_PX_PER_MM, scanPxPerMm(detection.homography, geometry.pageWidthMm, geometry.pageHeightMm));
  return layout.cells.map((c) => ({
    slot: c.slot,
    image: warpRect(
      image,
      detection.homography,
      { x: c.x + insetMm, y: c.y + insetMm, width: Math.max(0.1, c.width - 2 * insetMm), height: Math.max(0.1, c.height - 2 * insetMm) },
      pxPerMm,
    ),
  }));
}
