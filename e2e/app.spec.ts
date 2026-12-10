import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The real user path, NO mocks: the actual app UI driving the real modules.
 * upload video → extract (12 fps) → download PDF → [print, draw, scan: simulated from that exact PDF,
 * upside-down and skewed] → upload scans → every frame recovered → timeline → MP4 + frames zip downloads.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const VIDEO = path.join(here, 'fixtures/sample-16x9.mp4');

async function gotoStep(page: Page, step: string) {
  await page.locator(`[data-step="${step}"]`).click();
  await expect(page.locator(`[data-step="${step}"]`)).toHaveAttribute('aria-current', 'step');
}

test('real app: video → PDF → scans → MP4 and frames', async ({ page, context }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !m.text().includes('Outdated Optimize Dep') && errors.push(m.text()));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.locator('.app')).toHaveAttribute('data-ready', '1', { timeout: 30_000 });

  // 1 · Footage
  await page.getByTestId('video-input').first().setInputFiles(VIDEO);
  await expect(page.getByText('Resolution')).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Choose frames' }).click();

  // 2 · Frames: real extraction at the 12 fps default
  await expect(page.getByTestId('planned-frames')).toHaveText('48');
  await page.getByTestId('extract').click();
  await expect(page.getByTestId('frame-grid').locator('.thumb img')).toHaveCount(48, { timeout: 60_000 });
  await page.getByRole('button', { name: 'Lay out sheets' }).click();

  // 3 · Sheets: real PDF (A4, 8 per sheet by default)
  await expect(page.getByTestId('stat-per-sheet')).toHaveText('8');
  await expect(page.getByTestId('stat-sheets')).toHaveText('6');
  const dl = page.waitForEvent('download');
  await page.getByTestId('download-pdf').click();
  const pdfPath = await (await dl).path();
  const pdf = await readFile(pdfPath!);
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');

  // Print → draw → scan, simulated from the exact PDF the app produced.
  const helper = await context.newPage();
  await helper.goto('/e2e/harness/roundtrip.html');
  await helper.waitForSelector('body[data-ready="1"]', { state: 'attached' });
  const scans: { name: string; b64: string }[] = await helper.evaluate(
    ([b64]) => (window as any).mixyScanify(b64, { rotateDeg: 181.5, scale: 0.93, blurPx: 0.6, jpegQuality: 0.8 }, 48, 16 / 9),
    [pdf.toString('base64')],
  );
  await helper.close();
  expect(scans).toHaveLength(6);

  // 4 · Scan: real detection
  await gotoStep(page, 'scan');
  await page.getByTestId('scan-input').setInputFiles(
    scans.map((s) => ({ name: s.name, mimeType: 'image/jpeg', buffer: Buffer.from(s.b64, 'base64') })),
  );
  await expect(page.getByTestId('scan-page')).toHaveCount(6, { timeout: 60_000 });
  await expect(page.locator('[data-testid="scan-page"][data-kind="ok"]')).toHaveCount(6, { timeout: 60_000 });
  await expect(page.getByTestId('stat-drawings')).toHaveText('48');

  // 5 · Timeline: default 24 fps, hold 2 → 96 output frames
  await page.getByRole('button', { name: 'Open timeline' }).click();
  await expect(page.getByTestId('filmstrip').getByRole('option')).toHaveCount(48);
  await expect(page.getByTestId('stat-output-frames')).toHaveText('96');

  // 6 · Export: real MP4 + real frames zip
  await gotoStep(page, 'export');
  const vdl = page.waitForEvent('download', { timeout: 120_000 });
  await page.getByTestId('render-video').click();
  const video = await vdl;
  expect(video.suggestedFilename()).toMatch(/\.mp4$/);
  const mp4 = await readFile((await video.path())!);
  expect(mp4.subarray(4, 8).toString()).toBe('ftyp');

  const zdl = page.waitForEvent('download', { timeout: 60_000 });
  await page.getByTestId('download-zip').first().click();
  const zip = await readFile((await (await zdl).path())!);
  expect(zip.subarray(0, 2).toString()).toBe('PK');

  // The exported MP4 must actually play back at 4 s (96 frames @ 24 fps).
  const duration = await page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const v = document.createElement('video');
    v.muted = true;
    v.src = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }));
    await new Promise((res, rej) => ((v.onloadedmetadata = res), (v.onerror = rej)));
    return { d: v.duration, w: v.videoWidth, h: v.videoHeight };
  }, mp4.toString('base64'));
  console.log('exported video', duration, 'mp4 bytes', mp4.length, 'zip bytes', zip.length);
  expect(Math.abs(duration.d - 4)).toBeLessThan(0.15);

  // An export keeps running when the user leaves the Export step (it used to be cancelled).
  const bg = page.waitForEvent('download', { timeout: 120_000 });
  await page.getByTestId('render-video').click();
  await gotoStep(page, 'timeline');
  const bgVideo = await bg;
  expect(bgVideo.suggestedFilename()).toMatch(/\.mp4$/);
  await gotoStep(page, 'export');
  await expect(page.getByTestId('render-video')).toBeEnabled();

  expect(errors).toEqual([]);
});
