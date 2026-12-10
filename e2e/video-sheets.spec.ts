import { expect, test } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Video + sheets module in real Chromium: probe → extract 48 frames at 12 fps → A4 PDF
 * → pdf.js raster at 200 dpi → markers / sheet code / cells sit exactly where core/layout says.
 * Page-1 PNGs are written to test-results/ for eyeballing.
 */
test('video → frames → printable sheets', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/e2e/harness/video-sheets.html');
  await page.waitForSelector('body[data-ready="1"]', { state: 'attached' }); // body is empty → 'hidden'
  const r = await page.evaluate(() => (window as any).mixyVideoSheets());

  const out = resolve('test-results');
  mkdirSync(out, { recursive: true });
  const save = (name: string, dataUrl: string) => writeFileSync(resolve(out, name), Buffer.from(dataUrl.split(',')[1], 'base64'));
  save('video-sheets-page1.png', r.page1Png);
  save('video-sheets-outline-page1.png', r.outlinePng);
  const { page1Png: _a, outlinePng: _b, frames, ...summary } = r;
  console.log(JSON.stringify({ ...summary, firstFrames: frames.slice(0, 3), lastFrame: frames.at(-1) }, null, 1));

  // probe
  expect(r.info.width).toBe(640);
  expect(r.info.height).toBe(360);
  expect(r.info.aspect).toBeCloseTo(16 / 9, 5);
  expect(Math.abs(r.info.durationSec - 4)).toBeLessThan(0.1);
  if (r.info.nativeFps !== null) expect(r.info.nativeFps).toBeCloseTo(30, 0);

  // extract
  expect(r.planned).toBe(48);
  expect(frames).toHaveLength(48);
  expect(frames.map((f: any) => f.index)).toEqual([...Array(48).keys()]);
  expect(r.streamed).toEqual([...Array(48).keys()]);
  for (let i = 1; i < frames.length; i++) expect(frames[i].timeSec).toBeGreaterThan(frames[i - 1].timeSec);
  expect(frames[0].timeSec).toBe(0);
  expect(frames[47].timeSec).toBeLessThan(4);
  for (const f of frames) {
    expect(f).toMatchObject({ type: 'image/jpeg', width: 640, height: 360 });
    expect(f.size).toBeGreaterThan(1000);
  }
  expect(r.stats.identicalPairs).toBe(0); // every sample is a different picture
  expect(r.progressLast).toEqual({ phase: 'Extracting frames', done: 48, total: 48 });
  expect(r.aborted).toBe('AbortError');
  expect(r.abortedAfter).toBeLessThan(10);

  // PDF
  expect(r.sheetCount).toBe(6);
  expect(r.numPages).toBe(6);
  expect(r.pdfProgress.slice(0, 6)).toEqual([1, 2, 3, 4, 5, 6]);
  expect(r.markers.failures).toEqual([]);
  expect(r.code).toBe(r.expectedCode);
  // The sheet code must survive the roundtrip's print/scan damage levels (rotation excluded).
  for (const d of r.damagedQr) expect(d.decoded, JSON.stringify(d)).toBe(r.expectedCode);
  expect(r.decoded).toMatchObject({ projectId: 'VS0001', sheetIndex: 0, firstFrameIndex: 0 });
  for (const c of r.cells) {
    expect(c.centreLuma).toBeLessThan(250); // faded frame printed
    expect(c.centreLuma).toBeGreaterThan(90); // …but faded, not full strength
    expect(c.borderLuma).toBeLessThan(250); // hairline border present
  }
  expect(r.gutterLuma).toBeGreaterThan(250);

  // outline mode + partial sheet with crossed-out unused cells
  expect(r.outline.numPages).toBe(1);
  expect(r.outline.code).not.toBeNull();
  expect(r.outline.unusedCentre).toBeLessThan(245); // diagonal cross passes through the centre
  expect(r.outline.unusedOffDiagonal).toBeGreaterThan(250);
  expect(r.outline.cellCentreLuma).toBeGreaterThan(200); // light grey lines on white

  expect(errors).toEqual([]);
});
