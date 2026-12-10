import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The real user path, NO mocks: the actual app UI driving the real modules.
 *
 * Runs against the dev server (`npm run e2e`) and against the production build
 * (`npm run e2e:prod`, which serves dist/ via `vite preview`). The print → draw → scan step is
 * simulated by a helper page (e2e/harness/roundtrip.html) that only exists on the dev server, so
 * HELPER_ORIGIN can point at a different origin from the app under test.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const VIDEO_16x9 = path.join(here, 'fixtures/sample-16x9.mp4');
const VIDEO_9x16 = path.join(here, 'fixtures/sample-9x16.mp4');
const HELPER_ORIGIN = process.env.HELPER_ORIGIN ?? '';

interface Damage {
  rotateDeg: number;
  scale: number;
  blurPx: number;
  jpegQuality: number;
}
type ScanFile = { name: string; mimeType: string; buffer: Buffer };

async function gotoStep(page: Page, step: string) {
  await page.locator(`[data-step="${step}"]`).click();
  await expect(page.locator(`[data-step="${step}"]`)).toHaveAttribute('aria-current', 'step');
}

/** Fail on page errors, console errors, and ANY request that leaves the app's origin (no-network promise). */
function guard(page: Page) {
  const errors: string[] = [];
  const offOrigin: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !m.text().includes('Outdated Optimize Dep') && errors.push(m.text()));
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.protocol === 'blob:' || u.protocol === 'data:') return;
    if (u.origin !== new URL(page.url() === 'about:blank' ? r.url() : page.url()).origin) offOrigin.push(r.url());
  });
  return { errors, offOrigin };
}

/**
 * Playwright can't drive the native folder picker, so stand one in that returns a fresh folder in the
 * origin-private file system. The app writes through the same FileSystemDirectoryHandle API.
 */
async function stubFolderPicker(context: BrowserContext) {
  await context.addInitScript(() => {
    let n = 0;
    (window as any).showDirectoryPicker = async () =>
      (await navigator.storage.getDirectory()).getDirectoryHandle(`picked-${++n}`, { create: true });
  });
}

async function pickedFolders(page: Page): Promise<Record<string, string[]>> {
  return page.evaluate(async () => {
    const out: Record<string, string[]> = {};
    const root = await navigator.storage.getDirectory();
    for await (const [name, h] of (root as any).entries()) {
      if (h.kind !== 'directory' || !name.startsWith('picked-')) continue;
      out[name] = [];
      for await (const [f] of h.entries()) out[name].push(f);
      out[name].sort();
    }
    return out;
  });
}

async function openApp(context: BrowserContext | Browser) {
  const page = await context.newPage();
  await page.setViewportSize({ width: 1440, height: 900 });
  const g = guard(page);
  await page.goto('/');
  await expect(page.locator('.app')).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  return { page, ...g };
}

/** Print → draw → scan, simulated from the exact PDF the app produced. */
async function scansFromPdf(
  context: BrowserContext,
  pdf: Buffer,
  damage: Damage,
  frameCount: number,
  aspect: number,
  sheet: Record<string, unknown> = {},
): Promise<ScanFile[]> {
  const helper = await context.newPage();
  await helper.goto(`${HELPER_ORIGIN}/e2e/harness/roundtrip.html`);
  await helper.waitForSelector('body[data-ready="1"]', { state: 'attached' });
  const scans: { name: string; b64: string }[] = await helper.evaluate(
    ([b64, d, n, a, s]) => (window as any).mixyScanify(b64, d, n, a, s),
    [pdf.toString('base64'), damage, frameCount, aspect, sheet] as const,
  );
  await helper.close();
  return scans.map((s) => ({ name: s.name, mimeType: 'image/jpeg', buffer: Buffer.from(s.b64, 'base64') }));
}

