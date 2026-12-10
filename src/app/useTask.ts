import { useCallback, useEffect, useRef, useState } from 'react';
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

/** Long-running, cancellable work with throttled progress for the UI. */
export function useTask(): TaskHandle {
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const ctrl = useRef<AbortController | null>(null);
  const last = useRef(0);

  useEffect(() => () => ctrl.current?.abort(), []);

  const run = useCallback(async <T,>(fn: (o: Required<Pick<TaskOptions, 'onProgress' | 'signal'>>) => Promise<T>) => {
    ctrl.current?.abort();
    const c = new AbortController();
    ctrl.current = c;
    setRunning(true);
    setProgress({ phase: 'Starting', done: 0, total: 0 });
    try {
      const result = await fn({
        signal: c.signal,
        onProgress: (p) => {
          const now = performance.now();
          if (p.done >= p.total || now - last.current > 50) {
            last.current = now;
            if (!c.signal.aborted) setProgress(p);
          }
        },
      });
      // A module may resolve with partial results after an abort: treat that as cancelled too.
      return c.signal.aborted ? undefined : result;
    } catch (e) {
      if (isAbort(e) || c.signal.aborted) return undefined;
      throw e;
    } finally {
      if (ctrl.current === c) {
        ctrl.current = null;
        setRunning(false);
        setProgress(null);
      }
    }
  }, []);

  const cancel = useCallback(() => {
    ctrl.current?.abort();
  }, []);

  return { running, progress, run, cancel };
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
