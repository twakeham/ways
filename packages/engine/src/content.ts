import type { ChecklistItem, FlowGraph, InputFieldAttrs, PMNode } from '@ways/schema';

export function walkDoc(doc: PMNode | undefined, fn: (n: PMNode) => void): void {
  if (!doc) return;
  fn(doc);
  doc.content?.forEach((c) => walkDoc(c, fn));
}

export function getInputFields(doc: PMNode | undefined): InputFieldAttrs[] {
  const out: InputFieldAttrs[] = [];
  walkDoc(doc, (n) => {
    if (n.type === 'inputField' && n.attrs) out.push(n.attrs as InputFieldAttrs);
  });
  return out;
}

export function getChecklistItems(doc: PMNode | undefined): ChecklistItem[] {
  const out: ChecklistItem[] = [];
  walkDoc(doc, (n) => {
    if (n.type === 'checklist' && Array.isArray(n.attrs?.items)) out.push(...(n.attrs!.items as ChecklistItem[]));
  });
  return out;
}

export function getAssetIds(doc: PMNode | undefined): string[] {
  const out: string[] = [];
  walkDoc(doc, (n) => {
    if ((n.type === 'image' || n.attrs?.assetId) && n.attrs?.assetId) out.push(String(n.attrs.assetId));
  });
  return out;
}

export function graphAssetIds(graph: FlowGraph): string[] {
  return [...new Set(graph.nodes.flatMap((n) => getAssetIds(n.content)))];
}

/** Plain text of a document, used for search indexing and text diffs. */
export function docToText(doc: PMNode | undefined): string {
  const parts: string[] = [];
  const visit = (n: PMNode) => {
    if (n.text) parts.push(n.text);
    if (n.type === 'checklist') (n.attrs?.items ?? []).forEach((i: ChecklistItem) => parts.push(i.text));
    if (n.type === 'inputField') parts.push(n.attrs?.label ?? '', n.attrs?.help ?? '');
    if (n.type === 'image') parts.push(n.attrs?.caption ?? '', n.attrs?.alt ?? '');
    if (n.type === 'attachment') parts.push(n.attrs?.filename ?? '');
    n.content?.forEach(visit);
    if (['paragraph', 'heading', 'listItem', 'codeBlock', 'callout', 'tableRow'].includes(n.type)) parts.push('\n');
  };
  if (doc) visit(doc);
  return parts
    .join(' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n\s+/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

export function graphToText(graph: FlowGraph): string {
  return graph.nodes
    .filter((n) => n.type !== 'note')
    .map((n) => `${n.title}\n${docToText(n.content)}`)
    .join('\n');
}
