import type { FlowEdge, FlowGraph, FlowNode, FrameWay, RunFrame, RunState } from '@ways/schema';
import { getInputFields } from './content';
import { advance, getNode, goBack, initialState, previousStep, RunError, type RunTransition } from './run';
import { outgoing } from './validate';

/** How deep sub-flows may nest (a run's own Way is depth 0). */
export const MAX_SUBFLOW_DEPTH = 5;

/** `previousStep` target meaning "leave this sub-flow, back to the calling Way". */
export const BACK_TO_CALLER = '..';

/** Supplies graphs to the engine: fixed versions for existing frames, the latest published one when entering. */
export interface GraphSource {
  /** The graph a frame runs (`way` undefined = the run's own Way). */
  graphOf(way: FrameWay | undefined): FlowGraph | Promise<FlowGraph>;
  /** The latest published version of a Way, used when a follower enters a sub-flow. */
  latest(wayId: string): Promise<{ way: FrameWay; graph: FlowGraph }>;
}

const frameOf = (s: RunState): RunFrame => {
  const { stack: _stack, ...frame } = s;
  return frame;
};
const withFrame = (s: RunState, frame: RunFrame): RunState => ({ ...frame, stack: s.stack ?? [] });
const depth = (s: RunState) => s.stack?.length ?? 0;
const currentId = (f: RunFrame) => f.path[f.path.length - 1];
const lastIndex = (f: RunFrame) => String(f.path.length - 1);

/** Values for a sub-flow's parameters, taken from the node's mapping and the calling frame's variables. */
export function subflowArguments(node: FlowNode, caller: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const m of node.subflow?.inputs ?? []) {
    const v = m.source === 'variable' ? caller[String(m.value ?? '')] : m.value;
    if (v !== undefined && v !== null && v !== '') out[m.key] = v;
  }
  return out;
}

/** Tags transitions made inside a sub-flow with where they happened (for run history). */
function tag(transitions: RunTransition[], s: RunState): RunTransition[] {
  if (!s.way) return transitions;
  return transitions.map((t) => ({ ...t, data: { ...(t.data ?? {}), depth: depth(s), wayId: s.way!.wayId, wayTitle: s.way!.title } }));
}

/** The edge to leave a finished Sub-flow node by: the only one, or the one labelled like the outcome. */
function exitFor(graph: FlowGraph, node: FlowNode, outcome: string): FlowEdge | undefined {
  const out = outgoing(graph, node.id);
  if (out.length === 1) return out[0];
  const o = outcome.trim().toLowerCase();
  return o ? out.find((e) => e.label?.trim().toLowerCase() === o) : undefined;
}

/**
 * After a move, enters Sub-flow nodes and returns from sub-flow End nodes until the run rests on a
 * step the follower must act on (or the run's own End).
 */
