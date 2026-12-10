import { expect, test } from '@playwright/test';

/**
 * Integration acceptance: the full Mixy loop must survive realistic print/scan damage.
 * video → 48 frames (12 fps × 4 s) → 6 A4 sheets → 200 dpi raster + drawn discs → damage → scan
 * → every frame recovered in the right slot → MP4 that actually decodes.
 */
const CASES = [
  { name: 'straight', damage: { rotateDeg: 0, scale: 1, blurPx: 0, jpegQuality: 0.9 } },
  { name: 'upside-down + skew', damage: { rotateDeg: 183, scale: 0.92, blurPx: 0.6, jpegQuality: 0.8 } },
  { name: 'sideways, fit-to-page shrink', damage: { rotateDeg: 88, scale: 0.85, blurPx: 1, jpegQuality: 0.7 } },
];

for (const c of CASES) {
  test(`round trip: ${c.name}`, async ({ page }) => {
    page.on('console', (m) => m.type() === 'error' && console.log('[page]', m.text()));
    await page.goto('/e2e/harness/roundtrip.html');
    await page.waitForSelector('body[data-ready="1"]', { state: 'attached' });
    const r = await page.evaluate((d) => (window as any).mixyRoundTrip(d), c.damage);
    console.log(JSON.stringify({ case: c.name, ...r, colourErrors: r.colourErrors.slice(0, 5) }, null, 1));
    expect(r.frameCount).toBe(48);
    expect(r.sheetCount).toBe(6);
    expect(r.statuses.every((s: string) => s === 'ok')).toBe(true);
    expect(r.missing).toEqual([]);
    expect(r.colourErrors).toEqual([]);
    expect(r.videoWidth).toBe(640);
    expect(r.videoHeight).toBe(360);
    expect(Math.abs(r.videoDuration - r.expectedDuration)).toBeLessThan(0.15);
  });
}
