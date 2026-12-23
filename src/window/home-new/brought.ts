// What stands on the new Home, worked out from the model alone: each piece of work that he gave (a task, or a chat with those it
// started), who of it waits for him, what it does or brought, and what stands under his name. Home.tsx draws it. Pure.
import { atWorkWords, countOf, NOBODY_WAITS, suggestedWait } from '../counts';
import type { Chat, ChatAgent, Id, IsoTime, Provider, Task, TranscriptItem, UserQuestion } from '../../shared/protocol';
import { toolArgs } from '../../shared/describe';
import { startsNow, teams, type Team } from '../../shared/map-data';
import { BEHIND, chatSays, isNew, lineOf, nameOf, taskSays, type Says } from '../../shared/says';
import { LOW_LEFT, Model, STILL_READING, asksThere, clock, foundPlace, isWorking, limitsText, resetTime } from '../model';
import { foundFolders, fullUntil, needCards, readyTasks, type FoundFolder, type Merges, type NeedCard, type ReadyTask } from '../home';
import { inOneRow } from '../markdown';
import { letGoOn, morning, notStarted } from '../night';
import { nextThere, triesAgain, usedUpNow } from '../accountWords';
import { dayOf } from '../projects/columns';
import { readWith, type ReadWith } from '../requestAbout';
import type { Thing } from '../side/thing';
import { endedOf, type Ended } from './Ended';
import { noticedOf, type Noticed } from './noticed';

/* ---------- the parts ---------- */

// Something that came out, or did not: a line of "Came out".
export interface Out {
  key: string;
  is: 'came' | 'failed' | 'stopped' | 'made'; // stopped: on purpose, no failure. made: a new chat that has said nothing
  isNew: boolean; // until he opened it or its chat, or wrote to that
  text: string; // in the words of the one who made it
  name: string; // the work it is the result of
  by: string; // the chat it was made in, where that is another than `name`; ''
  project: string;
  at: IsoTime;
  thing: Thing;
  marks: Id[]; // the chats that he has read with it
  ready: ReadyTask | null; // its branch can be merged now
  waits?: true; // behind another chat that asks whether the project is trusted: it has not started
  asks?: true; // it ended with a question: that stands in HomeNow.ended
}

interface AnyWaiting {
  key: string; // of this request: another one of the same chat has another key
  turn: number; // first what one press lets go on, and what holds up the most (needCards)
  who: string; // the chat, where the piece has another name; ''
  is: 'waits' | 'failed' | 'silent'; // yellow, red, and grey: one without a sign may only be slow
  since: string; // what it said before it asked; ''
  at: IsoTime | null; // when it asked, if known
  question: string; // the whole of it
  choices: UserQuestion[]; // of a question that is answered elsewhere: only to be read
  about: ReadWith | null; // where the command would run, and what the app knows that it does
  where: string; // "your terminal" when it can be answered only there; ''
}

export type Asking = AnyWaiting & { card: NeedCard; offer: null }; // a chat
export type Waiting = Asking | (AnyWaiting & { card: null; offer: Offer }); // or a suggested task

// A task that a chat suggested: it stands still until he presses Start or Dismiss.
export interface Offer {
  taskId: Id;
  by: string; // "Suggested by Docs lead"
  why: string; // the reason of that chat, without the signs of Markdown
  base: string; // the branch that it starts from
  night: string; // why Night mode did not start it
  from: string | null; // the piece of that chat: it goes on once he pressed Start
}

export interface Piece {
  key: string; // "t:…" of a task, else the id of its first chat
  is: 'waits' | 'works' | 'rests';
  failed: boolean; // its chat ended with an error, also once he has seen it: red, as on the map and in All projects
  name: string;
  project: { id: Id; name: string };
  vendor: Provider | null;
  account: string;
  chatId: Id; // that is opened with it: whose words these are, or its first one. '': of a suggested task
  taskId: Id | null;
  chats: Id[]; // all that belong to it, the one that leads first
  waits: Waiting[];
  says: string;
  saysAt: IsoTime | null;
  old: boolean; // the sentence is from before what it does now
  order: { text: string; at: IsoTime; chatId: Id } | null; // his last one for it
  leads: string; // "Leads Designer, Frontend lead and 34 agents"
  out: Out | null; // what it ended with, once it rests
  inside: Out[]; // what its agents brought meanwhile
  lastAt: number;
  ready: ReadyTask | null;
}

