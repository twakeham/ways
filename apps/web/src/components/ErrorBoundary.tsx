import { Component, type ReactNode } from 'react';

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
        <h1 className="text-xl font-semibold">Something went wrong</h1>
        <p className="max-w-lg text-sm text-slate-500">{this.state.error.message}</p>
        <div className="flex gap-2">
          <button className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-fg" onClick={() => window.location.reload()}>
            Reload
          </button>
          <a className="rounded-md border border-slate-300 px-3 py-1.5 text-sm dark:border-slate-700" href="/">
            Go to library
          </a>
        </div>
      </div>
    );
  }
}
