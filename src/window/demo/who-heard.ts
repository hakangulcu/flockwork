// Who heard this?, in the demo at full work: a rule that the user gave the lead of "Price rounding" went to its implementer, an agent
// and the guide of the code, and from there in other words to "Rate limits". Every name here is made up.
import { correction } from '../../shared/correction';
import { canHear, Hearing } from '../../shared/heard';
import type { AppState, Chat, EngineEvent, HeardOf, HeardTell, HeardTold, Id, Message, TranscriptItem, WhoHeard } from '../../shared/protocol';
import { ChatReader } from '../../shared/sayings';
import { isRunning } from '../model';
import type { ClientState } from '../state/reducer';

const MIN = 60_000;
const [LEAD, CODER, GUIDE, OTHER] = ['t-sw5-lead', 't-sw5-code', 'p-shop-x0', 't-sw4-code'];
export const RULE = 'Cancel unpaid orders after 14 days.';

export function expiryStory(chats: Chat[], now: number): { messages: Message[]; events: EngineEvent[] } {
  const [lead, coder, guide, other] = [LEAD, CODER, GUIDE, OTHER].map((id) => chats.find((c) => c.id === id)!) as [Chat, Chat, Chat, Chat];
  const events: EngineEvent[] = [];
  const messages: Message[] = [];
  const next = new Map<Id, number>();
  const line = (chat: Chat, min: number, item: TranscriptItem) => {
    const seq = (next.get(chat.id) ?? 0) + 1;
    next.set(chat.id, seq);
    events.push({ type: 'transcript', event: { chatId: chat.id, seq, at: new Date(now - min * MIN).toISOString(), item } });
  };
  const says = (chat: Chat, min: number, text: string) => line(chat, min, { type: 'assistant_text', text });
  const call = (chat: Chat, min: number, callId: string, name: string, input: unknown, subagentOf: string | null = null) => line(chat, min, { type: 'tool_call', callId, name, input, subagentOf });
  const back = (chat: Chat, min: number, callId: string, text: string) => line(chat, min, { type: 'tool_result', callId, ok: true, text });
  const send = (id: string, from: Chat, to: Chat, kind: 'ask' | 'tell' | 'answer', text: string, min: number, replyTo: string | null = null) => {
    if (kind === 'answer') back(to, min, replyTo!, text);
    else {
      call(from, min, id, `mcp__orchestrator__${kind}`, { chat: to.name, message: text });
      line(to, min, { type: 'user_text', text: `[From chat "${from.name}", project Shop]\n${text}`, from: from.id, messageId: id });
    }
    messages.push({ id, from: from.id, to: to.id, kind, text, replyTo, status: kind === 'ask' ? 'answered' : 'delivered', reason: null, at: new Date(now - min * MIN).toISOString() });
  };

  const order = `${RULE} And round the refund of a part to whole cents.`;
  messages.push({ id: 'ex-order', from: 'user', to: LEAD, kind: 'user', text: order, replyTo: null, status: 'delivered', reason: null, at: new Date(now - 150 * MIN).toISOString() });
  line(lead, 150, { type: 'user_text', text: order, from: 'user', messageId: 'ex-order' });
  call(lead, 149, 'ex-a', 'Agent', { description: 'Find what ends an order', subagent_type: 'Explore', prompt: 'We cancel unpaid orders after 14 days. Which code ends an order today?' });
  line(lead, 149, { type: 'subagent', callId: 'ex-a', status: 'started', description: 'Find what ends an order', agentId: 'ex-a' });
  line(lead, 147, { type: 'subagent', callId: 'ex-a', status: 'done', description: '', text: 'Only `src/orders/close.ts`, and it looks at no date.' });
  send('ex-fix', lead, coder, 'ask', 'Unpaid orders stay open for ever. Cancel unpaid orders after 14 days, with a test, and write it in the docs.', 146);
  call(coder, 142, 'ex-e1', 'Edit', { file_path: `${coder.cwd}/src/orders/expiry.ts`, old_string: '', new_string: '// We cancel unpaid orders after 14 days.\nexport const EXPIRY_DAYS = 14;' });
  back(coder, 142, 'ex-e1', 'Done');
  call(coder, 139, 'ex-e2', 'Edit', { file_path: `${coder.cwd}/docs/orders.md`, old_string: '# Orders', new_string: `# Orders\n\n${RULE}` });
  back(coder, 139, 'ex-e2', 'Done');
  send('ex-fix-answer', coder, lead, 'answer', 'An order that nobody paid ends by itself now. All tests pass.', 135, 'ex-fix');
  send('ex-guide', lead, guide, 'tell', 'For your notes: we cancel unpaid orders after 14 days now, see src/orders/expiry.ts.', 134);
  says(guide, 134, 'Noted.');
  send('ex-ask', other, guide, 'ask', 'How long can an order wait for its payment? I count the calls of open ones.', 90);
  says(guide, 89, 'Two weeks, then it is closed.');
  send('ex-ask-answer', guide, other, 'answer', 'Two weeks, then it is closed.', 89, 'ex-ask');
  call(other, 85, 'ex-e3', 'Edit', { file_path: `${other.cwd}/src/limits/window.ts`, old_string: 'const KEEP = 30;', new_string: 'const KEEP = 15; // no order is open for longer' });
  back(other, 85, 'ex-e3', 'Done');
  says(lead, 80, 'It is ready for you.');
  return { messages, events };
}

