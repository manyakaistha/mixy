/**
 * Frame-file export: one image per drawing (or per output frame with `expandHolds`), named
 * `${prefix}0001.png`… in timeline order, plus a `timeline.json` sidecar so the sequence (fps, holds,
 * order, playback) can be rebuilt in an editor. Written straight into a user-picked folder
 * (File System Access API) or packed into a .zip (fflate, stored — images are already compressed).
 */
import { zipSync, type Zippable } from 'fflate';
import type { FrameFileFormat, FramesExportSettings, Timeline } from '../../core/types';
import type { TaskOptions } from '../notImplemented';
import { throwIfAborted } from './bitmaps';
import type { ExportInput, FramesDestination } from './index';
import { activeItems, expandTimeline, normalizeHold, normalizeLoops } from './timeline';

export const TIMELINE_JSON = 'timeline.json';

export function frameFileExtension(format: FrameFileFormat): string {
  return format === 'jpeg' ? 'jpg' : format;
}

/** `${prefix}${n:4}.${ext}`, 1-based. Path separators in the prefix are replaced so files stay in one folder. */
export function frameFileName(prefix: string, n: number, format: FrameFileFormat): string {
  const safe = prefix.replace(/[\\/:*?"<>|]/g, '_');
  return `${safe}${n.toString().padStart(4, '0')}.${frameFileExtension(format)}`;
}

export interface FrameFileEntry {
  /** File name inside the folder / zip. */
  file: string;
  frameIndex: number;
  /** Output frames this file is shown for (always 1 when holds are expanded). */
  hold: number;
}

export interface TimelineManifest {
  generator: 'mixy';
  version: 1;
  fps: number;
  /** Playback mode of the timeline. With expandedHolds = true it is already baked into `frames`. */
  playback: Timeline['playback'];
  loops: number;
  expandedHolds: boolean;
  /** Total output frames when played back as described (holds + playback). */
  outputFrameCount: number;
  durationSec: number;
  format: FrameFileFormat;
  /** Files in playback order. */
  frames: FrameFileEntry[];
}

/** Plan which files to write (pure; exported for tests and the UI's "N files" label). */
export function planFrameFiles(timeline: Timeline, settings: FramesExportSettings): TimelineManifest {
  const expanded = expandTimeline(timeline);
  const fps = timeline.fps;
  const frames: FrameFileEntry[] = settings.expandHolds
    ? expanded.map((frameIndex, i) => ({ file: frameFileName(settings.prefix, i + 1, settings.format), frameIndex, hold: 1 }))
    : activeItems(timeline).map((it, i) => ({
        file: frameFileName(settings.prefix, i + 1, settings.format),
        frameIndex: it.frameIndex,
        hold: normalizeHold(it.hold),
      }));
  return {
    generator: 'mixy',
    version: 1,
    fps,
    playback: settings.expandHolds ? 'once' : timeline.playback,
    loops: settings.expandHolds ? 1 : normalizeLoops(timeline.loops),
    expandedHolds: settings.expandHolds,
    outputFrameCount: expanded.length,
    durationSec: fps > 0 ? expanded.length / fps : 0,
    format: settings.format,
    frames,
  };
}

const MIME: Record<FrameFileFormat, string> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };

async function encodeImage(blob: Blob, settings: FramesExportSettings): Promise<Blob> {
  const bmp = await createImageBitmap(blob);
  try {
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = c.getContext('2d', { alpha: settings.format !== 'jpeg' });
    if (!ctx) throw new Error('2D canvas unavailable');
    if (settings.format === 'jpeg') {
      ctx.fillStyle = '#ffffff'; // JPEG has no alpha: flatten onto paper white, not black.
      ctx.fillRect(0, 0, bmp.width, bmp.height);
    }
    ctx.drawImage(bmp, 0, 0);
    const type = MIME[settings.format];
    const out = await c.convertToBlob(settings.format === 'png' ? { type } : { type, quality: settings.quality });
    if (out.type !== type) throw new Error(`This browser cannot encode ${settings.format.toUpperCase()} images.`);
    return out;
  } finally {
    bmp.close();
  }
}

export async function writeFrames(
  input: ExportInput,
  settings: FramesExportSettings,
  dest: FramesDestination,
  opts: TaskOptions = {},
): Promise<{ count: number; zip?: Blob }> {
  const { signal, onProgress } = opts;
  const manifest = planFrameFiles(input.timeline, settings);
  const total = manifest.frames.length;
  onProgress?.({ phase: 'Preparing', done: 0, total });
  throwIfAborted(signal);
  const missing = [...new Set(manifest.frames.map((f) => f.frameIndex).filter((i) => !input.frames.has(i)))];
  if (missing.length) throw new Error(`Missing scanned frame(s): ${missing.slice(0, 10).join(', ')}${missing.length > 10 ? '…' : ''}`);

  // Each drawing is encoded once, even if expanded holds / ping-pong reference it many times.
  const encoded = new Map<number, Promise<Blob>>();
  const encodeOnce = (idx: number) => {
    let p = encoded.get(idx);
    if (!p) encoded.set(idx, (p = encodeImage(input.frames.get(idx)!, settings)));
    return p;
  };

  const zipFiles: Zippable = {};
  const zipBytes = new Map<number, Uint8Array>();
  const dir = dest.kind === 'directory' ? dest.handle : null;
  const writeFile = async (name: string, data: Blob) => {
    const fh = await dir!.getFileHandle(name, { create: true });
    const w = await fh.createWritable();
    try {
      await w.write(data);
    } finally {
      await w.close();
    }
  };

  for (let i = 0; i < total; i++) {
    throwIfAborted(signal);
    const entry = manifest.frames[i];
    const blob = await encodeOnce(entry.frameIndex);
    if (dir) await writeFile(entry.file, blob);
    else {
      // Duplicates (expanded holds / ping-pong) share one byte buffer.
      let bytes = zipBytes.get(entry.frameIndex);
      if (!bytes) zipBytes.set(entry.frameIndex, (bytes = new Uint8Array(await blob.arrayBuffer())));
      zipFiles[entry.file] = [bytes, { level: 0 }];
    }
    onProgress?.({ phase: 'Encoding', done: i + 1, total });
  }

  throwIfAborted(signal);
  onProgress?.({ phase: 'Finalizing', done: total, total });
  const json = JSON.stringify(manifest, null, 2);
  if (dir) {
    await writeFile(TIMELINE_JSON, new Blob([json], { type: 'application/json' }));
    return { count: total };
  }
  zipFiles[TIMELINE_JSON] = [new TextEncoder().encode(json), { level: 6 }];
  const bytes = zipSync(zipFiles);
  return { count: total, zip: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/zip' }) };
}