async function download(page: Page, click: () => Promise<void>, timeout = 120_000) {
  const ev = page.waitForEvent('download', { timeout });
  await click();
  const d = await ev;
  return { name: d.suggestedFilename(), bytes: await readFile((await d.path())!) };
}

/** Load an MP4 in the page and report what the browser decodes. */
async function probeMp4(page: Page, mp4: Buffer) {
  return page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const v = document.createElement('video');
    v.muted = true;
    v.src = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }));
    await new Promise((res, rej) => ((v.onloadedmetadata = res), (v.onerror = rej)));
    return { duration: v.duration, width: v.videoWidth, height: v.videoHeight };
  }, mp4.toString('base64'));
}

/** `SHOTS=1` saves screenshots of the real (non-mock) flow into docs/screenshots/. */
async function shot(page: Page, name: string) {
  if (!process.env.SHOTS) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(here, '../docs/screenshots', `${name}.png`) });
}

async function scanAndExport(page: Page, scans: ScanFile[], sheets: number, drawings: number, outputFrames: number, shotTag = 'x') {
  await gotoStep(page, 'scan');
  await page.getByTestId('scan-input').setInputFiles(scans);
  await expect(page.getByTestId('scan-page')).toHaveCount(sheets, { timeout: 60_000 });
  await expect(page.locator('[data-testid="scan-page"][data-kind="ok"]')).toHaveCount(sheets, { timeout: 60_000 });
  await expect(page.getByTestId('stat-drawings')).toHaveText(String(drawings));
  await shot(page, `real-scan-${shotTag}`);

  await page.getByRole('button', { name: 'Open timeline' }).click();
  await expect(page.getByTestId('filmstrip').getByRole('option')).toHaveCount(drawings);
  await expect(page.getByTestId('stat-output-frames')).toHaveText(String(outputFrames));

  await gotoStep(page, 'export');
  const video = await download(page, () => page.getByTestId('render-video').click());
  expect(video.name).toMatch(/\.mp4$/);
  expect(video.bytes.subarray(4, 8).toString()).toBe('ftyp');
  await shot(page, `real-export-${shotTag}`);
  return { mp4: video.bytes, probe: await probeMp4(page, video.bytes) };
}

