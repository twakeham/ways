import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ClipboardList, PlayCircle } from 'lucide-react';
import { get } from '../lib/api';
import { formatDate, timeAgo } from '../lib/utils';
import { Badge, Card, EmptyState, PageLoading, Tabs } from '../components/ui';

export function MyRunsPage() {
  const [tab, setTab] = useState<'in_progress' | 'done'>('in_progress');
  const q = useQuery({ queryKey: ['runs', 'mine'], queryFn: () => get<any[]>('/runs') });
  const list = (q.data ?? []).filter((r) => (tab === 'in_progress' ? r.status === 'in_progress' : r.status !== 'in_progress'));
  return (
    <div className="mx-auto max-w-4xl p-4 md:p-8">
      <h1 className="mb-4 text-2xl font-bold tracking-tight">My runs</h1>
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'in_progress', label: 'In progress' },
          { value: 'done', label: 'Finished' },
        ]}
      />
      <div className="mt-4 space-y-2">
        {q.isLoading && <PageLoading />}
        {!q.isLoading && !list.length && (
          <EmptyState icon={<ClipboardList className="h-12 w-12" />} title={tab === 'in_progress' ? 'Nothing in progress' : 'No finished runs yet'}>
            <Link to="/" className="text-sm text-accent hover:underline">
              Browse the library
            </Link>
          </EmptyState>
        )}
        {list.map((r) => (
          <Link key={r.id} to={`/runs/${r.id}`}>
            <Card className="mb-2 flex items-center gap-3 p-3 hover:border-accent/60">
              <PlayCircle className={r.status === 'in_progress' ? 'h-6 w-6 text-accent' : 'h-6 w-6 text-slate-300'} />
              <div className="min-w-0 flex-1">
                <div className="font-medium">{r.wayTitle}</div>
                <div className="text-xs text-slate-500">
                  {r.status === 'in_progress' ? (
                    <>
                      At <strong>{r.currentStepTitle}</strong> · started {formatDate(r.startedAt)}
                    </>
                  ) : (
                    <>Finished {formatDate(r.completedAt ?? r.updatedAt)}</>
                  )}
                </div>
              </div>
              <Badge>v{r.version}</Badge>
              {r.outcome && <Badge color="green">{r.outcome}</Badge>}
              {r.status === 'abandoned' && <Badge color="amber">Abandoned</Badge>}
              <span className="hidden text-xs text-slate-500 sm:inline">{timeAgo(r.updatedAt)}</span>
            </Card>
          </Link>
        ))}
      </div>
    </div>
  );
}
