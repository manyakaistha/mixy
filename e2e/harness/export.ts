/**
 * Export module harness: drives the public export API in real Chromium and decodes what it produced.
 * Everything is generated in-page (solid-colour PNG "scans"), so the checks are exact.
 */
import { strFromU8, unzipSync } from 'fflate';
import { DEFAULT_FRAMES_EXPORT, DEFAULT_VIDEO_EXPORT } from '../../src/core/defaults';
import type { Timeline, VideoExportSettings, VideoFormat } from '../../src/core/types';
import {
  composeFrame,
  detectCapabilities,
  exportFrames,
  exportVideoDetailed,
  pickH264Config,
  type TimelineManifest,
} from '../../src/lib/export';

/** Six well-separated colours for frames 0..5. */
export const COLOURS: [number, number, number][] = [
  [220, 40, 40],
  [40, 180, 60],
  [40, 70, 220],
  [235, 200, 30],
  [200, 40, 200],
  [30, 200, 210],
];

async function solidPng([r, g, b]: [number, number, number], w = 320, h = 180): Promise<Blob> {
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = `rgb(${r},${g},${b})`;
  ctx.fillRect(0, 0, w, h);
  return c.convertToBlob({ type: 'image/png' });
}

async function makeFrames(n = COLOURS.length): Promise<Map<number, Blob>> {
  const m = new Map<number, Blob>();
  for (let i = 0; i < n; i++) m.set(i, await solidPng(COLOURS[i % COLOURS.length]));
  return m;
}

function timeline(n: number, hold: number, fps = 24): Timeline {
  return { fps, playback: 'once', loops: 1, items: Array.from({ length: n }, (_, i) => ({ frameIndex: i, hold, enabled: true })) };
}

function centrePixel(src: CanvasImageSource, w: number, h: number): number[] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(src, 0, 0, w, h);
  const d = ctx.getImageData(Math.floor(w / 2) - 2, Math.floor(h / 2) - 2, 5, 5).data;
  return [0, 1, 2].map((k) => Math.round(Array.from({ length: 25 }, (_, i) => d[i * 4 + k]).reduce((a, b) => a + b) / 25));
}

const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

async function loadVideo(blob: Blob): Promise<HTMLVideoElement> {
  const v = document.createElement('video');
  v.muted = true;
  v.preload = 'auto';
  v.src = URL.createObjectURL(blob);
  await new Promise<void>((res, rej) => {
    v.onloadeddata = () => res();
    v.onerror = () => rej(new Error(`video failed to load: ${v.error?.code} ${v.error?.message}`));
  });
  return v;
}

async function seek(v: HTMLVideoElement, t: number): Promise<void> {
  await new Promise<void>((res) => {
    v.onseeked = () => res();
    v.currentTime = t;
  });
}

/** Export 6 drawings (hold 2 at 24 fps → 12 output frames) and decode the result. */
async function videoCheck(format: VideoFormat, hold = 2) {
  const frames = await makeFrames();
  const tl = timeline(COLOURS.length, hold);
  const settings: VideoExportSettings = { ...DEFAULT_VIDEO_EXPORT, format, width: 640, height: 360, bitrate: 2_000_000 };
  const phases = new Set<string>();
  const t0 = performance.now();
  const res = await exportVideoDetailed({ timeline: tl, frames }, settings, { onProgress: (p) => phases.add(p.phase) });
  const exportMs = Math.round(performance.now() - t0);
  const v = await loadVideo(res.blob);
  const samples: { drawing: number; t: number; got: number[]; want: number[]; dist: number }[] = [];
  for (let d = 0; d < COLOURS.length; d++) {
    const t = ((d * hold + hold / 2) / tl.fps); // middle of the hold
    await seek(v, t);
    const got = centrePixel(v, v.videoWidth, v.videoHeight);
    samples.push({ drawing: d, t: +t.toFixed(4), got, want: COLOURS[d], dist: +dist(got, COLOURS[d]).toFixed(1) });
  }
  return {
    type: res.blob.type,
    bytes: res.blob.size,
    codec: res.codec,
    frameCount: res.frameCount,
    exportMs,
    phases: [...phases],
    videoWidth: v.videoWidth,
    videoHeight: v.videoHeight,
    duration: v.duration,
    expectedDuration: res.frameCount / tl.fps,
    samples,
  };
}

/** Same call shape as the integrator round trip: 48 drawings on twos, DEFAULT_VIDEO_EXPORT at 640×360. */
async function roundtripShape() {
  const frames = await makeFrames(48);
  const tl = timeline(48, 2);
  const res = await exportVideoDetailed({ timeline: tl, frames }, { ...DEFAULT_VIDEO_EXPORT, width: 640, height: 360 });
  const v = await loadVideo(res.blob);
  return { type: res.blob.type, codec: res.codec, videoWidth: v.videoWidth, videoHeight: v.videoHeight, duration: v.duration, expected: 96 / 24 };
}

/** Default 1080p settings on a short timeline: proves the level picker yields a config the encoder accepts. */
async function hd() {
  const frames = await makeFrames();
  const res = await exportVideoDetailed({ timeline: timeline(6, 1), frames }, { ...DEFAULT_VIDEO_EXPORT, width: 1921, height: 1081 });
  const v = await loadVideo(res.blob);
  await seek(v, 2.5 / 24);
  return { type: res.blob.type, codec: res.codec, videoWidth: v.videoWidth, videoHeight: v.videoHeight, duration: v.duration, centre: centrePixel(v, v.videoWidth, v.videoHeight), want: COLOURS[2] };
}

