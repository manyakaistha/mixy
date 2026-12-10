import { ChevronDown, Loader2, Minus, Plus } from 'lucide-react';
import {
  forwardRef,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type SelectHTMLAttributes,
} from 'react';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

// ───────────────────────────── Button ─────────────────────────────

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: ReactNode;
  iconRight?: ReactNode;
  loading?: boolean;
  block?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', icon, iconRight, loading, block, className, children, disabled, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      className={cx('btn', `btn--${variant}`, `btn--${size}`, block && 'btn--block', loading && 'is-loading', className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      <span className="btn__inner">
        {icon && <span className="btn__icon" aria-hidden>{icon}</span>}
        {children != null && <span className="btn__label">{children}</span>}
        {iconRight && <span className="btn__icon" aria-hidden>{iconRight}</span>}
      </span>
      {loading && <Loader2 className="btn__spinner" size={16} aria-hidden />}
    </button>
  );
});

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  size?: ButtonSize;
  variant?: 'ghost' | 'secondary';
  pressed?: boolean;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, size = 'md', variant = 'ghost', pressed, className, children, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      className={cx('icon-btn', `icon-btn--${variant}`, `icon-btn--${size}`, pressed && 'is-pressed', className)}
      {...rest}
    >
      {children}
    </button>
  );
});

// ───────────────────────────── SegmentedControl ─────────────────────────────

export interface SegmentOption<T extends string> {
  value: T;
  label: ReactNode;
  title?: string;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  label,
  size = 'md',
  className,
}: {
  options: SegmentOption<T>[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  size?: 'sm' | 'md';
  className?: string;
}) {
  const found = options.findIndex((o) => o.value === value);
  const idx = Math.max(0, found);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (e: KeyboardEvent) => {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const next = (idx + d + options.length) % options.length;
    onChange(options[next].value);
    refs.current[next]?.focus();
  };
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cx('seg', `seg--${size}`, className)}
      style={{ ['--seg-n' as string]: options.length, ['--seg-i' as string]: idx }}
      onKeyDown={onKey}
    >
      {found >= 0 && <span className="seg__pill" aria-hidden />}
      {options.map((o, i) => (
        <button
          key={o.value}
          ref={(el) => {
            refs.current[i] = el;
          }}
          type="button"
          role="radio"
          aria-checked={i === found}
          tabIndex={i === idx ? 0 : -1}
          title={o.title}
          className={cx('seg__opt', i === found && 'is-selected')}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

// ───────────────────────────── NumberField ─────────────────────────────

export interface NumberFieldProps {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  /** decimals shown */
  precision?: number;
  unit?: string;
  /** Visible label; dragging it scrubs the value. */
  label?: string;
  ariaLabel?: string;
  id?: string;
  disabled?: boolean;
  size?: 'sm' | 'md';
  className?: string;
  testId?: string;
}

export function NumberField({
  value,
  onChange,
  min = -Infinity,
  max = Infinity,
  step = 1,
  precision = 0,
  unit,
  label,
  ariaLabel,
  id,
  disabled,
  size = 'md',
  className,
  testId,
}: NumberFieldProps) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const fmt = (n: number) => (Number.isFinite(n) ? n.toFixed(precision) : '');
  const [text, setText] = useState(fmt(value));
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setText(fmt(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, editing, precision]);
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  const round = (n: number) => Number(n.toFixed(precision));
  const commit = (raw: string) => {
    const n = parseFloat(raw.replace(',', '.'));
    if (Number.isFinite(n)) onChange(round(clamp(n)));
    else setText(fmt(value));
  };
  const bump = (d: number) => onChange(round(clamp(value + d)));

  const scrub = useRef<{ x: number; v: number } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    if (disabled) return;
    scrub.current = { x: e.clientX, v: value };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!scrub.current) return;
    const dx = e.clientX - scrub.current.x;
    onChange(round(clamp(scrub.current.v + Math.round(dx / 4) * step * (e.shiftKey ? 10 : 1))));
  };
  const onPointerUp = () => {
    scrub.current = null;
  };

  return (
    <div className={cx('numfield', `numfield--${size}`, disabled && 'is-disabled', className)}>
      {label && (
        <label
          htmlFor={inputId}
          className="numfield__label"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          title="Drag to scrub"
        >
          {label}
        </label>
      )}
      <div className="numfield__box">
        <button type="button" className="numfield__step" tabIndex={-1} aria-hidden disabled={disabled || value <= min} onClick={() => bump(-step)}>
          <Minus size={12} />
        </button>
        <input
          id={inputId}
          className="numfield__input mono"
          inputMode="decimal"
          aria-label={label ? undefined : ariaLabel}
          aria-valuemin={Number.isFinite(min) ? min : undefined}
          aria-valuemax={Number.isFinite(max) ? max : undefined}
          aria-valuenow={value}
          role="spinbutton"
          data-testid={testId}
          disabled={disabled}
          value={text}
          onFocus={(e) => {
            setEditing(true);
            e.target.select();
          }}
          onChange={(e) => setText(e.target.value)}
          onBlur={(e) => {
            setEditing(false);
            commit(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              commit((e.target as HTMLInputElement).value);
              (e.target as HTMLInputElement).select();
            } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              const n = parseFloat(text);
              const base = Number.isFinite(n) ? n : value;
              const next = round(clamp(base + (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1)));
              setText(fmt(next));
              onChange(next);
            } else if (e.key === 'Escape') {
              setText(fmt(value));
              (e.target as HTMLInputElement).blur();
            }
          }}
        />
        {unit && <span className="numfield__unit" aria-hidden>{unit}</span>}
        <button type="button" className="numfield__step" tabIndex={-1} aria-hidden disabled={disabled || value >= max} onClick={() => bump(step)}>
          <Plus size={12} />
        </button>
      </div>
    </div>
  );
}

