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

export async function processPageCore(image: RgbaImage, fallbackGeometry?: SheetGeometry): Promise<CoreResult> {
  const t0 = performance.now();
  const det = detectSheetImpl(image);
  if (!det) return { status: { kind: 'no-sheet' }, crops: [], ms: performance.now() - t0 };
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