export interface HomeNow {
  offline: boolean;
  title: string;
  asks: boolean; // somebody asked him, so the title is yellow. Not for one that only failed or went silent
  lines: string[]; // under it
  night: string; // that Night mode is on, and what it did: he can turn it off there
  pieces: Piece[];
  ended: Ended[]; // whose last message to him ended with a question
  noticed: Noticed[]; // by the app, and nobody asked: in no number
  folders: FoundFolder[] | null; // he has no project yet
}

/* ---------- the pieces of work ---------- */

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const NEWS_FOR = 3 * DAY;
const PER_CHAT = 3; // results of one chat with words, the rest in one line
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// A chat that another one started belongs to that one, until he writes to it himself. The first prompt of one that the Claude
// app started for another chat looks like his.
const spokenTo = (c: Chat): boolean => !!c.words?.userAt && (!!c.parentId || Date.parse(c.words.userAt) - Date.parse(c.createdAt) > MIN);

// alone: chats that have a place of their own on the page already, and keep it.
function groups(model: Model, waiting: ReadonlySet<Id>, alone: ReadonlySet<string>): Map<string, Chat[]> {
  const keyOf = (c: Chat, path: readonly Id[] = []): string => {
    const task = model.task(c.taskId);
    if (task) return `t:${task.id}`;
    const by = model.chat(c.parentId ?? c.startedBy?.chatId);
    if (!by || !model.live(by) || path.includes(by.id) || waiting.has(c.id) || alone.has(c.id) || spokenTo(c)) return c.id;
    return keyOf(by, [...path, c.id]);
  };
  const out = new Map<string, Chat[]>();
  for (const c of model.chats) {
    if (!model.live(c)) continue;
    const key = keyOf(c);
    // What a command ran for nobody that the app knows is no chat of his: it is here only while it works.
    if (key === c.id && c.found === 'command' && !isWorking(c) && !waiting.has(c.id)) continue;
    const of = out.get(key);
    if (!of) out.set(key, [c]);
    else if (key === c.id) of.unshift(c);
    else of.push(c);
  }
  return out;
}

const atWork = (c: Chat): boolean => isWorking(c) || (c.state === 'starting' && !c.asksTrust) || c.state === 'waiting_for_chat' || c.state === 'account_limit';
// createdAt says little of a chat from outside: it is when the app first saw it.
const lastOf = (c: Chat): number => Math.max(...[c.lastTurnAt, c.words?.answeredAt, c.words?.userAt].map((x) => (x ? Date.parse(x) : 0))) || Date.parse(c.createdAt);

