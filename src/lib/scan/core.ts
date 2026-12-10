/**
 * Per-page work shared by the Web Worker and the in-thread fallback:
 * detect → (optionally re-frame with fallback geometry) → warp → encode PNG.
 */
import type { MarkerCorner, Point, RgbaImage, SheetCodePayload, SheetDetection, SheetGeometry } from '../../core/types';
import { detectionFromCornersImpl, detectSheetImpl, homographyFromCorners } from './detect';
import { warpCellsImpl } from './warp';

export interface EncodedCrop {
  slot: number;
  blob: Blob;
  width: number;
  height: number;
}

export type CoreStatus =
  | { kind: 'ok'; detection: SheetDetection & { payload: SheetCodePayload } }
  | { kind: 'no-code'; detection: SheetDetection }
  | { kind: 'no-sheet' };

export interface CoreResult {
  status: CoreStatus;
  crops: EncodedCrop[];
  ms: number;
}

export async function encodePng(img: RgbaImage): Promise<Blob> {
  const c = new OffscreenCanvas(img.width, img.height);
  const ctx = c.getContext('2d')!;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  return c.convertToBlob({ type: 'image/png' });
}

async function cropAll(image: RgbaImage, detection: SheetDetection & { payload: SheetCodePayload }): Promise<EncodedCrop[]> {
  const cells = warpCellsImpl(image, detection);
  const out: EncodedCrop[] = [];
  for (const c of cells) out.push({ slot: c.slot, blob: await encodePng(c.image), width: c.image.width, height: c.image.height });
  return out;
}

/**
 * Below this confidence a decoded sheet is NOT cropped automatically: the code was read but the
 * marker positions disagree with the printed geometry (e.g. two markers painted over), so crops
 * would be wrong. Such pages come back as 'no-code' with the decoded payload kept in
 * `detection.payload`, so the UI can prefill the sheet and ask for the corners.
 */
export const AUTO_CROP_MIN_CONFIDENCE = 0.4;

export async function processPageCore(image: RgbaImage, fallbackGeometry?: SheetGeometry): Promise<CoreResult> {
  const t0 = performance.now();
  const det = detectSheetImpl(image);
  if (!det) return { status: { kind: 'no-sheet' }, crops: [], ms: performance.now() - t0 };
  if (det.payload && det.confidence < AUTO_CROP_MIN_CONFIDENCE) {
    return { status: { kind: 'no-code', detection: det }, crops: [], ms: performance.now() - t0 };
  }
  if (!det.payload) {
    const detection: SheetDetection = fallbackGeometry
      ? { ...det, homography: homographyFromCorners(det.corners, fallbackGeometry.pageWidthMm, fallbackGeometry.pageHeightMm, true) }
      : det;
    return { status: { kind: 'no-code', detection }, crops: [], ms: performance.now() - t0 };
  }
  const detection = det as SheetDetection & { payload: SheetCodePayload };
  const crops = await cropAll(image, detection);
  return { status: { kind: 'ok', detection }, crops, ms: performance.now() - t0 };
}

export async function applyPayloadCore(image: RgbaImage, payload: SheetCodePayload, corners: Record<MarkerCorner, Point>): Promise<CoreResult> {
  const t0 = performance.now();
  const detection = detectionFromCornersImpl(corners, payload) as SheetDetection & { payload: SheetCodePayload };
  const crops = await cropAll(image, detection);
  return { status: { kind: 'ok', detection }, crops, ms: performance.now() - t0 };
}
