// A CLI in a pseudo-terminal: what it drew, so that a window can show it at once, and the keys that go to it.

import { accessSync, chmodSync, closeSync, constants, existsSync, fstatSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Terminal } from '@xterm/xterm';
import type { IPty } from 'node-pty';
import { Modes } from '../../shared/modes.js';
import type { ChatScreen } from './types.js';

const require = createRequire(import.meta.url);

// How much of what a CLI drew is kept, in characters. A CLI that draws on a screen of its own (Claude's "fullscreen")
// needs only the last picture; else this is also what can be scrolled back to after a window opens.
const KEEP = 1_000_000;
const PACK = 64_000; // so many characters are packed at a time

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
  const pty = require('node-pty') as typeof import('node-pty');
  return process.platform === 'darwin' ? { ...pty, spawn: (...args) => withoutSpare(() => pty.spawn(...args)) } : pty;
}

// On a Mac node-pty (1.1.0) opens a second pseudo-terminal at each start, and never closes it. The Mac has 511 for all
// programs: without this no terminal could be opened any more after so many starts. Only node-pty opens them here, so each
// that is not the one of a running CLI is such a spare.
const inUse = new Map<number, IPty>();
function withoutSpare(start: () => IPty): IPty {
  const term = start();
  const { fd } = term as IPty & { fd: number };
  inUse.set(fd, term);
  term.onExit(() => inUse.get(fd) === term && inUse.delete(fd)); // another can have the number by then
  const kind = (n: number) => {
    try {
      return fstatSync(n).rdev >>> 24; // the major number of the device
    } catch {
      return null; // nothing is open there
    }
  };
  const pty = kind(fd);
  for (let n = 3; n <= fd + 8; n++) if (!inUse.has(n) && kind(n) === pty) closeSync(n);
  return term;
}

// What was drawn so far, without its oldest part when it grew too long. It comes in ten thousands of small pieces, and a string
// takes two bytes for each letter once one of them is like those of the spinner. So all but the newest is kept as UTF-8.
export class Drawn {
  private packs: { bytes: Buffer; as: BufferEncoding }[] = [];
  private parts: string[] = []; // not packed yet
  private unpacked = 0; // their size
  private size = 0; // of all
  private readonly modes = new Modes();
  whole = true;

  constructor(private readonly keep = KEEP) {}

  push(data: string): void {
    this.modes.read(data);
    this.parts.push(data);
    this.unpacked += data.length;
    this.size += data.length;
    if (this.size > this.keep * 1.25) {
      const text = this.all.slice(-this.keep);
      const kept = text.slice(Math.max(0, text.indexOf('\x1b'))); // not from the middle of a sequence
      this.size = kept.length;
      this.whole = false;
      this.packs = [];
      this.pack(kept);
    } else if (this.unpacked >= PACK) this.pack(this.parts.join(''));
  }

  private pack(text: string): void {
    const as = /\p{Surrogate}/u.test(text) ? 'utf16le' : 'utf8'; // half of a sign, cut in two by a piece, has no UTF-8
    this.packs.push({ bytes: Buffer.from(text, as), as });
    this.parts = [];
    this.unpacked = 0;
  }

  private get all(): string {
    return this.packs.map((p) => p.bytes.toString(p.as)).join('') + this.parts.join('');
  }

  get text(): string {
    if (this.whole) return this.all;
    this.modes.set.delete('2026'); // "hold the picture back": only for one frame
    return `\x1bc${[...this.modes.set].map(([name, on]) => `\x1b[?${name}${on}`).join('')}${this.all}`;
  }
}

// The rows of a screen, as a terminal shows them.
export class DrawnRows {
  private readonly model: Terminal;
  private closed = false;

  constructor(private readonly size: () => { cols: number; rows: number }) {
    const { Terminal: Model } = require('@xterm/xterm') as typeof import('@xterm/xterm');
    this.model = new Model({ ...size(), scrollback: 0, allowProposedApi: true });
  }

  draw(data: string): void {
    if (this.closed) return;
    const { cols, rows } = this.size();
    if (cols !== this.model.cols || rows !== this.model.rows) this.model.write('', () => this.closed || this.model.resize(cols, rows));
    this.model.write(data);
  }

  // Once all that was drawn so far is in the rows.
  drawn(then: () => void): void {
    this.model.write('', then);
  }

  get rows(): string[] {
    return this.read().map((r) => r.text);
  }

  // What stands there, line by line: one that goes on in the next row is one line.
  lines(): string[] {
    const lines: string[] = [];
    for (const { text, goesOn } of this.read()) {
      if (goesOn && lines.length) lines.push(lines.pop()! + text);
      else lines.push(text);
    }
    return lines.map((l) => l.trim()).filter(Boolean);
  }

  close(): void {
    if (!this.closed) this.model.dispose();
    this.closed = true;
  }

  private read(): { text: string; goesOn: boolean }[] {
    const { active } = this.model.buffer;
    return Array.from({ length: this.model.rows }, (_, y) => {
      const line = active.getLine(active.baseY + y);
      return { text: line?.translateToString(true) ?? '', goesOn: !!line?.isWrapped };
    });
  }
}

export class PtyScreen implements ChatScreen {
  private readonly drawn = new Drawn();
  private readonly listeners = new Set<(data: string) => void>();
  size: { cols: number; rows: number }; // what it was last given, also while repaint() has it a row shorter
  private back: NodeJS.Timeout | undefined;

  constructor(
    private readonly pty: IPty,
    private readonly onKeys: (data: string) => void,
  ) {
    this.size = { cols: pty.cols, rows: pty.rows };
    pty.onData((data) => {
      this.drawn.push(data);
      for (const l of this.listeners) l(data);
    });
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
    if (cols === this.size.cols && rows === this.size.rows) return;
    this.size = { cols, rows };
    clearTimeout(this.back);
    this.draws(rows);
  }

  private draws(rows: number): void {
    try {
      this.pty.resize(this.size.cols, rows);
    } catch {
      // it has just ended
    }
  }

  // A CLI draws all it shows again when its size changes.
  repaint(): void {
    if (this.drawn.whole) return;
    this.draws(this.size.rows - 1);
    clearTimeout(this.back);
    this.back = setTimeout(() => this.draws(this.size.rows), 50).unref();
  }
}
