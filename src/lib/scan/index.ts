/**
 * SCAN MODULE — owned by the scan worker.
 * Finds printed Mixy sheets in scans/photos and crops every drawn frame back out.
 * Core image maths is DOM-free (RgbaImage in, RgbaImage out) so it runs in tests and workers.
 */
import type {
  MarkerCorner,
  Point,
  RgbaImage,
  ScannedFrame,
  SheetCodePayload,
  SheetDetection,
  SheetGeometry,
} from '../../core/types';
import type { TaskOptions } from '../notImplemented';
import { detectionFromCornersImpl, detectSheetImpl } from './detect';
import { loadScanPagesImpl } from './load';
import { applyPayloadImpl, processScansImpl } from './pipeline';
import { warpCellsImpl } from './warp';

/** One page of input: an image file, or one page of a (multi-page) PDF. */
export interface ScanPage {
  id: string;
  fileName: string;
  /** 1-based page number inside a PDF; 1 for images. */
  pageNumber: number;
  image: RgbaImage;
}

/** Decode images (jpg/png/webp/heic where the browser can) and PDFs (rasterised at `dpi`, default 200). */
export async function loadScanPages(files: File[], opts: TaskOptions & { dpi?: number } = {}): Promise<ScanPage[]> {
  return loadScanPagesImpl(files, opts);
}

/** Find the four markers, solve the homography, read the sheet code. null if no sheet found. */
export function detectSheet(image: RgbaImage): SheetDetection | null {
  return detectSheetImpl(image);
}

/** Manual fallback: the user dragged the four marker centres themselves. */
export function detectionFromCorners(
  _image: RgbaImage,
  corners: Record<MarkerCorner, Point>,
  payload: SheetCodePayload,
): SheetDetection {
  return detectionFromCornersImpl(corners, payload);
}

/** Perspective-correct every cell of a detected sheet. `insetMm` trims the printed border. */
export function warpCells(
  image: RgbaImage,
  detection: SheetDetection & { payload: SheetCodePayload },
  opts?: { insetMm?: number; pxPerMm?: number },
): { slot: number; image: RgbaImage }[] {
  return warpCellsImpl(image, detection, opts);
}

export type PageStatus =
  | { kind: 'ok'; detection: SheetDetection & { payload: SheetCodePayload } }
  | { kind: 'no-code'; detection: SheetDetection } // markers found, code unreadable → ask user which sheet
  | { kind: 'no-sheet' }; // nothing found → ask user for manual corners

export interface PageResult {
  page: ScanPage;
  status: PageStatus;
  frames: ScannedFrame[];
}

/**
 * Full pipeline used by the UI: load → detect → warp → encode PNG blobs.
 * `fallbackGeometry` lets pages whose code is unreadable still be cropped once the user
 * tells us which sheet it is.
 */
export async function processScans(
  files: File[],
  /** `onSkip` reports files the browser couldn't open; the rest of the batch still runs. */
  opts: TaskOptions & { fallbackGeometry?: SheetGeometry; onSkip?: (fileName: string, reason: string) => void } = {},
): Promise<PageResult[]> {
  return processScansImpl(files, opts);
}

/**
 * Crop a `no-code` page (or a `no-sheet` page whose marker centres the user placed by hand)
 * once the UI knows which sheet it is — e.g. `{ ...identity, geometry: fallbackGeometry }`.
 * The homography is rebuilt from `corners` (default: the detected marker centres) and the
 * payload's exact geometry, never from the provisional frame. Returns an `ok` PageResult.
 */
export async function applyPayload(
  result: PageResult,
  payload: SheetCodePayload,
  corners?: Record<MarkerCorner, Point>,
  opts: TaskOptions = {},
): Promise<PageResult> {
  return applyPayloadImpl(result, payload, corners, opts);
}

/**
 * Confidence guide for the UI: ≥ REVIEW_CONFIDENCE = all four markers agree with the printed
 * geometry; between AUTO_CROP_MIN_CONFIDENCE and REVIEW_CONFIDENCE = cropped from 3 markers
 * (exact on flatbed scans, approximate on angled phone photos) → worth showing for review.
 * Below AUTO_CROP_MIN_CONFIDENCE pages are returned as 'no-code' (payload kept in detection).
 */
export const REVIEW_CONFIDENCE = 0.8;
export { AUTO_CROP_MIN_CONFIDENCE } from './core';

// Extra exports (additive): useful to the UI for previews and to tests.
export { scanPxPerMm, MAX_PX_PER_MM } from './warp';
export { markerMm } from './detect';
