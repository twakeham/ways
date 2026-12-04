import { useEffect, useRef, useState, type ReactNode } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Link from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';
import Table from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableCell from '@tiptap/extension-table-cell';
import TableHeader from '@tiptap/extension-table-header';
import {
  Bold,
  Braces,
  CircleDot,
  Code,
  FileCode,
  FormInput,
  Heading2,
  Heading3,
  ImagePlus,
  Info,
  Italic,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  Paperclip,
  Quote,
  Redo2,
  Strikethrough,
  Table as TableIcon,
  Undo2,
  Video,
} from 'lucide-react';
import type { PMNode } from '@ways/schema';
import { NodeSelection } from '@tiptap/pm/state';
import { upload, errorMessage } from '../lib/api';
import { cn, uid } from '../lib/utils';
import { useToast } from '../components/ui';
import { Attachment, Callout, Checklist, Embed, InputField, MarkerRef, WayImage } from './extensions';

/** Highest marker number on any annotated image in the document (markers number 1..n per image). */
function markerCount(doc: PMNode): number {
  let max = 0;
  const walk = (n: PMNode) => {
    if (n.type === 'image') max = Math.max(max, (n.attrs?.annotations?.shapes ?? []).filter((s: { type: string }) => s.type === 'marker').length);
    n.content?.forEach(walk);
  };
  walk(doc);
  return max;
}

export const editorExtensions = [
  StarterKit.configure({ heading: { levels: [2, 3, 4] } }),
  Link.configure({ openOnClick: false, autolink: true, protocols: ['http', 'https', 'mailto'] }),
  Placeholder.configure({ placeholder: 'Write instructions for this step… Paste screenshots directly.' }),
  Table.configure({ resizable: false }),
  TableRow,
  TableHeader,
  TableCell,
  Callout,
  WayImage,
  MarkerRef,
  Attachment,
  Embed,
  Checklist,
  InputField,
];

function Tb({ onClick, active, label, children, disabled }: { onClick: () => void; active?: boolean; label: string; children: ReactNode; disabled?: boolean }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={cn('rounded p-1.5 text-slate-600 hover:bg-slate-200 disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-700', active && 'bg-slate-200 text-accent dark:bg-slate-700')}
    >
      {children}
    </button>
  );
}

async function insertFiles(editor: Editor, files: File[], wayId: string, toast: (m: string, k?: any) => void, pos?: number) {
  for (const file of files) {
    try {
      const a = await upload(`/ways/${wayId}/assets`, file);
      const node = file.type.startsWith('image/')
        ? { type: 'image', attrs: { assetId: a.id, src: a.url, alt: '', caption: '' } }
        : { type: 'attachment', attrs: { assetId: a.id, filename: a.filename, size: a.size, mimeType: a.mimeType } };
      if (pos != null) editor.chain().focus().insertContentAt(pos, node).run();
      else editor.chain().focus().insertContent(node).run();
    } catch (e) {
      toast(`Upload failed: ${errorMessage(e)}`, 'error');
    }
  }
}