test('16:9 at 12 fps: video → PDF → upside-down scans → MP4 + frames; scans also import in a fresh browser', async ({ browser, browserName }) => {
  test.setTimeout(240_000);
  const context = await browser.newContext();
  // Safari has no folder picker (and ephemeral WebKit has no OPFS to fake one): there the app offers
  // a .zip, and "Export both" downloads video + zip.
  const folders = browserName !== 'webkit';
  if (folders) await stubFolderPicker(context);
  const { page, errors, offOrigin } = await openApp(context);

  // 1 · Footage
  await page.getByTestId('video-input').first().setInputFiles(VIDEO_16x9);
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
  const pdf = await download(page, () => page.getByTestId('download-pdf').click());
  expect(pdf.bytes.subarray(0, 5).toString()).toBe('%PDF-');

  const scans = await scansFromPdf(context, pdf.bytes, { rotateDeg: 181.5, scale: 0.93, blurPx: 0.6, jpegQuality: 0.8 }, 48, 16 / 9);
  expect(scans).toHaveLength(6);

  // 4–6 · Scan → timeline (24 fps, hold 2 → 96 frames) → MP4
  const { probe, mp4 } = await scanAndExport(page, scans, 6, 48, 96, '16x9');
  console.log('16:9 export', probe, 'mp4 bytes', mp4.length);
  expect(Math.abs(probe.duration - 4)).toBeLessThan(0.15);
  expect(probe.width).toBeGreaterThan(probe.height);

  const zip = await download(page, () => page.getByTestId('download-zip').first().click(), 60_000);
  expect(zip.bytes.subarray(0, 2).toString()).toBe('PK');

  if (folders) {
    // "Save to folder…": frames written straight into the chosen directory.
    await page.getByRole('button', { name: /Save to folder/ }).click();
    await expect.poll(async () => (await pickedFolders(page))['picked-1']?.length ?? 0, { timeout: 60_000 }).toBe(49);
    const folder = (await pickedFolders(page))['picked-1'];
    expect(folder[0]).toBe('frame_0001.png');
    expect(folder).toContain('frame_0048.png');
    expect(folder).toContain('timeline.json');

    // "Export both": a video download AND a second folder of frames.
    const both = page.waitForEvent('download', { timeout: 120_000 });
    await page.getByRole('button', { name: 'Export both' }).click();
    expect((await both).suggestedFilename()).toMatch(/\.mp4$/);
    await expect.poll(async () => (await pickedFolders(page))['picked-2']?.length ?? 0, { timeout: 60_000 }).toBe(49);
  } else {
    await expect(page.getByRole('button', { name: /Save to folder/ })).toHaveCount(0);
    const names: string[] = [];
    page.on('download', (d) => names.push(d.suggestedFilename()));
    await page.getByRole('button', { name: 'Export both' }).click();
    await expect.poll(() => names.sort().join(','), { timeout: 120_000 }).toMatch(/frames\.zip.*\.mp4|\.mp4.*frames\.zip/);
  }

  // An export keeps running when the user leaves the Export step.
  const bg = page.waitForEvent('download', { timeout: 120_000 });
  await page.getByTestId('render-video').click();
  await gotoStep(page, 'timeline');
  expect((await bg).suggestedFilename()).toMatch(/\.mp4$/);

  expect(errors).toEqual([]);
  expect(offOrigin).toEqual([]);
  await context.close();

  // Same scans in a FRESH browser profile (no stored project, e.g. site data cleared): the sheet codes
  // alone must be enough to recover every drawing and export.
  const fresh = await browser.newContext();
  const f = await openApp(fresh);
  const again = await scanAndExport(f.page, scans, 6, 48, 96, 'fresh');
  console.log('fresh-profile export', again.probe);
  expect(again.probe.duration).toBeGreaterThan(3.5);
  expect(again.probe).toMatchObject({ width: 1920, height: 1080 });
  expect(f.errors).toEqual([]);
  expect(f.offOrigin).toEqual([]);
  await fresh.close();
});

test('9:16 in frame-count mode: 20 frames, 4×2 grid, portrait export', async ({ browser }) => {
  test.setTimeout(180_000);
  const context = await browser.newContext();
  const { page, errors, offOrigin } = await openApp(context);

  await page.getByTestId('video-input').first().setInputFiles(VIDEO_9x16);
  await expect(page.getByText('Resolution')).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Choose frames' }).click();

  // Frame-count mode: "the number of frames the user wants"
  await page.getByRole('radio', { name: 'Frame count' }).click();
  const total = page.getByLabel('Total frames');
  await total.fill('20');
  await total.press('Enter');
  await expect(page.getByTestId('planned-frames')).toHaveText('20');
  await page.getByTestId('extract').click();
  await expect(page.getByTestId('frame-grid').locator('.thumb img')).toHaveCount(20, { timeout: 60_000 });
  await page.getByRole('button', { name: 'Lay out sheets' }).click();

  // Vertical footage re-fits the default 8-per-sheet layout to a 4×2 grid.
  await expect(page.getByTestId('stat-per-sheet')).toHaveText('8');
  await expect(page.getByTestId('stat-sheets')).toHaveText('3');
  const xs = await page.getByTestId('sheet-preview').locator('image').evaluateAll((els) => els.map((e) => e.getAttribute('x')));
  expect(new Set(xs).size).toBe(4);

  const pdf = await download(page, () => page.getByTestId('download-pdf').click());
  const scans = await scansFromPdf(context, pdf.bytes, { rotateDeg: -2, scale: 0.97, blurPx: 0.4, jpegQuality: 0.85 }, 20, 9 / 16, {
    orientation: 'portrait',
    cols: 4,
    rows: 2,
  });
  expect(scans).toHaveLength(3);

  // 20 drawings over 2 s = 10 fps → hold round(24/10) = 2 → 40 output frames.
  const { probe } = await scanAndExport(page, scans, 3, 20, 40, '9x16');
  console.log('9:16 export', probe);
  expect(probe.height).toBeGreaterThan(probe.width);
  expect(Math.abs(probe.duration - 40 / 24)).toBeLessThan(0.15);

  expect(errors).toEqual([]);
  expect(offOrigin).toEqual([]);
  await context.close();

  // Fresh profile, scans only: the last sheet has 4 crossed-out cells that must NOT become drawings
  // (the sheet code carries the print-run size), and the export follows the drawings' portrait shape.
  const fresh = await browser.newContext();
  const f = await openApp(fresh);
  // Plus a phone HEIC Chrome can't decode: it's reported, and the rest of the batch still imports.
  const heic = { name: 'IMG_0420.heic', mimeType: 'image/heic', buffer: Buffer.from('not decodable here') };
  const again = await scanAndExport(f.page, [...scans, heic], 3, 20, 40, 'fresh-9x16');
  await expect(f.page.getByText(/Couldn’t open IMG_0420\.heic/)).toHaveCount(1);
  console.log('fresh-profile 9:16 export', again.probe);
  expect(again.probe).toMatchObject({ width: 1080, height: 1920 });
  expect(f.errors).toEqual([]);
  expect(f.offOrigin).toEqual([]);
  await fresh.close();
});

