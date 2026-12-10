/**
 * EXPORT MODULE — owned by the timeline/export worker.
 * Turns scanned frames + a timeline into a video file or a folder of frame images, fully client-side.
 */
import type { FramesExportSettings, Timeline, VideoExportSettings } from '../../core/types';
import type { TaskOptions } from '../notImplemented';
import { pickH264Config } from './codec';
import { composeFrame as composeFrameImpl } from './compose';
import { writeFrames } from './frames';
import { encodeMp4, type EncodeResult } from './mp4';
import { expandTimeline as expandTimelineImpl } from './timeline';
import { encodeWebm, pickWebmMime } from './webm';

export { avcCodecCandidates, avcLevelFor, evenSize, pickH264Config } from './codec';
export { composeBlank, fitRect } from './compose';
export { fixWebmDuration, pickWebmMime } from './webm';
export { frameFileExtension, frameFileName, planFrameFiles, TIMELINE_JSON, type FrameFileEntry, type TimelineManifest } from './frames';
export { activeItems, normalizeHold, normalizeLoops, playbackSequence, runsOf } from './timeline';
export type { EncodeResult } from './mp4';

/** Pure: frameIndex for every output frame, after holds, disabled items and playback mode. */
export function expandTimeline(timeline: Timeline): number[] {
  return expandTimelineImpl(timeline);
}

export function timelineDurationSec(timeline: Timeline): number {
  return expandTimeline(timeline).length / timeline.fps;
}

export interface Capabilities {
  /** WebCodecs H.264 encode available → real MP4. */
  mp4: boolean;
  /** MediaRecorder WebM fallback available. */
  webm: boolean;
  /** File System Access API directory picker available. */
  directoryPicker: boolean;
}

export async function detectCapabilities(): Promise<Capabilities> {
  // Probe at 1080p first (the default export size), then 360p for weaker encoders.
  const mp4 = (await pickH264Config(1920, 1080, 24, 8_000_000)) != null || (await pickH264Config(640, 360, 24, 2_000_000)) != null;
  const webm = pickWebmMime() != null && typeof HTMLCanvasElement !== 'undefined' && 'captureStream' in HTMLCanvasElement.prototype;
  const directoryPicker = typeof window !== 'undefined' && 'showDirectoryPicker' in window;
  return { mp4, webm, directoryPicker };
}

export interface ExportInput {
  timeline: Timeline;
  /** Scanned drawing per frameIndex. */
  frames: Map<number, Blob>;
  /** Original video frame per frameIndex (for the optional overlay). */
  sourceFrames?: Map<number, Blob>;
}

/**
 * Draw one output frame: background, optional source frame underneath, then the scanned drawing,
 * using the export settings' fit/background/overlay. Shared by the timeline player (preview) and the
 * exporter, so what users preview is exactly what they export.
 */
export function composeFrame(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  scan: CanvasImageSource & { width: number; height: number },
  source: (CanvasImageSource & { width: number; height: number }) | null,
  settings: Pick<VideoExportSettings, 'width' | 'height' | 'fit' | 'background' | 'overlaySource'>,
): void {
  composeFrameImpl(ctx, scan, source, settings);
}

/**
 * Like `exportVideo`, but also reports what was actually produced (codec string, even size, frame count).
 * MP4 is used when requested and WebCodecs H.264 is available; otherwise falls back to WebM.
 * A frameIndex with no scan renders as a background-only frame.
 */
export async function exportVideoDetailed(
  input: ExportInput,
  settings: VideoExportSettings,
  opts: TaskOptions = {},
): Promise<EncodeResult> {
  if (settings.format === 'mp4') {
    opts.onProgress?.({ phase: 'Preparing', done: 0, total: 0 });
    const fps = input.timeline.fps > 0 ? input.timeline.fps : 24;
    const config = await pickH264Config(settings.width, settings.height, fps, settings.bitrate);
    if (config) return encodeMp4(input, settings, config, opts);
  }
  return encodeWebm(input, settings, opts);
}

/** Encode the timeline to MP4 (WebCodecs) or WebM (MediaRecorder fallback). Check `blob.type` for which. */
export async function exportVideo(input: ExportInput, settings: VideoExportSettings, opts: TaskOptions = {}): Promise<Blob> {
  return (await exportVideoDetailed(input, settings, opts)).blob;
}

/** File extension (without dot) for an exported video Blob. */
export function videoFileExtension(blob: Blob): 'mp4' | 'webm' {
  return blob.type.startsWith('video/mp4') ? 'mp4' : 'webm';
}

export type FramesDestination = { kind: 'directory'; handle: FileSystemDirectoryHandle } | { kind: 'zip' };

/**
 * Write frame images. With a directory handle the files go straight into the user's folder;
 * otherwise a .zip Blob is returned for download.
 * `count` is the number of image files written; a `timeline.json` sidecar is always added as well.
 * Without `expandHolds` there is one file per enabled drawing in timeline order (playback mode and
 * holds are described in timeline.json); with it, one file per output frame (holds + playback baked in).
 */
export async function exportFrames(
  input: ExportInput,
  settings: FramesExportSettings,
  dest: FramesDestination,
  opts: TaskOptions = {},
): Promise<{ count: number; zip?: Blob }> {
  return writeFrames(input, settings, dest, opts);
}

/** Trigger a browser download for a Blob. */
export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