export function piecesOf(model: Model, merges: Merges = new Map(), opened: ReadonlySet<string> = new Set(), alone: ReadonlySet<string> = new Set()): Piece[] {
  const cards = needCards(model);
  const cardOf = new Map(cards.map((c) => [c.id, c]));
  const ready = new Map(readyTasks(model, merges).map((r) => [r.taskId, r]));
  const around = { now: model.now, clock, account: (id: Id) => model.account(id).name, until: (iso: string) => resetTime(iso, model.now).replace(/^at /, '') };
  const all = groups(model, new Set(cardOf.keys()), alone);
  const keyOf = new Map([...all].flatMap(([key, chats]) => chats.map((c) => [c.id, key])));
  // After who asks him, before who failed or went silent.
  const { tasks } = countOf(model);
  const asking = cards.filter((c) => c.kind === 'permission' || c.kind === 'question').length;
  const offers = tasks.map((t, i) => offerOf(model, t, asking - 1 + (i + 1) / (tasks.length + 1), keyOf.get(t.suggestedBy ?? '') ?? null));
  const merged = mergedBy(model);
  const pieces = [...all].map(([key, chats]) => {
    const task = key.startsWith('t:') ? model.task(key.slice(2)) : undefined;
    const lead = chats.find((c) => !c.parentId) ?? chats[0]!;
    const waits = cards.filter((x) => chats.some((c) => c.id === x.id)).map((x) => ({ ...waitingOf(model, model.chat(x.id)!, x, !!task), turn: cards.indexOf(x) }));
    const works = !model.offline && !waits.length && chats.some(atWork);
    // A task speaks through any of its chats. A chat that leads others speaks for itself: its card has its name.
    const says = task && chats.length > 1 ? taskSays(chats, model.app.messages, around) : chatSays(lead, around);
    const name = task?.name ?? nameOf(lead);
    const project = { id: lead.projectId, name: model.project(lead.projectId)?.name ?? '' };
    const shown = chats.find((c) => c.id === says?.chatId) ?? lead;
    const told = chats.find((c) => c.id === says?.over?.chatId); // who only said to him that it is ready
    const { provider } = model.account(lead.accountId);
    const piece: Piece = {
      key,
      is: waits.length ? 'waits' : works ? 'works' : 'rests',
      failed: !waits.length && shown.state === 'crashed',
      name,
      project,
      vendor: provider,
      account: model.accountOf(lead).name,
      chatId: shown.id,
      taskId: task?.id ?? null,
      chats: [lead, ...chats.filter((c) => c !== lead)].map((c) => c.id),
      waits,
      says: says ? lineOf(says, around) : startsNow(shown) ? 'Starting' : 'It has not said anything yet.',
      saysAt: says?.at ?? null,
      old: !!says && (says.kind === 'you-asked' || !!says.old),
      order: orderOf(chats, name),
      leads: leadsOf(chats, lead),
      out: null,
      inside: model.offline ? [] : chats.flatMap((c) => insideOf(model, c, name, project.name, opened, atWork(c) || cardOf.has(c.id))),
      lastAt: Math.max(...chats.map(lastOf)),
      ready: (task && ready.get(task.id)) ?? null,
    };
    const behind = piece.is === 'rests' && chats.find((c) => c.asksTrust);
    if (behind) piece.out = outOf(behind, { key: `${key}:trust`, is: 'made', isNew: false, text: `${BEHIND}.`, name, by: '', project: project.name, at: behind.asksTrust!.since, thing: { kind: 'chat', id: behind.id }, waits: true });
    else if (piece.is === 'rests') {
      piece.out = endOf(model, told ? { ...piece, by: nameOf(shown) } : piece, shown, says, opened, told);
      const t = merged.get((told ?? shown).id);
      // What it said before the merge, such as "ready for you to merge", is not so any more.
      if (t && piece.out.is === 'came' && !piece.out.asks && Date.parse(piece.out.at) < Date.parse(t.merged!.at)) piece.out = { ...piece.out, key: `${key}:merged:${t.merged!.at}`, isNew: false, text: key === `t:${t.id}` ? `Merged into ${t.baseBranch}.` : `“${t.name}” was merged into ${t.baseBranch}.`, at: t.merged!.at };
      // Others of the same task that answered him too: what he has not read of them has a line of its own.
      const others = model.offline || task?.merged ? [] : chats.filter((c) => c !== shown && c !== told && isNew([c], { now: model.now }));
      piece.inside.push(...others.flatMap((c) => {
        const own = chatSays(c, around);
        return own ? [endOf(model, { ...piece, key: c.id, name: nameOf(c), by: name, ready: null }, c, own, opened)] : [];
      }));
    }
    return piece;
  });
  return [...pieces, ...offers];
}

// Who led a task that is merged, with the last one of each: who suggested it, and who leads its coder, or the coder itself.
function mergedBy(model: Model): Map<Id, Task> {
  const done = model.tasks.filter((t) => t.merged).sort((a, b) => a.merged!.at.localeCompare(b.merged!.at));
  return new Map(
    done.flatMap((t) => {
      const coder = model.named(t.coderChatId);
      return [t.suggestedBy, coder?.parentId ?? coder?.startedBy?.chatId ?? coder?.id].flatMap((id) => (id ? [[id, t] as const] : []));
    }),
  );
}

function offerOf(model: Model, t: Task, turn: number, from: string | null): Piece {
  const by = model.named(t.suggestedBy);
  const said = by ? `Suggested by ${nameOf(by)}` : 'Suggested task';
  const offer: Offer = { taskId: t.id, by: said, why: inOneRow(t.reason ?? '') || 'It gave no reason.', base: t.baseBranch, night: notStarted(t), from };
  return {
    key: `t:${t.id}`,
    is: 'waits',
    failed: false,
    name: t.name,
    project: { id: t.projectId, name: model.project(t.projectId)?.name ?? '' },
    vendor: by ? model.account(by.accountId).provider : null,
    account: by ? model.accountOf(by).name : '',
    chatId: '',
    taskId: t.id,
    chats: [],
    waits: [{ key: `t:${t.id}`, turn, card: null, offer, who: '', is: 'waits', since: '', at: t.createdAt, question: `Start the task “${t.name}”?`, choices: [], about: null, where: '' }],
    says: '',
    saysAt: null,
    old: false,
    order: null,
    leads: '',
    out: null,
    inside: [],
    lastAt: Date.parse(t.createdAt),
    ready: null,
  };
}

