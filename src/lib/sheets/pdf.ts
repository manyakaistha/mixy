/**
 * Printable frame-sheet PDF writer. Draws exactly `layoutFromGeometry(plan.geometry)` —
 * the scan reader rebuilds the same layout from the sheet code, so every rectangle here
 * must match it to the micron.
 *
 * Coordinates: the layout is mm with a top-left origin, y down. PDF user space is pt with a
 * bottom-left origin, y up. Fills are drawn as SVG paths placed with
 * `{ x: 0, y: pageHeightPt, scale: PT_PER_MM }` so their coordinates are literally the
 * layout's mm values; strokes and text use `ptRect()` so line widths stay in pt.
 *
 * Runs in the browser and in Node (except `sourcePrint: 'outline'` and non-JPEG/PNG frames,
 * which need a canvas).
 */
import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib';
import { layoutFromGeometry } from '../../core/layout';
import { mmToPt, PT_PER_MM } from '../../core/paper';
import { encodeSheetCode } from '../../core/sheetCode';
import type { MarkerSpec, Rect, SheetLayout, SourceFrame } from '../../core/types';
import type { TaskOptions } from '../notImplemented';
import type { SheetsPdfInput } from './index';
import { outlinePngFromBlob, toPngBytes } from './outline';
import { matrixToSvgPath, sheetCodeMatrix } from './qr';

/** Modules of white kept around the QR inside `layout.code`. */
export const CODE_QUIET_MODULES = 2;
/** Cell border width, pt. */
const CELL_BORDER_PT = 0.3;

const BLACK = rgb(0, 0, 0);
const WHITE = rgb(1, 1, 1);
const BORDER_GREY = rgb(0.5, 0.5, 0.5);
const LABEL_GREY = rgb(0.35, 0.35, 0.35);
const CROSS_GREY = rgb(0.82, 0.82, 0.82);
const HINT_GREY = rgb(0.45, 0.45, 0.45);
const CODE_TEXT_GREY = rgb(0.6, 0.6, 0.6);

export const SCAN_HINT = 'Keep the four corner marks visible when scanning. Draw inside the boxes.';

/** Human frame number printed on sheets: 1-based, 4 digits (index 0 → "0001"). */
export function frameLabel(index: number): string {
  return String(index + 1).padStart(4, '0');
}

type ImageKind = 'jpeg' | 'png' | 'other';

export function sniffImage(bytes: Uint8Array): ImageKind {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'png';
  return 'other';
}

function abortError(): Error {
  return typeof DOMException === 'function'
    ? new DOMException('The operation was aborted.', 'AbortError')
    : Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });
}

