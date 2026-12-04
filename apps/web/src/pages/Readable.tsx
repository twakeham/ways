import { useEffect } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { get } from '../lib/api';
import { ErrorBox, PageLoading } from '../components/ui';
import { LibraryPage } from './Library';
import { WayPage } from './Way';
import { RunLinkPage } from '../runner/RunLinkPage';

interface Resolved {
  kind: 'folder' | 'way';
  id: string;
  path: string;
  rest: string[];
}

/** Readable links: `/ways/{folder path}` shows a folder, `/ways/{folder path}/{way}` a Way and `.../run` starts a run. */
export function ReadablePage() {
  const path = useParams()['*'] ?? '';
  const location = useLocation();
  const nav = useNavigate();
  const q = useQuery({
    queryKey: ['resolve', path.toLowerCase()],
    queryFn: () => get<Resolved>(`/resolve?path=${encodeURIComponent(path)}`),
    placeholderData: keepPreviousData,
    retry: false,
  });
  const r = q.data;
  const canonical = r ? [r.path, ...r.rest].join('/') : null;
  // Old (renamed/moved) or differently-cased links show the current one.
  useEffect(() => {
    if (!q.isPlaceholderData && canonical && canonical !== path.replace(/\/+$/, '')) nav(`/ways/${canonical}${location.search}`, { replace: true });
  }, [canonical, path, location.search, nav, q.isPlaceholderData]);

  if (q.isLoading) return <PageLoading />;
  if (q.error || !r)
    return (
      <div className="mx-auto max-w-lg space-y-3 p-8">
        <h1 className="text-lg font-semibold">Link not found</h1>
        <ErrorBox error={q.error} />
        <Link to="/" className="text-sm text-accent hover:underline">
          Go to the library
        </Link>
      </div>
    );
  if (r.kind === 'folder') return <LibraryPage folderId={r.id} />;
  if (r.rest.length === 0) return <WayPage wayId={r.id} />;
  if (r.rest.length === 1 && r.rest[0] === 'run') return <RunLinkPage key={r.id} wayId={r.id} />;
  return <div className="p-8 text-slate-500">Page not found.</div>;
}
