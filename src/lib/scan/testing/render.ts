/**
 * Synthetic sheet renderer + scan-damage pipeline (DOM-free) for testing the scan module.
 *
 * `renderSheet` rasterises `layoutFromGeometry(payload.geometry)` exactly like the printer is
 * specified to: QR-style finders at TL/TR/BL, a solid square at BR, the sheet code as a QR
 * (qrcode-generator, type 0, 'M', Alphanumeric) inside `layout.code`, thin grey cell borders,
 * frame labels and caption "text", plus distinct per-slot artwork that fills each cell and is not
 * symmetric under 180° rotation. Optional adversarial artwork adds fake finders inside cells and
 * dark strokes running over the cell borders.
 *
 * `damageScan` then puts the page through a simulated scanner/phone: rotation, scale, perspective
 * corner jitter, translation onto a (possibly smaller = clipping) bed, Gaussian blur, noise and
 * brightness/contrast changes, and returns the exact page-px → image-px homography as ground truth.
 */
import qrcode from 'qrcode-generator';
import { layoutFromGeometry } from '../../../core/layout';
import { encodeSheetCode } from '../../../core/sheetCode';
import type { Homography, Point, RgbaImage, SheetCodePayload } from '../../../core/types';
import { applyH, invertH, solveHomography } from '../homography';

// ───────────── RNG ─────────────

export type Rng = () => number;

export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function gaussian(rng: Rng): number {
  const u = Math.max(1e-12, rng());
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// ───────────── raster helpers ─────────────

type RGB = [number, number, number];

export function blankImage(width: number, height: number, rgb: RGB = [255, 255, 255]): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = rgb[0];
    data[i + 1] = rgb[1];
    data[i + 2] = rgb[2];
    data[i + 3] = 255;
  }
  return { width, height, data };
}

/**
 * Paint a shape given as an inside-test in mm over a mm bounding box, anti-aliased by s×s
 * supersampling. `colour` may be a function of (xMm, yMm) for textured fills.
 */
function paint(img: RgbaImage, pxPerMm: number, bx: number, by: number, bw: number, bh: number, inside: (x: number, y: number) => boolean, colour: RGB | ((x: number, y: number) => RGB), ss = 3): void {
  const x0 = Math.max(0, Math.floor(bx * pxPerMm));
  const y0 = Math.max(0, Math.floor(by * pxPerMm));
  const x1 = Math.min(img.width, Math.ceil((bx + bw) * pxPerMm));
  const y1 = Math.min(img.height, Math.ceil((by + bh) * pxPerMm));
  const d = img.data;
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      let n = 0;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sy = 0; sy < ss; sy++)
        for (let sx = 0; sx < ss; sx++) {
          const xm = (px + (sx + 0.5) / ss) / pxPerMm;
          const ym = (py + (sy + 0.5) / ss) / pxPerMm;
          if (!inside(xm, ym)) continue;
          n++;
          const c = typeof colour === 'function' ? colour(xm, ym) : colour;
          r += c[0];
          g += c[1];
          b += c[2];
        }
      if (!n) continue;
      const a = n / (ss * ss);
      const o = (py * img.width + px) * 4;
      d[o] = d[o] * (1 - a) + (r / n) * a;
      d[o + 1] = d[o + 1] * (1 - a) + (g / n) * a;
      d[o + 2] = d[o + 2] * (1 - a) + (b / n) * a;
    }
  }
}

const BLACK: RGB = [20, 20, 22];

function finderInside(cx: number, cy: number, size: number) {
  const m = size / 7;
  return (x: number, y: number) => {
    const d = Math.max(Math.abs(x - cx), Math.abs(y - cy)) / m; // Chebyshev distance in modules
    return d < 1.5 || (d >= 2.5 && d < 3.5);
  };
}

