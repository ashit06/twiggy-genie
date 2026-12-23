import type { VegType } from '@twiggy/contracts';
import { VEG_TYPE_LABEL } from '../lib/format';

/** The familiar Indian food mark (square with dot or triangle), always with a text label. */
export function DietMark({ type, compact = false }: { type: VegType; compact?: boolean }) {
  return (
    <span className={`diet diet-${type}`}>
      <svg className="diet-mark" viewBox="0 0 14 14" aria-hidden="true" focusable="false">
        <rect x="0.75" y="0.75" width="12.5" height="12.5" rx="2" fill="#fff" stroke="currentColor" strokeWidth="1.5" />
        {type === 'nonveg' ? <path d="M7 3.4l3.4 6.2H3.6z" fill="currentColor" /> : <circle cx="7" cy="7" r="3.1" fill="currentColor" />}
      </svg>
      <span className={compact ? 'visually-hidden' : undefined}>{VEG_TYPE_LABEL[type]}</span>
    </span>
  );
}

export function JainBadge() {
  return <span className="jain">Jain</span>;
}

export function Spice({ level }: { level: number }) {
  return (
    <span className="spice" title={`Spice ${level} of 5`}>
      <span className="visually-hidden">Spice {level} of 5</span>
      {[1, 2, 3, 4, 5].map((n) => (
        <i key={n} className={n <= level ? 'on' : undefined} aria-hidden="true" />
      ))}
    </span>
  );
}
