/**
 * Full round trip through the public module APIs, in real Chromium:
 *   video → frames → PDF → rasterise → "print & scan" damage → processScans → timeline → MP4 → decode.
 * The "artwork" is simulated by stamping a coloured disc into each cell before the scan damage,
 * so we can check every recovered frame is the right one.
 */
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { DEFAULT_EXTRACTION, DEFAULT_SHEET, DEFAULT_VIDEO_EXPORT, defaultTimeline } from '../../src/core/defaults';
import { planSheets } from '../../src/core/layout';
import { mmToPx } from '../../src/core/paper';
import type { SheetSettings } from '../../src/core/types';
import { exportVideo } from '../../src/lib/export';
import { processScans } from '../../src/lib/scan';
import { generateSheetsPdf } from '../../src/lib/sheets';
import { extractFrames, probeVideo } from '../../src/lib/video';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export interface ScanDamage {
  rotateDeg: number;
  scale: number;
  blurPx: number;
  jpegQuality: number;
}

/** Where the simulated drawing sits inside each cell (fractions of the cell), and its radius. */
export const DISC = { x: 0.3, y: 0.35, r: 0.15 };

/** Deterministic, well-separated colour per frame index. */
export function frameColour(i: number): [number, number, number] {
  const h = (i * 137.508) % 360;
  const c = 0.75;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [Math.round((r + 0.1) * 255), Math.round((g + 0.1) * 255), Math.round((b + 0.1) * 255)];
}

/**
 * Simulate print → draw → scan: rasterise every PDF page at 200 dpi, stamp a disc coloured by
 * frame index into each used cell, then rotate/scale/blur onto a scanner bed and save as JPEG.
 * Pages come back in reverse order to prove scan order doesn't matter.
 */
export async function pdfToScans(
  pdfBytes: Uint8Array,
  damage: ScanDamage,
  frameCount: number,
  aspect: number,
  sheet: Partial<SheetSettings> = {},
): Promise<File[]> {
  const plan = planSheets({ ...DEFAULT_SHEET, ...sheet }, frameCount, aspect);
  const frames = { length: frameCount };
  const dpi = 200;
  const doc = await pdfjs.getDocument({ data: pdfBytes.slice() }).promise;
  const scans: File[] = [];
  // Shuffle page order to prove order independence.
  const order = Array.from({ length: doc.numPages }, (_, i) => i + 1).reverse();
  for (const pageNo of order) {
    const page = await doc.getPage(pageNo);
    const vp = page.getViewport({ scale: dpi / 72 });
    const sheet = document.createElement('canvas');
    sheet.width = Math.round(vp.width);
    sheet.height = Math.round(vp.height);
    const sctx = sheet.getContext('2d')!;
    await page.render({ canvas: sheet, canvasContext: sctx, viewport: vp }).promise;
    // Simulated artwork: a disc in each used cell, coloured by its frame index.
    const sheetIndex = pageNo - 1;
    for (const cell of plan.layout.cells) {
      const idx = sheetIndex * plan.framesPerSheet + cell.slot;
      if (idx >= frames.length) continue;
      const [r, g, b] = frameColour(idx);
      sctx.fillStyle = `rgb(${r},${g},${b})`;
      sctx.beginPath();
      // Off-centre (upper-left quadrant), so a crop that came out rotated would sample the wrong spot.
      sctx.arc(
        mmToPx(cell.x + cell.width * DISC.x, dpi),
        mmToPx(cell.y + cell.height * DISC.y, dpi),
        mmToPx(Math.min(cell.width, cell.height) * DISC.r, dpi),
        0,
        Math.PI * 2,
      );
      sctx.fill();
    }
    // Scan damage: rotate + scale onto a larger off-white scanner bed, blur, JPEG.
    const rad = (damage.rotateDeg * Math.PI) / 180;
    const bedW = Math.round(sheet.width * 1.15);
    const bedH = Math.round(sheet.height * 1.15);
    const bed = document.createElement('canvas');
    bed.width = bedW;
    bed.height = bedH;
    const bctx = bed.getContext('2d')!;
    bctx.fillStyle = '#efece4';
    bctx.fillRect(0, 0, bedW, bedH);
    bctx.filter = damage.blurPx > 0 ? `blur(${damage.blurPx}px)` : 'none';
    bctx.translate(bedW / 2, bedH / 2);
    bctx.rotate(rad);
    bctx.scale(damage.scale, damage.scale);
    bctx.drawImage(sheet, -sheet.width / 2, -sheet.height / 2);
    const jpeg = await new Promise<Blob>((res) => bed.toBlob((b) => res(b!), 'image/jpeg', damage.jpegQuality));
    scans.push(new File([jpeg], `scan-${pageNo}.jpg`, { type: 'image/jpeg' }));
  }
  return scans;
}