/** QR module matrix exactly as the printer makes it: type 0 (auto), level M, Alphanumeric. */
export function qrMatrix(code: string): boolean[][] {
  const qr = qrcode(0, 'M');
  qr.addData(code, 'Alphanumeric');
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c)));
}

// ───────────── per-slot artwork ─────────────

/** Deterministic, slot-unique, rotation-asymmetric artwork colour at (u, v) ∈ [0,1]². */
export function cellArt(slot: number, salt: number): (u: number, v: number) => RGB {
  const rng = mulberry32(slot * 7919 + salt * 104729 + 17);
  const gx = 6;
  const gy = 5;
  const blocks: RGB[] = Array.from({ length: gx * gy }, () => {
    const dark = rng() < 0.3;
    const base = dark ? 30 + rng() * 60 : 120 + rng() * 120;
    return [base + rng() * 60 - 30, base + rng() * 60 - 30, base + rng() * 60 - 30].map((v) => Math.max(0, Math.min(255, v))) as RGB;
  });
  const discU = 0.15 + rng() * 0.3; // disc always in the left/top part → asymmetric under 180°
  const discV = 0.15 + rng() * 0.3;
  const discR = 0.1 + rng() * 0.08;
  const discC: RGB = [rng() * 255, rng() * 255, rng() * 255];
  const bits = slot + 1; // binary "barcode" stripe at the bottom: unique per slot
  return (u0, v0) => {
    const u = Math.min(0.9999, Math.max(0, u0));
    const v = Math.min(0.9999, Math.max(0, v0));
    if (v > 0.86) {
      const k = Math.floor(u * 8);
      return (bits >> k) & 1 ? [10, 10, 10] : [245, 245, 245];
    }
    const du = u - discU;
    const dv = (v - discV) * 1.4;
    if (du * du + dv * dv < discR * discR) return discC;
    const bi = Math.min(gx - 1, Math.floor(u * gx));
    const bj = Math.max(0, Math.min(gy - 1, Math.floor((v / 0.86) * gy)));
    return blocks[bj * gx + bi];
  };
}

export interface RenderOptions {
  payload: SheetCodePayload;
  dpi: number;
  /** Quiet zone of the code QR in modules inside the 16 mm square (printer spec: ≥ 2). */
  quietModules?: number;
  /** Adversarial artwork: fake finders in cells + strokes across borders. */
  adversarial?: boolean;
  /** Seed for artwork variation. */
  salt?: number;
  /** Fill each cell with artwork (true) or leave blank. */
  art?: boolean;
}

export interface RenderedSheet {
  image: RgbaImage;
  pxPerMm: number;
  code: string;
}

