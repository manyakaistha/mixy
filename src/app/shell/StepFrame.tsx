import type { ReactNode } from 'react';
import { cx } from '../../ui';

/**
 * The page for one step: serif title + lede, the canvas (the work), and the inspector
 * (settings) with a sticky footer for the live summary and the primary action.
 */
export function StepFrame({
  index,
  title,
  lede,
  canvas,
  inspector,
  footer,
  headerAside,
  canvasClassName,
}: {
  index: number;
  title: string;
  lede: string;
  canvas: ReactNode;
  inspector?: ReactNode;
  footer?: ReactNode;
  headerAside?: ReactNode;
  canvasClassName?: string;
}) {
  return (
    <div className={cx('step', !inspector && !footer && 'step--wide')}>
      <section className="step__main" aria-labelledby="step-title">
        <header className="step__head">
          <div>
            <p className="step__num mono" aria-hidden>
              {String(index + 1).padStart(2, '0')} / 06
            </p>
            <h1 id="step-title" className="step__title display">
              {title}
            </h1>
            <p className="step__lede">{lede}</p>
          </div>
          {headerAside && <div className="step__aside">{headerAside}</div>}
        </header>
        <div className={cx('step__canvas', canvasClassName)}>{canvas}</div>
      </section>
      {(inspector || footer) && (
        <aside className="inspector" aria-label={`${title} settings`}>
          <div className="inspector__body">{inspector}</div>
          {footer && <div className="inspector__footer">{footer}</div>}
        </aside>
      )}
    </div>
  );
}

/** Live summary line(s) in the inspector footer. */
export function Summary({ children }: { children: ReactNode }) {
  return <div className="summary">{children}</div>;
}
