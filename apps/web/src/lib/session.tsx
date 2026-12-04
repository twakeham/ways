import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Role } from '@ways/schema';
import { get } from './api';
import { contrastFg, hexToRgb } from './utils';

export interface Me {
  id: string;
  email: string;
  name: string;
  roles: Role[];
  groupIds: string[];
  theme: 'system' | 'light' | 'dark';
  /** Can create/edit Ways in at least one folder (Author role, or a folder grant). */
  canAuthor?: boolean;
  /** Owns or manages at least one folder (or is an admin). */
  canManageFolders?: boolean;
}

export interface PublicSettings {
  appName: string;
  accentColor: string;
  logoUrl: string | null;
}

interface Session {
  user: Me | null;
  loading: boolean;
  settings: PublicSettings;
  refresh: () => Promise<void>;
  isAdmin: boolean;
  /** Can create/edit Ways somewhere — via the Author role or a folder grant. */
  isAuthor: boolean;
  isApprover: boolean;
  canManageFolders: boolean;
}

const Ctx = createContext<Session>(null as any);
export const useSession = () => useContext(Ctx);

const DEFAULT_SETTINGS: PublicSettings = { appName: 'Ways', accentColor: '#4f46e5', logoUrl: null };

export function applyTheme(theme: string) {
  const dark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ['me'], queryFn: () => get<{ user: Me | null }>('/auth/me') });
  const settings = useQuery({ queryKey: ['settings-public'], queryFn: () => get<PublicSettings>('/settings/public') });
  const user = me.data?.user ?? null;
  const s = settings.data ?? DEFAULT_SETTINGS;

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--accent', hexToRgb(s.accentColor));
    root.style.setProperty('--accent-fg', contrastFg(s.accentColor));
    document.title = s.appName;
  }, [s.accentColor, s.appName]);

  useEffect(() => {
    const theme = user?.theme ?? localStorage.getItem('ways-theme') ?? 'system';
    applyTheme(theme);
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => applyTheme(theme);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [user?.theme]);

  const roles = user?.roles ?? [];
  const isAdmin = roles.includes('admin');
  return (
    <Ctx.Provider
      value={{
        user,
        loading: me.isLoading,
        settings: s,
        refresh: async () => {
          await qc.invalidateQueries();
        },
        isAdmin,
        isAuthor: isAdmin || roles.includes('author') || !!user?.canAuthor,
        isApprover: isAdmin || roles.includes('approver'),
        canManageFolders: isAdmin || !!user?.canManageFolders,
      }}
    >
      {children}
    </Ctx.Provider>
  );
}
