import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The PACKAGED macOS app (release/mac-<arch>/Mixy.app, built by `npm run app:build`), driven end to end:
 * video → frames → PDF (lands in the downloads folder) → simulated print/draw/scan → scan → MP4 + zip
 * (land in the downloads folder; the MP4 is checked with ffprobe) → quit → relaunch → project persisted.
 * Skipped when the app hasn't been built. The print/scan simulator runs in Playwright's Chromium
 * against the dev server's harness page.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const ARCH = process.arch === 'arm64' ? 'mac-arm64' : 'mac';
const APP = process.env.MIXY_APP ?? path.join(here, `../release/${ARCH}/Mixy.app/Contents/MacOS/Mixy`);
const VIDEO = path.join(here, 'fixtures/sample-16x9.mp4');

test.skip(!existsSync(APP), `packaged app not found at ${APP} (run npm run app:build)`);

async function launch(userData: string, downloads: string) {
  const app = await electron.launch({
    executablePath: APP,
    env: { ...process.env, MIXY_USER_DATA: userData, MIXY_DOWNLOAD_DIR: downloads },
  });
  const page = await app.firstWindow();
  await expect(page.locator('.app')).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  return { app, page };
}

async function gotoStep(page: Page, step: string) {
  await page.locator(`[data-step="${step}"]`).click();
  await expect(page.locator(`[data-step="${step}"]`)).toHaveAttribute('aria-current', 'step');
}

async function waitForFile(dir: string, re: RegExp, timeout = 120_000): Promise<string> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const hit = readdirSync(dir).find((f) => re.test(f) && !f.endsWith('.crdownload'));
    if (hit) {
      const p = path.join(dir, hit);
      // wait until the size settles (download finished)
      const s1 = readFileSync(p).length;
      await new Promise((r) => setTimeout(r, 300));
      if (s1 > 0 && readFileSync(p).length === s1) return p;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`no ${re} in ${dir}`);
}

test('packaged Mac app: full loop, files land in Downloads, project survives relaunch', async ({ browser }) => {
  test.setTimeout(300_000);
  const userData = mkdtempSync(path.join(tmpdir(), 'mixy-user-'));
  const downloads = mkdtempSync(path.join(tmpdir(), 'mixy-dl-'));

  let { app, page } = await launch(userData, downloads);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  expect(await page.evaluate(() => [location.origin, window.isSecureContext, typeof VideoEncoder])).toEqual(['app://mixy', true, 'function']);

  await page.getByTestId('video-input').first().setInputFiles(VIDEO);
  await expect(page.getByText('Resolution')).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Choose frames' }).click();
  await expect(page.getByTestId('planned-frames')).toHaveText('48');
  await page.getByTestId('extract').click();
  await expect(page.getByTestId('frame-grid').locator('.thumb img')).toHaveCount(48, { timeout: 60_000 });
  await page.getByRole('button', { name: 'Lay out sheets' }).click();
  await expect(page.getByTestId('stat-sheets')).toHaveText('6');
  await page.getByTestId('download-pdf').click();
  const pdfPath = await waitForFile(downloads, /sheets\.pdf$/);
  const pdf = readFileSync(pdfPath);
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');

  // Print → draw → scan, simulated in Playwright's Chromium from the PDF the app saved.
  const helper = await browser.newPage();
  await helper.goto('/e2e/harness/roundtrip.html');
  await helper.waitForSelector('body[data-ready="1"]', { state: 'attached' });
  const scans: { name: string; b64: string }[] = await helper.evaluate(
    ([b64]) => (window as any).mixyScanify(b64, { rotateDeg: 178, scale: 0.92, blurPx: 0.6, jpegQuality: 0.8 }, 48, 16 / 9),
    [pdf.toString('base64')],
  );
  await helper.close();

  await gotoStep(page, 'scan');
  await page.getByTestId('scan-input').setInputFiles(scans.map((s) => ({ name: s.name, mimeType: 'image/jpeg', buffer: Buffer.from(s.b64, 'base64') })));
  await expect(page.locator('[data-testid="scan-page"][data-kind="ok"]')).toHaveCount(6, { timeout: 60_000 });
  await expect(page.getByTestId('stat-drawings')).toHaveText('48');

  await gotoStep(page, 'timeline');
  await expect(page.getByTestId('stat-output-frames')).toHaveText('96');
  await gotoStep(page, 'export');
  await page.getByTestId('render-video').click();
  const mp4 = await waitForFile(downloads, /\.mp4$/);
  await page.getByTestId('download-zip').first().click();
  const zip = await waitForFile(downloads, /frames\.zip$/);
  expect(readFileSync(zip).subarray(0, 2).toString()).toBe('PK');

  // Independent check of the exported file, outside the browser.
  const probe = JSON.parse(
    execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=codec_name,width,height,nb_read_frames', '-of', 'json', mp4]).toString(),
  ).streams[0];
  console.log('packaged-app export', path.basename(mp4), probe, 'downloads:', readdirSync(downloads));
  expect(probe).toMatchObject({ codec_name: 'h264', width: 1920, height: 1080 });
  expect(Number(probe.nb_read_frames)).toBe(96);
  expect(errors).toEqual([]);

  // Quit and relaunch: the project, frames and drawings come back from disk.
  await app.close();
  ({ app, page } = await launch(userData, downloads));
  await expect(page.getByTestId('project-name')).toHaveText('sample-16x9');
  await gotoStep(page, 'timeline');
  await expect(page.getByTestId('filmstrip').getByRole('option')).toHaveCount(48);
  await gotoStep(page, 'frames');
  await expect(page.getByTestId('frame-grid').locator('.thumb img')).toHaveCount(48);
  await app.close();
});
