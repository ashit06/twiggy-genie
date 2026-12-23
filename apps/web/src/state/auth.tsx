import type { Profile } from '@twiggy/contracts';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, ApiError } from '../lib/api';

type AuthState =
  | { status: 'loading' }
  | { status: 'anon' }
  | { status: 'error'; message: string }
  | { status: 'authed'; profile: Profile; email: string | null };

interface AuthApi {
  state: AuthState;
  signedIn: (profile: Profile, email: string | null) => void;
  setProfile: (profile: Profile) => void;
  logout: () => Promise<void>;
  retry: () => void;
  /** Called when any request answers 401: the session is gone. */
  expired: () => void;
}

const AuthContext = createContext<AuthApi | null>(null);

const EMAIL_KEY = 'twiggy-email';

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api
      .getProfile()
      .then(({ profile }) => {
        if (!cancelled) setState({ status: 'authed', profile, email: sessionStorage.getItem(EMAIL_KEY) });
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        if (e instanceof ApiError && e.code === 'UNAUTHORIZED') setState({ status: 'anon' });
        else setState({ status: 'error', message: e instanceof ApiError ? e.message : 'Could not load your account.' });
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const signedIn = useCallback((profile: Profile, email: string | null) => {
    if (email) sessionStorage.setItem(EMAIL_KEY, email);
    setState({ status: 'authed', profile, email });
  }, []);
  const setProfile = useCallback((profile: Profile) => {
    setState((s) => (s.status === 'authed' ? { ...s, profile } : s));
  }, []);
  const logout = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      sessionStorage.clear();
      setState({ status: 'anon' });
    }
  }, []);
  const retry = useCallback(() => {
    setState({ status: 'loading' });
    setAttempt((n) => n + 1);
  }, []);
  const expired = useCallback(() => setState({ status: 'anon' }), []);

  const value = useMemo(() => ({ state, signedIn, setProfile, logout, retry, expired }), [state, signedIn, setProfile, logout, retry, expired]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthApi {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}

/** The signed-in profile. Only use under the authed part of the tree. */
export function useProfile(): Profile {
  const { state } = useAuth();
  if (state.status !== 'authed') throw new Error('useProfile without a session');
  return state.profile;
}
