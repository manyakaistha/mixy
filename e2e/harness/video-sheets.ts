/**
 * Video + sheets module harness, driven by e2e/video-sheets.spec.ts in real Chromium:
 *   fixture MP4 → probeVideo → extractFrames (12 fps) → generateSheetsPdf (DEFAULT_SHEET)
 *   → pdf.js raster of page 1 at 200 dpi → check markers, sheet code and cells against core/layout.
 */
import jsQR from 'jsqr';
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { DEFAULT_EXTRACTION, DEFAULT_SHEET } from '../../src/core/defaults';
import { planSheets } from '../../src/core/layout';
import { mmToPx } from '../../src/core/paper';
import { decodeSheetCode, encodeSheetCode } from '../../src/core/sheetCode';
import type { ExportProgress, MarkerSpec, SheetSettings, SourceFrame } from '../../src/core/types';
import { generateSheetsPdf } from '../../src/lib/sheets';
import { extractFrames, plannedFrameTimes, probeVideo } from '../../src/lib/video';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const DPI = 200;
const PROJECT_ID = 'VS0001';

async function renderPage(pdf: Uint8Array, pageNo: number) {
  const doc = await pdfjs.getDocument({ data: pdf.slice() }).promise;
  const page = await doc.getPage(pageNo);
  const vp = page.getViewport({ scale: DPI / 72 });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(vp.width);
  canvas.height = Math.round(vp.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  await page.render({ canvas, canvasContext: ctx, viewport: vp }).promise;
  return { canvas, ctx, numPages: doc.numPages };
}

/** Mean luma of a (2r+1)² patch centred on (x, y) mm. */
function lumaAt(ctx: CanvasRenderingContext2D, xMm: number, yMm: number, r = 1): number {
  const x = Math.round(mmToPx(xMm, DPI));
  const y = Math.round(mmToPx(yMm, DPI));
  const d = ctx.getImageData(x - r, y - r, 2 * r + 1, 2 * r + 1).data;
  let s = 0;
  for (let i = 0; i < d.length; i += 4) s += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  return s / (d.length / 4);
}

const DARK = 80;
const LIGHT = 200;

/** Probe each marker along its 4 axes and report every sample that disagrees with the pattern. */
function checkMarkers(ctx: CanvasRenderingContext2D, markers: MarkerSpec[]) {
  const finderModule = markers.find((m) => m.kind === 'finder')!.size / 7;
  const failures: string[] = [];
  const samples: Record<string, number> = {};
  const expect = (m: MarkerSpec, label: string, xMm: number, yMm: number, want: 'dark' | 'light') => {
    const l = lumaAt(ctx, xMm, yMm);
    samples[`${m.corner}:${label}`] = Math.round(l);
    if (want === 'dark' ? l > DARK : l < LIGHT) failures.push(`${m.corner} ${label}: luma ${l.toFixed(0)}, want ${want}`);
  };
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  for (const m of markers) {
    expect(m, 'centre', m.cx, m.cy, 'dark');
    if (m.kind === 'finder') {
      const u = m.size / 7;
      for (const [dx, dy] of dirs) {
        const at = (k: number) => [m.cx + dx * k * u, m.cy + dy * k * u] as const;
        // 1:1:3:1:1 → centre square to ±1.5u, light ring to ±2.5u, dark ring to ±3.5u, quiet zone beyond.
        expect(m, `inner ${dx},${dy}`, ...at(1.2), 'dark');
        expect(m, `ring ${dx},${dy}`, ...at(2), 'light');
        expect(m, `outer ${dx},${dy}`, ...at(3), 'dark');
        expect(m, `outer-edge-in ${dx},${dy}`, ...at(3.3), 'dark');
        expect(m, `outer-edge-out ${dx},${dy}`, ...at(3.75), 'light');
        expect(m, `quiet ${dx},${dy}`, ...at(4.3), 'light');
      }
    } else {
      const h = m.size / 2;
      for (const [dx, dy] of dirs) {
        expect(m, `edge-in ${dx},${dy}`, m.cx + dx * (h - 0.25), m.cy + dy * (h - 0.25), 'dark');
        expect(m, `edge-out ${dx},${dy}`, m.cx + dx * (h + 0.3), m.cy + dy * (h + 0.3), 'light');
        expect(m, `quiet ${dx},${dy}`, m.cx + dx * (h + finderModule * 0.9), m.cy + dy * (h + finderModule * 0.9), 'light');
      }
    }
  }
  return { failures, samples };
}

function decodeQrRegion(ctx: CanvasRenderingContext2D, r: { x: number; y: number; width: number; height: number }) {
  const pad = 3; // mm of extra white around the code rect
  const x = Math.round(mmToPx(r.x - pad, DPI));
  const y = Math.round(mmToPx(r.y - pad, DPI));
  const w = Math.round(mmToPx(r.width + 2 * pad, DPI));
  const h = Math.round(mmToPx(r.height + 2 * pad, DPI));
  const img = ctx.getImageData(x, y, w, h);
  return jsQR(img.data, w, h)?.data ?? null;
}

/**
 * Apply the roundtrip's scan damage (scale onto an off-white bed, blur, JPEG) without rotation,
 * then try to decode the sheet code from the crop where the code rect landed.
 */
async function decodeDamagedQr(
  sheet: HTMLCanvasElement,
  r: { x: number; y: number; width: number; height: number },
  d: { scale: number; blurPx: number; jpegQuality: number },
) {
  const bedW = Math.round(sheet.width * 1.15);
  const bedH = Math.round(sheet.height * 1.15);
  const bed = document.createElement('canvas');
  bed.width = bedW;
  bed.height = bedH;
  const b = bed.getContext('2d')!;
  b.fillStyle = '#efece4';
  b.fillRect(0, 0, bedW, bedH);
  b.filter = d.blurPx > 0 ? `blur(${d.blurPx}px)` : 'none';
  b.translate(bedW / 2, bedH / 2);
  b.scale(d.scale, d.scale);
  b.drawImage(sheet, -sheet.width / 2, -sheet.height / 2);
  const jpeg = await new Promise<Blob>((res) => bed.toBlob((x) => res(x!), 'image/jpeg', d.jpegQuality));
  const bmp = await createImageBitmap(jpeg);
  const scan = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d', { willReadFrequently: true })!;
  scan.drawImage(bmp, 0, 0);
  const toBed = (xMm: number, yMm: number) => [
    bedW / 2 + (mmToPx(xMm, DPI) - sheet.width / 2) * d.scale,
    bedH / 2 + (mmToPx(yMm, DPI) - sheet.height / 2) * d.scale,
  ];
  const pad = 3;
  const [x0, y0] = toBed(r.x - pad, r.y - pad);
  const [x1, y1] = toBed(r.x + r.width + pad, r.y + r.height + pad);
  const w = Math.round(x1 - x0);
  const h = Math.round(y1 - y0);
  const img = scan.getImageData(Math.round(x0), Math.round(y0), w, h);
  const modulePx = (mmToPx(r.width, DPI) / 29) * d.scale; // 25 modules + 2×2 quiet
  return { ...d, modulePx: Math.round(modulePx * 100) / 100, decoded: jsQR(img.data, w, h)?.data ?? null };
}

async function frameStats(frames: SourceFrame[]) {
  // Mean abs difference between consecutive frames (proves each seek landed on a new picture).
  const lumas: Float32Array[] = [];
  for (const f of frames) {
    const bmp = await createImageBitmap(f.blob);
    const c = new OffscreenCanvas(64, 36);
    const ctx = c.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0, 64, 36);
    bmp.close();
    const d = ctx.getImageData(0, 0, 64, 36).data;
    const l = new Float32Array(64 * 36);
    for (let i = 0; i < l.length; i++) l[i] = d[i * 4];
    lumas.push(l);
  }
  const diffs: number[] = [];
  for (let i = 1; i < lumas.length; i++) {
    let s = 0;
    for (let k = 0; k < lumas[i].length; k++) s += Math.abs(lumas[i][k] - lumas[i - 1][k]);
    diffs.push(s / lumas[i].length);
  }
  return { minConsecutiveDiff: Math.min(...diffs), identicalPairs: diffs.filter((d) => d < 0.5).length };
}

