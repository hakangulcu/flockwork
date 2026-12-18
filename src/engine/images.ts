// Images in transcripts (pasted by the user or returned by a tool) are kept as files in the data folder,
// <data>/images/<id>.<ext>, never inside SQLite rows. The window loads them by id with get_image.

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { IMAGE_MAX_BYTES, IMAGE_TYPES, type ImageRef } from '../shared/protocol.js';

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

// Why an image cannot be kept or sent, or null when it can.
export function imageProblem(mimeType: string, bytes: number): string | null {
  if (!IMAGE_TYPES.includes(mimeType)) return `Images must be PNG, JPEG, GIF or WebP, not ${mimeType || 'an unknown type'}.`;
  if (bytes > IMAGE_MAX_BYTES) return `The image is ${mb(bytes)}; images up to ${mb(IMAGE_MAX_BYTES)} can be sent.`;
  if (bytes === 0) return 'The image is empty.';
  return null;
}

export class ImageStore {
  constructor(private readonly dir: string) {}

  // Throws with a clear message when the image is too large or of a type the app does not keep.
  save(mimeType: string, base64: string): ImageRef {
    const data = Buffer.from(base64, 'base64');
    const problem = imageProblem(mimeType, data.length);
    if (problem) throw new Error(problem);
    mkdirSync(this.dir, { recursive: true });
    const id = randomUUID();
    writeFileSync(path.join(this.dir, `${id}.${EXT[mimeType]}`), data);
    return { id, mimeType, bytes: data.length };
  }

  // As save(), but null instead of an error: for images a tool returned.
  trySave(mimeType: string, base64: string): ImageRef | null {
    try {
      return this.save(mimeType, base64);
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
