/**
 * Sheet layout — the single source of truth for page geometry.
 *
 * The PDF writer draws exactly what `layoutFromGeometry` returns, and the scan reader
 * crops exactly the same rectangles after mapping marker centres with a homography.
 * Because cells are located relative to the markers (not the page edge), printer
 * "fit to page" scaling and scanner offsets do not matter.
 *
 * Page anatomy (portrait shown, all values mm):
 *
 *   ┌──────────────────────────────────────────┐
 *   │ ▣ TL                                TR ▣ │  ← finder markers (QR-style)
 *   │  ┌──────┐ ┌──────┐                       │
 *   │  │ cell │ │ cell │   drawing area        │
 *   │  └──────┘ └──────┘                       │
 *   │   0001     0002     ← frame labels       │
 *   │   ...                                    │
 *   │ ▣ BL [QR] caption text              BR ■ │  ← BR is solid: fixes orientation
 *   └──────────────────────────────────────────┘
 */
import { orientedSize } from './paper';
import type {
  CellSpec,
  MarkerSpec,
  Orientation,
  PaperSpec,
  Rect,
  SheetGeometry,
  SheetLayout,
  SheetPlan,
  SheetSettings,
} from './types';

/** Layout constants for sheet codes "MX1"/"MX2" (MX2 only adds a frame-count field). Changing any of these requires a new version. */
export const LAYOUT_V1 = {
  /** Safe margin from the paper edge; most printers can't print the outer 3–6 mm. */
  marginMm: 8,
  /** Side of each corner marker. A finder is 7 modules, so 1 module ≈ 1.43 mm. */
  markerMm: 10,
  /** Side of the solid BR marker relative to markerMm (3 of 7 modules). */
  solidMarkerRatio: 3 / 7,
  /** Gap between the marker row and the drawing area. */
  bandGapMm: 3,
  /** Footer height — also the side of the sheet-code square. */
  footerMm: 16,
  /** Gap between the BL marker and the code, and between the code and the caption. */
  footerGapMm: 4,
  /** Height reserved under every cell for its frame-number label. */
  labelMm: 4,
  /** Smallest cell width we allow, mm. */
  minCellMm: 8,
} as const;

export const SHEET_CODE_VERSION = 'MX2';

/** Region available for cells on a page of the given size. */
export function drawingAreaFor(pageWidthMm: number, pageHeightMm: number): Rect {
  const L = LAYOUT_V1;
  const y = L.marginMm + L.markerMm + L.bandGapMm;
  const bottom = pageHeightMm - L.marginMm - L.footerMm - L.bandGapMm;
  return { x: L.marginMm, y, width: pageWidthMm - 2 * L.marginMm, height: bottom - y };
}

/** Largest cell width (mm) that fits a cols×rows grid of the given aspect (w/h). */
export function maxCellWidth(
  pageWidthMm: number,
  pageHeightMm: number,
  cols: number,
  rows: number,
  aspect: number,
  gutterMm: number,
): number {
  const area = drawingAreaFor(pageWidthMm, pageHeightMm);
  const byWidth = (area.width - (cols - 1) * gutterMm) / cols;
  const byHeight = ((area.height - rows * LAYOUT_V1.labelMm - (rows - 1) * gutterMm) / rows) * aspect;
  return Math.max(0, Math.min(byWidth, byHeight));
}