async function settle(src: GraphSource, state: RunState, context: Record<string, unknown>, transitions: RunTransition[]): Promise<RunState> {
  for (let guard = 0; guard < 200; guard++) {
    const graph = await src.graphOf(state.way);
    const node = getNode(graph, currentId(state));

    if (node.type === 'subflow' && !state.returned?.[lastIndex(state)]) {
      if (depth(state) >= MAX_SUBFLOW_DEPTH) throw new RunError(`Sub-flows can only be nested ${MAX_SUBFLOW_DEPTH} deep`, 'subflow-depth');
      if (!node.subflow?.wayId) throw new RunError(`Sub-flow "${node.title}" has no Way chosen`, 'subflow-missing');
      const { way, graph: child } = await src.latest(node.subflow.wayId);
      const args = subflowArguments(node, state.variables);
      const childState = initialState(child, args);
      const locked = Object.keys(args).filter((k) => k in childState.variables);
      transitions.push(...tag([{ type: 'enter_subflow', nodeId: node.id, data: { calledWayId: way.wayId, version: way.version, title: way.title } }], state));
      state = { ...childState, way, locked, stack: [...(state.stack ?? []), frameOf(state)] };
      continue;
    }

    if (node.type === 'end' && depth(state) > 0) {
      const outcome = node.end?.outcome ?? '';
      const child = frameOf(state);
      const stack = [...state.stack!];
      const caller = stack.pop()!;
      const callerGraph = await src.graphOf(caller.way);
      const callNode = getNode(callerGraph, currentId(caller));
      const variables = { ...caller.variables };
      for (const o of callNode.subflow?.outputs ?? []) {
        if (!o.to) continue;
        variables[o.to] = o.from === 'outcome' ? outcome : child.variables[o.from];
      }
      const resumed: RunState = { ...caller, variables, returned: { ...(caller.returned ?? {}), [lastIndex(caller)]: child }, stack };
      transitions.push(...tag([{ type: 'return_subflow', nodeId: callNode.id, data: { outcome, calledWayId: child.way?.wayId } }], resumed));
      const exit = exitFor(callerGraph, callNode, outcome);
      if (!exit) return resumed; // the follower chooses how to continue
      const r = advance(callerGraph, resumed, exit.id, context);
      transitions.push(...tag(stripChildComplete(r.transitions, resumed), resumed));
      state = withFrame(resumed, { ...frameOf(resumed), path: r.state.path, edgePath: r.state.edgePath });
      continue;
    }
    return state;
  }
  throw new RunError('Sub-flows loop without stopping', 'loop');
}

/** Inside a sub-flow, reaching an End returns to the caller rather than completing the run. */
function stripChildComplete(transitions: RunTransition[], s: RunState) {
  return depth(s) > 0 ? transitions.filter((t) => t.type !== 'complete') : transitions;
}

/** Moves the run forward (like `advance`), entering and returning from sub-flows as needed. */
export async function runAdvance(
  src: GraphSource,
  state: RunState,
  edgeId: string | undefined,
  context: Record<string, unknown> = {},
): Promise<{ state: RunState; transitions: RunTransition[] }> {
  const graph = await src.graphOf(state.way);
  const node = getNode(graph, currentId(state));
  let moved: RunState;
  const transitions: RunTransition[] = [];
  if (node.type === 'subflow') {
    // Resting on a finished Sub-flow node whose exit couldn't be chosen automatically.
    const finished = state.returned?.[lastIndex(state)];
    if (!finished) throw new RunError('This sub-flow has not been completed', 'subflow-pending');
    const out = outgoing(graph, node.id);
    const edge = edgeId ? out.find((e) => e.id === edgeId) : out.length === 1 ? out[0] : undefined;
    if (!edge) throw new RunError(edgeId ? 'That option is not available from this step' : 'Choose an option to continue', edgeId ? 'bad-edge' : 'choose');
    const r = advance(graph, { ...state, path: state.path }, edge.id, context);
    transitions.push(...r.transitions);
    moved = withFrame(state, { ...frameOf(state), path: r.state.path, edgePath: r.state.edgePath });
  } else {
    const r = advance(graph, state, edgeId, context);
    transitions.push(...r.transitions);
    moved = withFrame(state, { ...frameOf(state), path: r.state.path, edgePath: r.state.edgePath });
  }
  const tagged = tag(stripChildComplete(transitions, moved), moved);
  const out: RunTransition[] = [...tagged];
  const settled = await settle(src, pruneReturned(moved), context, out);
  return { state: settled, transitions: out };
}

/** Drops remembered sub-flows that are no longer on the frame's path. */
function pruneReturned<T extends RunFrame>(f: T): T {
  if (!f.returned) return f;
  const keep = Object.fromEntries(Object.entries(f.returned).filter(([i, fr]) => Number(i) < f.path.length && !!fr));
  return { ...f, returned: keep };
}

