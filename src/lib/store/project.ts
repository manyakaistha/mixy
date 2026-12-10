/**
 * The app's single source of truth (zustand) + IndexedDB persistence.
 * Project metadata is saved debounced; blobs are written as soon as they are produced.
 */
import { create } from 'zustand';
import {
  DEFAULT_EXTRACTION,
  DEFAULT_FRAMES_EXPORT,
  DEFAULT_SAMPLING_FPS,
  DEFAULT_SHEET,
  DEFAULT_VIDEO_EXPORT,
  defaultTimeline,
} from '../../core/defaults';
import { suggestGrid } from '../../core/layout';
import { newProjectId } from '../../core/sheetCode';
import type { ExtractionSettings, ScannedFrame, SheetSettings, SourceFrame, Timeline, VideoExportSettings, VideoInfo } from '../../core/types';
import * as store from './db';
import type { ProjectRecord, ProjectSummary, ScanPageRecord, StepId, VideoSizePreset } from './types';

export * from './types';

const LAST_PROJECT_KEY = 'mixy:lastProject';
const SAVE_DEBOUNCE_MS = 250;

export type SaveState = 'idle' | 'saving' | 'saved' | 'error';

export interface Blobs {
  video: Blob | null;
  source: Map<number, Blob>;
  scans: Map<number, Blob>;
  pages: Map<string, Blob>;
}

const emptyBlobs = (): Blobs => ({ video: null, source: new Map(), scans: new Map(), pages: new Map() });

export interface ProjectState {
  ready: boolean;
  bootError: string | null;
  projects: ProjectSummary[];
  project: ProjectRecord | null;
  blobs: Blobs;
  step: StepId;
  saveState: SaveState;

  boot(): Promise<void>;
  newProject(name?: string): Promise<void>;
  openProject(id: string): Promise<void>;
  deleteProject(id: string): Promise<void>;
  renameProject(name: string): void;
  setStep(step: StepId): void;
  update(patch: Partial<ProjectRecord> | ((p: ProjectRecord) => Partial<ProjectRecord>)): void;

  setVideo(file: Blob & { name?: string }, info: VideoInfo): Promise<void>;
  setSourceFrames(frames: SourceFrame[], extractedWith: ExtractionSettings): Promise<void>;
  addScanPages(
    pages: { record: ScanPageRecord; image: Blob; frames: ScannedFrame[] }[],
  ): Promise<void>;
  resolveScanPage(pageId: string, patch: Partial<ScanPageRecord>, frames: ScannedFrame[]): Promise<void>;
  removeScanPage(pageId: string): Promise<void>;
  resetTimeline(): void;
}

export function blankProject(name?: string): ProjectRecord {
  const now = Date.now();
  return {
    id: newProjectId(),
    name: name ?? 'Untitled project',
    createdAt: now,
    updatedAt: now,
    video: null,
    videoInfo: null,
    extraction: { ...DEFAULT_EXTRACTION },
    extractedWith: null,
    sourceFrames: [],
    sheet: { ...DEFAULT_SHEET },
    sheetPreset: 8,
    pdfExportedAt: null,
    scanPages: [],
    scannedFrames: [],
    timeline: null,
    videoExport: structuredClone(DEFAULT_VIDEO_EXPORT),
    videoSizePreset: '1080p',
    framesExport: { ...DEFAULT_FRAMES_EXPORT },
    exportedAt: null,
    lastStep: 'footage',
  };
}

/** The project id this project's sheets carry in their codes. */
export function sheetCodeId(p: ProjectRecord): string {
  return p.sheetCodeId ?? p.id;
}