test('Letter, custom 3×3 grid, 60 mm frames; reload between printing and scanning', async ({ browser }) => {
  test.setTimeout(180_000);
  const context = await browser.newContext();
  const { page, errors, offOrigin } = await openApp(context);

  await page.getByTestId('video-input').first().setInputFiles(VIDEO_16x9);
  await expect(page.getByText('Resolution')).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Choose frames' }).click();
  await page.getByTestId('extract').click();
  await expect(page.getByTestId('frame-grid').locator('.thumb img')).toHaveCount(48, { timeout: 60_000 });
  await page.getByRole('button', { name: 'Lay out sheets' }).click();

  await page.getByTestId('paper-select').selectOption('Letter');
  await page.getByRole('switch', { name: 'Custom grid' }).click();
  for (const [label, v] of [['Columns', '3'], ['Rows', '3']]) {
    await page.getByLabel(label).fill(v);
    await page.getByLabel(label).press('Enter');
  }
  await page.getByRole('radio', { name: 'Set width' }).click();
  await page.getByRole('spinbutton', { name: 'Frame width' }).fill('60');
  await page.getByRole('spinbutton', { name: 'Frame width' }).press('Enter');
  await expect(page.getByTestId('stat-per-sheet')).toHaveText('9');
  await expect(page.getByTestId('stat-sheets')).toHaveText('6'); // 48 / 9 → last sheet has 3 frames
  const pdf = await download(page, () => page.getByTestId('download-pdf').click());

  // Come back later: everything must come from IndexedDB.
  await page.reload();
  await expect(page.locator('.app')).toHaveAttribute('data-ready', '1', { timeout: 30_000 });

  const scans = await scansFromPdf(context, pdf.bytes, { rotateDeg: 92, scale: 0.9, blurPx: 0.8, jpegQuality: 0.75 }, 48, 16 / 9, {
    paper: { id: 'Letter', label: 'US Letter', widthMm: 215.9, heightMm: 279.4 },
    orientation: 'portrait',
    cols: 3,
    rows: 3,
    frameWidthMm: 60,
  });
  const { probe } = await scanAndExport(page, scans, 6, 48, 96, 'letter-3x3');
  expect(Math.abs(probe.duration - 4)).toBeLessThan(0.15);
  expect(errors).toEqual([]);
  expect(offOrigin).toEqual([]);
  await context.close();
});
