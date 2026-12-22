// What the user has half typed on a Gemini chat's screen, from the keys that go to it. agy puts no draft away, so the app
// types a message only into a line that is surely empty. It never reads the screen for this: after a key it cannot follow
// the line is 'unknown', and then the app waits. What the keys do was tried on agy 1.6.0:
// - Nothing clears the line at once: Esc and Ctrl+C leave it (a second Ctrl+C ends agy). Ctrl+U deletes up to the start of
//   the row, and at its start joins it with the one above.
// - Nothing tells that a menu is open. Every one of them closes with one Esc; two Esc on an idle chat open one more, which
//   can put an earlier prompt into the line.
// - Enter during a turn keeps the message until the turn ends. Esc then puts it back into the line.

import { commandOf, keysOf } from './screen-keys.js';

export type AgyLineState = 'empty' | 'text' | 'menu' | 'unknown';

const HARMLESS = new Set(['\x1b[Z', '\x1b[5~', '\x1b[6~', '\x0c', '\x0f', '\x13']); // Shift+Tab, Page Up and Down, Ctrl+L, O and S
const ROW_START = new Set(['\x1b[H', '\x1bOH', '\x01', '\x1b[1~']);
const ROW_END = new Set(['\x1b[F', '\x1bOF', '\x05', '\x1b[4~']);
const MOVES = new Set(['\x1b[D', '\x1bOD', '\x1b[C', '\x1bOC', '\x02', '\x06', '\x1bb', '\x1bf', '\x1b[1;3D', '\x1b[1;3C', '\x1b[1;5D', '\x1b[1;5C']);
const DELETES = new Set(['\x04', '\x0b', '\x17', '\x1b[3~', '\x1b\x7f', '\x1bd']); // these only take something away
const ARROWS = new Set(['\x1b[A', '\x1b[B', '\x1bOA', '\x1bOB']);
const ENTER_MS = 10_000; // agy says within this that it took a prompt
const DOUBLE_MS = 1_200; // two Esc within this may count as one double press
const ROWS = 10; // how long a text may be that came from somewhere else, such as an earlier prompt

export class AgyLine {
  lastKey = 0; // when the user last pressed one
  appText = false; // a message the app typed may still stand in it
  appRows = 0; // how long that one is
  private text = ''; // all that may stand in it, as far as it can be followed
  private exact = true; // it is just that, and the cursor stands at its end
  private lost = false;
  private unsure = false; // it was lost when the user pressed Enter, which may not have sent it
  private menu: 'command' | 'rewind' | 'help' | null = null; // may be open over the line
  private menuAt = 0;
  private clears = 0; // Ctrl+U, one after the other
  private escAt = -Infinity;
  private enters: { at: number; waits: boolean; command: string | null }[] = []; // when the user sent something; waits: until the turn ends

  // mode: question: agy's question takes the keys now, not the line. menu: it says that one does. busy: a turn runs.
  constructor(
    private readonly mode: () => 'question' | 'menu' | 'busy' | null,
    private readonly now: () => number = Date.now,
  ) {}

  get state(): AgyLineState {
    if (this.lost || this.unsure || this.appText) return 'unknown';
    return this.text ? 'text' : this.menu ? 'menu' : 'empty';
  }

  // Nothing of the user's is in it, or waits in agy for the end of the turn and would come back into it.
  get free(): boolean {
    return !this.text && !this.lost && !this.unsure && !this.menu && !this.enters.some((e) => e.waits);
  }

  // Did the user send the prompt that agy took now? Each Enter counts once. One on a command speaks only for a prompt that
  // starts with it: most commands send none.
  entered(prompt: string): boolean {
    this.enters = this.enters.filter((e) => e.waits || this.now() - e.at < ENTER_MS);
    const i = this.enters.findIndex((e) => !e.command || prompt.trim().startsWith(e.command));
    if (i < 0) return false;
    const [sent] = this.enters.splice(i, 1) as [(typeof this.enters)[number]];
    // It went out, with all that stood there: whatever hid the line then is closed.
    this.unsure = this.appText = false;
    if (this.menuAt <= sent.at) this.menu = null;
    return true;
  }

  // agy took a message of the app's, or the app deleted it.
  took(): void {
    this.appText = false;
  }

  // A command of the user's did what it is for, so its menu is closed.
  ran(): void {
    if (this.menu !== 'command') return;
    this.menu = null;
    if (!this.text) this.lost = this.unsure = false;
  }

  // A command of the app's may have opened a menu.
  opened(): void {
    this.open('command');
  }

  // What waited for the end of the turn runs now, or stands in the line again when the turn was interrupted.
  turnEnded(interrupted: boolean): void {
    if (interrupted && this.enters.some((e) => e.waits)) {
      this.lost = true;
      this.enters = this.enters.filter((e) => !e.waits);
    }
    for (const e of this.enters) if (e.waits) [e.at, e.waits] = [this.now(), false];
  }

