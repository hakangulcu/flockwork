// How many need him, and how many chats and agents are at work. The one place that counts them: the tabs, the bottom line,
// Home, All projects and the map all say these numbers.
import type { Chat } from '../shared/protocol';
import { isWorking, type Model } from './model';
import { NEXT } from './state/pages';

export interface Counts {
  waits: Chat[]; // all who need him: who asks, failed or went silent
  asks: Chat[]; // of these, who asks. Only they "wait for you"
  chats: number; // at work. One that waits for him is counted there, not here
  agents: number; // at work, whatever their chat does
  reads: boolean; // the first look at the open chats goes on: what is not found yet does not count as nobody
}

// It asks him, or it crashed or went silent and he has not looked. A limit ends by itself or in Settings: it does not wait for his
// word. The earlier Home lists it with the others.
export const waitsForHim = (model: Model, c: Chat): boolean => model.needsYou(c) && !(NEXT && c.state === 'account_limit');

export function countOf(model: Model, chats: readonly Chat[] = model.chats): Counts {
  if (model.offline) return { waits: [], asks: [], chats: 0, agents: 0, reads: false }; // not known
  const live = chats.filter((c) => model.live(c));
  return {
    waits: live.filter((c) => waitsForHim(model, c)),
    asks: live.filter((c) => waitsForHim(model, c) && (model.waitsForYou(c) || !!c.needs?.length)),
    chats: live.filter((c) => isWorking(c) && !waitsForHim(model, c)).length,
    agents: live.reduce((n, c) => n + (c.agents ?? []).filter((a) => a.state === 'working').length, 0),
    reads: !!model.app.readsOpenChats,
  };
}

// Not "nobody waits for you": a chat at its limit does, in a way.
export const NOBODY_WAITS = 'No question is open';

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
// "8 chats and 23 agents at work"; nothing where nobody is.
export function atWorkWords({ chats, agents }: Pick<Counts, 'chats' | 'agents'>): string {
  const who = [chats && many(chats, 'chat'), agents && many(agents, 'agent')].filter(Boolean).join(' and ');
  return who && `${who} at work`;
}