// Not when it says the same as the name above it.
function orderOf(chats: readonly Chat[], name: string): Piece['order'] {
  const bare = (x: string) => x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const [last] = chats.flatMap((c) => (c.words?.asked && !c.words.asked.byChat ? [{ text: c.words.asked.text, at: c.words.asked.at, chatId: c.id }] : [])).sort((a, b) => b.at.localeCompare(a.at));
  return last && !/^<[a-z]/i.test(last.text) && bare(last.text) !== bare(name) ? last : null; // a tag: no words of his
}

const NAMES = 32; // letters: one line of a small card, with the agents
function leadsOf(chats: readonly Chat[], lead: Chat): string {
  const n = chats.flatMap((c) => c.agents ?? []).filter((a) => a.state === 'working').length;
  const agents = n && count(n, 'agent');
  const others = chats.filter((c) => c !== lead);
  if (!others.length) return agents ? `${agents} at work` : '';
  const names = others.map(nameOf).join(', ');
  return `Leads ${[names.length > NAMES ? count(others.length, 'chat') : names, agents].filter(Boolean).join(' and ')}`;
}

/* ---------- who waits for him ---------- */

function waitingOf(model: Model, c: Chat, card: NeedCard, inTask: boolean): Omit<Asking, 'turn'> {
  const says = chatSays(c, { now: model.now, clock });
  const { said, orderAt = '' } = c.words ?? {};
  const there = asksThere(c) || ((!!c.found || c.openElsewhere) && !card.pending && !card.ask && card.kind === 'question');
  const asked = says?.kind === 'asks' ? says.text : '';
  // 137 and 143: something else on this Mac ended it.
  const plain = (x: string) => x.replace(/(?:the )?(?:CLI|process) ended with code (137|143)\b/i, 'The program was ended from outside, code $1');
  // The window has not read its lines yet. That it failed stands above it.
  const why = card.text.startsWith('Open the chat') && says?.kind === 'failed' ? (c.words?.failed?.text.replace(/^./, (x) => x.toLocaleUpperCase('en')) ?? says.text) : '';
  const question = card.ask?.questions.length ? card.ask.questions.map((q) => q.question).join(' ') : card.pending || !asked ? plain(why || card.text) : asked;
  return {
    key: `${c.id}:${card.pending?.requestId ?? card.ask?.requestId ?? c.words?.asks?.id ?? card.kind}`,
    card,
    offer: null,
    who: inTask ? nameOf(c) : '',
    is: card.kind === 'crashed' ? 'failed' : card.kind === 'stuck' ? 'silent' : 'waits',
    since: said && !said.weak && said.at >= orderAt && said.text !== question ? said.text : '',
    at: says?.at ?? (there ? (c.step?.since ?? null) : null),
    question,
    choices: there ? choicesOf(model, c) : [],
    about: card.pending && readWith(c.cwd, card.pending),
    where: there ? foundPlace(c, 'your') : '',
  };
}

// The questions that a chat outside the app shows now, with what one can choose, from the lines the window has.
function choicesOf(model: Model, c: Chat): UserQuestion[] {
  const items = model.linesOf(c.id).map((e) => e.item);
  const done = new Set(items.flatMap((x) => (x.type === 'tool_result' ? [x.callId] : [])));
  const isAsk = (x: TranscriptItem) => x.type === 'tool_call' && ['AskUserQuestion', 'ask_question'].includes(x.name) && !done.has(x.callId);
  const call = items.findLast(isAsk);
  if (call?.type !== 'tool_call') return [];
  const { questions } = toolArgs(call.input) as { questions?: unknown };
  if (!Array.isArray(questions)) return [];
  return questions.flatMap((q: Partial<UserQuestion> | null) =>
    typeof q?.question === 'string'
      ? [{ question: q.question, header: '', multiSelect: false, options: (Array.isArray(q.options) ? q.options : []).flatMap((o) => (typeof o?.label === 'string' ? [{ label: o.label, description: typeof o.description === 'string' ? o.description : '' }] : [])) }]
      : [],
  );
}

