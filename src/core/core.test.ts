import { describe, expect, it } from 'vitest';
import { DEFAULT_SHEET, defaultHold, defaultTimeline } from './defaults';
import { LAYOUT_V1, layoutFromGeometry, planSheets, suggestGrid } from './layout';
import { PAPERS } from './paper';
import { decodeSheetCode, encodeSheetCode, SHEET_CODE_LENGTH } from './sheetCode';

const R16x9 = 16 / 9;

describe('planSheets', () => {
  it('fits 8 frames of 16:9 on A4 portrait with large cells', () => {
    const plan = planSheets(DEFAULT_SHEET, 100, R16x9);
    expect(plan.framesPerSheet).toBe(8);
    expect(plan.sheetCount).toBe(13);
    expect(plan.geometry.cellWidthMm).toBeGreaterThan(85);
    expect(plan.clamped).toBe(false);
  });

  it('keeps every cell inside the drawing area and clear of markers', () => {
    const plan = planSheets(DEFAULT_SHEET, 8, R16x9);
    const { drawingArea: a, cells, markers } = plan.layout;
    for (const c of cells) {
      expect(c.x).toBeGreaterThanOrEqual(a.x - 1e-6);
      expect(c.y).toBeGreaterThanOrEqual(a.y - 1e-6);
      expect(c.x + c.width).toBeLessThanOrEqual(a.x + a.width + 1e-6);
      expect(c.label.y + c.label.height).toBeLessThanOrEqual(a.y + a.height + 1e-6);
      for (const m of markers) {
        const overlapX = c.x < m.cx + m.size / 2 && c.x + c.width > m.cx - m.size / 2;
        const overlapY = c.y < m.cy + m.size / 2 && c.y + c.height > m.cy - m.size / 2;
        expect(overlapX && overlapY).toBe(false);
      }
    }
  });

  it('clamps an oversize frame width and honours a smaller one', () => {
    expect(planSheets({ ...DEFAULT_SHEET, frameWidthMm: 500 }, 8, R16x9).clamped).toBe(true);
    const p = planSheets({ ...DEFAULT_SHEET, frameWidthMm: 60 }, 8, R16x9);
    expect(p.geometry.cellWidthMm).toBe(60);
    expect(p.geometry.cellHeightMm).toBeCloseTo(33.7, 1);
  });

  it('rejects grids that make tiny cells', () => {
    expect(() => planSheets({ ...DEFAULT_SHEET, cols: 30, rows: 30 }, 8, R16x9)).toThrow(RangeError);
  });
});

describe('suggestGrid', () => {
  it('picks portrait 2×4 for 16:9 on A4', () => {
    expect(suggestGrid(PAPERS.A4, R16x9, 8)).toMatchObject({ orientation: 'portrait', cols: 2, rows: 4 });
  });
  it('picks a wide 4×2 grid for vertical 9:16 footage on A4', () => {
    expect(suggestGrid(PAPERS.A4, 9 / 16, 8)).toMatchObject({ cols: 4, rows: 2 });
  });
});

describe('sheet code', () => {
  it('round-trips and rebuilds the identical layout', () => {
    const plan = planSheets({ ...DEFAULT_SHEET, paper: PAPERS.Letter }, 50, R16x9);
    const payload = { projectId: 'AB12CD', sheetIndex: 4, firstFrameIndex: 32, geometry: plan.geometry };
    const code = encodeSheetCode(payload);
    expect(code).toHaveLength(SHEET_CODE_LENGTH);
    expect(code).toMatch(/^[0-9A-Z]+$/); // QR alphanumeric mode
    const decoded = decodeSheetCode(code);
    expect(decoded).toEqual(payload);
    expect(layoutFromGeometry(decoded!.geometry)).toEqual(plan.layout);
  });

  it('carries the print-run frame count, and omits it when unknown', () => {
    const geometry = planSheets(DEFAULT_SHEET, 20, R16x9).geometry;
    const withCount = decodeSheetCode(encodeSheetCode({ projectId: 'ABCDEF', sheetIndex: 2, firstFrameIndex: 16, frameCount: 20, geometry }));
    expect(withCount?.frameCount).toBe(20);
    const without = decodeSheetCode(encodeSheetCode({ projectId: 'ABCDEF', sheetIndex: 2, firstFrameIndex: 16, geometry }));
    expect(without && 'frameCount' in without).toBe(false);
    // Still fits QR version 2-M (alphanumeric capacity 38).
    expect(SHEET_CODE_LENGTH).toBeLessThanOrEqual(38);
  });

  it('rejects corrupted codes', () => {
    const code = encodeSheetCode({
      projectId: 'ZZZZZZ',
      sheetIndex: 0,
      firstFrameIndex: 0,
      geometry: planSheets(DEFAULT_SHEET, 8, R16x9).geometry,
    });
    const bad = code.slice(0, 10) + (code[10] === 'A' ? 'B' : 'A') + code.slice(11);
    expect(decodeSheetCode(bad)).toBeNull();
    expect(decodeSheetCode('hello')).toBeNull();
  });
});

describe('timeline defaults', () => {
  it('holds 12 fps drawings for two 24 fps frames', () => {
    expect(defaultHold(12)).toBe(2);
    const t = defaultTimeline([3, 1, 2]);
    expect(t.fps).toBe(24);
    expect(t.items.map((i) => i.frameIndex)).toEqual([1, 2, 3]);
    expect(t.items.every((i) => i.hold === 2)).toBe(true);
  });
});

it('layout constants keep the code square readable', () => {
  // A version-2 QR is 25 modules (+4 quiet zone each side ≈ 33). At 16 mm that is ≈0.48 mm/module,
  // ≈2.9 px at 150 dpi — the minimum scan resolution we support.
  expect(LAYOUT_V1.footerMm).toBeGreaterThanOrEqual(16);
});
