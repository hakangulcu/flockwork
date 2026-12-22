// What stands under the name of a chat or a task: one true sentence, and where it comes from. Here is the one place that decides
// which. The engine keeps the few words it needs of each chat (Chat.words, made by `heard` from the lines of its transcript),
// so that a page can show all chats without loading their transcripts. Pure.
import { span, toolArgs, WAITS_FOR_USER } from './describe.js';
import { cutOf, ENDED_HERE, INTERRUPTED_HERE, INTERRUPTED_THERE } from './cuts.js';
import { OWN_REQUESTS, type Chat, type ChatAgent, type ChatWords, type Id, type IsoTime, type Message, type TranscriptItem } from './protocol.js';
import { orderOf, plain, sentenceOf, short } from './sentence.js';

/* ---------- the sentence ---------- */

export interface Says {
  // asks: what it wants from the user. failed: what went wrong. said: the last sentence it wrote that tells something.
  // you-asked: what the user asked it for, as it has said nothing about that yet.
  kind: 'asks' | 'failed' | 'said' | 'you-asked';
  text: string; // whole sentences, one line, no Markdown
  at: IsoTime | null; // when that was written: show its age
  quoted: boolean; // the words of the chat (or, for you-asked, the user's); false: the app's words, no quotation marks
  chatId: Id; // whose sentence it is: of a task, one of its chats
  // It is from the middle of work that goes on or was cut: no result, and a page must not show it like one.
  goesOn?: true;
  // It said this before it got its newest order: put the time in front, so that nobody reads it as the state of that one.
  old?: true;
  before?: true; // it wrote something after this, but no more than "Understood."
}

export interface Around {
  now?: number;
  account?: (id: Id) => string; // its name
  clock?: (at: IsoTime) => string; // a time as the page writes it: "11:37"
  until?: (at: IsoTime) => string; // one to come: "today at 20:07"
}

const agentsOf = (c: Chat, state: ChatAgent['state']): ChatAgent[] => (c.agents ?? []).filter((a) => a.state === state);
const works = (c: Chat): boolean => ['starting', 'working', 'waiting_for_chat', 'needs_permission', 'asked_you'].includes(c.state) || agentsOf(c, 'working').length > 0;
const asksOutside = (c: Chat): boolean => (!!c.found || c.openElsewhere) && c.step?.text === WAITS_FOR_USER;

function asksNow(c: Chat): Omit<Says, 'chatId'> | null {
  const w = c.words;
  if (c.screenWaits) return { kind: 'asks', text: c.screenWaits, at: null, quoted: false };
  const there = asksOutside(c);
  if (there || c.state === 'asked_you' || c.state === 'needs_permission') {
    if (w?.asks) return { kind: 'asks', text: w.asks.text, at: w.asks.at, quoted: !w.asks.byApp };
    if (there) return { kind: 'asks', text: w?.call?.text ?? 'It asks you something.', at: c.step!.since, quoted: false };
    // It asked in its text: the sentence with the question mark is in its last answer.
    if (c.state === 'asked_you' && w?.said) return { kind: 'asks', text: w.said.text, at: w.said.at, quoted: true };
    return { kind: 'asks', text: c.state === 'asked_you' ? 'It asks you something.' : 'It wants your permission.', at: null, quoted: false };
  }
  const need = c.needs?.at(-1);
  return need ? { kind: 'asks', text: short(plain(need.what)), at: need.at, quoted: true } : null;
}

