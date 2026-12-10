import { expect, test } from '@playwright/test';

/**
 * Scale probe (opt-in: SCALE=1, needs `e2e/fixtures/scale-1080p-20s.mp4`, see e2e/README.md):
 * the full module round trip on a 1080p, 20 s clip → 240 frames, 30 A4 sheets. Reports timings.
 */
test.skip(!process.env.SCALE, 'set SCALE=1 to run the scale probe');

test('round trip at scale: 1080p × 20 s', async ({ page }) => {
  test.setTimeout(600_000);
  await page.goto('/e2e/harness/roundtrip.html');
  await page.waitForSelector('body[data-ready="1"]', { state: 'attached' });
  const video = process.env.SCALE_VIDEO ?? '/e2e/fixtures/scale-1080p-20s.mp4';
  const r = await page.evaluate(
    (url) => (window as any).mixyRoundTrip({ rotateDeg: 179, scale: 0.94, blurPx: 0.6, jpegQuality: 0.8 }, url),
    video,
  );
  const { colourErrors, missing, ...rest } = r;
  console.log(JSON.stringify({ ...rest, missing: missing.length, colourErrors: colourErrors.length }, null, 1));
  expect(r.frameCount).toBe(240);
  expect(missing).toEqual([]);
  expect(colourErrors).toEqual([]);
  expect(Math.abs(r.videoDuration - r.expectedDuration)).toBeLessThan(0.15);
});
