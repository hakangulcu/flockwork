// Where each thing stood when the window closed, and where the user put some themselves; and how to take that back.
// It is kept in the window, as the engine keeps places of tasks only (shared/arranged.ts).
import { read, write } from '../../state/sizes';
import type { Places, Rect } from '../geometry/types';
import type { Own } from './ground';

const MOST = 50; // acts that can be taken back
const FORGET = 10 * 60_000; // away for so long: the map may be put in order again (as places.ts has it for the old map)

export interface Stand {
  places: Places;
  own: Own;
}
const key = (project: string) => `map-next:${project}`;
const num = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

// fresh: one was here a moment ago, so all stands as it did.
export function readStand(project: string, now = Date.now()): Stand & { fresh: boolean } {
  const all = (read(key(project)) ?? {}) as { places?: unknown; own?: unknown; at?: unknown };
  const only = (x: unknown, keys: readonly string[]) => Object.fromEntries(Object.entries(x && typeof x === 'object' ? x : {}).filter(([, r]) => r && keys.every((k) => num((r as Record<string, unknown>)[k]))));
  return { places: only(all.places, ['x', 'y', 'w', 'h']) as Record<string, Rect>, own: only(all.own, ['x', 'y']) as Own, fresh: num(all.at) && now - all.at < FORGET };
}
export const writeStand = (project: string, { places, own }: Stand, now = Date.now()): void => write(key(project), { places, own, at: now });

// What the user did to the places, one act after the other. An act holds all of them as they were before it.
export class Acts {
  private done: Stand[] = [];

  did(before: Stand): void {
    this.done = [...this.done, before].slice(-MOST);
  }
  back(): Stand | undefined {
    return this.done.pop();
  }
}
