// Did the app show the truth? What the CLIs wrote down (files.ts) against what a window has of it (app.ts): every chat, agent,
// message and end once, on the right account, under the right parent, in the right state, and every order followed to its
// answer. A fault names the chat, the time and what proves it.
import type { Chat, Id, Message, TranscriptEvent } from '../../src/shared/protocol.js';
import type { Seen, WindowView } from './app.js';
import { appTool, openedBy, orderIn, type Call, type FileSession, type Said } from './files.js';
import { CHATS, type Order } from './plan.js';

export type FaultKind = 'missing' | 'doubled' | 'wrong parent' | 'wrong state' | 'wrong account' | 'wrong model' | 'wrong folder' | 'unanswered' | 'not in the files';
export interface Fault {
  kind: FaultKind;
  what: string; // e.g. 'agent "Lines of add.js"'
  chat: string;
  at: string;
  order: string | null;
  proof: string;
}
export interface Sent {
  order: Order;
  chatId: Id;
  at: string;
}
export interface Truth {
  sessions: FileSession[];
  accounts: ReadonlyMap<string, { id: Id; name: string }>; // by the root of its files
  stopped: string | null; // when the brake or the user stopped the run: then what has no answer yet gets none
  cut: ReadonlySet<string>; // orders that the script gave up: neither do these
}

// What masters stopped in this chat, and the end of a turn that the window shows after that.
export const interruptsOf = (messages: Iterable<Message>, chatId: Id): Message[] => [...messages].filter((m) => m.kind === 'interrupt' && m.to === chatId);
export const turnEndAfter = (rows: TranscriptEvent[], at: string): TranscriptEvent | undefined => rows.find((r) => r.at >= at && r.item.type === 'turn_end');

const LAST_LINES_MS = 1_000; // a CLI may still write this long after the end of a turn
const JUST_BEFORE_MS = 15_000;
const RESTS: Chat['state'][] = ['idle', 'finished_unread'];
const squash = (text: string): string => text.replace(/\s+/g, ' ').trim();
const holds = (text: string | null, part: string): boolean => squash(text ?? '').includes(squash(part));
const short = (text: string): string => (squash(text).length > 90 ? `${squash(text).slice(0, 90)}…` : squash(text));
// How the app puts a question into a turn that goes on. Left there, it comes again as a turn of its own.
const IN_TURN = 'This question came in the middle of your turn';

// Is this an answer that the chat gave: all that it said from some text on to the end of a turn? A question that the app put into
// the turn begins no new one, and who asked first gets what was said before it and after it.
export function saidIn(s: FileSession, text: string): boolean {
  const begins = [...s.prompts.filter((p) => !holds(p.text, IN_TURN)), ...s.wakes].map((p) => p.at).sort();
  return ['', ...begins].some((from, i) => {
    const words = s.words.filter((w) => w.at >= from && (i === begins.length || w.at < begins[i]!)).map((w) => w.text);
    return words.some((_, n) => squash(words.slice(n).join(' ')) === squash(text));
  });
}

