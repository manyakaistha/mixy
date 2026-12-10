import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import type { ExportProgress } from '../core/types';
import type { TaskOptions } from '../lib/notImplemented';
import { isAbort } from './services';

export interface TaskHandle {
  running: boolean;
  progress: ExportProgress | null;
  /** Runs `fn` with progress + abort wiring. Resolves to undefined when cancelled; rethrows other errors. */
  run<T>(fn: (opts: Required<Pick<TaskOptions, 'onProgress' | 'signal'>>) => Promise<T>): Promise<T | undefined>;
  cancel(): void;
}

/**
 * Background tasks keyed by name survive their step unmounting (an export keeps rendering while the
 * user browses other steps). Unkeyed tasks are cancelled when their component unmounts.
 */
interface TaskState {
  running: boolean;
  progress: ExportProgress | null;
  ctrl: AbortController | null;
}
const IDLE: TaskState = { running: false, progress: null, ctrl: null };
const registry = new Map<string, TaskState>();
const listeners = new Set<() => void>();
function setTask(key: string, next: TaskState) {
  registry.set(key, next);
  listeners.forEach((l) => l());
}
function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}
/** Keys of keyed tasks currently running, e.g. for a "working in background" hint in the shell. */
export function useRunningTasks(): string[] {
  const snapshot = useSyncExternalStore(subscribe, () => runningKeys());
  return snapshot ? snapshot.split('|') : [];
}
let lastKeys = '';
function runningKeys(): string {
  const k = [...registry].filter(([, t]) => t.running).map(([key]) => key).join('|');
  if (k !== lastKeys) lastKeys = k;
  return lastKeys;
}

let anon = 0;

/** Long-running, cancellable work with throttled progress for the UI. Pass `key` to let it outlive the step. */
export function useTask(key?: string): TaskHandle {
  const own = useRef<string>(key ?? `anon:${++anon}`);
  const k = key ?? own.current;
  const state = useSyncExternalStore(subscribe, () => registry.get(k) ?? IDLE);
  const last = useRef(0);

  useEffect(() => {
    if (key) return;
    return () => {
      registry.get(k)?.ctrl?.abort();
      registry.delete(k);
    };
  }, [k, key]);

  const run = useCallback(
    async <T,>(fn: (o: Required<Pick<TaskOptions, 'onProgress' | 'signal'>>) => Promise<T>) => {
      registry.get(k)?.ctrl?.abort();
      const c = new AbortController();
      setTask(k, { running: true, progress: { phase: 'Starting', done: 0, total: 0 }, ctrl: c });
      try {
        const result = await fn({
          signal: c.signal,
          onProgress: (p) => {
            const now = performance.now();
            if (p.done >= p.total || now - last.current > 50) {
              last.current = now;
              if (!c.signal.aborted && registry.get(k)?.ctrl === c) setTask(k, { running: true, progress: p, ctrl: c });
            }
          },
        });
        // A module may resolve with partial results after an abort: treat that as cancelled too.
        return c.signal.aborted ? undefined : result;
      } catch (e) {
        if (isAbort(e) || c.signal.aborted) return undefined;
        throw e;
      } finally {
        if (registry.get(k)?.ctrl === c) setTask(k, IDLE);
      }
    },
    [k],
  );

  const cancel = useCallback(() => {
    registry.get(k)?.ctrl?.abort();
  }, [k]);

  return { running: state.running, progress: state.progress, run, cancel };
}

export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/[\s_]+/g, '-')
      .slice(0, 48) || 'mixy'
  );
}
