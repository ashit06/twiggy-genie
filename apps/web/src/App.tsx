import { Suspense, lazy } from 'react';
import { BrowserRouter, Link, NavLink, Navigate, Route, Routes } from 'react-router';
import { BagIcon, ChatIcon, PlugIcon, UserIcon } from './components/Icons';
import { LogoMark } from './components/Logo';
import { AuthPage } from './pages/AuthPage';
import { ChatPage } from './pages/ChatPage';
import { AuthProvider, useAuth } from './state/auth';
import { ChatProvider } from './state/chat';
import { GroupProvider } from './state/group';
import { ToastProvider } from './state/toast';
import { DIET_LABEL } from './lib/format';

// Secondary screens load on demand; the chat screen ships in the first chunk.
const ConnectPage = lazy(() => import('./pages/ConnectPage').then((m) => ({ default: m.ConnectPage })));
const OrdersPage = lazy(() => import('./pages/OrdersPage').then((m) => ({ default: m.OrdersPage })));
const OrderDetailPage = lazy(() => import('./pages/OrdersPage').then((m) => ({ default: m.OrderDetailPage })));
const ProfilePage = lazy(() => import('./pages/ProfilePage').then((m) => ({ default: m.ProfilePage })));
const GroupPage = lazy(() => import('./pages/GroupPage').then((m) => ({ default: m.GroupPage })));
const GroupJoinPage = lazy(() => import('./pages/GroupPage').then((m) => ({ default: m.GroupJoinPage })));

function PageFallback() {
  return (
    <div className="center-state" role="status">
      <span className="spinner" aria-hidden="true" />
      <span className="visually-hidden">Loading</span>
    </div>
  );
}

const NAV = [
  { to: '/', label: 'Chat', icon: ChatIcon, end: true },
  { to: '/orders', label: 'Orders', icon: BagIcon, end: false },
  { to: '/profile', label: 'Profile', icon: UserIcon, end: false },
  { to: '/connect', label: 'Connect', icon: PlugIcon, end: false },
];

export function App() {
  return (
    <BrowserRouter>
      <ToastProvider>
        <AuthProvider>
          <Root />
        </AuthProvider>
      </ToastProvider>
    </BrowserRouter>
  );
}

function Root() {
  const { state, retry } = useAuth();
  if (state.status === 'loading') {
    return (
      <div className="center-state full" role="status">
        <LogoMark size={48} />
        <span className="spinner" aria-hidden="true" />
        <p>Warming up the kitchen…</p>
      </div>
    );
  }
  if (state.status === 'error') {
    return (
      <div className="center-state full">
        <LogoMark size={48} />
        <h1>Twiggy is unreachable</h1>
        <p role="alert">{state.message}</p>
        <button type="button" className="btn btn-primary" onClick={retry}>
          Try again
        </button>
      </div>
    );
  }
  if (state.status === 'anon') {
    return (
      <main id="main">
        <Routes>
          <Route path="*" element={<AuthPage />} />
        </Routes>
      </main>
    );
  }
  return (
    <ChatProvider userId={state.profile.user_id}>
      <GroupProvider>
        <Shell />
      </GroupProvider>
    </ChatProvider>
  );
}

function Shell() {
  const { state, logout } = useAuth();
  if (state.status !== 'authed') return null;
  return (
    <div className="shell">
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <header className="topbar">
        <Link to="/" className="brand" aria-label="Twiggy Genie, home">
          <LogoMark />
          <span className="brand-name" aria-hidden="true">
            Twiggy <em>Genie</em>
          </span>
        </Link>
        <nav className="nav" aria-label="Main">
          {NAV.map(({ to, label, icon: Icon, end }) => (
            <NavLink key={to} to={to} end={end}>
              <Icon width={18} height={18} /> {label}
            </NavLink>
          ))}
        </nav>
        <div className="topbar-end">
          <span className="profile-chip">
            {DIET_LABEL[state.profile.diet]} · {state.profile.address.city}
          </span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void logout()}>
            Log out
          </button>
        </div>
      </header>
      <main id="main" className="main" tabIndex={-1}>
        <Suspense fallback={<PageFallback />}>
        <Routes>
          <Route path="/" element={<ChatPage />} />
          <Route path="/orders" element={<OrdersPage />} />
          <Route path="/orders/:id" element={<OrderDetailPage />} />
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="/connect" element={<ConnectPage />} />
          <Route path="/group" element={<GroupPage />} />
          <Route path="/group/:code" element={<GroupJoinPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </Suspense>
      </main>
      <nav className="bottom-nav" aria-label="Main, mobile">
        {NAV.map(({ to, label, icon: Icon, end }) => (
          <NavLink key={to} to={to} end={end}>
            <Icon /> {label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
