/**
 * Pure, DOM-free timeline maths (runs in Node tests, workers and the UI alike).
 */
import type { Timeline, TimelineItem } from '../../core/types';

/**
 * Normalised hold for one item: rounded to an integer, never negative.
 * A hold of 0 (or NaN) means the item contributes no output frames — it behaves like a disabled item.
 */
export function normalizeHold(hold: number): number {
  if (!Number.isFinite(hold)) return 0;
  return Math.max(0, Math.round(hold));
}

/** Normalised loop count: integer ≥ 1 (non-finite → 1). */
export function normalizeLoops(loops: number): number {
  if (!Number.isFinite(loops)) return 1;
  return Math.max(1, Math.floor(loops));
}

/** Enabled items with a positive hold, in timeline order — i.e. the drawings that actually render. */
export function activeItems(timeline: Timeline): TimelineItem[] {
  return timeline.items.filter((it) => it.enabled && normalizeHold(it.hold) > 0);
}

/**
 * The drawing sequence after playback mode, before holds are applied (one entry per drawing shown).
 *  - once:     A B C
 *  - loop ×2:  A B C A B C
 *  - pingpong: A B C B   (reversed tail without repeating either end, so it loops seamlessly)
 */
export function playbackSequence(timeline: Timeline): TimelineItem[] {
  const items = activeItems(timeline);
  switch (timeline.playback) {
    case 'loop': {
      const n = normalizeLoops(timeline.loops);
      const out: TimelineItem[] = [];
      for (let i = 0; i < n; i++) out.push(...items);
      return out;
    }
    case 'pingpong': {
      // Reverse by drawing (item), dropping the last and the first so neither end is duplicated.
      const back = items.slice(1, -1).reverse();
      return [...items, ...back];
    }
    case 'once':
    default:
      return items;
  }
}

/** frameIndex for every output frame, after holds, disabled items and playback mode. */
export function expandTimeline(timeline: Timeline): number[] {
  const out: number[] = [];
  for (const it of playbackSequence(timeline)) {
    const h = normalizeHold(it.hold);
    for (let k = 0; k < h; k++) out.push(it.frameIndex);
  }
  return out;
}

/** Collapse an expanded sequence into runs: [{frameIndex, start, length}] (handy for caching/encoding). */
export function runsOf(seq: number[]): { frameIndex: number; start: number; length: number }[] {
  const runs: { frameIndex: number; start: number; length: number }[] = [];
  for (let i = 0; i < seq.length; i++) {
    const last = runs[runs.length - 1];
    if (last && last.frameIndex === seq[i]) last.length++;
    else runs.push({ frameIndex: seq[i], start: i, length: 1 });
  }
  return runs;
}
