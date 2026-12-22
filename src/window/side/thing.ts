// What can be open at the right: one thing of the map, of Home or of All projects. A page only says which one was pressed
// (onOpen); the side (Side.tsx) shows it. Pure.
import type { Chat, Id } from '../../shared/protocol';
import type { Model } from '../model';

export type Thing =
  // seq: the line of its transcript to show first, as an answer or his order. A question is its chat: it stands in the foot.
  | { kind: 'chat'; id: Id; seq?: number }
  | { kind: 'agent'; chatId: Id; agentId: Id } // a result is the agent that gave it
  | { kind: 'team'; chatId: Id; name: string; agentIds: readonly Id[] } // agents that a chat called for one purpose
  | { kind: 'talk'; a: Id; b: Id }; // all that two chats wrote each other, in any order

// The same one, wherever it was pressed: what stays lit there, and under which its place is remembered.
export function keyOf(t: Thing): string {
  switch (t.kind) {
    case 'chat':
      return `chat ${t.id}`;
    case 'agent':
      return `agent ${t.chatId} ${t.agentId}`;
    case 'team':
      return `team ${t.chatId} ${t.name}`;
    case 'talk':
      return `talk ${[t.a, t.b].sort().join(' ')}`;
  }
}
export const sameThing = (a: Thing | null, b: Thing | null): boolean => (a && b ? keyOf(a) === keyOf(b) : a === b);

// The chats it is about: where "On the map" goes, and whose lines the window keeps.
export const chatsOf = (model: Model, t: Thing): Chat[] => (t.kind === 'chat' ? [t.id] : t.kind === 'talk' ? [t.a, t.b] : [t.chatId]).flatMap((id) => model.named(id) ?? []);

// Still there to be shown: a chat that was removed, or an agent that went with its chat's next message, is not.
export function isThere(model: Model, t: Thing): boolean {
  if (t.kind === 'chat') return !!model.chat(t.id);
  if (t.kind === 'talk') return !!model.named(t.a) && !!model.named(t.b);
  const agents = model.chat(t.chatId)?.agents ?? [];
  return t.kind === 'agent' ? agents.some((a) => a.id === t.agentId) : agents.some((a) => t.agentIds.includes(a.id));
}