/** Effective sampling rate of the stored frames (drives the default hold). */
export function samplingFps(p: ProjectRecord): number {
  const s = p.extractedWith ?? p.extraction;
  if (s.mode === 'fps') return s.fps;
  const dur = p.videoInfo ? (s.endSec ?? p.videoInfo.durationSec) - s.startSec : 0;
  return dur > 0 ? s.count / dur : DEFAULT_SAMPLING_FPS;
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** Best orientation and grid for `perSheet` frames of this aspect on the current paper. */
export function fitSheetToAspect(sheet: SheetSettings, aspect: number, perSheet: number): SheetSettings {
  const g = suggestGrid(sheet.paper, aspect, perSheet, sheet.gutterMm);
  return { ...sheet, orientation: g.orientation, cols: g.cols, rows: g.rows };
}

/**
 * A project started from scans alone has no VideoInfo, so size presets would fall back to 16:9.
 * Use the drawings' own shape instead (a vertical print run exports a vertical video).
 */
function scanOnlyExportSize(p: ProjectRecord, scanned: { width: number; height: number }[]): VideoExportSettings {
  if (p.videoInfo || !scanned.length || p.videoSizePreset === 'custom') return p.videoExport;
  return { ...p.videoExport, ...sizeForPreset(p.videoSizePreset, exportShapeInfo(p, scanned), p.videoExport) };
}

/** What export size presets should match: the source video, else the scanned drawings' shape. */
export function exportShapeInfo(p: ProjectRecord, scanned: { width: number; height: number }[] = p.scannedFrames): VideoInfo | null {
  if (p.videoInfo) return p.videoInfo;
  if (!scanned.length) return null;
  const { width, height } = scanned[0];
  // Crops are inset to drop the printed border, which skews their aspect slightly; the printed cell
  // size in the sheet code is the true frame aspect.
  const g = p.scanPages.find((pg) => pg.detection?.payload)?.detection?.payload?.geometry;
  const raw = g ? g.cellWidthMm / g.cellHeightMm : width / height;
  // Cell sizes are stored to 0.1 mm, so snap to a standard frame shape when within 1%.
  const STANDARD = [16 / 9, 9 / 16, 4 / 3, 3 / 4, 1, 3 / 2, 2 / 3, 21 / 9, 4 / 5, 5 / 4];
  const aspect = STANDARD.find((r) => Math.abs(raw / r - 1) < 0.01) ?? raw;
  return { durationSec: 0, width, height: Math.round(width / aspect), aspect, nativeFps: null };
}

/** Output size for a preset, matching the source aspect. */
export function sizeForPreset(preset: VideoSizePreset, info: VideoInfo | null, current: { width: number; height: number }) {
  const aspect = info?.aspect ?? current.width / current.height;
  if (preset === 'custom') return current;
  if (preset === 'source' && info) return { width: even(info.width), height: even(info.height) };
  const short = preset === '720p' ? 720 : 1080;
  return aspect >= 1 ? { width: even(short * aspect), height: short } : { width: short, height: even(short / aspect) };
}

function summarize(p: ProjectRecord): ProjectSummary {
  return { id: p.id, name: p.name, updatedAt: p.updatedAt, frames: p.sourceFrames.length, drawings: p.scannedFrames.length };
}

/** Keep the user's timeline edits, add newly scanned drawings in frame order, drop vanished ones. */
export function mergeTimeline(p: ProjectRecord, indices: number[]): Timeline | null {
  if (!indices.length) return p.timeline;
  if (!p.timeline) return defaultTimeline(indices, samplingFps(p));
  const have = new Set(indices);
  const items = p.timeline.items.filter((it) => have.has(it.frameIndex));
  const present = new Set(items.map((it) => it.frameIndex));
  const hold = defaultTimeline([0], samplingFps(p)).items[0].hold;
  for (const idx of [...have].filter((i) => !present.has(i)).sort((a, b) => a - b)) {
    const at = items.findIndex((it) => it.frameIndex > idx);
    const item = { frameIndex: idx, hold, enabled: true };
    if (at < 0) items.push(item);
    else items.splice(at, 0, item);
  }
  return { ...p.timeline, items };
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let pendingWrites = 0;
let bootPromise: Promise<void> | null = null;

export const useProject = create<ProjectState>()((set, get) => {
  const markSaving = () => set({ saveState: 'saving' });
  const settle = () => {
    if (!saveTimer && pendingWrites === 0 && get().saveState === 'saving') set({ saveState: 'saved' });
  };
  const track = async <T,>(work: Promise<T>): Promise<T> => {
    pendingWrites++;
    markSaving();
    try {
      return await work;
    } catch (e) {
      set({ saveState: 'error' });
      throw e;
    } finally {
      pendingWrites--;
      settle();
    }
  };
  const flush = async () => {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    const p = get().project;
    if (!p) return;
    await track(store.putProject(p));
    set((s) => ({ projects: upsertSummary(s.projects, summarize(p)) }));
  };
  const scheduleSave = () => {
    markSaving();
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void flush();
    }, SAVE_DEBOUNCE_MS);
  };
  const patch = (fn: (p: ProjectRecord) => Partial<ProjectRecord>) => {
    const p = get().project;
    if (!p) return;
    set({ project: { ...p, ...fn(p), updatedAt: Date.now() } });
    scheduleSave();
  };

  const open = async (p: ProjectRecord) => {
    await flush();
    const rows = await store.loadBlobs(p.id);
    const blobs = emptyBlobs();
    for (const r of rows) {
      if (r.kind === 'video') blobs.video = r.blob;
      else if (r.kind === 'source') blobs.source.set(Number(r.key), r.blob);
      else if (r.kind === 'scan') blobs.scans.set(Number(r.key), r.blob);
      else if (r.kind === 'page') blobs.pages.set(r.key, r.blob);
    }
    try {
      localStorage.setItem(LAST_PROJECT_KEY, p.id);
    } catch {
      /* private mode */
    }
    set({ project: p, blobs, step: p.lastStep ?? 'footage', saveState: 'idle' });
  };

  return {
    ready: false,
    bootError: null,
    projects: [],
    project: null,
    blobs: emptyBlobs(),
    step: 'footage',
    saveState: 'idle',

    boot() {
      bootPromise ??= (async () => {
        try {
          const all = await store.listProjects();
          let last: string | null = null;
          try {
            last = localStorage.getItem(LAST_PROJECT_KEY);
          } catch {
            /* ignore */
          }
          const pick = all.find((p) => p.id === last) ?? all[0];
          if (pick) {
            set({ projects: all.map(summarize) });
            await open(pick);
          } else {
            const p = blankProject();
            await track(store.putProject(p));
            set({ projects: [summarize(p)] });
            await open(p);
          }
          set({ ready: true });
        } catch (e) {
          set({ ready: true, bootError: e instanceof Error ? e.message : String(e) });
        }
      })();
      return bootPromise;
    },

    async newProject(name) {
      const p = blankProject(name);
      await track(store.putProject(p));
      set((s) => ({ projects: upsertSummary(s.projects, summarize(p)) }));
      await open(p);
    },

    async openProject(id) {
      if (get().project?.id === id) return;
      const p = await store.getProject(id);
      if (p) await open(p);
    },

    async deleteProject(id) {
      // Switch away first (never leave `project` null while steps are mounted), then delete.
      if (get().project?.id === id) {
        if (saveTimer) {
          clearTimeout(saveTimer);
          saveTimer = null;
        }
        const nextId = get().projects.find((p) => p.id !== id)?.id;
        const next = nextId ? await store.getProject(nextId) : undefined;
        if (next) {
          await open(next);
        } else {
          const p = blankProject();
          await track(store.putProject(p));
          await open(p);
          set((s) => ({ projects: upsertSummary(s.projects, summarize(p)) }));
        }
      }
      await track(store.deleteProject(id));
      set((s) => ({ projects: s.projects.filter((p) => p.id !== id) }));
    },

    renameProject(name) {
      const trimmed = name.trim();
      if (trimmed) patch(() => ({ name: trimmed }));
    },

    setStep(step) {
      set({ step });
      patch(() => ({ lastStep: step }));
    },

    update(arg) {
      patch((p) => (typeof arg === 'function' ? arg(p) : arg));
    },

    async setVideo(file, info) {
      const p = get().project;
      if (!p) return;
      await track(store.deleteBlobs(p.id, 'video'));
      await track(store.putBlobs(p.id, 'video', [{ key: 0, blob: file }]));
      set((s) => ({ blobs: { ...s.blobs, video: file } }));
      const name = p.name === 'Untitled project' && file.name ? file.name.replace(/\.[^.]+$/, '') : p.name;
      patch((cur) => ({
        name,
        video: { name: file.name ?? 'video', size: file.size, type: file.type },
        // frames from a previous clip are now stale until extracted again
        extractedWith: null,
        videoInfo: info,
        extraction: { ...cur.extraction, startSec: 0, endSec: null },
        videoExport: { ...cur.videoExport, ...sizeForPreset(cur.videoSizePreset, info, cur.videoExport) },
        // With a frames-per-sheet preset active, re-fit orientation + grid to this clip's aspect
        // (16:9 → portrait 2×4, 9:16 → 4×2). A hand-set custom grid is left alone.
        sheet: typeof cur.sheetPreset === 'number' ? fitSheetToAspect(cur.sheet, info.aspect, cur.sheetPreset) : cur.sheet,
      }));
    },

    async setSourceFrames(frames, extractedWith) {
      const p = get().project;
      if (!p) return;
      await track(store.deleteBlobs(p.id, 'source'));
      await track(store.putBlobs(p.id, 'source', frames.map((f) => ({ key: f.index, blob: f.blob }))));
      set((s) => ({ blobs: { ...s.blobs, source: new Map(frames.map((f) => [f.index, f.blob])) } }));
      patch(() => ({
        extractedWith: { ...extractedWith },
        sourceFrames: frames.map(({ index, timeSec, width, height }) => ({ index, timeSec, width, height })),
      }));
    },

    async addScanPages(pages) {
      const p = get().project;
      if (!p || !pages.length) return;
      const frames = pages.flatMap((pg) => pg.frames.map((f) => ({ f, pageId: pg.record.id })));
      await track(store.putBlobs(p.id, 'page', pages.map((pg) => ({ key: pg.record.id, blob: pg.image }))));
      await track(store.putBlobs(p.id, 'scan', frames.map(({ f }) => ({ key: f.index, blob: f.blob }))));
      set((s) => {
        const pagesMap = new Map(s.blobs.pages);
        for (const pg of pages) pagesMap.set(pg.record.id, pg.image);
        const scans = new Map(s.blobs.scans);
        for (const { f } of frames) scans.set(f.index, f.blob);
        return { blobs: { ...s.blobs, pages: pagesMap, scans } };
      });
      patch((cur) => {
        const replaced = new Set(frames.map(({ f }) => f.index));
        const scannedFrames = [
          ...cur.scannedFrames.filter((m) => !replaced.has(m.index)),
          ...frames.map(({ f, pageId }) => ({ index: f.index, sheetIndex: f.sheetIndex, slot: f.slot, width: f.width, height: f.height, pageId })),
        ].sort((a, b) => a.index - b.index);
        const scanPages = [...cur.scanPages, ...pages.map((pg) => pg.record)].map((pg) => ({
          ...pg,
          frameIndices: pg.frameIndices.filter((i) => scannedFrames.some((m) => m.index === i && m.pageId === pg.id)),
        }));
        return {
          scannedFrames,
          scanPages,
          timeline: mergeTimeline(cur, scannedFrames.map((m) => m.index)),
          videoExport: scanOnlyExportSize({ ...cur, scanPages }, scannedFrames),
        };
      });
    },

    async resolveScanPage(pageId, pagePatch, frames) {
      const p = get().project;
      if (!p) return;
      await track(store.putBlobs(p.id, 'scan', frames.map((f) => ({ key: f.index, blob: f.blob }))));
      set((s) => {
        const scans = new Map(s.blobs.scans);
        for (const f of frames) scans.set(f.index, f.blob);
        return { blobs: { ...s.blobs, scans } };
      });
      patch((cur) => {
        const replaced = new Set(frames.map((f) => f.index));
        const scannedFrames = [
          ...cur.scannedFrames.filter((m) => !replaced.has(m.index) && m.pageId !== pageId),
          ...frames.map((f) => ({ index: f.index, sheetIndex: f.sheetIndex, slot: f.slot, width: f.width, height: f.height, pageId })),
        ].sort((a, b) => a.index - b.index);
        const scanPages = cur.scanPages.map((pg) => ({
          ...(pg.id === pageId ? { ...pg, ...pagePatch, frameIndices: frames.map((f) => f.index) } : pg),
        })).map((pg) => ({
          ...pg,
          frameIndices: pg.frameIndices.filter((i) => scannedFrames.some((m) => m.index === i && m.pageId === pg.id)),
        }));
        return { scannedFrames, scanPages, timeline: mergeTimeline(cur, scannedFrames.map((m) => m.index)) };
      });
    },

    async removeScanPage(pageId) {
      const p = get().project;
      if (!p) return;
      const gone = p.scannedFrames.filter((m) => m.pageId === pageId).map((m) => m.index);
      await track(store.deleteBlobs(p.id, 'page', [pageId]));
      await track(store.deleteBlobs(p.id, 'scan', gone));
      set((s) => {
        const pages = new Map(s.blobs.pages);
        pages.delete(pageId);
        const scans = new Map(s.blobs.scans);
        for (const i of gone) scans.delete(i);
        return { blobs: { ...s.blobs, pages, scans } };
      });
      patch((cur) => {
        const scannedFrames = cur.scannedFrames.filter((m) => m.pageId !== pageId);
        const timeline = scannedFrames.length
          ? mergeTimeline(cur, scannedFrames.map((m) => m.index))
          : null;
        return { scanPages: cur.scanPages.filter((pg) => pg.id !== pageId), scannedFrames, timeline };
      });
    },

    resetTimeline() {
      patch((cur) => ({
        timeline: cur.scannedFrames.length
          ? { ...defaultTimeline(cur.scannedFrames.map((m) => m.index), samplingFps(cur)), fps: cur.timeline?.fps ?? 24 }
          : null,
      }));
    },
  };
});

function upsertSummary(list: ProjectSummary[], s: ProjectSummary): ProjectSummary[] {
  return [s, ...list.filter((x) => x.id !== s.id)].sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Flush pending saves when the tab is hidden, so a quick close doesn't lose the last edit. */
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && saveTimer) {
      const p = useProject.getState().project;
      if (p) void store.putProject(p);
    }
  });
}
