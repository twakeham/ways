import { useMemo } from 'react';
import { AlertCircle, AlertTriangle, ArrowRight, Trash2, Zap } from 'lucide-react';
import type { FlowEdge, FlowNode, ValidationIssue } from '@ways/schema';
import { checkExpression, getInputFields } from '@ways/engine';
import { ContentEditor } from '../content/ContentEditor';
import { Button, Field, Input, Label, Textarea } from '../components/ui';
import { cn } from '../lib/utils';
import { useEditor } from './store';
import { SubflowInspector } from './SubflowInspector';

const TYPE_NAMES: Record<string, string> = {
  start: 'Start',
  end: 'End',
  step: 'Step',
  input: 'Input step',
  decision: 'Decision',
  subflow: 'Sub-flow',
  group: 'Group',
  note: 'Note',
};

function Issues({ issues }: { issues: ValidationIssue[] }) {
  if (!issues.length) return null;
  return (
    <ul className="mb-3 space-y-1">
      {issues.map((i, k) => (
        <li key={k} className={cn('flex gap-1.5 rounded px-2 py-1 text-xs', i.level === 'error' ? 'bg-red-50 text-red-800 dark:bg-red-950 dark:text-red-200' : 'bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-200')}>
          {i.level === 'error' ? <AlertCircle className="h-3.5 w-3.5 shrink-0" /> : <AlertTriangle className="h-3.5 w-3.5 shrink-0" />}
          {i.message}
        </li>
      ))}
    </ul>
  );
}

function OptionsEditor({ node, editable, issues }: { node: FlowNode; editable: boolean; issues: ValidationIssue[] }) {
  const edges = useEditor((s) => s.edges);
  const nodes = useEditor((s) => s.nodes);
  const updateEdge = useEditor((s) => s.updateEdge);
  const select = useEditor((s) => s.select);
  const out = edges.filter((e) => e.source === node.id);
  const auto = node.decision?.mode === 'automatic';
  const title = (id: string) => nodes.find((n) => n.id === id)?.data.node.title || id;
  return (
    <div className="mb-4">
      <Label>{auto ? 'Rules (checked in order)' : 'Options shown to the follower'}</Label>
      {!out.length && <p className="text-xs text-slate-500">Drag from the bottom handle of this decision to connect options.</p>}
      <div className="space-y-2">
        {out.map((e) => {
          const edge = e.data!.edge;
          const err = auto && !edge.isDefault && edge.condition ? checkExpression(edge.condition) : null;
          const edgeIssues = issues.filter((i) => i.edgeId === e.id);
          return (
            <div key={e.id} className="rounded-md border border-slate-200 p-2 dark:border-slate-700">
              <button className="mb-1 flex items-center gap-1 text-xs text-slate-500 hover:text-accent" onClick={() => select(null, e.id)}>
                <ArrowRight className="h-3 w-3" /> {title(e.target)}
              </button>
              {auto ? (
                <>
                  <label className="mb-1 flex items-center gap-1.5 text-xs">
                    <input type="radio" name={`default-${node.id}`} disabled={!editable} checked={!!edge.isDefault} onChange={() => out.forEach((o) => updateEdge(o.id, { isDefault: o.id === e.id ? true : undefined }))} />
                    Default (when no rule matches)
                  </label>
                  {!edge.isDefault && (
                    <Input
                      className={cn('h-8 font-mono text-xs', err && 'border-red-400')}
                      placeholder='e.g. os == "Windows" && cost > 1000'
                      value={edge.condition ?? ''}
                      disabled={!editable}
                      onChange={(ev) => updateEdge(e.id, { condition: ev.target.value }, 'cond')}
                    />
                  )}
                  {err && <p className="mt-1 text-xs text-red-600">{err}</p>}
                  <Input className="mt-1 h-8 text-xs" placeholder="Label (optional)" value={edge.label ?? ''} disabled={!editable} onChange={(ev) => updateEdge(e.id, { label: ev.target.value || undefined }, 'label')} />
                </>
              ) : (
                <Input className="h-8" placeholder="Button label" value={edge.label ?? ''} disabled={!editable} onChange={(ev) => updateEdge(e.id, { label: ev.target.value }, 'label')} />
              )}
              {edgeIssues.length > 0 && <div className="mt-1"><Issues issues={edgeIssues} /></div>}
            </div>
          );
        })}
      </div>
      {auto && (
        <p className="mt-2 text-xs text-slate-500">
          Operators: <code>== != &lt; &lt;= &gt; &gt;= &amp;&amp; || ! in</code>. Example: <code>"vpn" in issues</code>
        </p>
      )}
    </div>
  );
}

