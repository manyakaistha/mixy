import { describe, expect, it } from 'vitest';
import type { PlaybackMode, Timeline } from '../../core/types';
import { expandTimeline, playbackSequence, runsOf, timelineDurationSec } from './index';

function tl(items: [number, number, boolean?][], playback: PlaybackMode = 'once', loops = 1, fps = 24): Timeline {
  return { fps, playback, loops, items: items.map(([frameIndex, hold, enabled = true]) => ({ frameIndex, hold, enabled })) };
}

describe('expandTimeline', () => {
  it('returns [] for an empty timeline in every playback mode', () => {
    for (const mode of ['once', 'loop', 'pingpong'] as const) expect(expandTimeline(tl([], mode, 3))).toEqual([]);
  });

  it('holds 1 → one output frame per drawing', () => {
    expect(expandTimeline(tl([[0, 1], [1, 1], [2, 1]]))).toEqual([0, 1, 2]);
  });

  it('repeats each frameIndex `hold` times, including uneven holds', () => {
    expect(expandTimeline(tl([[0, 2], [1, 2], [2, 2]]))).toEqual([0, 0, 1, 1, 2, 2]);
    expect(expandTimeline(tl([[5, 1], [3, 3], [9, 2]]))).toEqual([5, 3, 3, 3, 9, 9]);
  });

  it('keeps timeline order (not frameIndex order) and allows the same drawing twice', () => {
    expect(expandTimeline(tl([[4, 1], [1, 2], [4, 1]]))).toEqual([4, 1, 1, 4]);
  });

  it('skips disabled items', () => {
    expect(expandTimeline(tl([[0, 2], [1, 2, false], [2, 1]]))).toEqual([0, 0, 2]);
    expect(expandTimeline(tl([[0, 2, false], [1, 2, false]]))).toEqual([]);
  });

  it('normalises holds: 0/negative/NaN contribute nothing, fractions round', () => {
    expect(expandTimeline(tl([[0, 0], [1, -2], [2, Number.NaN], [3, 1.6], [4, 1.4]]))).toEqual([3, 3, 4]);
  });

  it('loop repeats the whole sequence `loops` times', () => {
    expect(expandTimeline(tl([[0, 2], [1, 1]], 'loop', 3))).toEqual([0, 0, 1, 0, 0, 1, 0, 0, 1]);
    expect(expandTimeline(tl([[0, 1], [1, 1]], 'loop', 1))).toEqual([0, 1]);
  });

  it('loop count < 1 or non-finite is treated as 1; fractional floors', () => {
    expect(expandTimeline(tl([[0, 1], [1, 1]], 'loop', 0))).toEqual([0, 1]);
    expect(expandTimeline(tl([[0, 1], [1, 1]], 'loop', Number.NaN))).toEqual([0, 1]);
    expect(expandTimeline(tl([[0, 1], [1, 1]], 'loop', 2.9))).toEqual([0, 1, 0, 1]);
  });

  it('loops is ignored for once/pingpong', () => {
    expect(expandTimeline(tl([[0, 1], [1, 1]], 'once', 5))).toEqual([0, 1]);
    expect(expandTimeline(tl([[0, 1], [1, 1], [2, 1]], 'pingpong', 5))).toEqual([0, 1, 2, 1]);
  });

  it('pingpong: A B C → A B C B (ends not duplicated)', () => {
    expect(expandTimeline(tl([[0, 1], [1, 1], [2, 1]], 'pingpong'))).toEqual([0, 1, 2, 1]);
    expect(expandTimeline(tl([[0, 1], [1, 1], [2, 1], [3, 1]], 'pingpong'))).toEqual([0, 1, 2, 3, 2, 1]);
  });

  it('pingpong respects holds per drawing (works by item, not by output frame)', () => {
    // A×2 B×1 C×3 → A A B C C C B
    expect(expandTimeline(tl([[0, 2], [1, 1], [2, 3]], 'pingpong'))).toEqual([0, 0, 1, 2, 2, 2, 1]);
    expect(expandTimeline(tl([[0, 2], [1, 2], [2, 2]], 'pingpong'))).toEqual([0, 0, 1, 1, 2, 2, 1, 1]);
  });

  it('pingpong edge cases: 0, 1 and 2 drawings', () => {
    expect(expandTimeline(tl([], 'pingpong'))).toEqual([]);
    expect(expandTimeline(tl([[7, 3]], 'pingpong'))).toEqual([7, 7, 7]);
    expect(expandTimeline(tl([[0, 1], [1, 2]], 'pingpong'))).toEqual([0, 1, 1]);
  });

  it('pingpong ignores disabled items when choosing the ends', () => {
    expect(expandTimeline(tl([[9, 1, false], [0, 1], [1, 1], [2, 1], [8, 1, false]], 'pingpong'))).toEqual([0, 1, 2, 1]);
  });

  it('pingpong reverses by item even if the same frameIndex appears twice', () => {
    // A B A → A B A B (items reversed, ends dropped), not deduplicated by frameIndex
    expect(expandTimeline(tl([[0, 1], [1, 1], [0, 1]], 'pingpong'))).toEqual([0, 1, 0, 1]);
  });

  it('does not mutate the input', () => {
    const t = tl([[0, 2], [1, 1], [2, 3]], 'pingpong');
    const snapshot = JSON.stringify(t);
    expandTimeline(t);
    expect(JSON.stringify(t)).toBe(snapshot);
  });
});

describe('helpers', () => {
  it('timelineDurationSec = output frames / fps', () => {
    expect(timelineDurationSec(tl([[0, 2], [1, 2], [2, 2], [3, 2], [4, 2], [5, 2]]))).toBeCloseTo(0.5);
    expect(timelineDurationSec(tl([]))).toBe(0);
  });

  it('playbackSequence lists drawings (one per item shown)', () => {
    expect(playbackSequence(tl([[0, 2], [1, 1], [2, 3]], 'pingpong')).map((i) => i.frameIndex)).toEqual([0, 1, 2, 1]);
  });

  it('runsOf collapses consecutive repeats', () => {
    expect(runsOf([0, 0, 1, 2, 2, 2, 1])).toEqual([
      { frameIndex: 0, start: 0, length: 2 },
      { frameIndex: 1, start: 2, length: 1 },
      { frameIndex: 2, start: 3, length: 3 },
      { frameIndex: 1, start: 6, length: 1 },
    ]);
    expect(runsOf([])).toEqual([]);
  });
});
