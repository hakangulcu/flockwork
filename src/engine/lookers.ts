// Who is still at the work of a task once its coder rests, and who looked at it since. While somebody is, the app offers no
// merge. Only from what the engine knows, never from what a chat wrote. In doubt it names nobody, and it names only a chat
// that runs, so that it ends by itself or with Stop: no task may be kept from its merge for good.
import type { Chat, Id, IsoTime, MergeLook, Message, Task } from '../shared/protocol.js';
import { resultLine } from '../shared/result.js';
import type { Runtime } from './engine.js';

export interface LookSource {
  chat(id: Id): Chat | undefined; // in the app
  known(id: Id): Chat | undefined; // also one that was removed
  chats(): Iterable<Chat>;
  runtime(id: Id): Runtime | undefined;
  message(id: Id): Message | undefined;
  answerTo(id: Id): Message | undefined;
  sentBy(id: Id, from: IsoTime, to: IsoTime | null): Message[]; // oldest first
}
type Rest = { from: IsoTime; to: IsoTime | null }; // the coder rested so long; null: it still does

// What was asked while the coder rested, by the chat that leads it or by the one that its last answer went to, oldest first. Who
// is in another task was asked for that one.
export function askedAtRest(task: Task, coder: Chat, rests: readonly Rest[], src: Pick<LookSource, 'known' | 'sentBy'>): { asks: Message[]; leads: Id[] } {
  if (!rests.length) return { asks: [], leads: [] };
  const [from, to] = [rests[0]!.from, rests.at(-1)!.to];
  const answers = src.sentBy(coder.id, from, to).filter((m) => m.kind === 'answer' && m.to !== 'user');
  const during = (at: IsoTime) => rests.findIndex((r) => at >= r.from && (!r.to || at < r.to));
  const readBy = new Map(answers.map((m) => [during(m.at), m.to])); // the last one of each rest
  const parent = src.known(coder.parentId ?? '');
  const leads = [...new Set([...(parent && !parent.found ? [parent.id] : []), ...readBy.values()])];
  const elsewhere = (id: Id) => ![undefined, null, task.id].includes(src.known(id)?.taskId);
  const asks = leads.flatMap((lead) =>
    src.sentBy(lead, from, to).filter((m) => {
      const rest = during(m.at);
      return m.kind === 'ask' && rest >= 0 && (lead === parent?.id || readBy.get(rest) === lead) && m.to !== coder.id && !elsewhere(m.to);
    }),
  );
  return { asks: asks.sort((a, b) => a.at.localeCompare(b.at)), leads };
}

// As stopOf in the window has it: at its limit, or open elsewhere, nothing of it runs that Stop could end.
const RUNS: Chat['state'][] = ['starting', 'working', 'waiting_for_chat', 'needs_permission', 'asked_you'];
const free = (c: Chat) => !c.found && !c.openElsewhere;
const next = (r: Runtime | undefined) => r?.queue.filter((d) => r.starting || !d.restored) ?? []; // it starts a turn with these
const runs = (c: Chat, r: Runtime | undefined): boolean =>
  free(c) && (RUNS.includes(c.state) || (['idle', 'finished_unread'].includes(c.state) && ((r?.agents.working ?? 0) > 0 || (!c.screenWaits && next(r).length > 0))));

const gist = (m: Message): string => (m.summary || m.text).replace(/\s+/g, ' ').trim().slice(0, 300);
const NO_WORDS = / ended its turn without a reply(?: \(last step: .*\))?\.$/;

export function lookersOf(task: Task, src: LookSource): { waitsFor: MergeLook[]; looked: MergeLook[] } {
  const coder = src.chat(task.coderChatId ?? '');
  const rest = [coder?.lastTurnAt, coder?.stoppedAt].filter((at): at is IsoTime => !!at).sort().at(-1);
  const { asks, leads } = coder && rest ? askedAtRest(task, coder, [{ from: rest, to: null }], src) : { asks: [], leads: [] };
  const waits = new Map<Id, MergeLook>();
  const looked: MergeLook[] = [];

  // Of several questions to one chat the newest counts.
  for (const [to, m] of new Map(asks.map((m) => [m.to, m]))) {
    const chat = src.chat(to);
    const open = src.runtime(m.from)?.outgoing.some((a) => a.messageId === m.id && !a.done && !a.parked);
    const row = { chatId: to, at: m.at, text: gist(m) };
    if (open && chat && runs(chat, src.runtime(to))) waits.set(to, { ...row, is: 'asked' });
    else if (m.status === 'answered') {
      const answer = src.answerTo(m.id);
      if (answer) looked.push(NO_WORDS.test(answer.text) ? { ...row, is: 'silent' } : { ...row, is: 'answered', at: answer.at, text: resultLine(answer.text) });
    } else if (chat?.state === 'account_limit') looked.push({ ...row, is: 'limit' });
    else if (open && chat?.openElsewhere) looked.push({ ...row, is: 'elsewhere' });
    else if (m.status === 'failed') looked.push({ ...row, is: /^The user (?:stopped|removed) |^".*" interrupted "/.test(m.statusReason ?? '') ? 'stopped' : 'failed' });
  }

  // Its call returns when the one that it waits for does: that one is named.
  const waitsOnly = (r: Runtime | undefined) => !!r?.outgoing.some((a) => a.call && waits.has(a.to));
  for (const id of leads) {
    const [chat, r] = [src.chat(id), src.runtime(id)];
    if (!rest || !chat || !r || waits.has(id) || !runs(chat, r) || waitsOnly(r)) continue;
    // The answer of the coder, or one to what was asked since: its turn has it, or begins with it.
    const has = [...(r.inTurn ? r.heard : []), ...next(r).map((d) => d.messageId)].map((m) => src.message(m ?? ''));
    const read = has.findLast((m) => m && (m.from === coder!.id || asks.some((a) => a.id === m.replyTo)));
    const since = (r.agents.shown ?? []).filter((a) => a.startedAt >= rest);
    if (read) waits.set(id, { chatId: id, is: 'reads', at: read.at, text: '', of: read.from });
    // Also between the end of the last one and what its CLI does with that.
    else if (since.some((a) => a.state === 'working') || (since.length && !r.inTurn && r.over && !r.agents.working)) waits.set(id, { chatId: id, is: 'agents', at: since[0]!.startedAt, text: '' });
  }
  for (const c of src.chats()) {
    if (c.taskId !== task.id || c.id === coder?.id || waits.has(c.id)) continue;
    const r = src.runtime(c.id);
    const works = !!r && (r.inTurn || r.starting || r.aside || r.agents.working > 0 || next(r).length > 0);
    if (works && runs(c, r) && !waitsOnly(r)) waits.set(c.id, { chatId: c.id, is: 'works', at: c.step?.since ?? c.lastTurnAt ?? c.createdAt, text: '' });
  }
  return { waitsFor: [...waits.values()], looked: looked.filter((l) => !waits.has(l.chatId)) };
}
