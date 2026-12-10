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
import { NotImplementedError, type TaskOptions } from '../notImplemented';

/** One page of input: an image file, or one page of a (multi-page) PDF. */
export interface ScanPage {
  id: string;
  fileName: string;
  /** 1-based page number inside a PDF; 1 for images. */
  pageNumber: number;
  image: RgbaImage;
}

/** Decode images (jpg/png/webp/heic where the browser can) and PDFs (rasterised at `dpi`, default 200). */
export async function loadScanPages(_files: File[], _opts: TaskOptions & { dpi?: number } = {}): Promise<ScanPage[]> {
  throw new NotImplementedError('loadScanPages');
}

/** Find the four markers, solve the homography, read the sheet code. null if no sheet found. */
export function detectSheet(_image: RgbaImage): SheetDetection | null {
  throw new NotImplementedError('detectSheet');
}

/** Manual fallback: the user dragged the four marker centres themselves. */
export function detectionFromCorners(
  _image: RgbaImage,
  _corners: Record<MarkerCorner, Point>,
  _payload: SheetCodePayload,
): SheetDetection {
  throw new NotImplementedError('detectionFromCorners');
}

/** Perspective-correct every cell of a detected sheet. `insetMm` trims the printed border. */
export function warpCells(
  _image: RgbaImage,
  _detection: SheetDetection & { payload: SheetCodePayload },
  _opts?: { insetMm?: number; pxPerMm?: number },
): { slot: number; image: RgbaImage }[] {
  throw new NotImplementedError('warpCells');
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
  _files: File[],
  _opts: TaskOptions & { fallbackGeometry?: SheetGeometry } = {},
): Promise<PageResult[]> {
  throw new NotImplementedError('processScans');
}
