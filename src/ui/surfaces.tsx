import { CheckCircle2, AlertCircle, Upload, X } from 'lucide-react';
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { useToasts } from '../lib/store/toasts';
import { Button, IconButton, cx } from './controls';

// ───────────────────────────── Card ─────────────────────────────

export function Card({
  children,
  className,
  title,
  eyebrow,
  action,
  as: As = 'section',
  ...rest
}: {
  children: ReactNode;
  className?: string;
  title?: ReactNode;
  eyebrow?: ReactNode;
  action?: ReactNode;
  as?: 'section' | 'div' | 'article';
} & Record<`data-${string}`, string>) {
  return (
    <As className={cx('card', className)} {...rest}>
      {(title || eyebrow || action) && (
        <header className="card__head">
          <div>
            {eyebrow && <p className="eyebrow">{eyebrow}</p>}
            {title && <h2 className="card__title">{title}</h2>}
          </div>
          {action}
        </header>
      )}
      {children}
    </As>
  );
}

// ───────────────────────────── Stat ─────────────────────────────

export function Stat({
  label,
  value,
  unit,
  tone,
  display,
  testId,
}: {
  label: string;
  value: ReactNode;
  unit?: string;
  tone?: 'warning' | 'danger' | 'success';
  display?: boolean;
  testId?: string;
}) {
  return (
    <div className={cx('stat', tone && `stat--${tone}`)}>
      <span className="eyebrow">{label}</span>
      <span className={cx('stat__value', display ? 'display' : 'mono')} data-testid={testId}>
        {value}
        {unit && <span className="stat__unit">{unit}</span>}
      </span>
    </div>
  );
}

// ───────────────────────────── EmptyState ─────────────────────────────

export function EmptyState({
  title,
  body,
  action,
  icon,
  compact,
}: {
  title: string;
  body: string;
  action?: ReactNode;
  icon?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={cx('empty', compact && 'empty--compact')}>
      {icon && <div className="empty__icon" aria-hidden>{icon}</div>}
      <p className="empty__title display">{title}</p>
      <p className="empty__body">{body}</p>
      {action && <div className="empty__action">{action}</div>}
    </div>
  );
}

// ───────────────────────────── Progress ─────────────────────────────

export function Progress({
  done,
  total,
  phase,
  onCancel,
  label,
}: {
  done: number;
  total: number;
  phase?: string;
  onCancel?: () => void;
  label?: string;
}) {
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  return (
    <div className="progress">
      <div className="progress__meta">
        <span className="progress__phase">{phase ?? 'Working'}</span>
        <span className="progress__num mono">
          {total > 0 ? `${done}/${total} · ${pct}%` : '…'}
        </span>
        {onCancel && (
          <Button size="sm" variant="ghost" onClick={onCancel} className="progress__cancel">
            Cancel
          </Button>
        )}
      </div>
      <div
        className={cx('progress__track', total === 0 && 'is-indeterminate')}
        role="progressbar"
        aria-label={label ?? phase ?? 'Progress'}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={total > 0 ? pct : undefined}
      >
        <span className="progress__fill" style={{ width: total > 0 ? `${pct}%` : undefined }} />
      </div>
    </div>
  );
}

// ───────────────────────────── Dropzone ─────────────────────────────

export function Dropzone({
  accept,
  multiple,
  onFiles,
  title,
  hint,
  browseLabel,
  compact,
  testId,
  icon,
  busy,
}: {
  accept: string;
  multiple?: boolean;
  onFiles: (files: File[]) => void;
  title: string;
  hint: string;
  browseLabel: string;
  compact?: boolean;
  testId?: string;
  icon?: ReactNode;
  busy?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const take = (list: FileList | null) => {
    const files = list ? Array.from(list) : [];
    if (files.length) onFiles(multiple ? files : files.slice(0, 1));
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    depth.current = 0;
    setOver(false);
    take(e.dataTransfer.files);
  };
  return (
    <div
      className={cx('dropzone', over && 'is-over', compact && 'dropzone--compact', busy && 'is-busy')}
      onDragEnter={(e) => {
        e.preventDefault();
        depth.current++;
        setOver(true);
      }}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={() => {
        depth.current = Math.max(0, depth.current - 1);
        if (!depth.current) setOver(false);
      }}
      onDrop={onDrop}
      onClick={(e) => {
        if (e.target === e.currentTarget) input.current?.click();
      }}
    >
      <div className="dropzone__icon" aria-hidden>
        {icon ?? <Upload size={compact ? 18 : 22} strokeWidth={1.5} />}
      </div>
      <div className="dropzone__text">
        <p className={cx('dropzone__title', !compact && 'display')}>{title}</p>
        <p className="dropzone__hint">{hint}</p>
      </div>
      <Button variant={compact ? 'secondary' : 'primary'} size={compact ? 'sm' : 'md'} onClick={() => input.current?.click()} disabled={busy}>
        {browseLabel}
      </Button>
      <input
        ref={input}
        type="file"
        accept={accept}
        multiple={multiple}
        hidden
        data-testid={testId}
        onChange={(e) => {
          take(e.target.files);
          e.target.value = '';
        }}
      />
    </div>
  );
}

// ───────────────────────────── ConfirmDialog ─────────────────────────────

export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  cancelLabel,
  danger,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="dialog"
      aria-labelledby="dialog-title"
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
    >
      <div className="dialog__panel">
        <h2 id="dialog-title" className="dialog__title display">
          {title}
        </h2>
        <div className="dialog__body">{body}</div>
        <div className="dialog__actions">
          <Button variant="secondary" onClick={onClose} autoFocus>
            {cancelLabel}
          </Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            onClick={() => {
              onConfirm();
              onClose();
            }}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </dialog>
  );
}

// ───────────────────────────── Toaster ─────────────────────────────

export function Toaster() {
  const toasts = useToasts((s) => s.toasts);
  const dismiss = useToasts((s) => s.dismiss);
  return (
    <div className="toaster" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={cx('toast', `toast--${t.tone}`)}>
          {t.tone === 'success' && <CheckCircle2 size={16} aria-hidden className="toast__icon" />}
          {t.tone === 'error' && <AlertCircle size={16} aria-hidden className="toast__icon" />}
          <span className="toast__msg">{t.message}</span>
          <IconButton label="Dismiss" size="sm" className="toast__close" onClick={() => dismiss(t.id)}>
            <X size={14} />
          </IconButton>
        </div>
      ))}
    </div>
  );
}

// ───────────────────────────── Callout ─────────────────────────────

export function Callout({ tone = 'neutral', children, icon }: { tone?: 'neutral' | 'warning' | 'danger' | 'success'; children: ReactNode; icon?: ReactNode }) {
  return (
    <div className={cx('callout', `callout--${tone}`)} role={tone === 'danger' ? 'alert' : undefined}>
      {icon && <span className="callout__icon" aria-hidden>{icon}</span>}
      <div>{children}</div>
    </div>
  );
}