function failedNow(c: Chat, { now = Date.now(), account, until }: Around): Omit<Says, 'chatId'> | null {
  const why = c.words?.failed;
  if (c.quietSince) return { kind: 'failed', text: `No answer for ${span(now - Date.parse(c.quietSince))}.`, at: c.quietSince, quoted: false };
  if (c.state === 'account_limit') return { kind: 'failed', text: `${account?.(c.accountId) ?? 'Its account'} is used up${c.limitResetsAt && until ? ` until ${until(c.limitResetsAt)}` : ''}.`, at: c.lastTurnAt, quoted: false };
  if (c.state === 'crashed' || (why && !works(c))) return { kind: 'failed', text: why ? `Stopped by an error: ${why.text}` : 'Stopped by an error.', at: why?.at ?? c.lastTurnAt, quoted: false };
  if (c.failedCommand && !works(c)) return { kind: 'failed', text: `The command “${short(plain(`\`${c.failedCommand.split('\n')[0]!}\``), 80)}” failed.`, at: c.lastTurnAt, quoted: false };
  return null;
}

// Null: nobody has said anything yet, not even an order.
export function chatSays(c: Chat, around: Around = {}): Says | null {
  const first = asksNow(c) ?? failedNow(c, around);
  if (first) return { ...first, text: c.taskId && !first.quoted ? first.text.replace(/^It (?=wants |has |asks )/, () => `${c.name} `) : first.text, chatId: c.id }; // in a task one must know who
  const { said, asked, orderAt = '', answeredAt = '' } = c.words ?? {};
  if (!said || (said.weak && asked)) return asked ? { kind: 'you-asked', text: asked.text, at: asked.at, quoted: true, chatId: c.id } : null;
  return {
    kind: 'said',
    text: said.text,
    at: said.at,
    quoted: true,
    chatId: c.id,
    ...(said.midWork || works(c) ? { goesOn: true as const } : {}),
    ...(said.at < orderAt ? { old: true as const } : said.at < answeredAt ? { before: true as const } : {}),
  };
}

const AGED = 10 * 60_000; // what it said while it works is news for so long

// All of it as the line under a name, with the age where the sentence alone would mislead.
export function lineOf(s: Says, { now = Date.now(), clock }: Around = {}): string {
  if (s.kind === 'you-asked') return `You asked: ${s.text}`;
  if (s.kind !== 'said' || !s.at) return s.text;
  if (s.old) return `Its last answer, ${clock?.(s.at) ?? `${span(now - Date.parse(s.at))} ago`}: ${s.text}`;
  return s.before || (s.goesOn && now - Date.parse(s.at) >= AGED) ? `${s.text} (${span(now - Date.parse(s.at))} ago)` : s.text;
}

// The same for a task or any other work of several chats: what waits or failed, else what its lead said last or the line for
// the user (Message.summary) in what its chats wrote each other since. messages: those of the app.
export function taskSays(chats: readonly Chat[], messages: readonly Message[] = [], around: Around = {}): Says | null {
  const all = chats.flatMap((c) => chatSays(c, around) ?? []);
  const oldest = (kind: Says['kind']) => all.filter((s) => s.kind === kind).sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''))[0];
  const first = oldest('asks') ?? oldest('failed');
  if (first) return first;
  const ids = new Set(chats.map((c) => c.id));
  const goesOn = chats.some(works);
  const newest = (list: Says[]) => list.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))[0];
  const leads = new Set(chats.filter((c) => !c.parentId || !ids.has(c.parentId)).map((c) => c.id));
  const said = all.filter((s) => s.kind === 'said');
  const line = messages.findLast((m) => !!m.summary?.trim() && m.status !== 'dropped' && m.status !== 'failed' && ids.has(m.from) && ids.has(m.to));
  const best =
    newest([
      ...said.filter((s) => leads.has(s.chatId)),
      ...(line ? [{ kind: 'said' as const, text: short(plain(line.summary!)), at: line.at, quoted: true, chatId: line.from }] : []),
    ]) ?? newest(said) ?? newest(all);
  if (!best) return null;
  return best.kind === 'said' && goesOn ? { ...best, goesOn: true } : best;
}

/* ---------- the name ---------- */

// What a chat is called on a page. Some chats have no name but the start of their first order, cut off: these show its whole
// first sentence. A name that the user or the CLI gave stays.
export const nameOf = (c: Pick<Chat, 'name' | 'words'>): string => (c.words?.name?.of === c.name ? c.words.name.text : c.name);

/* ---------- new for the user, or earlier ---------- */

const NEWS_FOR = 3 * 24 * 60 * 60_000;

// It rests, its last answer was for the user, and came after they last looked at it: pressed its line here (mark_read), or
// wrote to it, wherever that was. Not what they stopped themselves, not after three days, and not once its task is merged.
// chats: one, or all of a task. The engine keeps when they looked, so it holds over a restart.
export function isNew(chats: readonly Chat[], { now = Date.now(), merged = false }: { now?: number; merged?: boolean } = {}): boolean {
  return !merged && !chats.some(works) && chats.some((c) => newOf(c, now));
}
function newOf(c: Chat, now: number): boolean {
  const { answeredAt, userAt, orderBy } = c.words ?? {};
  if (!answeredAt || c.state === 'stopped' || c.found === 'command' || (orderBy === 'chat' && !c.unread) || now - Date.parse(answeredAt) >= NEWS_FOR) return false;
  return [c.lookedAt, userAt, c.stoppedAt].every((at) => !at || at < answeredAt);
}

/* ---------- its agents ---------- */

const STATES = [
  ['failed', 'failed'],
  ['working', 'at work'],
  ['done', 'done'],
  ['stopped', 'stopped'],
] as const;

// "41 agents: 1 failed, 38 at work, 2 done". '' for none, and when all of them ended before the chat's newest order.
export function agentsSay({ agents = [], words }: { agents?: readonly { state: string; endedAt: IsoTime | null }[]; words?: Pick<ChatWords, 'orderAt'> }): string {
  const n = agents.length;
  if (!n || agents.every((a) => a.endedAt && a.endedAt < (words?.orderAt ?? ''))) return '';
  const parts = STATES.flatMap(([state, word]) => {
    const of = agents.filter((a) => a.state === state).length;
    return of ? [{ of, word }] : [];
  });
  const all = `${n} ${n === 1 ? 'agent' : 'agents'}`;
  return parts.length === 1 && parts[0]!.of === n ? `${all} ${parts[0]!.word}` : `${all}: ${parts.map((p) => `${p.of} ${p.word}`).join(', ')}`;
}

/* ---------- what is kept of a chat ---------- */

const QUESTIONS = new Set(['AskUserQuestion', 'ask_question']);
const FILES = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'write_to_file', 'replace_file_content', 'multi_replace_file_content', 'edit_file']);

function wants(tool: string, input: unknown): string {
  const i = toolArgs(input);
  if (OWN_REQUESTS.includes(tool)) return typeof i.question === 'string' ? i.question : 'It wants to go on.';
  if (tool === 'ExitPlanMode') return 'It has a plan and wants your yes.';
  const command = i.command ?? i.CommandLine;
  if ((tool === 'Bash' || tool === 'run_command') && typeof command === 'string') return short(`It wants to run: ${command.replace(/\s+/g, ' ').trim()}`);
  const file = [i.file_path, i.path, i.Path, i.TargetFile, i.AbsolutePath].find((x): x is string => typeof x === 'string');
  if (FILES.has(tool) && file) return `It wants to change ${file.split('/').at(-1)}.`;
  const [, server, ...name] = tool.startsWith('mcp__') ? tool.split('__') : [];
  return server ? `It wants to use ${name.join('__').replace(/_/g, ' ')} of ${server.replace(/_/g, ' ')}.` : `It wants to use ${tool}.`;
}

// All that it asks, one after the other.
function questionIn(questions: unknown): string | null {
  const list = Array.isArray(questions) ? (questions as ({ question?: unknown } | null)[]).flatMap((q) => (typeof q?.question === 'string' && q.question.trim() ? [plain(q.question)] : [])) : [];
  return list.length ? short(list.join(' ')) : null;
}

// Its words after one more line of its transcript. The same object when nothing changed that a page shows (`call` and `seq`
// change in place: they go out with the next step).
export function heard(was: ChatWords | undefined, item: TranscriptItem, at: IsoTime, seq: number): ChatWords {
  const w = was ?? { seq };
  w.seq = seq;
  switch (item.type) {
    case 'user_text': {
      const { asks, failed: _failed, ...rest } = w;
      delete rest.call;
      const own = asks?.own ? { asks } : {}; // the app's own request outlives the turn
      if (item.from === 'app') return { ...rest, ...own };
      if (item.from !== 'user') return { ...rest, ...own, orderAt: at, orderBy: 'chat' };
      const order = orderOf(item.text);
      return { ...rest, ...own, orderAt: at, orderBy: 'user', userAt: at, ...(order?.tells ? { asked: { text: order.text, at } } : {}) };
    }
    case 'assistant_text': {
      const found = sentenceOf(item.text);
      if (!item.text.trim()) return w;
      const { failed: _failed, call: _call, ...rest } = w;
      const next: ChatWords = { ...rest, answeredAt: at };
      if (found && (found.tells || !w.said || w.said.weak)) next.said = { text: found.text, at, ...(item.goesOn ? { midWork: true as const } : {}), ...(found.tells ? {} : { weak: true as const }) };
      return next;
    }
    case 'tool_call': {
      if (item.subagentOf) return w;
      const asked = QUESTIONS.has(item.name) ? questionIn((toolArgs(item.input) as { questions?: unknown }).questions) : null;
      w.call = { id: item.callId, text: wants(item.name, item.input) };
      const said = w.said && !w.said.midWork && w.said.at >= (w.orderAt ?? '') ? { said: { ...w.said, midWork: true as const } } : {};
      return asked ? { ...w, ...said, asks: { text: asked, at, id: item.callId } } : 'said' in said ? { ...w, ...said } : w;
    }
    case 'tool_result':
      if (w.call?.id === item.callId) delete w.call;
      return closed(w, item.callId);
    case 'question': {
      const asked = questionIn(item.questions);
      return { ...w, asks: { text: asked ?? 'It asks you something.', at, id: item.requestId, ...(asked ? {} : { byApp: true as const }) } };
    }
    case 'permission_request':
      if (w.asks && !w.asks.own) return w; // the oldest one first, as the page shows them
      return { ...w, asks: { text: wants(item.tool, item.input), at, id: item.requestId, byApp: true, ...(OWN_REQUESTS.includes(item.tool) ? { own: true as const } : {}) } };
    case 'question_answered':
    case 'permission_closed':
      return closed(w, item.requestId);
    case 'turn_end': {
      delete w.call;
      const { asks, ...rest } = w;
      const next = asks && !asks.own ? rest : w;
      return item.cut ? cut(next) : next;
    }
    case 'note': {
      const how = cutOf(item.text);
      if (!how) return w;
      const byUser = [INTERRUPTED_THERE, INTERRUPTED_HERE, ENDED_HERE].includes(item.text);
      return byUser ? { ...cut(w), userAt: at } : cut(w);
    }
    case 'error':
      return { ...w, failed: { text: sentenceOf(item.text)?.text ?? short(plain(item.text)), at } };
    default:
      return w;
  }
}

const closed = (w: ChatWords, id: Id): ChatWords => {
  if (w.asks?.id !== id) return w;
  const { asks: _asks, ...rest } = w;
  return rest;
};
// A turn that did not end by itself has no result.
const cut = (w: ChatWords): ChatWords => (w.said && !w.said.midWork && w.said.at >= (w.orderAt ?? '') ? { ...w, said: { ...w.said, midWork: true } } : w);
