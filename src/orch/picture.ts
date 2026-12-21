// The chat's screen in the user's terminal. While this terminal decides the CLI's size, what the CLI draws goes straight
// to it. While a window of the app does, the picture is of another size: then it is drawn from a copy, cut to what fits.
import { createRequire } from 'node:module';
import type { IBufferCell, IBufferLine, Terminal } from '@xterm/xterm';
import { Modes } from '../shared/modes.js';
import { setWidths } from '../shared/widths.js';

const { Terminal: Model } = createRequire(import.meta.url)('@xterm/xterm') as typeof import('@xterm/xterm'); // without a page it only keeps the picture

export interface Size {
  cols: number;
  rows: number;
}

const PAINT_MS = 30;
const SETTLE_MS = 300; // while the user drags the window the app's answer lags behind
const SECOND_SCREEN = ['1049', '1047', '47'];
const DEFAULT_ON = ['7', '25']; // lines wrap, the cursor shows
const ONE_FRAME = '2026';

const same = (a: Size, b: Size): boolean => a.cols === b.cols && a.rows === b.rows;
const at = (row: number, col: number): string => `\x1b[${row};${col}H`;

export class Picture {
  private readonly model: Terminal;
  private readonly cli = new Modes(); // as the CLI set them
  private tty = new Modes(); // as this terminal has them
  private cut = false; // drawn from the copy
  private empty = true; // nothing of the CLI is in this terminal yet
  private over = false;
  private timer: NodeJS.Timeout | undefined;
  private settling: NodeJS.Timeout | undefined;
  private draggedAt = -Infinity;

  constructor(
    private readonly write: (data: string) => void,
    private own: Size,
  ) {
    this.model = new Model({ ...own, scrollback: 0, allowProposedApi: true });
    setWidths(this.model);
  }

  get wantsFocus(): boolean {
    return this.cli.on('1004');
  }

  // All that was drawn so far, for a terminal of this size that shows nothing.
  start(data: string, size: Size): void {
    this.inOrder(() => {
      this.model.reset();
      this.model.resize(size.cols, size.rows);
      this.cli.set.clear();
      if (!this.empty) {
        this.out(this.modesOff());
        this.cut = false;
        this.empty = true;
      }
      this.settle(true); // before anything is drawn for another size
    });
    if (data) this.draw(data.replace(/^\x1bc/, '')); // it would also clear what the user had before
  }

  draw(data: string): void {
    this.model.write(data, () => {
      if (this.over) return;
      this.cli.read(data);
      if (this.cut) this.paintSoon();
      else {
        if (this.empty) this.clear();
        this.out(data);
        if (/\x1b\[\?[\d;]*1004[\d;]*l|\x1bc/.test(data)) this.out('\x1b[?1004h');
      }
    });
  }

  // The CLI draws at this size from here on.
  resize(size: Size): void {
    this.inOrder(() => {
      this.model.resize(size.cols, size.rows);
      this.settle();
    });
  }

  // This terminal's own size.
  fits(own: Size): void {
    this.own = own;
    this.draggedAt = Date.now();
    this.inOrder(() => this.settle());
  }

  // Calls back once everything that came is drawn.
  drawn(then: () => void): void {
    this.inOrder(then);
  }

  // Gives the terminal back as it was: what the CLI switched on is off, and the cursor stands below what it left.
  end(): string {
    if (this.over) return '';
    this.over = true;
    clearTimeout(this.timer);
    clearTimeout(this.settling);
    const below = this.cut || this.empty || this.tty.secondScreen ? '' : at(Math.min(this.lastLine() + 1, this.own.rows), 1) + (this.lastLine() >= this.own.rows ? '\r\n' : '');
    return this.modesOff() + below;
  }

  private inOrder(then: () => void): void {
    this.model.write('', () => this.over || then());
  }

  private out(data: string): void {
    this.tty.read(data);
    this.write(data);
  }

  // An empty screen, so that the CLI's first line is the first here as in every other view. What stood there scrolls up.
  private clear(): void {
    this.empty = false;
    this.out(`${at(this.own.rows, 1)}${'\n'.repeat(this.own.rows)}${at(1, 1)}\x1b[?1004h`);
  }

  private settle(now = false): void {
    clearTimeout(this.settling);
    const cut = !same(this.model, this.own);
    if (!now && cut && !this.cut && Date.now() - this.draggedAt < SETTLE_MS) {
      this.settling = setTimeout(() => this.settle(), SETTLE_MS);
      return;
    }
    if (cut) {
      if (!this.cut) {
        if (this.empty) this.clear();
        if (!this.tty.secondScreen) this.out('\x1b[?1049h');
        this.cut = true;
      }
      this.out('\x1b[2J');
      return this.paint();
    }
    if (!this.cut) return;
    // From here on what the CLI draws goes straight to this terminal again, so it must stand as the CLI left it.
    this.cut = false;
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.tty.secondScreen && !this.cli.secondScreen) this.out(SECOND_SCREEN.filter((m) => this.tty.on(m)).map((m) => `\x1b[?${m}l`).join(''));
    this.out([...this.cli.set].filter(([name]) => !SECOND_SCREEN.includes(name) && name !== ONE_FRAME).map(([name, on]) => `\x1b[?${name}${on}`).join(''));
    this.out(`\x1b[?1004h\x1b[r${this.lines(this.own.rows)}${this.cursor()}`);
  }