async function abortCheck() {
  const frames = await makeFrames();
  const ac = new AbortController();
  let caught: { name: string; message: string } | null = null;
  try {
    await exportVideoDetailed(
      { timeline: timeline(6, 40), frames },
      { ...DEFAULT_VIDEO_EXPORT, width: 640, height: 360 },
      { signal: ac.signal, onProgress: (p) => p.phase === 'Encoding' && p.done === 20 && ac.abort() },
    );
  } catch (e) {
    caught = { name: (e as Error).name, message: (e as Error).message };
  }
  return caught;
}

async function framesCheck(expandHolds: boolean) {
  const frames = await makeFrames();
  const tl: Timeline = { ...timeline(COLOURS.length, 2), playback: 'pingpong' };
  tl.items[4].enabled = false; // drop drawing 4
  const res = await exportFrames({ timeline: tl, frames }, { ...DEFAULT_FRAMES_EXPORT, expandHolds }, { kind: 'zip' });
  const files = unzipSync(new Uint8Array(await res.zip!.arrayBuffer()));
  const names = Object.keys(files).sort();
  const manifest = JSON.parse(strFromU8(files['timeline.json'])) as TimelineManifest;
  const decoded: { name: string; width: number; height: number; centre: number[]; want: number[]; dist: number }[] = [];
  for (const f of manifest.frames) {
    const bmp = await createImageBitmap(new Blob([files[f.file] as Uint8Array<ArrayBuffer>], { type: 'image/png' }));
    const centre = centrePixel(bmp, bmp.width, bmp.height);
    decoded.push({ name: f.file, width: bmp.width, height: bmp.height, centre, want: COLOURS[f.frameIndex], dist: dist(centre, COLOURS[f.frameIndex]) });
    bmp.close();
  }
  const sig = (u: Uint8Array) => Array.from(u.subarray(0, 8));
  return { count: res.count, zipType: res.zip!.type, names, manifest, decoded, pngSig: sig(files[manifest.frames[0].file]) };
}

async function caps() {
  const c = await detectCapabilities();
  const cfg = await pickH264Config(640, 360, 24, 2_000_000);
  return { ...c, h264Config640: cfg?.codec ?? null };
}

/** composeFrame: contain letterboxes onto the background, cover fills, overlay multiplies the scan over the source. */
async function composeCheck() {
  const px = (ctx: OffscreenCanvasRenderingContext2D, x: number, y: number) => Array.from(ctx.getImageData(x, y, 1, 1).data.slice(0, 3));
  const scan = await createImageBitmap(await solidPng([255, 0, 0]));
  const source = await createImageBitmap(await solidPng([0, 0, 255]));
  const c = new OffscreenCanvas(640, 640);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  const base = { width: 640, height: 640, background: '#00ff00', overlaySource: { enabled: false, opacity: 1, blend: 'multiply' as const } };
  composeFrame(ctx, scan, null, { ...base, fit: 'contain' });
  const contain = { top: px(ctx, 320, 10), centre: px(ctx, 320, 320) };
  composeFrame(ctx, scan, null, { ...base, fit: 'cover' });
  const cover = { top: px(ctx, 320, 10), centre: px(ctx, 320, 320) };
  // Scan: white paper with a black stroke in the middle; multiply → paper shows the source, stroke stays black.
  const paper = new OffscreenCanvas(320, 180);
  const pctx = paper.getContext('2d')!;
  pctx.fillStyle = '#fff';
  pctx.fillRect(0, 0, 320, 180);
  pctx.fillStyle = '#000';
  pctx.fillRect(150, 80, 20, 20);
  const paperBmp = await createImageBitmap(paper);
  composeFrame(ctx, paperBmp, source, { ...base, fit: 'contain', overlaySource: { enabled: true, opacity: 1, blend: 'multiply' } });
  const multiply = { paper: px(ctx, 100, 320), stroke: px(ctx, 320, 320), bar: px(ctx, 320, 10) };
  composeFrame(ctx, paperBmp, source, { ...base, fit: 'contain', overlaySource: { enabled: true, opacity: 0.5, blend: 'normal' } });
  const normalHalf = { paper: px(ctx, 100, 320) };
  // Overlay enabled but no source: scan is drawn normally.
  composeFrame(ctx, paperBmp, null, { ...base, fit: 'contain', overlaySource: { enabled: true, opacity: 0.5, blend: 'multiply' } });
  const noSource = { paper: px(ctx, 100, 320) };
  return { contain, cover, multiply, normalHalf, noSource };
}

/** Directory destination via OPFS (no picker needed in automation), JPEG format. */
async function directoryCheck() {
  const frames = await makeFrames();
  const root = await navigator.storage.getDirectory();
  const name = `export-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const dir = await root.getDirectoryHandle(name, { create: true });
  const res = await exportFrames(
    { timeline: timeline(COLOURS.length, 2), frames },
    { ...DEFAULT_FRAMES_EXPORT, format: 'jpeg', quality: 0.9, prefix: 'shot_' },
    { kind: 'directory', handle: dir },
  );
  const manifest = JSON.parse(await (await (await dir.getFileHandle('timeline.json')).getFile()).text()) as TimelineManifest;
  const files: { name: string; type: string; magic: number[]; dist: number }[] = [];
  for (const f of manifest.frames) {
    const file = await (await dir.getFileHandle(f.file)).getFile();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const bmp = await createImageBitmap(file);
    files.push({ name: f.file, type: file.type, magic: Array.from(bytes.subarray(0, 3)), dist: dist(centrePixel(bmp, bmp.width, bmp.height), COLOURS[f.frameIndex]) });
    bmp.close();
  }
  await root.removeEntry(name, { recursive: true });
  return { count: res.count, zip: res.zip ?? null, manifest, files };
}

const api = { directoryCheck, composeCheck, caps, videoCheck, roundtripShape, hd, abortCheck, framesCheck };
(window as unknown as { mixyExport: typeof api }).mixyExport = api;
document.body.dataset.ready = '1';
