/**
 * EXPORT MODULE — owned by the timeline/export worker.
 * Turns scanned frames + a timeline into a video file or a folder of frame images, fully client-side.
 */
import type { FramesExportSettings, Timeline, VideoExportSettings } from '../../core/types';
import { NotImplementedError, type TaskOptions } from '../notImplemented';

/** Pure: frameIndex for every output frame, after holds, disabled items and playback mode. */
export function expandTimeline(_timeline: Timeline): number[] {
  throw new NotImplementedError('expandTimeline');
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
  throw new NotImplementedError('detectCapabilities');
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
  _ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  _scan: CanvasImageSource & { width: number; height: number },
  _source: (CanvasImageSource & { width: number; height: number }) | null,
  _settings: Pick<VideoExportSettings, 'width' | 'height' | 'fit' | 'background' | 'overlaySource'>,
): void {
  throw new NotImplementedError('composeFrame');
}

/** Encode the timeline to MP4 (WebCodecs) or WebM (MediaRecorder fallback). */
export async function exportVideo(
  _input: ExportInput,
  _settings: VideoExportSettings,
  _opts: TaskOptions = {},
): Promise<Blob> {
  throw new NotImplementedError('exportVideo');
}

export type FramesDestination = { kind: 'directory'; handle: FileSystemDirectoryHandle } | { kind: 'zip' };

/**
 * Write frame images. With a directory handle the files go straight into the user's folder;
 * otherwise a .zip Blob is returned for download.
 */
export async function exportFrames(
  _input: ExportInput,
  _settings: FramesExportSettings,
  _dest: FramesDestination,
  _opts: TaskOptions = {},
): Promise<{ count: number; zip?: Blob }> {
  throw new NotImplementedError('exportFrames');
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
