// Which face of a chat's side shows by itself. A chat that waits in its terminal shows that, unless he writes to it now or turned
// the side himself meanwhile. It goes back once nothing has waited there for some time and he pressed no key in it: the next
// question often comes right after the first. Pure.
export interface Turn {
  by: 'app' | 'him' | null; // who turned it since the chat waits; app: to the terminal
  at: number; // when it last waited there, or he last pressed a key in it
}
export const UNTURNED: Turn = { by: null, at: 0 };
const REST_MS = 2_000;

export function turnOf(was: Turn, { waits, writes, now }: { waits: boolean; writes: boolean; now: number }): Turn {
  if (waits) return { by: was.by ?? (writes ? null : 'app'), at: now };
  return was.by && now - was.at >= REST_MS ? UNTURNED : was;
}
