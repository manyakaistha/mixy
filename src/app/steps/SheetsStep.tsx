import { AlertTriangle, ChevronLeft, ChevronRight, Download, Images, Minus, Plus, Printer } from 'lucide-react';
import { useEffect, useState } from 'react';
import { LAYOUT_V1, maxCellWidth, suggestGrid } from '../../core/layout';
import { PAPERS, PAPER_LIST, customPaper, orientedSize } from '../../core/paper';
import type { PaperSpec, SheetSettings, SourceFrame } from '../../core/types';
import { COPY, STEP_COPY } from '../copy';
import { errorMessage, exporter, sheets } from '../services';
import { StepFrame, Summary } from '../shell/StepFrame';
import { slugify, useTask } from '../useTask';
import { projectAspect, projectPlan, sheetCodeId, toast, useProject } from '../../lib/store';
import {
  Button,
  Callout,
  EmptyState,
  Field,
  Group,
  IconButton,
  NumberField,
  Progress,
  SegmentedControl,
  Select,
  Slider,
  Stat,
  Toggle,
} from '../../ui';
import { SheetPreview } from './SheetPreview';

const PRESETS = [4, 6, 8, 9, 12, 16] as const;
const ZOOMS = [1, 1.5, 2.25];

export function SheetsStep() {
  const project = useProject((s) => s.project)!;
  const blobs = useProject((s) => s.blobs);
  const update = useProject((s) => s.update);
  const setStep = useProject((s) => s.setStep);
  const task = useTask(`sheets:pdf:${project.id}`);
  const [page, setPage] = useState(0);
  const [zoom, setZoom] = useState(0);

  const s = project.sheet;
  const aspect = projectAspect(project);
  const frameCount = project.sourceFrames.length;
  const { plan, error } = projectPlan(project);
  const sheetCount = plan?.sheetCount ?? 0;

  useEffect(() => {
    if (page > Math.max(0, sheetCount - 1)) setPage(Math.max(0, sheetCount - 1));
  }, [page, sheetCount]);

  if (!frameCount) {
    return (
      <StepFrame
        index={2}
        title={STEP_COPY.sheets.title}
        lede={STEP_COPY.sheets.lede}
        canvas={
          <EmptyState
            icon={<Images size={22} strokeWidth={1.5} />}
            title={COPY.sheets.emptyTitle}
            body={COPY.sheets.emptyBody}
            action={<Button variant="primary" onClick={() => setStep('frames')}>{COPY.sheets.emptyAction}</Button>}
          />
        }
      />
    );
  }

  const setSheet = (patch: Partial<SheetSettings>, preset?: number | 'custom') =>
    update((p) => ({ sheet: { ...p.sheet, ...patch }, ...(preset !== undefined ? { sheetPreset: preset } : {}) }));

  const applyPreset = (n: number, paper: PaperSpec = s.paper, gutter = s.gutterMm) => {
    const g = suggestGrid(paper, aspect, n, gutter);
    setSheet({ paper, orientation: g.orientation, cols: g.cols, rows: g.rows }, n);
  };

  const onPaper = (id: string) => {
    const paper = id === 'custom' ? customPaper(s.paper.widthMm, s.paper.heightMm) : PAPERS[id as keyof typeof PAPERS];
    if (typeof project.sheetPreset === 'number') applyPreset(project.sheetPreset, paper);
    else setSheet({ paper });
  };

  const oriented = orientedSize(s.paper, s.orientation);
  const maxW = Math.max(LAYOUT_V1.minCellMm, maxCellWidth(oriented.width, oriented.height, s.cols, s.rows, aspect, s.gutterMm));
  const cellW = plan?.geometry.cellWidthMm;
  const cellH = plan?.geometry.cellHeightMm;

  const download = async () => {
    if (!plan) return;
    const frames: SourceFrame[] = project.sourceFrames
      .map((f) => ({ ...f, blob: blobs.source.get(f.index)! }))
      .filter((f) => f.blob);
    try {
      const bytes = await task.run((opts) =>
        sheets.generateSheetsPdf({ frames, plan, settings: s, projectId: sheetCodeId(project), projectName: project.name }, opts),
      );
      if (!bytes) return;
      exporter.downloadBlob(new Blob([bytes as BlobPart], { type: 'application/pdf' }), `${slugify(project.name)}-sheets.pdf`);
      update({ pdfExportedAt: Date.now() });
      toast(COPY.sheets.downloaded(plan.sheetCount), 'success');
    } catch (e) {
      toast(COPY.sheets.failed(errorMessage(e)), 'error');
    }
  };

  const z = ZOOMS[zoom];

  return (
    <StepFrame
      index={2}
      title={STEP_COPY.sheets.title}
      lede={STEP_COPY.sheets.lede}
      canvasClassName="sheets-canvas"
      canvas={
        <>
          <div className="desk" data-zoom={zoom}>
            {plan ? (
              <div className="desk__scroll">
                <div
                  className="paper"
                  style={{
                    aspectRatio: `${plan.geometry.pageWidthMm} / ${plan.geometry.pageHeightMm}`,
                    ['--ar' as string]: plan.geometry.pageWidthMm / plan.geometry.pageHeightMm,
                    ['--zoom' as string]: z,
                  }}
                >
                  <SheetPreview
                    layout={plan.layout}
                    settings={s}
                    sheetIndex={page}
                    sheetCount={sheetCount}
                    frameCount={frameCount}
                    projectId={sheetCodeId(project)}
                    projectName={project.name}
                    frameBlob={(i) => blobs.source.get(i)}
                  />
                </div>
              </div>
            ) : (
              <div className="desk__error" role="alert" data-testid="sheet-error">
                <AlertTriangle size={22} strokeWidth={1.5} aria-hidden />
                <p className="display">These frames won’t fit</p>
                <p>{error}</p>
              </div>
            )}
          </div>
          {plan && (
            <div className="pager">
              <IconButton label="Previous sheet" variant="secondary" size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>
                <ChevronLeft size={16} />
              </IconButton>
              <span className="pager__label mono" aria-live="polite">
                Sheet {page + 1} <span className="pager__of">of {sheetCount}</span>
              </span>
              <IconButton label="Next sheet" variant="secondary" size="sm" disabled={page >= sheetCount - 1} onClick={() => setPage(page + 1)}>
                <ChevronRight size={16} />
              </IconButton>
              <span className="pager__sep" />
              <IconButton label="Zoom out" size="sm" disabled={zoom === 0} onClick={() => setZoom(zoom - 1)}>
                <Minus size={14} />
              </IconButton>
              <span className="pager__zoom mono">{Math.round(z * 100)}%</span>
              <IconButton label="Zoom in" size="sm" disabled={zoom === ZOOMS.length - 1} onClick={() => setZoom(zoom + 1)}>
                <Plus size={14} />
              </IconButton>
            </div>
          )}
        </>
      }
      inspector={
        <>
          <Group title="Paper">
            <div className="row">
              <Field label="Size" htmlFor="paper-size">
                <Select id="paper-size" value={s.paper.id} onChange={(e) => onPaper(e.target.value)} data-testid="paper-select">
                  {PAPER_LIST.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label} · {p.widthMm}×{p.heightMm}
                    </option>
                  ))}
                  <option value="custom">Custom…</option>
                </Select>
              </Field>
            </div>
            {s.paper.id === 'custom' && (
              <div className="row">
                <NumberField label="Width" unit="mm" min={100} max={600} step={1} precision={1} value={s.paper.widthMm} onChange={(w) => setSheet({ paper: customPaper(w, s.paper.heightMm) })} />
                <NumberField label="Height" unit="mm" min={100} max={900} step={1} precision={1} value={s.paper.heightMm} onChange={(h) => setSheet({ paper: customPaper(s.paper.widthMm, h) })} />
              </div>
            )}
            <SegmentedControl
              label="Orientation"
              value={s.orientation}
              onChange={(orientation) => setSheet({ orientation }, 'custom')}
              options={[
                { value: 'portrait', label: 'Portrait' },
                { value: 'landscape', label: 'Landscape' },
              ]}
            />
          </Group>

          <Group title="Frames per sheet">
            <SegmentedControl
              label="Frames per sheet"
              value={String(project.sheetPreset)}
              onChange={(v) => applyPreset(Number(v))}
              options={PRESETS.map((n) => ({ value: String(n), label: <span className="mono">{n}</span> }))}
            />
            <Toggle
              label="Custom grid"
              checked={project.sheetPreset === 'custom'}
              onChange={(on) => (on ? setSheet({}, 'custom') : applyPreset(8))}
            />
            {project.sheetPreset === 'custom' ? (
              <div className="row">
                <NumberField label="Columns" min={1} max={12} value={s.cols} onChange={(cols) => setSheet({ cols }, 'custom')} />
                <span className="times" aria-hidden>×</span>
                <NumberField label="Rows" min={1} max={16} value={s.rows} onChange={(rows) => setSheet({ rows }, 'custom')} />
              </div>
            ) : (
              <p className="field__hint">
                Best fit for {aspectText(aspect)} footage: <span className="mono">{s.cols}×{s.rows}</span>, {s.orientation}.
              </p>
            )}
          </Group>

          <Group title="Frame size">
            <SegmentedControl
              label="Frame size mode"
              value={s.frameWidthMm == null ? 'auto' : 'fixed'}
              onChange={(v) => setSheet({ frameWidthMm: v === 'auto' ? null : Math.floor(cellW ?? maxW) })}
              options={[
                { value: 'auto', label: 'Auto (largest)' },
                { value: 'fixed', label: 'Set width' },
              ]}
            />
            {s.frameWidthMm != null && (
              <>
                <div className="slider-row">
                  <Slider
                    label="Frame width"
                    min={LAYOUT_V1.minCellMm}
                    max={Math.floor(maxW)}
                    step={0.5}
                    value={Math.min(s.frameWidthMm, maxW)}
                    valueText={`${s.frameWidthMm} mm`}
                    onChange={(frameWidthMm) => setSheet({ frameWidthMm })}
                  />
                  <NumberField ariaLabel="Frame width" size="sm" unit="mm" precision={1} step={0.5} min={LAYOUT_V1.minCellMm} max={400} value={s.frameWidthMm} onChange={(frameWidthMm) => setSheet({ frameWidthMm })} />
                </div>
                {plan?.clamped && (
                  <Callout tone="warning" icon={<AlertTriangle size={14} />}>
                    {COPY.sheets.clamped} <span className="mono">({plan.geometry.cellWidthMm} mm)</span>
                  </Callout>
                )}
              </>
            )}
            <Field label="Gutter" aside="space between cells">
              <NumberField ariaLabel="Gutter" unit="mm" min={0} max={30} step={0.5} precision={1} value={s.gutterMm} onChange={(gutterMm) => setSheet({ gutterMm })} />
            </Field>
          </Group>

          <Group title="Printed source">
            <SegmentedControl
              label="Source print mode"
              size="sm"
              value={s.sourcePrint}
              onChange={(sourcePrint) => setSheet({ sourcePrint })}
              options={[
                { value: 'full', label: 'Full' },
                { value: 'faded', label: 'Faded' },
                { value: 'outline', label: 'Outline' },
                { value: 'blank', label: 'Blank' },
              ]}
            />
            {s.sourcePrint === 'faded' && (
              <Field label="Faded opacity" aside={`${Math.round(s.fadedOpacity * 100)}%`}>
                <Slider label="Faded opacity" min={0.05} max={0.9} step={0.05} value={s.fadedOpacity} valueText={`${Math.round(s.fadedOpacity * 100)}%`} onChange={(fadedOpacity) => setSheet({ fadedOpacity })} />
              </Field>
            )}
            <Toggle label="Print frame numbers" checked={s.showFrameNumbers} onChange={(showFrameNumbers) => setSheet({ showFrameNumbers })} />
          </Group>
        </>
      }
      footer={
        <>
          <Summary>
            <Stat label="Per sheet" value={plan ? plan.framesPerSheet : '—'} testId="stat-per-sheet" />
            <Stat label="Sheets" value={plan ? sheetCount : '—'} testId="stat-sheets" />
            <Stat label="Cell" value={cellW && cellH ? `${cellW}×${cellH}` : '—'} unit={cellW ? 'mm' : undefined} />
          </Summary>
          {task.running && task.progress ? (
            <Progress done={task.progress.done} total={task.progress.total} phase={task.progress.phase} onCancel={task.cancel} label="Building PDF" />
          ) : (
            <p className="footnote">
              <Printer size={13} aria-hidden /> {COPY.sheets.printTip}
            </p>
          )}
          <Button variant="primary" size="lg" block icon={<Download />} loading={task.running} disabled={!plan} onClick={download} data-testid="download-pdf">
            {COPY.sheets.download}
          </Button>
        </>
      }
    />
  );
}

function aspectText(a: number) {
  if (Math.abs(a - 16 / 9) < 0.01) return '16:9';
  if (Math.abs(a - 9 / 16) < 0.01) return '9:16';
  if (Math.abs(a - 1) < 0.01) return 'square';
  return a > 1 ? 'landscape' : 'portrait';
}
