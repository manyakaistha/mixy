/**
 * processScans: load pages on the main thread (createImageBitmap / pdf.js are async and off-thread
 * already), then detect/warp/encode each page in a small pool of module Web Workers. Falls back to
 * running in-thread when Workers are unavailable.
 */
import type { MarkerCorner, Point, ScannedFrame, SheetCodePayload, SheetGeometry } from '../../core/types';
import type { TaskOptions } from '../notImplemented';
import { applyPayloadCore, processPageCore, type CoreResult } from './core';
import type { PageResult, ScanPage } from './index';
import { loadScanPagesImpl, throwIfAborted, type SkipHandler } from './load';
import type { WorkerRequest, WorkerResponse } from './scan.worker';

type Job = { req: WorkerRequest; resolve: (r: CoreResult) => void; reject: (e: unknown) => void; page: ScanPage };

class ScanPool {
  private workers: Worker[] = [];
  private idle: Worker[] = [];
  private queue: Job[] = [];
  private inflight = new Map<number, Job>();
  private seq = 0;
  constructor(size: number) {
    for (let i = 0; i < size; i++) {
      const w = new Worker(new URL('./scan.worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (e: MessageEvent<WorkerResponse>) => this.done(w, e.data);
      w.onerror = (e) => {
        e.preventDefault();
        // Fail whatever this worker was doing; the pool keeps going with the rest.
        for (const [id, job] of this.inflight) {
          if ((job as Job & { worker?: Worker }).worker === w) {
            this.inflight.delete(id);
            job.reject(new Error(`scan worker crashed: ${e.message}`));
          }
        }
      };
      this.workers.push(w);
      this.idle.push(w);
    }
  }
  run(page: ScanPage, make: (id: number, buffer: ArrayBuffer) => WorkerRequest): Promise<CoreResult> {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      let data = page.image.data;
      if (data.byteOffset !== 0 || data.byteLength !== data.buffer.byteLength) data = new Uint8ClampedArray(data);
      const req = make(id, data.buffer as ArrayBuffer);
      this.queue.push({ req, resolve, reject, page });
      this.pump();
    });
  }
  private pump() {
    while (this.idle.length && this.queue.length) {
      const w = this.idle.pop()!;
      const job = this.queue.shift()! as Job & { worker?: Worker };
      job.worker = w;
      this.inflight.set(job.req.id, job);
      w.postMessage(job.req, [job.req.buffer]);
    }
  }
  private done(w: Worker, res: WorkerResponse) {
    const job = this.inflight.get(res.id);
    this.idle.push(w);
    if (job) {
      this.inflight.delete(res.id);
      // The buffer was transferred to the worker and back; re-attach it to the page.
      job.page.image = { ...job.page.image, data: new Uint8ClampedArray(res.buffer) };
      if (res.ok) job.resolve(res.result);
      else job.reject(new Error(res.error));
    }
    this.pump();
  }
  terminate() {
    for (const w of this.workers) w.terminate();
    const err = new DOMException('Aborted', 'AbortError');
    for (const j of [...this.inflight.values(), ...this.queue]) j.reject(err);
    this.inflight.clear();
    this.queue = [];
  }
}

function poolSize(pages: number): number {
  const hc = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 2;
  return Math.max(1, Math.min(pages, 3, hc - 1));
}

function canUseWorkers(): boolean {
  return typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined';
}

function toResult(page: ScanPage, r: CoreResult): PageResult {
  if (r.status.kind !== 'ok') return { page, status: r.status, frames: [] };
  const p = r.status.detection.payload;
  const frames: ScannedFrame[] = r.crops.map((c) => ({
    index: p.firstFrameIndex + c.slot,
    sheetIndex: p.sheetIndex,
    slot: c.slot,
    blob: c.blob,
    width: c.width,
    height: c.height,
  }));
  return { page, status: r.status, frames };
}

async function withAbort<T>(p: Promise<T>, signal: AbortSignal | undefined, onAbort: () => void): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) {
    p.catch(() => {}); // it will reject once the pool is torn down; nobody is waiting for it
    onAbort();
    throwIfAborted(signal);
  }
  return new Promise<T>((resolve, reject) => {
    const h = () => {
      onAbort();
      reject(signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', h, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener('abort', h);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', h);
        reject(e);
      },
    );
  });
}

export async function processScansImpl(
  files: File[],
  opts: TaskOptions & { fallbackGeometry?: SheetGeometry; onSkip?: SkipHandler } = {},
): Promise<PageResult[]> {
  const pages = await loadScanPagesImpl(files, {
    signal: opts.signal,
    onSkip: opts.onSkip,
    onProgress: (p) => opts.onProgress?.({ phase: p.phase, done: 0, total: files.length }),
  });
  throwIfAborted(opts.signal);
  const total = pages.length;
  let done = 0;
  opts.onProgress?.({ phase: 'Finding sheets', done, total });
  throwIfAborted(opts.signal);
  const tick = () => opts.onProgress?.({ phase: 'Finding sheets', done: ++done, total });

  if (!canUseWorkers()) {
    const out: PageResult[] = [];
    for (const page of pages) {
      throwIfAborted(opts.signal);
      out.push(toResult(page, await processPageCore(page.image, opts.fallbackGeometry)));
      tick();
    }
    return out;
  }

  const pool = new ScanPool(poolSize(total));
  try {
    const all = Promise.all(
      pages.map((page) =>
        pool
          .run(page, (id, buffer) => ({ type: 'process', id, width: page.image.width, height: page.image.height, buffer, fallbackGeometry: opts.fallbackGeometry }))
          .then((r) => {
            tick();
            return toResult(page, r);
          }),
      ),
    );
    return await withAbort(all, opts.signal, () => pool.terminate());
  } finally {
    pool.terminate();
  }
}

export async function applyPayloadImpl(result: PageResult, payload: SheetCodePayload, corners: Record<MarkerCorner, Point> | undefined, opts: TaskOptions = {}): Promise<PageResult> {
  throwIfAborted(opts.signal);
  const page = result.page;
  const c = corners ?? (result.status.kind !== 'no-sheet' ? result.status.detection.corners : undefined);
  if (!c) throw new Error('applyPayload needs marker corners for a page where no sheet was found');
  if (!canUseWorkers()) return toResult(page, await applyPayloadCore(page.image, payload, c));
  const pool = new ScanPool(1);
  try {
    const r = await withAbort(
      pool.run(page, (id, buffer) => ({ type: 'apply', id, width: page.image.width, height: page.image.height, buffer, payload, corners: c })),
      opts.signal,
      () => pool.terminate(),
    );
    return toResult(page, r);
  } finally {
    pool.terminate();
  }
}
