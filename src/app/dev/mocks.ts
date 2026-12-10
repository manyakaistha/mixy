/**
 * DEV MOCKS — active only with `?mock=1` (see ../services.ts).
 * Same signatures as the real modules, so the whole flow can be exercised before they land:
 *   video   – frames are canvas-drawn numbered tiles (real frames if the browser can decode the clip)
 *   sheets  – a tiny valid PDF
 *   scan    – one ok page, one with an unreadable code and one with no sheet found; real 4-point
 *             homography + perspective warp so the manual corner editor genuinely works
 *   export  – real timeline expansion + compositing; frames go to a real zip (fflate), video is a stub blob
 */
import { zipSync } from 'fflate';
import { layoutFromGeometry, planSheets } from '../../core/layout';
import { DEFAULT_SHEET } from '../../core/defaults';
import type {
  ExtractionSettings,
  FramesExportSettings,
  Homography,
  MarkerCorner,
  Point,
  RgbaImage,
  ScannedFrame,
  SheetCodePayload,
  SheetDetection,
  SheetGeometry,
  SheetLayout,
  SourceFrame,
  Timeline,
  VideoExportSettings,
  VideoInfo,
} from '../../core/types';
import type { TaskOptions } from '../../lib/notImplemented';
import { projectAspect, useProject } from '../../lib/store';
import type { Services } from '../services';
import { canvasToBlob, fitRect, rgbaToBlob } from '../imageUtils';
import type { Capabilities, ExportInput, FramesDestination } from '../../lib/export/index';
import type { PageResult, ScanPage } from '../../lib/scan/index';
import type { SheetsPdfInput } from '../../lib/sheets/index';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function checkAbort(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
}

function makeCanvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = Math.round(w);
  c.height = Math.round(h);
  return { c, ctx: c.getContext('2d')! };
}

// ───────────────────────────── video ─────────────────────────────

const probeCache = new WeakMap<Blob, Promise<{ info: VideoInfo; el: HTMLVideoElement | null }>>();

function openVideo(file: Blob) {
  let p = probeCache.get(file);
  if (!p) {
    p = new Promise((resolve) => {
      const el = document.createElement('video');
      el.muted = true;
      el.preload = 'auto';
      el.src = URL.createObjectURL(file);
      const fallback = { durationSec: 4, width: 640, height: 360, aspect: 16 / 9, nativeFps: 30 };
      const timer = setTimeout(() => resolve({ info: fallback, el: null }), 2500);
      el.onloadedmetadata = () => {
        clearTimeout(timer);
        const w = el.videoWidth || 640;
        const h = el.videoHeight || 360;
        const d = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 4;
        resolve({ info: { durationSec: d, width: w, height: h, aspect: w / h, nativeFps: 30 }, el: el.videoWidth ? el : null });
      };
      el.onerror = () => {
        clearTimeout(timer);
        resolve({ info: fallback, el: null });
      };
    });
    probeCache.set(file, p);
  }
  return p;
}

async function probeVideo(file: Blob): Promise<VideoInfo> {
  await sleep(250);
  return (await openVideo(file)).info;
}

function plannedFrameTimes(info: VideoInfo, s: ExtractionSettings): number[] {
  const start = Math.max(0, Math.min(s.startSec, info.durationSec));
  const end = Math.max(start, Math.min(s.endSec ?? info.durationSec, info.durationSec));
  const span = end - start;
  if (span <= 0) return [];
  if (s.mode === 'count') {
    const n = Math.max(1, Math.round(s.count));
    return Array.from({ length: n }, (_, i) => start + ((i + 0.5) * span) / n);
  }
  const n = Math.max(1, Math.floor(span * s.fps + 1e-6));
  return Array.from({ length: n }, (_, i) => start + i / s.fps);
}

function seek(el: HTMLVideoElement, t: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 1500);
    el.onseeked = () => {
      clearTimeout(timer);
      resolve(true);
    };
    el.currentTime = t;
  });
}

