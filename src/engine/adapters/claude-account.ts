// The one question of its own that the app answers for the user: "This session belongs to another account", which the CLI
// asks on its screen when it takes up a session that another login started (2.1.353). It counts only for a copy that the app
// made itself, when it moved the chat here. The app chose that account on the user's word, so it picks "Copy to <login> and
// continue". What the CLI draws is read here, in the terminal model that the window uses too, because nothing else says
// which line the pointer stands on. Whatever differs from the screen known here is the user's.

import { createRequire } from 'node:module';
import type { Terminal } from '@xterm/xterm';

const LOOK_MS = 100;
const MENU_MS = 1_000; // a menu that has just opened takes no key yet, and is drawn by then
const TAKES_MS = 5_000; // the CLI goes on within this after the answer
const COPY = 2; // the third line

// Where the pointer stands in the question (0 to 2), when these rows end in it. login: who the app knows to be signed in.
export function accountPointer(rows: string[], login: string | null): number | null {
  const lines = rows.map((r) => r.trim().replace(/\s+/g, ' ')).filter(Boolean);
  const [started, signedIn, ...menu] = lines.slice(lines.lastIndexOf('This session belongs to another account') + 1);
  const to = /^Logged in as (\S+)$/.exec(signedIn ?? '')?.[1];
  if (!to || lines.at(-7) !== 'This session belongs to another account' || !started?.startsWith('Started as ')) return null;
  if (login && login.toLowerCase() !== to.toLowerCase()) return null;
  const known = ['Exit Claude Code', 'Change login', `Copy to ${to} and continue`, 'enter to confirm · esc to exit'];
  if (menu.length !== known.length || !known.every((text, i) => menu[i]!.replace(/^❯ /, '') === text)) return null;
  const pointed = menu.flatMap((text, i) => (text.startsWith('❯ ') ? [i] : []));
  return pointed.length === 1 && pointed[0]! <= COPY ? pointed[0]! : null;
}

export class AccountQuestion {
  private readonly model: Terminal;
  private readonly timer: NodeJS.Timeout;
  private over = false; // answered, or left to the user
  private answeredAt = -Infinity;
  private openedAt: number | null = null; // when the CLI said that it waits
  private seenAt: number | null = null; // when the question stood there first
  private lastAt = 0; // and last
  private pressed: { from: number; at: number } | null = null; // an arrow that the screen does not show yet

  constructor(
    private readonly login: string | null,
    private readonly cli: {
      size(): { cols: number; rows: number };
      waits(): boolean; // it says that a question or a menu is open
      press(key: string): void;
      answered(): void;
    },
  ) {
    const { Terminal: Model } = createRequire(import.meta.url)('@xterm/xterm') as typeof import('@xterm/xterm');
    this.model = new Model({ ...cli.size(), scrollback: 0, allowProposedApi: true });
    this.timer = setInterval(() => this.look(), LOOK_MS);
    this.timer.unref();
  }

  draw(data: string): void {
    if (this.over) return;
    const { cols, rows } = this.cli.size();
    if (cols !== this.model.cols || rows !== this.model.rows) this.model.write('', () => this.over || this.model.resize(cols, rows));
    this.model.write(data);
  }

  // The CLI waits: is that this question, which the app answers or has just answered? Also while it cannot tell yet.
  get mine(): boolean {
    const now = Date.now();
    if (this.over) return now - this.answeredAt < TAKES_MS;
    return this.seenAt !== null || this.openedAt === null || now - this.openedAt < MENU_MS;
  }

  // The user types there, or the chat has started: from here on every question is the user's.
  end(): void {
    if (this.over) return;
    this.over = true;
    clearInterval(this.timer);
    this.model.dispose();
  }

  private look(): void {
    if (!this.cli.waits()) {
      this.openedAt = this.seenAt = null;
      return;
    }
    const now = Date.now();
    this.openedAt ??= now;
    const { active } = this.model.buffer;
    const rows = Array.from({ length: this.model.rows }, (_, y) => active.getLine(active.baseY + y)?.translateToString(true) ?? '');
    const pointer = accountPointer(rows, this.login);
    if (pointer === null) {
      if (this.seenAt !== null && now - this.lastAt > MENU_MS) this.end(); // not half drawn: something else took its place
      return;
    }
    this.seenAt ??= now;
    this.lastAt = now;
    if (now - this.seenAt < MENU_MS) return;
    if (this.pressed) {
      // One arrow at a time, and never a second for one that got lost: both could still come, and the Enter would exit.
      if (pointer === this.pressed.from && now - this.pressed.at < MENU_MS) return;
      if (pointer !== this.pressed.from + 1) return this.end();
      this.pressed = null;
    }
    if (pointer < COPY) {
      this.pressed = { from: pointer, at: now };
      return this.cli.press('\x1b[B');
    }
    this.end();
    this.answeredAt = now;
    this.cli.press('\r');
    this.cli.answered();
  }
}
