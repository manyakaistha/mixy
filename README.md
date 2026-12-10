<img src="assets/icon.svg" width="64" height="64" alt="">

# Mixy

**Video → paper → video.** A client-side studio for mixed-media animation.

1. Drop in a video. Mixy samples frames (default **12 fps**, the standard "on twos" cadence for rotoscope and mixed media).
2. Lay the frames out on printable sheets (default **A4, 8 frames per sheet**). Choose paper, grid, and frame size, then download a PDF.
3. Print, then draw, paint, and collage on the sheets.
4. Scan them back in (photos or multi-page PDFs, in any order and any orientation). Mixy finds each sheet's registration marks and code and crops every frame automatically.
5. Arrange the drawings on a timeline (default 24 fps, each drawing held for 2 frames).
6. Export an MP4/WebM video, a folder or zip of frames, or both.

Nothing leaves your machine: there is no server, and everything runs in the browser.

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # unit tests
npm run e2e      # end-to-end round trip in Chromium
npm run build    # static site in dist/ (host anywhere)
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/DESIGN.md](docs/DESIGN.md).
