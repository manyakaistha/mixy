<img src="assets/icon.svg" width="64" height="64" alt="">

# Mixy

**Video → paper → video.** A client-side studio for mixed-media animation.

1. **Footage**: drop in a video and trim it.
2. **Frames**: sample frames at a rate (default **12 fps**, "animating on twos") or as a total count.
3. **Sheets**: lay the frames out for print. The default is **A4, 8 frames per sheet**, with the grid fitted to the clip's shape (2×4 for 16:9, 4×2 for 9:16). You choose the paper (A3/A4/A5/B5/Letter/Legal/Tabloid/custom), orientation, frames per sheet, frame size in mm, gutter, and how the source frame is printed (full, faded, outline, blank). Then download the PDF.
4. Print it and draw, paint or collage on the sheets.
5. **Scan**: scan or photograph them back in any order and any way up, as images or multi-page PDFs. Each sheet carries corner registration marks and a small code, so Mixy straightens the page and crops every frame automatically. If a page can't be read, you pick the sheet or drag the four corners by hand.
6. **Timeline**: the default is 24 fps with each drawing held for 2 frames. Change holds, reorder, skip drawings, loop or ping-pong, and preview with onion skin.
7. **Export**: an MP4 (or WebM), a folder or `.zip` of PNG/JPEG/WebP frames with a `timeline.json`, or both. You can overlay the drawings on the original footage.

Nothing leaves your machine: there's no server, no uploads and no network requests (the end-to-end tests fail on any off-origin request). Projects are saved in the browser (IndexedDB), so you can come back days later with your scans. The sheet codes alone are enough to recover your drawings, even in a fresh browser.

## Mac app

Download the DMG from the [latest release](../../releases/latest): **`Mixy-<version>-arm64.dmg`** for Apple Silicon (M1 and later) or **`-x64.dmg`** for Intel Macs. Open it and drag **Mixy** into **Applications**.

The app isn't signed with an Apple Developer ID yet, so the first launch is blocked with "Apple could not verify Mixy…". To allow it once, either:
- open **System Settings → Privacy & Security**, scroll down and click **Open Anyway** next to Mixy, or
- run `xattr -dr com.apple.quarantine /Applications/Mixy.app` in Terminal.

The app is the same web app in a desktop shell (Electron, served from a private `app://mixy` origin), so it works fully offline. PDFs, videos and frame zips are saved to your **Downloads** folder. "Save to folder…" lets you pick any folder, and projects persist between launches.

Build it yourself with `npm run app:build`, which writes `.dmg` and `.zip` files for arm64 and x64 to `release/`. `npm run app:dev` builds and opens the app without packaging it.

## Develop

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # static site in dist/ — host anywhere (MP4 export needs https or localhost)
npm test           # unit tests
npm run e2e        # Chromium end-to-end tests (needs: npx playwright install chromium)
npm run e2e:prod   # end-to-end tests against the production build
MIXY_ALL_BROWSERS=1 npx playwright test e2e/app.spec.ts   # real-app loop on Chromium, Firefox and WebKit
npx playwright test e2e/electron.spec.ts                   # the packaged Mac app, end to end (after app:build)
```

**Browsers:** the full loop (`e2e/app.spec.ts`, 3 tests) passes in Playwright's Chromium, Firefox and WebKit builds. "Save to folder…" needs Chromium's folder picker; Firefox and Safari get a `.zip` instead. MP4 export needs a secure context (https or localhost) and falls back to WebM otherwise. HEIC and TIFF scans aren't readable in Chrome: they're reported and skipped, and the rest of the batch still imports.

**Defaults (assumptions you can change in the UI):** 12 fps sampling for the "standard mixed-media setting"; A4, 8 frames per sheet; the source frame printed faded at 35% to draw over; frame labels on the sheet start at 0001; timeline at 24 fps with hold 2; 1080p export.

## Measured

Single runs in headless Chromium on an Apple M5 (arm64), with ffmpeg `testsrc` clips and scans *simulated* by rasterising the real PDF at 200 dpi, drawing on it, then rotating, scaling, blurring and JPEG-compressing it. No real printer or scanner has been used yet.

| Run | Result |
|---|---|
| 4 s 640×360 clip → 48 frames → 6 A4 sheets → 200 dpi scans (straight, 183° + 0.92×, 88° + 0.85×) → MP4 | 48/48 frames recovered in the right slots, MP4 4.0 s, about 3 s end to end (`e2e/roundtrip.spec.ts`) |
| 20 s 1080p clip, 1 s keyframes → 240 frames → 30 sheets → 179° scans → MP4 | 240/240 recovered; extract 11.0 s, PDF 0.2 s (21 MB), scan 2.5 s for 30 pages, encode 1.3 s (`e2e/scale.spec.ts`) |
| Same clip with 8 s keyframe gaps | Extraction 52.6 s: frames are taken by seeking, so long GOPs are slow (phone footage is usually 1–2 s) |

## Scan envelope

- **Guaranteed** (48 seeded variants, all pass): 150–300 dpi, any quarter rotation ±6°, scale 0.9–1.1, perspective up to 4%, blur σ ≤1.2 px at 150 dpi, noise, brightness/contrast shifts, and busy artwork in the cells.
- **Probed beyond that** (8 variants each): 100 dpi 8/8, any rotation angle 8/8, 7% perspective 8/8, contrast 0.45 8/8, uneven light 8/8. 75 dpi, noise σ15, page at 60% of the photo and blur σ1.6 each pass 7/8. Perspective of 10% passes 5/8 and blur σ2 passes 3/8. Use the manual corner editor for those.
- A 200 dpi scan gives about 730 px-wide crops for the default A4 2×4 cell, so the default 1080p export upscales the drawings. Scan at 300 dpi or more if you want 1080p to be sharp.
- All of this is tested on **simulated** scans (rasterised PDF plus damage). Before a big print run, print one sheet, scribble on it, and scan or photograph it to check your printer and scanner.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/DESIGN.md](docs/DESIGN.md) and [docs/screenshots/](docs/screenshots/).
