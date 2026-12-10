/**
 * VIDEO MODULE — owned by the video/sheets worker.
 * Reads a user's video file entirely in the browser and samples frames from it.
 */
import type { ExtractionSettings, SourceFrame, VideoInfo } from '../../core/types';
import type { TaskOptions } from '../notImplemented';
import { measureFps, openVideo, seekTo, throwIfAborted } from './element';
import { plannedFrameTimes as planTimes } from './frameTimes';

/** JPEG quality for extracted frames. */
export const FRAME_JPEG_QUALITY = 0.92;

/** Duration, size, aspect and (best-effort) native fps of a video file. */
export async function probeVideo(file: Blob): Promise<VideoInfo> {
  const { video, info, dispose } = await openVideo(file);
  try {
    let nativeFps: number | null = null;
    try {
      nativeFps = await measureFps(video);
    } catch {
      nativeFps = null;
    }
    return { ...info, nativeFps };
  } finally {
    dispose();
  }
}

/** Pure: the source timestamps (seconds) that `extractFrames` will sample. */
export function plannedFrameTimes(info: VideoInfo, settings: ExtractionSettings): number[] {
  return planTimes(info, settings);
}

/**
 * Sample frames. Frames are emitted in order through `onFrame` as they are decoded
 * (so the UI can stream thumbnails) and also returned at the end.
 * Each frame is a JPEG (quality 0.92) whose longest edge is ≤ `maxDimension` (never upscaled);
 * `timeSec` is the planned sample time and `index` runs 0..N-1.
 */
export async function extractFrames(
  file: Blob,
  settings: ExtractionSettings,
  opts: TaskOptions & { onFrame?: (f: SourceFrame) => void } = {},
): Promise<SourceFrame[]> {
  const { signal, onProgress, onFrame } = opts;
  const { video, info, dispose } = await openVideo(file, signal);
  try {
    const times = planTimes({ ...info, nativeFps: null }, settings);
    const total = times.length;
    onProgress?.({ phase: 'Extracting frames', done: 0, total });
    const max = Number.isFinite(settings.maxDimension) && settings.maxDimension > 0 ? settings.maxDimension : Infinity;
    const s = Math.min(1, max / Math.max(info.width, info.height));
    const w = Math.max(1, Math.round(info.width * s));
    const h = Math.max(1, Math.round(info.height * s));

    const out: SourceFrame[] = [];
    // Encoding runs while the next frame is being sought; each canvas snapshot is taken
    // synchronously when encoding starts, so a small pool of canvases is enough.
    const POOL = 3;
    const canvases = Array.from({ length: POOL }, () => makeCanvas(w, h));
    const pending: Promise<SourceFrame>[] = [];
    const flush = async (keep: number) => {
      while (pending.length > keep) {
        const f = await pending.shift()!;
        out.push(f);
        onFrame?.(f);
        onProgress?.({ phase: 'Extracting frames', done: out.length, total });
      }
    };

    for (let i = 0; i < total; i++) {
      throwIfAborted(signal);
      await seekTo(video, times[i], signal);
      const canvas = canvases[i % POOL];
      const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
      if (!ctx) throw new Error('2D canvas unavailable');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(video, 0, 0, w, h);
      const index = i;
      const timeSec = times[i];
      pending.push(encodeJpeg(canvas).then((blob) => ({ index, timeSec, blob, width: w, height: h })));
      await flush(POOL - 1);
    }
    await flush(0);
    throwIfAborted(signal);
    return out;
  } finally {
    dispose();
  }
}

function makeCanvas(w: number, h: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function encodeJpeg(canvas: OffscreenCanvas | HTMLCanvasElement): Promise<Blob> {
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type: 'image/jpeg', quality: FRAME_JPEG_QUALITY });
  return new Promise((res, rej) =>
    canvas.toBlob((b) => (b ? res(b) : rej(new Error('Could not encode frame'))), 'image/jpeg', FRAME_JPEG_QUALITY),
  );
}
