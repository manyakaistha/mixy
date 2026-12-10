/**
 * Shared domain types for Mixy. This file is the contract between modules:
 *   video  → extracts source frames
 *   sheets → lays frames out on printable pages and writes the PDF
 *   scan   → finds sheets in scans and crops each drawn frame back out
 *   export → assembles scanned frames on a timeline and renders video / frame files
 *
 * All physical units are millimetres, origin at the top-left of the page, y pointing down.
 */

/** RGBA pixel buffer that is DOM-free so it can live in Node tests and Web Workers. */
export interface RgbaImage {
  width: number;
  height: number;
  /** length = width * height * 4, row-major RGBA */
  data: Uint8ClampedArray;
}

// ───────────────────────────── Paper ─────────────────────────────

export type PaperId = 'A3' | 'A4' | 'A5' | 'B5' | 'Letter' | 'Legal' | 'Tabloid' | 'custom';
export type Orientation = 'portrait' | 'landscape';

export interface PaperSpec {
  id: PaperId;
  label: string;
  /** Portrait width in mm (short edge). */
  widthMm: number;
  /** Portrait height in mm (long edge). */
  heightMm: number;
}

// ───────────────────────────── Extraction ─────────────────────────────

/** How to sample frames out of the source video. */
export interface ExtractionSettings {
  /** 'fps' samples at a steady rate; 'count' spreads N frames evenly over the range. */
  mode: 'fps' | 'count';
  /** Sampling rate when mode = 'fps'. Default 12 (animating "on twos" at 24fps). */
  fps: number;
  /** Total frames when mode = 'count'. */
  count: number;
  /** Trim range in seconds. endSec = null means the end of the clip. */
  startSec: number;
  endSec: number | null;
  /** Longest edge of extracted frames, px. Default 1600 (≈ 300 dpi on a 135 mm cell). */
  maxDimension: number;
}

export interface VideoInfo {
  durationSec: number;
  width: number;
  height: number;
  /** width / height */
  aspect: number;
  /** Best-effort native frame rate, null if unknown. */
  nativeFps: number | null;
}

/** One sampled frame of the source video. */
export interface SourceFrame {
  /** 0-based index in the sampled sequence; this is the identity used everywhere. */
  index: number;
  /** Timestamp in the source video, seconds. */
  timeSec: number;
  /** Encoded image (image/jpeg or image/png). */
  blob: Blob;
  width: number;
  height: number;
}

// ───────────────────────────── Sheets ─────────────────────────────

export type SourcePrintMode = 'full' | 'faded' | 'outline' | 'blank';

/** What the user configures on the "Sheets" step. */
export interface SheetSettings {
  paper: PaperSpec;
  orientation: Orientation;
  cols: number;
  rows: number;
  /**
   * Requested frame (cell) width in mm. null = the largest size that fits the grid.
   * Values larger than what fits are clamped by the planner.
   */
  frameWidthMm: number | null;
  /** Space between cells, mm. */
  gutterMm: number;
  /** How the source frame is printed inside each cell. */
  sourcePrint: SourcePrintMode;
  /** Opacity used when sourcePrint = 'faded' (0..1). */
  fadedOpacity: number;
  /** Print the frame number under each cell. */
  showFrameNumbers: boolean;
}

/**
 * Everything needed to reconstruct a sheet's geometry from a scan.
 * Encoded into the machine-readable sheet code printed on every page.
 */
export interface SheetGeometry {
  /** Page size as printed (already oriented), mm. */
  pageWidthMm: number;
  pageHeightMm: number;
  cols: number;
  rows: number;
  /** Cell size, mm (0.1 mm precision survives the code). */
  cellWidthMm: number;
  cellHeightMm: number;
  gutterMm: number;
}

/** Identity of one printed page. */
export interface SheetIdentity {
  /** 6-char [0-9A-Z] project id. */
  projectId: string;
  /** 0-based sheet index. */
  sheetIndex: number;
  /** Source-frame index of the first cell on this sheet. */
  firstFrameIndex: number;
  /**
   * Total frames in the print run (so unused cells on the last sheet aren't mistaken for
   * drawings when scanning without the original project). Omitted/0 = unknown.
   */
  frameCount?: number;
}

