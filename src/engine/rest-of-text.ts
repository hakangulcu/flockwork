// What the agents of a chat outside the app bring back stands in the files of the CLI, and was three quarters of all that
// the app stored. The app keeps the beginning of a long one, and where the whole stands.
import { closeSync, openSync, readSync } from 'node:fs';
import { setImmediate as breath } from 'node:timers/promises';
import type { TranscriptEvent, TranscriptItem } from '../shared/protocol.js';
import { BLANK, parseClaudeLines } from './adapters/claude-history.js';

// The line of a file that has the whole text.
export interface Place {
  file: string;
  from: number;
  bytes: number;
}
type Kept = TranscriptItem & { rest?: Place };

const KEPT_TEXT = 600; // as much as the trail of an order shows of a result (trail.ts)
const LONG_TEXT = 1_200; // below that, the place takes up what is won
const SLICE_MS = 12; // of work before the engine may do something else

export const kept = (item: TranscriptItem, rest: Place): Kept => (item.type === 'tool_result' && item.text.length > LONG_TEXT ? { ...item, text: item.text.slice(0, KEPT_TEXT), rest } : item);

export function whole(item: Kept): TranscriptItem {
  if (!item.rest) return item;
  const { rest, ...said } = item;
  if (said.type !== 'tool_result') return said;
  return { ...said, text: textAt(rest, said.callId, said.text) ?? `${said.text}\n… (the rest was in a file of the CLI that is gone)` };
}

// Many can be long: others get their turn in between.
export async function allWhole(events: TranscriptEvent[]): Promise<TranscriptEvent[]> {
  let since = performance.now();
  for (const e of events) {
    e.item = whole(e.item);
    if (performance.now() - since < SLICE_MS) continue;
    await breath();
    since = performance.now();
  }
  return events;
}

// Null: the file is gone, or something else stands there now.
function textAt({ file, from, bytes }: Place, callId: string, begins: string): string | null {
  let fd: number | null = null;
  try {
    fd = openSync(file, 'r');
    const line = Buffer.alloc(bytes);
    readSync(fd, line, 0, bytes, from);
    const found = parseClaudeLines([line.toString('utf8')], BLANK, 'append', 'its agent').entries.find(({ item }) => item.type === 'tool_result' && item.callId === callId)?.item;
    return found?.type === 'tool_result' && found.text.startsWith(begins) ? found.text : null;
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}
