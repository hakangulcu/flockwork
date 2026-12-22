// Where each map was, and what the user unfolded on it: kept while the window is open, the order of the areas and the
// unfolded agents also after a restart.
import type { Chat, Id } from '../../shared/protocol';
import { read, write } from '../state/sizes';
import type { Kept } from './layout';
import type { FarShown } from './projects';
import type { View } from './view';
import type { Unfolded } from './scene';

const FORGET = 10 * 60_000; // away for so long: the map may be put in order again

interface Place {
  kept?: Kept;
  far?: FarShown;
  view?: View;
  at: number; // when it was last on screen
}
const places = new Map<string, Place>();

export const placeOf = (view: string): Place => places.get(view) ?? { at: 0 };
export const keepPlace = (view: string, more: Partial<Place>): void => void places.set(view, { ...placeOf(view), ...more, at: Date.now() });
export const isFresh = (view: string): boolean => Date.now() - placeOf(view).at < FORGET;

export function orderOf(view: string): string[] {
  const was = read(`map:${view}`);
  return Array.isArray(was) ? was.filter((k) => typeof k === 'string') : [];
}
export const keepOrder = (view: string, order: readonly string[]): void => write(`map:${view}`, order);

const UNFOLDED = 'agents:unfolded';
export function readUnfolded(): Unfolded {
  const all = read(UNFOLDED);
  return all && typeof all === 'object' ? Object.fromEntries(Object.entries(all as Unfolded).filter(([, l]) => Array.isArray(l))) : {};
}
// `group`: the agent that started them, or '' for all of the chat's.
export function toggled(all: Unfolded, chats: readonly Chat[], chatId: Id, group: Id): Unfolded {
  const mine = all[chatId] ?? [];
  const next = { ...all, [chatId]: mine.includes(group) ? (group ? mine.filter((g) => g !== group) : []) : [...mine, group] };
  // Agents go with the chat's next message: what the user chose for the chat itself stays.
  const kept = Object.entries(next).flatMap(([id, l]): [Id, readonly Id[]][] => {
    const agents = chats.find((c) => c.id === id)?.agents ?? [];
    const has = l.filter((g) => !g || agents.some((a) => a.id === g));
    return has.length ? [[id, has]] : [];
  });
  write(UNFOLDED, kept.length ? Object.fromEntries(kept) : null);
  return Object.fromEntries(kept);
}