/** Re-enters a finished sub-flow (at the Sub-flow node the frame is on) at its last step. */
async function reenter(src: GraphSource, state: RunState): Promise<RunState> {
  const idx = lastIndex(state);
  const child = state.returned?.[idx];
  if (!child) throw new RunError('Nothing to go back into', 'not-visited');
  const childGraph = await src.graphOf(child.way);
  const prev = previousStep(childGraph, child);
  const positioned = prev ? { ...child, ...goBack(childGraph, child, prev) } : child;
  const { [idx]: _gone, ...rest } = state.returned!;
  const caller: RunFrame = { ...frameOf(state), returned: rest };
  return { ...positioned, stack: [...(state.stack ?? []), caller] };
}

/**
 * Goes back to a visited step of the current frame (like `goBack`). Going back onto a finished
 * Sub-flow node re-enters that sub-flow at its last step; `BACK_TO_CALLER` leaves the current
 * sub-flow (discarding its progress) for the calling Way's previous step.
 */
export async function runBack(src: GraphSource, state: RunState, target: string): Promise<RunState> {
  if (target === BACK_TO_CALLER) {
    if (!depth(state)) throw new RunError('You are not in a sub-flow', 'not-visited');
    const stack = [...state.stack!];
    const caller = stack.pop()!;
    const callerGraph = await src.graphOf(caller.way);
    const prev = previousStep(callerGraph, caller);
    if (!prev) throw new RunError('There is no earlier step', 'not-visited');
    return { ...pruneReturned({ ...caller, ...goBack(callerGraph, caller, prev) }), stack };
  }
  const graph = await src.graphOf(state.way);
  const here = currentId(state);
  if (target === here && getNode(graph, here).type === 'subflow' && state.returned?.[lastIndex(state)]) return reenter(src, state);
  const moved = withFrame(state, pruneReturned({ ...frameOf(state), ...goBack(graph, state, target), returned: state.returned, way: state.way, locked: state.locked }));
  const node = getNode(graph, target);
  if (node.type === 'subflow' && moved.returned?.[lastIndex(moved)]) return reenter(src, moved);
  return moved;
}

/** Target for the Back button: a step in this frame, the Sub-flow node to re-enter, `BACK_TO_CALLER`, or null. */
export async function runPreviousStep(src: GraphSource, state: RunState): Promise<string | null> {
  const graph = await src.graphOf(state.way);
  const here = currentId(state);
  if (getNode(graph, here).type === 'subflow' && state.returned?.[lastIndex(state)]) return here;
  const prev = previousStep(graph, state);
  if (prev) return prev;
  return depth(state) ? BACK_TO_CALLER : null;
}

/** Input variables a frame may set: its graph's input fields, minus those supplied by the caller. */
export function editableVariables(graph: FlowGraph, frame: RunFrame): Set<string> {
  const locked = new Set(frame.locked ?? []);
  return new Set(graph.nodes.flatMap((n) => getInputFields(n.content).map((f) => f.key)).filter((k) => !locked.has(k)));
}

/** Whether the run's own Way has finished (sub-flow Ends don't count). */
export function isRunComplete(graph: FlowGraph, state: RunState): boolean {
  return !depth(state) && getNode(graph, currentId(state)).type === 'end';
}

export interface HistoryItem {
  nodeId: string;
  title: string;
  /** 0 = the run's own Way; 1+ = inside sub-flows. */
  depth: number;
}

/** The steps taken through the run's own Way, with each finished sub-flow's steps nested under its node. */
export async function runHistory(src: GraphSource, state: RunState): Promise<HistoryItem[]> {
  const out: HistoryItem[] = [];
  const walk = async (frame: RunFrame, d: number) => {
    const graph = await src.graphOf(frame.way);
    for (let i = 0; i < frame.path.length; i++) {
      const node = graph.nodes.find((n) => n.id === frame.path[i]);
      if (!node || (node.type === 'decision' && node.decision?.mode === 'automatic')) continue;
      out.push({ nodeId: node.id, title: node.title, depth: d });
      const child = frame.returned?.[String(i)];
      if (child) await walk(child, d + 1);
    }
  };
  await walk(state.stack?.length ? state.stack[0] : state, 0);
  return out;
}