// ───────────────────────────── Slider ─────────────────────────────

export function Slider({
  value,
  onChange,
  min,
  max,
  step = 1,
  label,
  className,
  disabled,
  valueText,
}: {
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step?: number;
  label: string;
  className?: string;
  disabled?: boolean;
  valueText?: string;
}) {
  const pct = max > min ? ((Math.min(max, Math.max(min, value)) - min) / (max - min)) * 100 : 0;
  return (
    <input
      type="range"
      className={cx('slider', className)}
      aria-label={label}
      aria-valuetext={valueText}
      min={min}
      max={max}
      step={step}
      value={value}
      disabled={disabled}
      style={{ ['--pct' as string]: `${pct}%` }}
      onChange={(e) => onChange(Number(e.target.value))}
    />
  );
}

// ───────────────────────────── Select ─────────────────────────────

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select(
  { className, children, ...rest },
  ref,
) {
  return (
    <div className={cx('select', className)}>
      <select ref={ref} {...rest}>
        {children}
      </select>
      <ChevronDown size={14} className="select__chev" aria-hidden />
    </div>
  );
});

// ───────────────────────────── Toggle ─────────────────────────────

export function Toggle({
  checked,
  onChange,
  label,
  hideLabel,
  disabled,
  testId,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hideLabel?: boolean;
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={hideLabel ? label : undefined}
      disabled={disabled}
      data-testid={testId}
      className={cx('toggle', checked && 'is-on')}
      onClick={() => onChange(!checked)}
    >
      <span className="toggle__track" aria-hidden>
        <span className="toggle__thumb" />
      </span>
      {!hideLabel && <span className="toggle__label">{label}</span>}
    </button>
  );
}

// ───────────────────────────── Field / Group ─────────────────────────────

export function Field({
  label,
  hint,
  htmlFor,
  children,
  inline,
  aside,
}: {
  label: ReactNode;
  hint?: ReactNode;
  htmlFor?: string;
  children: ReactNode;
  inline?: boolean;
  aside?: ReactNode;
}) {
  return (
    <div className={cx('field', inline && 'field--inline')}>
      <div className="field__head">
        {htmlFor ? (
          <label className="field__label" htmlFor={htmlFor}>
            {label}
          </label>
        ) : (
          <span className="field__label">{label}</span>
        )}
        {aside && <span className="field__aside">{aside}</span>}
      </div>
      <div className="field__control">{children}</div>
      {hint && <p className="field__hint">{hint}</p>}
    </div>
  );
}

export function Group({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="group" aria-label={title}>
      <header className="group__head">
        <h2 className="eyebrow">{title}</h2>
        {action}
      </header>
      <div className="group__body">{children}</div>
    </section>
  );
}

export { cx };
