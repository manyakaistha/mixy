import { AlertTriangle, ArrowRight, Film, Images, Sparkles } from 'lucide-react';
import { useMemo, useState } from 'react';
import { DEFAULT_SAMPLING_FPS } from '../../core/defaults';
import type { SourceFrame } from '../../core/types';
import { COPY, STEP_COPY } from '../copy';
import { errorMessage, video } from '../services';
import { StepFrame, Summary } from '../shell/StepFrame';
import { useTask } from '../useTask';
import { projectAspect, projectPlan, sameExtraction, toast, useProject } from '../../lib/store';
import { Button, Callout, EmptyState, Field, FrameThumb, Group, NumberField, Progress, SegmentedControl, Stat } from '../../ui';

export function FramesStep() {
  const project = useProject((s) => s.project)!;
  const blobs = useProject((s) => s.blobs);
  const update = useProject((s) => s.update);
  const setStep = useProject((s) => s.setStep);
  const task = useTask();
  const [streamed, setStreamed] = useState<SourceFrame[] | null>(null);

  const info = project.videoInfo;
  const ex = project.extraction;
  const aspect = projectAspect(project);

  const planned = useMemo(() => {
    if (!info) return 0;
    try {
      return video.plannedFrameTimes(info, ex).length;
    } catch {
      return null;
    }
  }, [info, ex]);

  if (!info) {
    return (
      <StepFrame
        index={1}
        title={STEP_COPY.frames.title}
        lede={STEP_COPY.frames.lede}
        canvas={
          <EmptyState
            icon={<Film size={22} strokeWidth={1.5} />}
            title={COPY.frames.emptyTitle}
            body={COPY.frames.emptyBody}
            action={<Button variant="primary" onClick={() => setStep('footage')}>{COPY.frames.emptyAction}</Button>}
          />
        }
      />
    );
  }

  const setEx = (patch: Partial<typeof ex>) => update((p) => ({ extraction: { ...p.extraction, ...patch } }));
  const stale = project.sourceFrames.length > 0 && !sameExtraction(project.extractedWith, ex);
  const span = (ex.endSec ?? info.durationSec) - ex.startSec;
  const sheetsForPlanned = planned ? projectPlan(project, Math.max(1, planned)).plan?.sheetCount ?? null : null;

  const extract = async () => {
    if (!blobs.video) {
      toast(COPY.footage.missingBlob, 'error');
      return;
    }
    const settings = { ...ex };
    const acc: SourceFrame[] = [];
    setStreamed([]);
    try {
      const frames = await task.run((opts) =>
        video.extractFrames(blobs.video!, settings, {
          ...opts,
          onFrame: (f) => {
            acc.push(f);
            setStreamed([...acc]);
          },
        }),
      );
      if (!frames) {
        toast(COPY.frames.cancelled);
        return;
      }
      await useProject.getState().setSourceFrames(frames, settings);
      update({ pdfExportedAt: null });
      toast(COPY.frames.done(frames.length), 'success');
    } catch (e) {
      toast(COPY.frames.failed(errorMessage(e)), 'error');
    } finally {
      setStreamed(null);
    }
  };

  const shown: { index: number; blob: Blob | null; fresh?: boolean }[] = streamed
    ? streamed.map((f) => ({ index: f.index, blob: f.blob, fresh: true }))
    : project.sourceFrames.map((f) => ({ index: f.index, blob: blobs.source.get(f.index) ?? null }));

  return (
    <StepFrame
      index={1}
      title={STEP_COPY.frames.title}
      lede={STEP_COPY.frames.lede}
      canvas={
        <>
          {stale && !task.running && (
            <Callout tone="warning" icon={<AlertTriangle size={16} />}>
              {COPY.frames.stale}
            </Callout>
          )}
          {shown.length ? (
            <div className="frame-grid" data-testid="frame-grid" style={{ ['--thumb-min' as string]: aspect >= 1 ? '148px' : '96px' }}>
              {shown.map((f) => (
                <FrameThumb key={f.index} index={f.index} blob={f.blob} aspect={aspect} fresh={f.fresh} />
              ))}
              {task.running && planned
                ? Array.from({ length: Math.max(0, Math.min(planned - shown.length, 12)) }, (_, i) => (
                    <FrameThumb key={`ph${i}`} index={shown.length + i} aspect={aspect} missing />
                  ))
                : null}
            </div>
          ) : (
            <EmptyState
              icon={<Images size={22} strokeWidth={1.5} />}
              title={COPY.frames.gridEmptyTitle}
              body={COPY.frames.gridEmptyBody}
            />
          )}
        </>
      }
      inspector={
        <>
          <Group title="Sampling">
            <SegmentedControl
              label="Sampling mode"
              value={ex.mode}
              onChange={(mode) => setEx({ mode })}
              options={[
                { value: 'fps', label: 'Frame rate' },
                { value: 'count', label: 'Frame count' },
              ]}
            />
            {ex.mode === 'fps' ? (
              <Field
                label="Frames per second"
                hint={ex.fps === DEFAULT_SAMPLING_FPS ? COPY.frames.onTwos : `${DEFAULT_SAMPLING_FPS} fps = on twos. ${ex.fps > 12 ? 'Higher rates mean more drawing.' : 'Lower rates feel choppier and more hand-made.'}`}
              >
                <div className="fps-row">
                  <NumberField ariaLabel="Frames per second" unit="fps" min={1} max={60} step={1} value={ex.fps} onChange={(fps) => setEx({ fps })} testId="fps-input" />
                  <div className="chips" role="group" aria-label="Common rates">
                    {[6, 8, 12, 24].map((v) => (
                      <button key={v} type="button" className={v === ex.fps ? 'chip is-on' : 'chip'} aria-pressed={v === ex.fps} onClick={() => setEx({ fps: v })}>
                        {v}
                      </button>
                    ))}
                  </div>
                </div>
              </Field>
            ) : (
              <Field label="Total frames" hint="Spread evenly across the trimmed range.">
                <NumberField ariaLabel="Total frames" unit="fr" min={1} max={2000} step={1} value={ex.count} onChange={(count) => setEx({ count })} />
              </Field>
            )}
          </Group>
          <Group title="Quality">
            <Field label="Max frame size" hint="Longest edge in pixels. 1600 px prints sharp at about 300 dpi.">
              <NumberField ariaLabel="Max frame size" unit="px" min={320} max={4096} step={100} value={ex.maxDimension} onChange={(maxDimension) => setEx({ maxDimension })} />
            </Field>
          </Group>
          <Group title="Range">
            <p className="kv">
              <span>Trim</span>
              <span className="mono">
                {ex.startSec.toFixed(2)}s → {(ex.endSec ?? info.durationSec).toFixed(2)}s
              </span>
            </p>
            <Button size="sm" variant="secondary" className="self-start" onClick={() => setStep('footage')}>
              Edit trim
            </Button>
          </Group>
        </>
      }
      footer={
        <>
          <Summary>
            <Stat label="Frames" value={planned ?? '—'} testId="planned-frames" />
            <Stat label="Sheets" value={sheetsForPlanned ?? '—'} />
            <Stat label="Span" value={span.toFixed(1)} unit="s" />
          </Summary>
          {task.running && task.progress && (
            <Progress done={task.progress.done} total={task.progress.total} phase={task.progress.phase} onCancel={task.cancel} label="Extracting frames" />
          )}
          {!task.running && project.sourceFrames.length > 0 && !stale ? (
            <div className="cta-stack">
              <Button variant="primary" size="lg" block iconRight={<ArrowRight />} onClick={() => setStep('sheets')}>
                {COPY.frames.next}
              </Button>
              <Button variant="ghost" size="sm" block onClick={extract} disabled={!planned}>
                {COPY.frames.reextract}
              </Button>
            </div>
          ) : (
            <Button
              variant="primary"
              size="lg"
              block
              icon={<Sparkles />}
              loading={task.running}
              disabled={!planned}
              onClick={extract}
              data-testid="extract"
            >
              {stale ? COPY.frames.reextract : COPY.frames.extract}
            </Button>
          )}
        </>
      }
    />
  );
}
