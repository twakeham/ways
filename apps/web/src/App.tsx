import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { get } from './lib/api';
import { useSession } from './lib/session';
import { PageLoading } from './components/ui';
import { Layout } from './components/Layout';
import { LoginPage, ForgotPasswordPage, ResetPasswordPage, SetupPage } from './pages/Auth';
import { LibraryPage } from './pages/Library';
import { ReadablePage } from './pages/Readable';
import { WayPage } from './pages/Way';
import { EditorPage } from './editor/EditorPage';
import { RunPage } from './runner/RunPage';
import { RunLinkPage } from './runner/RunLinkPage';
import { PreviewPage, VersionPage } from './runner/PreviewPage';
import { MyRunsPage } from './pages/MyRuns';
import { ReviewsPage, ReviewDetailPage } from './pages/Reviews';
import { AdminPage } from './pages/Admin';
import { ProfilePage } from './pages/Profile';

export function App() {
  const { user, loading } = useSession();
  const location = useLocation();
  const setup = useQuery({ queryKey: ['setup-status'], queryFn: () => get<{ needsSetup: boolean }>('/setup/status'), enabled: !loading && !user });

  if (loading || (!user && setup.isLoading)) return <PageLoading />;

  if (!user) {
    if (setup.data?.needsSetup)
      return (
        <Routes>
          <Route path="*" element={<SetupPage />} />
        </Routes>
      );
    return (
      <Routes>
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="*" element={<LoginPage next={location.pathname + location.search} />} />
      </Routes>
    );
  }

  return (
    <Routes>
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/w/:wayId/edit" element={<EditorPage />} />
      <Route element={<Layout />}>
        <Route path="/" element={<LibraryPage />} />
        <Route path="/folders/:folderId" element={<LibraryPage />} />
        <Route path="/ways/*" element={<ReadablePage />} />
        <Route path="/w/:wayId" element={<WayPage />} />
        <Route path="/w/:wayId/run" element={<RunLinkPage />} />
        <Route path="/w/:wayId/v/:version" element={<VersionPage />} />
        <Route path="/w/:wayId/step/:nodeId" element={<VersionPage />} />
        <Route path="/w/:wayId/preview" element={<PreviewPage />} />
        <Route path="/runs" element={<MyRunsPage />} />
        <Route path="/runs/:runId" element={<RunPage />} />
        <Route path="/reviews" element={<ReviewsPage />} />
        <Route path="/reviews/:reviewId" element={<ReviewDetailPage />} />
        <Route path="/admin/*" element={<AdminPage />} />
        <Route path="/profile" element={<ProfilePage />} />
        <Route path="/login" element={<Navigate to="/" replace />} />
        <Route path="*" element={<div className="p-8 text-slate-500">Page not found.</div>} />
      </Route>
    </Routes>
  );
}
