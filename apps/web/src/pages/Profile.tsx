import { useState } from 'react';
import { patch } from '../lib/api';
import { applyTheme, useSession } from '../lib/session';
import { Button, Card, ErrorBox, Field, Input, Select, useToast } from '../components/ui';

export function ProfilePage() {
  const { user, refresh } = useSession();
  const toast = useToast();
  const [name, setName] = useState(user?.name ?? '');
  const [theme, setTheme] = useState(user?.theme ?? 'system');
  const [pw, setPw] = useState({ current: '', next: '' });
  const [error, setError] = useState<unknown>(null);

  const save = async () => {
    setError(null);
    try {
      await patch('/auth/me', { name, theme, ...(pw.next ? { currentPassword: pw.current, newPassword: pw.next } : {}) });
      applyTheme(theme);
      localStorage.setItem('ways-theme', theme);
      setPw({ current: '', next: '' });
      await refresh();
      toast('Profile saved', 'success');
    } catch (e) {
      setError(e);
    }
  };

  return (
    <div className="mx-auto max-w-xl p-4 md:p-8">
      <h1 className="mb-4 text-2xl font-bold tracking-tight">Profile</h1>
      <Card className="p-5">
        <p className="mb-4 text-sm text-slate-500">
          {user?.email} · Roles: {user?.roles.join(', ')}
        </p>
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Theme">
          <Select value={theme} onChange={(e) => setTheme(e.target.value as typeof theme)}>
            <option value="system">Match system</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </Select>
        </Field>
        <h2 className="mb-2 mt-5 text-sm font-semibold">Change password</h2>
        <Field label="Current password">
          <Input type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
        </Field>
        <Field label="New password" hint="At least 10 characters">
          <Input type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
        </Field>
        <ErrorBox error={error} />
        <Button className="mt-2" onClick={save}>
          Save
        </Button>
      </Card>
    </div>
  );
}
