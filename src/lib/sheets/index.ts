/**
 * SHEETS MODULE — owned by the video/sheets worker.
 * Writes the printable PDF exactly as described by core/layout.ts.
 */
import type { SheetPlan, SheetSettings, SourceFrame } from '../../core/types';
import type { TaskOptions } from '../notImplemented';
import { writeSheetsPdf } from './pdf';
import { sheetCodeMatrix as qrMatrix } from './qr';

export interface SheetsPdfInput {
  frames: SourceFrame[];
  plan: SheetPlan;
  settings: SheetSettings;
  projectId: string;
  projectName: string;
}

/**
 * Build the multi-page PDF (one page per sheet). Returns the PDF bytes.
 * Frame labels are printed 1-based ("0001" = frame index 0); the caption's
 * "Frames 17–24" uses the same 1-based numbering.
 */
export async function generateSheetsPdf(input: SheetsPdfInput, opts: TaskOptions = {}): Promise<Uint8Array> {
  return writeSheetsPdf(input, opts);
}

/**
 * QR module matrix (true = dark) for a sheet code. Shared with the scan test renderer.
 * Modules only, no quiet zone (`matrix[row][col]`).
 */
export function sheetCodeMatrix(code: string): boolean[][] {
  return qrMatrix(code);
}
