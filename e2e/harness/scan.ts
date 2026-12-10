/**
 * Scan module harness: drives the public `processScans` in real Chromium (module Web Worker,
 * createImageBitmap, pdf.js) on synthetic sheets from src/lib/scan/testing/render.ts.
 */
import { PDFDocument } from 'pdf-lib';
import { DEFAULT_SHEET } from '../../src/core/defaults';
import { planSheets } from '../../src/core/layout';
import { PAPERS } from '../../src/core/paper';
import type { RgbaImage, SheetCodePayload } from '../../src/core/types';
import { applyPayload, processScans, type PageResult } from '../../src/lib/scan';
import { scaleH } from '../../src/lib/scan/homography';
import { ncc } from '../../src/lib/scan/testing/envelope';
import { renderSheet, rotate90 } from '../../src/lib/scan/testing/render';
import { warpRect } from '../../src/lib/scan/warp';
import { layoutFromGeometry } from '../../src/core/layout';

const MM_PER_PT = 25.4 / 72;

function a4Payload(projectId: string, sheetIndex: number): SheetCodePayload {
  const plan = planSheets(DEFAULT_SHEET, 200, 16 / 9);
  return { projectId, sheetIndex, firstFrameIndex: sheetIndex * plan.framesPerSheet, geometry: plan.geometry };
}

function letter3x3Payload(projectId: string, sheetIndex: number): SheetCodePayload {
  const plan = planSheets({ ...DEFAULT_SHEET, paper: PAPERS.Letter, orientation: 'landscape', cols: 3, rows: 3 }, 200, 4 / 3);
  return { projectId, sheetIndex, firstFrameIndex: sheetIndex * plan.framesPerSheet, geometry: plan.geometry };
}

function toCanvas(img: RgbaImage): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  return c;
}

function canvasBlob(c: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((res) => c.toBlob((b) => res(b!), type, quality));
}

