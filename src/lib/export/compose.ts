import type { VideoExportSettings } from '../../core/types';

export type Drawable = CanvasImageSource & { width: number; height: number };
export type ComposeSettings = Pick<VideoExportSettings, 'width' | 'height' | 'fit' | 'background' | 'overlaySource'>;

/** Centered destination rect for an image of size sw×sh in a W×H frame. */
export function fitRect(
  sw: number,
  sh: number,
  W: number,
  H: number,
  fit: 'contain' | 'cover',
): { x: number; y: number; width: number; height: number } {
  if (!(sw > 0 && sh > 0)) return { x: 0, y: 0, width: 0, height: 0 };
  const s = fit === 'cover' ? Math.max(W / sw, H / sh) : Math.min(W / sw, H / sh);
  const width = sw * s;
  const height = sh * s;
  return { x: (W - width) / 2, y: (H - height) / 2, width, height };
}

/**
 * Draw one output frame:
 *  1. fill `background`;
 *  2. if `overlaySource.enabled` and a source frame is given, draw it (same fit) underneath;
 *  3. draw the scanned drawing with `fit`. When the source is underneath, the scan is drawn with
 *     `overlaySource.blend` ('multiply' lets white paper disappear) at `overlaySource.opacity`.
 * The context state is saved/restored, so callers can reuse their context freely.
 */
export function composeFrame(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  scan: Drawable,
  source: Drawable | null,
  settings: ComposeSettings,
): void {
  const { width: W, height: H, fit, background, overlaySource } = settings;
  ctx.save();
  try {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, W, H);

    const overlay = overlaySource.enabled && source != null;
    if (overlay) {
      const r = fitRect(source.width, source.height, W, H, fit);
      ctx.drawImage(source, r.x, r.y, r.width, r.height);
      ctx.globalCompositeOperation = overlaySource.blend === 'multiply' ? 'multiply' : 'source-over';
      ctx.globalAlpha = Math.min(1, Math.max(0, overlaySource.opacity));
    }
    const r = fitRect(scan.width, scan.height, W, H, fit);
    if (r.width > 0) ctx.drawImage(scan, r.x, r.y, r.width, r.height);
  } finally {
    ctx.restore();
  }
}

/** Compose just the background (used when a timeline references a frame that has no scan). */
export function composeBlank(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  settings: Pick<ComposeSettings, 'width' | 'height' | 'background'>,
): void {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = settings.background;
  ctx.fillRect(0, 0, settings.width, settings.height);
  ctx.restore();
}
