import { ArrowRight, Film, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { COPY, STEP_COPY } from '../copy';
import { errorMessage, video } from '../services';
import { StepFrame, Summary } from '../shell/StepFrame';
import { formatBytes, projectPlan, toast, useProject } from '../../lib/store';
import { Button, Callout, Card, Dropzone, Group, NumberField, Stat, useObjectUrl } from '../../ui';

const VIDEO_ACCEPT = 'video/*,.mp4,.mov,.m4v,.webm,.mkv';

function looksLikeVideo(f: File) {
  return f.type.startsWith('video/') || /\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(f.name);
}

export function useVideoIntake() {
  const [busy, setBusy] = useState(false);
  const take = async (files: File[]) => {
    const f = files[0];
    if (!f) return;
    if (!looksLikeVideo(f)) {
      toast(COPY.footage.notVideo, 'error');
      return;
    }
    setBusy(true);
    try {
      const info = await video.probeVideo(f);
      await useProject.getState().setVideo(f, info);
    } catch (e) {
      toast(`${COPY.footage.probeError} (${errorMessage(e)})`, 'error');
    } finally {
      setBusy(false);
    }
  };
  return { busy, take };
}

export function FootageStep() {
  const project = useProject((s) => s.project)!;
  const blob = useProject((s) => s.blobs.video);
  const update = useProject((s) => s.update);
  const setStep = useProject((s) => s.setStep);
  const { busy, take } = useVideoIntake();
  const url = useObjectUrl(blob);
  const videoEl = useRef<HTMLVideoElement>(null);
  const info = project.videoInfo;
  const ex = project.extraction;
  const end = ex.endSec ?? info?.durationSec ?? 0;

  useEffect(() => {
    if (videoEl.current && Number.isFinite(ex.startSec)) videoEl.current.currentTime = ex.startSec;
  }, [ex.startSec]);

  const dropzone = (
    <Dropzone
      accept={VIDEO_ACCEPT}
      onFiles={take}
      title={busy ? COPY.footage.reading : COPY.footage.dropTitle}
      hint={COPY.footage.dropHint}
      browseLabel={COPY.footage.browse}
      testId="video-input"
      icon={<Film size={22} strokeWidth={1.5} />}
      busy={busy}
    />
  );

  if (!info) {
    return (
      <StepFrame
        index={0}
        title={STEP_COPY.footage.title}
        lede={STEP_COPY.footage.lede}
        canvas={
          <div className="footage-empty">
            {dropzone}
            <ol className="howto">
              <li>
                <span className="howto__n mono">01</span>
                <strong>Sample</strong> the clip into frames, on twos by default.
              </li>
              <li>
                <span className="howto__n mono">02</span>
                <strong>Print</strong> sheets and draw, paint or collage on them.
              </li>
              <li>
                <span className="howto__n mono">03</span>
                <strong>Scan</strong> them back and play your drawings as a film.
              </li>
            </ol>
          </div>
        }
      />
    );
  }

  const setTrim = (startSec: number, endSec: number) => {
    const s = Math.max(0, Math.min(startSec, info.durationSec - 0.05));
    const e = Math.max(s + 0.05, Math.min(endSec, info.durationSec));
    update((p) => ({
      extraction: { ...p.extraction, startSec: +s.toFixed(2), endSec: Math.abs(e - info.durationSec) < 0.005 ? null : +e.toFixed(2) },
    }));
  };
  const span = end - ex.startSec;

  return (
    <StepFrame
      index={0}
      title={STEP_COPY.footage.title}
      lede={STEP_COPY.footage.lede}
      canvas={
        <>
          <Card className="player-card">
            <div className="video-wrap" style={{ aspectRatio: String(info.aspect) }}>
              {url ? (
                <video ref={videoEl} src={url} controls playsInline muted className="video" data-testid="video-preview" />
              ) : (
                <div className="video-missing">
                  <Callout tone="warning">{COPY.footage.missingBlob}</Callout>
                </div>
              )}
            </div>
            <div className="meta-strip">
              <Stat label="Duration" value={info.durationSec.toFixed(2)} unit="s" />
              <Stat label="Resolution" value={`${info.width}×${info.height}`} />
              <Stat label="Frame rate" value={info.nativeFps ? info.nativeFps.toFixed(info.nativeFps % 1 ? 2 : 0) : '—'} unit="fps" />
              <Stat label="File" value={project.video ? formatBytes(project.video.size) : '—'} />
            </div>
          </Card>
          <Dropzone
            compact
            accept={VIDEO_ACCEPT}
            onFiles={take}
            title={busy ? COPY.footage.reading : project.video?.name ?? 'Video'}
            hint="Drop another video here to replace it."
            browseLabel={COPY.footage.replace}
            icon={<RefreshCw size={16} strokeWidth={1.75} />}
            testId="video-input"
            busy={busy}
          />
        </>
      }
      inspector={
        <>
        <Group title={COPY.footage.trim}>
          <TrimBar duration={info.durationSec} start={ex.startSec} end={end} onChange={setTrim} />
          <div className="row">
            <NumberField label="Start" unit="s" precision={2} step={0.1} min={0} max={end - 0.05} value={ex.startSec} onChange={(v) => setTrim(v, end)} />
            <NumberField label="End" unit="s" precision={2} step={0.1} min={ex.startSec + 0.05} max={info.durationSec} value={end} onChange={(v) => setTrim(ex.startSec, v)} />
          </div>
          <p className="field__hint">{COPY.footage.trimHint}</p>
        </Group>
        <Consequence />
        </>
      }
      footer={
        <>
          <Summary>
            <Stat label="Range" value={span.toFixed(2)} unit="s" />
            <Stat label="Source" value={info.nativeFps ? Math.round(span * info.nativeFps) : '—'} unit="fr" />
            <Stat label="Aspect" value={aspectLabel(info.aspect)} />
          </Summary>
          <Button variant="primary" size="lg" block iconRight={<ArrowRight />} onClick={() => setStep('frames')}>
            {COPY.footage.next}
          </Button>
        </>
      }
    />
  );
}

/** "Always show the consequence": what this range turns into with the current sampling + sheet settings. */
function Consequence() {
  const project = useProject((s) => s.project)!;
  const info = project.videoInfo!;
  const ex = project.extraction;
  let frames: number | null = null;
  try {
    frames = video.plannedFrameTimes(info, ex).length;
  } catch {
    frames = null;
  }
  const sheets = frames ? projectPlan(project, frames).plan?.sheetCount ?? null : null;
  return (
    <Group title="What you’ll draw">
      <div className="consequence">
        <Stat label={ex.mode === 'fps' ? `Frames at ${ex.fps} fps` : 'Frames'} value={frames ?? '—'} display />
        <Stat label={`${project.sheet.paper.label} sheets`} value={sheets ?? '—'} display />
      </div>
      <p className="field__hint">Change the rate on the next step. Fewer frames means less drawing.</p>
    </Group>
  );
}

export function aspectLabel(a: number): string {
  const known: [number, string][] = [
    [16 / 9, '16:9'],
    [9 / 16, '9:16'],
    [4 / 3, '4:3'],
    [3 / 4, '3:4'],
    [1, '1:1'],
    [2.39, '2.39:1'],
    [1.85, '1.85:1'],
    [4 / 5, '4:5'],
  ];
  const hit = known.find(([v]) => Math.abs(v - a) < 0.01);
  return hit ? hit[1] : a.toFixed(2);
}

/** Dual-thumb trim range over the clip. */
function TrimBar({ duration, start, end, onChange }: { duration: number; start: number; end: number; onChange: (s: number, e: number) => void }) {
  const pct = (v: number) => `${(v / duration) * 100}%`;
  return (
    <div className="trim" style={{ ['--a' as string]: pct(start), ['--b' as string]: pct(end) }}>
      <div className="trim__track" aria-hidden>
        <span className="trim__sel" />
      </div>
      <input
        type="range"
        aria-label="Trim start"
        min={0}
        max={duration}
        step={0.01}
        value={start}
        onChange={(e) => onChange(Math.min(Number(e.target.value), end - 0.05), end)}
      />
      <input
        type="range"
        aria-label="Trim end"
        min={0}
        max={duration}
        step={0.01}
        value={end}
        onChange={(e) => onChange(start, Math.max(Number(e.target.value), start + 0.05))}
      />
    </div>
  );
}