/** The full payload carried by the sheet code. */
export interface SheetCodePayload extends SheetIdentity {
  geometry: SheetGeometry;
}

export type MarkerCorner = 'tl' | 'tr' | 'bl' | 'br';

export interface MarkerSpec {
  corner: MarkerCorner;
  /** 'finder' = QR-style 7×7-module concentric square (1:1:3:1:1). 'solid' = filled square. */
  kind: 'finder' | 'solid';
  /** Centre of the marker, mm. */
  cx: number;
  cy: number;
  /** Side length of the marker, mm. */
  size: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CellSpec extends Rect {
  /** Position on the sheet, 0-based, row-major. */
  slot: number;
  col: number;
  row: number;
  /** Where the frame-number label sits (below the cell). */
  label: Rect;
}

/** Fully resolved page geometry. Shared by the PDF writer and the scan reader. */
export interface SheetLayout {
  geometry: SheetGeometry;
  markers: MarkerSpec[];
  cells: CellSpec[];
  /** Square that holds the sheet code (QR). */
  code: Rect;
  /** Area for human-readable text (project name, sheet x/y, frame range). */
  caption: Rect;
  /** Region available to cells. */
  drawingArea: Rect;
}

/** Result of planning a print run. */
export interface SheetPlan {
  geometry: SheetGeometry;
  layout: SheetLayout;
  framesPerSheet: number;
  sheetCount: number;
  /** true if the requested frameWidthMm was too large and got clamped. */
  clamped: boolean;
}

// ───────────────────────────── Scan ─────────────────────────────

export interface Point {
  x: number;
  y: number;
}

/** A 3×3 homography, row-major, mapping sheet mm → image px. */
export type Homography = [number, number, number, number, number, number, number, number, number];

export interface SheetDetection {
  /** Marker centres found in image px, keyed by corner in *sheet* orientation. */
  corners: Record<MarkerCorner, Point>;
  /** sheet mm → image px */
  homography: Homography;
  /** Decoded payload, null when the code could not be read. */
  payload: SheetCodePayload | null;
  /** 0..1 heuristic confidence. */
  confidence: number;
}

/** A drawn frame recovered from a scan. */
export interface ScannedFrame {
  /** Source-frame index (sheet.firstFrameIndex + slot). */
  index: number;
  sheetIndex: number;
  slot: number;
  blob: Blob;
  width: number;
  height: number;
}

// ───────────────────────────── Timeline / export ─────────────────────────────

export interface TimelineItem {
  /** Source-frame index of the scanned frame to show. */
  frameIndex: number;
  /** How many output frames this drawing is held for (2 = "on twos"). */
  hold: number;
  /** Excluded items stay in the list but are skipped when rendering. */
  enabled: boolean;
}

export type PlaybackMode = 'once' | 'loop' | 'pingpong';

export interface Timeline {
  /** Output frame rate. Default 24. */
  fps: number;
  items: TimelineItem[];
  /** For export: 'pingpong' appends the reversed sequence (without duplicating ends). */
  playback: PlaybackMode;
  /** Number of repetitions when playback = 'loop' (≥1). */
  loops: number;
}

export type VideoFormat = 'mp4' | 'webm';

export interface VideoExportSettings {
  format: VideoFormat;
  /** Output size in px; both forced even by the encoder. */
  width: number;
  height: number;
  /** Bits per second. */
  bitrate: number;
  /** How the scan fills the output frame. */
  fit: 'contain' | 'cover';
  background: string; // CSS colour
  /** Composite the scanned drawing over the original video frame. */
  overlaySource: { enabled: boolean; opacity: number; blend: 'multiply' | 'normal' };
}

export type FrameFileFormat = 'png' | 'jpeg' | 'webp';

export interface FramesExportSettings {
  format: FrameFileFormat;
  /** JPEG/WebP quality 0..1. */
  quality: number;
  /** e.g. "frame_" → frame_0001.png */
  prefix: string;
  /** Apply timeline holds (duplicate files per output frame) instead of one file per drawing. */
  expandHolds: boolean;
}

export interface ExportProgress {
  phase: string;
  done: number;
  total: number;
}
