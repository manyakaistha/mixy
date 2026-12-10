/**
 * The app talks to the library modules only through this adapter.
 * `?mock=1` swaps in dev mocks with identical signatures (see ./dev/mocks.ts); otherwise the real
 * public `index.ts` of each module is used, so wiring in the real implementations is a no-op.
 */
import type * as VideoApi from '../lib/video/index';
import type * as SheetsApi from '../lib/sheets/index';
import type * as ScanApi from '../lib/scan/index';
import type * as ExportApi from '../lib/export/index';

/*
 * The contract the UI relies on: exactly the documented public functions, with the real signatures.
 * Modules may export more helpers; mocks only have to implement these.
 */
export type VideoService = Pick<typeof VideoApi, 'probeVideo' | 'plannedFrameTimes' | 'extractFrames'>;
export type SheetsService = Pick<typeof SheetsApi, 'generateSheetsPdf' | 'sheetCodeMatrix'>;
export type ScanService = Pick<typeof ScanApi, 'loadScanPages' | 'detectSheet' | 'detectionFromCorners' | 'warpCells' | 'processScans'>;
export type ExportService = Pick<
  typeof ExportApi,
  'expandTimeline' | 'timelineDurationSec' | 'detectCapabilities' | 'composeFrame' | 'exportVideo' | 'exportFrames' | 'downloadBlob'
>;

export interface Services {
  video: VideoService;
  sheets: SheetsService;
  scan: ScanService;
  exporter: ExportService;
}

export const isMock = typeof location !== 'undefined' && new URLSearchParams(location.search).get('mock') === '1';

async function load(): Promise<Services> {
  if (isMock) {
    const m = await import('./dev/mocks');
    return m.mockServices;
  }
  const [video, sheets, scan, exporter] = await Promise.all([
    import('../lib/video/index'),
    import('../lib/sheets/index'),
    import('../lib/scan/index'),
    import('../lib/export/index'),
  ]);
  return { video, sheets, scan, exporter };
}

// Top-level await: sync APIs (plannedFrameTimes, expandTimeline, composeFrame…) are ready before first render.
export const services: Services = await load();
export const { video, sheets, scan, exporter } = services;

/** Duration through the adapter (the real `timelineDurationSec` would bypass a mocked `expandTimeline`). */
export function timelineDuration(timeline: Parameters<ExportService['expandTimeline']>[0]): number {
  try {
    return exporter.expandTimeline(timeline).length / timeline.fps;
  } catch {
    return 0;
  }
}

/** Turn any thrown value into a short, user-presentable message. */
export function errorMessage(e: unknown): string {
  if (e instanceof Error) {
    if (e.name === 'NotImplementedError') return `${e.message} (add ?mock=1 to try the flow with sample data)`;
    if (e.name === 'AbortError') return 'cancelled';
    return e.message.replace(/\.$/, '');
  }
  return String(e);
}

export function isAbort(e: unknown): boolean {
  return e instanceof DOMException ? e.name === 'AbortError' : e instanceof Error && e.name === 'AbortError';
}
