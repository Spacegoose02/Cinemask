import { useQuery } from '@tanstack/react-query';
import { Suspense } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Layout } from './components/Layout';
import { api, hasRole, type AuthStatus, type Role } from './lib/api';
import { useAuth } from './lib/auth';
import { useOnline } from './lib/pwa';
import { HomePage } from './pages/Home';
import { LoginPage } from './pages/Login';
import { SetupPage } from './pages/Setup';
import { InvitePage } from './pages/Invite';
import { ErrorBoundary } from './components/ErrorBoundary';
import { lazyPage } from './lib/lazy';

const ApiDocsPage = lazyPage(() => import('./pages/ApiDocs'), 'ApiDocsPage');
const BooksPage = lazyPage(() => import('./pages/Books'), 'BooksPage');
const MusicPage = lazyPage(() => import('./pages/Music'), 'MusicPage');
const YoutubePage = lazyPage(() => import('./pages/Youtube'), 'YoutubePage');
const CalendarPage = lazyPage(() => import('./pages/Calendar'), 'CalendarPage');
const CollectionDetailPage = lazyPage(() => import('./pages/Collections'), 'CollectionDetailPage');
const CollectionsPage = lazyPage(() => import('./pages/Collections'), 'CollectionsPage');
const DiscoverPage = lazyPage(() => import('./pages/Discover'), 'DiscoverPage');
const ForYouPage = lazyPage(() => import('./pages/ForYou'), 'ForYouPage');
const ListDetailPage = lazyPage(() => import('./pages/Lists'), 'ListDetailPage');
const ListsPage = lazyPage(() => import('./pages/Lists'), 'ListsPage');
const AccountPage = lazyPage(() => import('./pages/Account'), 'AccountPage');
const DownloadsPage = lazyPage(() => import('./pages/Downloads'), 'DownloadsPage');
const GamesPage = lazyPage(() => import('./pages/Games'), 'GamesPage');
const MovieNightsPage = lazyPage(() => import('./pages/MovieNights'), 'MovieNightsPage');
const WrappedPage = lazyPage(() => import('./pages/Wrapped'), 'WrappedPage');
const RequestsPage = lazyPage(() => import('./pages/Requests'), 'RequestsPage');
const LibraryPage = lazyPage(() => import('./pages/Library'), 'LibraryPage');
const LibraryItemPage = lazyPage(() => import('./pages/LibraryItem'), 'LibraryItemPage');
const PersonPage = lazyPage(() => import('./pages/Person'), 'PersonPage');
const MissingPage = lazyPage(() => import('./pages/Missing'), 'MissingPage');
const NoticesPage = lazyPage(() => import('./pages/Notices'), 'NoticesPage');
const LibraryImportPage = lazyPage(() => import('./pages/LibraryImport'), 'LibraryImportPage');
const MonitoredPage = lazyPage(() => import('./pages/Monitored'), 'MonitoredPage');
const SearchPage = lazyPage(() => import('./pages/Search'), 'SearchPage');
const IssuesPage = lazyPage(() => import('./pages/Issues'), 'IssuesPage');
const StoragePage = lazyPage(() => import('./pages/Storage'), 'StoragePage');
const SettingsPage = lazyPage(() => import('./pages/Settings'), 'SettingsPage');
const NowPlayingPage = lazyPage(() => import('./pages/NowPlaying'), 'NowPlayingPage');
const MoviePage = lazyPage(() => import('./pages/TitlePages'), 'MoviePage');
const ShowPage = lazyPage(() => import('./pages/TitlePages'), 'ShowPage');

/** Where to go after signing in: the page they first asked for, if it's one of ours. */
function afterSignIn(state: unknown): string {
  const from = (state as { from?: unknown } | null)?.from;
  return typeof from === 'string' && from.startsWith('/') && !from.startsWith('//') && !from.startsWith('/login') ? from : '/';
}

function RequireRole({ role, children }: { role: Role; children: React.ReactNode }) {
  const { me } = useAuth();
  if (!hasRole(me, role)) return <Navigate to="/" replace />;
  return <>{children}</>;
}

