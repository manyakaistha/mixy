import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { MarkerCorner, Point } from '../../core/types';

export const CORNER_LABEL: Record<MarkerCorner, string> = {
  tl: 'Top-left',
  tr: 'Top-right',
  br: 'Bottom-right',
  bl: 'Bottom-left',
};
const ORDER: MarkerCorner[] = ['tl', 'tr', 'br', 'bl'];

export function defaultCorners(w: number, h: number): Record<MarkerCorner, Point> {
  const ix = w * 0.12;
  const iy = h * 0.1;
  return { tl: { x: ix, y: iy }, tr: { x: w - ix, y: iy }, br: { x: w - ix, y: h - iy }, bl: { x: ix, y: h - iy } };
}

/**
 * Manual registration: the scan with four draggable handles, one per printed corner marker.
 * Pointer drag or arrow keys (Shift = ×10). Coordinates are image pixels.
 */
export function CornerEditor({
  src,
  width,
  height,
  corners,
  onChange,
}: {
  src: string;
  width: number;
  height: number;
  corners: Record<MarkerCorner, Point>;
  onChange: (c: Record<MarkerCorner, Point>) => void;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<MarkerCorner | null>(null);
  const r = Math.max(width, height) / 70;

  const toImage = (e: PointerEvent) => {
    const m = svg.current?.getScreenCTM();
    if (!m) return null;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    return { x: Math.min(width, Math.max(0, p.x)), y: Math.min(height, Math.max(0, p.y)) };
  };
  const move = (c: MarkerCorner, p: Point) => onChange({ ...corners, [c]: p });

  const onKey = (c: MarkerCorner) => (e: KeyboardEvent) => {
    const step = (Math.max(width, height) / 500) * (e.shiftKey ? 10 : 1);
    const d: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const v = d[e.key];
    if (!v) return;
    e.preventDefault();
    const p = corners[c];
    move(c, { x: Math.min(width, Math.max(0, p.x + v[0] * step)), y: Math.min(height, Math.max(0, p.y + v[1] * step)) });
  };

  const poly = ORDER.map((c) => `${corners[c].x},${corners[c].y}`).join(' ');

  return (
    <svg
      ref={svg}
      className="corner-editor"
      viewBox={`0 0 ${width} ${height}`}
      data-testid="corner-editor"
      onPointerMove={(e) => {
        if (!drag) return;
        const p = toImage(e);
        if (p) move(drag, p);
      }}
      onPointerUp={() => setDrag(null)}
      onPointerLeave={() => setDrag(null)}
    >
      <image href={src} width={width} height={height} />
      <polygon points={poly} className="corner-editor__quad" strokeWidth={r / 5} />
      {ORDER.map((c) => {
        const p = corners[c];
        return (
          <g
            key={c}
            className={`corner-editor__handle${drag === c ? ' is-drag' : ''}`}
            transform={`translate(${p.x} ${p.y})`}
            tabIndex={0}
            role="button"
            aria-label={`${CORNER_LABEL[c]} marker at ${Math.round(p.x)}, ${Math.round(p.y)}. Drag, or use arrow keys to move.`}
            data-corner={c}
            onPointerDown={(e) => {
              e.preventDefault();
              (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
              setDrag(c);
            }}
            onPointerMove={(e) => {
              if (drag !== c) return;
              const q = toImage(e);
              if (q) move(c, q);
            }}
            onPointerUp={() => setDrag(null)}
            onKeyDown={onKey(c)}
          >
            <circle r={r * 2.2} className="corner-editor__halo" />
            <circle r={r} className="corner-editor__dot" strokeWidth={r / 4} />
            <line x1={-r * 0.55} x2={r * 0.55} strokeWidth={r / 6} className="corner-editor__cross" />
            <line y1={-r * 0.55} y2={r * 0.55} strokeWidth={r / 6} className="corner-editor__cross" />
            <text
              y={c.startsWith('t') ? -r * 1.6 : r * 2.6}
              textAnchor="middle"
              fontSize={r * 1.3}
              className="corner-editor__label"
            >
              {c.toUpperCase()}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
