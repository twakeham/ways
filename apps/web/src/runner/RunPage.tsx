import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RotateCcw } from 'lucide-react';
import { get, post, errorMessage } from '../lib/api';
import { Badge, Button, ErrorBox, PageLoading, useToast } from '../components/ui';
import { useServerRun, type ServerRun } from './adapters';
import { Runner } from './Runner';

interface RunDetail extends ServerRun {
  wayId: string;
  wayTitle: string;
  version: number;
  latestVersion: number | null;
  userName: string;
}

export function RunPage() {
  const { runId } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['run', runId], queryFn: () => get<RunDetail>(`/runs/${runId}`), staleTime: Infinity });
  const adapter = useServerRun(q.data, () => qc.invalidateQueries({ queryKey: ['runs'] }));
  const [prefill, setPrefill] = useState(true);
  const [starting, setStarting] = useState(false);

  if (q.isLoading) return <PageLoading />;
  if (q.error) return <div className="p-6"><ErrorBox error={q.error} /></div>;
  if (!adapter || !q.data) return null;
  const run = q.data;

  const runAgain = async () => {
    setStarting(true);
    try {
      const r = await post<{ id: string }>(`/ways/${run.wayId}/runs`, prefill ? { prefillFromRunId: run.id } : {});
      qc.invalidateQueries({ queryKey: ['runs'] });
      nav(`/runs/${r.id}`);
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setStarting(false);
    }
  };

  const outdated = run.latestVersion && run.latestVersion > run.version;
  return (
    <Runner
      adapter={adapter}
      title={run.wayTitle}
      onExit={() => nav(`/w/${run.wayId}`)}
      badge={
        <>
          <Badge>v{run.version}</Badge>
          {adapter.status === 'abandoned' && <Badge color="amber">Abandoned</Badge>}
          {!run.isOwner && <Badge color="blue">{run.userName}’s run (read-only)</Badge>}
        </>
      }
      banner={
        outdated && adapter.status === 'in_progress' ? (
          <div className="border-b border-amber-200 bg-amber-50 px-4 py-1.5 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
            A newer version (v{run.latestVersion}) has been published. This run continues on v{run.version}.
          </div>
        ) : undefined
      }
      completion={
        run.isOwner && (
          <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-emerald-200 pt-4 dark:border-emerald-900">
            <Button onClick={runAgain} loading={starting}>
              <RotateCcw className="h-4 w-4" /> Run again
            </Button>
            <label className="flex items-center gap-1.5 text-sm">
              <input type="checkbox" checked={prefill} onChange={(e) => setPrefill(e.target.checked)} /> Prefill my previous answers
            </label>
            <Link to="/" className="ml-auto text-sm text-accent hover:underline">
              Back to library
            </Link>
          </div>
        )
      }
    />
  );
}
