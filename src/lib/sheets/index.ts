/**
 * SHEETS MODULE — owned by the video/sheets worker.
 * Writes the printable PDF exactly as described by core/layout.ts.
 */
import type { SheetPlan, SheetSettings, SourceFrame } from '../../core/types';
import { NotImplementedError, type TaskOptions } from '../notImplemented';

export interface SheetsPdfInput {
  frames: SourceFrame[];
  plan: SheetPlan;
  settings: SheetSettings;
  projectId: string;
  projectName: string;
}

/** Build the multi-page PDF (one page per sheet). Returns the PDF bytes. */
export async function generateSheetsPdf(_input: SheetsPdfInput, _opts: TaskOptions = {}): Promise<Uint8Array> {
  throw new NotImplementedError('generateSheetsPdf');
}

/** QR module matrix (true = dark) for a sheet code. Shared with the scan test renderer. */
export function sheetCodeMatrix(_code: string): boolean[][] {
  throw new NotImplementedError('sheetCodeMatrix');
}
