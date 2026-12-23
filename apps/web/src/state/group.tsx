import type { GroupResponse } from '@twiggy/contracts';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError } from '../lib/api';
import { useAuth } from './auth';
import { useChat } from './chat';

// B4 group orders. One poller for the whole app: GET /api/group every 3 s,
// only while a group is live (or the group page asks to watch) and the tab
// is visible. A user with no group makes one request at load and nothing
// more. When the shared cart changes, the host's cart panel reloads.

export const GROUP_POLL_MS = 3000;

interface GroupLink {
  groupId: string;
  code: string;
  path: string;
}

interface GroupContextValue {
  /** Null until the first answer. */
  data: GroupResponse | null;
  error: string | null;
  refresh: () => Promise<void>;
  apply: (r: GroupResponse) => void;
  /** The host's share link, if made in this browser session (the server keeps only a hash). */
  link: GroupLink | null;
  setLink: (link: GroupLink) => void;
  /** Keep polling while mounted, even with no group (the join page). */
  watch: () => () => void;
}

const GroupContext = createContext<GroupContextValue | null>(null);
const LINK_KEY = 'twiggy-group-link';

function loadLink(): GroupLink | null {
  try {
    const raw = sessionStorage.getItem(LINK_KEY);
    return raw ? (JSON.parse(raw) as GroupLink) : null;
  } catch {
    return null;
  }
}

export function GroupProvider({ children }: { children: ReactNode }) {
  const { expired } = useAuth();
  const { reloadCart } = useChat();
  const [data, setData] = useState<GroupResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [link, setLinkState] = useState<GroupLink | null>(loadLink);
  const [watchers, setWatchers] = useState(0);
  const cartVersion = useRef<number | null>(null);
  const inFlight = useRef(false);

  const apply = useCallback(
    (r: GroupResponse) => {
      setData(r);
      setError(null);
      // The host's own cart panel shows the shared cart: reload it when the group's cart moves.
      const v = r.group && r.group.role === 'host' ? r.group.cart.version : null;
      if (v !== cartVersion.current) {
        if (cartVersion.current !== null || v !== null) reloadCart();
        cartVersion.current = v;
      }
    },
    [reloadCart],
  );

  const refresh = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      apply(await api.getGroup());
    } catch (e) {
      if (e instanceof ApiError && e.code === 'UNAUTHORIZED') expired();
      else setError(e instanceof ApiError ? e.message : 'Could not load the group.');
    } finally {
      inFlight.current = false;
    }
  }, [apply, expired]);

  useEffect(() => {
    let cancelled = false;
    api
      .getGroup()
      .then((r) => {
        if (!cancelled) apply(r);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        if (e instanceof ApiError && e.code === 'UNAUTHORIZED') expired();
        else setError(e instanceof ApiError ? e.message : 'Could not load the group.');
      });
    return () => {
      cancelled = true;
    };
  }, [apply, expired]);

  const live = Boolean(data?.group) || watchers > 0;
  useEffect(() => {
    if (!live) return;
    const tick = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    const timer = setInterval(tick, GROUP_POLL_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [live, refresh]);

  const setLink = useCallback((l: GroupLink) => {
    sessionStorage.setItem(LINK_KEY, JSON.stringify(l));
    setLinkState(l);
  }, []);

  const watch = useCallback(() => {
    setWatchers((n) => n + 1);
    return () => setWatchers((n) => n - 1);
  }, []);

  const currentLink = link && data?.group && link.groupId === data.group.id ? link : null;
  const value = useMemo(
    () => ({ data, error, refresh, apply, link: currentLink, setLink, watch }),
    [data, error, refresh, apply, currentLink, setLink, watch],
  );
  return <GroupContext.Provider value={value}>{children}</GroupContext.Provider>;
}

export function useGroup(): GroupContextValue {
  const ctx = useContext(GroupContext);
  if (!ctx) throw new Error('useGroup outside GroupProvider');
  return ctx;
}
