import { useMemo, useState } from 'react';
import type { Lang } from '../core/i18n.ts';
import type { FieldNoteDriftPoint } from '../core/types.ts';

interface DriftSparklineProps {
  points: readonly FieldNoteDriftPoint[];
  lang: Lang;
  compact?: boolean;
}

const PAD_L = 32;
const PAD_R = 12;
const PAD_T = 10;
const PAD_B = 18;
const VB_W = 420;

const LEVEL_COLOR: Record<FieldNoteDriftPoint['level'], string> = {
  GREEN: 'var(--sig-green)',
  AMBER: 'var(--sig-amber)',
  RED: 'var(--sig-red)',
};

export default function DriftSparkline({ points, lang, compact = false }: DriftSparklineProps) {
  const vbH = compact ? 86 : 124;
  const plotW = VB_W - PAD_L - PAD_R;
  const plotH = vbH - PAD_T - PAD_B;

  const yOf = (pct: number): number =>
    PAD_T + ((100 - Math.max(0, Math.min(100, pct))) / 100) * plotH;

  const coords = useMemo(() => {
    if (points.length === 0) return [];
    if (points.length === 1) {
      const p = points[0]!;
      return [{ ...p, index: 0, x: PAD_L + plotW / 2, y: yOf(p.alignmentPct) }];
    }
    const minT = points[0]!.turn;
    const maxT = points[points.length - 1]!.turn;
    const span = Math.max(1, maxT - minT);
    return points.map((p, index) => ({
      ...p,
      index,
      x: PAD_L + ((p.turn - minT) / span) * plotW,
      y: yOf(p.alignmentPct),
    }));
  }, [points, plotW, plotH]);

  // Fold consecutive GREEN turns silently; keep AMBER/RED inflections + latest.
  const { visibleDots, foldedGreen } = useMemo(() => {
    const lastIdx = coords.length - 1;
    const dots = coords.filter(
      (c) => c.level !== 'GREEN' || c.index === lastIdx || coords.length === 1,
    );
    const hidden = Math.max(0, coords.length - dots.length);
    return { visibleDots: dots, foldedGreen: hidden };
  }, [coords]);

  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const activePoint =
    compact || selectedIdx === null
      ? null
      : (coords.find((c) => c.index === selectedIdx) ?? null);

  const polyline = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
  const yAmber = yOf(65);
  const yRed = yOf(40);
  const last = coords[coords.length - 1];

  return (
    <div className={`drift-chart${compact ? ' is-compact' : ''}`}>
      <svg
        viewBox={`0 0 ${VB_W} ${vbH}`}
        className="drift-svg"
        role="img"
        aria-label={
          lang === 'zh'
            ? `对齐率偏航轨迹，共 ${points.length} 轮记录`
            : `Alignment drift trajectory across ${points.length} recorded turns`
        }
      >
        {/* Horizontal hairlines & threshold rails */}
        <line x1={PAD_L} y1={yOf(100)} x2={VB_W - PAD_R} y2={yOf(100)} className="drift-grid" />
        <line x1={PAD_L} y1={yOf(0)} x2={VB_W - PAD_R} y2={yOf(0)} className="drift-grid" />
        <line
          x1={PAD_L}
          y1={yAmber}
          x2={VB_W - PAD_R}
          y2={yAmber}
          className="drift-thresh is-amber"
        />
        <line
          x1={PAD_L}
          y1={yRed}
          x2={VB_W - PAD_R}
          y2={yRed}
          className="drift-thresh is-red"
        />

        <text x={PAD_L - 5} y={yOf(100) + 3} textAnchor="end" className="drift-axis">
          100
        </text>
        <text x={PAD_L - 5} y={yAmber + 3} textAnchor="end" className="drift-axis is-amber">
          65
        </text>
        <text x={PAD_L - 5} y={yRed + 3} textAnchor="end" className="drift-axis is-red">
          40
        </text>
        <text x={PAD_L - 5} y={yOf(0) + 3} textAnchor="end" className="drift-axis">
          0
        </text>

        {coords.length === 0 ? (
          <text
            x={PAD_L + plotW / 2}
            y={PAD_T + plotH / 2 + 3}
            textAnchor="middle"
            className="drift-empty-label"
          >
            {lang === 'zh' ? '暂无偏航采样点' : 'No drift telemetry recorded'}
          </text>
        ) : (
          <>
            {coords.length > 1 ? (
              <polyline points={polyline} fill="none" className="drift-line" />
            ) : null}

            {/* X-axis endpoints */}
            <text x={PAD_L} y={vbH - 3} textAnchor="start" className="drift-axis">
              T{coords[0]!.turn}
            </text>
            {coords.length > 1 && last ? (
              <text x={VB_W - PAD_R} y={vbH - 3} textAnchor="end" className="drift-axis">
                T{last.turn}
              </text>
            ) : null}

            {visibleDots.map((pt) => {
              const isSelected = activePoint?.index === pt.index;
              const isLatest = pt.index === coords.length - 1;
              const r = compact ? (isLatest ? 3.5 : 3) : isSelected ? 5.5 : isLatest ? 4.5 : 4;
              return (
                <g
                  key={`${pt.turn}-${pt.index}`}
                  className={compact ? undefined : 'drift-dot-group'}
                  tabIndex={compact ? undefined : 0}
                  role={compact ? undefined : 'button'}
                  aria-label={
                    compact
                      ? undefined
                      : `T${pt.turn} ${pt.alignmentPct}% ${pt.level}: ${pt.recap}`
                  }
                  onMouseEnter={compact ? undefined : () => setSelectedIdx(pt.index)}
                  onFocus={compact ? undefined : () => setSelectedIdx(pt.index)}
                  onClick={
                    compact
                      ? undefined
                      : () => setSelectedIdx((cur) => (cur === pt.index ? null : pt.index))
                  }
                  onKeyDown={
                    compact
                      ? undefined
                      : (e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedIdx((cur) => (cur === pt.index ? null : pt.index));
                          }
                        }
                  }
                >
                  {!compact ? <circle cx={pt.x} cy={pt.y} r={11} fill="transparent" /> : null}
                  {isSelected ? (
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={r + 3}
                      fill="none"
                      stroke={LEVEL_COLOR[pt.level]}
                      strokeWidth={1}
                      opacity={0.45}
                    />
                  ) : null}
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={r}
                    fill={LEVEL_COLOR[pt.level]}
                    className="drift-dot"
                  />
                </g>
              );
            })}
          </>
        )}
      </svg>

      {!compact && coords.length > 0 ? (
        <div className="drift-meta-bar mono tnum">
          <span>
            {foldedGreen > 0
              ? lang === 'zh'
                ? `已折叠 ${foldedGreen} 轮正常绿灯`
                : `${foldedGreen} GREEN turn${foldedGreen === 1 ? '' : 's'} folded`
              : lang === 'zh'
                ? '全部拐点已展开'
                : 'All inflection points shown'}
          </span>
          <span className="drift-hint">
            {lang === 'zh' ? '点击/悬停节点查看摘要' : 'Click or hover dot for recap'}
          </span>
        </div>
      ) : null}

      {activePoint ? (
        <div className={`drift-callout is-${activePoint.level.toLowerCase()}`} role="status">
          <span className="mono tnum drift-callout-tag">
            T{activePoint.turn} · {activePoint.alignmentPct}% · {activePoint.level}
          </span>
          <p className="drift-callout-recap">{activePoint.recap}</p>
        </div>
      ) : null}
    </div>
  );
}