  private paintSoon(): void {
    this.timer ??= setTimeout(() => this.paint(), PAINT_MS);
  }

  private paint(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.cut || this.over) return;
    const hint = ` The app's window has this chat at ${this.model.cols}x${this.model.rows}. Type here to get it at this size. `;
    const { cols, rows } = this.own;
    this.out(`\x1b[?2026h\x1b[?25l${this.lines(rows - 1)}${at(rows, 1)}\x1b[0;7m${hint.slice(0, cols).padEnd(cols).slice(0, cols - 1)}\x1b[0m\x1b[K${this.cursor()}\x1b[?2026l`);
  }

  // The first rows of the copy, cut on the right.
  private lines(rows: number): string {
    const { active } = this.model.buffer;
    let out = '\x1b[?7l'; // a wide sign at the edge must not wrap
    for (let y = 0; y < rows; y++) {
      const line = y < this.model.rows ? active.getLine(active.baseY + y) : undefined;
      out += `${at(y + 1, 1)}\x1b[0m${line ? drawLine(line, Math.min(this.own.cols, this.model.cols)) : ''}\x1b[0m\x1b[K`;
    }
    return `${out}\x1b[?7${this.cli.set.get('7') ?? 'h'}`;
  }

  private cursor(): string {
    const { cursorX, cursorY } = this.model.buffer.active;
    const seen = this.cli.set.get('25') !== 'l' && cursorX < this.own.cols && cursorY < this.own.rows - (this.cut ? 1 : 0);
    return `${at(Math.min(cursorY + 1, this.own.rows), Math.min(cursorX + 1, this.own.cols))}\x1b[?25${seen ? 'h' : 'l'}`;
  }

  private lastLine(): number {
    const { active } = this.model.buffer;
    for (let y = this.model.rows; y > 0; y--) if (active.getLine(active.baseY + y - 1)?.translateToString(true)) return y;
    return 0;
  }

  private modesOff(): string {
    const { tty } = this;
    this.tty = new Modes();
    const on = [...tty.set].filter(([name, set]) => set === 'h' && !DEFAULT_ON.includes(name) && !SECOND_SCREEN.includes(name)).map(([name]) => `\x1b[?${name}l`);
    const keys = '\x1b[<9u\x1b[=0u\x1b[>4m'; // the newer keyboard protocols, kept for each of the two screens
    return [
      '\x1b\\', // ends a sequence that was cut off
      ...on,
      keys,
      ...SECOND_SCREEN.filter((name) => tty.on(name)).map((name) => `\x1b[?${name}l`),
      keys,
      '\x1b>\x1b(B\x0f\x1b[0m\x1b[0 q\x1b[?7h\x1b[?25h',
      '\x1b7\x1b[r\x1b8', // the whole screen scrolls again; this alone would move the cursor
    ].join('');
  }
}

// A row with its colours, up to this many columns.
function drawLine(line: IBufferLine, cols: number): string {
  let out = '';
  let was = '';
  let cell: IBufferCell | undefined;
  for (let x = 0; x < cols; x++) {
    cell = line.getCell(x, cell);
    if (!cell) break;
    const width = cell.getWidth();
    if (!width) continue; // the second half of a wide sign
    const look = lookOf(cell);
    if (look !== was) out += `\x1b[0${look}m`;
    was = look;
    out += x + width > cols ? ' ' : cell.getChars() || ' ';
  }
  return out;
}

function lookOf(cell: IBufferCell): string {
  const colour = (of: 'Fg' | 'Bg', base: number): string => {
    const n = cell[`get${of}Color`]();
    if (cell[`is${of}RGB`]()) return `;${base};2;${(n >> 16) & 255};${(n >> 8) & 255};${n & 255}`;
    return cell[`is${of}Palette`]() ? `;${base};5;${n}` : '';
  };
  const marks = [cell.isBold() && 1, cell.isDim() && 2, cell.isItalic() && 3, cell.isUnderline() && 4, cell.isBlink() && 5, cell.isInverse() && 7, cell.isInvisible() && 8, cell.isStrikethrough() && 9];
  return marks.map((m) => (m ? `;${m}` : '')).join('') + colour('Fg', 38) + colour('Bg', 48);
}