function checkAbort(signal?: AbortSignal) {
  if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : abortError();
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

export async function writeSheetsPdf(input: SheetsPdfInput, opts: TaskOptions = {}): Promise<Uint8Array> {
  const { frames, plan, settings, projectId, projectName } = input;
  const { onProgress, signal } = opts;
  checkAbort(signal);

  const layout = layoutFromGeometry(plan.geometry);
  const { framesPerSheet, sheetCount } = plan;
  const byIndex = new Map<number, SourceFrame>();
  for (const f of frames) byIndex.set(f.index, f);

  const doc = await PDFDocument.create();
  doc.setTitle(`${projectName || 'Mixy'} — frame sheets`);
  doc.setSubject(`Mixy project ${projectId}, ${sheetCount} sheet(s)`);
  doc.setCreator('Mixy');
  doc.setProducer('Mixy (pdf-lib)');
  const fonts: Fonts = {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
    mono: await doc.embedFont(StandardFonts.Courier),
  };

  const pageW = mmToPt(plan.geometry.pageWidthMm);
  const pageH = mmToPt(plan.geometry.pageHeightMm);
  const ctx: PageCtx = { layout, pageH, fonts };

  for (let s = 0; s < sheetCount; s++) {
    checkAbort(signal);
    const page = doc.addPage([pageW, pageH]);
    const first = s * framesPerSheet;
    const onSheet: number[] = [];

    for (const cell of layout.cells) {
      const idx = first + cell.slot;
      const frame = byIndex.get(idx);
      const r = ptRect(cell, pageH);
      if (!frame) {
        drawUnusedCell(page, r);
        continue;
      }
      onSheet.push(idx);
      if (settings.sourcePrint !== 'blank') {
        const image = await embedFrame(doc, frame, settings.sourcePrint === 'outline');
        checkAbort(signal);
        // The cell aspect is the frame aspect (to 0.1 mm), so a straight fit is exact.
        page.drawImage(image, {
          ...r,
          opacity: settings.sourcePrint === 'faded' ? clamp01(settings.fadedOpacity) : undefined,
        });
      }
      page.drawRectangle({ ...r, borderColor: BORDER_GREY, borderWidth: CELL_BORDER_PT });
      if (settings.showFrameNumbers) drawCentredText(page, frameLabel(idx), ptRect(cell.label, pageH), fonts.regular, 7, LABEL_GREY);
    }

    const code = encodeSheetCode({ projectId, sheetIndex: s, firstFrameIndex: first, frameCount: frames.length, geometry: plan.geometry });
    drawSheetCode(page, ctx, code);
    for (const m of layout.markers) drawMarker(page, ctx, m);
    drawCaption(page, ctx, {
      projectName,
      sheet: s,
      sheetCount,
      frameRange: onSheet.length ? [Math.min(...onSheet), Math.max(...onSheet)] : null,
      code,
    });

    onProgress?.({ phase: 'Building sheets', done: s + 1, total: sheetCount });
    await tick(); // keep the UI responsive and let abort signals land
  }

  checkAbort(signal);
  onProgress?.({ phase: 'Saving PDF', done: sheetCount, total: sheetCount });
  const bytes = await doc.save();
  checkAbort(signal);
  return bytes;
}

// ───────────────────────────── helpers ─────────────────────────────

interface Fonts {
  regular: PDFFont;
  bold: PDFFont;
  mono: PDFFont;
}

interface PageCtx {
  layout: SheetLayout;
  pageH: number;
  fonts: Fonts;
}

interface PtRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Layout rect (mm, top-left origin) → PDF rect (pt, bottom-left origin). */
export function ptRect(r: Rect, pageHeightPt: number): PtRect {
  return {
    x: mmToPt(r.x),
    y: pageHeightPt - mmToPt(r.y + r.height),
    width: mmToPt(r.width),
    height: mmToPt(r.height),
  };
}

function clamp01(n: number): number {
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 1;
}

/** Fill an SVG path whose coordinates are page mm (y down). */
function fillMm(page: PDFPage, ctx: PageCtx, path: string, color = BLACK) {
  page.drawSvgPath(path, { x: 0, y: ctx.pageH, scale: PT_PER_MM, color });
}

function squarePath(x: number, y: number, size: number): string {
  return `M${x} ${y}H${x + size}V${y + size}H${x}Z`;
}

async function embedFrame(doc: PDFDocument, frame: SourceFrame, outline: boolean): Promise<PDFImage> {
  if (outline) return doc.embedPng(await outlinePngFromBlob(frame.blob));
  const bytes = new Uint8Array(await frame.blob.arrayBuffer());
  const kind = sniffImage(bytes);
  // Embedded as-is: pdf-lib copies the JPEG stream verbatim (no re-encode).
  if (kind === 'jpeg') return doc.embedJpg(bytes);
  if (kind === 'png') return doc.embedPng(bytes);
  return doc.embedPng(await toPngBytes(frame.blob));
}

function drawUnusedCell(page: PDFPage, r: PtRect) {
  const tl = { x: r.x, y: r.y + r.height };
  const br = { x: r.x + r.width, y: r.y };
  page.drawLine({ start: tl, end: br, thickness: 0.5, color: CROSS_GREY });
  page.drawLine({ start: { x: r.x, y: r.y }, end: { x: r.x + r.width, y: r.y + r.height }, thickness: 0.5, color: CROSS_GREY });
  page.drawRectangle({ ...r, borderColor: CROSS_GREY, borderWidth: CELL_BORDER_PT });
}

/**
 * QR-style finder (7×7 modules: 7 dark, 5 light, 3 dark, concentric) filling `size`, or a
 * solid square for BR. A ≥1-module white quiet zone (1 finder module = markerMm / 7) is
 * painted around every marker.
 */
function drawMarker(page: PDFPage, ctx: PageCtx, m: MarkerSpec) {
  const finderModule = ctx.layout.markers.find((k) => k.kind === 'finder')!.size / 7;
  const half = m.size / 2;
  const x = m.cx - half;
  const y = m.cy - half;
  fillMm(page, ctx, squarePath(x - finderModule, y - finderModule, m.size + 2 * finderModule), WHITE);
  if (m.kind === 'solid') {
    fillMm(page, ctx, squarePath(x, y, m.size));
    return;
  }
  const u = m.size / 7;
  fillMm(page, ctx, squarePath(x, y, 7 * u));
  fillMm(page, ctx, squarePath(x + u, y + u, 5 * u), WHITE);
  fillMm(page, ctx, squarePath(x + 2 * u, y + 2 * u, 3 * u));
}

/** QR centred in `layout.code` with a 2-module quiet zone inside the rect, one fill op. */
function drawSheetCode(page: PDFPage, ctx: PageCtx, code: string) {
  const r = ctx.layout.code;
  const matrix = sheetCodeMatrix(code);
  const n = matrix.length;
  const side = Math.min(r.width, r.height);
  const mod = side / (n + 2 * CODE_QUIET_MODULES);
  const x0 = r.x + (r.width - n * mod) / 2;
  const y0 = r.y + (r.height - n * mod) / 2;
  fillMm(page, ctx, squarePath(r.x, r.y, side), WHITE);
  // Path is in module units; place it so 1 unit = `mod` mm.
  page.drawSvgPath(matrixToSvgPath(matrix), { x: mmToPt(x0), y: ctx.pageH - mmToPt(y0), scale: mmToPt(mod), color: BLACK });
}

interface CaptionInfo {
  projectName: string;
  sheet: number;
  sheetCount: number;
  frameRange: [number, number] | null;
  code: string;
}

function drawCaption(page: PDFPage, ctx: PageCtx, info: CaptionInfo) {
  const { fonts } = ctx;
  const r = ptRect(ctx.layout.caption, ctx.pageH);
  const top = r.y + r.height;
  const frames = info.frameRange
    ? info.frameRange[0] === info.frameRange[1]
      ? `Frame ${info.frameRange[0] + 1}`
      : `Frames ${info.frameRange[0] + 1}–${info.frameRange[1] + 1}`
    : 'No frames';
  const lines: { text: string; font: PDFFont; size: number; color: ReturnType<typeof rgb>; gap: number }[] = [
    { text: info.projectName.trim() || 'Untitled project', font: fonts.bold, size: 10, color: BLACK, gap: 0 },
    { text: `Sheet ${info.sheet + 1} / ${info.sheetCount}   ·   ${frames}`, font: fonts.regular, size: 8.5, color: BLACK, gap: 3 },
    { text: SCAN_HINT, font: fonts.regular, size: 6.5, color: HINT_GREY, gap: 3 },
    { text: info.code, font: fonts.mono, size: 5.5, color: CODE_TEXT_GREY, gap: 3 },
  ];
  let baseline = top;
  for (const l of lines) {
    baseline -= l.gap + l.size * 0.8;
    if (baseline < r.y) break;
    const text = fitText(sanitize(l.text, l.font), l.font, l.size, r.width);
    if (text) page.drawText(text, { x: r.x, y: baseline, size: l.size, font: l.font, color: l.color });
    baseline -= l.size * 0.2;
  }
}

function drawCentredText(page: PDFPage, text: string, r: PtRect, font: PDFFont, size: number, color: ReturnType<typeof rgb>) {
  const t = fitText(sanitize(text, font), font, size, r.width);
  const w = font.widthOfTextAtSize(t, size);
  const capH = font.heightAtSize(size, { descender: false });
  page.drawText(t, { x: r.x + (r.width - w) / 2, y: r.y + (r.height - capH) / 2, size, font, color });
}

const charsets = new WeakMap<PDFFont, Set<number>>();

/** Replace characters the (WinAnsi) standard font can't encode with '?'. */
export function sanitize(text: string, font: PDFFont): string {
  let set = charsets.get(font);
  if (!set) {
    set = new Set(font.getCharacterSet());
    charsets.set(font, set);
  }
  let out = '';
  for (const ch of text.replace(/[\r\n\t]+/g, ' ')) out += set.has(ch.codePointAt(0)!) ? ch : '?';
  return out;
}

/** Truncate with an ellipsis so the text fits `maxWidth` pt. */
function fitText(text: string, font: PDFFont, size: number, maxWidth: number): string {
  if (font.widthOfTextAtSize(text, size) <= maxWidth) return text;
  const ell = '…';
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (font.widthOfTextAtSize(text.slice(0, mid) + ell, size) <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? text.slice(0, lo).trimEnd() + ell : '';
}
