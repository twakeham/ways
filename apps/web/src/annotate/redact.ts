import { upload } from '../lib/api';

type Rect = { x: number; y: number; w: number; h: number };

/**
 * Permanently blocks out the redacted areas: draws the image on a canvas, fills each area, and
 * uploads the result as a new asset. The original file is no longer referenced by this step.
 */
export async function bakeRedactions(src: string, w: number, h: number, rects: Rect[], wayId: string): Promise<{ id: string; url: string }> {
  const blob = await (await fetch(src, { credentials: 'same-origin' })).blob();
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0, w, h);
  ctx.fillStyle = '#1e293b';
  for (const r of rects) ctx.fillRect(Math.min(r.x, r.x + r.w), Math.min(r.y, r.y + r.h), Math.abs(r.w), Math.abs(r.h));
  const out = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not create the redacted image'))), 'image/png'));
  const file = new File([out], 'redacted.png', { type: 'image/png' });
  const a = await upload(`/ways/${wayId}/assets`, file);
  return { id: a.id, url: a.url };
}
