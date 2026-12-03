import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';

interface Options {
  /** localStorage key used to remember the width. */
  storageKey: string;
  initial: number;
  min: number;
  /** Space to leave for the rest of the layout. */
  reserve: number;
  /** Which side of the screen the panel is on (determines drag direction). */
  side: 'left' | 'right';
}

/**
 * Width state for a panel with a draggable separator. Dragging, arrow keys (±16px) and
 * double-click (reset) are supported; the width is persisted per user in localStorage.
 */
export function useResizablePanel({ storageKey, initial, min, reserve, side }: Options) {
  const clamp = useCallback((w: number) => Math.round(Math.min(Math.max(w, min), Math.max(min, window.innerWidth - reserve))), [min, reserve]);
  const [width, setWidth] = useState(() => clamp(Number(localStorage.getItem(storageKey)) || initial));
  const drag = useRef<{ startX: number; startW: number } | null>(null);

  useEffect(() => {
    localStorage.setItem(storageKey, String(width));
  }, [storageKey, width]);

  useEffect(() => {
    const onResize = () => setWidth((w) => clamp(w));
    const move = (e: globalThis.MouseEvent) => {
      if (!drag.current) return;
      const dx = e.clientX - drag.current.startX;
      setWidth(clamp(drag.current.startW + (side === 'left' ? dx : -dx)));
    };
    const up = () => {
      if (!drag.current) return;
      drag.current = null;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
  }, [clamp, side]);

  const separatorProps = {
    role: 'separator' as const,
    'aria-orientation': 'vertical' as const,
    'aria-valuenow': width,
    'aria-valuemin': min,
    tabIndex: 0,
    title: 'Drag to resize · double-click to reset',
    onMouseDown: (e: MouseEvent) => {
      e.preventDefault();
      drag.current = { startX: e.clientX, startW: width };
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
    },
    onDoubleClick: () => setWidth(clamp(initial)),
    onKeyDown: (e: KeyboardEvent) => {
      const grow = side === 'left' ? 'ArrowRight' : 'ArrowLeft';
      const shrink = side === 'left' ? 'ArrowLeft' : 'ArrowRight';
      if (e.key === grow) setWidth((w) => clamp(w + 16));
      else if (e.key === shrink) setWidth((w) => clamp(w - 16));
      else return;
      e.preventDefault();
    },
  };

  return { width, setWidth, separatorProps };
}

export const SEPARATOR_CLASS =
  'w-1.5 shrink-0 cursor-col-resize bg-slate-200 transition-colors hover:bg-accent/50 focus-visible:bg-accent focus-visible:outline-none active:bg-accent dark:bg-slate-800';
