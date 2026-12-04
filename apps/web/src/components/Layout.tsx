import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, BookOpen, CheckSquare, ClipboardList, LogOut, Moon, Settings, Sun, User } from 'lucide-react';
import { get, patch, post } from '../lib/api';
import { applyTheme, useSession } from '../lib/session';
import { cn, formatDay, timeAgo } from '../lib/utils';
import { Button } from './ui';

export function Brand({ className }: { className?: string }) {
  const { settings } = useSession();
  return (
    <Link to="/" className={cn('flex items-center gap-2 font-semibold', className)}>
      {settings.logoUrl ? (
        <img src={settings.logoUrl} alt="" className="h-7 max-w-[120px] object-contain" />
      ) : (
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent text-accent-fg">
          <svg viewBox="0 0 32 32" className="h-5 w-5" aria-hidden>
            <path d="M8 10h8v5h8v7" stroke="currentColor" strokeWidth="3" fill="none" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      )}
      <span>{settings.appName}</span>
    </Link>
  );
}

interface Notification {
  id: string;
  type: string;
  payload: any;
  readAt: string | null;
  createdAt: string;
}

function describe(n: Notification): { text: string; href: string } {
  const p = n.payload;
  switch (n.type) {
    case 'review_submitted':
      return {
        text:
          p.kind === 'settings'
            ? `${p.byName} proposed new review settings for “${p.wayTitle}”`
            : p.kind === 'periodic'
              ? `${p.byName} submitted the periodic review of “${p.wayTitle}”`
              : `${p.byName} submitted “${p.wayTitle}” for review`,
        href: `/reviews/${p.reviewId}`,
      };
    case 'review_approved':
      return {
        text: p.direct
          ? p.kind === 'settings'
            ? `${p.byName} changed the review settings for “${p.wayTitle}”`
            : p.signedOff
              ? `${p.byName} signed off the periodic review of “${p.wayTitle}”`
              : `${p.byName} published “${p.wayTitle}” as v${p.version} (no review needed)`
          : p.kind === 'settings'
            ? `${p.byName} approved the new review settings for “${p.wayTitle}”`
            : p.signedOff
              ? `${p.byName} signed off the periodic review of “${p.wayTitle}”`
              : `${p.byName} approved “${p.wayTitle}” — published as v${p.version}`,
        href: `/w/${p.wayId}`,
      };
    case 'review_rejected':
      return { text: `${p.byName} requested changes to “${p.wayTitle}”: ${p.comment}`, href: `/w/${p.wayId}` };
    case 'review_due':
      return {
        text: p.overdue
          ? `The periodic review of “${p.wayTitle}” is overdue (was due ${formatDay(p.dueAt)})`
          : `The periodic review of “${p.wayTitle}” is due ${formatDay(p.dueAt)}`,
        href: `/w/${p.wayId}`,
      };
    case 'lock_broken':
      return { text: `${p.byName} took over editing of “${p.wayTitle}”`, href: `/w/${p.wayId}` };
    default:
      return { text: n.type, href: '/' };
  }
}