export function ContentEditor({
  value,
  onChange,
  wayId,
  editable,
  variables,
}: {
  value: PMNode | undefined;
  onChange: (doc: PMNode) => void;
  wayId: string;
  editable: boolean;
  variables: string[];
}) {
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [fileMode, setFileMode] = useState<'image' | 'attachment'>('image');
  const [showVars, setShowVars] = useState(false);
  const [showMarkers, setShowMarkers] = useState(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const lastJson = useRef<string>('');

  const editor = useEditor({
    extensions: editorExtensions,
    content: value ?? { type: 'doc', content: [{ type: 'paragraph' }] },
    editable,
    onCreate: ({ editor }) => {
      lastJson.current = JSON.stringify(editor.getJSON());
    },
    onUpdate: ({ editor }) => {
      const doc = editor.getJSON();
      const json = JSON.stringify(doc);
      // Ignore normalisation-only transactions so merely viewing a step doesn't mark the draft dirty.
      if (json === lastJson.current) return;
      lastJson.current = json;
      onChangeRef.current(doc as PMNode);
    },
    editorProps: {
      attributes: { class: 'prose prose-sm dark:prose-invert max-w-none px-3 py-2 focus:outline-none' },
      handlePaste: (view, event) => {
        const files = [...(event.clipboardData?.files ?? [])];
        if (!files.length || !editorRef.current) return false;
        event.preventDefault();
        void insertFiles(editorRef.current, files, wayId, toast);
        return true;
      },
      handleDrop: (view, event) => {
        const files = [...((event as DragEvent).dataTransfer?.files ?? [])];
        if (!files.length || !editorRef.current) return false;
        event.preventDefault();
        const pos = view.posAtCoords({ left: (event as DragEvent).clientX, top: (event as DragEvent).clientY })?.pos;
        void insertFiles(editorRef.current, files, wayId, toast, pos);
        return true;
      },
    },
  });
  const editorRef = useRef<Editor | null>(null);
  editorRef.current = editor;

  useEffect(() => {
    editor?.setEditable(editable);
  }, [editor, editable]);
  if (editor) (editor.storage as { image?: { wayId: string } }).image!.wayId = wayId;

  if (!editor) return null;
  const markers = markerCount(editor.getJSON() as PMNode);
  const c = () => editor.chain().focus();
  // Insert blocks after a selected atom (checklist, image…) instead of replacing it.
  const insertBlock = (content: Record<string, unknown>) => {
    const sel = editor.state.selection;
    if (sel instanceof NodeSelection) c().insertContentAt(sel.to, content).run();
    else c().insertContent(content).run();
  };

  return (
    <div className="rounded-lg border border-slate-300 bg-white dark:border-slate-700 dark:bg-slate-900">
      {editable && (
        <div className="sticky top-0 z-10 flex flex-wrap items-center gap-0.5 rounded-t-lg border-b border-slate-200 bg-slate-50 p-1 dark:border-slate-700 dark:bg-slate-800">
          <Tb label="Bold" active={editor.isActive('bold')} onClick={() => c().toggleBold().run()}>
            <Bold className="h-4 w-4" />
          </Tb>
          <Tb label="Italic" active={editor.isActive('italic')} onClick={() => c().toggleItalic().run()}>
            <Italic className="h-4 w-4" />
          </Tb>
          <Tb label="Strikethrough" active={editor.isActive('strike')} onClick={() => c().toggleStrike().run()}>
            <Strikethrough className="h-4 w-4" />
          </Tb>
          <Tb label="Inline code" active={editor.isActive('code')} onClick={() => c().toggleCode().run()}>
            <Code className="h-4 w-4" />
          </Tb>
          <Tb
            label="Link"
            active={editor.isActive('link')}
            onClick={() => {
              const prev = editor.getAttributes('link').href as string | undefined;
              const url = window.prompt('Link URL', prev ?? 'https://');
              if (url === null) return;
              if (!url) c().unsetLink().run();
              else c().extendMarkRange('link').setLink({ href: url }).run();
            }}
          >
            <Link2 className="h-4 w-4" />
          </Tb>
          <span className="mx-0.5 h-5 w-px bg-slate-300 dark:bg-slate-600" />
          <Tb label="Heading" active={editor.isActive('heading', { level: 2 })} onClick={() => c().toggleHeading({ level: 2 }).run()}>
            <Heading2 className="h-4 w-4" />
          </Tb>
          <Tb label="Subheading" active={editor.isActive('heading', { level: 3 })} onClick={() => c().toggleHeading({ level: 3 }).run()}>
            <Heading3 className="h-4 w-4" />
          </Tb>
          <Tb label="Bullet list" active={editor.isActive('bulletList')} onClick={() => c().toggleBulletList().run()}>
            <List className="h-4 w-4" />
          </Tb>
          <Tb label="Numbered list" active={editor.isActive('orderedList')} onClick={() => c().toggleOrderedList().run()}>
            <ListOrdered className="h-4 w-4" />
          </Tb>
          <Tb label="Quote" active={editor.isActive('blockquote')} onClick={() => c().toggleBlockquote().run()}>
            <Quote className="h-4 w-4" />
          </Tb>
          <Tb label="Code block" active={editor.isActive('codeBlock')} onClick={() => c().toggleCodeBlock().run()}>
            <FileCode className="h-4 w-4" />
          </Tb>
          <Tb label="Table" onClick={() => c().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}>
            <TableIcon className="h-4 w-4" />
          </Tb>
          <span className="mx-0.5 h-5 w-px bg-slate-300 dark:bg-slate-600" />
          <Tb label="Callout" active={editor.isActive('callout')} onClick={() => insertBlock({ type: 'callout', attrs: { variant: 'info' }, content: [{ type: 'paragraph' }] })}>
            <Info className="h-4 w-4" />
          </Tb>
          <Tb
            label="Image / screenshot"
            onClick={() => {
              setFileMode('image');
              fileRef.current?.click();
            }}
          >
            <ImagePlus className="h-4 w-4" />
          </Tb>
          <Tb
            label="File attachment"
            onClick={() => {
              setFileMode('attachment');
              fileRef.current?.click();
            }}
          >
            <Paperclip className="h-4 w-4" />
          </Tb>
          <Tb
            label="Embed video / link"
            onClick={() => {
              const url = window.prompt('Video or page URL (YouTube, Vimeo, .mp4, or any link)', 'https://');
              if (url) insertBlock({ type: 'embed', attrs: { url } });
            }}
          >
            <Video className="h-4 w-4" />
          </Tb>
          <Tb label="Checklist" onClick={() => insertBlock({ type: 'checklist', attrs: { items: [{ id: uid('c_'), text: '', required: true }] } })}>
            <ListChecks className="h-4 w-4" />
          </Tb>
          <Tb label="Input field" onClick={() => insertBlock({ type: 'inputField', attrs: { key: '', label: '', type: 'text', required: true, options: [] } })}>
            <FormInput className="h-4 w-4" />
          </Tb>
          <div className="relative">
            <Tb label={markers ? 'Reference a numbered marker' : 'Reference a numbered marker (add markers to a screenshot first)'} disabled={!markers} onClick={() => setShowMarkers((s) => !s)}>
              <CircleDot className="h-4 w-4" />
            </Tb>
            {showMarkers && markers > 0 && (
              <div className="absolute left-0 top-8 z-20 flex gap-1 rounded-md border border-slate-200 bg-white p-1.5 shadow-lg dark:border-slate-700 dark:bg-slate-800">
                {Array.from({ length: markers }, (_, i) => i + 1).map((n) => (
                  <button
                    key={n}
                    className="flex h-6 w-6 items-center justify-center rounded-full bg-rose-600 text-[11px] font-bold text-white hover:ring-2 hover:ring-rose-300"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      const ref = { type: 'markerRef', attrs: { n } };
                      // With a block (e.g. the screenshot) selected, add a new paragraph after it instead of replacing it.
                      if (editor.state.selection instanceof NodeSelection) c().insertContentAt(editor.state.selection.to, { type: 'paragraph', content: [ref] }).run();
                      else c().insertContent(ref).run();
                      setShowMarkers(false);
                    }}
                    aria-label={`Insert marker ${n}`}
                  >
                    {n}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="relative">
            <Tb label="Insert variable" onClick={() => setShowVars((s) => !s)}>
              <Braces className="h-4 w-4" />
            </Tb>
            {showVars && (
              <div className="absolute left-0 top-8 z-20 w-48 rounded-md border border-slate-200 bg-white py-1 text-sm shadow-lg dark:border-slate-700 dark:bg-slate-800">
                {[...variables, 'user.name', 'user.email', 'run.startedAt'].map((v) => (
                  <button
                    key={v}
                    className="block w-full px-3 py-1 text-left font-mono text-xs hover:bg-slate-100 dark:hover:bg-slate-700"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      c().insertContent(`{{${v}}}`).run();
                      setShowVars(false);
                    }}
                  >
                    {`{{${v}}}`}
                  </button>
                ))}
              </div>
            )}
          </div>
          <span className="ml-auto" />
          <Tb label="Undo" disabled={!editor.can().undo()} onClick={() => c().undo().run()}>
            <Undo2 className="h-4 w-4" />
          </Tb>
          <Tb label="Redo" disabled={!editor.can().redo()} onClick={() => c().redo().run()}>
            <Redo2 className="h-4 w-4" />
          </Tb>
          <input
            ref={fileRef}
            type="file"
            className="hidden"
            accept={fileMode === 'image' ? 'image/*' : undefined}
            multiple
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = '';
              void insertFiles(editor, files, wayId, toast);
            }}
          />
        </div>
      )}
      <EditorContent editor={editor} />
    </div>
  );
}
