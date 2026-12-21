// The log file: what the app and the engine say, for when something went wrong. It only ever holds what may be read by
// whoever helps to find the fault: no message texts, no names of chats and no keys (shared/clean.ts).
// The app writes it; the engine only writes to it itself when the app is gone.
import { appendFileSync, chmodSync, mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';
import { oneLine, withoutSecrets } from '../shared/clean.js';

const MAX_BYTES = 5 * 1024 * 1024; // then it becomes the old file, and the old one before it goes

// Local time with its offset: "2026-12-19 14:02:11.123 +01:00".
export function stamp(at: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  const offset = -at.getTimezoneOffset();
  const local = new Date(at.getTime() + offset * 60_000).toISOString().slice(0, -1).replace('T', ' ');
  return `${local} ${offset < 0 ? '-' : '+'}${two(Math.trunc(Math.abs(offset) / 60))}:${two(Math.abs(offset) % 60)}`;
}

// Returns what writes a line to the terminal and to <dir>/orchestrator.log. Nothing is made before the first line. A file
// that cannot be written is said once and then left alone.
export function openLog(dir: string, { maxBytes = MAX_BYTES, print = (line: string): void => console.log(line) } = {}): (line: string) => void {
  const file = path.join(dir, 'orchestrator.log');
  let state: 'new' | 'open' | 'off' = 'new';
  return (text) => {
    const line = withoutSecrets(oneLine(text));
    print(line);
    if (state === 'off') return;
    try {
      const entry = `${stamp(new Date())} ${line}\n`;
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const size = statSync(file, { throwIfNoEntry: false })?.size;
      if (size !== undefined && state === 'new') chmodSync(file, 0o600);
      if (size && size + Buffer.byteLength(entry) > maxBytes) renameSync(file, path.join(dir, 'orchestrator.1.log'));
      appendFileSync(file, entry, { mode: 0o600 });
      state = 'open';
    } catch (e) {
      state = 'off';
      print(`[app] no log file from here on: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
}