export function App() {
  const { me, loading } = useAuth();
  const location = useLocation();
  const status = useQuery({ queryKey: ['auth-status'], queryFn: () => api<AuthStatus>('/api/auth/status') });
  const online = useOnline();

  // Opened from the home screen with no connection, or the server is down: say so instead of
  // spinning. Queries resume on their own once the connection is back.
  if ((!online && (loading || status.isLoading)) || status.isError) return <Unreachable offline={!online} retry={() => void status.refetch()} />;
  if (loading || status.isLoading) return <div className="p-8 text-muted">Loading…</div>;
  if (status.data?.needsSetup) return location.pathname === '/setup' ? <SetupPage /> : <Navigate to="/setup" replace />;
  if (!me) {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage status={status.data!} />} />
        <Route path="/invite/:code" element={<InvitePage />} />
        {/* Remember where they were going, so a shared link still opens after signing in. */}
        <Route path="*" element={<Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />} />
      </Routes>
    );
  }
  return (
    <Layout>
      <ErrorBoundary resetKey={location.pathname}>
        <Suspense fallback={<div className="p-8 text-muted">Loading…</div>}>
          <Routes>
            <Route path="/login" element={<Navigate to={afterSignIn(location.state)} replace />} />
            <Route path="/invite/:code" element={<Navigate to="/" replace />} />
            <Route path="/" element={<HomePage />} />
            <Route path="/library" element={<LibraryPage />} />
            <Route path="/library/item/:id" element={<LibraryItemPage />} />
            <Route path="/search" element={<SearchPage />} />
            <Route path="/movie/:tmdbId" element={<MoviePage />} />
            <Route path="/tv/:tmdbId" element={<ShowPage />} />
            <Route path="/person/:id" element={<PersonPage />} />
            <Route path="/books" element={<BooksPage />} />
            <Route path="/music" element={<MusicPage />} />
            <Route path="/developer" element={<ApiDocsPage />} />
            <Route path="/calendar" element={<CalendarPage />} />
            <Route path="/discover" element={<DiscoverPage />} />
            <Route path="/for-you" element={<ForYouPage />} />
            <Route path="/lists" element={<ListsPage />} />
            <Route path="/lists/:id" element={<ListDetailPage />} />
            <Route path="/collections" element={<CollectionsPage />} />
            <Route path="/collections/:id" element={<CollectionDetailPage />} />
            <Route path="/requests" element={<RequestsPage />} />
            <Route path="/issues" element={<IssuesPage />} />
            <Route path="/storage" element={<StoragePage />} />
            <Route path="/movie-nights" element={<MovieNightsPage />} />
            <Route path="/games" element={<GamesPage />} />
            <Route path="/wrapped" element={<WrappedPage />} />
            <Route
              path="/monitored"
              element={
                <RequireRole role="manager">
                  <MonitoredPage />
                </RequireRole>
              }
            />
            <Route
              path="/library-import"
              element={
                <RequireRole role="manager">
                  <LibraryImportPage />
                </RequireRole>
              }
            />
            <Route
              path="/notifications"
              element={
                <RequireRole role="manager">
                  <NoticesPage />
                </RequireRole>
              }
            />
            <Route
              path="/missing"
              element={
                <RequireRole role="manager">
                  <MissingPage />
                </RequireRole>
              }
            />
            <Route
              path="/youtube"
              element={
                <RequireRole role="manager">
                  <YoutubePage />
                </RequireRole>
              }
            />
            <Route
              path="/now-playing"
              element={
                <RequireRole role="manager">
                  <NowPlayingPage />
                </RequireRole>
              }
            />
            <Route
              path="/downloads"
              element={
                <RequireRole role="manager">
                  <DownloadsPage />
                </RequireRole>
              }
            />
            <Route path="/account" element={<AccountPage />} />
            <Route
              path="/settings/*"
              element={
                <RequireRole role="admin">
                  <SettingsPage />
                </RequireRole>
              }
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </ErrorBoundary>
    </Layout>
  );
}

function Unreachable({ offline, retry }: { offline: boolean; retry: () => void }) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-4 p-8 text-center">
      <img src="/logo-128.png" alt="" className="h-20 w-20 opacity-80" />
      <h1 className="text-xl font-semibold">{offline ? "You're offline" : "Can't reach Cinemask"}</h1>
      <p className="max-w-sm text-sm text-muted">
        {offline ? 'Cinemask will open as soon as you are back online.' : 'The server is not answering right now. Check that it is running, then try again.'}
      </p>
      {!offline && (
        <button className="btn-primary" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}
