import { memo, useId, useMemo } from 'react';
import { encodeSheetCode } from '../../core/sheetCode';
import type { SheetLayout, SheetSettings } from '../../core/types';
import { sheets } from '../services';
import { objectUrl } from '../../ui';

/**
 * True-proportion SVG of one printed sheet, drawn from core/layout (the same geometry the PDF writer
 * and the scan reader use). Units are millimetres.
 */
export const SheetPreview = memo(function SheetPreview({
  layout,
  settings,
  sheetIndex,
  sheetCount,
  frameCount,
  projectId,
  projectName,
  frameBlob,
}: {
  layout: SheetLayout;
  settings: SheetSettings;
  sheetIndex: number;
  sheetCount: number;
  frameCount: number;
  projectId: string;
  projectName: string;
  frameBlob: (index: number) => Blob | undefined;
}) {
  const uid = useId().replace(/:/g, '');
  const { pageWidthMm: W, pageHeightMm: H } = layout.geometry;
  const per = layout.cells.length;
  const first = sheetIndex * per;
  const last = Math.min(frameCount, first + per) - 1;

  const matrix = useMemo(() => {
    try {
      return sheets.sheetCodeMatrix(encodeSheetCode({ projectId, sheetIndex, firstFrameIndex: first, frameCount, geometry: layout.geometry }));
    } catch {
      return null;
    }
  }, [projectId, sheetIndex, first, frameCount, layout.geometry]);

  const opacity = settings.sourcePrint === 'full' ? 1 : settings.sourcePrint === 'faded' ? settings.fadedOpacity : 1;
  const fmt = (i: number) => String(i + 1).padStart(4, '0');

  return (
    <svg
      className="sheet-svg"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={`Sheet ${sheetIndex + 1} of ${sheetCount}, ${W} × ${H} mm, frames ${fmt(first)} to ${fmt(Math.max(first, last))}`}
      data-testid="sheet-preview"
    >
      <defs>
        <filter id={`outline-${uid}`} colorInterpolationFilters="sRGB">
          <feColorMatrix type="saturate" values="0" />
          <feConvolveMatrix order="3" kernelMatrix="-1 -1 -1 -1 8 -1 -1 -1 -1" preserveAlpha="true" />
          <feComponentTransfer>
            <feFuncR type="linear" slope="-3" intercept="1" />
            <feFuncG type="linear" slope="-3" intercept="1" />
            <feFuncB type="linear" slope="-3" intercept="1" />
          </feComponentTransfer>
        </filter>
        <pattern id={`hatch-${uid}`} width="3" height="3" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="3" stroke="#d9d3c4" strokeWidth="0.6" />
        </pattern>
      </defs>
      <rect width={W} height={H} fill="#fffefb" />

      {layout.markers.map((m) => {
        const x = m.cx - m.size / 2;
        const y = m.cy - m.size / 2;
        if (m.kind === 'solid') return <rect key={m.corner} x={x} y={y} width={m.size} height={m.size} fill="#111" />;
        const u = m.size / 7;
        return (
          <g key={m.corner}>
            <rect x={x} y={y} width={m.size} height={m.size} fill="#111" />
            <rect x={x + u} y={y + u} width={5 * u} height={5 * u} fill="#fffefb" />
            <rect x={x + 2 * u} y={y + 2 * u} width={3 * u} height={3 * u} fill="#111" />
          </g>
        );
      })}

      {/* sheet code */}
      {matrix ? (
        <g>
          {matrix.flatMap((row, r) =>
            row.map((on, c) =>
              on ? (
                <rect
                  key={`${r}-${c}`}
                  x={layout.code.x + (c * layout.code.width) / matrix.length}
                  y={layout.code.y + (r * layout.code.height) / matrix.length}
                  width={layout.code.width / matrix.length + 0.02}
                  height={layout.code.height / matrix.length + 0.02}
                  fill="#111"
                />
              ) : null,
            ),
          )}
        </g>
      ) : (
        <g>
          <rect {...layout.code} fill={`url(#hatch-${uid})`} stroke="#b9b2a2" strokeWidth="0.3" strokeDasharray="1 1" />
          <text x={layout.code.x + layout.code.width / 2} y={layout.code.y + layout.code.height / 2 + 1} fontSize="2.6" textAnchor="middle" fill="#8a8373" fontFamily="var(--font-mono)">
            code
          </text>
        </g>
      )}

      {/* caption */}
      <g fontFamily="var(--font-ui)" fill="#1c1a16">
        <text x={layout.caption.x} y={layout.caption.y + 5} fontSize="3.6" fontWeight="600">
          {projectName.length > 40 ? `${projectName.slice(0, 39)}…` : projectName}
        </text>
        <text x={layout.caption.x} y={layout.caption.y + 10} fontSize="2.8" fill="#4a4539" fontFamily="var(--font-mono)">
          {`SHEET ${sheetIndex + 1}/${sheetCount} · FRAMES ${fmt(first)}–${fmt(Math.max(first, last))}`}
        </text>
        <text x={layout.caption.x} y={layout.caption.y + 14.2} fontSize="2.4" fill="#7a7364" fontFamily="var(--font-mono)">
          {`MIXY ${projectId} · ${layout.geometry.cellWidthMm}×${layout.geometry.cellHeightMm} MM`}
        </text>
      </g>

      {layout.cells.map((cell) => {
        const idx = first + cell.slot;
        const exists = idx < frameCount;
        const blob = exists ? frameBlob(idx) : undefined;
        return (
          <g key={cell.slot}>
            {exists ? (
              <>
                <rect x={cell.x} y={cell.y} width={cell.width} height={cell.height} fill="#fff" />
                {blob && settings.sourcePrint !== 'blank' && (
                  <image
                    href={objectUrl(blob)}
                    x={cell.x}
                    y={cell.y}
                    width={cell.width}
                    height={cell.height}
                    preserveAspectRatio="xMidYMid slice"
                    opacity={opacity}
                    filter={settings.sourcePrint === 'outline' ? `url(#outline-${uid})` : undefined}
                  />
                )}
                <rect x={cell.x} y={cell.y} width={cell.width} height={cell.height} fill="none" stroke="#1c1a16" strokeWidth="0.25" />
                {settings.showFrameNumbers && (
                  <text
                    x={cell.label.x + 0.4}
                    y={cell.label.y + cell.label.height * 0.78}
                    fontSize={Math.min(2.8, cell.label.height * 0.75)}
                    fontFamily="var(--font-mono)"
                    fill="#4a4539"
                  >
                    {fmt(idx)}
                  </text>
                )}
              </>
            ) : (
              <rect x={cell.x} y={cell.y} width={cell.width} height={cell.height} fill={`url(#hatch-${uid})`} stroke="#d9d3c4" strokeWidth="0.25" strokeDasharray="1.2 1.2" />
            )}
          </g>
        );
      })}
    </svg>
  );
});
