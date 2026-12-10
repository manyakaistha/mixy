import { AlertTriangle, ArrowRight, Crosshair, FileQuestion, ScanLine, Trash2, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { MarkerCorner, Point, ScannedFrame, SheetCodePayload, SheetPlan } from '../../core/types';
import { COPY, STEP_COPY } from '../copy';
import { blobToRgba, rgbaToBlob } from '../imageUtils';
import { errorMessage, scan } from '../services';
import { StepFrame, Summary } from '../shell/StepFrame';
import { useTask } from '../useTask';
import {
  frameLabel,
  projectAspect,
  projectPlan,
  toast,
  unresolvedPages,
  useProject,
  sheetCodeId,
  type ProjectRecord,
  type ScanPageRecord,
} from '../../lib/store';
import {
  Button,
  Callout,
  Card,
  Dropzone,
  EmptyState,
  FrameThumb,
  Group,
  IconButton,
  Progress,
  Select,
  Stat,
  cx,
  objectUrl,
} from '../../ui';
import { CornerEditor, defaultCorners } from './CornerEditor';

const SCAN_ACCEPT = 'image/*,application/pdf,.pdf,.jpg,.jpeg,.png,.webp,.heic,.tif,.tiff';

/** Total frames this project expects back (0 = unknown). */
function expectedFrames(p: ProjectRecord) {
  return p.sourceFrames.length;
}

async function cropPage(
  image: Awaited<ReturnType<typeof blobToRgba>>,
  corners: Record<MarkerCorner, Point>,
  payload: SheetCodePayload,
  total: number,
): Promise<ScannedFrame[]> {
  const detection = scan.detectionFromCorners(image, corners, payload);
  const cells = scan.warpCells(image, { ...detection, payload });
  const out: ScannedFrame[] = [];
  for (const c of cells) {
    const index = payload.firstFrameIndex + c.slot;
    if (total && index >= total) continue;
    out.push({ index, sheetIndex: payload.sheetIndex, slot: c.slot, blob: await rgbaToBlob(c.image), width: c.image.width, height: c.image.height });
  }
  return out;
}

function payloadFor(p: ProjectRecord, plan: SheetPlan, sheetIndex: number): SheetCodePayload {
  // Sheets of one print run share a geometry: prefer one actually read from a scan (it is what was
  // printed, even if the settings changed since or this project started from scans alone).
  const read = p.scanPages.find((pg) => pg.kind === 'ok' && pg.detection?.payload)?.detection?.payload;
  const geometry = read?.geometry ?? plan.geometry;
  const frameCount = p.sourceFrames.length || read?.frameCount;
  return { projectId: sheetCodeId(p), sheetIndex, firstFrameIndex: sheetIndex * geometry.cols * geometry.rows, frameCount, geometry };
}

export function ScanStep() {
  const project = useProject((s) => s.project)!;
  const blobs = useProject((s) => s.blobs);
  const setStep = useProject((s) => s.setStep);
  const task = useTask();
  const [editing, setEditing] = useState<string | null>(null);
  const { plan } = projectPlan(project);
  const total = expectedFrames(project);

  const addFiles = async (files: File[]) => {
    try {
      const skipped: { name: string; reason: string }[] = [];
      const results = await task.run((opts) =>
        scan.processScans(files, { ...opts, fallbackGeometry: plan?.geometry, onSkip: (name, reason) => skipped.push({ name, reason }) }),
      );
      for (const s of skipped) toast(`Couldn’t open ${s.name}. ${s.reason}`, 'error');
      if (!results) return;
      const pages = [];
      let recovered = 0;
      // A project with no frames and no recognised sheets yet (scan-only, or storage was cleared)
      // adopts the project printed on the first sheet it reads, so its drawings aren't stranded.
      const cur = useProject.getState().project ?? project;
      let owner = sheetCodeId(cur);
      const canAdopt = !cur.sheetCodeId && cur.sourceFrames.length === 0 && !cur.scanPages.some((pg) => pg.kind === 'ok');
      const firstOk = results.find((r) => r.status.kind === 'ok');
      if (canAdopt && firstOk && firstOk.status.kind === 'ok' && firstOk.status.detection.payload.projectId !== owner) {
        owner = firstOk.status.detection.payload.projectId;
        useProject.getState().update({ sheetCodeId: owner });
      }
      for (const r of results) {
        const st = r.status;
        const mine = st.kind === 'ok' && st.detection.payload.projectId === owner;
        const kind = st.kind === 'ok' ? (mine ? 'ok' : 'other-project') : st.kind;
        // Unused cells on the last sheet aren't drawings: cap by the project's frames, or by the
        // print-run size in the sheet code when this project has no frames of its own.
        const limit = total || (st.kind === 'ok' ? (st.detection.payload.frameCount ?? 0) : 0);
        const frames = kind === 'ok' ? r.frames.filter((f) => !limit || f.index < limit) : [];
        recovered += frames.length;
        const record: ScanPageRecord = {
          id: r.page.id,
          fileName: r.page.fileName,
          pageNumber: r.page.pageNumber,
          width: r.page.image.width,
          height: r.page.image.height,
          kind,
          detection: st.kind === 'no-sheet' ? null : st.detection,
          sheetIndex: st.kind === 'ok' ? st.detection.payload.sheetIndex : null,
          frameIndices: frames.map((f) => f.index),
          manual: false,
          addedAt: Date.now(),
        };
        pages.push({ record, image: await rgbaToBlob(r.page.image, 'image/jpeg', 0.9), frames });
      }
      await useProject.getState().addScanPages(pages);
      const needs = pages.filter((p) => p.record.kind !== 'ok').length;
      toast(
        `${COPY.scan.added(recovered)} from ${pages.length} ${pages.length === 1 ? 'page' : 'pages'}${needs ? `. ${needs} need${needs === 1 ? 's' : ''} your help.` : '.'}`,
        needs ? 'neutral' : 'success',
      );
    } catch (e) {
      toast(COPY.scan.failed(errorMessage(e)), 'error');
    }
  };

  const editingPage = project.scanPages.find((p) => p.id === editing) ?? null;
  const unresolved = unresolvedPages(project);
  const got = useMemo(() => new Set(project.scannedFrames.map((m) => m.index)), [project.scannedFrames]);
  const missingCount = total ? total - [...got].filter((i) => i < total).length : 0;

  return (
    <StepFrame
      index={3}
      title={STEP_COPY.scan.title}
      lede={STEP_COPY.scan.lede}
      canvas={
        <>
          <Dropzone
            compact
            multiple
            accept={SCAN_ACCEPT}
            onFiles={addFiles}
            title={COPY.scan.dropTitle}
            hint={COPY.scan.dropHint}
            browseLabel={COPY.scan.browse}
            testId="scan-input"
            icon={<ScanLine size={18} strokeWidth={1.75} />}
            busy={task.running}
          />
          {task.running && task.progress && (
            <Card className="pad">
              <Progress done={task.progress.done} total={task.progress.total} phase={task.progress.phase || COPY.scan.reading} onCancel={task.cancel} label="Reading scans" />
            </Card>
          )}
          {total > 0 && plan && <Coverage project={project} plan={plan} got={got} />}
          {editingPage ? (
            <CornerPanel key={editingPage.id} page={editingPage} plan={plan} onClose={() => setEditing(null)} />
          ) : project.scanPages.length ? (
            <div className="pages" data-testid="scan-pages">
              {project.scanPages.map((pg) => (
                <PageCard key={pg.id} page={pg} plan={plan} pageBlob={blobs.pages.get(pg.id)} onPlaceCorners={() => setEditing(pg.id)} />
              ))}
            </div>
          ) : (
            !task.running && (
              <EmptyState icon={<ScanLine size={22} strokeWidth={1.5} />} title={COPY.scan.emptyTitle} body={COPY.scan.emptyBody} />
            )
          )}
        </>
      }
      inspector={
        <>
          <Group title="Scanning tips">
            <ul className="tips">
              <li>Scan at 200–300 dpi, colour, whole page in view.</li>
              <li>Keep all four corner markers visible. Rotation and skew are fine.</li>
              <li>Phone photos work: lay the sheet flat in even light.</li>
              <li>Scan a sheet again any time. The new scan replaces its drawings.</li>
            </ul>
          </Group>
          {plan && (
            <Group title="This print run">
              <p className="kv">
                <span>Sheets</span>
                <span className="mono">{plan.sheetCount}</span>
              </p>
              <p className="kv">
                <span>Grid</span>
                <span className="mono">
                  {plan.geometry.cols}×{plan.geometry.rows} on {plan.geometry.pageWidthMm}×{plan.geometry.pageHeightMm} mm
                </span>
              </p>
              <p className="kv">
                <span>Project code</span>
                <span className="mono">{project.id}</span>
              </p>
            </Group>
          )}
        </>
      }
      footer={
        <>
          <Summary>
            <Stat label="Pages" value={project.scanPages.length} />
            <Stat label="Drawings" value={project.scannedFrames.length} testId="stat-drawings" />
            <Stat label={unresolved ? 'Need help' : 'Missing'} value={unresolved || (total ? missingCount : '—')} tone={unresolved ? 'warning' : undefined} />
          </Summary>
          <Button variant="primary" size="lg" block iconRight={<ArrowRight />} disabled={!project.scannedFrames.length} onClick={() => setStep('timeline')}>
            {COPY.scan.next}
          </Button>
        </>
      }
    />
  );
}

function Coverage({ project, plan, got }: { project: ProjectRecord; plan: SheetPlan; got: Set<number> }) {
  const total = project.sourceFrames.length;
  const per = plan.framesPerSheet;
  const sheets = Array.from({ length: plan.sheetCount }, (_, s) => {
    const idx = Array.from({ length: Math.min(per, total - s * per) }, (_, k) => s * per + k);
    return { s, idx, missing: idx.filter((i) => !got.has(i)) };
  });
  const have = [...got].filter((i) => i < total).length;
  const missingSheets = sheets.filter((x) => x.missing.length).map((x) => x.s + 1);
  const missing = total - have;
  return (
    <Card className="coverage" data-testid="coverage">
      <div className="coverage__head">
        <div>
          <p className="eyebrow">Coverage</p>
          <p className="coverage__num">
            <span className="display">{have}</span>
            <span className="mono"> / {total} frames</span>
          </p>
        </div>
        <p className={cx('coverage__msg', !missing && 'is-done')}>
          {missing ? COPY.scan.missing(missing, missingSheets.slice(0, 6)) + (missingSheets.length > 6 ? '…' : '') : COPY.scan.allIn}
        </p>
      </div>
      <div className="coverage__bar" role="img" aria-label={COPY.scan.coverage(have, total)}>
        {sheets.map((x) => (
          <div key={x.s} className="coverage__sheet" title={`Sheet ${x.s + 1}: ${x.idx.length - x.missing.length}/${x.idx.length}`}>
            {x.idx.map((i) => (
              <span key={i} className={got.has(i) ? 'is-got' : undefined} />
            ))}
          </div>
        ))}
      </div>
      {missing > 0 && (
        <ul className="coverage__list" aria-label="Missing frames by sheet">
          {sheets
            .filter((x) => x.missing.length)
            .slice(0, 12)
            .map((x) => (
              <li key={x.s}>
                <span className="mono">Sheet {x.s + 1}</span>
                <span className="mono coverage__range">{ranges(x.missing)}</span>
              </li>
            ))}
        </ul>
      )}
    </Card>
  );
}

function ranges(list: number[]): string {
  const out: string[] = [];
  let a = list[0];
  let b = list[0];
  for (let i = 1; i <= list.length; i++) {
    if (list[i] === b + 1) b = list[i];
    else {
      out.push(a === b ? frameLabel(a) : `${frameLabel(a)}–${frameLabel(b)}`);
      a = b = list[i];
    }
  }
  return out.join(', ');
}

function SheetPicker({ plan, value, onChange, id }: { plan: SheetPlan; value: number; onChange: (n: number) => void; id: string }) {
  return (
    <Select id={id} value={value} onChange={(e) => onChange(Number(e.target.value))} aria-label="Which sheet is this?" data-testid="sheet-picker">
      {Array.from({ length: plan.sheetCount }, (_, i) => (
        <option key={i} value={i}>
          Sheet {i + 1} · frames {frameLabel(i * plan.framesPerSheet)}–
          {frameLabel(Math.min((i + 1) * plan.framesPerSheet, Math.max(1, plan.sheetCount * plan.framesPerSheet)) - 1)}
        </option>
      ))}
    </Select>
  );
}

function PageCard({ page, plan, pageBlob, onPlaceCorners }: { page: ScanPageRecord; plan: SheetPlan | null; pageBlob?: Blob; onPlaceCorners: () => void }) {
  const project = useProject((s) => s.project)!;
  const scans = useProject((s) => s.blobs.scans);
  const [sheet, setSheet] = useState(page.sheetIndex ?? 0);
  const [busy, setBusy] = useState(false);
  const aspect = projectAspect(project);
  const sheetTotal = plan?.sheetCount ?? null;

  const status = (() => {
    if (page.kind === 'ok' || page.manual)
      return {
        tone: 'ok',
        icon: null,
        text: `${COPY.scan.ok((page.sheetIndex ?? 0) + 1, sheetTotal)} ✓`,
        sub: page.manual ? 'Placed by hand' : `${page.frameIndices.length} drawings`,
      };
    if (page.kind === 'no-code') return { tone: 'warn', icon: <FileQuestion size={14} />, text: COPY.scan.noCode, sub: 'Markers found' };
    if (page.kind === 'other-project') return { tone: 'bad', icon: <X size={14} />, text: COPY.scan.otherProject, sub: `Project ${page.detection?.payload?.projectId ?? '?'}` };
    return { tone: 'warn', icon: <Crosshair size={14} />, text: COPY.scan.noSheet, sub: 'Markers not found' };
  })();

  const resolveWithSheet = async () => {
    if (!plan || !pageBlob || !page.detection) return;
    setBusy(true);
    try {
      const img = await blobToRgba(pageBlob);
      const payload = payloadFor(project, plan, sheet);
      const frames = await cropPage(img, page.detection.corners, payload, project.sourceFrames.length || (payload.frameCount ?? 0));
      await useProject.getState().resolveScanPage(page.id, { sheetIndex: sheet, manual: true, detection: { ...page.detection, payload } }, frames);
      toast(COPY.scan.added(frames.length), 'success');
    } catch (e) {
      toast(COPY.scan.failed(errorMessage(e)), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card as="article" className={cx('page-card', `page-card--${status.tone}`)} data-kind={page.kind} data-testid="scan-page">
      <div className="page-card__thumb">{pageBlob && <img src={objectUrl(pageBlob)} alt={`Scan ${page.fileName}, page ${page.pageNumber}`} />}</div>
      <div className="page-card__body">
        <header className="page-card__head">
          <span className={cx('pill', `pill--${status.tone}`)}>
            {status.icon}
            <span data-testid="page-status">{status.text}</span>
          </span>
          <IconButton label={`${COPY.scan.removePage} ${page.pageNumber}`} size="sm" onClick={() => void useProject.getState().removeScanPage(page.id)}>
            <Trash2 size={14} />
          </IconButton>
        </header>
        <p className="page-card__meta mono">
          {page.fileName} · p{page.pageNumber} · {page.width}×{page.height} · {status.sub}
        </p>

        {page.kind === 'no-code' && !page.manual && (
          plan ? (
            <div className="page-card__fix">
              <SheetPicker id={`pick-${page.id}`} plan={plan} value={sheet} onChange={setSheet} />
              <Button size="sm" variant="primary" loading={busy} onClick={resolveWithSheet} data-testid="apply-sheet">
                {COPY.scan.apply}
              </Button>
            </div>
          ) : (
            <Callout tone="warning">{COPY.scan.noPlan}</Callout>
          )
        )}
        {page.kind === 'no-sheet' && !page.manual && (
          <div className="page-card__fix">
            <Button size="sm" variant="primary" icon={<Crosshair />} onClick={onPlaceCorners} data-testid="place-corners">
              {COPY.scan.placeCorners}
            </Button>
          </div>
        )}
        {page.manual && page.kind === 'no-sheet' && (
          <div className="page-card__fix">
            <Button size="sm" variant="ghost" icon={<Crosshair />} onClick={onPlaceCorners}>
              Adjust corners
            </Button>
          </div>
        )}

        {page.frameIndices.length > 0 && (
          <div className="crops" style={{ ['--crop-cols' as string]: Math.min(page.frameIndices.length, aspect >= 1 ? 8 : 12) }}>
            {page.frameIndices.map((i) => (
              <FrameThumb key={i} index={i} blob={scans.get(i)} aspect={aspect} />
            ))}
          </div>
        )}
      </div>
    </Card>
  );
}

function CornerPanel({ page, plan, onClose }: { page: ScanPageRecord; plan: SheetPlan | null; onClose: () => void }) {
  const project = useProject((s) => s.project)!;
  const pageBlob = useProject((s) => s.blobs.pages.get(page.id));
  const [corners, setCorners] = useState<Record<MarkerCorner, Point>>(page.detection?.corners ?? defaultCorners(page.width, page.height));
  const [sheet, setSheet] = useState(page.sheetIndex ?? 0);
  const [busy, setBusy] = useState(false);

  const apply = async () => {
    if (!plan || !pageBlob) return;
    setBusy(true);
    try {
      const img = await blobToRgba(pageBlob);
      const payload = payloadFor(project, plan, sheet);
      const frames = await cropPage(img, corners, payload, project.sourceFrames.length || (payload.frameCount ?? 0));
      const detection = scan.detectionFromCorners(img, corners, payload);
      await useProject.getState().resolveScanPage(page.id, { sheetIndex: sheet, manual: true, detection }, frames);
      toast(COPY.scan.added(frames.length), 'success');
      onClose();
    } catch (e) {
      toast(COPY.scan.failed(errorMessage(e)), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="corner-panel" data-testid="corner-panel">
      <header className="corner-panel__head">
        <div>
          <p className="eyebrow">{COPY.scan.placeCorners}</p>
          <p className="corner-panel__help">{COPY.scan.cornerHelp}</p>
        </div>
        <IconButton label="Close corner editor" onClick={onClose}>
          <X size={16} />
        </IconButton>
      </header>
      <div className="corner-panel__stage">
        {pageBlob ? (
          <CornerEditor src={objectUrl(pageBlob)} width={page.width} height={page.height} corners={corners} onChange={setCorners} />
        ) : (
          <Callout tone="danger" icon={<AlertTriangle size={14} />}>
            This page’s image is missing. Remove it and scan the sheet again.
          </Callout>
        )}
      </div>
      <footer className="corner-panel__foot">
        {plan ? (
          <>
            <label className="corner-panel__pick">
              <span className="field__label">Sheet</span>
              <SheetPicker id={`corner-pick-${page.id}`} plan={plan} value={sheet} onChange={setSheet} />
            </label>
            <Button variant="ghost" onClick={() => setCorners(defaultCorners(page.width, page.height))}>
              Reset handles
            </Button>
            <Button variant="primary" loading={busy} disabled={!pageBlob} onClick={apply} data-testid="apply-corners">
              {COPY.scan.apply}
            </Button>
          </>
        ) : (
          <Callout tone="warning">{COPY.scan.noPlan}</Callout>
        )}
      </footer>
    </Card>
  );
}
