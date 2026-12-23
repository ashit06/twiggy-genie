import { SignupRequestSchema } from '@twiggy/contracts';
import { useState, type FormEvent } from 'react';
import { LogoMark } from '../components/Logo';
import { AlertIcon } from '../components/Icons';
import { ProfileFields, allergensFromDraft, budgetFromDraft, emptyDraft, validateDraft, type DraftErrors, type ProfileDraft } from '../components/ProfileFields';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../state/auth';

const ERROR_COPY: Partial<Record<string, string>> = {
  EMAIL_TAKEN: 'An account with this email already exists. Log in instead.',
  INVALID_CREDENTIALS: 'That email and password do not match.',
  RATE_LIMITED: 'Too many attempts. Wait a minute and try again.',
};

export function AuthPage() {
  const [mode, setMode] = useState<'signup' | 'login'>('signup');
  return (
    <div className="auth">
      <section className="auth-hero" aria-labelledby="hero-title">
        <div className="auth-brand">
          <LogoMark size={40} />
          <span className="brand-name">
            Twiggy <em>Genie</em>
          </span>
        </div>
        <h1 id="hero-title">Tell it what you're craving. It checks before it orders.</h1>
        <ul className="hero-points">
          <li>
            <strong>Knows your plate.</strong> Diet and allergies are checked by Twiggy itself, at every step.
          </li>
          <li>
            <strong>Never orders on its own.</strong> You see the total, address and arrival time, then say yes.
          </li>
          <li>
            <strong>Works with your assistant.</strong> Connect Claude, Cursor or any MCP client.
          </li>
        </ul>
        <HeroPlate />
      </section>
      <section className="auth-panel card" aria-label={mode === 'signup' ? 'Create your account' : 'Log in'}>
        <div className="segmented" role="group" aria-label="Account">
          <button type="button" aria-pressed={mode === 'signup'} onClick={() => setMode('signup')}>
            Sign up
          </button>
          <button type="button" aria-pressed={mode === 'login'} onClick={() => setMode('login')}>
            Log in
          </button>
        </div>
        {mode === 'signup' ? <SignupForm /> : <LoginForm />}
      </section>
    </div>
  );
}

function HeroPlate() {
  return (
    <svg className="hero-plate" viewBox="0 0 320 200" aria-hidden="true" focusable="false">
      <ellipse cx="160" cy="178" rx="138" ry="14" fill="#ead9c2" />
      <circle cx="160" cy="104" r="88" fill="#fffcf7" stroke="#e2d2bc" strokeWidth="3" />
      <circle cx="160" cy="104" r="68" fill="#fdebcc" />
      <path d="M104 92c18-26 94-26 112 0-8 30-104 30-112 0z" fill="#e98a15" />
      <circle cx="132" cy="96" r="7" fill="#2e7a32" />
      <circle cx="178" cy="88" r="6" fill="#2e7a32" />
      <circle cx="160" cy="106" r="5" fill="#b0361a" />
      <circle cx="196" cy="102" r="5" fill="#b0361a" />
      <path d="M118 128c24 14 60 14 84 0" stroke="#cdb497" strokeWidth="4" strokeLinecap="round" fill="none" />
      <path d="M150 20c0-10 10-10 10-20M170 24c0-10 10-10 10-20" stroke="#e98a15" strokeWidth="4" strokeLinecap="round" fill="none" />
    </svg>
  );
}

function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div className="notice notice-error" role="alert">
      <AlertIcon />
      <span>{message}</span>
    </div>
  );
}

function SignupForm() {
  const { signedIn } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [draft, setDraft] = useState<ProfileDraft>(emptyDraft);
  const [errors, setErrors] = useState<DraftErrors & { email?: string; password?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const body = {
      email,
      password,
      diet: draft.diet,
      allergens: allergensFromDraft(draft),
      city: draft.city,
      budget: budgetFromDraft(draft),
      ...(draft.address.trim() ? { address_text: draft.address.trim() } : {}),
    };
    const draftErrors: typeof errors = validateDraft(draft);
    const parsed = SignupRequestSchema.safeParse(body);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        if (issue.path[0] === 'email') draftErrors.email = 'Enter a valid email address.';
        if (issue.path[0] === 'password') draftErrors.password = 'Use at least 8 characters.';
      }
    }
    setErrors(draftErrors);
    if (Object.keys(draftErrors).length) return;
    setSubmitting(true);
    try {
      const r = await api.signup(body);
      signedIn(r.profile, r.user.email);
    } catch (err) {
      setFormError(err instanceof ApiError ? (ERROR_COPY[err.code] ?? err.message) : 'Sign up failed. Try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form className="stack" onSubmit={submit} noValidate>
      <div>
        <h2>Create your account</h2>
        <p className="muted small">Takes a minute. Your food profile keeps every order safe for you.</p>
      </div>
      <FormError message={formError} />
      <div className="form-grid">
        <div className="field">
          <label htmlFor="su-email">Email</label>
          <input
            id="su-email"
            className="input"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={errors.email ? true : undefined}
            aria-describedby={errors.email ? 'su-email-error' : undefined}
            required
          />
          {errors.email ? (
            <p className="field-error" id="su-email-error">
              {errors.email}
            </p>
          ) : null}
        </div>
        <div className="field">
          <label htmlFor="su-password">Password</label>
          <input
            id="su-password"
            className="input"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={errors.password ? true : undefined}
            aria-describedby={errors.password ? 'su-password-error' : 'su-password-hint'}
            required
          />
          {errors.password ? (
            <p className="field-error" id="su-password-error">
              {errors.password}
            </p>
          ) : (
            <p className="hint" id="su-password-hint">
              At least 8 characters.
            </p>
          )}
        </div>
      </div>
      <ProfileFields draft={draft} onChange={setDraft} errors={errors} />
      <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
        {submitting ? <span className="spinner" aria-hidden="true" /> : null}
        {submitting ? 'Creating your account…' : 'Create account'}
      </button>
    </form>
  );
}

function LoginForm() {
  const { signedIn } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!email.trim() || !password) {
      setFormError('Enter your email and password.');
      return;
    }
    setSubmitting(true);
    try {
      const r = await api.login({ email: email.trim().toLowerCase(), password });
      signedIn(r.profile, r.user.email);
    } catch (err) {
      setFormError(err instanceof ApiError ? (ERROR_COPY[err.code] ?? err.message) : 'Log in failed. Try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form className="stack" onSubmit={submit} noValidate>
      <div>
        <h2>Welcome back</h2>
        <p className="muted small">Pick up where you left off.</p>
      </div>
      <FormError message={formError} />
      <div className="field">
        <label htmlFor="li-email">Email</label>
        <input id="li-email" className="input" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
      </div>
      <div className="field">
        <label htmlFor="li-password">Password</label>
        <input
          id="li-password"
          className="input"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
      </div>
      <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
        {submitting ? <span className="spinner" aria-hidden="true" /> : null}
        {submitting ? 'Logging in…' : 'Log in'}
      </button>
    </form>
  );
}
