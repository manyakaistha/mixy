import { expect, test, type Page } from '@playwright/test';

/**
 * Export module in real Chromium: 6 solid-colour 320×180 PNG "scans" → MP4 / WebM / frames zip,
 * each output decoded back in-page and checked pixel by pixel at the centre.
 */

// H.264 is 4:2:0 with a BT.601/709 matrix round trip, so solid colours come back a little off.
const COLOUR_TOLERANCE = 40;

async function open(page: Page) {
  page.on('console', (m) => m.type() === 'error' && console.log('[page]', m.text()));
  await page.goto('/e2e/harness/export.html');
  await page.waitForSelector('body[data-ready="1"]', { state: 'attached' });
}

test('capabilities', async ({ page }) => {
  await open(page);
  const c = await page.evaluate(() => (window as any).mixyExport.caps());
  console.log('caps', JSON.stringify(c));
  expect(c.webm).toBe(true);
  expect(typeof c.mp4).toBe('boolean');
  expect(typeof c.directoryPicker).toBe('boolean');
});

test('composeFrame: background, contain/cover fit, overlay blend + opacity', async ({ page }) => {
  await open(page);
  const r = await page.evaluate(() => (window as any).mixyExport.composeCheck());
  console.log('compose', JSON.stringify(r));
  expect(r.contain.top).toEqual([0, 255, 0]); // letterbox shows background
  expect(r.contain.centre).toEqual([255, 0, 0]);
  expect(r.cover.top).toEqual([255, 0, 0]); // cover fills the frame
  expect(r.multiply.paper).toEqual([0, 0, 255]); // white paper × source = source
  expect(r.multiply.stroke).toEqual([0, 0, 0]); // ink stays
  expect(r.multiply.bar).toEqual([0, 255, 0]); // source uses the same fit → background in the letterbox
  for (const [k, want] of [[0, 128], [1, 128], [2, 255]] as const) expect(Math.abs(r.normalHalf.paper[k] - want)).toBeLessThanOrEqual(2);
  expect(r.noSource.paper).toEqual([255, 255, 255]);
});

test('MP4: 6 drawings on twos → 640×360, 0.5 s, right colour in the middle of every hold', async ({ page }) => {
  await open(page);
  const c = await page.evaluate(() => (window as any).mixyExport.caps());
  // Don't let a silent WebM fallback pass as MP4: fail loudly with the probe result instead.
  expect(c.mp4, `H.264 encode unavailable here: ${JSON.stringify(c)}`).toBe(true);
  const r = await page.evaluate(() => (window as any).mixyExport.videoCheck('mp4'));
  console.log('mp4', JSON.stringify(r));
  expect(r.type).toBe('video/mp4');
  expect(r.codec).toMatch(/^avc1\./);
  expect(r.frameCount).toBe(12);
  expect(r.phases).toEqual(['Preparing', 'Encoding', 'Finalizing']);
  expect(r.videoWidth).toBe(640);
  expect(r.videoHeight).toBe(360);
  expect(Math.abs(r.duration - 0.5)).toBeLessThan(0.02);
  for (const s of r.samples) expect(s.dist, `drawing ${s.drawing} at ${s.t}s got ${s.got} want ${s.want}`).toBeLessThan(COLOUR_TOLERANCE);
});

test('MP4: integrator round-trip call shape (48 drawings on twos, DEFAULT_VIDEO_EXPORT @ 640×360)', async ({ page }) => {
  await open(page);
  const r = await page.evaluate(() => (window as any).mixyExport.roundtripShape());
  console.log('roundtrip-shape', JSON.stringify(r));
  expect(r.type).toBe('video/mp4');
  expect(r.videoWidth).toBe(640);
  expect(r.videoHeight).toBe(360);
  expect(Math.abs(r.duration - r.expected)).toBeLessThan(0.15);
});

test('MP4: default 1080p settings with odd size request → even 1920×1080 that decodes', async ({ page }) => {
  await open(page);
  const r = await page.evaluate(() => (window as any).mixyExport.hd());
  console.log('hd', JSON.stringify(r));
  expect(r.type).toBe('video/mp4');
  expect(r.videoWidth).toBe(1920);
  expect(r.videoHeight).toBe(1080);
  expect(Math.abs(r.duration - 0.25)).toBeLessThan(0.02);
  expect(Math.hypot(r.centre[0] - r.want[0], r.centre[1] - r.want[1], r.centre[2] - r.want[2])).toBeLessThan(COLOUR_TOLERANCE);
});

