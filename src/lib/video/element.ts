/**
 * Browser-only helpers around a muted HTMLVideoElement playing an object URL.
 */
import type { VideoInfo } from '../../core/types';

export interface OpenedVideo {
  video: HTMLVideoElement;
  info: Omit<VideoInfo, 'nativeFps'>;
  dispose(): void;
}

type VideoWithRvfc = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number; presentedFrames: number }) => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

export function abortError(): Error {
  return new DOMException('The operation was aborted.', 'AbortError');
}

export function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : abortError();
}

/** Resolve on the first of `events`, reject on `error`/abort/timeout. Listeners are always removed. */
function waitFor(
  el: HTMLMediaElement,
  events: string[],
  { signal, timeoutMs = 15_000, what = events.join('/') }: { signal?: AbortSignal; timeoutMs?: number; what?: string } = {},
): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = (fn: () => void) => {
      clearTimeout(timer);
      for (const e of events) el.removeEventListener(e, onOk);
      el.removeEventListener('error', onErr);
      signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const onOk = () => done(resolve);
    const onErr = () => done(() => reject(mediaError(el)));
    const onAbort = () => done(() => reject(signal?.reason instanceof Error ? signal.reason : abortError()));
    const timer = setTimeout(() => done(() => reject(new Error(`Timed out waiting for video ${what}`))), timeoutMs);
    for (const e of events) el.addEventListener(e, onOk);
    el.addEventListener('error', onErr);
    signal?.addEventListener('abort', onAbort);
    if (signal?.aborted) onAbort();
  });
}

function mediaError(el: HTMLMediaElement): Error {
  const code = el.error?.code;
  const reason =
    code === 4 ? 'this video format or codec is not supported by the browser' : code === 3 ? 'the video could not be decoded' : el.error?.message || 'the video could not be read';
  return new Error(`Could not open video: ${reason}.`);
}

/** Open a file in a muted, paused video element and wait until the first frame is decodable. */
export async function openVideo(file: Blob, signal?: AbortSignal): Promise<OpenedVideo> {
  throwIfAborted(signal);
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    video.pause();
    video.removeAttribute('src');
    video.load(); // release the decoder
    URL.revokeObjectURL(url);
  };
  try {
    video.src = url;
    if (video.readyState < 1) await waitFor(video, ['loadedmetadata'], { signal, what: 'metadata' });
    let durationSec = video.duration;
    if (!Number.isFinite(durationSec)) {
      // MediaRecorder WebM files report Infinity until the end has been seen once.
      video.currentTime = Number.MAX_SAFE_INTEGER;
      await waitFor(video, ['seeked', 'durationchange'], { signal, what: 'duration' });
      durationSec = video.duration;
      video.currentTime = 0;
      await waitFor(video, ['seeked'], { signal, what: 'seek' });
    }
    if (video.readyState < 2) await waitFor(video, ['loadeddata'], { signal, what: 'first frame' });
    const width = video.videoWidth;
    const height = video.videoHeight;
    if (!width || !height) throw new Error('Could not open video: it has no video track.');
    if (!Number.isFinite(durationSec) || durationSec <= 0) throw new Error('Could not open video: unknown duration.');
    return { video, info: { durationSec, width, height, aspect: width / height }, dispose };
  } catch (e) {
    dispose();
    throw e;
  }
}

/**
 * Seek to `t` and resolve once the frame at `t` is ready to draw: `seeked`, plus a
 * `requestVideoFrameCallback` (raced against a short timeout, since it may never fire for a
 * detached element or when the displayed frame doesn't change).
 */
export async function seekTo(video: HTMLVideoElement, t: number, signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  if (Math.abs(video.currentTime - t) < 1e-6 && !video.seeking && video.readyState >= 2) return;
  const v = video as VideoWithRvfc;
  let handle: number | undefined;
  const painted = v.requestVideoFrameCallback
    ? new Promise<void>((res) => {
        handle = v.requestVideoFrameCallback!(() => res());
      })
    : null;
  const seeked = waitFor(video, ['seeked'], { signal, what: `seek to ${t.toFixed(3)}s` });
  video.currentTime = t;
  try {
    await seeked;
  } catch (e) {
    if (handle !== undefined) v.cancelVideoFrameCallback?.(handle);
    throw e;
  }
  if (painted) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([painted, new Promise<void>((res) => (timer = setTimeout(res, 120)))]);
    clearTimeout(timer);
    if (handle !== undefined) v.cancelVideoFrameCallback?.(handle);
  }
  if (video.readyState < 2) await waitFor(video, ['canplay', 'loadeddata'], { signal, what: 'frame data' });
}

const COMMON_FPS = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 90, 100, 119.88, 120];

/** Snap a measured rate to a common one when within 1.5 %. */
export function snapFps(measured: number): number {
  let best = COMMON_FPS[0];
  for (const f of COMMON_FPS) if (Math.abs(measured - f) / f < Math.abs(measured - best) / best) best = f;
  return Math.abs(measured - best) / best < 0.015 ? best : Math.round(measured * 100) / 100;
}

/**
 * Best-effort native frame rate: play muted for a moment and take the median media-time
 * delta between consecutive presented frames. Returns null on any failure (autoplay
 * blocked, no rVFC, too few frames, timeout). Leaves the video paused at t = 0.
 */
export async function measureFps(video: HTMLVideoElement, maxMs = 700): Promise<number | null> {
  const v = video as VideoWithRvfc;
  if (!v.requestVideoFrameCallback) return null;
  const samples: { mediaTime: number; presented: number }[] = [];
  let handle: number | undefined;
  let stop = false;
  try {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, maxMs);
      const onFrame = (_now: number, meta: { mediaTime: number; presentedFrames: number }) => {
        samples.push({ mediaTime: meta.mediaTime, presented: meta.presentedFrames });
        if (stop || samples.length >= 16) {
          clearTimeout(timer);
          resolve();
          return;
        }
        handle = v.requestVideoFrameCallback!(onFrame);
      };
      handle = v.requestVideoFrameCallback!(onFrame);
      video.play().catch(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  } catch {
    return null;
  } finally {
    stop = true;
    if (handle !== undefined) v.cancelVideoFrameCallback?.(handle);
    video.pause();
  }
  const deltas: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    const dFrames = samples[i].presented - samples[i - 1].presented;
    const dt = samples[i].mediaTime - samples[i - 1].mediaTime;
    if (dFrames === 1 && dt > 1e-4) deltas.push(dt);
  }
  if (deltas.length < 3) return null;
  deltas.sort((a, b) => a - b);
  const median = deltas[deltas.length >> 1];
  const fps = 1 / median;
  return fps >= 1 && fps <= 240 ? snapFps(fps) : null;
}
