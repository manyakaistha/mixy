import type {
  ExtractionSettings,
  FramesExportSettings,
  SheetDetection,
  SheetSettings,
  Timeline,
  VideoExportSettings,
  VideoInfo,
} from '../../core/types';

export type StepId = 'footage' | 'frames' | 'sheets' | 'scan' | 'timeline' | 'export';
export const STEPS: StepId[] = ['footage', 'frames', 'sheets', 'scan', 'timeline', 'export'];

export interface FrameMeta {
  index: number;
  timeSec: number;
  width: number;
  height: number;
}

export interface ScannedMeta {
  index: number;
  sheetIndex: number;
  slot: number;
  width: number;
  height: number;
  /** The scan page this drawing came from. */
  pageId: string;
}

export type ScanPageKind = 'ok' | 'no-code' | 'no-sheet' | 'other-project';

export interface ScanPageRecord {
  id: string;
  fileName: string;
  pageNumber: number;
  width: number;
  height: number;
  kind: ScanPageKind;
  /** Markers found automatically (or placed by hand once resolved). */
  detection: SheetDetection | null;
  /** 0-based sheet index once known. */
  sheetIndex: number | null;
  /** Frame indices recovered from this page. */
  frameIndices: number[];
  /** true once the user resolved this page by hand (picked the sheet / placed corners). */
  manual: boolean;
  addedAt: number;
}

export type VideoSizePreset = '720p' | '1080p' | 'source' | 'custom';

export interface ProjectRecord {
  id: string;
  /**
   * Project id printed in the sheet codes. Normally equals `id`; a project that starts from scans
   * alone (fresh browser, cleared storage) adopts the id found on the first sheet it reads.
   */
  sheetCodeId?: string | null;
  name: string;
  createdAt: number;
  updatedAt: number;
  video: { name: string; size: number; type: string } | null;
  videoInfo: VideoInfo | null;
  extraction: ExtractionSettings;
  /** Settings used for the frames currently stored (null = never extracted). */
  extractedWith: ExtractionSettings | null;
  sourceFrames: FrameMeta[];
  sheet: SheetSettings;
  /** Which frames-per-sheet preset is active, or 'custom' for a hand-set grid. */
  sheetPreset: number | 'custom';
  pdfExportedAt: number | null;
  scanPages: ScanPageRecord[];
  scannedFrames: ScannedMeta[];
  timeline: Timeline | null;
  videoExport: VideoExportSettings;
  videoSizePreset: VideoSizePreset;
  framesExport: FramesExportSettings;
  exportedAt: number | null;
  lastStep: StepId;
}

export interface ProjectSummary {
  id: string;
  name: string;
  updatedAt: number;
  frames: number;
  drawings: number;
}

export type BlobKind = 'video' | 'source' | 'scan' | 'page';

export interface BlobRow {
  /** `${projectId}/${kind}/${key}` */
  id: string;
  projectId: string;
  kind: BlobKind;
  key: string;
  blob: Blob;
}
