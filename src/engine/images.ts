// Images in transcripts (pasted by the user or returned by a tool) are kept as files in the data folder,
// <data>/images/<id>.<ext>, never inside SQLite rows. The window loads them by id with get_image.

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { IMAGE_MAX_BYTES, imageTypeOf, megabytes, type ImageRef } from '../shared/protocol.js';

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// An image's type (from its bytes) and size, or why it cannot be kept or sent.
export function inspectImage(base64: string): { mimeType: string; bytes: number } | { problem: string } {
  const bytes = Math.floor((base64.replace(/=+$/, '').length * 3) / 4);
  if (bytes === 0) return { problem: 'The image is empty.' };
  const mimeType = imageTypeOf(Buffer.from(base64.slice(0, 24), 'base64'));
  if (!mimeType) return { problem: 'That file is not a PNG, JPEG, GIF or WebP image.' };
  if (bytes > IMAGE_MAX_BYTES) return { problem: `The image is ${megabytes(bytes)}; images up to ${megabytes(IMAGE_MAX_BYTES)} can be sent.` };
  return { mimeType, bytes };
}

export class ImageStore {
  constructor(private readonly dir: string) {}

  // Throws with a clear message when the image is too large or of a type the app does not keep. The type is
  // read from the bytes; what the sender claims does not count.
  save(base64: string): ImageRef {
    const found = inspectImage(base64);
    if ('problem' in found) throw new Error(found.problem);
    const data = Buffer.from(base64, 'base64');
    mkdirSync(this.dir, { recursive: true });
    const id = randomUUID();
    writeFileSync(path.join(this.dir, `${id}.${EXT[found.mimeType]}`), data);
    return { id, mimeType: found.mimeType, bytes: data.length };
  }

  // As save(), but null instead of an error: for images a tool returned.
  trySave(base64: string): ImageRef | null {
    try {
      return this.save(base64);
    } catch {
      return null;
    }
  }

  read(id: string): { mimeType: string; data: string } {
    if (!ID.test(id)) throw new Error('No such image.');
    for (const [mimeType, ext] of Object.entries(EXT)) {
      const file = path.join(this.dir, `${id}.${ext}`);
      if (existsSync(file)) return { mimeType, data: readFileSync(file).toString('base64') };
    }
    throw new Error('That image is gone from the data folder.');
  }
}
