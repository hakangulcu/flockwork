// What Escape shuts: what was opened last goes first.
import type { Panel } from '../components/SidePanel';

export interface Spot {
  sel: string | null;
  panel: Panel;
  full: boolean;
}

const isPlace = (p: Panel) => p === 'chat' || p === 'task'; // the others (a message, History) open over it

// The chat or task that something was opened over, which shows again after it; null: nothing, or a place shows itself.
export function beneath(under: Spot | null, was: Spot, now: Spot): Spot | null {
  if (!now.panel || isPlace(now.panel)) return null;
  return isPlace(was.panel) ? was : under;
}

export type Shuts = 'settings' | 'trail' | 'tree' | 'over' | 'full' | 'home' | 'place';
export function whatShuts(s: { settings?: boolean; trail: boolean; tree?: boolean; panel: Panel; sel: string | null; full: boolean; fromHome: boolean }): Shuts | null {
  if (s.settings) return 'settings'; // they lie over all the rest
  if (s.trail) return 'trail';
  if (s.tree) return 'tree'; // all the agents of a chat, unfolded on the map since
  if (s.panel && !isPlace(s.panel)) return 'over';
  if (s.full) return 'full';
  if (s.fromHome) return 'home';
  return s.sel || s.panel ? 'place' : null;
}
