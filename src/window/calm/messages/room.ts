// How much of the newest message stands in the bottom line. A name stands there whole or not at all. Pure.
const LEAST = 160; // px of the words of the message, or all of them when they are shorter

export type Shown = 'time' | 'both' | 'one' | 'words'; // all of it; without the time; without who asked; only its words
export interface Widths {
  time: number;
  both: number; // who wrote to whom
  one: number; // the same without who asked; 0: there is nobody else to name
  words: number; // of the message
}

export function shownIn(room: number, { time, both, one, words }: Widths): Shown {
  const left = room - Math.min(words, LEAST);
  return time + both <= left ? 'time' : both <= left ? 'both' : one > 0 && one <= left ? 'one' : 'words';
}
