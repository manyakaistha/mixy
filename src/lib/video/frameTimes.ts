/**
 * Pure, DOM-free sampling maths for the video module (unit-tested in Node).
 */
import type { ExtractionSettings, VideoInfo } from '../../core/types';

/** Tolerance used for float comparisons on timestamps (seconds). */
const EPS = 1e-6;

/**
 * Last seekable timestamp. Seeking to exactly `duration` lands past the final frame
 * (or on nothing), so sample times are always kept a hair inside the clip.
 */
function lastSeekable(durationSec: number): number {
  return Math.max(0, durationSec - 1e-3);
}

/** Resolve the trimmed [start, end) range in seconds, clamped to the clip. */
export function resolveRange(info: VideoInfo, settings: ExtractionSettings): { start: number; end: number } {
  const dur = Number.isFinite(info.durationSec) && info.durationSec > 0 ? info.durationSec : 0;
  const rawStart = Number.isFinite(settings.startSec) ? settings.startSec : 0;
  const rawEnd = settings.endSec != null && Number.isFinite(settings.endSec) ? settings.endSec : dur;
  const start = Math.min(Math.max(0, rawStart), dur);
  const end = Math.min(Math.max(0, rawEnd), dur);
  return { start, end };
}

/** Round to the microsecond so times print cleanly and compare stably. */
function us(t: number): number {
  return Math.round(t * 1e6) / 1e6;
}

/**
 * The source timestamps (seconds) that `extractFrames` samples.
 *  - fps mode:   start + i/fps for every i with t < end
 *  - count mode: N timestamps spread evenly over [start, end), i.e. start + i·(end−start)/N
 * Times are strictly increasing, ≥ start, < end and < duration (kept inside the clip).
 * Returns [] for an empty or invalid range.
 */
export function plannedFrameTimes(info: VideoInfo, settings: ExtractionSettings): number[] {
  const { start, end } = resolveRange(info, settings);
  const span = end - start;
  if (!(span > EPS)) return [];
  const maxT = Math.max(start, lastSeekable(info.durationSec));

  let n: number;
  let at: (i: number) => number;
  if (settings.mode === 'count') {
    n = Number.isFinite(settings.count) ? Math.max(0, Math.floor(settings.count)) : 0;
    at = (i) => start + (i * span) / n;
  } else {
    const fps = settings.fps;
    if (!(Number.isFinite(fps) && fps > 0)) return [];
    // Count is computed once (never accumulate floats): the number of i ≥ 0 with i/fps < span.
    n = Math.max(0, Math.ceil(span * fps - EPS));
    at = (i) => start + i / fps;
  }

  const times: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = us(Math.min(at(i), maxT));
    if (times.length && t <= times[times.length - 1]) continue; // degenerate (e.g. very short clip)
    times.push(t);
  }
  return times;
}
