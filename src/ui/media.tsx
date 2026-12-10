import { memo, type CSSProperties, type ReactNode } from 'react';
import { cx } from './controls';

// Object URLs are cached per Blob and revoked once the Blob is garbage-collected.
const urls = new WeakMap<Blob, string>();
const registry =
  typeof FinalizationRegistry !== 'undefined' ? new FinalizationRegistry<string>((u) => URL.revokeObjectURL(u)) : null;

export function objectUrl(blob: Blob): string {
  let u = urls.get(blob);
  if (!u) {
    u = URL.createObjectURL(blob);
    urls.set(blob, u);
    registry?.register(blob, u);
  }
  return u;
}

export function useObjectUrl(blob: Blob | null | undefined): string | null {
  return blob ? objectUrl(blob) : null;
}

export interface FrameThumbProps {
  blob?: Blob | null;
  index: number;
  aspect: number;
  selected?: boolean;
  disabled?: boolean;
  missing?: boolean;
  badge?: ReactNode;
  className?: string;
  style?: CSSProperties;
  fresh?: boolean;
}

/** A frame as a little print: 1px border, raised paper, mono frame number. */
export const FrameThumb = memo(function FrameThumb({
  blob,
  index,
  aspect,
  selected,
  disabled,
  missing,
  badge,
  className,
  style,
  fresh,
}: FrameThumbProps) {
  const url = useObjectUrl(blob);
  return (
    <figure
      className={cx(
        'thumb',
        selected && 'is-selected',
        disabled && 'is-disabled',
        (missing || !url) && 'is-missing',
        fresh && 'is-fresh',
        className,
      )}
      style={style}
    >
      <div className="thumb__img" style={{ aspectRatio: String(aspect) }}>
        {url && !missing && <img src={url} alt="" draggable={false} loading="lazy" decoding="async" />}
      </div>
      <figcaption className="thumb__cap">
        <span className="mono">{String(index + 1).padStart(4, '0')}</span>
        {badge}
      </figcaption>
    </figure>
  );
});
