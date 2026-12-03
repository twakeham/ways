import type { FlowNode } from '@ways/schema';
import { nodeIcon } from './styles';

/**
 * Node sizes are computed from the title so long titles wrap in full and the box grows vertically.
 * The same numbers drive both the ELK layout and the rendered boxes, so they always agree.
 */
export const NODE_WIDTH = 200;

/** Minimum heights per node type (a one- or two-line title fits within these). */
export const MIN_HEIGHT: Record<string, number> = {
  start: 48,
  end: 48,
  step: 60,
  input: 60,
  subflow: 60,
  decision: 100,
  note: 80,
};

// Box geometry, mirrored from the Tailwind classes in nodes.tsx.
const BORDER = 1;
const PAD_X = 12; // px-3
const PAD_X_PILL = 20; // px-5: keeps text clear of the rounded ends
const PAD_X_INPUT_LEFT = 16; // pl-4 (accent stripe)
const SUBFLOW_BORDER = 4; // border-x-4
const PAD_Y = 6; // py-1.5
const ICON = 16;
const GAP = 8;
const TITLE_LINE = 17.5; // text-sm leading-tight
const OUTCOME_LINE = 12.5; // text-[10px] leading-tight
const DECISION_TEXT_WIDTH = 120;
const DECISION_LINE = 15; // text-xs leading-tight
const DECISION_ICON = 16;
/** Share of the diamond's height usable by a text block DECISION_TEXT_WIDTH wide (rest is lost to the slopes). */
const DECISION_TEXT_FRACTION = 0.55;
const NOTE_PAD = 8;
const NOTE_LINE = 16;
const NOTE_ICON = 18;

let ctx: CanvasRenderingContext2D | null | undefined;
let fontFamily = 'ui-sans-serif, system-ui, sans-serif';
const cache = new Map<string, number>();

function context(): CanvasRenderingContext2D | null {
  if (ctx !== undefined) return ctx;
  if (typeof document === 'undefined') return (ctx = null);
  try {
    ctx = document.createElement('canvas').getContext('2d');
    fontFamily = getComputedStyle(document.body).fontFamily || fontFamily;
  } catch {
    ctx = null;
  }
  return ctx;
}

function textWidth(text: string, px: number, weight: number): number {
  const c = context();
  if (!c) return text.length * px * 0.55; // rough estimate outside the browser (tests)
  c.font = `${weight} ${px}px ${fontFamily}`;
  return c.measureText(text).width;
}

/** Number of lines `text` wraps to at `maxWidth`, matching the browser's greedy word wrapping. */
export function countLines(text: string, maxWidth: number, px: number, weight = 500): number {
  const key = `${px}|${weight}|${maxWidth}|${text}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  // A hair of slack so sub-pixel rounding never predicts fewer lines than the browser renders.
  const limit = maxWidth - 0.5;
  let lines = 0;
  for (const para of (text || ' ').split('\n')) {
    lines++;
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (textWidth(next, px, weight) <= limit) {
        line = next;
        continue;
      }
      if (line) lines++;
      // Break words that are longer than a whole line.
      line = '';
      for (const ch of word) {
        if (line && textWidth(line + ch, px, weight) > limit) {
          lines++;
          line = '';
        }
        line += ch;
      }
    }
  }
  if (cache.size > 5000) cache.clear();
  cache.set(key, lines);
  return lines;
}

/** Horizontal padding for box nodes, by side. */
export function boxPadding(n: FlowNode): { left: number; right: number } {
  const pill = (n.style?.shape ?? (n.type === 'start' || n.type === 'end' ? 'pill' : 'rounded')) === 'pill';
  const x = pill ? PAD_X_PILL : PAD_X;
  return { left: n.type === 'input' ? Math.max(x, PAD_X_INPUT_LEFT) : x, right: x };
}

/** Rendered width x height of a (non-group) node. */
export function nodeSize(n: FlowNode): { w: number; h: number } {
  const min = MIN_HEIGHT[n.type] ?? MIN_HEIGHT.step;
  const weight = n.style?.bold ? 700 : 500;
  const hasIcon = !!nodeIcon(n);

  if (n.type === 'decision') {
    const lines = countLines(n.title || 'Decision', DECISION_TEXT_WIDTH, 12, weight);
    const textH = (hasIcon ? DECISION_ICON : 0) + lines * DECISION_LINE + 8;
    return { w: NODE_WIDTH, h: Math.max(min, Math.ceil(textH / DECISION_TEXT_FRACTION)) };
  }
  if (n.type === 'note') {
    const lines = countLines(n.title, NODE_WIDTH - 2 * (NOTE_PAD + BORDER), 12, n.style?.bold ? 700 : 400);
    return { w: NODE_WIDTH, h: Math.max(min, Math.ceil(2 * (NOTE_PAD + BORDER) + (hasIcon ? NOTE_ICON : 0) + lines * NOTE_LINE)) };
  }

  const pad = boxPadding(n);
  const border = n.style?.borderWidth ?? BORDER;
  const sideBorders = 2 * (n.style?.borderWidth ?? (n.type === 'subflow' ? SUBFLOW_BORDER : BORDER));
  const textW = NODE_WIDTH - sideBorders - pad.left - pad.right - (hasIcon ? ICON + GAP : 0);
  const lines = countLines(n.title || 'Untitled', textW, 14, weight);
  const outcome = n.type === 'end' && showOutcome(n) ? OUTCOME_LINE + 2 : 0;
  return { w: NODE_WIDTH, h: Math.max(min, Math.ceil(2 * (PAD_Y + border) + lines * TITLE_LINE + outcome)) };
}

/** End nodes show their outcome under the title unless it repeats the title. */
export const showOutcome = (n: FlowNode) => !!n.end?.outcome && n.end.outcome !== n.title;
