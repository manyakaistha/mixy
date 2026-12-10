/**
 * WebM fallback: <canvas>.captureStream(0) + MediaRecorder, pushing each output frame with requestFrame().
 *
 * Trade-off vs. the MP4 path: MediaRecorder timestamps frames by wall clock, so frames must be pushed in
 * real time — an N-second animation takes ≈ N seconds to export (the MP4 path is usually many times faster
 * than real time) and timing is only as accurate as the main-thread timers (a few ms of jitter). It also
 * needs an HTMLCanvasElement (no Worker / OffscreenCanvas). In exchange it works anywhere MediaRecorder can
 * record VP8/VP9, including browsers without WebCodecs H.264 encode.
 *
 * Chrome writes WebM without a Duration (it is a live format), so `<video>.duration` would be Infinity;
 * we patch the EBML Segment Info with the real duration after recording (`fixWebmDuration`).
 */
import type { VideoExportSettings } from '../../core/types';
import type { TaskOptions } from '../notImplemented';
import { abortError, BitmapCache, throwIfAborted } from './bitmaps';
import { evenSize } from './codec';
import { composeBlank, composeFrame } from './compose';
import type { ExportInput } from './index';
import type { EncodeResult } from './mp4';
import { expandTimeline } from './timeline';

export const WEBM_MIME_CANDIDATES = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];

export function pickWebmMime(): string | null {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return null;
  return WEBM_MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported(m)) ?? null;
}

function sleepUntil(t: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const ms = t - performance.now();
    if (signal?.aborted) return reject(abortError());
    if (ms <= 0) return resolve();
    const id = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(id);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function encodeWebm(input: ExportInput, settings: VideoExportSettings, opts: TaskOptions = {}): Promise<EncodeResult> {
  const { signal, onProgress } = opts;
  const mime = pickWebmMime();
  if (!mime) throw new Error('This browser can neither encode H.264 (WebCodecs) nor record WebM (MediaRecorder).');
  if (typeof document === 'undefined') throw new Error('WebM export needs a DOM <canvas> (it cannot run in a Worker).');
  const fps = input.timeline.fps > 0 ? input.timeline.fps : 24;
  const { width, height } = evenSize(settings.width, settings.height);
  const seq = expandTimeline(input.timeline);
  const total = seq.length;
  onProgress?.({ phase: 'Preparing', done: 0, total });
  throwIfAborted(signal);
  if (total === 0) throw new Error('Nothing to export: the timeline has no enabled frames.');

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('2D canvas unavailable');
  const scans = new BitmapCache(input.frames);
  const sources = new BitmapCache(settings.overlaySource.enabled ? input.sourceFrames : undefined);

  // Decode the first frame before starting the clock so it is not late.
  const draw = async (idx: number) => {
    const scan = await scans.get(idx);
    const src = settings.overlaySource.enabled ? await sources.get(idx) : null;
    if (scan) composeFrame(ctx, scan, src, { ...settings, width, height });
    else composeBlank(ctx, { width, height, background: settings.background });
  };
  await draw(seq[0]);

  const stream = canvas.captureStream(0);
  const track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;
  const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: Math.round(settings.bitrate) });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size) chunks.push(e.data);
  };
  const stopped = new Promise<void>((resolve, reject) => {
    recorder.onstop = () => resolve();
    recorder.onerror = (e) => reject((e as unknown as { error?: unknown }).error ?? new Error('MediaRecorder error'));
  });
  const started = new Promise<void>((resolve) => (recorder.onstart = () => resolve()));
  recorder.start(1000);

  try {
    await started;
    const t0 = performance.now();
    const period = 1000 / fps;
    let prevIndex = seq[0];
    for (let i = 0; i < total; i++) {
      const idx = seq[i];
      if (i > 0 && idx !== prevIndex) {
        await draw(idx); // decode ahead of the deadline …
        prevIndex = idx;
      }
      await sleepUntil(t0 + i * period, signal); // … then present on time.
      track.requestFrame();
      onProgress?.({ phase: 'Encoding', done: i + 1, total });
    }
    // Hold the last frame for its full period before stopping.
    await sleepUntil(t0 + total * period, signal);
    onProgress?.({ phase: 'Finalizing', done: total, total });
    recorder.stop();
    await stopped;
  } catch (e) {
    if (recorder.state !== 'inactive') recorder.stop();
    if (signal?.aborted) throw abortError();
    throw e;
  } finally {
    stream.getTracks().forEach((t) => t.stop());
    scans.close();
    sources.close();
  }

  const raw = new Uint8Array(await new Blob(chunks).arrayBuffer());
  const fixed = fixWebmDuration(raw, (total * 1000) / fps);
  onProgress?.({ phase: 'Finalizing', done: total, total });
  return {
    blob: new Blob([fixed.buffer as ArrayBuffer], { type: 'video/webm' }),
    codec: mime.includes('vp9') ? 'vp9' : mime.includes('vp8') ? 'vp8' : 'webm',
    width,
    height,
    frameCount: total,
  };
}

// ───────────────────────── EBML duration patch ─────────────────────────

