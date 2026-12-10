/**
 * MP4 path: WebCodecs VideoEncoder (H.264) → mp4-muxer (fast-start, in memory).
 * Runs as fast as the encoder allows (no real-time pacing), with bounded memory via encoder backpressure.
 */
import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import type { VideoExportSettings } from '../../core/types';
import type { TaskOptions } from '../notImplemented';
import { abortError, BitmapCache, throwIfAborted } from './bitmaps';
import { evenSize } from './codec';
import { composeBlank, composeFrame } from './compose';
import type { ExportInput } from './index';
import { expandTimeline } from './timeline';

/** Max frames queued inside the encoder before we wait for it to drain. */
const MAX_QUEUE = 8;

export interface EncodeResult {
  blob: Blob;
  codec: string;
  width: number;
  height: number;
  frameCount: number;
}

function waitForDequeue(encoder: VideoEncoder): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      encoder.removeEventListener('dequeue', finish);
      resolve();
    };
    encoder.addEventListener('dequeue', finish);
    // Fallback for engines without the 'dequeue' event.
    setTimeout(finish, 20);
  });
}

export async function encodeMp4(
  input: ExportInput,
  settings: VideoExportSettings,
  config: VideoEncoderConfig,
  opts: TaskOptions = {},
): Promise<EncodeResult> {
  const { signal, onProgress } = opts;
  const fps = input.timeline.fps > 0 ? input.timeline.fps : 24;
  const { width, height } = evenSize(settings.width, settings.height);
  const seq = expandTimeline(input.timeline);
  const total = seq.length;
  onProgress?.({ phase: 'Preparing', done: 0, total });
  throwIfAborted(signal);
  if (total === 0) throw new Error('Nothing to export: the timeline has no enabled frames.');

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: 'avc', width, height, frameRate: fps },
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset',
  });

  let encodeError: unknown = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => {
      encodeError = e;
    },
  });
  encoder.configure({ ...config, width, height, framerate: fps });

  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { alpha: false }) as OffscreenCanvasRenderingContext2D | null;
  if (!ctx) throw new Error('2D canvas unavailable');
  const scans = new BitmapCache(input.frames);
  const sources = new BitmapCache(settings.overlaySource.enabled ? input.sourceFrames : undefined);
  const keyEvery = Math.max(1, Math.round(fps * 2));

  const onAbort = () => {
    if (encoder.state !== 'closed') encoder.close();
  };
  signal?.addEventListener('abort', onAbort);

  try {
    let prevIndex: number | null = null;
    for (let i = 0; i < total; i++) {
      throwIfAborted(signal);
      if (encodeError) throw encodeError;
      const idx = seq[i];
      // Held frames reuse the already-composed canvas: no decode, no redraw.
      if (idx !== prevIndex) {
        const scan = await scans.get(idx);
        const src = settings.overlaySource.enabled ? await sources.get(idx) : null;
        if (scan) composeFrame(ctx, scan, src, { ...settings, width, height });
        else composeBlank(ctx, { width, height, background: settings.background });
        prevIndex = idx;
      }
      const timestamp = Math.round((i * 1e6) / fps);
      const duration = Math.round(((i + 1) * 1e6) / fps) - timestamp;
      const frame = new VideoFrame(canvas, { timestamp, duration });
      try {
        encoder.encode(frame, { keyFrame: i % keyEvery === 0 });
      } finally {
        frame.close();
      }
      while (encoder.encodeQueueSize > MAX_QUEUE) {
        await waitForDequeue(encoder);
        throwIfAborted(signal);
        if (encodeError) throw encodeError;
      }
      onProgress?.({ phase: 'Encoding', done: i + 1, total });
    }

    onProgress?.({ phase: 'Finalizing', done: total, total });
    await encoder.flush();
    throwIfAborted(signal);
    if (encodeError) throw encodeError;
    encoder.close();
    muxer.finalize();
    onProgress?.({ phase: 'Finalizing', done: total, total });
    return {
      blob: new Blob([target.buffer], { type: 'video/mp4' }),
      codec: config.codec,
      width,
      height,
      frameCount: total,
    };
  } catch (e) {
    if (encoder.state !== 'closed') encoder.close();
    if (signal?.aborted) throw abortError();
    throw e;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    scans.close();
    sources.close();
  }
}
