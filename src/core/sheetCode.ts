/**
 * Sheet code — a compact, QR-alphanumeric string printed on every sheet so a scan can be
 * decoded without the original project: which project, which sheet, which frames, and the
 * exact geometry needed to rebuild the layout.
 *
 * Format (fixed width, uppercase base36, 35 chars → fits QR version 2-M, capacity 38):
 *   MX2 PPPPPP SS FFF NNN C R WWW HHH CCC DDD GG KK
 *   │   │      │  │   │   │ │ │   │   │   │   │  └ checksum
 *   │   │      │  │   │   │ │ │   │   │   │   └ gutter (0.1 mm)
 *   │   │      │  │   │   │ │ │   │   │   └ cell height (0.1 mm)
 *   │   │      │  │   │   │ │ │   │   └ cell width (0.1 mm)
 *   │   │      │  │   │   │ │ │   └ page height (0.1 mm)
 *   │   │      │  │   │   │ │ └ page width (0.1 mm)
 *   │   │      │  │   │   │ └ rows
 *   │   │      │  │   │   └ cols
 *   │   │      │  │   └ total frames in the print run (0 = unknown)
 *   │   │      │  └ first frame index
 *   │   │      └ sheet index
 *   │   └ project id
 *   └ version
 */
import { SHEET_CODE_VERSION } from './layout';
import type { SheetCodePayload } from './types';

const FIELDS = [
  ['sheetIndex', 2],
  ['firstFrameIndex', 3],
  ['frameCount', 3],
  ['cols', 1],
  ['rows', 1],
  ['pageWidthMm', 3],
  ['pageHeightMm', 3],
  ['cellWidthMm', 3],
  ['cellHeightMm', 3],
  ['gutterMm', 2],
] as const;

const TENTHS = new Set(['pageWidthMm', 'pageHeightMm', 'cellWidthMm', 'cellHeightMm', 'gutterMm']);

export const SHEET_CODE_LENGTH = 3 + 6 + FIELDS.reduce((n, [, w]) => n + w, 0) + 2;

function b36(n: number, width: number, name: string): string {
  if (!Number.isInteger(n) || n < 0 || n >= 36 ** width) {
    throw new RangeError(`Sheet code field ${name}=${n} out of range`);
  }
  return n.toString(36).toUpperCase().padStart(width, '0');
}

function checksum(body: string): string {
  let sum = 0;
  for (let i = 0; i < body.length; i++) sum = (sum + body.charCodeAt(i) * (i + 1)) % 1296;
  return b36(sum, 2, 'checksum');
}

export function newProjectId(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => (b % 36).toString(36).toUpperCase()).join('');
}

export function encodeSheetCode(p: SheetCodePayload): string {
  if (!/^[0-9A-Z]{6}$/.test(p.projectId)) throw new RangeError('projectId must be 6 chars [0-9A-Z]');
  const values: Record<string, number> = {
    sheetIndex: p.sheetIndex,
    firstFrameIndex: p.firstFrameIndex,
    frameCount: p.frameCount ?? 0,
    ...p.geometry,
  };
  let body = SHEET_CODE_VERSION + p.projectId;
  for (const [name, width] of FIELDS) {
    const v = TENTHS.has(name) ? Math.round(values[name] * 10) : values[name];
    body += b36(v, width, name);
  }
  return body + checksum(body);
}

/** Returns null for anything that is not a valid, checksummed MX1 code. */
export function decodeSheetCode(text: string): SheetCodePayload | null {
  const s = text.trim().toUpperCase();
  if (s.length !== SHEET_CODE_LENGTH || !s.startsWith(SHEET_CODE_VERSION)) return null;
  if (!/^[0-9A-Z]+$/.test(s)) return null;
  const body = s.slice(0, -2);
  if (checksum(body) !== s.slice(-2)) return null;
  let pos = 3;
  const projectId = s.slice(pos, pos + 6);
  pos += 6;
  const v: Record<string, number> = {};
  for (const [name, width] of FIELDS) {
    const raw = parseInt(s.slice(pos, pos + width), 36);
    v[name] = TENTHS.has(name) ? raw / 10 : raw;
    pos += width;
  }
  return {
    projectId,
    sheetIndex: v.sheetIndex,
    firstFrameIndex: v.firstFrameIndex,
    ...(v.frameCount ? { frameCount: v.frameCount } : {}),
    geometry: {
      pageWidthMm: v.pageWidthMm,
      pageHeightMm: v.pageHeightMm,
      cols: v.cols,
      rows: v.rows,
      cellWidthMm: v.cellWidthMm,
      cellHeightMm: v.cellHeightMm,
      gutterMm: v.gutterMm,
    },
  };
}
