import { Download, FileArchive, FolderOpen, Package, Video } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { FramesExportSettings, VideoExportSettings } from '../../core/types';
import type { Capabilities, ExportInput, FramesDestination } from '../../lib/export/index';
import { COPY, STEP_COPY } from '../copy';
import { errorMessage, exporter } from '../services';
import { StepFrame } from '../shell/StepFrame';
import { slugify, useTask } from '../useTask';
import { exportShapeInfo, sizeForPreset, toast, useProject, type VideoSizePreset } from '../../lib/store';
import { Button, Callout, Card, EmptyState, Field, NumberField, Progress, SegmentedControl, Slider, Stat, Toggle } from '../../ui';
import { useBitmaps } from './TimelineStep';

type DirPicker = (opts?: { mode?: 'readwrite'; id?: string }) => Promise<FileSystemDirectoryHandle>;

export function ExportStep() {
  const project = useProject((s) => s.project)!;
  const blobs = useProject((s) => s.blobs);
  const update = useProject((s) => s.update);
  const setStep = useProject((s) => s.setStep);
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const videoTask = useTask(`export:video:${project.id}`);
  const framesTask = useTask(`export:frames:${project.id}`);

  useEffect(() => {
    exporter
      .detectCapabilities()
      .then(setCaps)
      .catch(() => setCaps({ mp4: false, webm: false, directoryPicker: typeof (window as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function' }));
  }, []);

  const timeline = project.timeline;
  const ve = project.videoExport;
  const fe = project.framesExport;

  const seqLen = useMemo(() => {
    if (!timeline) return 0;
    try {
      return exporter.expandTimeline(timeline).length;
    } catch {
      return 0;
    }
  }, [timeline]);

  if (!timeline || !project.scannedFrames.length) {
    return (
      <StepFrame
        index={5}
        title={STEP_COPY.export.title}
        lede={STEP_COPY.export.lede}
        canvas={
          <EmptyState
            icon={<Package size={22} strokeWidth={1.5} />}
            title={COPY.export.emptyTitle}
            body={COPY.export.emptyBody}
            action={<Button variant="primary" onClick={() => setStep('scan')}>{COPY.export.emptyAction}</Button>}
          />
        }
      />
    );
  }

  const setVe = (patch: Partial<VideoExportSettings>) => update((p) => ({ videoExport: { ...p.videoExport, ...patch } }));
  const setFe = (patch: Partial<FramesExportSettings>) => update((p) => ({ framesExport: { ...p.framesExport, ...patch } }));
  const setPreset = (preset: VideoSizePreset) =>
    update((p) => ({ videoSizePreset: preset, videoExport: { ...p.videoExport, ...sizeForPreset(preset, exportShapeInfo(p), p.videoExport) } }));

  const input = (): ExportInput => ({ timeline, frames: blobs.scans, sourceFrames: blobs.source });
  const base = slugify(project.name);
  const format = caps && !caps[ve.format] ? (caps.mp4 ? 'mp4' : 'webm') : ve.format;
  const noCodec = caps && !caps.mp4 && !caps.webm;

  const runVideo = async () => {
    try {
      const blob = await videoTask.run((opts) => exporter.exportVideo(input(), { ...ve, format }, opts));
      if (!blob) return toast(COPY.export.cancelled);
      exporter.downloadBlob(blob, `${base}.${format}`);
      update({ exportedAt: Date.now() });
      toast(COPY.export.videoDone, 'success');
      return true;
    } catch (e) {
      toast(COPY.export.failed('video', errorMessage(e)), 'error');
    }
  };

  const pickFolder = async (): Promise<FramesDestination | null> => {
    const picker = (window as { showDirectoryPicker?: DirPicker }).showDirectoryPicker;
    if (!picker) return { kind: 'zip' };
    try {
      return { kind: 'directory', handle: await picker({ mode: 'readwrite', id: 'mixy-frames' }) };
    } catch {
      return null; // user dismissed the picker
    }
  };

  const runFrames = async (dest: FramesDestination | null) => {
    if (!dest) return;
    try {
      const res = await framesTask.run((opts) => exporter.exportFrames(input(), fe, dest, opts));
      if (!res) return toast(COPY.export.cancelled);
      if (res.zip) exporter.downloadBlob(res.zip, `${base}-frames.zip`);
      update({ exportedAt: Date.now() });
      toast(COPY.export.framesDone(res.count), 'success');
    } catch (e) {
      toast(COPY.export.failed('frames', errorMessage(e)), 'error');
    }
  };

  const exportBoth = async () => {
    const dest = caps?.directoryPicker ? await pickFolder() : { kind: 'zip' as const };
    if (!dest) return;
    await Promise.all([runVideo(), runFrames(dest)]);
  };

  const fileCount = fe.expandHolds ? seqLen : timeline.items.filter((i) => i.enabled).length;
  const busy = videoTask.running || framesTask.running;

  return (
    <StepFrame
      index={5}
      title={STEP_COPY.export.title}
      lede={STEP_COPY.export.lede}
      headerAside={
        <div className="export-stats">
          <Stat label="Duration" value={(seqLen / timeline.fps).toFixed(2)} unit="s" />
          <Stat label="Frames" value={seqLen} />
          <Stat label="Rate" value={timeline.fps} unit="fps" />
        </div>
      }
      canvas={
        <>
          <div className="export-grid">
            <Card className="export-card" eyebrow="Render" title={COPY.export.video} action={<Video size={18} strokeWidth={1.5} className="export-card__icon" aria-hidden />} data-testid="video-card">
              <div className="export-card__body">
                <ComposePreview />
                {noCodec && <Callout tone="warning">{COPY.export.noCodec}</Callout>}
                <Field label="Format">
                  <SegmentedControl
                    label="Video format"
                    value={format}
                    onChange={(f) => setVe({ format: f })}
                    options={[
                      { value: 'mp4', label: caps && !caps.mp4 ? 'MP4 (unavailable)' : 'MP4', title: 'H.264, plays everywhere' },
                      { value: 'webm', label: caps && !caps.webm ? 'WebM (unavailable)' : 'WebM' },
                    ]}
                  />
                </Field>
                <Field label="Size" aside={`${ve.width}×${ve.height}`}>
                  <SegmentedControl
                    label="Video size"
                    size="sm"
                    value={project.videoSizePreset}
                    onChange={setPreset}
                    options={[
                      { value: '720p', label: '720p' },
                      { value: '1080p', label: '1080p' },
                      { value: 'source', label: 'Source', title: project.videoInfo ? `${project.videoInfo.width}×${project.videoInfo.height}` : 'Original size' },
                      { value: 'custom', label: 'Custom' },
                    ]}
                  />
                </Field>
                {project.videoSizePreset === 'custom' && (
                  <div className="row">
                    <NumberField label="Width" unit="px" min={16} max={7680} step={2} value={ve.width} onChange={(width) => setVe({ width })} />
                    <NumberField label="Height" unit="px" min={16} max={4320} step={2} value={ve.height} onChange={(height) => setVe({ height })} />
                  </div>
                )}
                <div className="row">
                  <Field label="Bitrate">
                    <NumberField ariaLabel="Bitrate" unit="Mbps" min={0.5} max={80} step={0.5} precision={1} value={ve.bitrate / 1_000_000} onChange={(m) => setVe({ bitrate: Math.round(m * 1_000_000) })} />
                  </Field>
                  <Field label="Fit">
                    <SegmentedControl
                      label="Fit"
                      size="sm"
                      value={ve.fit}
                      onChange={(fit) => setVe({ fit })}
                      options={[
                        { value: 'contain', label: 'Contain' },
                        { value: 'cover', label: 'Cover' },
                      ]}
                    />
                  </Field>
                </div>
                <Field label="Background" htmlFor="bg-colour">
                  <div className="colour">
                    <input id="bg-colour" type="color" value={ve.background} onChange={(e) => setVe({ background: e.target.value })} aria-label="Background colour" />
                    <span className="mono">{ve.background.toUpperCase()}</span>
                    {['#ffffff', '#f3efe6', '#1c1a16'].map((c) => (
                      <button key={c} type="button" className="swatch" style={{ background: c }} aria-label={`Background ${c}`} onClick={() => setVe({ background: c })} />
                    ))}
                  </div>
                </Field>
                <div className="overlay-box">
                  <Toggle
                    label="Overlay on original footage"
                    checked={ve.overlaySource.enabled}
                    disabled={!project.sourceFrames.length}
                    onChange={(enabled) => setVe({ overlaySource: { ...ve.overlaySource, enabled } })}
                  />
                  {ve.overlaySource.enabled && (
                    <div className="row">
                      <Field label="Opacity" aside={`${Math.round(ve.overlaySource.opacity * 100)}%`}>
                        <Slider label="Drawing opacity" min={0.1} max={1} step={0.05} value={ve.overlaySource.opacity} onChange={(opacity) => setVe({ overlaySource: { ...ve.overlaySource, opacity } })} />
                      </Field>
                      <Field label="Blend">
                        <SegmentedControl
                          label="Blend"
                          size="sm"
                          value={ve.overlaySource.blend}
                          onChange={(blend) => setVe({ overlaySource: { ...ve.overlaySource, blend } })}
                          options={[
                            { value: 'multiply', label: 'Multiply' },
                            { value: 'normal', label: 'Normal' },
                          ]}
                        />
                      </Field>
                    </div>
                  )}
                </div>
              </div>
              <footer className="export-card__foot">
                {videoTask.running && videoTask.progress ? (
                  <Progress done={videoTask.progress.done} total={videoTask.progress.total} phase={videoTask.progress.phase} onCancel={videoTask.cancel} label="Rendering video" />
                ) : (
                  <p className="footnote mono">
                    {format.toUpperCase()} · {ve.width}×{ve.height} · ~{estimateMb(ve.bitrate, seqLen / timeline.fps)}
                  </p>
                )}
                <Button variant="primary" size="lg" block icon={<Download />} loading={videoTask.running} disabled={!!noCodec} onClick={runVideo} data-testid="render-video">
                  {COPY.export.renderVideo}
                </Button>
              </footer>
            </Card>

            <Card className="export-card" eyebrow="Files" title={COPY.export.frames} action={<FileArchive size={18} strokeWidth={1.5} className="export-card__icon" aria-hidden />} data-testid="frames-card">
              <div className="export-card__body">
                <Field label="Format">
                  <SegmentedControl
                    label="Image format"
                    value={fe.format}
                    onChange={(f) => setFe({ format: f })}
                    options={[
                      { value: 'png', label: 'PNG' },
                      { value: 'jpeg', label: 'JPEG' },
                      { value: 'webp', label: 'WebP' },
                    ]}
                  />
                </Field>
                {fe.format !== 'png' ? (
                  <Field label="Quality" aside={`${Math.round(fe.quality * 100)}`}>
                    <Slider label="Quality" min={0.4} max={1} step={0.01} value={fe.quality} onChange={(quality) => setFe({ quality })} />
                  </Field>
                ) : (
                  <p className="field__hint">PNG is lossless: every pencil line survives.</p>
                )}
                <Field label="File name" htmlFor="prefix" hint={<span className="mono">{fe.prefix}0001.{fe.format === 'jpeg' ? 'jpg' : fe.format}</span>}>
                  <input id="prefix" className="text-input mono" value={fe.prefix} onChange={(e) => setFe({ prefix: e.target.value.replace(/[\\/:*?"<>|]/g, '') })} />
                </Field>
                <Toggle label="Expand holds (one file per output frame)" checked={fe.expandHolds} onChange={(expandHolds) => setFe({ expandHolds })} />
                <div className="files-count">
                  <span className="display">{fileCount}</span>
                  <span className="mono">files</span>
                </div>
              </div>
              <footer className="export-card__foot">
                {framesTask.running && framesTask.progress && (
                  <Progress done={framesTask.progress.done} total={framesTask.progress.total} phase={framesTask.progress.phase} onCancel={framesTask.cancel} label="Writing frames" />
                )}
                {caps?.directoryPicker ? (
                  <div className="cta-pair">
                    <Button variant="secondary" size="lg" icon={<FileArchive />} disabled={framesTask.running} onClick={() => runFrames({ kind: 'zip' })} data-testid="download-zip">
                      {COPY.export.downloadZip}
                    </Button>
                    <Button variant="primary" size="lg" icon={<FolderOpen />} loading={framesTask.running} onClick={async () => runFrames(await pickFolder())}>
                      {COPY.export.saveFolder}
                    </Button>
                  </div>
                ) : (
                  <Button variant="primary" size="lg" block icon={<FileArchive />} loading={framesTask.running} onClick={() => runFrames({ kind: 'zip' })} data-testid="download-zip">
                    {COPY.export.downloadZip}
                  </Button>
                )}
              </footer>
            </Card>
          </div>
          <div className="export-both">
            <p className="field__hint">Render the video and save every frame in one go.</p>
            <Button variant="secondary" size="lg" icon={<Package />} disabled={busy || !!noCodec} onClick={exportBoth}>
              {COPY.export.both}
            </Button>
          </div>
        </>
      }
    />
  );
}

function estimateMb(bitrate: number, sec: number) {
  const mb = (bitrate * sec) / 8 / 1_000_000;
  return mb < 1 ? `${Math.max(0.1, mb).toFixed(1)} MB` : `${mb.toFixed(0)} MB`;
}

/** First drawing composed exactly as the export will draw it. */
function ComposePreview() {
  const project = useProject((s) => s.project)!;
  const scans = useProject((s) => s.blobs.scans);
  const sources = useProject((s) => s.blobs.source);
  const ve = project.videoExport;
  const first = project.timeline?.items.find((i) => i.enabled)?.frameIndex;
  const one = useMemo(() => (first != null && scans.get(first) ? new Map([[first, scans.get(first)!]]) : new Map<number, Blob>()), [first, scans]);
  const oneSrc = useMemo(() => (first != null && sources.get(first) ? new Map([[first, sources.get(first)!]]) : new Map<number, Blob>()), [first, sources]);
  const bmp = useBitmaps(one);
  const src = useBitmaps(oneSrc, ve.overlaySource.enabled);
  const ref = useRef<HTMLCanvasElement>(null);
  const w = 480;
  const h = Math.round((w * ve.height) / ve.width);
  useEffect(() => {
    const ctx = ref.current?.getContext('2d');
    const b = first != null ? bmp.get(first) : undefined;
    if (!ctx || !b) return;
    try {
      exporter.composeFrame(ctx, b, ve.overlaySource.enabled && first != null ? src.get(first) ?? null : null, {
        width: w,
        height: h,
        fit: ve.fit,
        background: ve.background,
        overlaySource: ve.overlaySource,
      });
    } catch {
      ctx.fillStyle = ve.background;
      ctx.fillRect(0, 0, w, h);
    }
  }, [bmp, src, first, ve, w, h]);
  return (
    <div className="compose-preview" style={{ aspectRatio: `${ve.width} / ${ve.height}` }}>
      <canvas ref={ref} width={w} height={h} aria-label="Export preview of the first drawing" role="img" />
    </div>
  );
}
