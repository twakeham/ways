import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, Plus, Search, X } from 'lucide-react';
import type { FlowGraph, FlowNode, InputFieldAttrs } from '@ways/schema';
import { getInputFields, type SubflowInfo } from '@ways/engine';
import { get } from '../lib/api';
import { Button, Input, Label, Select } from '../components/ui';
import { useFolders } from '../components/folders';
import { useEditor } from './store';

type Infos = Record<string, SubflowInfo | null>;
type Mapping = NonNullable<FlowNode['subflow']>;

/** What the Ways called by this graph offer (latest published versions), for validation and the inspector. */
export function useSubflowInfos(wayId: string, graph: FlowGraph) {
  const ids = useMemo(() => [...new Set(graph.nodes.filter((n) => n.type === 'subflow' && n.subflow?.wayId).map((n) => n.subflow!.wayId))].sort(), [graph]);
  return useQuery({
    queryKey: ['subflow-infos', wayId, ids.join(',')],
    queryFn: () => (ids.length ? get<Infos>(`/ways/${wayId}/subflow-info?ids=${ids.join(',')}`) : Promise.resolve({} as Infos)),
    staleTime: 30_000,
  });
}

interface WayRow {
  id: string;
  title: string;
  folderId: string;
  status: string;
  latestVersion: number | null;
}

function WayPicker({ wayId, onPick }: { wayId: string; onPick: (w: WayRow) => void }) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const folders = useFolders();
  const ways = useQuery({ queryKey: ['ways', 'picker', debounced], queryFn: () => get<WayRow[]>(debounced ? `/search?q=${encodeURIComponent(debounced)}` : '/ways') });
  const folderName = (id: string) => folders.data?.find((f) => f.id === id)?.name ?? '';
  const results = (ways.data ?? []).filter((w) => w.id !== wayId && w.status === 'active' && w.latestVersion).slice(0, 8);
  return (
    <div>
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
        <Input className="pl-8" placeholder="Search published Ways…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search Ways to call" />
      </div>
      <div className="mt-1 max-h-56 overflow-y-auto rounded-md border border-slate-200 dark:border-slate-700">
        {!results.length && <p className="p-2 text-xs text-slate-500">{ways.isLoading ? 'Searching…' : 'No published Ways found.'}</p>}
        {results.map((w) => (
          <button key={w.id} className="block w-full px-2 py-1.5 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800" onClick={() => onPick(w)}>
            <span className="font-medium">{w.title}</span> <span className="text-xs text-slate-500">· {folderName(w.folderId)} · v{w.latestVersion}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Editor for a fixed parameter value, typed to the sub-flow's field. */
function ValueInput({ field, value, onChange, disabled }: { field: InputFieldAttrs; value: unknown; onChange: (v: unknown) => void; disabled: boolean }) {
  const label = `Value for ${field.key}`;
  switch (field.type) {
    case 'select':
      return (
        <Select className="h-8 text-xs" aria-label={label} value={String(value ?? '')} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
          <option value="">Choose…</option>
          {(field.options ?? []).filter(Boolean).map((o) => (
            <option key={o}>{o}</option>
          ))}
        </Select>
      );
    case 'boolean':
      return (
        <Select className="h-8 text-xs" aria-label={label} value={value === true ? 'yes' : value === false ? 'no' : ''} disabled={disabled} onChange={(e) => onChange(e.target.value === 'yes' ? true : e.target.value === 'no' ? false : undefined)}>
          <option value="">Choose…</option>
          <option value="yes">Yes</option>
          <option value="no">No</option>
        </Select>
      );
    case 'number':
      return <Input type="number" className="h-8 text-xs" aria-label={label} value={value == null ? '' : String(value)} disabled={disabled} onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))} />;
    case 'date':
      return <Input type="date" className="h-8 text-xs" aria-label={label} value={String(value ?? '')} disabled={disabled} onChange={(e) => onChange(e.target.value)} />;
    case 'multiselect':
      return (
        <Input
          className="h-8 text-xs"
          aria-label={label}
          placeholder={(field.options ?? []).join(', ')}
          value={Array.isArray(value) ? value.join(', ') : ''}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value.split(',').map((s) => s.trim()).filter(Boolean))}
        />
      );
    default:
      return <Input className="h-8 text-xs" aria-label={label} value={String(value ?? '')} disabled={disabled} onChange={(e) => onChange(e.target.value)} />;
  }
}