  push(data: string): void {
    for (const { usual: key, paste, typed } of keysOf(data)) {
      if (!typed || !key) continue;
      this.lastKey = this.now();
      if (key !== '\x15') this.clears = 0;
      const mode = this.mode();
      const double = key === '\x1b' && this.now() - this.escAt < DOUBLE_MS;
      if (key === '\x1b') this.escAt = this.now();
      if (mode === 'question') continue;
      if (mode === 'menu') this.answer(key, paste);
      else if (this.menu) this.inMenu(key, paste, double);
      else if (paste !== null) this.insert(paste);
      else if (key === '\x1b') this.escape(double);
      else this.press(key);
    }
  }

  // The question may be one that a command of the chat only printed: then a text goes into the line.
  private answer(key: string, paste: string | null): void {
    if (paste !== null || (key >= ' ' && key < '\x7f' && !/^[0-9yn ]$/i.test(key)) || key > '\x7f') this.lost = true;
  }

  private inMenu(key: string, paste: string | null, double: boolean): void {
    if (key === '\x1b') {
      this.menu = null;
      if (double) this.open('rewind'); // if the first one closed it already
      return;
    }
    if (key === '\r' || key === '\x1bm') {
      this.lost = true;
      this.send(); // a command without a menu, and the next prompt after it
      if (this.menu === 'rewind') this.lost = true;
    } else if (paste !== null || (!key.startsWith('\x1b') && key >= ' ' && key !== '\x7f')) {
      this.insert(paste ?? key); // or it goes into the menu
      this.lost = true;
    }
  }

  private press(key: string): void {
    if (HARMLESS.has(key)) return;
    if (ARROWS.has(key)) {
      // Up and Down bring earlier prompts.
      if (this.text) this.exact = false;
      if (this.text || !key.endsWith('B')) this.lost = true;
      return;
    }
    if (ROW_START.has(key) || MOVES.has(key)) {
      this.exact &&= !this.text;
      return;
    }
    if (ROW_END.has(key)) {
      if (!this.text.includes('\n')) this.exact = true;
      return;
    }
    if (DELETES.has(key)) {
      this.exact &&= !this.text; // what is left may stay in `text`: rather too much than too little
      return;
    }
    switch (key) {
      case '\r':
      case '\x1bm':
        return this.enter(key);
      case '\n':
      case '\x1b\r':
        return this.insert('\n');
      case '\x7f':
      case '\b':
        if (this.exact) this.text = [...this.text].slice(0, -1).join('');
        return;
      case '\x15':
        return this.clearRow();
      case '\t':
        if (/^\/|@/.test(this.text)) this.lost = true; // it fills in a name
        return;
      case '\x03':
        return;
    }
    if (key === '?' && !this.text) this.open('help');
    else if (key < ' ' || key.startsWith('\x1b')) this.lost = true; // e.g. a search, an image, an undo
    else this.insert(key);
  }

  private enter(key: string): void {
    if (key === '\r' && this.exact && this.text.endsWith('\\')) {
      this.text = this.text.slice(0, -1);
      return this.insert('\n');
    }
    if (this.state === 'empty') return; // nothing to send
    if (/(^|\s)@\S*$/.test(this.text)) this.lost = true; // an open list of files takes the Enter
    const shell = this.text.startsWith('!');
    const command = /^\/[\w-]*(\s|$)/.test(this.text);
    if (shell) [this.text, this.exact] = ['', true];
    else this.send();
    if (command) this.open('command');
  }

  private send(): void {
    this.enters.push({ at: this.now(), waits: this.mode() === 'busy', command: commandOf(this.text) });
    this.unsure ||= this.lost;
    [this.text, this.exact, this.lost] = ['', true, false];
  }

  private open(menu: 'command' | 'rewind' | 'help'): void {
    this.menu = menu;
    this.menuAt = this.now();
  }

  private escape(double: boolean): void {
    if (this.text === '!') this.text = '';
    else if (double && this.text) this.lost = true;
    else if (double) this.open('rewind');
  }

  private clearRow(): void {
    this.clears++;
    if (this.exact && !this.lost && !this.unsure && !this.appText) {
      const row = this.text.lastIndexOf('\n') + 1;
      this.text = this.text.slice(0, row < this.text.length ? row : -1);
      return;
    }
    // From the end of the text, n rows need 2n - 1 of them.
    if (this.exact && this.clears >= 2 * (Math.max(ROWS, this.appRows) + this.text.split('\n').length) - 1) {
      this.text = '';
      this.lost = this.unsure = this.appText = false;
    }
  }

  private insert(text: string): void {
    this.text += text;
  }
}