/** Gray thumbnail of an image source at a fixed size, for NCC identity checks. */
function thumb(src: CanvasImageSource, w: number, h: number): Float64Array {
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d')!;
  ctx.drawImage(src, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  return Float64Array.from({ length: w * h }, (_, i) => d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114);
}

interface Expected {
  payload: SheetCodePayload;
  /** clean page raster + px/mm, for content identity */
  sheet: { image: RgbaImage; pxPerMm: number };
}

/** For every recovered frame: NCC with its expected slot and the best other slot on that sheet. */
async function identity(results: PageResult[], expected: Expected[]) {
  const out: { index: number; slot: number; nccSelf: number; nccOther: number; argmaxOk: boolean }[] = [];
  for (const r of results) {
    if (r.status.kind !== 'ok') continue;
    const p = r.status.detection.payload;
    const ex = expected.find((e) => e.payload.projectId === p.projectId && e.payload.sheetIndex === p.sheetIndex);
    if (!ex) continue;
    const layout = layoutFromGeometry(p.geometry);
    const W = 64;
    const H = Math.round((W * layout.cells[0].height) / layout.cells[0].width);
    const refs = layout.cells.map((c) => {
      const img = warpRect(ex.sheet.image, scaleH(ex.sheet.pxPerMm), { x: c.x + 0.8, y: c.y + 0.8, width: c.width - 1.6, height: c.height - 1.6 }, 4);
      return thumb(toCanvas(img), W, H);
    });
    for (const f of r.frames) {
      const bmp = await createImageBitmap(f.blob);
      const g = thumb(bmp, W, H);
      bmp.close();
      const scores = refs.map((ref) => ncc(g, ref));
      const self = scores[f.slot];
      const other = Math.max(...scores.filter((_, i) => i !== f.slot));
      out.push({ index: f.index, slot: f.slot, nccSelf: self, nccOther: other, argmaxOk: self > other });
    }
  }
  return out;
}

async function blobToDataUrl(b: Blob): Promise<string> {
  return new Promise((res) => {
    const fr = new FileReader();
    fr.onload = () => res(fr.result as string);
    fr.readAsDataURL(b);
  });
}

/** Run processScans while measuring main-thread stalls (max gap between 10 ms timer ticks). */
async function timed(files: File[]) {
  let last = performance.now();
  let maxGap = 0;
  const iv = setInterval(() => {
    const t = performance.now();
    maxGap = Math.max(maxGap, t - last);
    last = t;
  }, 10);
  const progress: string[] = [];
  const t0 = performance.now();
  const results = await processScans(files, { onProgress: (p) => progress.push(`${p.phase} ${p.done}/${p.total}`) });
  const ms = performance.now() - t0;
  clearInterval(iv);
  return { results, ms, maxMainThreadGapMs: maxGap, progress };
}

async function summarise(run: Awaited<ReturnType<typeof timed>>, expected: Expected[], saveCrops = 0) {
  const ids = await identity(run.results, expected);
  const crops: { name: string; dataUrl: string }[] = [];
  for (const r of run.results) {
    for (const f of r.frames.slice(0, saveCrops)) crops.push({ name: `frame_${String(f.index).padStart(4, '0')}.png`, dataUrl: await blobToDataUrl(f.blob) });
  }
  return {
    ms: run.ms,
    pages: run.results.length,
    maxMainThreadGapMs: run.maxMainThreadGapMs,
    progress: run.progress.slice(-3),
    statuses: run.results.map((r) => r.status.kind),
    confidences: run.results.map((r) => (r.status.kind === 'no-sheet' ? 0 : r.status.detection.confidence)),
    pageSizes: run.results.map((r) => [r.page.image.width, r.page.image.height]),
    indices: run.results.map((r) => r.frames.map((f) => f.index)),
    frameSizes: run.results.map((r) => r.frames.slice(0, 1).map((f) => [f.width, f.height])[0]),
    identityFailures: ids.filter((i) => !i.argmaxOk),
    minNccSelf: Math.min(...ids.map((i) => i.nccSelf)),
    maxNccOther: Math.max(...ids.map((i) => i.nccOther)),
    checked: ids.length,
    crops,
  };
}

/** (a) One PNG of a synthetic sheet rotated by 180°. */
async function pngRotated180() {
  const payload = a4Payload('PNG180', 3);
  const sheet = renderSheet({ payload, dpi: 200, salt: 21, adversarial: true });
  const png = await canvasBlob(toCanvas(rotate90(sheet.image, 2)), 'image/png');
  const run = await timed([new File([png], 'sheet-180.png', { type: 'image/png' })]);
  return summarise(run, [{ payload, sheet }], 8);
}

/** (b) A 2-page PDF (pdf-lib) built from two synthetic sheet PNGs. */
async function twoPagePdf() {
  const p1 = a4Payload('PDF2PG', 1);
  const p2 = letter3x3Payload('PDF2PG', 4);
  const doc = await PDFDocument.create();
  const sheets = [];
  for (const [i, payload] of [p1, p2].entries()) {
    const sheet = renderSheet({ payload, dpi: 200, salt: 30 + i });
    sheets.push({ payload, sheet });
    const png = await canvasBlob(toCanvas(sheet.image), 'image/png');
    const img = await doc.embedPng(new Uint8Array(await png.arrayBuffer()));
    const w = payload.geometry.pageWidthMm / MM_PER_PT;
    const h = payload.geometry.pageHeightMm / MM_PER_PT;
    const page = doc.addPage([w, h]);
    page.drawImage(img, { x: 0, y: 0, width: w, height: h });
  }
  const bytes = await doc.save();
  const run = await timed([new File([bytes.slice().buffer as ArrayBuffer], 'sheets.pdf', { type: 'application/pdf' })]);
  return summarise(run, sheets, 2);
}

/** (c) The integrator's roundtrip damage (bed 1.15×, rotate/scale/blur, JPEG) on synthetic sheets. */
async function roundtripDamage(d: { rotateDeg: number; scale: number; blurPx: number; jpegQuality: number }) {
  const payload = a4Payload('RTDMG1', 5);
  const sheet = renderSheet({ payload, dpi: 200, salt: 40 });
  const src = toCanvas(sheet.image);
  const bed = document.createElement('canvas');
  bed.width = Math.round(src.width * 1.15);
  bed.height = Math.round(src.height * 1.15);
  const ctx = bed.getContext('2d')!;
  ctx.fillStyle = '#efece4';
  ctx.fillRect(0, 0, bed.width, bed.height);
  ctx.filter = d.blurPx > 0 ? `blur(${d.blurPx}px)` : 'none';
  ctx.translate(bed.width / 2, bed.height / 2);
  ctx.rotate((d.rotateDeg * Math.PI) / 180);
  ctx.scale(d.scale, d.scale);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  const jpeg = await canvasBlob(bed, 'image/jpeg', d.jpegQuality);
  const run = await timed([new File([jpeg], 'scan.jpg', { type: 'image/jpeg' })]);
  return summarise(run, [{ payload, sheet }], 1);
}

/** Several roundtrip-damaged pages at once, to time per-page throughput with the worker pool. */
async function throughput(pages: number) {
  const files: File[] = [];
  const expected: Expected[] = [];
  for (let i = 0; i < pages; i++) {
    const payload = a4Payload('THRUPT', i);
    const sheet = renderSheet({ payload, dpi: 200, salt: 50 + i, adversarial: i % 2 === 1 });
    expected.push({ payload, sheet });
    const jpeg = await canvasBlob(toCanvas(rotate90(sheet.image, i % 4)), 'image/jpeg', 0.85);
    files.push(new File([jpeg], `p${i}.jpg`, { type: 'image/jpeg' }));
  }
  return summarise(await timed(files), expected, 0);
}

/** Abort mid-run: processScans must reject with an AbortError. */
async function abortMidRun() {
  const files: File[] = [];
  for (let i = 0; i < 4; i++) {
    const sheet = renderSheet({ payload: a4Payload('ABORT1', i), dpi: 200, salt: 60 + i });
    files.push(new File([await canvasBlob(toCanvas(sheet.image), 'image/jpeg', 0.85)], `a${i}.jpg`, { type: 'image/jpeg' }));
  }
  const ac = new AbortController();
  const t0 = performance.now();
  const p = processScans(files, { signal: ac.signal, onProgress: (e) => e.phase === 'Finding sheets' && ac.abort() });
  try {
    await p;
    return { rejected: false, name: '', ms: performance.now() - t0 };
  } catch (e) {
    return { rejected: true, name: (e as Error).name, ms: performance.now() - t0 };
  }
}

/**
 * Unreadable code: processScans (with fallbackGeometry) → 'no-code' with corners; the UI then
 * tells us which sheet it is and applyPayload crops it through the worker.
 */
async function noCodeThenApply() {
  const payload = a4Payload('NOCODE', 2);
  const sheet = renderSheet({ payload, dpi: 200, salt: 70 });
  const { code } = layoutFromGeometry(payload.geometry);
  const k = sheet.pxPerMm;
  for (let y = Math.floor(code.y * k); y < (code.y + code.height) * k; y++)
    for (let x = Math.floor(code.x * k); x < (code.x + code.width) * k; x++) {
      const o = (y * sheet.image.width + x) * 4;
      const v = (x >> 3) % 2 ? 30 : 235; // paint scribbled over the code
      sheet.image.data[o] = sheet.image.data[o + 1] = sheet.image.data[o + 2] = v;
    }
  const jpeg = await canvasBlob(toCanvas(rotate90(sheet.image, 1)), 'image/jpeg', 0.85);
  const first = await processScans([new File([jpeg], 'nocode.jpg', { type: 'image/jpeg' })], { fallbackGeometry: payload.geometry });
  const status = first[0].status.kind;
  const fixed = await applyPayload(first[0], payload);
  const ids = await identity([fixed], [{ payload, sheet }]);
  return {
    firstStatus: status,
    firstFrames: first[0].frames.length,
    fixedStatus: fixed.status.kind,
    indices: fixed.frames.map((f) => f.index),
    identityFailures: ids.filter((i) => !i.argmaxOk),
    minNccSelf: Math.min(...ids.map((i) => i.nccSelf)),
  };
}

const api = { pngRotated180, twoPagePdf, roundtripDamage, throughput, abortMidRun, noCodeThenApply };
(window as unknown as { mixyScan: typeof api }).mixyScan = api;
document.body.dataset.ready = '1';