function Notifications() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const qc = useQueryClient();
  const nav = useNavigate();
  const q = useQuery({ queryKey: ['notifications'], queryFn: () => get<{ items: Notification[]; unread: number }>('/notifications'), refetchInterval: 30_000 });
  useEffect(() => {
    const onDoc = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);
  const unread = q.data?.unread ?? 0;
  return (
    <div className="relative" ref={ref}>
      <Button variant="ghost" size="icon" aria-label={`Notifications (${unread} unread)`} onClick={() => setOpen((o) => !o)} className="relative">
        <Bell className="h-4 w-4" />
        {unread > 0 && <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white">{unread}</span>}
      </Button>
      {open && (
        <div className="absolute right-0 z-40 mt-2 w-80 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2 dark:border-slate-800">
            <span className="text-sm font-semibold">Notifications</span>
            {unread > 0 && (
              <button
                className="text-xs text-accent hover:underline"
                onClick={async () => {
                  await post('/notifications/read-all');
                  qc.invalidateQueries({ queryKey: ['notifications'] });
                }}
              >
                Mark all read
              </button>
            )}
          </div>
          <div className="max-h-96 overflow-y-auto">
            {!q.data?.items.length && <p className="p-4 text-center text-sm text-slate-500">Nothing yet.</p>}
            {q.data?.items.map((n) => {
              const d = describe(n);
              return (
                <button
                  key={n.id}
                  className={cn('block w-full border-b border-slate-100 px-3 py-2 text-left text-sm hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800', !n.readAt && 'bg-accent/5')}
                  onClick={async () => {
                    setOpen(false);
                    if (!n.readAt) await post(`/notifications/${n.id}/read`);
                    qc.invalidateQueries({ queryKey: ['notifications'] });
                    nav(d.href);
                  }}
                >
                  <div className={cn(!n.readAt && 'font-medium')}>{d.text}</div>
                  <div className="text-xs text-slate-400">{timeAgo(n.createdAt)}</div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

export function ThemeToggle() {
  const { user, refresh } = useSession();
  const dark = document.documentElement.classList.contains('dark');
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label="Toggle dark mode"
      onClick={async () => {
        const theme = dark ? 'light' : 'dark';
        applyTheme(theme);
        localStorage.setItem('ways-theme', theme);
        if (user) {
          await patch('/auth/me', { theme });
          await refresh();
        }
      }}
    >
      {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
    </Button>
  );
}

export function Layout() {
  const { user, isAdmin, isApprover, isAuthor, canManageFolders } = useSession();
  const qc = useQueryClient();
  const reviews = useQuery({
    queryKey: ['reviews', 'pending-count'],
    queryFn: () => get<any[]>('/reviews?status=pending'),
    enabled: isApprover || isAuthor,
    refetchInterval: 30_000,
  });
  // Approvers: reviews awaiting their decision (they can't approve their own). Authors: their own
  // submissions still waiting for a reviewer.
  const pending = (reviews.data ?? []).filter((r) => r.status === 'pending' && r.submittedById !== user?.id).length;
  const mineWaiting = (reviews.data ?? []).filter((r) => r.status === 'pending' && r.submittedById === user?.id).length;
  const reviewBadge =
    isApprover && pending > 0
      ? { count: pending, cls: 'bg-accent text-accent-fg', title: `${pending} awaiting your review` }
      : mineWaiting > 0
        ? { count: mineWaiting, cls: 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200', title: `${mineWaiting} of your submissions awaiting review` }
        : null;
  const link = ({ isActive }: { isActive: boolean }) =>
    cn('flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm font-medium', isActive ? 'bg-accent/10 text-accent' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800');

  return (
    <div className="flex h-full flex-col">
      <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-4 border-b border-slate-200 bg-white/90 px-4 backdrop-blur dark:border-slate-800 dark:bg-slate-900/90">
        <Brand />
        <nav className="flex items-center gap-1 overflow-x-auto">
          <NavLink to="/" end className={link}>
            <BookOpen className="h-4 w-4" /> <span className="hidden sm:inline">Library</span>
          </NavLink>
          <NavLink to="/runs" className={link}>
            <ClipboardList className="h-4 w-4" /> <span className="hidden sm:inline">My runs</span>
          </NavLink>
          {(isApprover || isAuthor) && (
            <NavLink to="/reviews" className={link} title={reviewBadge?.title}>
              <CheckSquare className="h-4 w-4" /> <span className="hidden sm:inline">Reviews</span>
              {reviewBadge && (
                <span className={cn('rounded-full px-1.5 text-[10px] font-bold', reviewBadge.cls)} aria-label={reviewBadge.title}>
                  {reviewBadge.count}
                </span>
              )}
            </NavLink>
          )}
          {(isAdmin || canManageFolders) && (
            <NavLink to="/admin" className={link}>
              <Settings className="h-4 w-4" /> <span className="hidden sm:inline">{isAdmin ? 'Admin' : 'Folders'}</span>
            </NavLink>
          )}
        </nav>
        <div className="ml-auto flex items-center gap-1">
          <Notifications />
          <ThemeToggle />
          <NavLink to="/profile" className={link} title="Profile">
            <User className="h-4 w-4" /> <span className="hidden md:inline">{user?.name}</span>
          </NavLink>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Sign out"
            title="Sign out"
            onClick={async () => {
              await post('/auth/logout');
              qc.clear();
              window.location.href = '/';
            }}
          >
            <LogOut className="h-4 w-4" />
          </Button>
        </div>
      </header>
      <main className="min-h-0 flex-1 overflow-auto">
        <Outlet />
      </main>
    </div>
  );
}
