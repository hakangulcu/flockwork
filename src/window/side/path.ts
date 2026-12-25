// The way he went at the right: a press on the page begins it anew, a press inside goes one further, Esc goes back one, and
// from the first one out. Pure.
import { keyOf, sameThing, type Thing } from './thing';

export type Path = readonly Thing[]; // the last one shows
const LONGEST = 30;

export const shownOf = (path: Path): Thing | null => path.at(-1) ?? null;
// The one that shows, pressed again: it stays, with the way back, and goes to the line that was asked for.
// Who heard a sentence stays behind what he opens on its map: that one is lit as long as it is on the way, and Esc leads back to it.
export function begin(path: Path, t: Thing): Path {
  if (sameThing(shownOf(path), t)) return [...path.slice(0, -1), t];
  return [...path.slice(0, path.findLastIndex((x) => x.kind === 'heard') + 1), t];
}
// One that he came by already is not opened twice: from there on the way is another.
export function further(path: Path, t: Thing): Path {
  if (sameThing(shownOf(path), t)) return begin(path, t);
  return [...path.filter((x) => keyOf(x) !== keyOf(t)), t].slice(-LONGEST);
}
// Who heard a sentence of a chat: the chat that he asked from stays behind it, at that line.
export function asked(path: Path, t: Extract<Thing, { kind: 'heard' }>): Path {
  const { chatId: id, seq } = t.of;
  const from = shownOf(path);
  return further(from?.kind === 'chat' && from.id === id ? [...path.slice(0, -1), { kind: 'chat', id, seq }] : path, t);
}
export const back = (path: Path): Path => path.slice(0, -1);
// Out of the lit map at once, with all that he opened on it: while the side is hidden he would not see the steps.
export const unlit = (path: Path): Path => path.slice(0, path.findIndex((x) => x.kind === 'heard'));
// Without what is gone, so that Esc never leads to an empty place.
export const still = (path: Path, there: (t: Thing) => boolean): Path => (path.every(there) ? path : path.filter(there));
// In the place of the one that shows.
export const instead = (path: Path, t: Thing): Path => [...path.slice(0, -1).filter((x) => !sameThing(x, t)), t];
// Each as it stands now. What became the same as the one before it is no step.
export function nowIn(path: Path, now: (t: Thing) => Thing): Path {
  const all = path.map(now);
  return all.every((t, i) => t === path[i]) ? path : all.filter((t, i) => !sameThing(t, all[i + 1] ?? null));
}