function drawTile(ctx: CanvasRenderingContext2D, w: number, h: number, index: number, t: number) {
  const hue = (index * 23) % 360;
  ctx.fillStyle = `hsl(${hue} 28% 86%)`;
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = `hsl(${hue} 30% 70%)`;
  ctx.lineWidth = Math.max(1, w / 300);
  for (let x = 0; x < w; x += w / 16) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  // a ball that travels, so playback shows motion
  const phase = (index % 24) / 23;
  const bx = w * (0.15 + 0.7 * phase);
  const by = h * (0.62 - 0.35 * Math.sin(phase * Math.PI));
  ctx.fillStyle = `hsl(${hue} 70% 45%)`;
  ctx.beginPath();
  ctx.arc(bx, by, h * 0.12, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#1c1a16';
  ctx.font = `600 ${Math.round(h * 0.2)}px ui-monospace, Menlo, monospace`;
  ctx.textBaseline = 'top';
  ctx.fillText(String(index + 1).padStart(3, '0'), w * 0.05, h * 0.06);
  ctx.font = `${Math.round(h * 0.08)}px ui-monospace, Menlo, monospace`;
  ctx.fillText(`${t.toFixed(2)}s`, w * 0.05, h * 0.3);
}

async function extractFrames(
  file: Blob,
  settings: ExtractionSettings,
  opts: TaskOptions & { onFrame?: (f: SourceFrame) => void } = {},
): Promise<SourceFrame[]> {
  const { info, el } = await openVideo(file);
  const times = plannedFrameTimes(info, settings);
  const scale = Math.min(1, settings.maxDimension / Math.max(info.width, info.height));
  // Keep mock frames small; thumbnails are all the UI needs.
  const w = Math.round(Math.min(info.width * scale, info.aspect >= 1 ? 480 : 480 * info.aspect));
  const h = Math.round(w / info.aspect);
  const out: SourceFrame[] = [];
  for (let i = 0; i < times.length; i++) {
    checkAbort(opts.signal);
    const { c, ctx } = makeCanvas(w, h);
    let drew = false;
    if (el && (await seek(el, times[i]))) {
      try {
        ctx.drawImage(el, 0, 0, w, h);
        drew = ctx.getImageData(w >> 1, h >> 1, 1, 1).data[3] > 0;
      } catch {
        drew = false;
      }
    }
    if (!drew) {
      drawTile(ctx, w, h, i, times[i]);
      await sleep(12);
    }
    const blob = await canvasToBlob(c, 'image/jpeg', 0.85);
    const f: SourceFrame = { index: i, timeSec: times[i], blob, width: w, height: h };
    out.push(f);
    opts.onFrame?.(f);
    opts.onProgress?.({ phase: 'Extracting', done: i + 1, total: times.length });
  }
  return out;
}

// ───────────────────────────── sheets ─────────────────────────────

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

function sheetCodeMatrix(code: string): boolean[][] {
  const n = 25;
  let seed = hash(code);
  const rnd = () => ((seed = Math.imul(seed ^ (seed >>> 15), 2246822507) >>> 0) % 1000) / 1000;
  const m = Array.from({ length: n }, () => Array.from({ length: n }, () => rnd() > 0.5));
  const finder = (r0: number, c0: number) => {
    for (let r = 0; r < 7; r++)
      for (let c = 0; c < 7; c++) {
        const edge = r === 0 || r === 6 || c === 0 || c === 6;
        const core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        m[r0 + r][c0 + c] = edge || core;
      }
  };
  finder(0, 0);
  finder(0, n - 7);
  finder(n - 7, 0);
  return m;
}

function tinyPdf(pages: number, title: string): Uint8Array {
  const objs: string[] = [];
  const kids = Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(' ');
  objs.push('<< /Type /Catalog /Pages 2 0 R >>');
  objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`);
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  for (let i = 0; i < pages; i++) {
    const text = `BT /F1 14 Tf 40 800 Td (${title.replace(/[()\\]/g, '')} - mock sheet ${i + 1}/${pages}) Tj ET`;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`);
    objs.push(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
  }
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) body += `${String(off).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}

async function generateSheetsPdf(input: SheetsPdfInput, opts: TaskOptions = {}): Promise<Uint8Array> {
  const n = input.plan.sheetCount;
  for (let i = 0; i < n; i++) {
    checkAbort(opts.signal);
    await sleep(60);
    opts.onProgress?.({ phase: 'Drawing sheets', done: i + 1, total: n });
  }
  return tinyPdf(n, input.projectName);
}

// ───────────────────────────── scan ─────────────────────────────

/** Solve the homography mapping 4 src points to 4 dst points (h33 = 1). */
function solveHomography(src: Point[], dst: Point[]): Homography {
  const A: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i];
    const { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let c = 0; c < 8; c++) {
    let piv = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    [A[c], A[piv]] = [A[piv], A[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < 9; k++) A[r][k] -= f * A[c][k];
    }
  }
  const h = A.map((row, i) => row[8] / row[i]);
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

function applyH(H: Homography, x: number, y: number): Point {
  const w = H[6] * x + H[7] * y + H[8];
  return { x: (H[0] * x + H[1] * y + H[2]) / w, y: (H[3] * x + H[4] * y + H[5]) / w };
}

function markerCentres(layout: SheetLayout): Record<MarkerCorner, Point> {
  const out = {} as Record<MarkerCorner, Point>;
  for (const m of layout.markers) out[m.corner] = { x: m.cx, y: m.cy };
  return out;
}

const CORNERS: MarkerCorner[] = ['tl', 'tr', 'br', 'bl'];

function detectionFromCorners(_image: RgbaImage, corners: Record<MarkerCorner, Point>, payload: SheetCodePayload): SheetDetection {
  const mm = markerCentres(layoutFromGeometry(payload.geometry));
  const homography = solveHomography(CORNERS.map((c) => mm[c]), CORNERS.map((c) => corners[c]));
  return { corners, homography, payload, confidence: 1 };
}

function warpCells(
  image: RgbaImage,
  detection: SheetDetection & { payload: SheetCodePayload },
  opts: { insetMm?: number; pxPerMm?: number } = {},
): { slot: number; image: RgbaImage }[] {
  const layout = layoutFromGeometry(detection.payload.geometry);
  const inset = opts.insetMm ?? 0.8;
  const ppm = opts.pxPerMm ?? 4;
  return layout.cells.map((cell) => {
    const wmm = cell.width - 2 * inset;
    const hmm = cell.height - 2 * inset;
    const W = Math.max(1, Math.round(wmm * ppm));
    const Hh = Math.max(1, Math.round(hmm * ppm));
    const data = new Uint8ClampedArray(W * Hh * 4);
    for (let j = 0; j < Hh; j++) {
      for (let i = 0; i < W; i++) {
        const p = applyH(detection.homography, cell.x + inset + (i + 0.5) / ppm, cell.y + inset + (j + 0.5) / ppm);
        const sx = Math.min(image.width - 1, Math.max(0, Math.round(p.x)));
        const sy = Math.min(image.height - 1, Math.max(0, Math.round(p.y)));
        const si = (sy * image.width + sx) * 4;
        const di = (j * W + i) * 4;
        data[di] = image.data[si];
        data[di + 1] = image.data[si + 1];
        data[di + 2] = image.data[si + 2];
        data[di + 3] = 255;
      }
    }
    return { slot: cell.slot, image: { width: W, height: Hh, data } };
  });
}

function detectSheet(_image: RgbaImage): SheetDetection | null {
  return null;
}

async function loadScanPages(files: File[], opts: TaskOptions & { dpi?: number } = {}): Promise<ScanPage[]> {
  const out: ScanPage[] = [];
  for (let i = 0; i < files.length; i++) {
    checkAbort(opts.signal);
    let image: RgbaImage;
    try {
      const bmp = await createImageBitmap(files[i]);
      const { ctx } = makeCanvas(bmp.width, bmp.height);
      ctx.drawImage(bmp, 0, 0);
      const d = ctx.getImageData(0, 0, bmp.width, bmp.height);
      image = { width: d.width, height: d.height, data: d.data };
    } catch {
      image = { width: 1, height: 1, data: new Uint8ClampedArray([255, 255, 255, 255]) };
    }
    out.push({ id: crypto.randomUUID(), fileName: files[i].name, pageNumber: 1, image });
    opts.onProgress?.({ phase: 'Loading pages', done: i + 1, total: files.length });
  }
  return out;
}

/** Render a synthetic "drawn on" sheet, like a flatbed scan. */
async function renderSheet(geometry: SheetGeometry, sheetIndex: number, ppm: number, totalFrames: number) {
  const layout = layoutFromGeometry(geometry);
  const { c, ctx } = makeCanvas(geometry.pageWidthMm * ppm, geometry.pageHeightMm * ppm);
  ctx.fillStyle = '#fdfcf8';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.scale(ppm, ppm);
  for (const m of layout.markers) {
    const x = m.cx - m.size / 2;
    const y = m.cy - m.size / 2;
    ctx.fillStyle = '#111';
    ctx.fillRect(x, y, m.size, m.size);
    if (m.kind === 'finder') {
      const u = m.size / 7;
      ctx.fillStyle = '#fdfcf8';
      ctx.fillRect(x + u, y + u, 5 * u, 5 * u);
      ctx.fillStyle = '#111';
      ctx.fillRect(x + 2 * u, y + 2 * u, 3 * u, 3 * u);
    }
  }
  const mat = sheetCodeMatrix(`sheet${sheetIndex}`);
  const mod = layout.code.width / mat.length;
  ctx.fillStyle = '#111';
  mat.forEach((row, r) => row.forEach((on, col) => on && ctx.fillRect(layout.code.x + col * mod, layout.code.y + r * mod, mod, mod)));
  ctx.font = '3px sans-serif';
  ctx.fillText(`Mixy · sheet ${sheetIndex + 1}`, layout.caption.x, layout.caption.y + 5);

  const sources = useProject.getState().blobs.source;
  const per = layout.cells.length;
  for (const cell of layout.cells) {
    const idx = sheetIndex * per + cell.slot;
    if (idx >= totalFrames) continue;
    const src = sources.get(idx);
    if (src) {
      const bmp = await createImageBitmap(src);
      ctx.globalAlpha = 0.3;
      ctx.drawImage(bmp, cell.x, cell.y, cell.width, cell.height);
      ctx.globalAlpha = 1;
      bmp.close();
    }
    ctx.strokeStyle = '#999';
    ctx.lineWidth = 0.25;
    ctx.strokeRect(cell.x, cell.y, cell.width, cell.height);
    // the artist's "drawing": a riso-ish blob, a pencil outline and hatching
    const phase = (idx % 24) / 23;
    const cx = cell.x + cell.width * (0.18 + 0.64 * phase);
    const cy = cell.y + cell.height * (0.62 - 0.32 * Math.sin(phase * Math.PI));
    const r = cell.height * 0.16;
    ctx.fillStyle = ['#e4572e', '#2f54d6', '#f3d23c', '#2c7a4b'][idx % 4];
    ctx.globalAlpha = 0.85;
    ctx.beginPath();
    ctx.ellipse(cx, cy, r * 1.1, r, phase, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = '#1c1a16';
    ctx.lineWidth = 0.6;
    ctx.beginPath();
    ctx.ellipse(cx + 1, cy - 0.5, r * 1.15, r * 1.05, -phase, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = 0.3;
    for (let k = -3; k <= 3; k++) {
      ctx.beginPath();
      ctx.moveTo(cx + k * 2 - 3, cy + r + 2);
      ctx.lineTo(cx + k * 2 + 3, cy + r + 6);
      ctx.stroke();
    }
    ctx.fillStyle = '#555';
    ctx.font = '2.6px monospace';
    ctx.fillText(String(idx + 1).padStart(4, '0'), cell.label.x, cell.label.y + 3);
  }
  return { canvas: c, layout };
}

function canvasRgba(c: HTMLCanvasElement): RgbaImage {
  const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height);
  return { width: d.width, height: d.height, data: d.data };
}

function mockContext(fallback?: SheetGeometry) {
  const p = useProject.getState().project;
  const frames = Math.max(1, p?.sourceFrames.length || 48);
  let geometry = fallback;
  let sheetCount = 3;
  if (p) {
    try {
      const plan = planSheets(p.sheet, frames, projectAspect(p));
      geometry = plan.geometry;
      sheetCount = plan.sheetCount;
    } catch {
      /* fall through */
    }
  }
  geometry ??= planSheets(DEFAULT_SHEET, frames, 16 / 9).geometry;
  return { projectId: p?.id ?? 'MOCK01', geometry, sheetCount, frames, perSheet: geometry.cols * geometry.rows };
}

async function processScans(files: File[], opts: TaskOptions & { fallbackGeometry?: SheetGeometry } = {}): Promise<PageResult[]> {
  const ctx = mockContext(opts.fallbackGeometry);
  const ppm = 3;
  // file 0 → [ok, no-code, no-sheet]; every further file → one ok page for the next sheet.
  const jobs: { kind: 'ok' | 'no-code' | 'no-sheet'; sheet: number; file: File; page: number }[] = [];
  files.forEach((file, i) => {
    if (i === 0) {
      jobs.push({ kind: 'ok', sheet: 0, file, page: 1 });
      jobs.push({ kind: 'no-code', sheet: 1 % ctx.sheetCount, file, page: 2 });
      jobs.push({ kind: 'no-sheet', sheet: 2 % ctx.sheetCount, file, page: 3 });
    } else {
      jobs.push({ kind: 'ok', sheet: (2 + i) % ctx.sheetCount, file, page: 1 });
    }
  });
  const results: PageResult[] = [];
  for (let j = 0; j < jobs.length; j++) {
    checkAbort(opts.signal);
    const job = jobs[j];
    opts.onProgress?.({ phase: 'Finding sheets', done: j, total: jobs.length });
    await sleep(220);
    const { canvas } = await renderSheet(ctx.geometry, job.sheet, ppm, ctx.frames);
    const payload: SheetCodePayload = {
      projectId: ctx.projectId,
      sheetIndex: job.sheet,
      firstFrameIndex: job.sheet * ctx.perSheet,
      geometry: ctx.geometry,
    };
    let image: RgbaImage;
    if (job.kind === 'no-sheet') {
      // A phone photo: the sheet lies tilted on a desk.
      const pad = 90;
      const { c, ctx: g } = makeCanvas(canvas.width + pad * 2, canvas.height + pad * 2);
      g.fillStyle = '#8c8577';
      g.fillRect(0, 0, c.width, c.height);
      g.translate(c.width / 2, c.height / 2);
      g.rotate((-4 * Math.PI) / 180);
      g.shadowColor = 'rgba(0,0,0,.35)';
      g.shadowBlur = 24;
      g.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
      image = canvasRgba(c);
    } else {
      image = canvasRgba(canvas);
    }
    const page: ScanPage = { id: crypto.randomUUID(), fileName: job.file.name, pageNumber: job.page, image };
    if (job.kind === 'no-sheet') {
      results.push({ page, status: { kind: 'no-sheet' }, frames: [] });
      continue;
    }
    const mm = markerCentres(layoutFromGeometry(ctx.geometry));
    const corners = Object.fromEntries(CORNERS.map((c) => [c, { x: mm[c].x * ppm, y: mm[c].y * ppm }])) as Record<MarkerCorner, Point>;
    const homography: Homography = [ppm, 0, 0, 0, ppm, 0, 0, 0, 1];
    if (job.kind === 'no-code') {
      results.push({ page, status: { kind: 'no-code', detection: { corners, homography, payload: null, confidence: 0.7 } }, frames: [] });
      continue;
    }
    const detection = { corners, homography, payload, confidence: 0.96 };
    const frames: ScannedFrame[] = [];
    for (const cell of warpCells(image, detection, { pxPerMm: 4 })) {
      frames.push({
        index: payload.firstFrameIndex + cell.slot,
        sheetIndex: payload.sheetIndex,
        slot: cell.slot,
        blob: await rgbaToBlob(cell.image),
        width: cell.image.width,
        height: cell.image.height,
      });
    }
    results.push({ page, status: { kind: 'ok', detection }, frames });
  }
  opts.onProgress?.({ phase: 'Finding sheets', done: jobs.length, total: jobs.length });
  return results;
}

// ───────────────────────────── export ─────────────────────────────

function expandTimeline(t: Timeline): number[] {
  const seq: number[] = [];
  for (const it of t.items) if (it.enabled) for (let k = 0; k < Math.max(1, it.hold); k++) seq.push(it.frameIndex);
  if (t.playback === 'pingpong' && seq.length > 2) return [...seq, ...seq.slice(1, -1).reverse()];
  if (t.playback === 'loop') return Array.from({ length: Math.max(1, t.loops) }, () => seq).flat();
  return seq;
}

function timelineDurationSec(t: Timeline): number {
  return expandTimeline(t).length / t.fps;
}

async function detectCapabilities(): Promise<Capabilities> {
  return { mp4: true, webm: true, directoryPicker: typeof (window as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function' };
}

function composeFrame(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  scanImg: CanvasImageSource & { width: number; height: number },
  source: (CanvasImageSource & { width: number; height: number }) | null,
  s: Pick<VideoExportSettings, 'width' | 'height' | 'fit' | 'background' | 'overlaySource'>,
): void {
  ctx.save();
  ctx.fillStyle = s.background;
  ctx.fillRect(0, 0, s.width, s.height);
  if (source && s.overlaySource.enabled) {
    const r = fitRect(source.width, source.height, s.width, s.height, s.fit);
    ctx.drawImage(source, r.x, r.y, r.width, r.height);
    ctx.globalAlpha = s.overlaySource.opacity;
    ctx.globalCompositeOperation = s.overlaySource.blend === 'multiply' ? 'multiply' : 'source-over';
  }
  const r = fitRect(scanImg.width, scanImg.height, s.width, s.height, s.fit);
  ctx.drawImage(scanImg, r.x, r.y, r.width, r.height);
  ctx.restore();
}

async function exportVideo(input: ExportInput, settings: VideoExportSettings, opts: TaskOptions = {}): Promise<Blob> {
  const seq = expandTimeline(input.timeline);
  const total = Math.max(1, seq.length);
  for (let i = 0; i < total; i += Math.ceil(total / 25)) {
    checkAbort(opts.signal);
    await sleep(40);
    opts.onProgress?.({ phase: 'Encoding', done: i, total });
  }
  opts.onProgress?.({ phase: 'Encoding', done: total, total });
  return new Blob([`mock ${settings.format} ${settings.width}x${settings.height} ${seq.length} frames`], {
    type: settings.format === 'mp4' ? 'video/mp4' : 'video/webm',
  });
}

async function exportFrames(
  input: ExportInput,
  settings: FramesExportSettings,
  dest: FramesDestination,
  opts: TaskOptions = {},
): Promise<{ count: number; zip?: Blob }> {
  const seq = settings.expandHolds ? expandTimeline(input.timeline) : input.timeline.items.filter((i) => i.enabled).map((i) => i.frameIndex);
  const ext = settings.format === 'jpeg' ? 'jpg' : settings.format;
  const files: Record<string, Uint8Array> = {};
  for (let i = 0; i < seq.length; i++) {
    checkAbort(opts.signal);
    const blob = input.frames.get(seq[i]);
    if (!blob) continue;
    const name = `${settings.prefix}${String(i + 1).padStart(4, '0')}.${ext}`;
    if (dest.kind === 'directory') {
      const fh = await dest.handle.getFileHandle(name, { create: true });
      const w = await fh.createWritable();
      await w.write(blob);
      await w.close();
    } else {
      files[name] = new Uint8Array(await blob.arrayBuffer());
    }
    opts.onProgress?.({ phase: 'Writing frames', done: i + 1, total: seq.length });
    if (i % 8 === 0) await sleep(10);
  }
  if (dest.kind === 'directory') return { count: seq.length };
  const zipped = zipSync(files, { level: 0 });
  return { count: seq.length, zip: new Blob([zipped as BlobPart], { type: 'application/zip' }) };
}

function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export const mockServices: Services = {
  video: { probeVideo, plannedFrameTimes, extractFrames },
  sheets: { generateSheetsPdf, sheetCodeMatrix },
  scan: { loadScanPages, detectSheet, detectionFromCorners, warpCells, processScans },
  exporter: {
    expandTimeline,
    timelineDurationSec,
    detectCapabilities,
    composeFrame,
    exportVideo,
    exportFrames,
    downloadBlob,
  },
};
