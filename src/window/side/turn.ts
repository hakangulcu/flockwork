// Which face of a chat's side shows by itself. A chat that waits in its terminal shows that, unless he writes to it now or turned
// the side himself meanwhile. It goes back once nothing has waited there for some time and he pressed no key in it: the next
// question often comes right after the first. One that asks for his trust in its project shows the app's question about that, in the
// chat: one answer there is for all of them, and one in the terminal for this chat alone. Pure.
export interface Turn {
  by: 'app' | 'trust' | 'him' | null; // who turned it since the chat waits; app: to the terminal; trust: the app, to the chat
  at: number; // when it last waited there, or he last pressed a key in it
}
export const UNTURNED: Turn = { by: null, at: 0 };
const REST_MS = 2_000;

export function turnOf(was: Turn, { waits, trusts, writes, now }: { waits: boolean; trusts?: boolean; writes: boolean; now: number }): Turn {
  if (trusts) return { by: was.by === 'him' ? 'him' : 'trust', at: now };
  if (was.by === 'trust') return writes ? was : turnOf(UNTURNED, { waits, writes, now });
  if (waits) return { by: was.by ?? (writes ? null : 'app'), at: now };
  return was.by && now - was.at >= REST_MS ? UNTURNED : was;
}
