import { useState, useSyncExternalStore, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import {
  BrowserRouter,
  Link,
  NavLink,
  Navigate,
  Routes,
  Route,
  useLocation,
} from 'react-router-dom';
import { Bell, LayoutDashboard, History, ArrowUpRight, UserRound, LogOut } from 'lucide-react';
import '@fontsource-variable/manrope';
import './style.css';
import { cache, start, snapshot, subscribe, endSession, explain } from './api';
import { Logo, Loading, Alert } from './shared';
import { Auth } from './Auth';
import { Dashboard, HistoryPage, Detail, Notifications } from './Wallet';
import { Send } from './Send';
import { Profile } from './Profile';
import { Merchant, Checkout } from './Merchant';
import { Operator } from './Operator';
import { Funding } from './Funding';
import { checkoutDestination } from './model';
import './workspaces.css';

const links = [
  ['/', 'Overview', LayoutDashboard],
  ['/send', 'Send money', ArrowUpRight],
  ['/history', 'Activity', History],
  ['/notifications', 'Notifications', Bell],
  ['/profile', 'Profile', UserRound],
] as const;
function App() {
  const auth = useSyncExternalStore(subscribe, snapshot);
  const { pathname, state } = useLocation();
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const workspace = {
      '/funding': 'Add money',
      '/merchant': 'Merchant workspace',
      '/operator': 'Operations',
    }[pathname];
    document.title =
      (auth.status === 'guest'
        ? pathname === '/register'
          ? 'Create account'
          : 'Sign in'
        : (workspace ??
          links.find(([p]) => p === pathname)?.[1] ??
          (pathname.startsWith('/checkout/') ? 'Checkout' : 'Transaction'))) + ' · PayFlow';
    window.scrollTo(0, 0);
    document.querySelector<HTMLElement>('#content')?.focus({ preventScroll: true });
  }, [pathname, auth.status]);
  async function logout() {
    setBusy(true);
    try {
      await endSession();
      setFailure('');
    } catch (error) {
      setFailure(explain(error) + ' Sign-out has not been confirmed.');
    } finally {
      setBusy(false);
    }
  }
  if (auth.status === 'starting')
    return (
      <div className="center">
        <Loading />
      </div>
    );
  if (auth.status === 'guest') return <Auth key={pathname} message={auth.message} />;
  const user = auth.user;
  return (
    <div key={auth.generation}>
      <a className="skip" href="#content">
        Skip to content
      </a>
      <header>
        <div className="bar">
          <Link to="/" aria-label="PayFlow home">
            <Logo />
          </Link>
          <nav aria-label="Wallet">
            {links.map(([path, label, Icon]) => (
              <NavLink key={path} to={path} end={path === '/'}>
                <Icon size={19} />
                {label}
              </NavLink>
            ))}
          </nav>
          <div className="account">
            <Link to="/notifications" className="bell" aria-label="Notifications">
              <Bell size={21} />
            </Link>
            <Link to="/profile" className="avatar" aria-label="My profile">
              {user.fullName.slice(0, 1).toUpperCase()}
            </Link>
            <button
              type="button"
              aria-label="Sign out"
              title="Sign out"
              disabled={busy}
              onClick={logout}
            >
              <LogOut size={19} />
            </button>
          </div>
        </div>
      </header>
      <main id="content" tabIndex={-1} className="page">
        <Alert text={failure} />
        <Routes>
          <Route path="/" element={<Dashboard user={user} />} />
          <Route path="/send" element={<Send />} />
          <Route path="/history" element={<HistoryPage />} />
          <Route path="/history/:id" element={<Detail />} />
          <Route path="/notifications" element={<Notifications />} />
          <Route path="/profile" element={<Profile user={user} />} />
          <Route path="/merchant" element={<Merchant />} />
          <Route path="/funding" element={<Funding />} />
          <Route path="/operator" element={<Operator />} />
          <Route path="/checkout/:id" element={<Checkout user={user} />} />
          <Route
            path="*"
            element={<Navigate to={checkoutDestination(pathname, state) ?? '/'} replace />}
          />
        </Routes>
        <footer>PayFlow simulator · No real money</footer>
      </main>
    </div>
  );
}
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={cache}>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </QueryClientProvider>
);
void start();
