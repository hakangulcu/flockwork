// When the chats that a chat gave work to worked on it: for that time it waits for them, and does not rest (Chat.plan). Only
// what is sure counts. A chat that got another order since, from the user or another chat, may work on that.
import { isBusy } from '../shared/says.js';
import type { Chat, Id, IsoTime, Message } from '../shared/protocol.js';
import type { Store } from './store.js';

export interface Work {
  startedAt: IsoTime;
  endedAt: IsoTime | null; // null: it goes on, or the answer is still owed
}

const ORDERS: Message['kind'][] = ['ask', 'tell', 'answer', 'open_chat', 'new_task', 'interrupt', 'user'];
const MESSAGES = 200; // the newest of the chat

// Work that this chat had given before `by`.
export function workGiven(lead: Chat, by: IsoTime, chats: Iterable<Chat>, store: Store): Work[] {
  const all = store.recentMessagesOf(lead.id, MESSAGES).filter((m) => ORDERS.includes(m.kind) && !['failed', 'dropped'].includes(m.status));
  const latest = (list: Message[]) => list.reduce<Message | undefined>((a, b) => (a && a.at > b.at ? a : b), undefined);
  const out: Work[] = [];
  for (const c of chats) {
    if (c.id === lead.id || [lead.parentId, lead.startedBy?.chatId].includes(c.id)) continue;
    const sent = all.filter((m) => m.from === lead.id && m.to === c.id);
    const order = latest(sent.filter((m) => m.at <= by));
    const { userAt, hisAt, answeredAt = '' } = c.words ?? {};
    const startedByIt = c.startedBy?.chatId === lead.id;
    const at = order?.at ?? (startedByIt && !sent.length ? userAt : undefined); // its opening prompt
    if (!at || at > by || ((c.startedBy ? hisAt : userAt) ?? '') > at) continue;
    const newest = store.lastMessageTo(c.id, ORDERS);
    if ((newest && newest.from !== lead.id) || !(startedByIt || c.parentId === lead.id || gaveFirst(lead.id, c.id, store))) continue;
    const report = all.filter((m) => m.from === c.id && m.to === lead.id && m.at > at).reduce<IsoTime>((a, m) => (!a || m.at < a ? m.at : a), '');
    const again = sent.some((m) => m.at > by);
    const owes = order?.kind === 'ask' && !report && order.status !== 'answered' && !['crashed', 'stopped'].includes(c.state);
    out.push({ startedAt: at, endedAt: !again && (isBusy(c) || owes) ? null : [at, report, again ? '' : answeredAt].sort().at(-1)! });
  }
  return out;
}

// Of two chats that write to each other, the one that wrote first gave the work. The other one only answers.
function gaveFirst(lead: Id, other: Id, store: Store): boolean {
  const [gave, got] = [store.firstWork(lead, other), store.firstWork(other, lead)];
  return !!gave && (!got || gave < got);
}
