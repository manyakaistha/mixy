/**
 * Browser-only loading of scans: images via createImageBitmap (EXIF orientation honoured) and
 * PDFs via pdf.js. pdf.js and its worker URL are imported lazily so this module (and index.ts)
 * stay importable in Node tests.
 */
import type { RgbaImage } from '../../core/types';
import type { TaskOptions } from '../notImplemented';
import type { ScanPage } from './index';

/** Longest edge cap for decoded pages (huge phone photos are downscaled to this). */
export const MAX_PAGE_EDGE = 4000;

let pageSeq = 0;
function nextId(): string {
  pageSeq++;
  return `scan-${Date.now().toString(36)}-${pageSeq}`;
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError');
}

function isPdf(file: File): boolean {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
}

function canvas2d(w: number, h: number): { canvas: OffscreenCanvas | HTMLCanvasElement; ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D } {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx) return { canvas, ctx };
  }
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return { canvas, ctx: canvas.getContext('2d', { willReadFrequently: true })! };
}

async function loadImage(file: File): Promise<RgbaImage> {
  // First decode to learn the (oriented) size, then resize while decoding if it is huge.
  let bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const longest = Math.max(bmp.width, bmp.height);
  if (longest > MAX_PAGE_EDGE) {
    const s = MAX_PAGE_EDGE / longest;
    const w = Math.round(bmp.width * s);
    const h = Math.round(bmp.height * s);
    bmp.close();
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image', resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
  }
  const { ctx } = canvas2d(bmp.width, bmp.height);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, bmp.width, bmp.height);
  ctx.drawImage(bmp, 0, 0);
  const id = ctx.getImageData(0, 0, bmp.width, bmp.height);
  bmp.close();
  return { width: id.width, height: id.height, data: id.data };
}

async function loadPdf(file: File, dpi: number, opts: TaskOptions, onPage: (img: RgbaImage, pageNumber: number) => void): Promise<void> {
  const [pdfjs, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]);
  if (!pdfjs.GlobalWorkerOptions.workerSrc) pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const data = new Uint8Array(await file.arrayBuffer());
  const task = pdfjs.getDocument({ data });
  const doc = await task.promise;
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      throwIfAborted(opts.signal);
      const page = await doc.getPage(p);
      const base = page.getViewport({ scale: 1 });
      let scale = dpi / 72;
      const longest = Math.max(base.width, base.height) * scale;
      if (longest > MAX_PAGE_EDGE) scale *= MAX_PAGE_EDGE / longest;
      const vp = page.getViewport({ scale });
      const w = Math.round(vp.width);
      const h = Math.round(vp.height);
      // pdf.js wants a real canvas element when a document exists (it creates helper canvases).
      const el = typeof document !== 'undefined' ? document.createElement('canvas') : null;
      const { canvas, ctx } = el ? { canvas: el, ctx: el.getContext('2d', { willReadFrequently: true })! } : canvas2d(w, h);
      canvas.width = w;
      canvas.height = h;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, w, h);
      await page.render({ canvas: canvas as HTMLCanvasElement, canvasContext: ctx as CanvasRenderingContext2D, viewport: vp }).promise;
      const id = ctx.getImageData(0, 0, w, h);
      onPage({ width: w, height: h, data: id.data }, p);
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
}

export type SkipHandler = (fileName: string, reason: string) => void;

/**
 * Load every file it can. A file the browser can't decode (HEIC/TIFF in Chrome, a corrupt image)
 * is reported through `onSkip` and the rest of the batch carries on; only if nothing loads does it throw.
 */
export async function loadScanPagesImpl(
  files: File[],
  opts: TaskOptions & { dpi?: number; onSkip?: SkipHandler } = {},
): Promise<ScanPage[]> {
  const dpi = opts.dpi ?? 200;
  const pages: ScanPage[] = [];
  const skipped: string[] = [];
  for (let i = 0; i < files.length; i++) {
    throwIfAborted(opts.signal);
    const f = files[i];
    opts.onProgress?.({ phase: `Loading ${f.name}`, done: i, total: files.length });
    try {
      if (isPdf(f)) {
        await loadPdf(f, dpi, opts, (image, pageNumber) => pages.push({ id: nextId(), fileName: f.name, pageNumber, image }));
      } else {
        pages.push({ id: nextId(), fileName: f.name, pageNumber: 1, image: await loadImage(f) });
      }
    } catch (e) {
      if ((e as { name?: string })?.name === 'AbortError') throw e;
      skipped.push(f.name);
      opts.onSkip?.(f.name, unreadableReason(f));
    }
  }
  if (!pages.length && skipped.length) {
    throw new Error(`Couldn't open ${skipped.join(', ')}. ${unreadableReason(files[0])}`);
  }
  opts.onProgress?.({ phase: 'Loaded scans', done: files.length, total: files.length });
  return pages;
}

function unreadableReason(f: File): string {
  return /\.(heic|heif|tiff?)$/i.test(f.name) || /heic|heif|tiff/i.test(f.type)
    ? 'This browser can’t open HEIC or TIFF. Export it as JPEG, PNG or PDF.'
    : 'The file looks damaged or isn’t an image or PDF.';
}
