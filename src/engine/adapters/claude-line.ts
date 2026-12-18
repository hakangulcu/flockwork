// What the user has half typed on a chat's screen, from the keys that go to it. The app types messages into the same line,
// so it must know whether something is there. It never reads the screen for this: what it cannot follow is 'unknown', and
// then it types nothing. Which keys leave the line alone was tried on the CLI (2.1.353).

// text: a draft the CLI puts away and brings back around a message (Ctrl+S). command: a half-typed "/command" or
// "!command", which it would not bring back. unknown: anything may stand there. It is empty again after Ctrl+C, or once the
// CLI took what the user sent: a prompt or a command, or a menu that a command opened.
export type LineState = 'empty' | 'text' | 'command' | 'unknown';

const PASTE = /^\x1b\[200~([\s\S]*?)(?:\x1b\[201~|$)/;
// The terminal's own answers and reports, and the mouse: not typed.
const NOT_TYPED = /^(?:\x1b\[<[\d;]*[Mm]|\x1b\[M[\s\S]{3}|\x1b\[[IO]|\x1b\[[?>]?[\d;]*(?:c|R|n|\$y)|\x1b\[\?\d*u|\x1b\][\s\S]*?(?:\x07|\x1b\\)|\x1bP[\s\S]*?\x1b\\)/;
const CLICK = /^\x1b\[(?:<0;|M )/;
const KEY = /^\x1b(?:\[[\d;]*[A-Za-z~]|O[A-Za-z]|[^\x1b[\]OP])/;
// Keys that never change the line: Shift+Tab, Page Up and Down, Ctrl+L, Ctrl+T.
const HARMLESS = new Set(['\x1b[Z', '\x1b[5~', '\x1b[6~', '\x0c', '\x14']);
// These only move in it or delete forward. To the right they also take a suggestion, which an empty line can show.
const LEFT = new Set(['\x1b[D', '\x1bOD', '\x1b[H', '\x1bOH', '\x01', '\x02', '\x1bb', '\x1b[1;3D', '\x1b[1;5D']);
const RIGHT = new Set(['\x1b[C', '\x1bOC', '\x1b[F', '\x1bOF', '\x05', '\x06', '\x1bf', '\x1b[1;3C', '\x1b[1;5C']);
const FORWARD = new Set(['\x04', '\x0b', '\x1b[3~']);
const REWIND = ['rewind', 'checkpoint', 'undo']; // the one menu that puts an earlier prompt into the line
const ENTER_MS = 10_000; // the CLI says within this that it took a prompt
const ARROWS = new Set(['\x1b[A', '\x1b[B', '\x1bOA', '\x1bOB']);
// Two Esc on an idle chat within some 800 ms, whatever is pressed between them, are a double press: a draft goes, or
// without one the rewind menu opens. One that ends a turn or closes a menu is not the first of two.
const SURELY_DOUBLE_MS = 600;
const MAYBE_DOUBLE_MS = 1_200;
const LAG_MS = 2_000; // the app knows within this that a turn ended, or that a menu opened or closed

export class InputLine {
  lastKey = 0; // when the user last pressed one
  appText = false; // a message the app typed may still stand in it
  private text = ''; // as far as it can be followed; its first sign tells a command
  private exact = true; // a Backspace deletes the last sign of `text`
  private stash: string | null = null; // put away by the user with Ctrl+S
  private lost = false;
  private overlay = false; // Ctrl+O shows the whole transcript over the line
  private command: string | null = null; // its name was sent: the CLI may run it, or only write it out and wait for more
  private escaped = false; // the last key was an Esc on an idle chat
  private escAt = -Infinity; // the last Esc that the CLI may take as the first of two
  private endedAt = -Infinity; // the last Esc that ended a turn or closed a menu
  private rewind = false; // the rewind menu may be open: an Enter in it puts an earlier prompt into the line
  private enters: number[] = []; // when the user pressed Enter in it

  // mode: menu: a question or a menu takes the keys now, not the line. busy: Ctrl+C ends the turn, and a draft stays.
  constructor(
    private readonly mode: () => 'menu' | 'busy' | null,
    private readonly cols: () => number,
    private readonly now: () => number = Date.now,
  ) {}

  get state(): LineState {
    if (this.lost || this.overlay || this.appText) return 'unknown';
    if (!this.text) return 'empty';
    // A second draft would take the place of the one put away.
    return /^[/!]/.test(this.text) ? 'command' : this.stash === null ? 'text' : 'unknown';
  }

  // Nothing of the user's would be lost if the CLI ended now.
  get clear(): boolean {
    return this.state === 'empty' && this.stash === null;
  }

  // What is known to be in it now.
  set(text: string): void {
    this.text = text;
    this.exact = !text;
    this.lost = this.overlay = this.appText = this.rewind = false;
    this.command = null;
  }

  // A prompt of the user's went out: whatever hid the line is closed.
  sent(): void {
    if (this.state === 'unknown') this.set('');
  }

  // The CLI ran a command of the user's. A draft put away may be back by now.
  ran(): void {
    if (this.command !== null && this.stash === null) this.set('');
  }

  // The CLI took a message of the app's, and brought back what was put away for it.
  took(): void {
    this.appText = this.rewind = false;
    if (!this.text) this.unstash();
  }

  // The app cleared the line of a message that did not go out: the draft it put away for it is still away.
  cleared(): void {
    this.appText = false;
    if (this.text) [this.text, this.stash] = ['', this.text];
  }

  // Did the user send the prompt that the CLI took now? Each Enter counts once.
  entered(): boolean {
    this.enters = this.enters.filter((at) => this.now() - at < ENTER_MS);
    return this.enters.shift() !== undefined;
  }

  push(data: string): void {
    for (let rest = data; rest; ) {
      const skip = NOT_TYPED.exec(rest);
      if (skip) {
        if (CLICK.test(rest)) this.exact &&= !this.text; // it can move the cursor
        rest = rest.slice(skip[0].length);
        continue;
      }
      this.lastKey = this.now();
      const paste = PASTE.exec(rest);
      const key = paste?.[0] ?? KEY.exec(rest)?.[0] ?? String.fromCodePoint(rest.codePointAt(0)!);
      rest = rest.slice(key.length);
      if (paste) this.paste(paste[1]!);
      else this.press(key);
      if (key !== '\x1b') this.escaped = false;
    }
  }

  private press(key: string): void {
    const mode = this.mode();
    if (mode === 'menu') {
      // A draft stays under it. One that a command opened means that the command ran.
      if (this.command && !REWIND.some((name) => name.includes(this.command!.slice(1)))) this.ran();
      if (key === '\x1b') this.escape(mode);
      else if (this.rewind && !ARROWS.has(key)) this.lost = true;
      return;
    }
    if (this.rewind && key === '\r' && this.now() - this.escAt < LAG_MS) this.lost = true;
    if (key === '\x03') {
      if (mode !== 'busy') this.set(''); // it also closes what is over the line
      return;
    }
    if (this.overlay) {
      if (key === '\x0f' || key === '\x1b' || key === 'q') this.overlay = false;
      if (key === '\x1b') this.escAt = this.now();
      return;
    }
    if (HARMLESS.has(key)) return;
    if (LEFT.has(key) || RIGHT.has(key) || FORWARD.has(key)) {
      if (this.text) {
        if (FORWARD.has(key)) this.deleted(this.exact);
        else this.exact = false;
      } else if (RIGHT.has(key)) this.lost = true;
      return;
    }
    switch (key) {
      case '\r':
        return this.enter();
      case '\n':
      case '\x1b\r':
        return this.insert('\n');
      case '\x7f':
      case '\b':
        this.deleted(this.exact);
        this.text = [...this.text].slice(0, -1).join('');
        return;
      case '\x17':
      case '\x1b\x7f':
        this.deleted(false); // what a word is, only the CLI knows
        return;
      case '\x15': // one line as it is drawn, not as it was typed
        if (this.exact && !this.text.includes('\n') && this.text.length * 2 < this.cols()) this.text = '';
        else this.deleted(false);
        return;
      case '\x13':
        [this.text, this.stash] = this.text ? [this.stash ?? '', this.text] : [this.stash ?? '', null];
        this.exact = !this.text;
        return;
      case '\x0f':
        this.overlay = true;
        return;
      case '\x1b':
        return this.escape(mode);
    }
    if (key === '?' && !this.text) return; // shows the shortcuts
    if (key < ' ' || key.startsWith('\x1b')) this.lost = true; // e.g. an earlier prompt, a suggestion, an image, an undo
    else this.insert(key);
  }

  private escape(mode: 'menu' | 'busy' | null): void {
    const now = this.now();
    if (mode === 'menu' && this.rewind) {
      this.rewind = false; // closed, with nothing taken from it
      this.endedAt = now;
      return;
    }
    // It ends the turn or closes the menu. The next one may find the chat idle before the app knows.
    if (mode && now - this.endedAt > LAG_MS) {
      this.endedAt = now;
      return;
    }
    const gap = now - this.escAt;
    const sure = this.escaped && !mode && gap < SURELY_DOUBLE_MS;
    this.escAt = now;
    this.escaped = !mode;
    if (gap > MAYBE_DOUBLE_MS) this.exact &&= !this.text; // in the CLI's vim mode the keys now mean something else
    else if (!this.text) this.rewind = true;
    else if (sure && !/^[/!]|@/.test(this.text)) [this.text, this.exact] = ['', true]; // with those it may close a list first
    else this.lost = true;
  }

  private enter(): void {
    if (this.text.endsWith('\\') && this.exact) return this.insert('\n', 1);
    this.enters.push(this.now());
    if (/^\/\S*$/.test(this.text)) this.command = this.text;
    // An open list of files takes the Enter, as a command that wants more words does.
    if (this.command || /(^|\s)@\S*$/.test(this.text)) this.lost = true;
    if (this.lost) return;
    this.set('');
    this.unstash();
  }

  private unstash(): void {
    if (this.stash === null) return;
    [this.text, this.stash] = [this.stash, null];
    this.exact = false;
  }

  private deleted(followed: boolean): void {
    if (!followed && this.text) this.lost = true;
  }

  private paste(text: string): void {
    if (this.mode() === 'menu') return;
    if (!text) this.lost = true; // the CLI takes an image then
    this.insert(text);
    this.exact &&= !text;
  }

  private insert(text: string, instead = 0): void {
    if (!this.exact && /^[/!]/.test(text)) this.lost = true; // it may stand in front
    this.text = this.text.slice(0, this.text.length - instead) + text;
  }
}
