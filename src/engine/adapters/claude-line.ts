// What the user has half typed on a chat's screen, from the keys that go to it. The app types messages into the same line,
// so it must know whether something is there. It never reads the screen for this: what it cannot follow is 'unknown', and
// then it types nothing.

// text: a draft the CLI puts away and brings back around a message (Ctrl+S). command: a half-typed "/command" or
// "!command", which it would not bring back. unknown: an earlier prompt called back, a search, an overlay or an editor.
export type LineState = 'empty' | 'text' | 'command' | 'unknown';

const PASTE = /^\x1b\[200~([\s\S]*?)(?:\x1b\[201~|$)/;
// The terminal's own answers and reports, and the mouse: not typed.
const NOT_TYPED = /^(?:\x1b\[<[\d;]*[Mm]|\x1b\[M[\s\S]{3}|\x1b\[[IO]|\x1b\[[?>]?[\d;]*(?:c|R|n|u|\$y)|\x1b\][\s\S]*?(?:\x07|\x1b\\)|\x1bP[\s\S]*?\x1b\\)/;
const KEY = /^\x1b(?:\[[\d;]*[A-Za-z~]|O[A-Za-z]|[^\x1b[\]OP])/;

export class InputLine {
  lastKey = 0; // when the user last pressed one
  private text = ''; // as far as it can be followed; its first sign tells a command
  private stash: string | null = null; // put away by the user with Ctrl+S
  private lost = false;
  private overlay = false; // Ctrl+O shows the whole transcript over the line

  // menuOpen: a question or a menu takes the keys now, not the line.
  constructor(
    private readonly menuOpen: () => boolean,
    private readonly now: () => number = Date.now,
  ) {}

  get state(): LineState {
    if (this.lost || this.overlay) return 'unknown';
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
    this.lost = this.overlay = false;
  }

  // A prompt of the user's went out: whatever hid the line is closed.
  sent(): void {
    if (this.lost || this.overlay) this.set('');
  }

  push(data: string): void {
    for (let rest = data; rest; ) {
      const skip = NOT_TYPED.exec(rest);
      if (skip) {
        rest = rest.slice(skip[0].length);
        continue;
      }
      this.lastKey = this.now();
      const paste = PASTE.exec(rest);
      const key = paste?.[0] ?? KEY.exec(rest)?.[0] ?? String.fromCodePoint(rest.codePointAt(0)!);
      rest = rest.slice(key.length);
      if (paste) this.insert(paste[1]!);
      else this.press(key);
    }
  }

  private press(key: string): void {
    if (this.menuOpen()) return; // a draft stays under it
    if (key === '\x03') return this.set(''); // Ctrl+C clears the line and closes what is over it
    if (this.overlay) {
      if (key === '\x0f' || key === '\x1b' || key === 'q') this.overlay = false;
      return;
    }
    switch (key) {
      case '\r':
        if (this.text.endsWith('\\')) this.text = `${this.text.slice(0, -1)}\n`;
        else if (!this.lost) this.text = '';
        return;
      case '\n':
      case '\x1b\r':
        return this.insert('\n');
      case '\x7f':
      case '\b':
        this.text = [...this.text].slice(0, -1).join('');
        return;
      case '\x17':
      case '\x1b\x7f':
        this.text = this.text.replace(/\S*\s*$/, '');
        return;
      case '\x15':
        this.text = this.text.replace(/[^\n]*$/, '');
        return;
      case '\x13':
        [this.text, this.stash] = this.text ? [this.stash ?? '', this.text] : [this.stash ?? '', null];
        return;
      case '\x0f':
        this.overlay = true;
        return;
      case '\x07': // an editor
      case '\x0e':
      case '\x10':
      case '\x12': // a search
      case '\x1b[A': // an earlier prompt, or what runs in the background
      case '\x1b[B':
      case '\x1bOA':
      case '\x1bOB':
        this.lost = true;
        return;
    }
    if (key === '?' && !this.text) return; // shows the shortcuts
    if (key >= ' ' && !key.startsWith('\x1b')) this.insert(key);
  }

  private insert(text: string): void {
    if (!this.menuOpen()) this.text += text;
  }
}