test('MP4: AbortSignal stops the encode with an AbortError', async ({ page }) => {
  await open(page);
  const r = await page.evaluate(() => (window as any).mixyExport.abortCheck());
  expect(r).not.toBeNull();
  expect(r.name).toBe('AbortError');
});

test('WebM fallback: decodes, 640×360, ~0.5 s', async ({ page }) => {
  await open(page);
  const r = await page.evaluate(() => (window as any).mixyExport.videoCheck('webm'));
  console.log('webm', JSON.stringify(r));
  expect(r.type).toBe('video/webm');
  expect(r.codec).toMatch(/^vp[89]$/);
  expect(r.videoWidth).toBe(640);
  expect(r.videoHeight).toBe(360);
  // Duration is patched into the EBML header (Chrome leaves it unset → Infinity).
  expect(Number.isFinite(r.duration)).toBe(true);
  expect(Math.abs(r.duration - 0.5)).toBeLessThan(0.1);
  // Real-time capture: frame timing has a few ms of jitter, but the middle of an 83 ms hold is safe.
  const ok = r.samples.filter((s: { dist: number }) => s.dist < COLOUR_TOLERANCE).length;
  expect(ok, JSON.stringify(r.samples)).toBeGreaterThanOrEqual(5);
});

for (const expandHolds of [false, true]) {
  test(`frames → zip (expandHolds=${expandHolds}): names, count, timeline.json, pixels`, async ({ page }) => {
    await open(page);
    const r = await page.evaluate((x) => (window as any).mixyExport.framesCheck(x), expandHolds);
    console.log('frames', JSON.stringify({ ...r, decoded: r.decoded.length }));
    // pingpong over drawings 0,1,2,3,5 (4 disabled), holds 2
    const order = expandHolds ? [0, 0, 1, 1, 2, 2, 3, 3, 5, 5, 3, 3, 2, 2, 1, 1] : [0, 1, 2, 3, 5];
    const names = order.map((_, i) => `frame_${String(i + 1).padStart(4, '0')}.png`);
    expect(r.count).toBe(order.length);
    expect(r.zipType).toBe('application/zip');
    expect(r.names).toEqual([...names, 'timeline.json'].sort());
    expect(r.manifest.fps).toBe(24);
    expect(r.manifest.expandedHolds).toBe(expandHolds);
    expect(r.manifest.outputFrameCount).toBe(16);
    expect(r.manifest.playback).toBe(expandHolds ? 'once' : 'pingpong');
    expect(r.manifest.frames.map((f: { file: string }) => f.file)).toEqual(names);
    expect(r.manifest.frames.map((f: { frameIndex: number }) => f.frameIndex)).toEqual(order);
    expect(r.manifest.frames.map((f: { hold: number }) => f.hold)).toEqual(order.map(() => (expandHolds ? 1 : 2)));
    expect(r.pngSig).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    for (const d of r.decoded) {
      expect(d.width).toBe(320);
      expect(d.height).toBe(180);
      expect(d.dist, d.name).toBeLessThan(2);
    }
  });
}

test('frames → directory handle (OPFS), JPEG: files written via createWritable + timeline.json', async ({ page }) => {
  await open(page);
  const r = await page.evaluate(() => (window as any).mixyExport.directoryCheck());
  console.log('directory', JSON.stringify({ ...r, manifest: { ...r.manifest, frames: r.manifest.frames.length } }));
  expect(r.count).toBe(6);
  expect(r.zip).toBeNull();
  expect(r.manifest.format).toBe('jpeg');
  expect(r.files.map((f: { name: string }) => f.name)).toEqual([1, 2, 3, 4, 5, 6].map((n) => `shot_000${n}.jpg`));
  for (const f of r.files) {
    expect(f.magic).toEqual([0xff, 0xd8, 0xff]);
    expect(f.dist, f.name).toBeLessThan(12);
  }
});
