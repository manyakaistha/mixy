import { ArrowRight, Layers, Pause, Play, Repeat, RotateCcw, SkipBack, Clapperboard } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { Timeline, TimelineItem } from '../../core/types';
import { COPY, STEP_COPY } from '../copy';
import { fitRect } from '../imageUtils';
import { exporter } from '../services';
import { StepFrame, Summary } from '../shell/StepFrame';
import { formatTimecode, projectAspect, toast, useProject } from '../../lib/store';
import {
  Button,
  EmptyState,
  Field,
  Group,
  IconButton,
  NumberField,
  SegmentedControl,
  Stat,
  Toggle,
  cx,
  objectUrl,
} from '../../ui';

/** Decode blobs to ImageBitmaps once per blob; shared by the player and export previews. */
export function useBitmaps(blobs: Map<number, Blob>, enabled = true): Map<number, ImageBitmap> {
  const [bitmaps, setBitmaps] = useState<Map<number, ImageBitmap>>(new Map());
  const cache = useRef(new WeakMap<Blob, ImageBitmap>());
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    (async () => {
      const next = new Map<number, ImageBitmap>();
      for (const [k, b] of blobs) {
        let bmp = cache.current.get(b);
        if (!bmp) {
          try {
            bmp = await createImageBitmap(b);
            cache.current.set(b, bmp);
          } catch {
            continue;
          }
        }
        next.set(k, bmp);
        if (!alive) return;
      }
      if (alive) setBitmaps(next);
    })();
    return () => {
      alive = false;
    };
  }, [blobs, enabled]);
  return bitmaps;
}

const HOLDS = [1, 2, 3];

export function TimelineStep() {
  const project = useProject((s) => s.project)!;
  const blobs = useProject((s) => s.blobs);
  const update = useProject((s) => s.update);
  const setStep = useProject((s) => s.setStep);
  const timeline = project.timeline;

  if (!timeline || !project.scannedFrames.length) {
    return (
      <StepFrame
        index={4}
        title={STEP_COPY.timeline.title}
        lede={STEP_COPY.timeline.lede}
        canvas={
          <EmptyState
            icon={<Clapperboard size={22} strokeWidth={1.5} />}
            title={COPY.timeline.emptyTitle}
            body={COPY.timeline.emptyBody}
            action={<Button variant="primary" onClick={() => setStep('scan')}>{COPY.timeline.emptyAction}</Button>}
          />
        }
      />
    );
  }

  return <TimelineEditor timeline={timeline} blobs={blobs.scans} sources={blobs.source} update={update} />;
}

