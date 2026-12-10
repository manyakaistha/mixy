import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SHEET } from '../../core/defaults';
import { planSheets } from '../../core/layout';
import { mmToPt, PAPERS } from '../../core/paper';
import type { ExportProgress, SheetSettings, SourceFrame } from '../../core/types';
import { generateSheetsPdf } from './index';
import { frameLabel, sniffImage } from './pdf';
import { JPEG_16x9, makePng } from './testFixtures';

function frames(n: number, kind: 'png' | 'jpeg' = 'png'): SourceFrame[] {
  return Array.from({ length: n }, (_, index) => {
    const bytes = kind === 'png' ? makePng(16, 9, index) : JPEG_16x9;
    return { index, timeSec: index / 12, blob: new Blob([bytes as BlobPart], { type: `image/${kind}` }), width: 16, height: 9 };
  });
}

async function build(n: number, settings: SheetSettings, kind: 'png' | 'jpeg' = 'png', projectName = 'Unit test') {
  const fs = frames(n, kind);
  const plan = planSheets(settings, fs.length, 16 / 9);
  const progress: ExportProgress[] = [];
  const bytes = await generateSheetsPdf(
    { frames: fs, plan, settings, projectId: 'ABC123', projectName },
    { onProgress: (p) => progress.push(p) },
  );
  const doc = await PDFDocument.load(bytes);
  return { plan, bytes, doc, progress };
}

function expectPageSizes(doc: PDFDocument, wMm: number, hMm: number) {
  for (const page of doc.getPages()) {
    const { width, height } = page.getSize();
    expect(Math.abs(width - mmToPt(wMm))).toBeLessThan(0.1);
    expect(Math.abs(height - mmToPt(hMm))).toBeLessThan(0.1);
  }
}

describe('generateSheetsPdf', () => {
  it('writes one A4 page per sheet for 48 frames (default 2×4 → 6 sheets)', async () => {
    const { plan, bytes, doc, progress } = await build(48, DEFAULT_SHEET);
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
    expect(plan.sheetCount).toBe(6);
    expect(doc.getPageCount()).toBe(plan.sheetCount);
    expectPageSizes(doc, plan.geometry.pageWidthMm, plan.geometry.pageHeightMm);
    expect(Math.abs(doc.getPage(0).getWidth() - 595.276)).toBeLessThan(0.1);
    expect(progress.filter((p) => p.phase === 'Building sheets').map((p) => p.done)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(progress.at(-1)).toMatchObject({ done: 6, total: 6 });
  });

  it.each([
    ['full', 'jpeg'],
    ['faded', 'jpeg'],
    ['blank', 'png'],
    ['full', 'png'],
  ] as const)('handles sourcePrint=%s with %s frames, partial last sheet', async (sourcePrint, kind) => {
    const settings: SheetSettings = { ...DEFAULT_SHEET, paper: PAPERS.A5, orientation: 'landscape', cols: 3, rows: 2, sourcePrint };
    const { plan, doc } = await build(10, settings, kind);
    expect(plan.sheetCount).toBe(2);
    expect(doc.getPageCount()).toBe(2);
    expectPageSizes(doc, 210, 148);
  });

  it('respects Letter/Tabloid/custom geometry and many sheets', async () => {
    for (const paper of [PAPERS.Letter, PAPERS.Tabloid]) {
      const settings: SheetSettings = { ...DEFAULT_SHEET, paper, cols: 3, rows: 5, showFrameNumbers: false };
      const { plan, doc } = await build(31, settings);
      expect(doc.getPageCount()).toBe(plan.sheetCount);
      expect(plan.sheetCount).toBe(3);
      expectPageSizes(doc, paper.widthMm, paper.heightMm);
    }
  });

  it('still writes one page when there are no frames', async () => {
    const { plan, doc } = await build(0, DEFAULT_SHEET);
    expect(plan.sheetCount).toBe(1);
    expect(doc.getPageCount()).toBe(1);
  });

  it('survives project names the standard fonts cannot encode', async () => {
    const { doc } = await build(3, DEFAULT_SHEET, 'png', '🎬 Été — 夏のアニメ '.repeat(8));
    expect(doc.getPageCount()).toBe(1);
  });

  it('only embeds each frame once and leaves JPEG bytes untouched', async () => {
    const { bytes } = await build(8, DEFAULT_SHEET, 'jpeg');
    const pdf = Buffer.from(bytes);
    const needle = Buffer.from(JPEG_16x9);
    let count = 0;
    for (let i = pdf.indexOf(needle); i >= 0; i = pdf.indexOf(needle, i + 1)) count++;
    expect(count).toBe(8); // verbatim DCT stream per frame, no re-encode
  });

  it('honours an already-aborted signal and a mid-run abort', async () => {
    const fs = frames(48);
    const plan = planSheets(DEFAULT_SHEET, fs.length, 16 / 9);
    const input = { frames: fs, plan, settings: DEFAULT_SHEET, projectId: 'ABC123', projectName: 'x' };
    const pre = new AbortController();
    pre.abort();
    await expect(generateSheetsPdf(input, { signal: pre.signal })).rejects.toMatchObject({ name: 'AbortError' });
    const mid = new AbortController();
    let pages = 0;
    const run = generateSheetsPdf(input, {
      signal: mid.signal,
      onProgress: (p) => {
        if (p.phase === 'Building sheets' && ++pages === 2) mid.abort();
      },
    });
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    expect(pages).toBe(2);
  });
});

describe('helpers', () => {
  it('labels frames 1-based with 4 digits', () => {
    expect(frameLabel(0)).toBe('0001');
    expect(frameLabel(16)).toBe('0017');
    expect(frameLabel(12345)).toBe('12346');
  });
  it('sniffs JPEG and PNG', () => {
    expect(sniffImage(JPEG_16x9)).toBe('jpeg');
    expect(sniffImage(makePng(2, 2))).toBe('png');
    expect(sniffImage(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]))).toBe('other');
  });
});