export function NodeInspector({ node, wayId, editable, issues }: { node: FlowNode; wayId: string; editable: boolean; issues: ValidationIssue[] }) {
  const updateNode = useEditor((s) => s.updateNode);
  const deleteNodes = useEditor((s) => s.deleteNodes);
  const nodes = useEditor((s) => s.nodes);
  const variables = useMemo(() => [...new Set(nodes.flatMap((n) => getInputFields(n.data.node.content).map((f) => f.key)).filter(Boolean))], [nodes]);
  const set = (patch: Partial<FlowNode>, key?: string) => updateNode(node.id, patch, key);
  const hasContent = ['start', 'end', 'step', 'input', 'decision'].includes(node.type);

  return (
    <div>
      <div className="mb-3 flex items-center gap-2">
        <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-semibold uppercase tracking-wide text-slate-600 dark:bg-slate-800 dark:text-slate-300">{TYPE_NAMES[node.type]}</span>
        {editable && (
          <Button variant="ghost" size="icon" className="ml-auto text-slate-400 hover:text-red-500" onClick={() => deleteNodes([node.id])} aria-label="Delete">
            <Trash2 className="h-4 w-4" />
          </Button>
        )}
      </div>
      <Issues issues={issues.filter((i) => !i.edgeId)} />

      {node.type === 'note' ? (
        <Field label="Note text">
          <Textarea value={node.title} disabled={!editable} onChange={(e) => set({ title: e.target.value }, 'title')} rows={6} />
        </Field>
      ) : (
        <Field label="Title">
          <Input value={node.title} disabled={!editable} onChange={(e) => set({ title: e.target.value }, 'title')} />
        </Field>
      )}

      {node.type === 'end' && (
        <Field label="Outcome" hint="Recorded when a follower finishes here, e.g. Resolved, Escalated">
          <Input value={node.end?.outcome ?? ''} disabled={!editable} onChange={(e) => set({ end: { outcome: e.target.value } }, 'outcome')} />
        </Field>
      )}

      {node.type === 'decision' && (
        <>
          <div className="mb-3 grid grid-cols-2 gap-2">
            {(['manual', 'automatic'] as const).map((m) => (
              <button
                key={m}
                disabled={!editable}
                onClick={() => set({ decision: { mode: m } })}
                className={cn('rounded-md border p-2 text-left text-xs', (node.decision?.mode ?? 'manual') === m ? 'border-accent bg-accent/5' : 'border-slate-200 dark:border-slate-700')}
              >
                <div className="flex items-center gap-1 font-semibold">
                  {m === 'automatic' && <Zap className="h-3 w-3 text-amber-500" />}
                  {m === 'manual' ? 'Follower chooses' : 'Automatic (rules)'}
                </div>
                <div className="text-slate-500">{m === 'manual' ? 'Show buttons from connection labels' : 'Route using earlier inputs'}</div>
              </button>
            ))}
          </div>
          <OptionsEditor node={node} editable={editable} issues={issues} />
        </>
      )}

      {node.type === 'group' && (
        <>
          <label className="mb-3 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={!!node.group?.collapsed} disabled={!editable} onChange={(e) => set({ group: { ...(node.group ?? {}), collapsed: e.target.checked } })} />
            Collapsed by default
          </label>
          <p className="text-xs text-slate-500">Drag steps into this group to add them. Groups are visual only — followers never stop on them.</p>
        </>
      )}

      {node.type === 'subflow' && <SubflowInspector node={node} wayId={wayId} editable={editable} />}

      {hasContent && (
        <div className="mt-2">
          <Label>{node.type === 'decision' && node.decision?.mode === 'automatic' ? 'Content (not shown — automatic decisions resolve instantly)' : 'Content'}</Label>
          <ContentEditor key={node.id} value={node.content} wayId={wayId} editable={editable} variables={variables} onChange={(doc) => set({ content: doc }, 'content')} />
          <p className="mt-1 text-xs text-slate-500">Paste or drop screenshots. Use {'{{variable}}'} to insert answers.</p>
        </div>
      )}
    </div>
  );
}

export function EdgeInspector({ edge, editable, issues }: { edge: FlowEdge; editable: boolean; issues: ValidationIssue[] }) {
  const nodes = useEditor((s) => s.nodes);
  const updateEdge = useEditor((s) => s.updateEdge);
  const deleteEdges = useEditor((s) => s.deleteEdges);
  const select = useEditor((s) => s.select);
  const src = nodes.find((n) => n.id === edge.source)?.data.node;
  const tgt = nodes.find((n) => n.id === edge.target)?.data.node;
  const auto = src?.type === 'decision' && src.decision?.mode === 'automatic';
  const err = auto && !edge.isDefault && edge.condition ? checkExpression(edge.condition) : null;
  return (
    <div>
      <div className="mb-3 flex items-center gap-2">
        <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-semibold uppercase tracking-wide text-slate-600 dark:bg-slate-800 dark:text-slate-300">Connection</span>
        {editable && (
          <Button variant="ghost" size="icon" className="ml-auto text-slate-400 hover:text-red-500" onClick={() => deleteEdges([edge.id])} aria-label="Delete connection">
            <Trash2 className="h-4 w-4" />
          </Button>
        )}
      </div>
      <p className="mb-3 text-sm">
        <button className="text-accent hover:underline" onClick={() => select(edge.source)}>
          {src?.title || edge.source}
        </button>{' '}
        →{' '}
        <button className="text-accent hover:underline" onClick={() => select(edge.target)}>
          {tgt?.title || edge.target}
        </button>
      </p>
      <Issues issues={issues} />
      <Field label="Label" hint={src?.type === 'decision' && !auto ? 'Shown as the button text for this option' : 'Shown on the chart'}>
        <Input value={edge.label ?? ''} disabled={!editable} onChange={(e) => updateEdge(edge.id, { label: e.target.value || undefined }, 'label')} />
      </Field>
      {auto && (
        <>
          <label className="mb-2 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={!!edge.isDefault} disabled={!editable} onChange={(e) => updateEdge(edge.id, { isDefault: e.target.checked || undefined })} />
            Default connection (when no rule matches)
          </label>
          {!edge.isDefault && (
            <Field label="Condition">
              <Input className={cn('font-mono text-xs', err && 'border-red-400')} value={edge.condition ?? ''} disabled={!editable} onChange={(e) => updateEdge(edge.id, { condition: e.target.value }, 'cond')} />
              {err && <p className="mt-1 text-xs text-red-600">{err}</p>}
            </Field>
          )}
        </>
      )}
    </div>
  );
}