const ID_SEGMENT = 0x18538067;
const ID_INFO = 0x1549a966;
const ID_CLUSTER = 0x1f43b675;
const ID_SEEKHEAD = 0x114d9b74;
const ID_TIMECODESCALE = 0x2ad7b1;
const ID_DURATION = 0x4489;

function vintLength(first: number): number {
  for (let i = 0; i < 8; i++) if (first & (0x80 >> i)) return i + 1;
  return 0;
}

function readId(b: Uint8Array, p: number): { id: number; len: number } | null {
  const len = vintLength(b[p]);
  if (!len || len > 4 || p + len > b.length) return null;
  let id = 0;
  for (let i = 0; i < len; i++) id = id * 256 + b[p + i];
  return { id, len };
}

function readSize(b: Uint8Array, p: number): { size: number; len: number; unknown: boolean } | null {
  const len = vintLength(b[p]);
  if (!len || p + len > b.length) return null;
  let v = b[p] & (0xff >> len);
  let allOnes = v === 0xff >> len;
  for (let i = 1; i < len; i++) {
    v = v * 256 + b[p + i];
    if (b[p + i] !== 0xff) allOnes = false;
  }
  return { size: v, len, unknown: allOnes };
}

function encodeSize(v: number, len: number): Uint8Array | null {
  if (v >= 2 ** (7 * len) - 1) return null;
  const out = new Uint8Array(len);
  let x = v;
  for (let i = len - 1; i >= 0; i--) {
    out[i] = x % 256;
    x = Math.floor(x / 256);
  }
  out[0] |= 0x80 >> (len - 1);
  return out;
}

/**
 * Set Segment › Info › Duration (ms, via TimecodeScale) on a MediaRecorder WebM.
 * Returns the input unchanged if the structure isn't what we expect (never throws).
 */
export function fixWebmDuration(b: Uint8Array, durationMs: number): Uint8Array {
  try {
    // Find the Segment at top level.
    let p = 0;
    let segDataStart = -1;
    let segSize: ReturnType<typeof readSize> = null;
    let segSizePos = -1;
    while (p < b.length) {
      const id = readId(b, p);
      if (!id) return b;
      const sz = readSize(b, p + id.len);
      if (!sz) return b;
      if (id.id === ID_SEGMENT) {
        segSizePos = p + id.len;
        segSize = sz;
        segDataStart = p + id.len + sz.len;
        break;
      }
      p += id.len + sz.len + sz.size;
    }
    if (segDataStart < 0 || !segSize) return b;

    // Find Info among the Segment's children (before the first Cluster).
    p = segDataStart;
    while (p < b.length) {
      const id = readId(b, p);
      if (!id) return b;
      const sz = readSize(b, p + id.len);
      if (!sz || sz.unknown) return b;
      if (id.id === ID_CLUSTER) return b;
      if (id.id === ID_SEEKHEAD) return b; // inserting bytes would invalidate seek offsets; not produced by Chrome.
      if (id.id === ID_INFO) {
        const infoSizePos = p + id.len;
        const infoStart = infoSizePos + sz.len;
        const infoEnd = infoStart + sz.size;
        let scale = 1_000_000;
        let q = infoStart;
        while (q < infoEnd) {
          const cid = readId(b, q);
          if (!cid) return b;
          const csz = readSize(b, q + cid.len);
          if (!csz) return b;
          const data = q + cid.len + csz.len;
          if (cid.id === ID_TIMECODESCALE) {
            let v = 0;
            for (let i = 0; i < csz.size; i++) v = v * 256 + b[data + i];
            if (v > 0) scale = v;
          } else if (cid.id === ID_DURATION) {
            // Overwrite in place.
            const out = b.slice();
            const dv = new DataView(out.buffer, data, csz.size);
            const value = (durationMs * 1e6) / scale;
            if (csz.size === 8) dv.setFloat64(0, value);
            else if (csz.size === 4) dv.setFloat32(0, value);
            else return b;
            return out;
          }
          q = data + csz.size;
        }
        // Insert a Duration (float64) at the end of Info.
        const el = new Uint8Array(11);
        el.set([0x44, 0x89, 0x88]);
        new DataView(el.buffer).setFloat64(3, (durationMs * 1e6) / scale);
        const newInfoSize = encodeSize(sz.size + el.length, sz.len) ?? encodeSize(sz.size + el.length, 8);
        if (!newInfoSize) return b;
        const grow = el.length + (newInfoSize.length - sz.len);
        let newSegSize: Uint8Array | null = null;
        if (!segSize.unknown) {
          newSegSize = encodeSize(segSize.size + grow, segSize.len);
          if (!newSegSize) return b;
        }
        const out = new Uint8Array(b.length + grow);
        let o = 0;
        const put = (part: Uint8Array) => {
          out.set(part, o);
          o += part.length;
        };
        put(b.subarray(0, infoSizePos));
        put(newInfoSize);
        put(b.subarray(infoStart, infoEnd));
        put(el);
        put(b.subarray(infoEnd));
        if (newSegSize) out.set(newSegSize, segSizePos);
        return out;
      }
      p += id.len + sz.len + sz.size;
    }
    return b;
  } catch {
    return b;
  }
}
