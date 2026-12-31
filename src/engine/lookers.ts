// Who is still at the work of a task once its coder rests, and who looked at it since. While somebody is, the app offers no
// merge. Only from what the engine knows, never from what a chat wrote. In doubt it names nobody, and it names only a chat
// that runs, so that it ends by itself or with Stop: no task may be kept from its merge for good.
import type { Chat, Id, IsoTime, MergeLook, Message, Task } from '../shared/protocol.js';
import { resultLine } from '../shared/result.js';
import type { Runtime } from './engine.js';

export interface AskSource {
  chat(id: Id): Chat | undefined; // also one that was removed
  chats(taskId: Id): Iterable<Chat>; // with those: all of this task, others too
  leds?: readonly (readonly [Id, ReadonlySet<Id>])[]; // who led which chats until they were removed, or handed over
  firstRest(coder: Chat, task: Task): IsoTime | null; // when it first came to rest in this task
  answered(id: Id, since: IsoTime): Id[]; // whom a chat answered, the last one at the end
}
export interface LookSource extends AskSource {
  runtime(id: Id): Runtime | undefined;
  message(id: Id): Message | undefined;
  answerTo(id: Id): Message | undefined;
  asksOf(id: Id, since: IsoTime): Message[]; // what a chat asked others, oldest first
}

// Whose questions about the work of a task count, and since when: since there was work to check, whatever its coder did later.
export interface Asking {
  since: IsoTime;
  leads: Id[];
  counts(m: Message): boolean;
}
export function askingOf(task: Task, src: AskSource): Asking | null {
  const own = [...src.chats(task.id)].filter((c) => c.taskId === task.id);
  const coders = own.filter((c) => c.id === task.coderChatId || c.isCoder); // one before this one too
  const since = coders.flatMap((c) => src.firstRest(c, task) ?? []).sort()[0];
  if (!since) return null;
  // Who is in another task asks, and is asked, for that one; but not who has the newest answer of the coder.
  const elsewhere = (id: Id) => ![undefined, null, task.id].includes(src.chat(id)?.taskId);
  const writes = new Set(coders.map((c) => c.id));
  const above = [...coders.map((c) => c.parentId ?? ''), ...(src.leds ?? []).flatMap(([id, led]) => (coders.some((c) => led.has(c.id)) ? [id] : []))];
  const readers = coders.flatMap((c) => src.answered(c.id, since).filter((id, i, to) => i === to.length - 1 || !elsewhere(id)));
  const leads = new Set([...above, ...readers, ...own.map((c) => c.id)].filter((id) => src.chat(id) && !src.chat(id)!.found && !writes.has(id)));
  return { since, leads: [...leads], counts: (m) => m.kind === 'ask' && m.at >= since && leads.has(m.from) && !writes.has(m.to) && !elsewhere(m.to) };
}

// As stopOf in the window has it: at its limit, or open elsewhere, nothing of it runs that Stop could end.
const RUNS: Chat['state'][] = ['starting', 'working', 'waiting_for_chat', 'needs_permission', 'asked_you'];
const free = (c: Chat) => !c.found && !c.openElsewhere;
const next = (r: Runtime | undefined) => r?.queue.filter((d) => r.starting || !d.restored) ?? []; // it starts a turn with these
// Nobody else can be at the work of a task.
export const stillRuns = (c: Chat, r: Runtime | undefined): boolean =>
  free(c) && (RUNS.includes(c.state) || (['idle', 'finished_unread'].includes(c.state) && ((r?.agents.working ?? 0) > 0 || (!c.screenWaits && next(r).length > 0))));

const gist = (m: Message): string => (m.summary || m.text).replace(/\s+/g, ' ').trim().slice(0, 300);
const NO_WORDS = / ended its turn without a reply(?: \(last step: .*\))?\.$/;