/** Properties of a Sub-flow node: the called Way, parameters, return values and exits. */
export function SubflowInspector({ node, wayId, editable }: { node: FlowNode; wayId: string; editable: boolean }) {
  const updateNode = useEditor((s) => s.updateNode);
  const nodes = useEditor((s) => s.nodes);
  const edges = useEditor((s) => s.edges);
  const sf: Mapping = node.subflow ?? { wayId: '', inputs: [], outputs: [] };
  const [picking, setPicking] = useState(!sf.wayId);
  const info = useQuery({
    queryKey: ['subflow-info', wayId, sf.wayId],
    queryFn: () => get<Infos>(`/ways/${wayId}/subflow-info?ids=${sf.wayId}`).then((r) => r[sf.wayId] ?? null),
    enabled: !!sf.wayId,
  });
  const called = info.data ?? null;
  const setSf = (patch: Partial<Mapping>, key?: string) => updateNode(node.id, { subflow: { ...sf, ...patch } }, key);

  const parentVars = useMemo(() => {
    const m = new Map<string, string>();
    for (const n of nodes) {
      for (const f of getInputFields(n.data.node.content)) if (f.key) m.set(f.key, f.type);
      if (n.id !== node.id) for (const o of n.data.node.subflow?.outputs ?? []) if (o.to) m.set(o.to, 'value');
    }
    return [...m.entries()].map(([key, type]) => ({ key, type }));
  }, [nodes, node.id]);

  const pick = (w: WayRow) => {
    const keepTitle = node.title.trim() && node.title !== 'Sub-flow' && node.title !== called?.title;
    updateNode(node.id, { subflow: { wayId: w.id, inputs: [], outputs: [] }, ...(keepTitle ? {} : { title: w.title }) });
    setPicking(false);
  };

  const childFields = called?.inputs ?? [];
  const unusedInputs = childFields.filter((f) => !sf.inputs.some((m) => m.key === f.key));
  const fromOptions = ['outcome', ...childFields.map((f) => f.key)];
  const out = edges.filter((e) => e.source === node.id);
  const outcomes = called?.outcomes ?? [];
  const missingExits = outcomes.filter((o) => !out.some((e) => e.data?.edge.label?.trim().toLowerCase() === o.toLowerCase()));

  const createExits = () => {
    const s = useEditor.getState();
    const unlabelled = out.filter((e) => !e.data?.edge.label?.trim());
    let i = 0;
    for (const outcome of missingExits) {
      const existing = unlabelled.shift();
      if (existing) {
        s.updateEdge(existing.id, { label: outcome });
        continue;
      }
      const target = s.addNode('step', { x: node.position.x + i++ * 240, y: node.position.y + 160 });
      s.updateNode(target, { title: outcome });
      const edgeId = s.onConnect({ source: node.id, target, sourceHandle: null, targetHandle: null });
      if (edgeId) s.updateEdge(edgeId, { label: outcome });
    }
    s.select(node.id);
  };

  return (
    <div className="mb-4 space-y-4">
      <div>
        <Label>Way to run</Label>
        {sf.wayId && !picking ? (
          <div className="flex items-center gap-2 rounded-md border border-slate-200 px-2 py-1.5 text-sm dark:border-slate-700">
            <span className="min-w-0 flex-1 truncate font-medium">{called?.title ?? (info.isLoading ? 'Loading…' : 'Not published')}</span>
            <a href={`/w/${sf.wayId}`} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-xs text-accent hover:underline">
              Open <ExternalLink className="h-3 w-3" />
            </a>
            {editable && (
              <button className="text-xs text-slate-500 hover:text-accent" onClick={() => setPicking(true)}>
                Change
              </button>
            )}
          </div>
        ) : editable ? (
          <WayPicker wayId={wayId} onPick={pick} />
        ) : (
          <p className="text-sm text-slate-500">No Way chosen.</p>
        )}
        <p className="mt-1 text-xs text-slate-500">Followers run its latest published version when they reach this step, then continue here.</p>
      </div>

      {sf.wayId && called && (
        <>
          <div>
            <Label>Inputs supplied to the sub-flow</Label>
            {!sf.inputs.length && <p className="text-xs text-slate-500">None — the follower answers the sub-flow’s questions.</p>}
            <div className="space-y-2">
              {sf.inputs.map((m, i) => {
                const field = childFields.find((f) => f.key === m.key);
                const replace = (patch: Partial<(typeof sf.inputs)[number]>) => setSf({ inputs: sf.inputs.map((x, j) => (j === i ? { ...x, ...patch } : x)) }, `in-${i}`);
                return (
                  <div key={i} className="rounded-md border border-slate-200 p-2 dark:border-slate-700">
                    <div className="mb-1 flex items-center gap-1">
                      <span className="flex-1 truncate font-mono text-xs" title={field?.label}>
                        {m.key} {field && <span className="font-sans text-slate-500">({field.type})</span>}
                      </span>
                      {editable && (
                        <button className="text-slate-400 hover:text-red-500" onClick={() => setSf({ inputs: sf.inputs.filter((_, j) => j !== i) })} aria-label={`Remove input ${m.key}`}>
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-[auto_1fr] gap-1">
                      <Select className="h-8 text-xs" aria-label={`Source for ${m.key}`} value={m.source} disabled={!editable} onChange={(e) => replace({ source: e.target.value as 'value' | 'variable', value: undefined })}>
                        <option value="variable">Variable</option>
                        <option value="value">Fixed value</option>
                      </Select>
                      {m.source === 'variable' ? (
                        <Select className="h-8 text-xs" aria-label={`Variable for ${m.key}`} value={String(m.value ?? '')} disabled={!editable} onChange={(e) => replace({ value: e.target.value })}>
                          <option value="">Choose…</option>
                          {parentVars.map((v) => (
                            <option key={v.key} value={v.key}>
                              {v.key}
                            </option>
                          ))}
                        </Select>
                      ) : field ? (
                        <ValueInput field={field} value={m.value} disabled={!editable} onChange={(v) => replace({ value: v })} />
                      ) : (
                        <Input className="h-8 text-xs" value={String(m.value ?? '')} disabled />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            {editable && unusedInputs.length > 0 && (
              <Select
                className="mt-2 h-8 text-xs"
                aria-label="Add input"
                value=""
                onChange={(e) => e.target.value && setSf({ inputs: [...sf.inputs, { key: e.target.value, source: 'variable', value: parentVars.find((v) => v.key === e.target.value)?.key ?? '' }] })}
              >
                <option value="">+ Add input…</option>
                {unusedInputs.map((f) => (
                  <option key={f.key} value={f.key}>
                    {f.key} — {f.label}
                  </option>
                ))}
              </Select>
            )}
          </div>

          <div>
            <Label>Return values</Label>
            {!sf.outputs.length && <p className="text-xs text-slate-500">None — the sub-flow’s answers stay private to it.</p>}
            <div className="space-y-1">
              {sf.outputs.map((o, i) => {
                const replace = (patch: Partial<(typeof sf.outputs)[number]>) => setSf({ outputs: sf.outputs.map((x, j) => (j === i ? { ...x, ...patch } : x)) }, `out-${i}`);
                return (
                  <div key={i} className="flex items-center gap-1">
                    <Select className="h-8 flex-1 text-xs" aria-label="Return value from" value={o.from} disabled={!editable} onChange={(e) => replace({ from: e.target.value })}>
                      {fromOptions.map((k) => (
                        <option key={k} value={k}>
                          {k === 'outcome' ? 'outcome (End reached)' : k}
                        </option>
                      ))}
                    </Select>
                    <span className="text-xs text-slate-400">→</span>
                    <Input className="h-8 flex-1 font-mono text-xs" aria-label="Assign to variable" list={`vars-${node.id}`} value={o.to} placeholder="variable" disabled={!editable} onChange={(e) => replace({ to: e.target.value.trim() })} />
                    {editable && (
                      <button className="text-slate-400 hover:text-red-500" onClick={() => setSf({ outputs: sf.outputs.filter((_, j) => j !== i) })} aria-label={`Remove return value ${o.from}`}>
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
            <datalist id={`vars-${node.id}`}>
              {parentVars.map((v) => (
                <option key={v.key} value={v.key} />
              ))}
            </datalist>
            {editable && (
              <Button variant="ghost" size="sm" className="mt-1" onClick={() => setSf({ outputs: [...sf.outputs, { from: 'outcome', to: '' }] })}>
                <Plus className="h-3.5 w-3.5" /> Add return value
              </Button>
            )}
          </div>

          <div>
            <Label>Outcomes of “{called.title}”</Label>
            <p className="text-xs text-slate-500">{outcomes.length ? outcomes.join(' · ') : 'None'}</p>
            {outcomes.length > 1 && (
              <p className="mt-1 text-xs text-slate-500">Use one plain connection to always continue the same way, or label connections with these outcomes to branch on them.</p>
            )}
            {editable && outcomes.length > 1 && missingExits.length > 0 && (
              <Button variant="outline" size="sm" className="mt-2" onClick={createExits}>
                Create connections for outcomes
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
