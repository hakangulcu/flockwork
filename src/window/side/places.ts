// Where he was in each thing that was open at the right, while the window lives: he comes back to the same line.
import { keyOf, type Thing } from './thing';

export interface Line {
  seq: number; // the line at the top of the view
  off: number; // where it began, in px from there
}
export interface Mem {
  current: Line | null; // null: at the end
}

const MOST = 200;
const lines = new Map<string, Mem>();
const tops = new Map<string, number>();
function keep<T>(all: Map<string, T>, key: string, value: T): T {
  all.delete(key);
  all.set(key, value);
  if (all.size > MOST) all.delete(all.keys().next().value!);
  return value;
}

export const lineIn = (t: Thing): Mem => keep(lines, keyOf(t), lines.get(keyOf(t)) ?? { current: null });
export const topIn = (t: Thing): number => tops.get(keyOf(t)) ?? 0;
export const keepTop = (t: Thing, top: number): void => void keep(tops, keyOf(t), top);
