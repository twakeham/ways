import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { post } from '../lib/api';
import { Brand } from '../components/Layout';
import { Button, Card, ErrorBox, Field, Input } from '../components/ui';

function AuthShell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex min-h-full items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex justify-center">
          <Brand className="text-xl" />
        </div>
        <Card className="p-6">
          <h1 className="mb-4 text-lg font-semibold">{title}</h1>
          {children}
        </Card>
      </div>
    </div>
  );
}

function useSubmit(fn: () => Promise<void>) {
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return { error, busy, onSubmit };
}

export function LoginPage({ next }: { next: string }) {
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const { error, busy, onSubmit } = useSubmit(async () => {
    await post('/auth/login', { email, password });
    await qc.invalidateQueries();
    if (next && next !== '/login') window.history.replaceState(null, '', next);
  });
  return (
    <AuthShell title="Sign in">
      <form onSubmit={onSubmit}>
        <Field label="Email">
          <Input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
        </Field>
        <Field label="Password">
          <Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </Field>
        <ErrorBox error={error} />
        <Button type="submit" className="mt-3 w-full" loading={busy}>
          Sign in
        </Button>
        <p className="mt-4 text-center text-sm">
          <Link to="/forgot-password" className="text-accent hover:underline">
            Forgot password?
          </Link>
        </p>
      </form>
    </AuthShell>
  );
}

export function SetupPage() {
  const qc = useQueryClient();
  const [f, setF] = useState({ appName: 'Ways', name: '', email: '', password: '' });
  const { error, busy, onSubmit } = useSubmit(async () => {
    await post('/setup', f);
    await qc.invalidateQueries();
  });
  return (
    <AuthShell title="Welcome — set up Ways">
      <p className="mb-4 text-sm text-slate-500">Create the first administrator account.</p>
      <form onSubmit={onSubmit}>
        <Field label="Application name">
          <Input value={f.appName} onChange={(e) => setF({ ...f, appName: e.target.value })} required />
        </Field>
        <Field label="Your name">
          <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required autoFocus />
        </Field>
        <Field label="Email">
          <Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required />
        </Field>
        <Field label="Password" hint="At least 10 characters">
          <Input type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required minLength={10} />
        </Field>
        <ErrorBox error={error} />
        <Button type="submit" className="mt-3 w-full" loading={busy}>
          Create admin & continue
        </Button>
      </form>
    </AuthShell>
  );
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const { error, busy, onSubmit } = useSubmit(async () => {
    await post('/auth/password-reset', { email });
    setSent(true);
  });
  return (
    <AuthShell title="Reset password">
      {sent ? (
        <p className="text-sm">If an account exists for that email, a reset link has been sent.</p>
      ) : (
        <form onSubmit={onSubmit}>
          <Field label="Email">
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
          </Field>
          <ErrorBox error={error} />
          <Button type="submit" className="mt-3 w-full" loading={busy}>
            Send reset link
          </Button>
        </form>
      )}
      <p className="mt-4 text-center text-sm">
        <Link to="/" className="text-accent hover:underline">
          Back to sign in
        </Link>
      </p>
    </AuthShell>
  );
}

export function ResetPasswordPage() {
  const [params] = useSearchParams();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [password, setPassword] = useState('');
  const { error, busy, onSubmit } = useSubmit(async () => {
    await post('/auth/password-reset/confirm', { token: params.get('token'), password });
    await qc.invalidateQueries();
    nav('/');
  });
  return (
    <AuthShell title="Choose a new password">
      <form onSubmit={onSubmit}>
        <Field label="New password" hint="At least 10 characters">
          <Input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={10} autoFocus />
        </Field>
        <ErrorBox error={error} />
        <Button type="submit" className="mt-3 w-full" loading={busy}>
          Set password
        </Button>
      </form>
    </AuthShell>
  );
}
