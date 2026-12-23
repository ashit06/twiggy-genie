import type { ProfileUpdate } from '@twiggy/contracts';
import { useState, type FormEvent } from 'react';
import { AlertIcon } from '../components/Icons';
import { ProfileFields, allergensFromDraft, budgetFromDraft, draftFromProfile, validateDraft, type DraftErrors, type ProfileDraft } from '../components/ProfileFields';
import { api, ApiError } from '../lib/api';
import { useAuth, useProfile } from '../state/auth';
import { useToast } from '../state/toast';

export function ProfilePage() {
  const profile = useProfile();
  const { setProfile, expired } = useAuth();
  const toast = useToast();
  const [draft, setDraft] = useState<ProfileDraft>(() => draftFromProfile(profile));
  const [errors, setErrors] = useState<DraftErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const original = draftFromProfile(profile);
  const dirty = JSON.stringify(draft) !== JSON.stringify(original);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const errs = validateDraft(draft);
    setErrors(errs);
    if (Object.keys(errs).length || !draft.diet) return;
    const update: ProfileUpdate = {
      diet: draft.diet,
      allergens: allergensFromDraft(draft),
      budget: budgetFromDraft(draft),
      city: draft.city,
    };
    // A new city moves the address to its centre unless a new address is typed too.
    const cityChanged = draft.city !== original.city;
    const addressChanged = draft.address.trim() !== original.address;
    if (draft.address.trim() && (addressChanged || !cityChanged)) update.address_text = draft.address.trim();
    setSaving(true);
    try {
      const r = await api.updateProfile(update);
      setProfile(r.profile);
      setDraft(draftFromProfile(r.profile));
      toast('Profile saved. Genie uses it from your next message.');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHORIZED') return expired();
      setFormError(err instanceof ApiError ? err.message : 'Could not save. Try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Your food profile</h1>
          <p>Genie reads this before every search and Twiggy checks it again at checkout. Loosening a rule only happens here, never in chat.</p>
        </div>
      </div>
      <form className="card card-pad stack" onSubmit={submit} noValidate aria-label="Food profile">
        {formError ? (
          <div className="notice notice-error" role="alert">
            <AlertIcon />
            <span>{formError}</span>
          </div>
        ) : null}
        <ProfileFields draft={draft} onChange={setDraft} errors={errors} />
        <div className="row profile-actions">
          <button type="submit" className="btn btn-primary" disabled={saving || !dirty}>
            {saving ? 'Saving…' : 'Save changes'}
          </button>
          {dirty ? (
            <button type="button" className="btn btn-ghost" onClick={() => setDraft(original)}>
              Discard
            </button>
          ) : (
            <span className="muted small">All changes saved.</span>
          )}
        </div>
      </form>
    </div>
  );
}
