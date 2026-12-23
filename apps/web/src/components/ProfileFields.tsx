import { ALLERGENS, CITIES, DIETS, type Diet, type Profile } from '@twiggy/contracts';
import { DIET_HINT, DIET_LABEL, allergenLabel } from '../lib/format';

export interface ProfileDraft {
  diet: Diet | '';
  allergens: string[];
  custom: string;
  city: string;
  budget: string;
  address: string;
}

export const draftFromProfile = (p: Profile): ProfileDraft => ({
  diet: p.diet,
  allergens: [...p.allergens],
  custom: p.custom_allergens.join(', '),
  city: p.address.city,
  budget: p.budget === null ? '' : String(p.budget),
  address: p.address.text,
});

export const emptyDraft = (): ProfileDraft => ({ diet: '', allergens: [], custom: '', city: 'Bengaluru', budget: '', address: '' });

export type DraftErrors = Partial<Record<'diet' | 'budget' | 'address', string>>;

/** Client-side checks that mirror the contract (BudgetSchema: whole rupees above 0). The server re-checks everything. */
export function validateDraft(d: ProfileDraft): DraftErrors {
  const errors: DraftErrors = {};
  if (!d.diet) errors.diet = 'Pick a diet so Genie never offers something you do not eat.';
  if (d.budget.trim()) {
    const n = Number(d.budget);
    if (!Number.isInteger(n) || n <= 0) errors.budget = 'Use whole rupees above 0, or leave it empty for no budget.';
  }
  if (d.address.length > 300) errors.address = 'Keep the address under 300 characters.';
  return errors;
}

export const allergensFromDraft = (d: ProfileDraft): string[] => [
  ...d.allergens,
  ...d.custom
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
];

export const budgetFromDraft = (d: ProfileDraft): number | null => (d.budget.trim() ? Number(d.budget) : null);

export function ProfileFields({ draft, onChange, errors }: { draft: ProfileDraft; onChange: (d: ProfileDraft) => void; errors: DraftErrors }) {
  const set = <K extends keyof ProfileDraft>(k: K, v: ProfileDraft[K]) => onChange({ ...draft, [k]: v });
  return (
    <div className="stack">
      <fieldset aria-describedby={errors.diet ? 'diet-error' : 'diet-hint'}>
        <legend>Diet</legend>
        <p className="hint" id="diet-hint">
          Genie only shows dishes that fit. Chat can make this stricter, never looser.
        </p>
        <div className="choice-grid">
          {DIETS.map((d) => (
            <label key={d} className="choice">
              <input type="radio" name="diet" value={d} checked={draft.diet === d} onChange={() => set('diet', d)} />
              <strong>{DIET_LABEL[d]}</strong>
              <span>{DIET_HINT[d]}</span>
            </label>
          ))}
        </div>
        {errors.diet ? (
          <p className="field-error" id="diet-error">
            {errors.diet}
          </p>
        ) : null}
      </fieldset>

      <fieldset>
        <legend>Allergies</legend>
        <p className="hint">Dishes with these are blocked at every step, including at checkout.</p>
        <div className="toggle-chips">
          {ALLERGENS.map((a) => (
            <label key={a} className="toggle-chip">
              <input
                type="checkbox"
                checked={draft.allergens.includes(a)}
                onChange={(e) => set('allergens', e.target.checked ? [...draft.allergens, a] : draft.allergens.filter((x) => x !== a))}
              />
              {allergenLabel(a)}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="field">
        <label htmlFor="custom-allergens">Anything else to avoid?</label>
        <input
          id="custom-allergens"
          className="input"
          value={draft.custom}
          onChange={(e) => set('custom', e.target.value)}
          placeholder="e.g. fish, mushroom"
          aria-describedby="custom-hint"
        />
        <p className="hint" id="custom-hint">
          Comma separated. The menu data cannot prove these are absent, so we check dish names and warn you.
        </p>
      </div>

      <div className="form-grid">
        <div className="field">
          <label htmlFor="city">City</label>
          <select id="city" className="select" value={draft.city} onChange={(e) => set('city', e.target.value)}>
            {CITIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="budget">Usual budget (₹)</label>
          <input
            id="budget"
            className="input num"
            inputMode="numeric"
            value={draft.budget}
            onChange={(e) => set('budget', e.target.value.replace(/[^\d]/g, ''))}
            placeholder="No budget"
            aria-invalid={errors.budget ? true : undefined}
            aria-describedby={errors.budget ? 'budget-error' : 'budget-hint'}
          />
          {errors.budget ? (
            <p className="field-error" id="budget-error">
              {errors.budget}
            </p>
          ) : (
            <p className="hint" id="budget-hint">
              Going over warns you; it never blocks an order.
            </p>
          )}
        </div>
      </div>
      <div className="field">
        <label htmlFor="address">Delivery address</label>
        <input
          id="address"
          className="input"
          value={draft.address}
          onChange={(e) => set('address', e.target.value)}
          placeholder="Leave empty to use the city centre"
          aria-invalid={errors.address ? true : undefined}
          maxLength={300}
          autoComplete="street-address"
        />
        {errors.address ? <p className="field-error">{errors.address}</p> : null}
      </div>
    </div>
  );
}
