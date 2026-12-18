// A CLI in a pseudo-terminal: what it drew, so that a window can show it at once, and the keys that go to it.

import { accessSync, chmodSync, constants, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { IPty } from 'node-pty';
import type { ChatScreen } from './types.js';

const require = createRequire(import.meta.url);

// How much of what a CLI drew is kept, in characters. A CLI that draws on a screen of its own (Claude's "fullscreen")
// needs only the last picture; else this is also what can be scrolled back to after a window opens.
const KEEP = 1_000_000;
const MODE = /\x1b\[\?([\d;]+)([hl])/g;

// node-pty with its prebuilt binary. npm unpacks the small program it starts processes with without the right to run it.
export function loadPty(): typeof import('node-pty') {
  const root = path.dirname(require.resolve('node-pty/package.json'));
  for (const dir of ['build/Release', `prebuilds/${process.platform}-${process.arch}`]) {
    const helper = path.join(root, dir, 'spawn-helper');
    if (!existsSync(helper)) continue;
    try {
      accessSync(helper, constants.X_OK);
    } catch {
      chmodSync(helper, 0o755);
    }
  }
  return require('node-pty') as typeof import('node-pty');
}

// What was drawn so far, without its oldest part when it grew too long.
export class Drawn {
  private parts: string[] = [];
  private size = 0;
  private readonly modes = new Map<string, string>(); // the terminal's switches as last set: the mouse, the second screen
  private tail = ''; // a switch may come in two pieces
  whole = true;

  constructor(private readonly keep = KEEP) {}

  push(data: string): void {
    const seen = this.tail + data;
    for (const [, names, on] of seen.matchAll(MODE)) for (const name of names!.split(';')) this.modes.set(name, on!);
    this.tail = /\x1b[^a-zA-Z]{0,30}$/.exec(seen.slice(-31))?.[0] ?? '';
    this.parts.push(data);
    this.size += data.length;
    if (this.size <= this.keep * 1.25) return;
    const text = this.parts.join('').slice(-this.keep);
    this.parts = [text.slice(Math.max(0, text.indexOf('\x1b')))]; // not from the middle of a sequence
    this.size = this.parts[0]!.length;
    this.whole = false;
  }

  get text(): string {
    if (this.whole) return this.parts.join('');
    this.modes.delete('2026'); // "hold the picture back": only for one frame
    return `\x1bc${[...this.modes].map(([name, on]) => `\x1b[?${name}${on}`).join('')}${this.parts.join('')}`;
  }
}

export class PtyScreen implements ChatScreen {
  private readonly drawn = new Drawn();
  private readonly listeners = new Set<(data: string) => void>();

  constructor(
    private readonly pty: IPty,
    private readonly onKeys: (data: string) => void,
  ) {
    pty.onData((data) => {
      this.drawn.push(data);
      for (const l of this.listeners) l(data);
    });
  }

  get size(): { cols: number; rows: number } {
    return { cols: this.pty.cols, rows: this.pty.rows };
  }

  get text(): string {
    return this.drawn.text;
  }

  onData(listener: (data: string) => void): void {
    this.listeners.add(listener);
  }

  type(data: string): void {
    this.onKeys(data);
  }

  resize(cols: number, rows: number): void {
    if (cols === this.pty.cols && rows === this.pty.rows) return;
    try {
      this.pty.resize(cols, rows);
    } catch {
      // it has just ended
    }
  }

  // A CLI draws all it shows again when its size changes.
  repaint(): void {
    if (this.drawn.whole) return;
    const { cols, rows } = this.size;
    this.resize(cols, rows - 1);
    setTimeout(() => this.resize(cols, rows), 50).unref();
  }
}