export function lookersOf(task: Task, src: LookSource): MergeLook[] {
  // One that Stop can end.
  const live = (id: Id) => {
    const [chat, r] = [src.chat(id), src.runtime(id)];
    return chat && !chat.removedAt && r && stillRuns(chat, r) ? { chat, r } : null;
  };
  const asking = askingOf(task, src);
  const waits = new Map<Id, MergeLook>();
  for (const id of asking?.leads ?? []) {
    const r = src.runtime(id);
    // Also when the one that asked was stopped, crashed or was removed since: who was asked goes on.
    for (const a of r ? [...r.outgoing, ...r.left] : []) {
      const m = a.done || a.parked ? undefined : src.message(a.messageId);
      if (m && asking!.counts(m) && m.at >= (waits.get(m.to)?.at ?? '') && live(m.to)) waits.set(m.to, { chatId: m.to, is: 'asked', at: m.at, text: gist(m) });
    }
  }
  // Its call returns when the one that it waits for does: that one is named.
  const waitsOnly = (r: Runtime) => r.outgoing.some((a) => a.call && waits.has(a.to));
  for (const id of asking?.leads ?? []) {
    const c = waits.has(id) ? null : live(id);
    if (!c || waitsOnly(c.r)) continue;
    const { r } = c;
    // The answer of the coder, or one to such a question: its turn has it, or begins with it.
    const has = [...(r.inTurn ? r.heard : []), ...next(r).map((d) => d.messageId)].map((m) => src.message(m ?? ''));
    const read = has.findLast((m) => {
      if (!m) return false;
      const to = m.replyTo ? src.message(m.replyTo) : undefined;
      return m.from === task.coderChatId || (!!to && asking!.counts(to));
    });
    const since = (r.agents.shown ?? []).filter((a) => a.startedAt >= asking!.since);
    // In a call it waits for somebody else, and reads nothing.
    if (read) waits.set(id, r.outgoing.some((a) => a.call) ? works(c.chat) : { chatId: id, is: 'reads', at: read.at, text: '', of: read.from });
    // Also between the end of the last one and what its CLI does with that.
    else if (since.some((a) => a.state === 'working') || (since.length && !r.inTurn && r.over && !r.agents.working)) waits.set(id, { chatId: id, is: 'agents', at: since[0]!.startedAt, text: '' });
  }
  for (const { id, taskId } of src.chats(task.id)) {
    const c = taskId === task.id && id !== task.coderChatId && !waits.has(id) ? live(id) : null;
    if (c && (c.r.inTurn || c.r.starting || c.r.aside || c.r.agents.working > 0 || next(c.r).length > 0) && !waitsOnly(c.r)) waits.set(id, works(c.chat));
  }
  return [...waits.values()];
}
const works = (c: Chat): MergeLook => ({ chatId: c.id, is: 'works', at: c.step?.since ?? c.lastTurnAt ?? c.createdAt, text: '' });

// Who was asked and is not at it any more, by the newest question to each, the newest first.
export function lookedOf(task: Task, src: LookSource, waitsFor: readonly MergeLook[]): MergeLook[] {
  const asking = askingOf(task, src);
  const asks = (asking?.leads ?? []).flatMap((id) => src.asksOf(id, asking!.since)).filter((m) => asking!.counts(m) && !waitsFor.some((l) => l.chatId === m.to));
  const newest = new Map(asks.sort((a, b) => a.at.localeCompare(b.at)).map((m) => [m.to, m]));
  return [...newest.values()].reverse().flatMap((m): MergeLook[] => {
    const chat = src.chat(m.to);
    const row = { chatId: m.to, at: m.at, text: gist(m) };
    const answer = m.status === 'answered' ? src.answerTo(m.id) : undefined;
    if (answer) return [NO_WORDS.test(answer.text) ? { ...row, is: 'silent' } : { ...row, is: 'answered', at: answer.at, text: resultLine(answer.text) }];
    if (m.status !== 'answered' && chat?.state === 'account_limit') return [{ ...row, is: 'limit' }];
    if (m.status === 'delivered' && chat?.openElsewhere) return [{ ...row, is: 'elsewhere' }];
    if (m.status !== 'failed') return [];
    return [{ ...row, is: /^The user (?:stopped|removed) |^".*" interrupted "/.test(m.statusReason ?? '') ? 'stopped' : 'failed' }];
  });
}
