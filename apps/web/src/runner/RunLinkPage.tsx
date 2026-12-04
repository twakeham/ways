import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { post } from '../lib/api';
import { ErrorBox, PageLoading } from '../components/ui';

/** Deep link `/w/:wayId/run?field=value` (or `/ways/.../run`) — always starts a new run, prefilling inputs from the query string. */
export function RunLinkPage({ wayId: resolvedId }: { wayId?: string } = {}) {
  const { wayId: routeId } = useParams();
  const wayId = resolvedId ?? routeId;
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [error, setError] = useState<unknown>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const variables: Record<string, string | string[]> = {};
    for (const key of new Set(params.keys())) {
      const values = params.getAll(key);
      variables[key] = values.length > 1 ? values : values[0];
    }
    post<{ id: string }>(`/ways/${wayId}/runs`, { variables })
      .then((r) => navigate(`/runs/${r.id}`, { replace: true }))
      .catch(setError);
  }, [wayId, params, navigate]);

  if (!error) return <PageLoading />;
  return (
    <div className="mx-auto max-w-lg space-y-3 p-8">
      <h1 className="text-lg font-semibold">Couldn't start this Way</h1>
      <ErrorBox error={error} />
      <Link to={`/w/${wayId}`} className="text-sm text-accent hover:underline">
        Go to the Way
      </Link>
    </div>
  );
}