/** Resolve the full page layout from a geometry (what the sheet code carries). */
export function layoutFromGeometry(geometry: SheetGeometry): SheetLayout {
  const L = LAYOUT_V1;
  const W = geometry.pageWidthMm;
  const H = geometry.pageHeightMm;
  const m = L.marginMm;
  const s = L.markerMm;
  const half = s / 2;

  const markers: MarkerSpec[] = [
    { corner: 'tl', kind: 'finder', cx: m + half, cy: m + half, size: s },
    { corner: 'tr', kind: 'finder', cx: W - m - half, cy: m + half, size: s },
    { corner: 'bl', kind: 'finder', cx: m + half, cy: H - m - half, size: s },
    { corner: 'br', kind: 'solid', cx: W - m - half, cy: H - m - half, size: s * L.solidMarkerRatio },
  ];

  const footerY = H - m - L.footerMm;
  const code: Rect = { x: m + s + L.footerGapMm, y: footerY, width: L.footerMm, height: L.footerMm };
  const captionX = code.x + code.width + L.footerGapMm;
  const caption: Rect = {
    x: captionX,
    y: footerY,
    width: Math.max(0, W - m - s - L.footerGapMm - captionX),
    height: L.footerMm,
  };

  const drawingArea = drawingAreaFor(W, H);
  const { cols, rows, cellWidthMm: cw, cellHeightMm: ch, gutterMm: g } = geometry;
  const gridW = cols * cw + (cols - 1) * g;
  const gridH = rows * (ch + L.labelMm) + (rows - 1) * g;
  const x0 = drawingArea.x + (drawingArea.width - gridW) / 2;
  const y0 = drawingArea.y + (drawingArea.height - gridH) / 2;

  const cells: CellSpec[] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const x = x0 + col * (cw + g);
      const y = y0 + row * (ch + L.labelMm + g);
      cells.push({
        slot: row * cols + col,
        col,
        row,
        x,
        y,
        width: cw,
        height: ch,
        label: { x, y: y + ch, width: cw, height: L.labelMm },
      });
    }
  }

  return { geometry, markers, cells, code, caption, drawingArea };
}

/** Round down to 0.1 mm so values survive the sheet code unchanged. */
function floor01(n: number): number {
  return Math.floor(n * 10 + 1e-6) / 10;
}

/**
 * Plan a print run: resolve the cell size for the user's settings and count sheets.
 * @param aspect source frame width / height
 * @throws RangeError when the grid cannot fit cells of at least LAYOUT_V1.minCellMm.
 */
export function planSheets(settings: SheetSettings, frameCount: number, aspect: number): SheetPlan {
  const { width: W, height: H } = orientedSize(settings.paper, settings.orientation);
  const { cols, rows, gutterMm } = settings;
  if (cols < 1 || rows < 1 || cols > 35 || rows > 35) throw new RangeError('Grid must be 1–35 in each direction');
  const max = maxCellWidth(W, H, cols, rows, aspect, gutterMm);
  const requested = settings.frameWidthMm;
  const clamped = requested != null && requested > max + 1e-6;
  const cellWidthMm = floor01(requested == null ? max : Math.min(requested, max));
  const cellHeightMm = floor01(cellWidthMm / aspect);
  if (cellWidthMm < LAYOUT_V1.minCellMm || cellHeightMm < LAYOUT_V1.minCellMm) {
    throw new RangeError(`Frames would be smaller than ${LAYOUT_V1.minCellMm} mm — use fewer frames per sheet or a larger paper.`);
  }
  const geometry: SheetGeometry = {
    pageWidthMm: floor01(W),
    pageHeightMm: floor01(H),
    cols,
    rows,
    cellWidthMm,
    cellHeightMm,
    gutterMm: floor01(gutterMm),
  };
  const framesPerSheet = cols * rows;
  return {
    geometry,
    layout: layoutFromGeometry(geometry),
    framesPerSheet,
    sheetCount: Math.max(1, Math.ceil(frameCount / framesPerSheet)),
    clamped,
  };
}

export interface GridSuggestion {
  orientation: Orientation;
  cols: number;
  rows: number;
  cellWidthMm: number;
}

/**
 * Pick the orientation and cols×rows grid holding `target` frames that gives the
 * biggest cells. 16:9 on A4 → portrait 2×4; 9:16 → portrait 4×2.
 */
export function suggestGrid(paper: PaperSpec, aspect: number, target = 8, gutterMm = 5): GridSuggestion {
  let best: GridSuggestion | null = null;
  let bestScore = -1;
  for (const orientation of ['portrait', 'landscape'] as const) {
    const { width, height } = orientedSize(paper, orientation);
    for (let cols = 1; cols <= Math.min(target, 35); cols++) {
      const rows = Math.ceil(target / cols);
      if (rows > 35) continue;
      const waste = cols * rows - target;
      if (waste >= cols) continue; // only grids that hold target without a spare full row
      const cw = maxCellWidth(width, height, cols, rows, aspect, gutterMm);
      const score = cw * (cw / aspect) * (target / (cols * rows));
      if (score > bestScore) {
        bestScore = score;
        best = { orientation, cols, rows, cellWidthMm: floor01(cw) };
      }
    }
  }
  return best!;
}