export function renderSheet(opts: RenderOptions): RenderedSheet {
  const { payload, dpi } = opts;
  const q = opts.quietModules ?? 2;
  const salt = opts.salt ?? 0;
  const layout = layoutFromGeometry(payload.geometry);
  const { pageWidthMm: W, pageHeightMm: H } = payload.geometry;
  const k = dpi / 25.4;
  const img = blankImage(Math.round(W * k), Math.round(H * k), [252, 251, 248]);
  const rng = mulberry32(salt * 31 + 5);

  // Cell artwork, then border.
  for (const c of layout.cells) {
    if (opts.art !== false) {
      const art = cellArt(c.slot, salt);
      paint(img, k, c.x, c.y, c.width, c.height, () => true, (x, y) => art((x - c.x) / c.width, (y - c.y) / c.height), 1);
    }
    const bw = 0.25;
    const border: RGB = [150, 150, 150];
    paint(img, k, c.x - bw, c.y - bw, c.width + 2 * bw, c.height + 2 * bw, (x, y) => !(x > c.x && x < c.x + c.width && y > c.y && y < c.y + c.height), border);
    // Frame-number label: a few small glyph-like dark bars.
    const lb = c.label;
    for (let i = 0; i < 4; i++) {
      const gx = lb.x + lb.width / 2 - 6 + i * 3.2;
      paint(img, k, gx, lb.y + 1, 2.2, 2.4, (x, y) => !(x > gx + 0.5 && x < gx + 1.7 && y > lb.y + 1.5 && y < lb.y + 2.9), [60, 60, 60]);
    }
  }

  if (opts.adversarial) {
    for (const c of layout.cells) {
      // A fake finder (same size as the real ones) and a solid square inside some cells.
      if (rng() < 0.6) {
        const s = 10;
        const fx = c.x + 3 + rng() * Math.max(0, c.width - s - 6) + s / 2;
        const fy = c.y + 3 + rng() * Math.max(0, c.height * 0.8 - s - 6) + s / 2;
        paint(img, k, fx - s / 2 - 1.5, fy - s / 2 - 1.5, s + 3, s + 3, () => true, [250, 250, 250]);
        paint(img, k, fx - s / 2, fy - s / 2, s, s, finderInside(fx, fy, s), BLACK);
      }
      if (rng() < 0.5) {
        const s = (10 * 3) / 7;
        const sx = c.x + 2 + rng() * (c.width - s - 4);
        const sy = c.y + 2 + rng() * (c.height * 0.8 - s - 4);
        paint(img, k, sx - 1.5, sy - 1.5, s + 3, s + 3, () => true, [250, 250, 250]);
        paint(img, k, sx, sy, s, s, () => true, BLACK);
      }
      // Paint strokes that run over the border into the gutter.
      for (let i = 0; i < 2; i++) {
        const ax = c.x + rng() * c.width;
        const ay = c.y + rng() * c.height * 0.8;
        const ang = rng() * Math.PI * 2;
        const len = 15 + rng() * 25;
        const bx = ax + Math.cos(ang) * len;
        const by = ay + Math.sin(ang) * len;
        const r = 0.8 + rng() * 1.5;
        const col: RGB = [rng() * 80, rng() * 80, rng() * 80];
        paint(
          img,
          k,
          Math.min(ax, bx) - r,
          Math.min(ay, by) - r,
          Math.abs(bx - ax) + 2 * r,
          Math.abs(by - ay) + 2 * r,
          (x, y) => segDist(x, y, ax, ay, bx, by) < r,
          col,
          2,
        );
      }
    }
  }

  // Markers.
  for (const m of layout.markers) {
    const h = m.size / 2;
    if (m.kind === 'finder') paint(img, k, m.cx - h, m.cy - h, m.size, m.size, finderInside(m.cx, m.cy, m.size), BLACK);
    else paint(img, k, m.cx - h, m.cy - h, m.size, m.size, () => true, BLACK);
  }

  // Sheet code.
  const code = encodeSheetCode(payload);
  const mat = qrMatrix(code);
  const n = mat.length;
  const mod = layout.code.width / (n + 2 * q);
  const ox = layout.code.x + q * mod;
  const oy = layout.code.y + q * mod;
  paint(
    img,
    k,
    ox,
    oy,
    n * mod,
    n * mod,
    (x, y) => {
      const c = Math.floor((x - ox) / mod);
      const r = Math.floor((y - oy) / mod);
      return r >= 0 && c >= 0 && r < n && c < n && mat[r][c];
    },
    BLACK,
    4,
  );

  // Caption: rows of glyph-like bars.
  const cap = layout.caption;
  for (let line = 0; line < 3; line++) {
    let x = cap.x;
    const y = cap.y + 2 + line * 4.5;
    while (x < cap.x + Math.min(cap.width, 90)) {
      const w = 1 + rng() * 2;
      paint(img, k, x, y, w, 2.6, () => true, [70, 70, 70]);
      x += w + 0.6 + (rng() < 0.15 ? 2 : 0);
    }
  }

  return { image: img, pxPerMm: k, code };
}

function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const vx = bx - ax;
  const vy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy)));
  return Math.hypot(px - ax - t * vx, py - ay - t * vy);
}

// ───────────── scan damage ─────────────

