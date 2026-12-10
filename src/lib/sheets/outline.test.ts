import { describe, expect, it } from 'vitest';
import { outlineFromRgba } from './outline';

describe('outlineFromRgba', () => {
  it('traces the edge of a dark square and leaves flat areas white', () => {
    const w = 40;
    const h = 30;
    const data = new Uint8ClampedArray(w * h * 4).fill(255);
    for (let y = 10; y < 20; y++)
      for (let x = 10; x < 30; x++) {
        const o = (y * w + x) * 4;
        data[o] = data[o + 1] = data[o + 2] = 20;
      }
    const out = outlineFromRgba({ width: w, height: h, data });
    const grey = (x: number, y: number) => out.data[(y * w + x) * 4];
    expect(out.width).toBe(w);
    expect(grey(2, 2)).toBe(255); // flat background
    expect(grey(20, 15)).toBe(255); // flat interior
    expect(grey(10, 15)).toBeLessThan(200); // left edge
    expect(grey(20, 10)).toBeLessThan(200); // top edge
    expect(Math.min(...Array.from({ length: w * h }, (_, i) => out.data[i * 4]))).toBeGreaterThanOrEqual(150); // light grey, never black
    expect(out.data.every((v, i) => i % 4 !== 3 || v === 255)).toBe(true);
  });
});
