import { describe, expect, it } from 'vitest';
import type { Timeline } from '../../core/types';
import { DEFAULT_FRAMES_EXPORT } from '../../core/defaults';
import { avcCodecCandidates, avcLevelFor, evenSize, fitRect, fixWebmDuration, frameFileName, planFrameFiles } from './index';

describe('evenSize', () => {
  it('rounds down to even, min 2', () => {
    expect(evenSize(641, 361)).toEqual({ width: 640, height: 360 });
    expect(evenSize(1920, 1080)).toEqual({ width: 1920, height: 1080 });
    expect(evenSize(1, 0)).toEqual({ width: 2, height: 2 });
  });
});

describe('avc level selection', () => {
  it('picks the smallest level that fits', () => {
    expect(avcLevelFor(640, 360, 24, 2e6)).toBe(30); // 920 MBs
    expect(avcLevelFor(1280, 720, 30, 5e6)).toBe(31); // 3600 MBs
    expect(avcLevelFor(1920, 1080, 24, 8e6)).toBe(40); // 8160 MBs
    expect(avcLevelFor(1920, 1080, 60, 8e6)).toBe(42);
    expect(avcLevelFor(3840, 2160, 30, 20e6)).toBe(51);
  });
  it('bitrate can push the level up (Main), High gets 1.25× headroom', () => {
    expect(avcLevelFor(640, 360, 24, 12e6)).toBe(31);
    expect(avcLevelFor(640, 360, 24, 12e6, 1.25)).toBe(30);
  });
  it('codec strings: High, Main, Constrained Baseline, Baseline', () => {
    expect(avcCodecCandidates(1920, 1080, 24, 8e6)).toEqual(['avc1.640028', 'avc1.4D4028', 'avc1.42E028', 'avc1.420028']);
    expect(avcCodecCandidates(640, 360, 24, 2e6)[0]).toBe('avc1.64001E');
  });
});

describe('fitRect', () => {
  it('contain letterboxes and centers', () => {
    expect(fitRect(320, 180, 640, 640, 'contain')).toEqual({ x: 0, y: 140, width: 640, height: 360 });
  });
  it('cover crops and centers', () => {
    const r = fitRect(320, 180, 640, 640, 'cover');
    expect(r.height).toBe(640);
    expect(r.width).toBeCloseTo(1137.78, 1);
    expect(r.x).toBeCloseTo((640 - r.width) / 2, 6);
    expect(r.y).toBe(0);
  });
});

describe('frame files', () => {
  const t: Timeline = {
    fps: 24,
    playback: 'pingpong',
    loops: 1,
    items: [
      { frameIndex: 3, hold: 2, enabled: true },
      { frameIndex: 4, hold: 1, enabled: false },
      { frameIndex: 5, hold: 3, enabled: true },
      { frameIndex: 6, hold: 1, enabled: true },
    ],
  };
  it('names are 1-based, 4-digit padded, jpeg → .jpg, separators sanitised', () => {
    expect(frameFileName('frame_', 1, 'png')).toBe('frame_0001.png');
    expect(frameFileName('', 12, 'jpeg')).toBe('0012.jpg');
    expect(frameFileName('a/b', 3, 'webp')).toBe('a_b0003.webp');
  });
  it('one file per enabled drawing, holds + playback in the manifest', () => {
    const m = planFrameFiles(t, DEFAULT_FRAMES_EXPORT);
    expect(m.frames).toEqual([
      { file: 'frame_0001.png', frameIndex: 3, hold: 2 },
      { file: 'frame_0002.png', frameIndex: 5, hold: 3 },
      { file: 'frame_0003.png', frameIndex: 6, hold: 1 },
    ]);
    expect(m.playback).toBe('pingpong');
    expect(m.outputFrameCount).toBe(2 + 3 + 1 + 3);
  });
  it('expandHolds: one file per output frame, playback baked in', () => {
    const m = planFrameFiles(t, { ...DEFAULT_FRAMES_EXPORT, expandHolds: true });
    expect(m.frames.map((f) => f.frameIndex)).toEqual([3, 3, 5, 5, 5, 6, 5, 5, 5]);
    expect(m.frames.every((f) => f.hold === 1)).toBe(true);
    expect(m.frames[8].file).toBe('frame_0009.png');
    expect(m.playback).toBe('once');
  });
});

describe('fixWebmDuration', () => {
  // EBML header, Segment (unknown size) › Info { TimecodeScale 1e6 } › Cluster
  const ebml = [0x1a, 0x45, 0xdf, 0xa3, 0x84, 0x42, 0x86, 0x81, 0x01];
  const info = [0x15, 0x49, 0xa9, 0x66, 0x87, 0x2a, 0xd7, 0xb1, 0x83, 0x0f, 0x42, 0x40];
  const cluster = [0x1f, 0x43, 0xb6, 0x75, 0x81, 0x00];
  const seg = [0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
  const file = new Uint8Array([...ebml, ...seg, ...info, ...cluster]);

  it('inserts a float64 Duration in ms into Info and grows its size', () => {
    const out = fixWebmDuration(file, 500);
    expect(out.length).toBe(file.length + 11);
    const infoAt = ebml.length + seg.length;
    expect(out[infoAt + 4]).toBe(0x87 + 11);
    const durAt = infoAt + 5 + 7;
    expect([...out.subarray(durAt, durAt + 3)]).toEqual([0x44, 0x89, 0x88]);
    expect(new DataView(out.buffer, durAt + 3, 8).getFloat64(0)).toBe(500);
    expect([...out.subarray(out.length - cluster.length)]).toEqual(cluster);
  });
  it('overwrites an existing Duration in place', () => {
    const once = fixWebmDuration(file, 500);
    const twice = fixWebmDuration(once, 1234);
    expect(twice.length).toBe(once.length);
    expect(new DataView(twice.buffer, twice.length - cluster.length - 8, 8).getFloat64(0)).toBe(1234);
  });
  it('returns garbage input unchanged', () => {
    const junk = new Uint8Array([0, 0, 0]);
    expect(fixWebmDuration(junk, 1)).toBe(junk);
  });
});
