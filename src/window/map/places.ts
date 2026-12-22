// Where each map was, and what the user unfolded on it: kept while the window is open; the order of the areas, from where the
// user looked at them and the unfolded agents also after a restart.
import type { Chat, Id } from '../../shared/protocol';
import { read, write } from '../state/sizes';
import type { Kept } from './layout';
import type { Room, View } from './view';
import type { Unfolded } from './scene';

const FORGET = 10 * 60_000; // away for so long: the map may be put in order again

interface Place {
  kept?: Kept;
  placed?: readonly string[]; // what stood where the user had put it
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

// From where the user looked at it: the zoom, and what was in the middle, as the window may have another size next time.
// fitted: all of it showed, and will again.
type Look = { scale: number; x: number; y: number; fitted: boolean };
const looks = new Map<string, Look>();
let writes: ReturnType<typeof setTimeout> | undefined;

export function keepLook(view: string, { scale, tx, ty, fitted }: View & { fitted: boolean }, room: Room): void {
  if (!room.width) return;
  looks.set(view, { scale, x: (room.width / 2 - tx) / scale, y: (room.height / 2 - ty) / scale, fitted });
  clearTimeout(writes);
  writes = setTimeout(() => looks.forEach((look, v) => write(`look:${v}`, look)), 300); // not with every step of the wheel
}
export function lookOf(view: string, room: Room): (View & { fitted: boolean }) | null {
  const { scale, x, y, fitted } = looks.get(view) ?? ((read(`look:${view}`) ?? {}) as Partial<Look>);
  if (![scale, x, y].every(Number.isFinite) || !(scale! > 0)) return null;
  return { scale: scale!, tx: room.width / 2 - x! * scale!, ty: room.height / 2 - y! * scale!, fitted: fitted === true };
}

const UNFOLDED = 'agents:unfolded';
export function readUnfolded(): Unfolded {
  const all = read(UNFOLDED);
  return all && typeof all === 'object' ? Object.fromEntries(Object.entries(all as Unfolded).filter(([, l]) => Array.isArray(l))) : {};
}
// `group`: the agent that started them, a phase of a workflow or those that ended ("run:", "ended:"), or '' for all of the
// chat's.
export function toggled(all: Unfolded, chats: readonly Chat[], chatId: Id, group: Id): Unfolded {
  const mine = all[chatId] ?? [];
  const next = { ...all, [chatId]: mine.includes(group) ? (group ? mine.filter((g) => g !== group) : []) : [...mine, group] };
  // Agents go with the chat's next message: what the user chose for the chat itself stays.
  const kept = Object.entries(next).flatMap(([id, l]): [Id, readonly Id[]][] => {
    const agents = chats.find((c) => c.id === id)?.agents ?? [];
    const has = l.filter((g) => !g || (agents.length > 0 && /^(run|ended):/.test(g)) || agents.some((a) => a.id === g));
    return has.length ? [[id, has]] : [];
  });
  write(UNFOLDED, kept.length ? Object.fromEntries(kept) : null);
  return Object.fromEntries(kept);
}
