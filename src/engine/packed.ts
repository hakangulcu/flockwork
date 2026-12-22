// What a command gave back is most of what the app stores of a chat. A long one stands packed in its line of the
// transcript: its beginning as it is, and the rest behind it in `z`. Nothing of it is lost, whatever the CLI does with its
// own files, and it is unpacked when somebody reads it.
import { setImmediate as breath } from 'node:timers/promises';
import { promisify } from 'node:util';
import { brotliCompress, brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib';
import type { TranscriptEvent, TranscriptItem } from '../shared/protocol.js';

type Result = Extract<TranscriptItem, { type: 'tool_result' }>;

const CLEAR = 600; // letters that stay as they are: all that the trail of an order needs of a result (trail.ts)
const LONG = 1_200;
const AT_ONCE = 100_000; // packing so many takes 2 ms; a longer one is packed on another thread
const SLICE_MS = 12; // of work before the engine may do something else
const HOW = { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } };

const isLong = (item: TranscriptItem): item is Result => item.type === 'tool_result' && item.text.length > LONG;
// As JSON, or half a letter (texts are cut anywhere) would not come back.
const restOf = (item: Result): string => JSON.stringify(item.text.slice(CLEAR));
const line = (item: Result, z: Buffer): string => JSON.stringify({ ...item, text: item.text.slice(0, CLEAR), z: z.toString('base64') });

// A line as it is stored. later: it is very long, and stands there unpacked until this has come.
export function packed(item: TranscriptItem): { text: string; plain: boolean; later?: Promise<string> } {
  if (!isLong(item)) return { text: JSON.stringify(item), plain: true };
  if (item.text.length <= AT_ONCE) return { text: line(item, brotliCompressSync(restOf(item), HOW)), plain: false };
  return { text: JSON.stringify(item), plain: true, later: promisify(brotliCompress)(restOf(item), HOW).then((z) => line(item, z)) };
}

const beginnings = new WeakMap<TranscriptItem, string>(); // of those that are unpacked when somebody asks for their text

export function unpacked(text: string): TranscriptItem {
  const { z, ...item } = JSON.parse(text) as TranscriptItem & { z?: string };
  if (z === undefined || item.type !== 'tool_result') return item as TranscriptItem;
  const begins = item.text;
  let all: string | undefined;
  Object.defineProperty(item, 'text', { enumerable: true, configurable: true, get: () => (all ??= begins + (JSON.parse(brotliDecompressSync(Buffer.from(z, 'base64')).toString('utf8')) as string)) });
  beginnings.set(item as TranscriptItem, begins);
  return item as TranscriptItem;
}

export function beginningOnly(text: string): TranscriptItem {
  const { z: _, ...item } = JSON.parse(text) as TranscriptItem & { z?: string };
  return item as TranscriptItem;
}

// The first letters of a result, for one who looks through many.
export const beginningOf = (item: Result): string => beginnings.get(item) ?? item.text;

// Unpacks them all. Many can be long: others get their turn in between.
export async function allUnpacked(events: TranscriptEvent[]): Promise<TranscriptEvent[]> {
  let since = performance.now();
  for (const { item } of events) {
    if (item.type !== 'tool_result' || !beginnings.has(item)) continue;
    void item.text;
    if (performance.now() - since < SLICE_MS) continue;
    await breath();
    since = performance.now();
  }
  return events;
}
