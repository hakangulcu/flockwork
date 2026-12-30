// What can be open at the right: one thing of the map, of Home or of All projects. A page only says which one was pressed
// (onOpen); the side (OpenSide.tsx) shows it. Pure.
import type { Chat, HeardOf, Id } from '../../shared/protocol';
import { jobAt } from '../../shared/jobs';
import type { Model } from '../model';
import { sortOf } from './sorting';

export type Thing =
  // seq: the line of its transcript to show first, as an answer or his order. A question is its chat: it stands in the foot.
  // words: they get marked in that line.
  // field: words were put into its field: that shows, with the keys, and not its terminal.
  | { kind: 'chat'; id: Id; seq?: number; words?: string; field?: true }
  | { kind: 'agent'; chatId: Id; agentId: Id } // a result is the agent that gave it
  | { kind: 'job'; key: string } // of agents: JobNow.key (shared/jobs.ts)
  | { kind: 'jobs'; chatId: Id } // all that this chat leads
  | { kind: 'team'; chatId: Id; name: string; agentIds: readonly Id[] } // agents that a chat called for one purpose
  | { kind: 'talk'; a: Id; b: Id } // all that two chats wrote each other, in any order
  | { kind: 'task'; id: Id } // calm/task/TaskSide.tsx
  | { kind: 'pair'; id: Id; other: Id } // two tasks that build two answers to one question, the first one's id first: both/PairSide.tsx
  // What nobody told him about a branch that this chat pushed: ToldSide.tsx. It opens also when the chat is closed.
  // with: other looks that stand below it, of the branches of the same piece of work.
  | { kind: 'told'; chatId: Id; look: Id; with?: readonly Id[] }
  | { kind: 'heard'; of: HeardOf } // who heard words of that line: HeardSide.tsx, and the map
  | { kind: 'you' } // what he asked for, the newest first
  | { kind: 'silent' | 'failed'; chatId?: Id } // agents of one chat, or of the project that shows
  | { kind: 'older'; chatIds: readonly Id[] } // chats at rest, by name
  | { kind: 'sort'; projectId: Id }; // which tasks the chats in none could go into: SortSide.tsx

// The same one, wherever it was pressed: what stays lit there, and under which its place is remembered.
export function keyOf(t: Thing): string {
  switch (t.kind) {
    case 'chat':
      return `chat ${t.id}`;
    case 'task':
    case 'pair':
      return `${t.kind} ${t.id}`;
    case 'agent':
      return `agent ${t.chatId} ${t.agentId}`;
    case 'job':
      return `job ${t.key}`;
    case 'team':
      return `team ${t.chatId} ${t.name}`;
    case 'told':
      return `told ${looksIn(t).join(' ')}`;
    case 'heard':
      return `heard ${t.of.chatId} ${t.of.seq} ${t.of.text}`;
    case 'talk':
      return `talk ${[t.a, t.b].sort().join(' ')}`;
    case 'sort':
      return `sort ${t.projectId}`;
    case 'silent':
    case 'failed':
    case 'jobs':
      return `${t.kind} ${t.chatId ?? ''}`;
    default:
      return t.kind;
  }
}
// The looks at pushed branches whose page it is.
export const looksIn = (t: Thing | null): readonly Id[] => (t?.kind === 'told' ? [t.look, ...(t.with ?? [])] : []);
export const sameThing = (a: Thing | null, b: Thing | null): boolean => (a && b ? keyOf(a) === keyOf(b) : a === b);

// The chats it is about: where "On the map" goes.
export function chatsOf(model: Model, t: Thing): Chat[] {
  const ids = t.kind === 'heard' ? [t.of.chatId] : t.kind === 'chat' ? [t.id] : t.kind === 'job' ? [jobAt(model.app, t.key)?.leadId ?? ''] : t.kind === 'talk' ? [t.a, t.b] : 'chatId' in t && t.chatId ? [t.chatId] : [];
  return ids.flatMap((id) => model.named(id) ?? []);
}
// The project whose map shows it. A task has one also without a chat.
export const projectOf = (model: Model, t: Thing): Id | undefined => t.kind === 'sort' ? t.projectId : (t.kind === 'task' || t.kind === 'pair' ? model.task(t.id) : t.kind === 'told' ? model.look(t.look) : chatsOf(model, t)[0])?.projectId;

// Once one of two tasks was kept, finished, merged or removed, the other one stands in the place of both.
export function nowOf(model: Pick<Model, 'task'>, t: Thing): Thing {
  if (t.kind !== 'pair') return t;
  const [a, b] = [model.task(t.id), model.task(t.other)];
  if (a?.pair && b?.pair) return t;
  // The engine takes the pair from both before it says which one is closed. Until then nobody knows who stays.
  const open = [a, b].filter((x) => x?.status === 'open' && !x.merged);
  if (open.length > 1) return t;
  const left = open[0] ?? a ?? b;
  return left ? { kind: 'task', id: left.id } : t;
}

// Still there to be shown. An agent goes with its chat's next message; what he reads of it stays (AgentSide.tsx).
export function isThere(model: Pick<Model, 'app' | 'chat' | 'named' | 'task' | 'look'>, t: Thing): boolean {
  if (t.kind === 'job') return !!model.chat(jobAt(model.app, t.key)?.leadId);
  if (t.kind === 'chat') return !!model.chat(t.id);
  if (t.kind === 'task') return !!model.task(t.id);
  if (t.kind === 'pair') return !!model.task(t.id) && !!model.task(t.other);
  if (t.kind === 'sort') return !!sortOf(t.projectId); // of this window: after a restart nobody has asked
  if (t.kind === 'told') return looksIn(t).some((id) => !!model.look(id));
  if (t.kind === 'talk') return !!model.named(t.a) && !!model.named(t.b);
  return !('chatId' in t && t.chatId) || !!model.chat(t.chatId);
}
