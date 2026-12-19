// The log file: what the app and the engine say, for when something went wrong. It only ever holds what may be read by
// whoever helps to find the fault: no message texts and no keys (shared/clean.ts; the engine leaves out the texts it knows).
import { appendFileSync, chmodSync, mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';
import { oneLine, withoutSecrets } from '../shared/clean.js';

const MAX_BYTES = 5 * 1024 * 1024; // then it becomes the old file, and the old one before it goes
const MAX_LINE = 4_000;

// Local time with its offset: "2026-12-19 14:02:11.123 +01:00".
function stamp(at: Date): string {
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
    const line = withoutSecrets(oneLine(text)).slice(0, MAX_LINE);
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

// An uncaught error of the window, as its console says it; null for any other message. Its text stays only where the
// browser wrote it about the code: the others can quote what the window shows.
export function windowError(message: string): string | null {
  const [, name, text = ''] = /^Uncaught (?:\(in promise\) )?(\w+)(?::\s*(.*))?/s.exec(message) ?? [];
  if (!name) return null;
  if (/^(Type|Reference|Range)Error$/.test(name)) return `${name}: ${oneLine(text).slice(0, 300)}`;
  return /^Minified React error #\d+/.exec(text)?.[0] ?? `${name}, its text left out`;
}
