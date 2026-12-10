import type { Orientation, PaperId, PaperSpec } from './types';

/** Common print sizes, portrait dimensions in mm. */
export const PAPERS: Record<Exclude<PaperId, 'custom'>, PaperSpec> = {
  A3: { id: 'A3', label: 'A3', widthMm: 297, heightMm: 420 },
  A4: { id: 'A4', label: 'A4', widthMm: 210, heightMm: 297 },
  A5: { id: 'A5', label: 'A5', widthMm: 148, heightMm: 210 },
  B5: { id: 'B5', label: 'B5', widthMm: 176, heightMm: 250 },
  Letter: { id: 'Letter', label: 'US Letter', widthMm: 215.9, heightMm: 279.4 },
  Legal: { id: 'Legal', label: 'US Legal', widthMm: 215.9, heightMm: 355.6 },
  Tabloid: { id: 'Tabloid', label: 'Tabloid', widthMm: 279.4, heightMm: 431.8 },
};

export const PAPER_LIST: PaperSpec[] = Object.values(PAPERS);

export function customPaper(widthMm: number, heightMm: number): PaperSpec {
  const w = Math.min(widthMm, heightMm);
  const h = Math.max(widthMm, heightMm);
  return { id: 'custom', label: `${round1(w)} × ${round1(h)} mm`, widthMm: w, heightMm: h };
}

/** Page size after applying orientation. */
export function orientedSize(paper: PaperSpec, orientation: Orientation): { width: number; height: number } {
  return orientation === 'portrait'
    ? { width: paper.widthMm, height: paper.heightMm }
    : { width: paper.heightMm, height: paper.widthMm };
}

export const MM_PER_INCH = 25.4;
export const PT_PER_MM = 72 / MM_PER_INCH;

export function mmToPt(mm: number): number {
  return mm * PT_PER_MM;
}

export function mmToPx(mm: number, dpi: number): number {
  return (mm / MM_PER_INCH) * dpi;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}
