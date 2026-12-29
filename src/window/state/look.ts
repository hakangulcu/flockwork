// How the chats' real screens look: as the user chose it in Settings, for all of them at once, also across restarts.
import { useSyncExternalStore } from 'react';
import type { ITheme } from '@xterm/xterm';
import { clampSize, read, write } from './sizes';

export interface Look {
  font: string; // a name; empty: the app's own
  size: number;
  theme: 'dark' | 'light';
}

const KEY = 'screen:look';
export const SIZES = { min: 10, max: 20 };
export const USUAL: Look = { font: '', size: 13, theme: 'dark' };

export function parseLook(raw: unknown): Look {
  const { font, size, theme } = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof Look, unknown>>;
  return { font: typeof font === 'string' ? font.slice(0, 100) : USUAL.font, size: clampSize(size, USUAL.size, SIZES), theme: theme === 'light' ? 'light' : 'dark' };
}

let look = parseLook(read(KEY));
const listeners = new Set<() => void>();

export const lookNow = (): Look => look;
export function setLook(change: Partial<Look>): void {
  look = parseLook({ ...look, ...change });
  write(KEY, look);
  for (const l of listeners) l();
}
export function onLook(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
export const useLook = (): Look => useSyncExternalStore(onLook, lookNow, lookNow);

// The chosen font, and the app's own for what it lacks and while it is not on this Mac.
export const fontOf = ({ font }: Look, own: string): string => (font.trim() ? `"${font.trim().replace(/["\\]/g, '')}", ${own}` : own);

// What a terminal at the side takes beside its columns: the edge of the side, the room before its text (calm/find/find.css) and what
// Screen.tsx leaves free around it.
const AROUND = 1 + 24 + 24;
// So wide must the side be for 80 columns in these letters. Measured once for each font and size.
const wide = new Map<string, number>();
export function eightyColumns(look: Look): number {
  if (typeof document === 'undefined' || !document.createElement) return 0;
  const font = `${look.size}px ${fontOf(look, getComputedStyle(document.documentElement).getPropertyValue('--mono'))}`;
  const known = wide.get(font);
  if (known !== undefined) return known;
  const pen = document.createElement('canvas').getContext('2d');
  if (!pen) return 0;
  pen.font = font;
  const width = Math.ceil(80 * pen.measureText('W').width) + 1 + AROUND;
  wide.set(font, width);
  return width;
}

export const THEMES: Record<Look['theme'], ITheme> = {
  dark: { background: '#111318', foreground: '#e0e0e0', cursor: '#e0e0e0', cursorAccent: '#111318', selectionBackground: '#3a5f8a' },
  light: {
    background: '#fcfcfc', foreground: '#1f1f1f', cursor: '#1f1f1f', cursorAccent: '#fcfcfc', selectionBackground: '#add6ff',
    black: '#1f1f1f', red: '#c4314b', green: '#1a7f37', yellow: '#8a6100', blue: '#0451a5', magenta: '#a21caf', cyan: '#0e7490', white: '#616161',
    brightBlack: '#616161', brightRed: '#cd3131', brightGreen: '#14843a', brightYellow: '#946800', brightBlue: '#005fb8', brightMagenta: '#bc05bc', brightCyan: '#0598bc', brightWhite: '#3b3b3b',
  },
};
// A CLI that draws for a dark terminal writes light text: on the light screen it is darkened until it can be read.
export const CONTRAST: Record<Look['theme'], number> = { dark: 1, light: 4.5 };

// Is there such a font on this Mac, and has each of its signs the same width? The page is not told: it is measured.
export function fontProblem(font: string): string | null {
  const name = font.trim().replace(/["\\]/g, '');
  const pen = name && document.createElement('canvas').getContext('2d');
  if (!pen) return null;
  const width = (family: string, text: string): number => {
    pen.font = `40px ${family}`;
    return pen.measureText(text).width;
  };
  const text = 'mmiW10@Qg';
  if (['monospace', 'serif', 'sans-serif'].every((other) => width(`"${name}", ${other}`, text) === width(other, text))) return `This Mac has no font called "${name}", so the usual one shows.`;
  return width(`"${name}"`, 'iiii') === width(`"${name}"`, 'WWWW') ? null : 'The signs of this font differ in width, so columns will not line up.';
}
