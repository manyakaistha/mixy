import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

/**
 * Scan module in real Chromium: processScans → module Web Worker → PNG crops.
 * Synthetic sheets come from src/lib/scan/testing/render.ts (same layout the printer draws).
 */
const CROPS_DIR = join('test-results', 'scan-crops');

async function open(page: Page) {
  page.on('console', (m) => m.type() === 'error' && console.log('[page]', m.text()));
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  await page.goto('/e2e/harness/scan.html');
  await page.waitForSelector('body[data-ready="1"]', { state: 'attached' });
}

function saveCrops(prefix: string, crops: { name: string; dataUrl: string }[]) {
  mkdirSync(CROPS_DIR, { recursive: true });
  for (const c of crops) writeFileSync(join(CROPS_DIR, `${prefix}-${c.name}`), Buffer.from(c.dataUrl.split(',')[1], 'base64'));
}

function log(name: string, r: Record<string, unknown>) {
  const { crops: _c, ...rest } = r;
  console.log(name, JSON.stringify(rest));
}

const range = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i);

test('PNG rotated 180° → ok, correct frame indices and content', async ({ page }) => {
  await open(page);
  const r = await page.evaluate(() => (window as any).mixyScan.pngRotated180());
  log('png180', r);
  saveCrops('png180', r.crops);
  expect(r.statuses).toEqual(['ok']);
  expect(r.indices).toEqual([range(24, 8)]);
  expect(r.identityFailures).toEqual([]);
  expect(r.minNccSelf).toBeGreaterThan(0.85);
});

test('2-page PDF (pdf-lib) → both pages ok with their own frame indices', async ({ page }) => {
  await open(page);
  const r = await page.evaluate(() => (window as any).mixyScan.twoPagePdf());
  log('pdf2', r);
  saveCrops('pdf2', r.crops);
  expect(r.statuses).toEqual(['ok', 'ok']);
  expect(r.indices).toEqual([range(8, 8), range(36, 9)]);
  expect(r.identityFailures).toEqual([]);
  expect(r.minNccSelf).toBeGreaterThan(0.85);
});

// The integrator's roundtrip damage cases (e2e/harness/roundtrip.ts) on synthetic sheets, as JPEG.
const ROUNDTRIP = [
  { name: 'straight', damage: { rotateDeg: 0, scale: 1, blurPx: 0, jpegQuality: 0.9 } },
  { name: 'upside-down + skew', damage: { rotateDeg: 183, scale: 0.92, blurPx: 0.6, jpegQuality: 0.8 } },
  { name: 'sideways, fit-to-page shrink (clipped corners)', damage: { rotateDeg: 88, scale: 0.85, blurPx: 1, jpegQuality: 0.7 } },
];
for (const c of ROUNDTRIP) {
  test(`roundtrip damage: ${c.name}`, async ({ page }) => {
    await open(page);
    const r = await page.evaluate((d) => (window as any).mixyScan.roundtripDamage(d), c.damage);
    log(`roundtrip ${c.name}`, r);
    saveCrops(`rt-${c.damage.rotateDeg}`, r.crops);
    expect(r.statuses).toEqual(['ok']);
    expect(r.indices).toEqual([range(40, 8)]);
    expect(r.identityFailures).toEqual([]);
  });
}

test('throughput: 6 JPEG pages at 200 dpi through the worker pool', async ({ page }) => {
  await open(page);
  const r = await page.evaluate(() => (window as any).mixyScan.throughput(6));
  log('throughput', r);
  console.log(`per page: ${(r.ms / r.pages).toFixed(0)} ms (wall, incl. JPEG decode + PNG encode); max main-thread gap ${r.maxMainThreadGapMs.toFixed(0)} ms`);
  expect(r.statuses.every((s: string) => s === 'ok')).toBe(true);
  expect(r.identityFailures).toEqual([]);
});

test('abort mid-run rejects with AbortError', async ({ page }) => {
  await open(page);
  const r = await page.evaluate(() => (window as any).mixyScan.abortMidRun());
  console.log('abort', JSON.stringify(r));
  expect(r).toMatchObject({ rejected: true, name: 'AbortError' });
});

test('unreadable code → no-code, then applyPayload crops the right frames', async ({ page }) => {
  await open(page);
  const r = await page.evaluate(() => (window as any).mixyScan.noCodeThenApply());
  console.log('no-code', JSON.stringify(r));
  expect(r.firstStatus).toBe('no-code');
  expect(r.firstFrames).toBe(0);
  expect(r.fixedStatus).toBe('ok');
  expect(r.indices).toEqual(range(16, 8));
  expect(r.identityFailures).toEqual([]);
  expect(r.minNccSelf).toBeGreaterThan(0.85);
});
