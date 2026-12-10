/** Pure derived values. No services here: everything works with partial project data. */
import { planSheets } from '../../core/layout';
import type { ExtractionSettings, SheetPlan } from '../../core/types';
import type { ProjectRecord, StepId } from './types';

export type StepState = 'upcoming' | 'done' | 'attention';

export function projectAspect(p: ProjectRecord | null): number {
  if (p?.videoInfo?.aspect) return p.videoInfo.aspect;
  const f = p?.sourceFrames[0];
  if (f && f.height) return f.width / f.height;
  return 16 / 9;
}

export interface PlanResult {
  plan: SheetPlan | null;
  error: string | null;
}

const planCache = new WeakMap<object, Map<string, PlanResult>>();

/** Plan the print run for the project's current sheet settings (memoised per settings object). */
export function projectPlan(p: ProjectRecord | null, frameCountOverride?: number): PlanResult {
  if (!p) return { plan: null, error: null };
  const frames = frameCountOverride ?? Math.max(1, p.sourceFrames.length);
  const aspect = projectAspect(p);
  const key = `${frames}:${aspect}`;
  let byKey = planCache.get(p.sheet);
  if (!byKey) planCache.set(p.sheet, (byKey = new Map()));
  const hit = byKey.get(key);
  if (hit) return hit;
  let res: PlanResult;
  try {
    res = { plan: planSheets(p.sheet, frames, aspect), error: null };
  } catch (e) {
    res = { plan: null, error: e instanceof Error ? e.message : String(e) };
  }
  byKey.set(key, res);
  return res;
}

export function sameExtraction(a: ExtractionSettings | null, b: ExtractionSettings): boolean {
  if (!a) return false;
  return (
    a.mode === b.mode &&
    (a.mode === 'fps' ? a.fps === b.fps : a.count === b.count) &&
    a.startSec === b.startSec &&
    a.endSec === b.endSec &&
    a.maxDimension === b.maxDimension
  );
}

export function unresolvedPages(p: ProjectRecord): number {
  return p.scanPages.filter((pg) => pg.kind !== 'ok' && !pg.manual).length;
}

export function stepState(p: ProjectRecord | null, step: StepId): StepState {
  if (!p) return 'upcoming';
  switch (step) {
    case 'footage':
      return p.videoInfo ? 'done' : 'upcoming';
    case 'frames':
      if (p.sourceFrames.length && p.extractedWith && !sameExtraction(p.extractedWith, p.extraction)) return 'attention';
      return p.sourceFrames.length ? 'done' : 'upcoming';
    case 'sheets':
      if (p.sourceFrames.length && projectPlan(p).error) return 'attention';
      return p.pdfExportedAt ? 'done' : 'upcoming';
    case 'scan':
      if (unresolvedPages(p)) return 'attention';
      return p.scannedFrames.length ? 'done' : 'upcoming';
    case 'timeline':
      return p.timeline && p.scannedFrames.length ? 'done' : 'upcoming';
    case 'export':
      return p.exportedAt ? 'done' : 'upcoming';
  }
}

/** Whether a step has the inputs it needs. Steps without inputs still open, showing an empty state. */
export function stepReady(p: ProjectRecord | null, step: StepId): boolean {
  if (!p) return step === 'footage';
  switch (step) {
    case 'footage':
    case 'scan':
      return true;
    case 'frames':
      return !!p.videoInfo;
    case 'sheets':
      return p.sourceFrames.length > 0;
    case 'timeline':
    case 'export':
      return p.scannedFrames.length > 0;
  }
}

export function formatTimecode(sec: number, fps = 24): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const ss = Math.floor(s % 60);
  const ff = Math.floor((s - Math.floor(s)) * fps + 1e-6);
  return `${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}:${String(ff).padStart(2, '0')}`;
}

export function formatDuration(sec: number): string {
  if (!Number.isFinite(sec)) return '—';
  if (sec < 60) return `${sec.toFixed(sec < 10 ? 2 : 1)} s`;
  const m = Math.floor(sec / 60);
  return `${m}:${String(Math.round(sec % 60)).padStart(2, '0')}`;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export const frameLabel = (index: number) => String(index + 1).padStart(4, '0');
