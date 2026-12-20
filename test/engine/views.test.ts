// One screen of a CLI, several views: whose size counts, and whose terminal answers.
import { beforeEach, expect, it } from 'vitest';
import type { ChatScreen } from '../../src/engine/adapters/types.js';
import { Screens, type Size, type Viewer } from '../../src/engine/screens.js';
import type { EngineEvent } from '../../src/shared/protocol.js';

class Cli implements ChatScreen {
  size: Size = { cols: 120, rows: 36 };
  text = '';
  typed: string[] = [];
  private listener = (_: string): void => {};
  onData(listener: (data: string) => void): void {
    this.listener = listener;
  }
  draw(data: string): void {
    this.text += data;
    this.listener(data);
  }
  type(data: string): void {
    this.typed.push(data);
  }
  resize(cols: number, rows: number): void {
    this.size = { cols, rows };
  }
  repaint(): void {}
}

const C = 'chat';
let screens: Screens;
let cli: Cli;
beforeEach(() => {
  screens = new Screens();
  cli = new Cli();
  screens.started(C, cli);
});
function view(cols: number, rows: number) {
  const got: Extract<EngineEvent, { type: 'screen' }>[] = [];
  const viewer: Viewer = { send: (e) => e.type === 'screen' && got.push(e), waiting: () => 0 };
  screens.open(C, viewer, { cols, rows });
  return { got, viewer, type: (data: string) => screens.type(C, data, viewer), size: (c: number, r: number, focus = false) => screens.resize(C, c, r, viewer, focus) };
}
const drawn = () => new Promise((r) => setTimeout(r, 30));
const cliSize = () => `${cli.size.cols}x${cli.size.rows}`;

it('draws at the size of the view that was used last; one that only opens or is made larger changes nothing', () => {
  const a = view(100, 40);
  expect(cliSize()).toBe('100x40');
  const b = view(60, 20);
  b.size(70, 22);
  expect(cliSize()).toBe('100x40');
  expect(b.got[0]!.start).toEqual({ cols: 100, rows: 40 });
  b.type('\x1b[<35;3;3M'); // the mouse only moves over it
  b.type('\x1b[I');
  expect(cliSize()).toBe('100x40');
  b.type('x');
  expect(cliSize()).toBe('70x22');
  expect(a.got.at(-1)).toMatchObject({ data: '', size: { cols: 70, rows: 22 } });
  a.size(100, 41);
  expect(cliSize()).toBe('70x22');
  a.size(100, 41, true);
  expect(cliSize()).toBe('100x41');
  screens.left(a.viewer);
  expect(cliSize()).toBe('70x22');
});

it('gives the CLI one answer to what it asks its terminal, from the view it draws for', async () => {
  const a = view(80, 24);
  const b = view(80, 24);
  cli.draw('\x1b[6');
  await drawn(); // the question comes in two pieces
  cli.draw('n\x1b[c\x1b]11;?\x07');
  await drawn();
  const answers = ['\x1b[5;7R', '\x1b[?62;22c', '\x1b]11;rgb:0000/0000/0000\x07'];
  for (const v of [b, a, a]) for (const answer of answers) v.type(answer);
  expect(cli.typed).toEqual(answers);
  // An answer and a key can come together: the key still counts, also one that looks like an answer.
  b.type('\x1b[9;9Ry\x1b[1;2R');
  expect(cli.typed.slice(3)).toEqual(['y\x1b[1;2R']);
});

it('does not ask a terminal that opens later what was asked before', () => {
  cli.draw('one\x1b[6n\x1b[c\x1b[>0q\x1b]10;?\x1b\\two\x1b[31mred');
  const a = view(80, 24);
  expect(a.got.find((e) => e.start)!.data).toBe('onetwo\x1b[31mred');
  a.type('\x1b[1;1R');
  expect(cli.typed).toEqual([]);
});

it('a CLI that is started again draws at the size of the view that led', () => {
  const a = view(100, 40);
  view(60, 20);
  screens.ended(C);
  cli = new Cli();
  screens.started(C, cli);
  expect(cliSize()).toBe('100x40');
  expect(a.got.at(-1)!.start).toEqual({ cols: 100, rows: 40 });
});

it('keeps every size it is given within what a terminal can be', () => {
  const v = view(1e9, -7);
  expect(cli.size).toEqual({ cols: 500, rows: 5 });
  expect(screens.size).toEqual({ cols: 500, rows: 5 });
  v.size(Number.NaN, 1e9, true);
  expect(cli.size).toEqual({ cols: 20, rows: 200 });
});

it('an answer at the top of the screen is not taken for a key with a modifier, but the key still counts', async () => {
  const a = view(80, 24);
  const b = view(80, 24);
  cli.draw('\x1b[6n');
  await drawn();
  b.type('\x1b[1;5R'); // b's own terminal answers too: the cursor stands at the top
  a.type('\x1b[1;5R');
  b.type('\x1b[1;5R'); // Ctrl+F3
  expect(cli.typed).toEqual(['\x1b[1;5R', '\x1b[1;5R']);
});