/* ---------- what came out ---------- */

const outOf = (chat: Chat, x: Omit<Out, 'marks' | 'ready'>): Out => ({ marks: [chat.id], ready: null, ...x });

// What a piece ended with: its last words, its error, or that he stopped it.
function endOf(model: Model, p: Pick<Piece, 'key' | 'name' | 'project' | 'taskId' | 'ready'> & { by?: string }, shown: Chat, says: Says | null, opened: ReadonlySet<string>, told = shown): Out {
  const stopped = shown.state === 'stopped' && says?.kind !== 'failed';
  const failed = says?.kind === 'failed';
  const at = (stopped && shown.stoppedAt) || says?.over?.at || says?.at || shown.lastTurnAt || shown.createdAt;
  const key = `${p.key}:${at}`;
  const merged = !!model.task(p.taskId)?.merged;
  return {
    key,
    is: failed ? 'failed' : stopped ? 'stopped' : says ? 'came' : 'made',
    isNew: !model.offline && !opened.has(key) && isNew([told], { now: model.now, merged }),
    text: stopped ? (shown.stoppedAt ? 'You stopped it.' : 'It was stopped.') : !says ? 'It has not said anything yet.' : says.old ? lineOf({ ...says, old: undefined }) : lineOf({ ...says, before: undefined, goesOn: undefined }),
    name: p.name,
    by: p.by ?? '',
    project: p.project.name,
    at,
    thing: { kind: 'chat', id: shown.id },
    marks: [told.id],
    ready: p.ready,
    ...(says?.asks ? { asks: true as const } : {}),
  };
}

// What the agents of a chat brought since he last looked at it or wrote to it. A team counts as one, once all of it is through.
// When the chat rests, its own words say it: then only what failed is told.
function insideOf(model: Model, c: Chat, name: string, project: string, opened: ReadonlySet<string>, goesOn: boolean): Out[] {
  if (!c.agents?.length) return [];
  const seen = Math.max(...[c.lookedAt, c.words?.userAt].map((x) => (x ? Date.parse(x) : 0)), model.now - NEWS_FOR);
  const by = nameOf(c);
  const out: Out[] = [];
  const stopped: ChatAgent[] = [];
  const add = (key: string, x: Pick<Out, 'is' | 'text' | 'name' | 'at' | 'thing'>) => out.push(outOf(c, { key, isNew: !opened.has(key), by: by === name ? name : `${by}, ${name}`, project, ...x }));
  const fresh = (a: ChatAgent) => !!a.endedAt && Date.parse(a.endedAt) > seen;
  const alone = (a: ChatAgent) => {
    const thing: Thing = { kind: 'agent', chatId: c.id, agentId: a.id };
    if (a.state === 'failed') add(`${c.id}:${a.id}`, { is: 'failed', text: a.result ?? 'It did not finish.', name: a.name, at: a.endedAt!, thing });
    // An agent that another agent called gives its result to that one.
    else if (a.state === 'done' && goesOn && !c.agents!.some((x) => x.id === a.parentId)) add(`${c.id}:${a.id}`, { is: 'came', text: a.result ?? a.name, name: a.result ? a.name : '', at: a.endedAt!, thing });
  };
  for (const t of teams(c, model.now)) {
    const agents = (t.agents as ChatAgent[]).filter(fresh);
    if (!agents.length) continue;
    stopped.push(...agents.filter((a) => a.state === 'stopped'));
    // Those of one kind only, such as all that build, each have work of their own.
    if (t.single || /^(kind:|rest$)/.test(t.key)) {
      agents.forEach(alone);
      continue;
    }
    const thing: Thing = { kind: 'team', chatId: c.id, name: t.name, agentIds: t.agents.map((a) => a.id) };
    const key = `${c.id}:${t.key}:${t.failed}:${t.working ? 'on' : 'over'}`;
    if (agents.some((a) => a.state === 'failed')) add(key, { is: 'failed', text: teamText(t), name: '', at: t.lastAt, thing });
    else if (!t.working && t.done && goesOn) add(key, { is: 'came', text: teamText(t), name: '', at: t.lastAt, thing });
  }
  const came = out.filter((x) => x.is === 'came').sort(newest);
  const failed = out.filter((x) => x.is === 'failed').sort(newest);
  const rest = came.slice(PER_CHAT);
  const more = rest.length > 1 ? [outOf(c, { key: `${c.id}:more:${rest[0]!.at}`, is: 'came', isNew: rest.some((x) => x.isNew), text: `${count(rest.length, 'more result')}: ${rest.slice(0, 3).map((x) => x.name || x.text).join(', ')}${rest.length > 3 ? ' and others' : ''}`, name: '', by, project, at: rest[0]!.at, thing: { kind: 'chat', id: c.id } })] : rest;
  const last = stopped.map((a) => a.endedAt!).sort().at(-1);
  const names = stopped.slice(0, 2).map((a) => a.name).join(', ');
  const halted = last ? [outOf(c, { key: `${c.id}:stopped:${last}`, is: 'stopped', isNew: false, text: `${count(stopped.length, 'agent')} stopped`, name: stopped.length > 2 ? `${names} and ${stopped.length - 2} more` : names, by, project, at: last, thing: stopped.length > 1 ? { kind: 'team', chatId: c.id, name: 'Stopped', agentIds: stopped.map((a) => a.id) } : { kind: 'agent', chatId: c.id, agentId: stopped[0]!.id } })] : [];
  return [...failed, ...came.slice(0, PER_CHAT), ...more, ...halted];
}

