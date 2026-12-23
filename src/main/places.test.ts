import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { keepPlaces, type Place } from './places.js';

const MAC: Place = { x: 0, y: 25, width: 1800, height: 1100 };
const DESK: Place = { x: 1800, y: 0, width: 2560, height: 1400 };
const WHOLE: Place = { x: 100, y: 60, width: 1300, height: 900 };

let dir: string;
let screens: Place[];
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'orch-places-'));
  screens = [MAC, DESK];
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

// A window as Electron tells of it: it begins where Electron brings it back.
class Win extends EventEmitter {
  front = false;
  full = false;
  constructor(public at: Place) {
    super();
  }
  getBounds = () => ({ ...this.at });
  setBounds = (to: Partial<Place>) => {
    this.at = { ...this.at, ...to };
    this.emit('resize');
    this.emit('move');
  };
  setAlwaysOnTop = (on: boolean) => void (this.front = on);
  isFullScreen = () => this.full;
  setFullScreen = (on: boolean) => {
    this.full = on;
    this.emit(on ? 'enter-full-screen' : 'leave-full-screen');
  };
  // By hand, in steps; the left edge moves the window too.
  drag(...steps: Partial<Place>[]) {
    this.emit('will-resize');
    for (const s of steps) {
      this.setBounds(s);
      vi.advanceTimersByTime(1000);
    }
    this.emit('resized');
  }
}
const open = (at: Place) => {
  const win = new Win(at);
  const on = (p: Place) => screens.find((a) => p.x >= a.x && p.x < a.x + a.width) ?? screens[0]!;
  return { win, places: keepPlaces(win as never, { all: () => screens, at: on }, path.join(dir, 'window.json'), () => {}, (e) => { throw e; }) };
};

it('goes to each of the two places as he left it, the first time to the right edge of its screen, and only the small one stays in front', () => {
  const { win, places } = open(WHOLE);
  expect(win.front).toBe(false);
  places.go('small');
  expect([win.at, win.front]).toEqual([{ x: 1480, y: 25, width: 320, height: 1100 }, true]);
  win.drag({ width: 360 }, { width: 400, x: 1400 });
  places.go('whole');
  expect([win.at, win.front]).toEqual([WHOLE, false]);
  places.go('small');
  expect(win.at).toEqual({ x: 1400, y: 25, width: 400, height: 1100 });
});

it('an edge that he drags from whole to small does not change the whole place on its way', () => {
  const { win, places } = open(WHOLE);
  win.drag({ x: 400, width: 1000 }, { x: 759, width: 641 }, { x: 1000, width: 400 });
  expect(win.front).toBe(true);
  places.go('whole');
  expect(win.at).toEqual(WHOLE);
});

it('is small or whole after a restart as he left it, and a whole one is never in front, whatever the file or Electron say', () => {
  const first = open(WHOLE);
  first.places.go('small');
  const small = first.win.at;
  const again = open(WHOLE); // Electron had the whole one last
  expect([again.win.at, again.win.front]).toEqual([small, true]);
  again.places.pin(false);
  again.places.go('whole');
  const third = open(small);
  expect([third.win.at, third.win.front]).toEqual([WHOLE, false]);
  third.places.go('small');
  expect(third.win.front).toBe(false); // the pin is out, also after the restart
  writeFileSync(path.join(dir, 'window.json'), '{"is":"small","small":{"x":"1"}');
  expect([open(WHOLE).win.at, open(WHOLE).win.front]).toEqual([WHOLE, false]);
});

it('a place on a screen that is gone is not used: it stands as the first time', () => {
  const { win, places } = open(WHOLE);
  places.go('small');
  win.drag({ x: 4000, y: 0, width: 360, height: 1400 });
  places.go('whole');
  screens = [MAC];
  places.go('small');
  expect(win.at).toEqual({ x: 1480, y: 25, width: 320, height: 1100 });
  win.setBounds({ x: 1470 });
  vi.advanceTimersByTime(1000);
  expect(JSON.parse(readFileSync(path.join(dir, 'window.json'), 'utf8')).small.x).toBe(1470); // a move is kept too
});

it('leaves full screen to get small, and goes back into it', () => {
  const { win, places } = open(WHOLE);
  win.setFullScreen(true);
  places.go('small');
  expect([win.full, win.at.width, win.front]).toEqual([false, 320, true]);
  places.go('whole');
  expect([win.full, win.at, win.front]).toEqual([true, WHOLE, false]);
  // He drags the small one wide again himself: then it does not go back into full screen the next time.
  places.go('small');
  win.drag({ x: 500, width: 1300 });
  win.setFullScreen(false);
  places.go('small');
  places.go('whole');
  expect(win.full).toBe(false);
});

it('beside another window in full screen, where it has less than 640 points, it leaves full screen for the whole one', () => {
  const { win, places } = open(WHOLE);
  win.full = true;
  win.setBounds({ x: 0, width: 500, height: 1100 });
  expect(win.front).toBe(false);
  places.go('whole');
  expect([win.full, win.at, win.front]).toEqual([false, WHOLE, false]);
  // It leaves full screen by itself, as narrow as it was there.
  win.full = true;
  win.setBounds({ width: 500 });
  win.setFullScreen(false);
  expect(win.front).toBe(true);
});