// masterOf: whom the script itself put above a chat; a call of open_chat in the files says it of all others.
export function check(truth: Truth, seen: Seen, window: WindowView, sent: Sent[], masterOf = (chat: string): Id | undefined => sent.find((x) => x.order.to === CHATS.find((c) => c.name === chat)?.master)?.chatId): Fault[] {
  const faults: Fault[] = [];
  // What the app had no time to show before a stop is no fault of its own. What it shows twice or in a wrong place is.
  const cutOff = truth.stopped ? Date.parse(truth.stopped) - JUST_BEFORE_MS : Infinity;
  const add = (kind: FaultKind, what: string, chat: string, at: string, order: string | null, proof: string) => {
    if (!(Date.parse(at) >= cutOff) || !['missing', 'unanswered', 'wrong state'].includes(kind)) faults.push({ kind, what, chat, at, order, proof });
  };
  const { sessions } = truth;
  const chats = new Map([...window.state.removedChats, ...window.state.chats].map((c) => [c.id, c]));
  const lastOf = (s: FileSession): Said | undefined => s.prompts.at(-1);

  // Which chat has a session, or had it before it moved.
  const holders = new Map(sessions.map((s) => [s, [...seen.sessions].filter(([, had]) => had.some((h) => h.sessionId === s.sessionId)).map(([id]) => id)]));
  const ours = new Set([...sessions.flatMap((s) => holders.get(s)!), ...sent.map((x) => x.chatId)]);
  // The app can know other chats of the user's: no name of theirs gets into the report.
  const nameOf = (id: Id): string => (ours.has(id) ? (chats.get(id)?.name ?? id) : id === 'user' || id === 'app' ? id : 'a chat that is not of this run');
  const givenUp = (order: string | null): boolean => !!truth.stopped || (order !== null && truth.cut.has(order));
  // The CLI wrote it in the moment in which it was stopped, or later: the app had let go of it.
  const atStop = (id: Id, at: string): boolean => {
    const chat = chats.get(id);
    return chat?.state === 'stopped' && !!chat.stoppedAt && Date.parse(at) > Date.parse(chat.stoppedAt) - 2_000; // agy writes whole seconds
  };
  const chatOf = (s: FileSession): Id | undefined => holders.get(s)?.[0];
  const sessionsOf = (id: Id): FileSession[] => sessions.filter((s) => chatOf(s) === id);

  // The session whose command started this one: the command holds the order that it began with.
  const callerOf = (s: FileSession): FileSession | undefined => {
    const first = s.prompts[0];
    return first && sessions.find((x) => x !== s && x.calls.some((c) => !appTool(c) && ['Bash', 'run_command'].includes(c.name) && holds(String(c.input.command ?? c.input.CommandLine), first.text)));
  };

  // The chats that a chat opened with the app's tool, and the calls that did it.
  const opens = sessions.flatMap((s) => s.calls.flatMap((call) => (chatOf(s) && openedBy(call) ? [{ id: openedBy(call)!, by: chatOf(s)!, call }] : [])));

  /* chats: one for each session, on its account, under what started it, in the state its file ends in */
  for (const s of sessions) {
    const first = s.prompts[0];
    if (!first) continue; // it never got a word
    const ids = holders.get(s)!;
    const account = truth.accounts.get(s.root)!;
    const proof = `${s.file}: ${s.prompts.length} prompts, the first "${short(first.text)}"`;
    if (!ids.length) {
      add('missing', 'chat', account.name, first.at, first.order, `no chat on the map has this session. ${proof}`);
      continue;
    }
    if (ids.length > 1) add('doubled', 'chat', nameOf(ids[0]!), first.at, first.order, `${ids.length} chats have one session: ${ids.map((id) => `"${nameOf(id)}" (${id})`).join(', ')}. ${proof}`);
    for (const id of ids) {
      const chat = chats.get(id);
      const had = seen.sessions.get(id)!.filter((h) => h.sessionId === s.sessionId);
      const now = chat?.sessionId === s.sessionId;
      // The stop came while it moved from the account at its limit.
      const moving = truth.stopped && sessionsOf(id).some((x) => x.end === 'limit');
      if (moving) continue;
      if (!had.some((h) => h.accountId === account.id) || (now && chat.accountId !== account.id)) {
        const shown = window.state.accounts.find((a) => a.id === (now ? chat.accountId : had[0]!.accountId))?.name;
        add('wrong account', 'chat', nameOf(id), first.at, first.order, `the map says "${shown}", the file is of "${account.name}". ${proof}`);
      }
      if (!chat || !now) continue;
      const caller = callerOf(s);
      const master = chat.found ? undefined : masterOf(chat.name);
      const opener = opens.find((o) => o.id === id)?.by;
      const parent = caller ? chatOf(caller) : (opener ?? master ?? null);
      if (chat.parentId !== (parent ?? null)) {
        add('wrong parent', 'chat', chat.name, first.at, first.order, `the map has it under ${chat.parentId ? `"${nameOf(chat.parentId)}"` : 'nobody'}, ${caller || opener ? 'the files' : 'the plan'} under ${parent ? `"${nameOf(parent)}"${caller ? ', whose command started it' : ''}` : 'nobody'}. ${proof}`);
      }
      const fits = chat.stoppedAt && chat.state === 'stopped' ? true : s.end === 'limit' ? chat.state === 'account_limit' : RESTS.includes(chat.state) || (s.end === 'cut' && ['crashed', 'stopped'].includes(chat.state));
      if (!fits) add('wrong state', 'chat', chat.name, lastOf(s)!.at, lastOf(s)!.order, `the map says "${chat.state}", the file ends with ${s.end === 'answer' ? 'its answer' : s.end === 'limit' ? 'the limit' : 'a turn that was cut'}: ${s.file}`);
      if (chat.found && (chat.openElsewhere || !chat.closedAt)) add('wrong state', 'chat', chat.name, lastOf(s)!.at, lastOf(s)!.order, 'the map says that it is still open, and its process has ended');
    }
  }

  /* chats that a chat opened: there, as the call said, and each with one word of who opened it */
  const told = window.messages.filter((m) => m.kind === 'open_chat');
  for (const { id, by, call } of opens) {
    const { name, account, model, reason } = appTool(call)!.input as Record<string, string | undefined>;
    const [what, chat, master] = [`chat "${name}" that it opened`, chats.get(id), chats.get(by)];
    const wrong = (kind: FaultKind, proof: string) => add(kind, what, nameOf(by), call.at, call.order, proof);
    if (!chat) {
      wrong('missing', `its call was answered with ${id}, and the map has no such chat`);
      continue;
    }
    const on = window.state.accounts.find((a) => a.id === chat.accountId)?.name;
    if (chat.name !== name?.trim()) wrong('wrong state', `the map calls it "${chat.name}"`);
    if (account && !chat.moved && ![on?.toLowerCase(), chat.accountId].includes(account.trim().toLowerCase())) wrong('wrong account', `the call named "${account}", the map says "${on}"`);
    if (model && chat.model !== model.trim()) wrong('wrong model', `the call named "${model}", the map says "${chat.model}"`);
    if (chat.cwd !== master?.cwd) wrong('wrong folder', `it works in ${chat.cwd}, and the chat that opened it in ${master?.cwd}`);
    const words = told.filter((m) => m.to === id);
    if (words.length !== 1 || words[0]!.from !== by || chat.openReason !== reason) wrong(words.length > 1 ? 'doubled' : 'missing', `who opened it, and why: the map has ${words.length} messages of that, ${words.map((m) => `from "${nameOf(m.from)}"`).join(', ')}, and the reason "${chat.openReason}"`);
  }
  for (const m of told) if (ours.has(m.from) && !opens.some((o) => o.id === m.to)) add('not in the files', `chat "${nameOf(m.to)}" that it opened`, nameOf(m.from), m.at, null, `the map says so, and no call in its files did it: ${m.id}`);

  /* agents: each once, under the one that started it, and done when it gave its answer, stopped when somebody interrupted it */
  for (const s of sessions) {
    const id = chatOf(s);
    if (!id) continue;
    const shown = seen.agents.get(id);
    for (const a of s.agents) {
      const what = `agent "${a.name}"`;
      const x = shown?.get(a.id);
      const proof = `agent ${a.id} of ${s.file}`;
      const others = [...seen.agents].filter(([chatId, all]) => chatId !== id && all.has(a.id)).map(([chatId]) => `"${nameOf(chatId)}"`);
      const names = new Map(s.agents.map((y) => [y.id, `"${y.name}"`]));
      if (others.length) add('doubled', what, nameOf(id), a.at, a.order, `it also stands under ${others.join(', ')}. ${proof}`);
      if (!x) {
        if (!atStop(id, a.at)) add('missing', what, nameOf(id), a.at, a.order, `it was never on the map. ${proof}`);
        continue;
      }
      const wrong = [...x.parents].find((p) => p !== a.parentId);
      if (wrong !== undefined) add('wrong parent', what, nameOf(id), a.at, a.order, `the map had it under ${wrong ? (names.get(wrong) ?? wrong) : 'the chat'}, the files under ${a.parentId ? (names.get(a.parentId) ?? a.parentId) : 'the chat'}. ${proof}`);
      // One that was stopped can have written its answer in the same moment.
      const fits = x.last.state === { answer: 'done', stopped: 'stopped', cut: 'failed' }[a.end] || (givenUp(a.order) && x.last.state === 'failed');
      if (!fits) add('wrong state', what, nameOf(id), a.at, a.order, `the map said "${x.last.state}" at last, and the files say that it ${{ answer: 'gave its answer', stopped: 'was interrupted', cut: 'was cut' }[a.end]}. ${proof}`);
    }
    for (const [agentId, x] of shown ?? []) {
      if (sessionsOf(id).every((y) => y.agents.every((a) => a.id !== agentId))) add('not in the files', `agent "${x.last.name}"`, nameOf(id), x.last.startedAt, lastOf(s)?.order ?? null, `the map had agent ${agentId}, and no file has it`);
    }
  }
  for (const { chatId, agent, at } of seen.twice) if (ours.has(chatId)) add('doubled', `agent "${agent.name}"`, nameOf(chatId), at, null, `two times in one list: ${agent.id}`);

  /* messages between chats: what one sent, the other got once, and an ask has its answer */
  const known = new Set<Id>();
  const reached = (id: Id, text: string) => {
    const own = sessionsOf(id);
    // What the limit refused comes again on the next account.
    const prompts = own.flatMap((s) => (s.end === 'limit' ? s.prompts.slice(0, -1) : s.prompts)).filter((p) => holds(p.text, text));
    return { turns: prompts.filter((p) => !holds(p.text, IN_TURN)).length, any: prompts.length > 0 || own.some((s) => s.calls.some((c) => holds(c.result, text))) };
  };
  // Did an answer come back: as what a call returned, or as a message of the app's?
  const given = (id: Id, call: Call, text: string): boolean =>
    sessionsOf(id).some((s) => s.calls.some((c) => c.at >= call.at && holds(c.result, text)) || s.prompts.some((p) => p.text.includes('[Answer to your ask') && holds(p.text, text)));
  const said = (id: Id, text: string): boolean => sessionsOf(id).some((s) => saidIn(s, text) || s.calls.some((c) => messagesIn(c).some((m) => squash(m.text) === squash(text))));
  const answered = (m: Message, order: string | null) => {
    const what = `ask "${short(m.text)}"`;
    const answers = window.messages.filter((x) => x.kind === 'answer' && x.replyTo === m.id);
    for (const x of answers) known.add(x.id);
    if (m.status !== 'answered' || !answers.length) return givenUp(order) ? undefined : add('unanswered', what, nameOf(m.from), m.at, order, `asked "${nameOf(m.to)}", message ${m.id} is "${m.status}"${m.statusReason ? ` (${m.statusReason})` : ''} with ${answers.length} answers`);
    if (answers.length > 1) add('doubled', `answer to ${what}`, nameOf(m.to), answers[1]!.at, order, `${answers.length} answers: ${answers.map((x) => x.id).join(', ')}`);
    const [answer] = answers;
    if (!said(m.to, answer!.text)) add('not in the files', `answer to ${what}`, nameOf(m.to), answer!.at, order, `the map says "${short(answer!.text)}", and its files have no such words`);
    return answer!;
  };
  for (const s of sessions) {
    const id = chatOf(s);
    if (!id) continue;
    const mine = s.calls.flatMap((c) => messagesIn(c).map((m) => ({ ...m, call: c })));
    for (const [i, { to, text, call }] of mine.entries()) {
      if (mine.findIndex((m) => squash(m.text) === squash(text) && m.to === to) !== i) continue; // counted with the first
      const calls = mine.filter((m) => squash(m.text) === squash(text) && m.to === to).length;
      const kept = window.messages.filter((m) => m.from === id && ['ask', 'answer', 'tell'].includes(m.kind) && squash(m.text) === squash(text) && nameOf(m.to) === to);
      const what = `message "${short(text)}"`;
      for (const m of kept) known.add(m.id);
      if (kept.length < calls) add('missing', what, nameOf(id), call.at, call.order, `sent ${calls} times to "${to}" with ${call.name}, the map has ${kept.length}: ${s.file}`);
      if (kept.length > calls) add('doubled', what, nameOf(id), call.at, call.order, `sent ${calls} times to "${to}" with ${call.name}, the map has ${kept.length}: ${kept.map((m) => m.id).join(', ')}`);
      for (const m of kept.slice(0, 1)) {
        const got = reached(m.to, text);
        if (!got.any) add('missing', what, nameOf(m.to), m.at, call.order, `the map says "${m.status}", and the files of "${to}" do not have it`);
        if (got.turns > calls) add('doubled', what, nameOf(m.to), m.at, call.order, `"${to}" got it ${got.turns} times`);
      }
      // The reply to a tell comes back too, as the app's message, if there was one.
      for (const m of kept.filter((x) => x.kind === 'tell')) {
        for (const x of window.messages.filter((a) => a.kind === 'answer' && a.replyTo === m.id)) {
          known.add(x.id);
          if (!said(m.to, x.text)) add('not in the files', `answer to ${what}`, nameOf(m.to), x.at, call.order, `the map says "${short(x.text)}", and its files have no such words`);
          if (!reached(id, x.text).any) add('missing', `answer "${short(x.text)}"`, nameOf(id), x.at, call.order, `"${to}" gave it, and the files of "${nameOf(id)}" do not have it`);
        }
      }
      for (const m of kept.filter((x) => x.kind === 'ask')) {
        const answer = answered(m, call.order);
        if (answer && !given(id, call, answer.text)) add('missing', `answer "${short(answer.text)}"`, nameOf(id), answer.at, call.order, `"${to}" gave it, and the files of "${nameOf(id)}" do not have it`);
      }
    }
    // A chat that a command started: its prompt is an ask of the chat that ran the command.
    const caller = callerOf(s);
    const by = caller && chatOf(caller);
    for (const p of by ? s.prompts.filter((x) => holds(caller.calls.map((c) => String(c.input.command ?? c.input.CommandLine ?? '')).join('\n'), x.text)) : []) {
      const kept = window.messages.filter((m) => m.kind === 'ask' && m.from === by && m.to === id && squash(m.text) === squash(p.text));
      for (const m of kept) known.add(m.id);
      const what = `ask by a command "${short(p.text)}"`;
      if (!kept.length) add('missing', what, nameOf(by!), p.at, p.order, `no message for it on the map: ${s.file}`);
      if (kept.length > 1) add('doubled', what, nameOf(by!), p.at, p.order, `the map has ${kept.length}: ${kept.map((m) => m.id).join(', ')}`);
      if (kept[0]) answered(kept[0], p.order);
    }
  }
  for (const m of window.messages) {
    if (!ours.has(m.from) && !ours.has(m.to)) continue;
    const order = sent.findLast((x) => x.at <= m.at)?.order.id ?? null;
    if (['ask', 'answer', 'tell'].includes(m.kind) && !known.has(m.id)) add('not in the files', `message "${short(m.text)}"`, nameOf(m.from), m.at, order, `the map has ${m.kind} ${m.id} to "${nameOf(m.to)}", and no file has it`);
    if (m.from !== 'app' && m.status === 'queued' && !givenUp(orderIn(m.text) ?? order)) add('unanswered', `message "${short(m.text)}"`, nameOf(m.to), m.at, order, `it still waits for "${nameOf(m.to)}": ${m.id}`);
  }

  /* the user's orders: got once, followed to the last word */
  for (const { order, chatId, at } of sent) {
    const what = `order ${order.id}`;
    const own = sessionsOf(chatId);
    const { turns } = reached(chatId, order.text);
    const rows = window.transcripts.get(chatId) ?? [];
    const shown = rows.filter(({ item }) => item.type === 'user_text' && holds(item.text, order.text));
    if (!turns && !givenUp(order.id)) add('missing', what, nameOf(chatId), at, order.id, `it went out, and no file of the chat has it: ${own.map((s) => s.file).join(', ') || 'it has none'}`);
    if (turns > 1) add('doubled', what, nameOf(chatId), at, order.id, `the chat got it ${turns} times: ${own.map((s) => s.file).join(', ')}`);
    if (turns && shown.length !== 1) add(shown.length ? 'doubled' : 'missing', what, nameOf(chatId), at, order.id, `its files have it, and the window shows it ${shown.length} times`);
    if (!turns || order.cut) continue;
    const words = own.flatMap((s) => s.words).filter((w) => w.order === order.id);
    const last = words.at(-1);
    if (!last && !givenUp(order.id)) add('unanswered', what, nameOf(chatId), at, order.id, `no word after it in ${own.map((s) => s.file).join(', ')}`);
    const answer = last && rows.find(({ seq, item }) => seq > (shown[0]?.seq ?? 0) && item.type === 'assistant_text' && holds(item.text, last.text));
    if (last && !answer && !atStop(chatId, last.at)) add('missing', `answer to ${what}`, nameOf(chatId), last.at, order.id, `the file has "${short(last.text)}", and the window does not show it`);
    if (answer && !givenUp(order.id) && !rows.some(({ seq, item }) => seq > answer.seq && item.type === 'turn_end')) add('wrong state', `end of ${what}`, nameOf(chatId), last.at, order.id, 'the window shows the answer, and no end of the turn');
  }

  /* a turn that a master stopped: once, and nothing of its order goes on after the end that the window shows */
  for (const { order, chatId, at } of sent) {
    const stops = interruptsOf(window.messages, chatId).filter((m) => m.at >= at);
    const master = CHATS.find((c) => c.name === order.to)?.master;
    if (order.case !== 'stopped' || !order.cut || !stops.length) continue;
    const by = sent.find((x) => x.order.to === master)?.chatId;
    const calls = by ? sessionsOf(by).flatMap((s) => s.calls.filter((c) => appTool(c)?.tool === 'interrupt' && !c.failed)) : [];
    if (stops.length !== calls.length) add(stops.length > calls.length ? 'doubled' : 'missing', `the stop of order ${order.id}`, nameOf(chatId), stops[0]!.at, order.id, `the files of its master have ${calls.length}, the map has ${stops.length}`);
    const own = sessionsOf(chatId);
    const end = turnEndAfter(window.transcripts.get(chatId) ?? [], stops[0]!.at);
    if (!end) continue; // the run has named it
    const after = [...own.flatMap((s) => s.words), ...own.flatMap((s) => s.calls)].find((x) => x.order === order.id && Date.parse(x.at) > Date.parse(end.at) + LAST_LINES_MS);
    const done = own.flatMap((s) => s.calls).find((c) => c.order === order.id && squash(c.result ?? '') === order.says);
    if (end.item.type === 'turn_end' && end.item.cut !== 'interrupted') add('wrong state', `end of order ${order.id}`, nameOf(chatId), end.at, order.id, `its master interrupted it at ${stops[0]!.at}, and the window shows no interrupted end of it: the next end there is at ${end.at}, ${end.item.cut ? `"${end.item.cut}"` : 'of a turn that ended by itself'}`);
    if (after ?? done) add('wrong state', `end of order ${order.id}`, nameOf(chatId), (after ?? done)!.at, order.id, `the window shows the end of this turn at ${end.at}, and its file goes on with the order: ${after ? `"${short(after.text)}" at ${after.at}` : `its command came to its own end and printed "${order.says}"`}`);
  }

  /* the trail: each tool that a chat used is in its window once */
  for (const s of sessions) {
    const id = chatOf(s);
    if (!id) continue;
    const rows = (window.transcripts.get(id) ?? []).flatMap(({ item }) => (item.type === 'tool_call' && !item.subagentOf ? [item] : []));
    for (const c of s.calls) {
      // agy gives a call no id: then as many of one kind as the file has.
      const n = c.id ? rows.filter((r) => r.callId === c.id).length : rows.filter((r) => same({ name: r.name, input: (r.input ?? {}) as Call['input'] }, c)).length - s.calls.filter((x) => same(x, c)).length + 1;
      if (n !== 1 && !(n < 1 && atStop(id, c.at))) add(n < 1 ? 'missing' : 'doubled', `step ${c.name}`, nameOf(id), c.at, c.order, `the file has it once, the window ${n < 1 ? 'does not show it' : `shows ${n}`}: ${short(c.text)}`);
    }
  }
  return faults;
}

// One tool, whatever each of the two calls it.
const same = (x: Pick<Call, 'name' | 'input'>, y: Pick<Call, 'name' | 'input'>): boolean => (appTool(x)?.tool ?? x.name) === (appTool(y)?.tool ?? y.name);

// What a call sends to other chats, unless the app refused it.
function messagesIn(call: Call): { to: string; text: string }[] {
  const used = appTool(call);
  if (!used || call.failed || !['ask', 'ask_many', 'tell'].includes(used.tool)) return [];
  const all = used.tool === 'ask_many' ? ((used.input.asks ?? []) as { chat: string; message: string }[]) : [used.input];
  return all.filter((a) => !holds(call.result, `Your ask to "${a.chat}" failed`)).map((a) => ({ to: String(a.chat), text: String(a.message) }));
}