function TimelineEditor({
  timeline,
  blobs,
  sources,
  update,
}: {
  timeline: Timeline;
  blobs: Map<number, Blob>;
  sources: Map<number, Blob>;
  update: ReturnType<typeof useProject.getState>['update'];
}) {
  const project = useProject((s) => s.project)!;
  const setStep = useProject((s) => s.setStep);
  const ve = project.videoExport;
  const bitmaps = useBitmaps(blobs);
  const srcBitmaps = useBitmaps(sources, ve.overlaySource.enabled);
  const aspect = projectAspect(project);

  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [anchor, setAnchor] = useState<number | null>(null);
  const [focusPos, setFocusPos] = useState(0);
  const [pos, setPos] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(true);
  const [onion, setOnion] = useState(false);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);

  // Preview plays the edit itself (no export loops/ping-pong), so the playhead maps 1:1 to the filmstrip.
  const seq = useMemo(() => {
    try {
      return exporter.expandTimeline({ ...timeline, playback: 'once', loops: 1 });
    } catch {
      return [];
    }
  }, [timeline]);
  const exportLen = useMemo(() => {
    try {
      return exporter.expandTimeline(timeline).length;
    } catch {
      return 0;
    }
  }, [timeline]);

  /** Output-frame position where each item starts (disabled items occupy no time). */
  const starts = useMemo(() => {
    let t = 0;
    return timeline.items.map((it) => {
      const s = t;
      if (it.enabled) t += Math.max(1, it.hold);
      return s;
    });
  }, [timeline.items]);
  const currentItem = useMemo(() => {
    let found = -1;
    timeline.items.forEach((it, i) => {
      if (it.enabled && starts[i] <= pos) found = i;
    });
    return found;
  }, [timeline.items, starts, pos]);

  useEffect(() => {
    if (pos >= seq.length) setPos(Math.max(0, seq.length - 1));
  }, [seq.length, pos]);

  // playback loop
  useEffect(() => {
    if (!playing || !seq.length) return;
    let raf = 0;
    let t0 = performance.now();
    let p0 = pos;
    const tick = (now: number) => {
      const f = p0 + Math.floor(((now - t0) / 1000) * timeline.fps);
      if (f >= seq.length) {
        if (loop) {
          t0 = now;
          p0 = 0;
          setPos(0);
        } else {
          setPos(seq.length - 1);
          setPlaying(false);
          return;
        }
      } else setPos(f);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, seq.length, timeline.fps, loop]);

  // render
  const canvas = useRef<HTMLCanvasElement>(null);
  const previewW = Math.min(960, ve.width);
  const previewH = Math.round(previewW * (ve.height / ve.width));
  useEffect(() => {
    const c = canvas.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    const frameIndex = seq[Math.min(pos, seq.length - 1)];
    const bmp = frameIndex != null ? bitmaps.get(frameIndex) : undefined;
    const settings = { width: c.width, height: c.height, fit: ve.fit, background: ve.background, overlaySource: ve.overlaySource };
    if (!bmp) {
      ctx.fillStyle = ve.background;
      ctx.fillRect(0, 0, c.width, c.height);
      return;
    }
    try {
      exporter.composeFrame(ctx, bmp, ve.overlaySource.enabled ? srcBitmaps.get(frameIndex) ?? null : null, settings);
    } catch {
      ctx.fillStyle = ve.background;
      ctx.fillRect(0, 0, c.width, c.height);
      const r = fitRect(bmp.width, bmp.height, c.width, c.height, ve.fit);
      ctx.drawImage(bmp, r.x, r.y, r.width, r.height);
    }
    if (onion) {
      let k = Math.min(pos, seq.length - 1);
      while (k > 0 && seq[k] === frameIndex) k--;
      const prev = seq[k] !== frameIndex ? bitmaps.get(seq[k]) : undefined;
      if (prev) {
        const r = fitRect(prev.width, prev.height, c.width, c.height, ve.fit);
        ctx.save();
        ctx.globalAlpha = 0.3;
        ctx.globalCompositeOperation = 'multiply';
        ctx.drawImage(prev, r.x, r.y, r.width, r.height);
        ctx.restore();
      }
    }
  }, [pos, seq, bitmaps, srcBitmaps, onion, ve, previewW, previewH]);

  // ── editing ──
  const setItems = useCallback(
    (fn: (items: TimelineItem[]) => TimelineItem[]) =>
      update((p) => (p.timeline ? { timeline: { ...p.timeline, items: fn(p.timeline.items) } } : {})),
    [update],
  );
  const setTl = (patch: Partial<Timeline>) => update((p) => (p.timeline ? { timeline: { ...p.timeline, ...patch } } : {}));
  const sel = (fi: number) => selected.has(fi);
  const selectedItems = timeline.items.filter((it) => sel(it.frameIndex));
  const commonHold = selectedItems.length && selectedItems.every((it) => it.hold === selectedItems[0].hold) ? selectedItems[0].hold : null;
  const allEnabled = selectedItems.every((it) => it.enabled);

  const setHold = (hold: number) => setItems((items) => items.map((it) => (sel(it.frameIndex) ? { ...it, hold: Math.max(1, Math.min(48, Math.round(hold))) } : it)));
  const setEnabled = (enabled: boolean) => setItems((items) => items.map((it) => (sel(it.frameIndex) ? { ...it, enabled } : it)));

  const choose = (i: number, e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) => {
    const fi = timeline.items[i].frameIndex;
    if (e.shiftKey && anchor != null) {
      const a = timeline.items.findIndex((it) => it.frameIndex === anchor);
      const [lo, hi] = a < i ? [a, i] : [i, a];
      setSelected(new Set(timeline.items.slice(lo, hi + 1).map((it) => it.frameIndex)));
    } else if (e.metaKey || e.ctrlKey) {
      const next = new Set(selected);
      if (next.has(fi)) next.delete(fi);
      else next.add(fi);
      setSelected(next);
      setAnchor(fi);
    } else {
      setSelected(new Set([fi]));
      setAnchor(fi);
    }
    setFocusPos(i);
    if (timeline.items[i].enabled) {
      setPlaying(false);
      setPos(starts[i]);
    }
  };

  const move = (from: number[], to: number) => {
    setItems((items) => {
      const moving = from.map((i) => items[i]);
      const rest = items.filter((_, i) => !from.includes(i));
      const before = from.filter((i) => i < to).length;
      const at = Math.max(0, Math.min(rest.length, to - before));
      rest.splice(at, 0, ...moving);
      return rest;
    });
  };

  const strip = useRef<HTMLDivElement>(null);
  const focusTile = (i: number) => {
    setFocusPos(i);
    requestAnimationFrame(() => strip.current?.querySelector<HTMLElement>(`[data-pos="${i}"]`)?.focus());
  };
  const onStripKey = (e: KeyboardEvent) => {
    const n = timeline.items.length;
    const i = focusPos;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const d = e.key === 'ArrowRight' ? 1 : -1;
      const j = Math.max(0, Math.min(n - 1, i + d));
      if (e.altKey) {
        const idxs = timeline.items.map((it, k) => (sel(it.frameIndex) ? k : -1)).filter((k) => k >= 0);
        const group = idxs.length && sel(timeline.items[i].frameIndex) ? idxs : [i];
        const target = d > 0 ? Math.min(n, group[group.length - 1] + 2) : Math.max(0, group[0] - 1);
        move(group, target);
        focusTile(Math.max(0, Math.min(n - 1, i + d)));
        return;
      }
      choose(j, { shiftKey: e.shiftKey, metaKey: false, ctrlKey: false });
      focusTile(j);
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      const j = e.key === 'Home' ? 0 : n - 1;
      choose(j, { shiftKey: e.shiftKey, metaKey: false, ctrlKey: false });
      focusTile(j);
    } else if (/^[1-9]$/.test(e.key) && selected.size) {
      setHold(Number(e.key));
    } else if (e.key === ' ' && selected.size) {
      e.preventDefault();
      setEnabled(!allEnabled);
    } else if (e.key === 'a' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      setSelected(new Set(timeline.items.map((it) => it.frameIndex)));
    } else if (e.key === 'Escape') {
      setSelected(new Set());
    }
  };

  const dur = seq.length / timeline.fps;
  const enabledCount = timeline.items.filter((it) => it.enabled).length;

  return (
    <StepFrame
      index={4}
      title={STEP_COPY.timeline.title}
      lede={STEP_COPY.timeline.lede}
      canvas={
        <>
          <div className="player">
            <div className="player__screen" style={{ aspectRatio: `${ve.width} / ${ve.height}` }}>
              <canvas ref={canvas} width={previewW} height={previewH} data-testid="player-canvas" aria-label="Timeline preview" role="img" />
              {onion && <span className="player__badge mono">ONION 30%</span>}
            </div>
            <div className="player__bar">
              <IconButton label="Back to start" size="sm" onClick={() => setPos(0)}>
                <SkipBack size={16} />
              </IconButton>
              <IconButton label={playing ? 'Pause' : 'Play'} variant="secondary" onClick={() => setPlaying((p) => !p)} data-testid="play" className="player__play">
                {playing ? <Pause size={16} /> : <Play size={16} />}
              </IconButton>
              <span className="player__tc mono" aria-live="off">
                {formatTimecode(pos / timeline.fps, timeline.fps)}
                <span className="player__tc-total"> / {formatTimecode(dur, timeline.fps)}</span>
              </span>
              <Scrubber pos={pos} length={seq.length} starts={starts.filter((_, i) => timeline.items[i].enabled)} onSeek={(p) => { setPlaying(false); setPos(p); }} fps={timeline.fps} />
              <IconButton label={COPY.timeline.loop} size="sm" pressed={loop} onClick={() => setLoop((l) => !l)}>
                <Repeat size={16} />
              </IconButton>
              <IconButton label={COPY.timeline.onion} size="sm" pressed={onion} onClick={() => setOnion((o) => !o)} data-testid="onion">
                <Layers size={16} />
              </IconButton>
            </div>
          </div>

          <div className="filmstrip-wrap">
            <div className="filmstrip-head">
              <p className="eyebrow">Filmstrip · {timeline.items.length} drawings</p>
              <p className="filmstrip-hint">{COPY.timeline.selectHint}</p>
            </div>
            <div
              ref={strip}
              className="filmstrip"
              role="listbox"
              aria-label="Filmstrip"
              aria-multiselectable="true"
              onKeyDown={onStripKey}
              data-testid="filmstrip"
            >
              {timeline.items.map((it, i) => (
                <div
                  key={it.frameIndex}
                  role="option"
                  aria-selected={sel(it.frameIndex)}
                  aria-label={`Drawing ${it.frameIndex + 1}, hold ${it.hold}${it.enabled ? '' : ', skipped'}`}
                  tabIndex={i === focusPos ? 0 : -1}
                  data-pos={i}
                  data-frame={it.frameIndex}
                  className={cx(
                    'film',
                    sel(it.frameIndex) && 'is-selected',
                    !it.enabled && 'is-disabled',
                    i === currentItem && 'is-current',
                    dragFrom === i && 'is-dragging',
                    dropAt === i && 'drop-before',
                    dropAt === i + 1 && i === timeline.items.length - 1 && 'drop-after',
                  )}
                  style={{ ['--hold' as string]: Math.min(it.hold, 6), ['--ar' as string]: aspect }}
                  draggable
                  onClick={(e) => choose(i, e)}
                  onFocus={() => setFocusPos(i)}
                  onDragStart={(e) => {
                    setDragFrom(i);
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', String(i));
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                    setDropAt(e.clientX > r.left + r.width / 2 ? i + 1 : i);
                  }}
                  onDragEnd={() => {
                    setDragFrom(null);
                    setDropAt(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (dragFrom != null && dropAt != null) {
                      const fromFi = timeline.items[dragFrom].frameIndex;
                      const group = sel(fromFi)
                        ? timeline.items.map((x, k) => (sel(x.frameIndex) ? k : -1)).filter((k) => k >= 0)
                        : [dragFrom];
                      move(group, dropAt);
                    }
                    setDragFrom(null);
                    setDropAt(null);
                  }}
                >
                  <div className="film__img">
                    {blobs.get(it.frameIndex) && <img src={objectUrl(blobs.get(it.frameIndex)!)} alt="" draggable={false} />}
                  </div>
                  <div className="film__cap">
                    <span className="mono">{String(it.frameIndex + 1).padStart(4, '0')}</span>
                    <span className="film__hold mono">×{it.hold}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      }
      inspector={
        <>
          <Group
            title={selected.size ? `Selection · ${selected.size}` : 'Selection'}
            action={
              selected.size ? (
                <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
                  Clear
                </Button>
              ) : (
                <Button size="sm" variant="ghost" onClick={() => setSelected(new Set(timeline.items.map((it) => it.frameIndex)))}>
                  Select all
                </Button>
              )
            }
          >
            {selected.size ? (
              <>
                <Field label="Hold" aside="output frames per drawing">
                  <div className="hold-row">
                    <SegmentedControl
                      label="Hold"
                      value={commonHold != null && HOLDS.includes(commonHold) ? String(commonHold) : 'custom'}
                      onChange={(v) => v !== 'custom' && setHold(Number(v))}
                      options={[...HOLDS.map((h) => ({ value: String(h), label: `×${h}` })), { value: 'custom', label: 'Custom' }]}
                    />
                    <NumberField ariaLabel="Custom hold" size="sm" unit="×" min={1} max={48} value={commonHold ?? 2} onChange={setHold} testId="hold-input" />
                  </div>
                </Field>
                <Toggle label="Include in film" checked={allEnabled} onChange={setEnabled} testId="enabled-toggle" />
              </>
            ) : (
              <p className="field__hint">Select drawings in the filmstrip to change their hold or skip them. Keys 1–9 set the hold.</p>
            )}
          </Group>
          <Group title="Playback">
            <Field label="Output frame rate">
              <div className="fps-row">
                <NumberField ariaLabel="Output frame rate" unit="fps" min={1} max={60} value={timeline.fps} onChange={(fps) => setTl({ fps })} />
                <div className="chips" role="group" aria-label="Common rates">
                  {[12, 24, 25, 30].map((v) => (
                    <button key={v} type="button" className={v === timeline.fps ? 'chip is-on' : 'chip'} aria-pressed={v === timeline.fps} onClick={() => setTl({ fps: v })}>
                      {v}
                    </button>
                  ))}
                </div>
              </div>
            </Field>
            <Field label="When exporting" hint={timeline.playback === 'pingpong' ? 'Plays forward, then back, without repeating the end drawings.' : undefined}>
              <SegmentedControl
                label="Export playback"
                size="sm"
                value={timeline.playback}
                onChange={(playback) => setTl({ playback })}
                options={[
                  { value: 'once', label: 'Once' },
                  { value: 'loop', label: 'Loop' },
                  { value: 'pingpong', label: 'Ping-pong' },
                ]}
              />
            </Field>
            {timeline.playback === 'loop' && (
              <Field label="Repeats">
                <NumberField ariaLabel="Repeats" unit="×" min={1} max={50} value={timeline.loops} onChange={(loops) => setTl({ loops })} />
              </Field>
            )}
          </Group>
          <Group title="Reset">
            <Button
              variant="secondary"
              icon={<RotateCcw />}
              onClick={() => {
                useProject.getState().resetTimeline();
                setSelected(new Set());
                toast(COPY.timeline.resetDone);
              }}
            >
              {COPY.timeline.reset}
            </Button>
            <p className="field__hint">Back to frame order, every drawing included, default hold.</p>
          </Group>
        </>
      }
      footer={
        <>
          <Summary>
            <Stat label="Drawings" value={enabledCount} />
            <Stat label="Frames" value={exportLen} testId="stat-output-frames" />
            <Stat label="Duration" value={formatTimecode(exportLen / timeline.fps, timeline.fps)} />
          </Summary>
          <Button variant="primary" size="lg" block iconRight={<ArrowRight />} onClick={() => setStep('export')}>
            {COPY.timeline.next}
          </Button>
        </>
      }
    />
  );
}

function Scrubber({ pos, length, starts, onSeek, fps }: { pos: number; length: number; starts: number[]; onSeek: (p: number) => void; fps: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState(false);
  const at = (e: PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return Math.max(0, Math.min(length - 1, Math.floor(((e.clientX - r.left) / r.width) * length)));
  };
  const pct = (p: number) => `${length ? (p / length) * 100 : 0}%`;
  return (
    <div
      ref={ref}
      className={cx('scrub', drag && 'is-drag')}
      role="slider"
      tabIndex={0}
      aria-label="Playhead"
      aria-valuemin={0}
      aria-valuemax={Math.max(0, length - 1)}
      aria-valuenow={pos}
      aria-valuetext={`Frame ${pos + 1} of ${length}, ${formatTimecode(pos / fps, fps)}`}
      data-testid="scrubber"
      onPointerDown={(e) => {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        setDrag(true);
        onSeek(at(e));
      }}
      onPointerMove={(e) => drag && onSeek(at(e))}
      onPointerUp={() => setDrag(false)}
      onKeyDown={(e) => {
        const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (d) {
          e.preventDefault();
          onSeek(Math.max(0, Math.min(length - 1, pos + d * (e.shiftKey ? fps : 1))));
        } else if (e.key === 'Home') onSeek(0);
        else if (e.key === 'End') onSeek(length - 1);
      }}
    >
      <div className="scrub__track">
        {starts.map((s, i) => (
          <span key={i} className="scrub__tick" style={{ left: pct(s) }} />
        ))}
        <span className="scrub__fill" style={{ width: pct(pos + 1) }} />
      </div>
      <span className="scrub__head" style={{ left: `calc(${pct(pos)} + ${length ? 50 / length : 0}%)` }} />
    </div>
  );
}
