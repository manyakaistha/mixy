# End-to-end tests

- `fixtures/sample-16x9.mp4`: 640×360, 30 fps, 4 s, H.264. ffmpeg `testsrc`, with a visible frame counter.
- `fixtures/sample-9x16.mp4`: 360×640, 30 fps, 2 s.
- `harness/<module>.html` + `.ts`: tiny pages that import a module's public API so a spec can drive it in real Chromium (Vite serves them at `/e2e/harness/<module>.html`).
- `<module>.spec.ts`: one spec file per module, plus `roundtrip.spec.ts` (integrator) for the full video → PDF → synthetic scan → frames → MP4 loop.

Run with `npm run e2e`. Chromium comes from `npx playwright install chromium`.

## Scale probe

The 1080p fixtures are large, so they are gitignored. Generate them with:

```bash
ffmpeg -f lavfi -i testsrc2=size=1920x1080:rate=30:duration=20 -c:v libx264 -pix_fmt yuv420p -preset veryfast -movflags +faststart e2e/fixtures/scale-1080p-20s.mp4
ffmpeg -f lavfi -i testsrc2=size=1920x1080:rate=30:duration=20 -c:v libx264 -pix_fmt yuv420p -preset veryfast -g 30 -movflags +faststart e2e/fixtures/scale-1080p-20s-g30.mp4
SCALE=1 SCALE_VIDEO=/e2e/fixtures/scale-1080p-20s-g30.mp4 npx playwright test e2e/scale.spec.ts
```