const drained = <T>(steps: Generator<undefined, T>): T => {
  for (;;) {
    const { done, value } = steps.next();
    if (done) return value;
  }
};

const tellOf = (app: AppState, chat: Chat): HeardTell => {
  if (app.tasks.some((t) => t.id === chat.taskId && t.status === 'done')) return { how: 'not', why: 'Its branch is done.', code: 'task_done' };
  if (chat.openElsewhere) return { how: 'not', why: `"${chat.name}" is open elsewhere: this app only shows it.`, code: 'shown' };
  if (chat.removedAt) return { how: 'not', why: `The user removed "${chat.name}" from the app.`, code: 'removed' };
  if (chat.state === 'working' || chat.state === 'waiting_for_chat') return { how: 'now' };
  return { how: 'next', ...(isRunning(chat) ? {} : { rests: true as const }) };
};

// What the engine reads from its store.
export function demoHeard({ app, transcripts }: ClientState, of: HeardOf): WhoHeard {
  const chats = [...app!.chats, ...app!.removedChats];
  const chat = (id: Id) => chats.find((c) => c.id === id);
  const origin = transcripts[of.chatId]?.find((e) => e.seq === of.seq);
  if (!origin) throw new Error('That line is not in the app any more.');
  if (!canHear(of.part ?? of.text)) throw new Error('Mark a little more: with so few letters it would be found everywhere.');
  const said = new ChatReader(of.chatId).read(origin);
  const message = said?.kind === 'message' ? app!.messages.find((m) => m.id === said.messageId) : undefined;
  const from = !said ? of.chatId : typeof said.from === 'string' ? said.from : said.from.chatId;
  const outside = from === 'user' || from === 'app' ? null : chat(from)?.readOutside;
  const hearing = new Hearing({ text: of.text, part: of.part, at: message?.at ?? origin.at, chatId: of.chatId, seq: of.seq, said, from, ...(outside && { outside }) });
  drained(hearing.sent(app!.messages));
  for (const { id } of chats) {
    const reader = new ChatReader(id);
    const lines = (transcripts[id] ?? []).filter((e) => e.at >= origin.at);
    for (const e of lines) {
      if (e.item.type === 'tool_result' && !e.item.ok) hearing.failed(id, e.item.callId);
      const s = reader.read(e);
      if (s) hearing.said(s);
    }
    hearing.read(id, lines.length, reader.agents);
  }
  return drained(
    hearing.answer(
      {
        knows: (id) => !!chat(id),
        goneName: (id) => (app!.chats.some((c) => c.id === id) ? undefined : chat(id)?.name),
        tell: (id) => tellOf(app!, chat(id)!),
        folder: (id) => chat(id)?.cwd ?? '',
        taskAt: (id) => chat(id)?.taskId ?? null,
        work: (id) => {
          const task = app!.tasks.find((t) => t.id === id);
          const coder = task?.coderChatId ? chat(task.coderChatId) : undefined;
          const is = !task ? null : task.merged ? 'merged' : task.status === 'done' ? 'finished' : coder && ['idle', 'finished_unread'].includes(coder.state) ? 'ready' : null;
          return is && { is, folders: [task!.worktreePath, task!.codeWorktreePath].filter((f) => f !== null) };
        },
        line: (id, from, to, has) => {
          const e = (transcripts[id] ?? []).find((x) => x.at >= from && x.at <= to && 'text' in x.item && has(String(x.item.text)));
          return e ? { seq: e.seq, text: 'text' in e.item ? String(e.item.text) : '' } : null;
        },
      },
      0,
    ),
  );
}

// What the engine would do, and the message that each chat gets. started: he ticked this one, and it rests.
export function demoTell(state: ClientState, of: HeardOf, text: string, to: { chatId: Id; start?: boolean }[]): { told: HeardTold; send: { chatId: Id; message: Message; started: boolean }[] } {
  const app = state.app!;
  const byUser = demoHeard(state, of).said.from === 'user';
  const whole = correction(of.text, byUser, text);
  const told: HeardTold = { chats: [] };
  const send: { chatId: Id; message: Message; started: boolean }[] = [];
  for (const { chatId, start } of to) {
    const chat = app.chats.find((c) => c.id === chatId);
    const way: HeardTell = chat ? tellOf(app, chat) : { how: 'not', why: 'It is not in the app any more.', code: 'removed' };
    const before = app.messages.some((m) => m.to === chatId && m.corrects !== undefined && m.text === whole);
    const did = way.how === 'not' ? 'not' : before ? 'before' : way.how === 'now' ? 'now' : start && way.rests ? 'started' : 'next';
    told.chats.push({ chatId, did, ...(way.why ? { why: way.why, code: way.code } : {}) });
    if (did === 'not' || did === 'before') continue;
    const message: Message = { id: `told-${app.messages.length + send.length}`, from: 'user', to: chatId, kind: 'user', text: whole, replyTo: null, status: did === 'next' ? 'queued' : 'delivered', reason: null, at: new Date().toISOString(), corrects: of.text };
    send.push({ chatId, message, started: did === 'started' });
  }
  return { told, send };
}