// "Fault hunt, Find: all 24 are through."
function teamText(t: Team): string {
  const n = t.agents.length;
  const parts = [t.done && (t.done === n ? `all ${n} finished` : `${t.done} of ${n} finished`), t.failed && `${t.failed} failed`, t.stopped && `${t.stopped} stopped`, t.working && `${t.working} at work`];
  return `${t.name}: ${parts.filter(Boolean).join(', ')}.`;
}

const newest = (a: { at: string; key: string }, b: { at: string; key: string }) => b.at.localeCompare(a.at) || a.key.localeCompare(b.key);

/* ---------- where each stands ---------- */

// Who has a card, in this order: who waits, as the app counts them, then who spoke last. first: the one that he chose to answer.
// Of suggested tasks only the first one: the others stand at the right.
export function inTurn(pieces: readonly Piece[], first: string | null = null): Piece[] {
  const all = pieces.filter((p) => p.is === 'waits').sort((a, b) => Number(has(b, first)) - Number(has(a, first)) || a.waits[0]!.turn - b.waits[0]!.turn);
  const offer = all.find((p) => p.waits[0]!.offer);
  const waits = all.filter((p) => !p.waits[0]!.offer || p === offer);
  return [...waits, ...pieces.filter((p) => p.is === 'works').sort((a, b) => b.lastAt - a.lastAt)];
}
const has = (p: Piece, request: string | null) => p.waits.some((w) => w.key === request);

// As many as the window has room for, never fewer than the first. Who works goes first, then who waits: these stand at the
// right then, with the whole question. heights: of their cards, in the order of inTurn.
export function fitting(turn: readonly Piece[], heights: readonly number[], gap: number, room: number): Piece[] {
  let n = turn.length;
  const sum = () => heights.slice(0, n).reduce((all, h) => all + h + gap, -gap);
  while (n > 1 && sum() > room) n--;
  return turn.slice(0, n);
}

// He started the suggested task that has a card: the chat that suggested it goes on now, and takes that place. It keeps its own
// card if it has one already.
export function started(places: { keys: string[]; main: string }, task: string, by: string | null): { keys: string[]; main: string } {
  const to = by && !places.keys.includes(by) ? [by] : [];
  const keys = places.keys.flatMap((key) => (key === task ? to : [key]));
  return { keys, main: places.main === task ? (by ?? keys[0] ?? '') : places.main };
}

// Who takes the middle: the first who waits, once the one there is done; or the one there itself, when it begins to wait. One that
// still works keeps its place, and so does one that is open. null: all stays. The done one goes to the results.
export function takesMiddle(pieces: readonly Piece[], places: { keys: string[]; main: string }, open: string | null): { p: Piece; w: Waiting; keys: string[] } | null {
  const at = pieces.find((p) => p.key === places.main);
  if (at?.is === 'works') return null;
  const p = at?.is === 'waits' ? at : inTurn(pieces)[0];
  const w = p?.is === 'waits' ? shownOf(p, open) : undefined;
  if (!p || !w || (p === at && w.key === open)) return null;
  return { p, w, keys: places.keys.filter((key) => key !== p.key || key === places.main).map((key) => (key === places.main ? p.key : key)) };
}