async function run(damage: ScanDamage, videoUrl = '/e2e/fixtures/sample-16x9.mp4') {
  const log: string[] = [];
  const t0 = performance.now();
  const lap = (m: string) => log.push(`${(performance.now() - t0).toFixed(0)}ms ${m}`);

  // 1. Video → frames (default 12 fps)
  const video = await (await fetch(videoUrl)).blob();
  const info = await probeVideo(video);
  const frames = await extractFrames(video, DEFAULT_EXTRACTION);
  lap(`extracted ${frames.length} frames`);

  // 2. Frames → PDF (default A4 2×4)
  const plan = planSheets(DEFAULT_SHEET, frames.length, info.aspect);
  const pdfBytes = await generateSheetsPdf({ frames, plan, settings: DEFAULT_SHEET, projectId: 'E2ETST', projectName: 'Round trip' });
  lap(`pdf ${plan.sheetCount} sheets, ${pdfBytes.length} bytes`);

  // 3. Rasterise each page at 200 dpi, "draw" on it, damage it, and save as a JPEG scan.
  const scans = await pdfToScans(pdfBytes, damage, frames.length, info.aspect);
  lap(`made ${scans.length} damaged scans`);

  // 4. Scans → frames
  const results = await processScans(scans);
  lap('processed scans');
  const statuses = results.map((r) => r.status.kind);
  const recovered = new Map<number, Blob>();
  for (const r of results) for (const f of r.frames) if (f.index < frames.length) recovered.set(f.index, f.blob);

  // Check each recovered frame's centre colour matches the disc we drew for that index.
  const colourErrors: { index: number; got: number[]; want: number[] }[] = [];
  for (const [index, blob] of recovered) {
    const bmp = await createImageBitmap(blob);
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = c.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0);
    const px = ctx.getImageData(Math.floor(bmp.width * DISC.x) - 2, Math.floor(bmp.height * DISC.y) - 2, 5, 5).data;
    const got = [0, 1, 2].map((k) => Math.round(Array.from({ length: 25 }, (_, i) => px[i * 4 + k]).reduce((a, b) => a + b) / 25));
    const want = frameColour(index);
    const dist = Math.hypot(got[0] - want[0], got[1] - want[1], got[2] - want[2]);
    if (dist > 60) colourErrors.push({ index, got, want });
  }

  // 5. Timeline → MP4 → decode
  const timeline = defaultTimeline([...recovered.keys()], DEFAULT_EXTRACTION.fps);
  const settings = { ...DEFAULT_VIDEO_EXPORT, width: 640, height: 360 };
  const mp4 = await exportVideo({ timeline, frames: recovered }, settings);
  lap(`exported ${mp4.type} ${mp4.size} bytes`);
  const v = document.createElement('video');
  v.muted = true;
  v.src = URL.createObjectURL(mp4);
  await new Promise<void>((res, rej) => {
    v.onloadedmetadata = () => res();
    v.onerror = () => rej(new Error('exported video failed to load'));
  });

  return {
    log,
    info,
    frameCount: frames.length,
    sheetCount: plan.sheetCount,
    statuses,
    recoveredCount: recovered.size,
    missing: frames.map((f) => f.index).filter((i) => !recovered.has(i)),
    colourErrors,
    videoType: mp4.type,
    videoWidth: v.videoWidth,
    videoHeight: v.videoHeight,
    videoDuration: v.duration,
    expectedDuration: (recovered.size * 2) / 24,
    pdfBytes: pdfBytes.length,
    mp4Bytes: mp4.size,
  };
}

(window as unknown as { mixyRoundTrip: typeof run }).mixyRoundTrip = run;
/** For the app-level spec: PDF (base64) → damaged JPEG scans (base64). */
(window as unknown as Record<string, unknown>).mixyScanify = async (
  pdfB64: string,
  damage: ScanDamage,
  frameCount: number,
  aspect: number,
  sheet: Partial<SheetSettings> = {},
) => {
  const bytes = Uint8Array.from(atob(pdfB64), (c) => c.charCodeAt(0));
  const files = await pdfToScans(bytes, damage, frameCount, aspect, sheet);
  return Promise.all(
    files.map(async (f) => {
      const buf = new Uint8Array(await f.arrayBuffer());
      let bin = '';
      for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      return { name: f.name, b64: btoa(bin) };
    }),
  );
};
document.body.dataset.ready = '1';
