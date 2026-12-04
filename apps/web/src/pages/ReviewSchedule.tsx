import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CalendarClock } from 'lucide-react';
import { get } from '../lib/api';
import { formatDay } from '../lib/utils';
import { Badge, Card, EmptyState, ErrorBox, PageLoading, Tabs } from '../components/ui';
import { describeInterval } from '../components/folders';
import { ReviewStateBadge, type ReviewState } from './WayDetailsPanel';

interface ScheduleRow {
  id: string;
  title: string;
  folderName: string;
  responsibleType: 'owner' | 'user' | 'group';
  responsibleName: string;
  effectiveMonths: number;
  source: 'way' | 'folder';
  lastApprovedAt: string | null;
  dueAt: string | null;
  state: ReviewState;
  pendingReview: { id: string; kind: string } | null;
}

type Filter = 'all' | 'due_soon' | 'overdue';

/** Admin → Review schedule: every published Way under periodic review, most urgent first. */
export function ReviewSchedule() {
  const q = useQuery({ queryKey: ['review-schedule'], queryFn: () => get<ScheduleRow[]>('/review-schedule') });
  const [filter, setFilter] = useState<Filter>('all');
  if (q.isLoading) return <PageLoading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const rows = q.data ?? [];
  const count = (s: ReviewState) => rows.filter((r) => r.state === s).length;
  const shown = rows.filter((r) => filter === 'all' || r.state === filter);
  return (
    <div>
      <Tabs
        value={filter}
        onChange={setFilter}
        tabs={[
          { value: 'all', label: `All (${rows.length})` },
          { value: 'due_soon', label: `Due soon (${count('due_soon')})` },
          { value: 'overdue', label: `Overdue (${count('overdue')})` },
        ]}
      />
      {!shown.length ? (
        <EmptyState icon={<CalendarClock className="h-12 w-12" />} title={filter === 'all' ? 'No Ways are under periodic review' : 'Nothing here'}>
          {filter === 'all' && <p className="text-sm text-slate-500">Set a default review interval on a folder (Admin → Folders) or on a Way.</p>}
        </EmptyState>
      ) : (
        <Card className="mt-4 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500 dark:bg-slate-800/50">
              <tr>
                <th className="px-3 py-2">Way</th>
                <th className="px-3 py-2">Responsible</th>
                <th className="px-3 py-2">Interval</th>
                <th className="px-3 py-2">Last approved</th>
                <th className="px-3 py-2">Next due</th>
                <th className="px-3 py-2">Status</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id} className="border-t border-slate-200 align-top dark:border-slate-800">
                  <td className="px-3 py-2">
                    <Link to={`/w/${r.id}`} className="font-medium text-accent hover:underline">
                      {r.title}
                    </Link>
                    <div className="text-xs text-slate-500">{r.folderName}</div>
                  </td>
                  <td className="px-3 py-2">
                    {r.responsibleName}
                    <div className="text-xs text-slate-500">{r.responsibleType === 'owner' ? 'Owner' : r.responsibleType === 'group' ? 'Group' : 'Person'}</div>
                  </td>
                  <td className="px-3 py-2">
                    {describeInterval(r.effectiveMonths)}
                    {r.source === 'folder' && <div className="text-xs text-slate-500">Folder default</div>}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">{formatDay(r.lastApprovedAt)}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{formatDay(r.dueAt)}</td>
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap gap-1">
                      <ReviewStateBadge review={r} />
                      {r.pendingReview && (
                        <Link to={`/reviews/${r.pendingReview.id}`}>
                          <Badge color="blue">{r.pendingReview.kind === 'periodic' ? 'Review submitted' : 'Change in review'}</Badge>
                        </Link>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