// The first one in the middle, the next ones below and above it in turn.
export function around<T>(list: readonly T[]): T[] {
  const out: T[] = [];
  list.forEach((x, i) => (i % 2 || !i ? out.push(x) : out.unshift(x)));
  return out;
}

const SEEN = 8; // results that he knows, from the last seven days
export const SEEN_FOR = 7 * DAY;

export interface Beside {
  also: { p: Piece; w: Waiting }[]; // who waits and has no card, or waits for more than his card shows
  out: Out[]; // failed, came, stopped, and those that he has seen
  work: Piece[]; // who works and has no card
  older: number; // pieces that are not on the page
}

// What stands at the right of the cards. A piece whose work ends while it has a card says so there.
export function besides(pieces: readonly Piece[], cards: readonly string[], open: string | null, now: number): Beside {
  const carded = new Set(cards);
  const alone = pieces.filter((p) => !carded.has(p.key));
  const also = pieces.flatMap((p) => p.waits.filter((w) => !carded.has(p.key) || w !== shownOf(p, open)).map((w) => ({ p, w }))).sort((a, b) => a.w.turn - b.w.turn);
  const ends = alone.flatMap((p) => (p.out && !p.out.asks ? [p.out] : []));
  const seen = ends.filter((x) => !x.isNew && now - Date.parse(x.at) < SEEN_FOR).sort(newest).slice(0, SEEN);
  const told = [...pieces.flatMap((p) => p.inside.filter((x) => !x.asks)), ...ends.filter((x) => x.isNew)];
  const news = (is: Out['is']) => told.filter((x) => x.is === is && x.isNew).sort(newest);
  const out = [...news('failed'), ...news('came'), ...[...told.filter((x) => x.is === 'stopped' || !x.isNew), ...seen].sort(newest)];
  const shown = new Set(out);
  return { also, out, work: alone.filter((p) => p.is === 'works').sort((a, b) => b.lastAt - a.lastAt), older: alone.filter((p) => p.is === 'rests' && !(p.out && (p.out.asks || shown.has(p.out)))).length };
}
// Of several requests in one piece, the one that he opened, else the first.
export const shownOf = (p: Piece, open: string | null): Waiting | undefined => p.waits.find((w) => w.key === open) ?? p.waits[0];

/* ---------- what stands under his name ---------- */

export const whenOf = (at: string | number, now: number): string => dayOf(new Date(at).toISOString(), now, clock);

// lookedAt: when he last had the window in front. opened: what he had opened when he came to this page.
export function homeNow(model: Model, pieces: Piece[], lookedAt: string, opened: ReadonlySet<string> = new Set()): HomeNow {
  const from = Math.min(model.now, Math.max(Date.parse(lookedAt), ...model.chats.map((c) => (c.words?.userAt ? Date.parse(c.words.userAt) : 0))));
  const news = pieces.flatMap((p) => [...p.inside, ...(p.out ? [p.out] : [])]).filter((x) => x.isNew && !x.asks);
  const ended = endedOf(model);
  const at = countOf(model);
  const waiting = pieces.flatMap((p) => p.waits).filter((w) => at.waits.some((c) => c.id === w.card?.id));
  return {
    offline: model.offline,
    title: model.offline ? 'Not connected' : at.reads && !at.waits.length && !at.tasks.length ? STILL_READING : titleOf(at.waits.length, at.tasks.length, waiting[0], ended.length),
    asks: at.asks.length + at.tasks.length > 0,
    lines: model.offline ? ['What stands here is from before. What the chats do now is not known.'] : [at.reads ? (at.waits.length || at.tasks.length ? STILL_READING : '') : [newsLine(news, from, model.now, pieces), atWorkWords(at) || (at.waits.length ? 'Nobody else is at work' : 'Nobody is at work')].filter(Boolean).join(' · '), ...lowAccounts(model).map((x) => x.says), ...movedLines(model, lookedAt)].filter(Boolean),
    night: morning(model, lookedAt),
    pieces,
    ended,
    noticed: noticedOf(model, opened),
    folders: model.ownProjects.length ? null : foundFolders(model),
  };
}

