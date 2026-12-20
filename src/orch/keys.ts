// What the terminal sends, on its way to the chat. A terminal hands a long paste, and sometimes a key, over in pieces; the
// app follows what stands in the CLI's line by whole ones, so they are put together here.
import { StringDecoder } from 'node:string_decoder';
import { keysOf } from '../engine/adapters/screen-keys.js';

const PASTE = '\x1b[200~';
const PASTE_END = '\x1b[201~';
const PASTE_MAX = 500_000; // a longer one goes in pieces after all
const HALF = /\x1b(?:\[(?:[<?>=]?[\d;:]*\$?|M[\s\S]{0,2})|O|[\]P_][^\x07\x1b]*\x1b?)?$/;
const ESC_MS = 30; // a lone Esc is the Esc key when nothing follows within this
const PASTE_MS = 2_000;
// Ctrl+\ as it is, and as terminals with newer keyboard protocols send it.
const LEAVE = /\x1c|\x1b\[92(?::\d*)*;(?:5|69|133|197)(?::1)?u|\x1b\[27;5;92~/g;
const PASTED = /\x1b\[200~[\s\S]*?(?:\x1b\[201~|$)/g;

export interface KeySink {
  keys(data: string): void;
  focus(): void;
  leave(): void;
}

export class Keys {
  wantsFocus = false; // the CLI asked to be told when its window has the focus
  private readonly decoder = new StringDecoder('utf8');
  private rest = '';
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly sink: KeySink) {}

  push(chunk: Buffer): void {
    clearTimeout(this.timer);
    this.rest += this.decoder.write(chunk);
    const cut = this.whole();
    const now = this.rest.slice(0, cut);
    this.rest = this.rest.slice(cut);
    if (this.rest) this.timer = setTimeout(() => this.flush(), this.rest.startsWith(PASTE) ? PASTE_MS : ESC_MS);
    this.pass(now);
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  // How much of it ends with a whole key or paste.
  private whole(): number {
    let from = 0;
    for (;;) {
      const start = this.rest.indexOf(PASTE, from);
      if (start < 0) return HALF.exec(this.rest.slice(from))?.index === undefined ? this.rest.length : from + HALF.exec(this.rest.slice(from))!.index;
      const end = this.rest.indexOf(PASTE_END, start);
      if (end < 0) return this.rest.length - start > PASTE_MAX ? this.rest.length : start;
      from = end + PASTE_END.length;
    }
  }

  private flush(): void {
    const now = this.rest;
    this.rest = '';
    this.pass(now);
  }

  private pass(data: string): void {
    const pasted = [...data.matchAll(PASTED)].map((m) => [m.index, m.index + m[0].length]);
    const leave = [...data.matchAll(LEAVE)].find((m) => !pasted.some(([from, to]) => m.index >= from! && m.index < to!));
    let out = '';
    for (const { key } of keysOf(leave ? data.slice(0, leave.index) : data)) {
      if (key === '\x1b[I') this.sink.focus();
      if ((key === '\x1b[I' || key === '\x1b[O') && !this.wantsFocus) continue;
      out += key;
    }
    if (out) this.sink.keys(out);
    if (leave) this.sink.leave();
  }
}
