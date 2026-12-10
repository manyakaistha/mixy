import { describe, expect, it } from 'vitest';
import { DEFAULT_EXTRACTION } from '../../core/defaults';
import type { ExtractionSettings, VideoInfo } from '../../core/types';
import { plannedFrameTimes } from './index';

const info = (durationSec: number): VideoInfo => ({ durationSec, width: 640, height: 360, aspect: 16 / 9, nativeFps: 30 });
const fps = (f: number, extra: Partial<ExtractionSettings> = {}): ExtractionSettings => ({ ...DEFAULT_EXTRACTION, mode: 'fps', fps: f, ...extra });
const count = (c: number, extra: Partial<ExtractionSettings> = {}): ExtractionSettings => ({ ...DEFAULT_EXTRACTION, mode: 'count', count: c, ...extra });

function expectValid(times: number[], start: number, end: number, duration: number) {
  for (let i = 0; i < times.length; i++) {
    expect(times[i]).toBeGreaterThanOrEqual(start - 1e-9);
    expect(times[i]).toBeLessThan(end);
    expect(times[i]).toBeLessThan(duration);
    if (i) expect(times[i]).toBeGreaterThan(times[i - 1]);
  }
}

describe('plannedFrameTimes — fps mode', () => {
  it('samples 12 fps over a 4 s clip → 48 frames at i/12', () => {
    const t = plannedFrameTimes(info(4), fps(12));
    expect(t).toHaveLength(48);
    expect(t[0]).toBe(0);
    expect(t[1]).toBeCloseTo(1 / 12, 6);
    expect(t[47]).toBeCloseTo(47 / 12, 6);
    expectValid(t, 0, 4, 4);
  });

  it('excludes the end time exactly (half-open range)', () => {
    expect(plannedFrameTimes(info(1), fps(10))).toHaveLength(10);
    // 0.1 + 9/10 is 0.9999999999999999 in floating point — must still be excluded.
    const t = plannedFrameTimes(info(2), fps(10, { startSec: 0.1, endSec: 1 }));
    expect(t).toHaveLength(9);
    expect(t[8]).toBeCloseTo(0.9, 6);
  });

  it('does not accumulate float error over long runs', () => {
    const t = plannedFrameTimes(info(600), fps(24));
    expect(t).toHaveLength(600 * 24);
    expect(t[t.length - 1]).toBeCloseTo((600 * 24 - 1) / 24, 6);
  });

  it('handles non-integer products (fps × span)', () => {
    // 1.05 s at 10 fps → 0, 0.1, …, 1.0 = 11 frames
    expect(plannedFrameTimes(info(1.05), fps(10))).toHaveLength(11);
    // 2.5 s at 12 fps → ceil(30) = 30 frames
    expect(plannedFrameTimes(info(2.5), fps(12))).toHaveLength(30);
  });

  it('trims with startSec/endSec', () => {
    const t = plannedFrameTimes(info(10), fps(12, { startSec: 2, endSec: 3 }));
    expect(t).toHaveLength(12);
    expect(t[0]).toBe(2);
    expectValid(t, 2, 3, 10);
  });

  it('clamps endSec past the duration and negative startSec', () => {
    const t = plannedFrameTimes(info(4), fps(12, { startSec: -5, endSec: 99 }));
    expect(t).toHaveLength(48);
    expectValid(t, 0, 4, 4);
  });

  it('returns [] for empty or invalid ranges and rates', () => {
    expect(plannedFrameTimes(info(4), fps(12, { startSec: 3, endSec: 3 }))).toEqual([]);
    expect(plannedFrameTimes(info(4), fps(12, { startSec: 3, endSec: 2 }))).toEqual([]);
    expect(plannedFrameTimes(info(4), fps(12, { startSec: 5 }))).toEqual([]);
    expect(plannedFrameTimes(info(4), fps(0))).toEqual([]);
    expect(plannedFrameTimes(info(4), fps(-1))).toEqual([]);
    expect(plannedFrameTimes(info(4), fps(Number.NaN))).toEqual([]);
    expect(plannedFrameTimes(info(0), fps(12))).toEqual([]);
    expect(plannedFrameTimes(info(Number.NaN), fps(12))).toEqual([]);
    expect(plannedFrameTimes(info(Number.POSITIVE_INFINITY), fps(12))).toEqual([]);
  });

  it('keeps a frame for a clip shorter than one sample interval', () => {
    expect(plannedFrameTimes(info(0.05), fps(12))).toEqual([0]);
  });
});

describe('plannedFrameTimes — count mode', () => {
  it('spreads N frames evenly over [start, end)', () => {
    const t = plannedFrameTimes(info(4), count(8));
    expect(t).toEqual([0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5]);
  });

  it('respects trimming', () => {
    const t = plannedFrameTimes(info(10), count(4, { startSec: 2, endSec: 6 }));
    expect(t).toEqual([2, 3, 4, 5]);
  });

  it('count = 1 samples the start', () => {
    expect(plannedFrameTimes(info(4), count(1, { startSec: 1.5 }))).toEqual([1.5]);
  });

  it('count = 0, negative or non-integer', () => {
    expect(plannedFrameTimes(info(4), count(0))).toEqual([]);
    expect(plannedFrameTimes(info(4), count(-3))).toEqual([]);
    expect(plannedFrameTimes(info(4), count(2.9))).toEqual([0, 2]);
  });

  it('never reaches the end of the clip even when end = duration', () => {
    const t = plannedFrameTimes(info(3), count(300));
    expect(t).toHaveLength(300);
    expectValid(t, 0, 3, 3);
  });

  it('dedupes when the clip is too short for the requested count', () => {
    const t = plannedFrameTimes(info(0.000003), count(10));
    expectValid(t, 0, 0.000003, 0.000003);
    expect(t.length).toBeLessThanOrEqual(10);
  });
});
