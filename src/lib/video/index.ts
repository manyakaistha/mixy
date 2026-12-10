/**
 * VIDEO MODULE — owned by the video/sheets worker.
 * Reads a user's video file entirely in the browser and samples frames from it.
 */
import type { ExtractionSettings, SourceFrame, VideoInfo } from '../../core/types';
import { NotImplementedError, type TaskOptions } from '../notImplemented';

/** Duration, size, aspect and (best-effort) native fps of a video file. */
export async function probeVideo(_file: Blob): Promise<VideoInfo> {
  throw new NotImplementedError('probeVideo');
}

/** Pure: the source timestamps (seconds) that `extractFrames` will sample. */
export function plannedFrameTimes(_info: VideoInfo, _settings: ExtractionSettings): number[] {
  throw new NotImplementedError('plannedFrameTimes');
}

/**
 * Sample frames. Frames are emitted in order through `onFrame` as they are decoded
 * (so the UI can stream thumbnails) and also returned at the end.
 */
export async function extractFrames(
  _file: Blob,
  _settings: ExtractionSettings,
  _opts: TaskOptions & { onFrame?: (f: SourceFrame) => void } = {},
): Promise<SourceFrame[]> {
  throw new NotImplementedError('extractFrames');
}
