import { useEffect, useRef, useState } from 'react';
import type { Team } from '../lib/types';
import { oddText } from '../lib/format';
import { UNCONFIRMED_ODDS_TAG } from '../lib/freshness';

export function Crest({ team, size = 21 }: { team: Team; size?: number }) {
  const [failed, setFailed] = useState(false);
  if (!team.logo || failed) {
    const initials = team.abbr.slice(0, 3);
    return (
      <span className="crest-fb" style={{ width: size, height: size, fontSize: size * 0.36 }}>
        {initials}
      </span>
    );
  }
  return (
    <img
      className="crest"
      src={team.logo}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      onError={() => setFailed(true)}
      style={{ width: size, height: size }}
    />
  );
}

export function OddButton({
  label,
  value,
  selected,
  disabled,
  onPick,
  big,
  edge,
  unconfirmed,
}: {
  label: string;
  value: number | null;
  selected: boolean;
  disabled?: boolean;
  onPick: () => void;
  big?: boolean;
  edge?: number | null;
  /** The feed has not confirmed these odds: mark them and keep them pickable. */
  unconfirmed?: boolean;
}) {
  const prev = useRef<number | null>(value);
  const [flash, setFlash] = useState<'up' | 'down' | null>(null);

  useEffect(() => {
    const before = prev.current;
    if (before !== null && value !== null && before !== value) {
      setFlash(value > before ? 'up' : 'down');
      const t = window.setTimeout(() => setFlash(null), 900);
      prev.current = value;
      return () => window.clearTimeout(t);
    }
    prev.current = value;
    return undefined;
  }, [value]);

  return (
    <button
      type="button"
      className={[
        'odd',
        big ? 'big' : '',
        selected ? 'sel' : '',
        disabled || value === null ? 'dis' : '',
        unconfirmed ? 'unco' : '',
        flash ? `flash-${flash}` : '',
      ]
        .filter(Boolean)
        .join(' ')}
      onClick={(e) => {
        e.stopPropagation();
        onPick();
      }}
      disabled={disabled || value === null}
      aria-pressed={selected}
      aria-label={
        unconfirmed ? `${label} ${oddText(value)} — ${UNCONFIRMED_ODDS_TAG.toLowerCase()}` : undefined
      }
    >
      <span className="odd__k">{label}</span>
      <span className="odd__v">{oddText(value)}</span>
      {edge !== null && edge !== undefined && edge > 0 && (
        <span className="odd__edge">+{Math.round(edge * 100)}% valor</span>
      )}
    </button>
  );
}

export function ProbBar({
  probs,
  showLegend,
}: {
  probs: { home: number; draw: number; away: number } | null;
  showLegend?: boolean;
}) {
  if (!probs) return null;
  const pct = (v: number) => Math.max(2, Math.round(v * 100));
  return (
    <div>
      {showLegend && (
        <div className="pbar-legend">
          <span>1 · {pct(probs.home)}%</span>
          <span>X · {pct(probs.draw)}%</span>
          <span>2 · {pct(probs.away)}%</span>
        </div>
      )}
      <div className="pbar" aria-hidden="true">
        <i className="p1" style={{ width: `${pct(probs.home)}%` }} />
        <i className="px" style={{ width: `${pct(probs.draw)}%` }} />
        <i className="p2" style={{ width: `${pct(probs.away)}%` }} />
      </div>
    </div>
  );
}

export function SourceTag({ tag }: { tag: 'REAL' | 'DERIVADO' | 'AO VIVO' | null }) {
  if (!tag) return null;
  const cls = tag === 'AO VIVO' ? 'tag live' : tag === 'REAL' ? 'tag real' : 'tag';
  return <span className={cls}>{tag}</span>;
}

export function FormPills({ form }: { form: string | null }) {
  if (!form) return null;
  const pills = form
    .toUpperCase()
    .slice(0, 5)
    .split('')
    .map((c) => (c === 'W' ? 'V' : c === 'D' ? 'E' : 'D'))
    .reverse();
  return (
    <div className="form-row">
      {pills.map((p, i) => (
        <span key={`${p}-${i}`} className={`form-pill ${p}`}>
          {p}
        </span>
      ))}
    </div>
  );
}
