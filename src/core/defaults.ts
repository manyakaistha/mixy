import { PAPERS } from './paper';
import type {
  ExtractionSettings,
  FramesExportSettings,
  SheetSettings,
  Timeline,
  VideoExportSettings,
} from './types';

/**
 * "Standard" mixed-media / rotoscope cadence: draw at 12 drawings per second and play back
 * at 24 fps with each drawing held for two frames ("animating on twos").
 */
export const DEFAULT_SAMPLING_FPS = 12;
export const DEFAULT_OUTPUT_FPS = 24;
/** Frames per sheet when the user hasn't chosen one. */
export const DEFAULT_FRAMES_PER_SHEET = 8;

export const DEFAULT_EXTRACTION: ExtractionSettings = {
  mode: 'fps',
  fps: DEFAULT_SAMPLING_FPS,
  count: 48,
  startSec: 0,
  endSec: null,
  maxDimension: 1600,
};

/** A4 portrait, 2×4 grid → 8 frames per sheet (best fit for 16:9 footage). */
export const DEFAULT_SHEET: SheetSettings = {
  paper: PAPERS.A4,
  orientation: 'portrait',
  cols: 2,
  rows: 4,
  frameWidthMm: null,
  gutterMm: 5,
  sourcePrint: 'faded',
  fadedOpacity: 0.35,
  showFrameNumbers: true,
};

/** Hold that makes playback duration match the source when sampling at `samplingFps`. */
export function defaultHold(samplingFps: number, outputFps = DEFAULT_OUTPUT_FPS): number {
  return Math.max(1, Math.round(outputFps / samplingFps));
}

export function defaultTimeline(frameIndices: number[], samplingFps = DEFAULT_SAMPLING_FPS): Timeline {
  const hold = defaultHold(samplingFps);
  return {
    fps: DEFAULT_OUTPUT_FPS,
    items: [...frameIndices].sort((a, b) => a - b).map((frameIndex) => ({ frameIndex, hold, enabled: true })),
    playback: 'once',
    loops: 1,
  };
}

export const DEFAULT_VIDEO_EXPORT: VideoExportSettings = {
  format: 'mp4',
  width: 1920,
  height: 1080,
  bitrate: 8_000_000,
  fit: 'contain',
  background: '#ffffff',
  overlaySource: { enabled: false, opacity: 1, blend: 'multiply' },
};

export const DEFAULT_FRAMES_EXPORT: FramesExportSettings = {
  format: 'png',
  quality: 0.92,
  prefix: 'frame_',
  expandHolds: false,
};
