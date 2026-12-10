# Mixy architecture

Everything runs in the browser. There is no server, no uploads, and no runtime network requests (fonts, the pdf.js worker, and every library are bundled). Projects persist in IndexedDB so a user can come back days later with their scans.

**Stack:** Vite + React 19 + TypeScript, zustand for state, pdf-lib (write PDF), pdfjs-dist (read scanned PDFs), qrcode-generator / jsQR (sheet code), WebCodecs + mp4-muxer (MP4) with a MediaRecorder fallback (WebM), fflate (zip), idb (IndexedDB). Tests: vitest (unit, Node) and Playwright (end-to-end in real Chromium).

## Pipeline

```
video file ──probe/extract──▶ SourceFrame[] ──planSheets + generateSheetsPdf──▶ PDF
                                                     │ (print → draw/paint/collage → scan)
scans (jpg/png/pdf) ──loadScanPages──▶ detectSheet ──warpCells──▶ ScannedFrame[]
ScannedFrame[] ──Timeline (holds, order)──▶ exportVideo (mp4/webm) · exportFrames (folder/zip)
```

## Sheet registration (why no ML is needed)

We print the sheets ourselves, so every page carries:
- **3 finder markers** (QR-style 7×7 modules, ratio 1:1:3:1:1) at TL, TR, and BL, plus a **solid square** at BR. Together they give the homography *and* the orientation, so upside-down or rotated scans just work.
- A **sheet code** (QR, alphanumeric, 32 chars) holding project id, sheet index, first frame, and the full geometry (`src/core/sheetCode.ts`). A scan can be decoded without the original project, in any order.

Cells are located relative to the markers, so printer "fit to page" scaling and scanner offsets don't matter. `src/core/layout.ts` is the single source of truth. The PDF writer draws exactly `layoutFromGeometry()` and the scan reader crops exactly the same rectangles.

## Module ownership

| Path | Owner | Notes |
|---|---|---|
| `src/core/**` | integrator | Shared contract. Workers don't edit it. Propose changes in your final report. |
| `src/lib/video/**`, `src/lib/sheets/**` | video+sheets worker | |
| `src/lib/scan/**` | scan worker | Image maths is DOM-free (`RgbaImage`). |
| `src/lib/export/**` | export worker | |
| `src/app/**`, `src/ui/**`, `src/lib/store/**`, `src/styles/**` | UI worker | Follows `docs/DESIGN.md`. |
| `e2e/**`, `package.json` | integrator | Every dependency is already installed. Ask in your report if you need another. |

Each `src/lib/*/index.ts` exports a fixed public API that the UI imports. You can add files freely inside your folder, but keep the exported signatures.

## Conventions
- Units: mm with the origin at top-left and y down for sheets; px for images.
- Frame identity is the 0-based `index` from sampling, used end to end.
- Long-running work takes `TaskOptions` (`onProgress`, `signal`) and must be cancellable.
- Heavy pixel work belongs in a Web Worker (`new Worker(new URL('./x.worker.ts', import.meta.url), { type: 'module' })`).
- Commit small and often with clear messages, and push your branch.
