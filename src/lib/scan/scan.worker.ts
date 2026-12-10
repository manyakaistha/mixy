/// <reference lib="webworker" />
/**
 * Scan worker: runs detect → warp → PNG encode off the main thread.
 * The page's pixel buffer is transferred in and transferred back out unchanged.
 */
import type { MarkerCorner, Point, SheetCodePayload, SheetGeometry } from '../../core/types';
import { applyPayloadCore, processPageCore, type CoreResult } from './core';

export type WorkerRequest =
  | { type: 'process'; id: number; width: number; height: number; buffer: ArrayBuffer; fallbackGeometry?: SheetGeometry }
  | { type: 'apply'; id: number; width: number; height: number; buffer: ArrayBuffer; payload: SheetCodePayload; corners: Record<MarkerCorner, Point> };

export type WorkerResponse = { id: number; buffer: ArrayBuffer } & ({ ok: true; result: CoreResult } | { ok: false; error: string });

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const m = e.data;
  const image = { width: m.width, height: m.height, data: new Uint8ClampedArray(m.buffer) };
  let res: WorkerResponse;
  try {
    const result = m.type === 'process' ? await processPageCore(image, m.fallbackGeometry) : await applyPayloadCore(image, m.payload, m.corners);
    res = { id: m.id, buffer: m.buffer, ok: true, result };
  } catch (err) {
    res = { id: m.id, buffer: m.buffer, ok: false, error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) };
  }
  ctx.postMessage(res, [m.buffer]);
};