export interface DamageOptions {
  /** Total rotation in degrees (e.g. 180 + 3.5). Positive = clockwise on screen. */
  rotationDeg: number;
  scale: number;
  /** Independent corner jitter as a fraction of the page's dimensions (0.04 = 4%). */
  perspective: number;
  /** Bed size as a multiple of the page's (rotated, scaled) bounding box; <1 clips. Default 1.12. */
  bedFactor?: number;
  /** Explicit bed size in px (overrides bedFactor), e.g. to mimic a fixed scanner bed that clips. */
  bedSize?: { width: number; height: number };
  /** Extra translation of the page centre on the bed, px. */
  offset?: Point;
  bedColour?: RGB;
  blurSigma: number;
  noiseSigma: number;
  brightness: number;
  contrast: number;
  /** Uneven lighting: brightness falls off linearly by this fraction across the image (0..1). */
  shading?: number;
  /** Direction of the shading gradient, radians. */
  shadingAngle?: number;
}

export interface DamagedScan {
  image: RgbaImage;
  /** page px (continuous) → image px (continuous) */
  pageToImage: Homography;
}

export function damageScan(page: RgbaImage, o: DamageOptions, rng: Rng): DamagedScan {
  const Wp = page.width;
  const Hp = page.height;
  const th = (o.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(th);
  const sin = Math.sin(th);
  const corners: Point[] = [
    { x: 0, y: 0 },
    { x: Wp, y: 0 },
    { x: Wp, y: Hp },
    { x: 0, y: Hp },
  ];
  const rot = corners.map((p) => {
    const x = (p.x - Wp / 2) * o.scale;
    const y = (p.y - Hp / 2) * o.scale;
    return { x: x * cos - y * sin, y: x * sin + y * cos };
  });
  const jx = o.perspective * Wp * o.scale;
  const jy = o.perspective * Hp * o.scale;
  const jit = rot.map((p) => ({ x: p.x + (rng() * 2 - 1) * jx, y: p.y + (rng() * 2 - 1) * jy }));
  const minX = Math.min(...jit.map((p) => p.x));
  const maxX = Math.max(...jit.map((p) => p.x));
  const minY = Math.min(...jit.map((p) => p.y));
  const maxY = Math.max(...jit.map((p) => p.y));
  const f = o.bedFactor ?? 1.12;
  const bw = o.bedSize?.width ?? Math.round((maxX - minX) * f);
  const bh = o.bedSize?.height ?? Math.round((maxY - minY) * f);
  const cx = o.bedSize ? bw / 2 : bw / 2 - (minX + maxX) / 2;
  const cy = o.bedSize ? bh / 2 : bh / 2 - (minY + maxY) / 2;
  const dst = jit.map((p) => ({ x: p.x + cx + (o.offset?.x ?? 0), y: p.y + cy + (o.offset?.y ?? 0) }));
  const H = solveHomography(corners, dst);
  const Hinv = invertH(H);
  const bed = o.bedColour ?? [236, 233, 226];

  // Inverse warp with bilinear sampling (3 channels, float).
  const n = bw * bh;
  const R = new Float32Array(n);
  const G = new Float32Array(n);
  const B = new Float32Array(n);
  const src = page.data;
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const p = applyH(Hinv, x + 0.5, y + 0.5);
      const fx = p.x - 0.5;
      const fy = p.y - 0.5;
      const i = y * bw + x;
      if (p.x < 0 || p.y < 0 || p.x >= Wp || p.y >= Hp) {
        R[i] = bed[0];
        G[i] = bed[1];
        B[i] = bed[2];
        continue;
      }
      const x0 = Math.max(0, Math.min(Wp - 2, Math.floor(fx)));
      const y0 = Math.max(0, Math.min(Hp - 2, Math.floor(fy)));
      const ax = Math.max(0, Math.min(1, fx - x0));
      const ay = Math.max(0, Math.min(1, fy - y0));
      const o00 = (y0 * Wp + x0) * 4;
      const o10 = o00 + 4;
      const o01 = o00 + Wp * 4;
      const o11 = o01 + 4;
      const w00 = (1 - ax) * (1 - ay);
      const w10 = ax * (1 - ay);
      const w01 = (1 - ax) * ay;
      const w11 = ax * ay;
      R[i] = src[o00] * w00 + src[o10] * w10 + src[o01] * w01 + src[o11] * w11;
      G[i] = src[o00 + 1] * w00 + src[o10 + 1] * w10 + src[o01 + 1] * w01 + src[o11 + 1] * w11;
      B[i] = src[o00 + 2] * w00 + src[o10 + 2] * w10 + src[o01 + 2] * w01 + src[o11 + 2] * w11;
    }
  }
  if (o.blurSigma > 0.05) for (const ch of [R, G, B]) gaussianBlur(ch, bw, bh, o.blurSigma);
  const out = new Uint8ClampedArray(n * 4);
  const sh = o.shading ?? 0;
  const sa = Math.cos(o.shadingAngle ?? 0);
  const sb = Math.sin(o.shadingAngle ?? 0);
  const span = Math.abs(sa) * bw + Math.abs(sb) * bh;
  const c0 = Math.min(0, sa * bw) + Math.min(0, sb * bh);
  for (let i = 0; i < n; i++) {
    const noise = o.noiseSigma > 0 ? gaussian(rng) * o.noiseSigma : 0;
    const light = sh > 0 ? 1 - (sh * (sa * (i % bw) + sb * Math.floor(i / bw) - c0)) / span : 1;
    const o4 = i * 4;
    out[o4] = ((R[i] - 128) * o.contrast + 128 + o.brightness) * light + noise;
    out[o4 + 1] = ((G[i] - 128) * o.contrast + 128 + o.brightness) * light + noise;
    out[o4 + 2] = ((B[i] - 128) * o.contrast + 128 + o.brightness) * light + noise;
    out[o4 + 3] = 255;
  }
  return { image: { width: bw, height: bh, data: out }, pageToImage: H };
}

