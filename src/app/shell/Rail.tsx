import { Check, ChevronsUpDown, Cloud, CloudOff, Moon, Plus, Sun, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { STEP_COPY, COPY } from '../copy';
import {
  STEPS,
  stepReady,
  stepState,
  toast,
  useProject,
  type ProjectSummary,
  type StepId,
} from '../../lib/store';
import { ConfirmDialog, IconButton, cx } from '../../ui';
import { useTheme } from './theme';
import { isMock } from '../services';
import { useRunningTasks } from '../useTask';

export function Logo() {
  return (
    <span className="logo">
      <svg viewBox="0 0 64 64" width="26" height="26" aria-hidden>
        <rect width="64" height="64" rx="14" fill="var(--accent)" />
        <rect x="14" y="14" width="18" height="18" rx="1.5" fill="none" stroke="var(--bg-surface)" strokeWidth="3.6" />
        <rect x="20" y="20" width="6" height="6" fill="var(--bg-surface)" />
        <rect x="38" y="38" width="10" height="10" fill="#1c1a16" />
        <circle cx="44" cy="22" r="6" fill="var(--marker)" />
      </svg>
      <span className="logo__word display">Mixy</span>
    </span>
  );
}

export function StepRail() {
  const project = useProject((s) => s.project);
  const step = useProject((s) => s.step);
  const setStep = useProject((s) => s.setStep);
  return (
    <nav className="steps" aria-label="Steps">
      <ol>
        {STEPS.map((id, i) => {
          const state = stepState(project, id);
          const current = id === step;
          const ready = stepReady(project, id);
          return (
            <li key={id}>
              <button
                type="button"
                className={cx('steps__item', `is-${state}`, current && 'is-current', !ready && 'is-blocked')}
                aria-current={current ? 'step' : undefined}
                data-step={id}
                title={STEP_COPY[id].label}
                onClick={() => setStep(id)}
              >
                <span className="steps__badge" aria-hidden>
                  {state === 'done' && !current ? <Check size={12} strokeWidth={2.5} /> : <span className="mono">{i + 1}</span>}
                </span>
                <span className="steps__label">{STEP_COPY[id].label}</span>
                <StepMeta id={id} />
                {state === 'attention' && (
                  <span className="steps__flag" aria-label="Needs attention" title="Needs attention" />
                )}
                <span className="sr-only">
                  {state === 'done' ? ' (done)' : state === 'attention' ? ' (needs attention)' : ''}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function StepMeta({ id }: { id: StepId }) {
  const p = useProject((s) => s.project);
  const running = useRunningTasks();
  if (!p) return null;
  // A keyed task (export, PDF) keeps working while the user is on another step: say so on its step.
  const prefix = id === 'export' ? 'export:' : id === 'sheets' ? 'sheets:' : null;
  if (prefix && running.some((k) => k.startsWith(prefix))) {
    return (
      <span className="steps__meta steps__meta--busy mono" title="Working in the background">
        <span className="steps__spinner" aria-hidden />
        <span className="sr-only">working</span>
      </span>
    );
  }
  let text = '';
  if (id === 'footage' && p.videoInfo) text = `${p.videoInfo.durationSec.toFixed(1)}s`;
  if (id === 'frames' && p.sourceFrames.length) text = String(p.sourceFrames.length);
  if (id === 'scan' && p.scannedFrames.length) text = `${p.scannedFrames.length}/${p.sourceFrames.length || '?'}`;
  if (id === 'timeline' && p.timeline) text = `${p.timeline.fps} fps`;
  return text ? <span className="steps__meta mono">{text}</span> : null;
}

export function SaveIndicator() {
  const s = useProject((st) => st.saveState);
  if (s === 'idle') return null;
  return (
    <span className={cx('save', `save--${s}`)} data-testid="save-state" data-state={s} role="status">
      {s === 'error' ? <CloudOff size={13} aria-hidden /> : <Cloud size={13} aria-hidden />}
      {s === 'saving' ? COPY.project.saving : s === 'saved' ? COPY.project.saved : 'Not saved'}
    </span>
  );
}

export function ThemeToggle() {
  const [theme, toggle] = useTheme();
  const label = theme === 'dark' ? 'Switch to paper (light) theme' : 'Switch to lightbox (dark) theme';
  return (
    <IconButton label={label} onClick={toggle} data-testid="theme-toggle" size="sm">
      {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
    </IconButton>
  );
}

export function ProjectSwitcher() {
  const project = useProject((s) => s.project);
  const projects = useProject((s) => s.projects);
  const { openProject, newProject, deleteProject, renameProject } = useProject.getState();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<ProjectSummary | null>(null);
  const [name, setName] = useState(project?.name ?? '');
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => setName(project?.name ?? ''), [project?.name]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!project) return null;
  return (
    <div className="switcher" ref={root}>
      <button
        type="button"
        className="switcher__btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        data-testid="project-switcher"
      >
        <span className="switcher__text">
          <span className="eyebrow">Project</span>
          <span className="switcher__name" data-testid="project-name">{project.name}</span>
        </span>
        <ChevronsUpDown size={14} aria-hidden />
      </button>
      {open && (
        <div className="switcher__pop" role="dialog" aria-label={COPY.project.switch}>
          <label className="switcher__rename">
            <span className="eyebrow">{COPY.project.rename}</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => renameProject(name)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  renameProject(name);
                  (e.target as HTMLInputElement).blur();
                }
              }}
              data-testid="project-rename"
            />
            <span className="switcher__id mono">ID {project.id}</span>
          </label>
          <p className="eyebrow switcher__heading">Projects</p>
          <ul className="switcher__list">
            {projects.map((p) => (
              <li key={p.id} className={cx('switcher__row', p.id === project.id && 'is-active')}>
                <button
                  type="button"
                  className="switcher__open"
                  onClick={() => {
                    void openProject(p.id);
                    setOpen(false);
                  }}
                  aria-current={p.id === project.id ? 'true' : undefined}
                >
                  <span className="switcher__rowname">{p.name}</span>
                  <span className="switcher__rowmeta mono">
                    {p.frames} fr · {p.drawings} drawn · {relTime(p.updatedAt)}
                  </span>
                </button>
                <IconButton label={`${COPY.project.delete}: ${p.name}`} size="sm" onClick={() => setConfirm(p)}>
                  <Trash2 size={14} />
                </IconButton>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="switcher__new"
            onClick={() => {
              void newProject();
              setOpen(false);
            }}
          >
            <Plus size={14} aria-hidden /> {COPY.project.new}
          </button>
        </div>
      )}
      <ConfirmDialog
        open={!!confirm}
        title={confirm ? COPY.project.deleteTitle(confirm.name) : ''}
        body={<p>{COPY.project.deleteBody}</p>}
        confirmLabel={COPY.project.deleteConfirm}
        cancelLabel={COPY.project.deleteCancel}
        danger
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          if (!confirm) return;
          const n = confirm.name;
          void deleteProject(confirm.id).then(() => toast(COPY.project.deleted(n)));
          setOpen(false);
        }}
      />
    </div>
  );
}

function relTime(t: number): string {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

export function Rail() {
  return (
    <header className="rail">
      <div className="rail__top">
        <Logo />
        {isMock ? (
          <span className="rail__tag is-mock" title="Library modules are mocked (?mock=1)">
            mock data
          </span>
        ) : (
          <span className="rail__tag">studio</span>
        )}
      </div>
      <StepRail />
      <div className="rail__bottom">
        <ProjectSwitcher />
        <div className="rail__util">
          <SaveIndicator />
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
