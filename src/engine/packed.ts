// What a command gave back is most of what the app stores of a chat. A long one stands packed in its line of the
// transcript: its beginning as it is, and the rest behind it in `z`. Nothing of it is lost, whatever the CLI does with its
// own files, and it is unpacked when somebody reads it.
import { setImmediate as breath } from 'node:timers/promises';
import { promisify } from 'node:util';
import { brotliCompress, brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib';
import type { TranscriptEvent, TranscriptItem } from '../shared/protocol.js';

type Result = Extract<TranscriptItem, { type: 'tool_result' }>;

const CLEAR = 600; // letters that stay as they are
const LONG = 1_200;
const AT_ONCE = 100_000; // packing so many takes 2 ms; a longer one is packed on another thread
const SLICE_MS = 12; // of work before the engine may do something else
// Ends the beginning, for a version of the app that does not know `z`. No other one shows it.
const NEWER = '\n… (the rest needs a newer version of the app)';
const HOW = { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } };

const isLong = (item: TranscriptItem): item is Result => item.type === 'tool_result' && item.text.length > LONG;
// As JSON, or half a letter (texts are cut anywhere) would not come back.
const restOf = (item: Result): string => JSON.stringify(item.text.slice(CLEAR));
const line = (item: Result, z: Buffer): string => JSON.stringify({ ...item, text: item.text.slice(0, CLEAR) + NEWER, z: z.toString('base64') });

// A line as it is stored. later: it is very long, or there is no time now, and it stands there unpacked until this has come.
export function packed(item: TranscriptItem, now: boolean): { text: string; plain: boolean; later?: Promise<string> } {
  if (!isLong(item)) return { text: JSON.stringify(item), plain: true };
  if (now && item.text.length <= AT_ONCE) return { text: line(item, brotliCompressSync(restOf(item), HOW)), plain: false };
  return { text: JSON.stringify(item), plain: true, later: promisify(brotliCompress)(restOf(item), HOW).then((z) => line(item, z)) };
}

const beginnings = new WeakMap<TranscriptItem, string>(); // of those that are unpacked when somebody asks for their text

export function unpacked(text: string): TranscriptItem {
  const { item, z } = parted(text);
  if (z === undefined || item.type !== 'tool_result') return item;
  const begins = item.text;
  let all: string | undefined;
  Object.defineProperty(item, 'text', { enumerable: true, configurable: true, get: () => (all ??= begins + unpack(z)) });
  beginnings.set(item, begins);
  return item;
}

function parted(text: string): { item: TranscriptItem; z?: string } {
  const { z, ...rest } = JSON.parse(text) as TranscriptItem & { z?: string };
  const item = rest as TranscriptItem;
  if (z !== undefined && item.type === 'tool_result' && item.text.endsWith(NEWER)) item.text = item.text.slice(0, -NEWER.length);
  return { item, z };
}

function unpack(z: string): string {
  try {
    return JSON.parse(brotliDecompressSync(Buffer.from(z, 'base64')).toString('utf8')) as string;
  } catch {
    return '\n… (the rest could not be read)'; // one damaged line must not take the others of the chat with it
  }
}

// How long a line is as whoever reads it gets it, and not as it is stored.
export const lengthOf = (text: string, item: TranscriptItem): number => Math.max(text.length, item.type === 'tool_result' ? item.text.length : 0);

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
