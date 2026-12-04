import { useCallback, useMemo, useRef } from 'react';
import { useReactFlow, useStoreApi } from '@xyflow/react';

const MARGIN = 16;

/**
 * Keeps a node in place on screen across a re-layout (e.g. collapsing/expanding a group): call
 * `capture(id)` before the change and `restore()` once the new layout has been applied. The node's
 * top-centre stays where it was; if it would then overflow the view, the view is nudged so as much
 * of it as fits (header first) is visible. Zoom is unchanged.
 */
export function useKeepInView() {
  const rf = useReactFlow();
  const store = useStoreApi();
  const pending = useRef<{ id: string; x: number; y: number } | null>(null);

  const capture = useCallback(
    (id: string) => {
      const n = rf.getInternalNode(id);
      if (!n) return;
      const p = n.internals.positionAbsolute;
      pending.current = { id, x: p.x + (n.measured.width ?? 0) / 2, y: p.y };
    },
    [rf],
  );

  const restore = useCallback(() => {
    const a = pending.current;
    if (!a) return;
    // Wait for React Flow to position and measure the re-laid-out nodes.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (pending.current !== a) return;
        pending.current = null;
        const n = rf.getInternalNode(a.id);
        if (!n) return;
        const { x: vx, y: vy, zoom } = rf.getViewport();
        const { width: vw, height: vh } = store.getState();
        const w = (n.measured.width ?? 0) * zoom;
        const h = (n.measured.height ?? 0) * zoom;
        const p = n.internals.positionAbsolute;
        // Pan so the node's top-centre returns to its previous screen position.
        let x = vx + (a.x - (p.x + (n.measured.width ?? 0) / 2)) * zoom;
        let y = vy + (a.y - p.y) * zoom;
        // Then bring it into view: bottom/right edge first, then top/left so the header wins.
        const left = p.x * zoom + x;
        const top = p.y * zoom + y;
        if (left + w > vw - MARGIN) x -= left + w - (vw - MARGIN);
        if (p.x * zoom + x < MARGIN) x += MARGIN - (p.x * zoom + x);
        if (top + h > vh - MARGIN) y -= top + h - (vh - MARGIN);
        if (p.y * zoom + y < MARGIN) y += MARGIN - (p.y * zoom + y);
        void rf.setViewport({ x, y, zoom }, { duration: 200 });
      }),
    );
  }, [rf, store]);

  return useMemo(() => ({ capture, restore }), [capture, restore]);
}
