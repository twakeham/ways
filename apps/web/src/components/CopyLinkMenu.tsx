import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronDown, Link2, Play } from 'lucide-react';
import { cn } from '../lib/utils';
import { useToast } from './ui';

/** Copies text, falling back to a hidden textarea where the Clipboard API is unavailable (e.g. plain http). */
export async function copyText(text: string) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  if (!ok) throw new Error('Copy failed');
}

/** Something that can be copied: a link now, later also e.g. an embed snippet. */
export interface CopyOption {
  id: string;
  label: string;
  description: string;
  icon: ReactNode;
  /** The text placed on the clipboard. */
  text: string;
  /** Short confirmation shown on the button, e.g. "Run link copied". */
  copied: string;
}

/** The copy options for a Way; the first is what the main button copies. */
export function wayCopyOptions(path: string): CopyOption[] {
  const base = window.location.origin + path;
  return [
    { id: 'page', label: 'Link to this Way', description: 'Opens the Way’s start page', icon: <Link2 className="h-4 w-4" />, text: base, copied: 'Copied' },
    { id: 'run', label: 'Link to run', description: 'Starts a new run straight away', icon: <Play className="h-4 w-4" />, text: `${base}/run`, copied: 'Run link copied' },
  ];
}

/** Split button: the main part copies the first option; the arrow opens a menu of all options. */
export function CopyLinkMenu({ options }: { options: CopyOption[] }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<CopyOption | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(null), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const copy = async (o: CopyOption) => {
    setOpen(false);
    try {
      await copyText(o.text);
      setCopied(o);
    } catch {
      toast(`Couldn't copy — ${o.text}`, 'error');
    }
  };

  const part = 'flex h-9 items-center gap-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800';
  return (
    <div ref={ref} className="relative flex items-center rounded-md border border-slate-200 dark:border-slate-700">
      <button className={cn(part, 'rounded-l-md px-3')} onClick={() => copy(options[0])} title={options[0].text}>
        {copied ? <Check className="h-4 w-4 text-green-600" /> : <Link2 className="h-4 w-4" />}
        {copied ? copied.copied : 'Copy link'}
      </button>
      <button
        className={cn(part, 'rounded-r-md border-l border-slate-200 px-1.5 dark:border-slate-700')}
        onClick={() => setOpen((o) => !o)}
        aria-label="More copy options"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <ChevronDown className="h-4 w-4" />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-full z-20 mt-1 w-72 overflow-hidden rounded-md border border-slate-200 bg-white py-1 shadow-lg dark:border-slate-700 dark:bg-slate-900">
          {options.map((o) => (
            <button key={o.id} role="menuitem" onClick={() => copy(o)} className="flex w-full items-start gap-2.5 px-3 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800">
              <span className="mt-0.5 text-slate-500">{o.icon}</span>
              <span className="min-w-0">
                <span className="block text-sm font-medium">{o.label}</span>
                <span className="block text-xs text-slate-500">{o.description}</span>
                <span className="block truncate font-mono text-[11px] text-slate-400">{o.text}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