function titleOf(n: number, tasks: number, first: Waiting | undefined, ended: number): string {
  if (tasks) return n ? `${count(n, 'chat')} and ${count(tasks, 'suggested task')} need you` : suggestedWait(tasks);
  if (!n) return ended ? `${ended} ${ended === 1 ? 'chat' : 'chats'} ended with a question` : NOBODY_WAITS;
  if (n > 1) return `${n} chats need you`; // also those that failed or went silent: only a question waits for him
  return first?.is === 'silent' ? '1 chat went silent' : first?.is === 'failed' ? '1 chat failed' : '1 chat waits for you';
}

function newsLine(news: readonly Out[], from: number, now: number, pieces: readonly Piece[]): string {
  const n = news.length;
  if (!n) return pieces.some((p) => p.out || p.inside.length) ? '' : 'Nothing new'; // not over a list of results
  const failed = news.filter((x) => x.is === 'failed').length;
  const but = failed && failed < n ? `, ${failed} failed` : '';
  const day = whenOf(from, now);
  const since = day === 'Yesterday' ? `yesterday, ${clock(new Date(from).toISOString())}` : day;
  // One from before that he has not opened is new too, so the time would not be true.
  return news.every((x) => Date.parse(x.at) >= from) ? `${failed === n ? `${n} failed` : count(n, 'result')} since ${since}${but}` : failed === n ? `${n} failed` : `${count(n, 'new result')}${but}`;
}

// The accounts that are used up or nearly so. says: the sentence; short: the same on a narrow line.
export function lowAccounts(model: Model): { id: Id; vendor: Provider; says: string; short: string }[] {
  return model.accounts.flatMap((a) => {
    if (a.provider === 'local' || !model.usableAccounts.includes(a)) return [];
    const out = usedUpNow(model, a);
    if (out) {
      const held = model.chats.some((c) => c.state === 'account_limit' && c.accountId === a.id && model.live(c));
      const says = `${a.name} is ${out}.${held ? ` ${nextThere(model, !!fullUntil(model, a), undefined, triesAgain(model, a))}` : ''}`;
      return [{ id: a.id, vendor: a.provider, says, short: `${a.name}: ${out}` }];
    }
    const low = limitsText(a, model.limits(a.id), model.now).parts.filter((w) => w.left < LOW_LEFT && (!w.resetsAt || Date.parse(w.resetsAt) > model.now)).sort((x, y) => x.left - y.left)[0];
    if (!low) return [];
    const of = `its ${low.label === 'week' ? 'week' : '5 hours'}`;
    return [{ id: a.id, vendor: a.provider, short: `${a.name}: ${low.left}% of ${of} left`, says: `${a.name} has ${low.left}% left of ${of}${low.resetsAt ? `, until ${resetTime(low.resetsAt, model.now).replace(/^at /, '')}` : ''}.` }];
  });
}

// Chats that went on in another account while he was away, because theirs was used up.
function movedLines(model: Model, lookedAt: string): string[] {
  const to = new Map<string, number>();
  for (const c of model.chats) {
    if (c.moved?.why !== 'limit' || !model.live(c) || c.moved.at <= lookedAt) continue;
    const key = `went on in ${model.account(c.accountId).name}, because ${model.account(c.moved.fromAccountId).name} was used up.`;
    to.set(key, (to.get(key) ?? 0) + 1);
  }
  return [...to].map(([text, n]) => `${count(n, 'chat')} ${text}`);
}

export type Answer = { text: string; at: number; restart?: true; night?: true }; // restart: no answer, he started it again. night: nor here, Night mode let it go on
// What he answered on a card stands there until the chat says something new. While something of it waits it does not: he may
// not have answered that one, or his answer did not arrive.
export const answered = (p: Piece, last: Answer | undefined): Answer | null =>
  last && !p.waits.length && (!p.saysAt || Date.parse(p.saysAt) <= last.at) ? last : null;

// The same where a brake asked him, and Night mode went on in his place.
export function letByNight(model: Model, p: Piece): Answer | null {
  const at = letGoOn(model, p.chatId);
  return at === null ? null : answered(p, { text: '', at: Date.parse(at), night: true });
}

// He has pressed Restart and the chat still stands there as before: it takes a moment, and when it fails App says why.
export const restarts = (w: Waiting, last: Answer | undefined, now: number): boolean => w.is === 'failed' && !!last?.restart && now - last.at < 10_000;