export function gaussianBlur(ch: Float32Array, w: number, h: number, sigma: number): void {
  const r = Math.ceil(sigma * 3);
  const k = new Float32Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) s += k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma));
  for (let i = 0; i < k.length; i++) k[i] /= s;
  const tmp = new Float32Array(Math.max(w, h));
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let i = -r; i <= r; i++) acc += ch[row + Math.min(w - 1, Math.max(0, x + i))] * k[i + r];
      tmp[x] = acc;
    }
    ch.set(tmp.subarray(0, w), row);
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      let acc = 0;
      for (let i = -r; i <= r; i++) acc += ch[Math.min(h - 1, Math.max(0, y + i)) * w + x] * k[i + r];
      tmp[y] = acc;
    }
    for (let y = 0; y < h; y++) ch[y * w + x] = tmp[y];
  }
}

/** Rotate an image by a multiple of 90° clockwise (exact, no resampling). */
export function rotate90(img: RgbaImage, quarterTurns: number): RgbaImage {
  const q = ((quarterTurns % 4) + 4) % 4;
  if (q === 0) return img;
  const { width: w, height: h, data } = img;
  const W = q % 2 ? h : w;
  const H = q % 2 ? w : h;
  const out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let X: number;
      let Y: number;
      if (q === 1) [X, Y] = [h - 1 - y, x];
      else if (q === 2) [X, Y] = [w - 1 - x, h - 1 - y];
      else [X, Y] = [y, w - 1 - x];
      const s = (y * w + x) * 4;
      const d = (Y * W + X) * 4;
      out[d] = data[s];
      out[d + 1] = data[s + 1];
      out[d + 2] = data[s + 2];
      out[d + 3] = data[s + 3];
    }
  return { width: W, height: H, data: out };
}
