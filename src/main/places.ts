// The two places of the one window: small beside the editor, and whole. Each has its position and size, kept in a file over a
// restart, with which of the two it was and whether the small one stays in front of other windows. The whole one never does.
import { readFileSync, writeFileSync } from 'node:fs';
import type { BrowserWindow } from 'electron';
import { SMALL_BELOW } from '../shared/small.js';

export interface Place {
  x: number;
  y: number;
  width: number;
  height: number;
}
export type Kind = 'small' | 'whole';
interface Kept {
  is: Kind;
  pin: boolean;
  small: Place | null;
  whole: Place | null;
}

const FIRST = { small: 320, whole: { width: 1440, height: 900 } };
const MOVED_MS = 300; // after the last step of a move

// Where it stands the first time. area: the free part of the screen. Small: at its right edge, as high as it is.
export function firstPlace(kind: Kind, area: Place): Place {
  if (kind === 'small') return { x: area.x + area.width - FIRST.small, y: area.y, width: FIRST.small, height: area.height };
  const [width, height] = [Math.min(FIRST.whole.width, area.width), Math.min(FIRST.whole.height, area.height)];
  return { x: area.x + Math.round((area.width - width) / 2), y: area.y + Math.round((area.height - height) / 2), width, height };
}

// So much of its upper edge is on one of the screens that he can take hold of it there.
const HOLD = { width: 80, height: 20 };
export const standsOn = (p: Place, areas: readonly Place[]): boolean =>
  areas.some((a) => Math.min(p.x + p.width, a.x + a.width) - Math.max(p.x, a.x) >= HOLD.width && p.y >= a.y - 1 && p.y + HOLD.height <= a.y + a.height);

const placeIn = (raw: unknown): Place | null => {
  const p = (raw ?? {}) as Partial<Place>;
  return [p.x, p.y, p.width, p.height].every((n) => Number.isSafeInteger(n)) && p.width! > 0 && p.height! > 0 ? { x: p.x!, y: p.y!, width: p.width!, height: p.height! } : null;
};
function keptIn(file: string): Kept | null {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<Kept> | null;
    return raw && typeof raw === 'object' ? { is: raw.is === 'small' ? 'small' : 'whole', pin: raw.pin !== false, small: placeIn(raw.small), whole: placeIn(raw.whole) } : null;
  } catch {
    return null; // the first start with it, or a broken file: he can set it anew
  }
}

type Win = Pick<BrowserWindow, 'getBounds' | 'setBounds' | 'setAlwaysOnTop' | 'isFullScreen' | 'setFullScreen'> & { on(event: string, listener: () => void): unknown; once(event: string, listener: () => void): unknown };
export interface Places {
  go(to: Kind): void;
  pin(on: boolean): void;
  readonly pinned: boolean;
}

// screens: the free parts of all of them. at: the one that this place is on. looks: it is the other one now.
export function keepPlaces(win: Win, screens: { all(): Place[]; at(p: Place): Place }, file: string, looks: (is: Kind) => void, failed: (e: unknown) => void): Places {
  const was = keptIn(file);
  const kept: Kept = was ?? { is: 'whole', pin: true, small: null, whole: null };
  let written = JSON.stringify(kept);
  const write = () => {
    const next = JSON.stringify(kept);
    if (next === written) return;
    written = next;
    try {
      writeFileSync(file, next);
    } catch (e) {
      failed(e);
    }
  };
  const isNow = (): Kind => (!win.isFullScreen() && win.getBounds().width < SMALL_BELOW ? 'small' : 'whole');
  // Only at rest: while he drags the edge from whole to small, each step would be the place of the whole one.
  const keep = () => {
    if (win.isFullScreen()) return;
    kept.is = isNow();
    const { x, y, width, height } = win.getBounds();
    kept[kept.is] = { x, y, width, height };
    write();
  };
  let shown: Kind | null = null;
  let full = false; // it was in full screen before it got small
  const look = () => {
    const is = isNow();
    if (is === shown) return;
    shown = is;
    if (is === 'whole') full = false; // he made it whole himself: it does not go back into full screen
    win.setAlwaysOnTop(is === 'small' && kept.pin);
    looks(is);
  };
  const placeOf = (kind: Kind): Place => {
    const place = kept[kind];
    return place && (place.width < SMALL_BELOW) === (kind === 'small') && standsOn(place, screens.all()) ? place : firstPlace(kind, screens.at(win.getBounds()));
  };
  const put = (kind: Kind) => {
    if (kind === 'whole') win.setAlwaysOnTop(false); // before it covers all
    win.setBounds(placeOf(kind));
    look();
  };

  // Electron brings the window back to where it stood last, whichever of the two that was. A small one goes to its own place.
  const start = () => {
    if (!win.isFullScreen() && (was?.is === 'small' || isNow() === 'small')) put(was?.is ?? 'whole');
    look();
    if (!kept.whole) keep(); // for the first time that he drags its edge
  };
  start();
  win.once('persisted-state-restored', start);

  let drags = false;
  let moved: ReturnType<typeof setTimeout> | undefined;
  win.on('will-resize', () => (drags = true)); // only by hand
  win.on('resized', () => {
    drags = false;
    keep();
  });
  win.on('move', () => {
    clearTimeout(moved);
    moved = setTimeout(() => !drags && keep(), MOVED_MS); // the left edge moves it too
  });
  win.on('resize', look);
  win.on('leave-full-screen', look); // it can come out as narrow as it was in there

  const go = (to: Kind): void => {
    // Beside another window in full screen it can be narrow, and shows the small page there: the whole one has no room.
    if (win.isFullScreen()) {
      const small = win.getBounds().width < SMALL_BELOW;
      if (small === (to === 'small')) return;
      full = !small;
      win.once('leave-full-screen', () => go(to));
      return win.setFullScreen(false);
    }
    if (isNow() === to) return;
    const back = to === 'whole' && full;
    keep();
    put(to);
    keep();
    if (back) win.setFullScreen(true);
  };
  return {
    go,
    pin(on) {
      kept.pin = on;
      if (isNow() === 'small') win.setAlwaysOnTop(on);
      write();
    },
    get pinned() {
      return kept.pin;
    },
  };
}
