import type { Suggestion } from '../lib/suggestions';

export function SuggestionChips({ chips, onPick, disabled, label }: { chips: Suggestion[]; onPick: (s: Suggestion) => void; disabled: boolean; label: string }) {
  return (
    <ul className="chips" aria-label={label}>
      {chips.map((c) => (
        <li key={c.label}>
          <button type="button" className="chip" disabled={disabled} onClick={() => onPick(c)}>
            {c.label}
          </button>
        </li>
      ))}
    </ul>
  );
}
