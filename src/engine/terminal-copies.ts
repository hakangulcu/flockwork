// The terminals of chats that the user started by typing `claude` or `agy` himself, as their companions show them (src/orch/companion.cts).
// Only a copy: his terminal leads, nothing goes into it from here, and only it answers what the CLI asks its terminal. The copy is kept in
// memory only, at most about a million characters, and is gone with the companion. It goes to the windows and to nobody else.
//
// Which chat it is says the process, in what the finder sees at each look: so /clear and /resume are followed by themselves. A terminal of which no
// chat is known is kept, and shown by nobody.
import { StringDecoder } from 'node:string_decoder';
import { Modes } from '../shared/modes.js';
import type { FromCompanion, Size } from '../shared/orch.js';
import type { Chat, Id } from '../shared/protocol.js';
import type { Proc } from './caller.js';
import type { ChatScreen, OpenSession, ScreenPart } from './adapters/types.js';

const KEEP = 1_000_000;

export class TerminalCopy implements ChatScreen {
  size: Size = { cols: 80, rows: 24 };
  suspended = false; // Ctrl+Z
  private kept: { size: Size; pieces: string[]; length: number }[] = [];
  private length = 0;
  private whole = true;
  private modes = new Modes();
  private decoder = new StringDecoder('utf8');
  private onDrawn: (data: string) => void = () => {};
  private onSized: () => void = () => {};
  onSuspended: () => void = () => {};

  // holder: the process that the CLI runs under in that terminal.
  constructor(readonly holder: number) {}

  // What its companion says. Throws when it is not from one.
  hear(m: FromCompanion): void {
    if (m.type === 'data') {
      const text = this.decoder.write(Buffer.from(m.data, 'base64'));
      if (text) this.draw(text);
    } else if (m.type === 'size' || m.type === 'gap') {
      if (m.type === 'gap') this.forget();
      this.size = { cols: m.cols, rows: m.rows };
      this.onSized();
    } else if (m.type === 'suspended') {
      this.suspended = m.on;
      this.onSuspended();
    }
  }

  private draw(text: string): void {
    this.modes.read(text);
    let last = this.kept.at(-1);
    if (last?.size !== this.size) this.kept.push((last = { size: this.size, pieces: [], length: 0 }));
    last.pieces.push(text);
    last.length += text.length;
    this.length += text.length;
    if (this.length > KEEP * 1.25) this.cut();
    this.onDrawn(text);
  }

  private cut(): void {
    this.whole = false;
    while (this.length > KEEP) {
      const [first] = this.kept as [(typeof this.kept)[number]];
      const over = this.length - KEEP;
      this.length -= first.length;
      if (first.length <= over) {
        this.kept.shift();
        continue;
      }
      const text = first.pieces.join('').slice(over);
      first.pieces = [text.slice(Math.max(0, text.indexOf('\x1b')))]; // not from the middle of a sequence
      first.length = first.pieces[0]!.length;
      this.length += first.length;
      return;
    }
  }

  // Only how the terminal was switched stays.
  private forget(): void {
    this.whole = false;
    this.kept = [];
    this.length = 0;
    this.decoder = new StringDecoder('utf8');
  }

  get parts(): ScreenPart[] {
    const parts = this.kept.map(({ size, pieces }) => ({ size, data: pieces.join('') }));
    if (!parts.length || parts.at(-1)!.size !== this.size) parts.push({ size: this.size, data: '' });
    if (this.whole) return parts;
    this.modes.set.delete('2026'); // "hold the picture back": only for one frame
    parts[0]!.data = `\x1bc${[...this.modes.set].map(([name, on]) => `\x1b[?${name}${on}`).join('')}${parts[0]!.data}`;
    return parts;
  }

  get text(): string {
    return this.parts.map((p) => p.data).join('');
  }

  // One listener each: the chat that has this terminal now.
  onData(listener: (data: string) => void): void {
    this.onDrawn = listener;
  }

  onSize(listener: () => void): void {
    this.onSized = listener;
  }

  type(): void {
    throw new Error(THERE);
  }

  resize(): void {} // his terminal leads
  repaint(): void {} // it would flicker in his window
}

export const THERE = 'You type to this chat in your own terminal. Here you only see it.';

export interface CopiesDeps {
  chatOf(session: OpenSession): Chat | undefined; // one that is open outside the app
  changed(copy: TerminalCopy, was: Id | null, is: Id | null): void;
  suspended(copy: TerminalCopy, id: Id): void; // or not any more
}

export class TerminalCopies {
  private readonly all = new Map<TerminalCopy, Id | null>();

  constructor(private readonly deps: CopiesDeps) {}

  came(copy: TerminalCopy): void {
    this.all.set(copy, null);
    copy.onSuspended = () => {
      const id = this.all.get(copy);
      if (id) this.deps.suspended(copy, id);
    };
  }

  gone(copy: TerminalCopy): void {
    this.move(copy, null);
    this.all.delete(copy);
  }

  of(chatId: Id): TerminalCopy | undefined {
    return [...this.all].find(([, id]) => id === chatId)?.[0];
  }

  // The sessions that the finder sees open now. One that it does not see says nothing: a look can fail.
  look(sessions: readonly OpenSession[], processes: readonly Proc[]): void {
    if (!this.all.size) return;
    const above = new Map(processes.map((p) => [p.pid, p.ppid]));
    const open = new Map(sessions.map((s) => [s.pid, s]));
    // The first CLI below the holder. One that this CLI started has another above it.
    const holderOf = (s: OpenSession): number | undefined => {
      const seen = new Set<number>();
      for (let pid = above.get(s.pid); pid && !seen.has(pid) && !open.has(pid); pid = above.get(pid)) {
        if (holders.has(pid)) return pid;
        seen.add(pid);
      }
      return undefined;
    };
    const holders = new Map([...this.all.keys()].map((c) => [c.holder, c]));
    for (const s of sessions) {
      if (s.headless) continue;
      const copy = holders.get(holderOf(s) ?? 0);
      if (copy) this.move(copy, this.deps.chatOf(s)?.id ?? null);
    }
  }

  private move(copy: TerminalCopy, is: Id | null): void {
    const was = this.all.get(copy) ?? null;
    if (was === is) return;
    this.all.set(copy, is);
    this.deps.changed(copy, was, is);
  }
}
