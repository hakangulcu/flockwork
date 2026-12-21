// The one choice of its own that the app makes for the user at a CLI's start. A CLI that takes up a session of another login
// asks two questions on its screen (2.1.353): "This session belongs to another account", and once more, after "Copy to
// <login> and continue", whether to copy it there. It counts only for a copy that the app made itself, when it moved the chat
// here: the app chose that account on the user's word. What the CLI draws is read here, in the terminal model that the window
// uses too, because nothing else says which line the pointer stands on. Whatever differs from the screens known here is the
// user's.

import { createRequire } from 'node:module';
import type { Terminal } from '@xterm/xterm';

const LOOK_MS = 100;
const MENU_MS = 1_000; // a menu that has just opened takes no key yet, and is drawn by then
const TAKES_MS = 5_000; // the CLI asks the second one, or goes on, within this after an answer

const BELONGS = 'This session belongs to another account';
const SHARES = 'Continuing this conversation in a new account shares its history, including the files that Claude read, with that account.';

interface Asked {
  login: string; // the CLI's own
  pointer: number; // the line it stands on, of the options
}

// What the pointer goes to in the first question and in the second, line by line.
const COPY = [2, 0];

// The question that these rows end in, when it is the first of the two, or the second.
function askedIn(rows: string[], second: boolean): Asked | null {
  const lines = rows.map((r) => r.trim().replace(/\s+/g, ' ')).filter(Boolean);
  const isTitle = (l: string) => (second ? /^Copy this session to \S+\?$/.test(l) : l === BELONGS);
  const [title, ...rest] = lines.slice(lines.findLastIndex(isTitle));
  if (!title || !isTitle(title)) return null;
  const login = (second ? /to (\S+)\?$/.exec(title) : /^Logged in as (\S+)$/.exec(rest[1] ?? ''))?.[1];
  if (!login) return null;
  const menu = second ? ['Continue', 'Go Back', 'enter to confirm · esc to cancel'] : ['Exit Claude Code', 'Change login', `Copy to ${login} and continue`, 'enter to confirm · esc to exit'];
  const shown = rest.splice(-menu.length);
  if (second ? rest.join(' ') !== SHARES : rest.length !== 2 || !rest[0]!.startsWith('Started as ')) return null;
  if (shown.length !== menu.length || !menu.every((text, i) => shown[i]!.replace(/^❯ /, '') === text)) return null;
  const pointed = shown.flatMap((text, i) => (text.startsWith('❯ ') ? [i] : []));
  return pointed.length === 1 && pointed[0]! < menu.length - 1 ? { login, pointer: pointed[0]! } : null;
}

export class AccountQuestion {
  private readonly model: Terminal;
  private readonly timer: NodeJS.Timeout;
  private over = false; // both answered, or left to the user
  private step = 0; // how many are answered
  private answeredAt = -Infinity;
  private openedAt: number | null = null; // when the CLI said that it waits
  private seenAt: number | null = null; // when the question stood there first
  private lastAt = 0; // and last
  private pressed: { to: number; at: number } | null = null; // an arrow that the screen may not show yet

  // login: who the app knows to be signed in there.
  constructor(
    private login: string | null,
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

  // The CLI waits: is that one of the two, which the app answers or has just answered? Also while it cannot tell yet.
  get mine(): boolean {
    const now = Date.now();
    if (now - this.answeredAt < TAKES_MS) return true;
    return !this.over && (this.seenAt !== null || this.openedAt === null || now - this.openedAt < MENU_MS);
  }

  // The user types there, or the chat has started: from here on every question is the user's.
  end(): void {
    if (this.over) return;
    this.over = true;
    this.answeredAt = -Infinity;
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
    const asked = askedIn(rows, this.step === 1);
    if (!asked) {
      if (this.seenAt !== null && now - this.lastAt > MENU_MS) this.end(); // not half drawn: something else took its place
      return;
    }
    if (this.login && this.login.toLowerCase() !== asked.login.toLowerCase()) return this.end();
    this.seenAt ??= now;
    this.lastAt = now;
    if (now - this.seenAt < MENU_MS) return;
    const { pointer } = asked;
    if (this.pressed && pointer !== this.pressed.to) {
      // One arrow at a time, and never a second for one that got lost: both could still come, and the Enter would take
      // another line.
      if (now - this.pressed.at > MENU_MS) this.end();
      return;
    }
    const way = Math.sign(COPY[this.step]! - pointer);
    if (way) {
      this.pressed = { to: pointer + way, at: now };
      return this.cli.press(way > 0 ? '\x1b[B' : '\x1b[A');
    }
    this.login = asked.login; // the second one must name the same
    this.openedAt = this.seenAt = this.pressed = null;
    if (++this.step === COPY.length) this.end();
    this.answeredAt = now;
    this.cli.press('\r');
    this.cli.answered();
  }
}