async function run() {
  const log: string[] = [];
  const t0 = performance.now();
  const lap = (m: string) => log.push(`${(performance.now() - t0).toFixed(0)}ms ${m}`);

  const video = await (await fetch('/e2e/fixtures/sample-16x9.mp4')).blob();
  const info = await probeVideo(video);
  lap(`probed ${JSON.stringify(info)}`);

  const settings = { ...DEFAULT_EXTRACTION, fps: 12 };
  const planned = plannedFrameTimes(info, settings);
  const streamed: number[] = [];
  const progress: ExportProgress[] = [];
  const frames = await extractFrames(video, settings, { onFrame: (f) => streamed.push(f.index), onProgress: (p) => progress.push(p) });
  lap(`extracted ${frames.length} frames`);
  const stats = await frameStats(frames);

  // Abort mid-extraction.
  const ac = new AbortController();
  let abortedAfter = 0;
  const aborted = await extractFrames(video, settings, {
    signal: ac.signal,
    onFrame: () => {
      if (++abortedAfter === 5) ac.abort();
    },
  }).then(
    () => 'resolved',
    (e: Error) => e.name,
  );
  lap(`abort → ${aborted}`);

  const plan = planSheets(DEFAULT_SHEET, frames.length, info.aspect);
  const pdfProgress: number[] = [];
  const pdf = await generateSheetsPdf(
    { frames, plan, settings: DEFAULT_SHEET, projectId: PROJECT_ID, projectName: 'Harness — video + sheets' },
    { onProgress: (p) => pdfProgress.push(p.done) },
  );
  lap(`pdf ${plan.sheetCount} sheets, ${pdf.length} bytes`);

  const { canvas, ctx, numPages } = await renderPage(pdf, 1);
  lap(`rendered page 1 ${canvas.width}×${canvas.height}`);
  const markers = checkMarkers(ctx, plan.layout.markers);
  const code = decodeQrRegion(ctx, plan.layout.code);
  const expectedCode = encodeSheetCode({ projectId: PROJECT_ID, sheetIndex: 0, firstFrameIndex: 0, frameCount: frames.length, geometry: plan.geometry });
  // Same damage levels as e2e/roundtrip.spec.ts (minus rotation).
  const damagedQr = [];
  for (const d of [
    { scale: 1, blurPx: 0, jpegQuality: 0.9 },
    { scale: 0.92, blurPx: 0.6, jpegQuality: 0.8 },
    { scale: 0.85, blurPx: 1, jpegQuality: 0.7 },
  ])
    damagedQr.push(await decodeDamagedQr(canvas, plan.layout.code, d));
  lap('damaged QR decodes');

  // Cells: the faded frame shows inside each cell (not paper-white), the gutter between cells is white.
  const cells = plan.layout.cells.map((c) => ({
    slot: c.slot,
    centreLuma: Math.round(lumaAt(ctx, c.x + c.width / 2, c.y + c.height / 2, 6)),
    // 0.3pt mid-grey border, sampled exactly on the left edge.
    borderLuma: Math.round(lumaAt(ctx, c.x, c.y + c.height / 2, 0)),
  }));
  const gutterLuma = Math.round(lumaAt(ctx, plan.layout.cells[0].x + plan.layout.cells[0].width + plan.geometry.gutterMm / 2, plan.layout.cells[0].y + 10, 2));

  // Last sheet: 48 frames on 8/sheet → page 6 is full; render a 10-frame outline + partial sheet too.
  const outlineSettings: SheetSettings = { ...DEFAULT_SHEET, sourcePrint: 'outline' };
  const partial = frames.slice(0, 5);
  const plan2 = planSheets(outlineSettings, partial.length, info.aspect);
  const pdf2 = await generateSheetsPdf({ frames: partial, plan: plan2, settings: outlineSettings, projectId: PROJECT_ID, projectName: 'Outline + partial' });
  const r2 = await renderPage(pdf2, 1);
  const unused = plan2.layout.cells[7];
  const unusedCentre = Math.round(lumaAt(r2.ctx, unused.x + unused.width / 2, unused.y + unused.height / 2, 0));
  const unusedOffDiagonal = Math.round(lumaAt(r2.ctx, unused.x + unused.width / 2, unused.y + unused.height / 4, 2));
  const outlineCell = plan2.layout.cells[0];
  const outlineCode = decodeQrRegion(r2.ctx, plan2.layout.code);
  lap('outline sheet rendered');

  return {
    log,
    info,
    planned: planned.length,
    frames: frames.map((f) => ({ index: f.index, timeSec: f.timeSec, type: f.blob.type, size: f.blob.size, width: f.width, height: f.height })),
    streamed,
    progressLast: progress.at(-1),
    stats,
    aborted,
    abortedAfter,
    sheetCount: plan.sheetCount,
    numPages,
    pdfProgress,
    pdfBytes: pdf.length,
    markers,
    code,
    expectedCode,
    damagedQr,
    decoded: code ? decodeSheetCode(code) : null,
    cells,
    gutterLuma,
    outline: {
      numPages: r2.numPages,
      unusedCentre,
      unusedOffDiagonal,
      cellCentreLuma: Math.round(lumaAt(r2.ctx, outlineCell.x + outlineCell.width / 2, outlineCell.y + outlineCell.height / 2, 20)),
      code: outlineCode,
    },
    page1Png: canvas.toDataURL('image/png'),
    outlinePng: r2.canvas.toDataURL('image/png'),
  };
}

(window as unknown as { mixyVideoSheets: typeof run }).mixyVideoSheets = run;
document.body.dataset.ready = '1';
