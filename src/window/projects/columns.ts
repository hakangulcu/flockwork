// What All projects shows, from the state of the app: a column for each project. At its top, on one line, those who work, wait
// or ask, each under the one that started it; on its ground those that rest. No look, no sizes. Pure. ProjectsPage.tsx draws it.
import { atWork, asksHim, steady, talks, teams, wordsOf, works, type MapAgent, type MapState, type Talk } from '../../shared/map-data';
import type { Chat, Id, IsoTime, Provider } from '../../shared/protocol';
import { BEHIND, chatSays, failedFor, isNew, lineOf, nameIn, nameParts, onlyReady, planSays } from '../../shared/says';
import { limitWords } from '../accountWords';
import { buildsOf, pairOfWho } from '../both/words';
import { lasted } from '../calm/parts';
import { countOf, needsHim } from '../counts';
import { listWords } from '../listWords';
import { clock, foundPlace, inputText, stepText, wantsTo, type Model, type Shape } from '../model';
import { haltedAt, waitsSince } from '../waitsSince';
import { upTo, type Dot } from './wing';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const FRESH = 3 * 60_000; // a talk is bright for so long, as on the map
const NEWS = 10 * 60_000; // for so long the line between two stands open, with their words in it
const TEAMS = 6; // of a chat, each with its own dots
const DOTS = 60; // of a team
const FEW = 8; // up to so many agents at work, their number is enough

// asks: it waits for him, as counts.ts has it. limit: its account is used up, which is no question to him. quiet: at work, but
// without a sign for long.
export type Is = 'asks' | 'failed' | 'limit' | 'works' | 'quiet' | 'waits' | 'rests';

export interface Piece {
  id: Id; // of the chat
  name: string;
  about: string; // '' or what stands behind the colon of its name, or which answer it builds
  vendor: Provider | null;
  account: string;
  place: string; // "in your terminal", of one that does not run in the app; ''
  is: Is;
  text: string; // one true sentence; '' when it has said nothing yet
  command: string; // the first line of what it wants to do; ''
  at: IsoTime | null; // when that was said
  since: IsoTime | null; // quiet: the last sign
  does: string; // quiet: what it was doing then, as far as known
  next: string; // limit: what happens once its account has room
  waitsFor: string; // '' or the name of the chat
  word: string; // '' or "Cut off": its state, where nothing else on the card says it
  agents: { working: number; dots: Dot[] };
  teams: TeamLine[];
  others: string; // '' or "31 more in 5 teams": with the teams, all that are at work
  talk: TalkRow | null; // with the one that stands before it here
  beyond: TalkRow | null; // the last one with somebody who does not
  under: TalkRow | null; // the same of the one before it, where the talk of the two would be cut in two by it
  kids: Piece[];
}
export interface TeamLine {
  key: string;
  name: string;
  says: string; // "5 at work, 19 finished"
  odd: string; // '' or who to look at, and why
  agentIds: Id[];
  dots: readonly Dot[];
}
export interface Letter {
  name: string; // who wrote it
  vendor: Provider | null;
  text: string;
  at: IsoTime;
}
export interface TalkRow {
  key: string;
  a: Id;
  b: Id;
  down: boolean; // the last words went to the one that stands lower
  who: string; // of one beyond: "to Money core, in Shop", below a pair with both names; '' between two that stand there
  text: string;
  at: IsoTime;
  count: number;
  fresh: boolean;
  by: { name: string; vendor: Provider | null } | null; // who wrote last, between two that stand there
  open: boolean; // just now
  before: Letter | null; // open: what the other one wrote last
}
export interface Rest {
  id: Id;
  name: string;
  about: string; // '' or which answer it builds
  vendor: Provider | null;
  text: string; // what came out, in its words, or what failed; '' when it said nothing that tells it
  failed: boolean; // the text says so: a command of it, or the chat itself
  fresh: boolean; // he has not looked at it yet
  at: IsoTime;
  ready: string; // '' or "Ready to merge"
  sign: Shape; // that of the list of chats, and of the tab when a command failed
  word: string; // '' or how it ended when it did not finish: "Stopped", "Cut off", "Failed"
}
export interface Column {
  id: Id;
  name: string;
  found: boolean;
  asks: { chatId: Id; name: string; text: string }[]; // the one that holds up most others first, then the oldest
  waits: number; // for him, as the tab of the project counts them: also what failed and he has not seen, and suggested tasks
  chats: number; // at work
  agents: number;
  failed: number;
  order: { text: string; at: IsoTime; chatId: Id } | null; // his last one to those that stand there
  pieces: Piece[];
  offers: { taskId: Id; name: string }[]; // suggested tasks
  rests: Rest[]; // the newest first
  last: { chatId: Id; name: string; text: string; at: IsoTime } | null; // what the project said last
}

interface Around {
  ready: ReadonlyMap<Id, string>; // the tasks that are ready to merge or to push, in words
  spoken: ReadonlyMap<Id, Talk[]>; // by chat
  held: ReadonlyMap<Id, number>; // how many wait for a chat
}

// was: what this said last time, while he is on the page.
export function columnsOf(model: Model, ready: ReadonlyMap<Id, string>, was: readonly Column[] = []): Column[] {
  const app: MapState = model.app;
  const spoken = new Map<Id, Talk[]>();
  for (const t of talks(app, null, model.now))
    for (const id of [t.a, t.b]) {
      const list = spoken.get(id);
      if (list) list.push(t);
      else spoken.set(id, [t]);
    }
  const held = new Map<Id, number>();
  for (const c of model.chats) if (c.waitingFor) held.set(c.waitingFor, (held.get(c.waitingFor) ?? 0) + 1);
  const old = new Map(was.map((c) => [c.id, c]));
  return model.projects.map((p) => columnOf(model, app, p, { ready, spoken, held }, old.get(p.id)));
}

function columnOf(model: Model, app: MapState, p: Model['projects'][number], { ready, spoken, held }: Around, was: Column | undefined): Column {
  const groups = steady(works(app, p.id), was?.pieces.map((x) => ({ key: x.id })));
  const stood = new Set(was && flat(was.pieces).map((x) => x.id)); // who stands there stays, also when its work ends: nothing jumps
  const pieces: Piece[] = [];
  const rests: Rest[] = [];
  const asking: { id: Id; piece: Piece }[] = [];
  const out: Column = { id: p.id, name: p.name, found: !!p.found, asks: [], ...atWorkIn(model, p.id), failed: 0, order: null, pieces, offers: [], rests, last: lastOf(model, p.id) };

  for (const w of groups) {
    const members = w.chats.flatMap((m) => {
      const c = model.chat(m.id);
      return c ? [{ m, c, is: isOf(model, c) }] : [];
    });
    // Those that count, and all who lead them.
    const by = new Map(w.chats.map((m) => [m.id, m.by]));
    const here = new Set<Id>();
    for (const { c, is } of members) {
      if (is === 'rests' && !stood.has(c.id)) continue;
      for (let id: Id | null | undefined = c.id; id && by.has(id) && !here.has(id); id = by.get(id)) here.add(id);
    }
    const placed = new Map<Id, Piece>();
    for (const { m, c, is } of members) {
      if (!here.has(c.id)) {
        rests.push(restOf(model, c, ready));
        continue;
      }
      const piece = pieceOf(model, c, is);
      placed.set(c.id, piece);
      ((m.by && placed.get(m.by)?.kids) || pieces).push(piece);
      if (is === 'asks') asking.push({ id: c.id, piece });
      out.failed += Number(is === 'failed');
    }
  }
  let all = flat(pieces);
  join(model, p.id, all, spoken);
  if (!was) {
    // When he comes in, who asks stands first, then what failed. Two that talk one below the other stay together.
    const blocks: Piece[][] = [];
    for (const x of pieces) x.talk ? blocks.at(-1)!.push(x) : blocks.push([x]);
    const rank = (block: Piece[]) => ['asks', 'failed'].findIndex((is) => flat(block).some((x) => x.is === is)) >>> 0;
    const order = blocks.toSorted((a, b) => (rank(a) < rank(b) ? -1 : rank(a) > rank(b) ? 1 : 0)).flat();
    if (order.some((x, i) => x !== pieces[i])) {
      pieces.splice(0, pieces.length, ...order);
      all = flat(pieces);
      for (const x of all) x.talk = x.beyond = x.under = null;
      join(model, p.id, all, spoken);
    }
  }
  for (const { id } of all) {
    const asked = model.chat(id)?.words?.asked;
    if (asked && !asked.byChat && asked.at > (out.order?.at ?? '')) out.order = { text: asked.text, at: asked.at, chatId: id };
  }
  const first = (id: Id) => Number(!!model.chat(id)?.asksTrust); // all chats of the project wait for that answer
  asking.sort((x, y) => first(y.id) - first(x.id) || (held.get(y.id) ?? 0) - (held.get(x.id) ?? 0) || (x.piece.at ?? '').localeCompare(y.piece.at ?? '') || x.id.localeCompare(y.id));
  out.asks = asking.map(({ piece: x }) => ({ chatId: x.id, name: x.name, text: x.text }));
  out.offers = model.tasks.flatMap((t) => (t.projectId === p.id && t.status === 'suggested' ? [{ taskId: t.id, name: t.name }] : []));
  rests.sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : x.id.localeCompare(y.id)));
  return out;
}

// What a folded project must say before all else: who asks him, else who failed.
export function firstOf(c: Column): { is: 'asks' | 'failed'; chatId: Id; name: string; text: string } | null {
  if (c.asks[0]) return { is: 'asks', ...c.asks[0] };
  const x = flat(c.pieces).find((x) => x.is === 'failed');
  return x ? { is: 'failed', chatId: x.id, name: x.name, text: x.text || failedFor(null) } : null;
}

export const flat = (pieces: readonly Piece[]): Piece[] => pieces.flatMap((x) => [x, ...flat(x.kids)]);

// How he looks at a talk: 'away', nothing that he sees moves with it; 'points', his pointer is in its column.
export type Looks = 'away' | 'sees' | 'points';
// Above which chats the talk is drawn open. was: null when he comes in.
export function openTalks(was: readonly Id[] | null, talks: readonly { id: Id; open: boolean }[], looks: (id: Id) => Looks): Id[] {
  return talks
    .filter((t) => {
      const is = was ? was.includes(t.id) : t.open;
      if (is === t.open) return is;
      const how = looks(t.id);
      return how === 'away' ? t.open : is || how === 'sees'; // it opens slowly while he looks, and never closes then
    })
    .map((t) => t.id);
}

// Who talks with whom: between two that stand one below the other it is a line, with all others a sentence under the lower one.
function join(model: Model, project: Id, all: readonly Piece[], spoken: Around['spoken']): void {
  const at = new Map(all.map((x, i) => [x.id, i]));
  const both = new Map<TalkRow, string>(); // with the names of both
  all.forEach((x, i) => {
    for (const t of spoken.get(x.id) ?? []) {
      const id = t.a === x.id ? t.b : t.a;
      const place = at.get(id);
      if (place !== undefined && place > i) continue; // it stands under that one
      const row: TalkRow = { key: t.key, a: t.a, b: t.b, down: t.last?.to === x.id, who: '', text: t.last?.text ?? '', at: t.lastAt, count: t.sent + t.got, fresh: t.ageMs < FRESH, by: null, open: false, before: null };
      if (place === i - 1) {
        if (t.ageMs >= DAY) continue;
        const [last, other] = row.down ? [all[place]!, x] : [x, all[place]!];
        x.talk = { ...row, by: { name: last.name, vendor: last.vendor }, open: !!t.last && t.ageMs < NEWS && t.sent + t.got > 1 }; // one letter alone is no talk
        if (row.count > 1) x.talk.before = letterOf(model, other, last.id, t.lastAt);
        continue;
      }
      const other = model.named(id);
      if (!other || t.ageMs >= HOUR || (x.beyond && x.beyond.at >= t.lastAt)) continue;
      const where = other.projectId === project ? '' : `, in ${model.project(other.projectId)?.name ?? 'another project'}`;
      const name = `${nameOf(model, other).replace(/[.,…]+$/, '')}${where}`;
      x.beyond = { ...row, who: `${row.down ? 'from' : 'to'} ${name}` };
      both.set(x.beyond, row.down ? `${name}, to ${x.name}` : `${x.name} to ${name}`);
    }
  });
  // Nothing stands between two that talk: what the upper one has with somebody else comes below the pair.
  all.forEach((x, i) => {
    const up = all[i - 1];
    if (!x.talk || !up?.beyond) return;
    x.under = { ...up.beyond, who: both.get(up.beyond)! };
    up.beyond = null;
  });
}

// Of the one that writes the code of one of two (both/).
const buildsIn = (model: Model, c: Chat): string => {
  const pair = pairOfWho(model.task(c.taskId), c.id);
  return pair ? buildsOf(pair) : '';
};
const nameOf = (model: Model, c: Chat): string => nameIn(c, model.task(c.taskId)); // several tasks stand here, each with its own "Coder"

// The last one that it wrote to that chat, within the hour.
function letterOf(model: Model, from: Piece, to: Id, until: IsoTime): Letter | null {
  const m = model.app.messages.findLast((m) => m.from === from.id && m.to === to && m.at <= until && !['note', 'shell'].includes(m.kind) && !['dropped', 'failed'].includes(m.status));
  return m && Date.parse(until) - Date.parse(m.at) < HOUR ? { name: from.name, vendor: from.vendor, text: wordsOf(m), at: m.at } : null;
}

function atWorkIn(model: Model, project: Id): { waits: number; chats: number; agents: number } {
  const at = countOf(model, project);
  return { waits: needsHim(at), chats: at.chats, agents: at.agents };
}

function isOf(model: Model, c: Chat): Is {
  if (model.offline) return atWork(c) ? 'works' : 'rests'; // so it was; nobody is said to ask
  if (model.live(c) && (asksHim(c) || model.cutOff(c))) return 'asks'; // before its limit, as in the list and on the map
  if (c.state === 'account_limit') return 'limit';
  if (c.state === 'crashed') return model.needsYou(c) || model.now - Date.parse(c.lastTurnAt ?? c.createdAt) < DAY ? 'failed' : 'rests';
  if (c.state === 'waiting_for_chat' || c.asksTrust) return 'waits';
  return !atWork(c) ? 'rests' : c.quietSince ? 'quiet' : 'works';
}

// Of one without a sign it says that beside the sentence.
const saysOf = (model: Model, c: Chat) => chatSays(c.quietSince ? { ...c, quietSince: null } : c, { now: model.now, account: (id) => model.account(id).name });

// The app quit in the middle of its turn: what it said then is no question to him.
const wasCut = (model: Model, c: Chat): boolean => !model.offline && !asksHim(c) && model.cutOff(c);

// The engine closes a question in these words when nobody answered it here.
const NO_ANSWER = ['Skipped.', 'Closed on its screen.', 'Closed: the chat waits for no answer any more.'];
// What he answered to its last question, as long as nothing newer was said.
function answerOf(model: Model, c: Chat): { text: string; at: IsoTime } | null {
  const e = model.linesOf(c.id).findLast((e) => e.item.type === 'question_answered');
  if (e?.item.type !== 'question_answered' || NO_ANSWER.includes(e.item.text)) return null;
  return [c.words?.said?.at, c.words?.orderAt].some((at) => at && at >= e.at) ? null : { text: e.item.text, at: e.at };
}

function pieceOf(model: Model, c: Chat, is: Is): Piece {
  const says = saysOf(model, c);
  const account = model.accountOf(c);
  const groups = teams(c, model.now);
  const working = model.offline ? 0 : groups.reduce((n, t) => n + t.working, 0);
  const busy = groups.filter((t) => t.working);
  const lines = working > FEW ? busy.filter((t) => !t.single).slice(0, TEAMS) : [];
  const rest = busy.filter((t) => !lines.includes(t));
  const others = lines.length ? rest.reduce((n, t) => n + t.working, 0) : 0;
  const late = new Set(groups.flatMap((t) => t.odd.map((a) => a.id)));
  const agents = new Map(groups.flatMap((t) => t.agents.map((a) => [a.id, a] as const)));
  const wants = is === 'asks' && c.state === 'needs_permission' ? model.infoOf(c).open[0] : undefined;
  const [name, about] = model.task(c.taskId) ? [nameOf(model, c), buildsIn(model, c)] : nameParts(nameOf(model, c));
  const limit = is === 'limit' ? limitWords(model, c) : null;
  const waitsFor = is === 'waits' ? model.named(c.waitingFor) : undefined;
  const told = ['asks', 'failed', 'limit'].includes(is) ? null : answerOf(model, c);
  const cut = wasCut(model, c);
  // On a new order: the step of its own plan, else what it does now, and its answer to the one before only as the last one.
  const old = says?.kind === 'said' && !!says.old && (is === 'works' || is === 'quiet') ? ((is === 'works' && (planSays(c) ?? stepText(c))) || lineOf(says, { clock: (at) => clock(at, model.now) })) : '';
  const cutAt = cut && waitsSince(c, true, model.linesOf(c.id));
  const dotOf = (id: Id): Dot => {
    const { state } = agents.get(id)!;
    return { id, is: state !== 'working' ? state : model.offline ? 'stopped' : late.has(id) ? 'late' : 'working' };
  };
  return {
    id: c.id,
    name,
    about,
    vendor: account.provider,
    account: account.name,
    place: c.found || c.openElsewhere ? `in ${foundPlace(c)}` : '',
    is,
    text: c.asksTrust && is === 'waits' ? `${BEHIND}.` : told ? `You said: ${told.text}` : limit ? limit.says : wants ? `Wants to ${wantsTo(wants.tool, wants.input)}` : cut ? 'The app quit in the middle of its turn.' : !says ? (is === 'works' ? (c.step?.text ?? '') : '') : says.kind === 'you-asked' ? `${says.byChat ? 'It was asked' : 'You asked'}: ${says.text}` : old || (says.asks ? lineOf(says) : says.text),
    command: wants ? (inputText(wants.tool, wants.input).trim().split('\n')[0] ?? '') : '',
    at: cut ? (cutAt ? new Date(cutAt).toISOString() : null) : (told?.at ?? (old ? null : (says?.at ?? null))),
    since: is === 'quiet' ? c.quietSince : null,
    does: (is === 'quiet' && stepText(c)) || '',
    next: limit?.next ?? '',
    waitsFor: waitsFor ? nameOf(model, waitsFor) : '',
    word: cut ? listWords(model, c).short : '',
    agents: {
      working,
      dots: (c.agents ?? []).map((a) => dotOf(a.id)),
    },
    teams: lines.map((t) => ({ key: t.key, name: t.name, says: countsOf(t), odd: oddOf(t.odd, model.now), agentIds: t.agents.map((a) => a.id), dots: upTo(DOTS, t.agents.map((a) => dotOf(a.id))) })),
    others: others ? `${others} more ${rest.some((t) => t.single) || rest.length < 2 ? 'at work' : `in ${rest.length} teams`}` : '',
    talk: null,
    beyond: null,
    under: null,
    kids: [],
  };
}

const countsOf = (t: { working: number; done: number; failed: number; stopped: number }) => ([[t.working, 'at work'], [t.done, 'finished'], [t.failed, 'failed'], [t.stopped, 'stopped']] as const).flatMap(([n, word]) => (n ? [`${n} ${word}`] : [])).join(', ');
function oddOf([first, ...more]: readonly MapAgent[], now: number): string {
  if (!first) return '';
  const why = first.state === 'failed' ? 'failed' : `silent for ${lasted(now - Date.parse(first.lastAt ?? first.startedAt))}`;
  return `${first.name}: ${why}${more.length ? `, and ${more.length} more` : ''}`;
}

// A chat that the app found was made here when it was first seen: that says nothing about when it rested, and neither does the close
// of its terminal, as long as the time of its answer is known.
const restedAt = (c: Chat): IsoTime => haltedAt(c) || [c.words?.said?.at, c.lastTurnAt, c.found ? null : c.createdAt].reduce<IsoTime>((a, b) => (b && b > a ? b : a), '') || c.closedAt || c.createdAt;
function restOf(model: Model, c: Chat, ready: ReadonlyMap<Id, string>): Rest {
  const says = saysOf(model, c);
  const { sign, short } = listWords(model, c);
  // As in the tab: not of one that was stopped, and what was merged is settled. Not connected, nobody knows.
  const failed = says?.kind === 'failed' && !model.offline && (sign === 'crashed' || (sign !== 'paused' && !model.task(c.taskId)?.merged));
  return {
    id: c.id,
    name: nameOf(model, c),
    about: buildsIn(model, c),
    vendor: model.accountOf(c).provider,
    text: failed ? says.text : says?.kind === 'said' && !says.goesOn && !says.old && !(c.taskId && onlyReady(says.text)) ? (says.asks ? lineOf(says) : says.text) : '', // from the middle of its work, before his last order, or only that it is ready: no result
    fresh: isNew([c], { now: model.now, merged: !!model.task(c.taskId)?.merged }),
    at: restedAt(c),
    ready: (c.isCoder && c.taskId && ready.get(c.taskId)) || '',
    failed,
    sign: failed && sign !== 'crashed' ? 'problem' : sign,
    word: ['crashed', 'paused'].includes(sign) ? short : '',
  };
}

function lastOf(model: Model, project: Id): Column['last'] {
  let last: Column['last'] = null;
  for (const c of model.chats) {
    const said = c.projectId === project ? c.words?.said : undefined;
    if (said && !said.weak && !(c.taskId && onlyReady(said.text)) && said.at > (last?.at ?? '')) last = { chatId: c.id, name: nameOf(model, c), text: said.text, at: said.at };
  }
  return last;
}

/* ---------- who needs him, for a head ---------- */

export const TONES = ['asks', 'failed', 'quiet'] as const; // in this order
export interface Note {
  id: Id; // of the chat
  tone: (typeof TONES)[number];
  says: string;
  text: string; // of a hidden project, where its question itself is said
}

export const notesOf = (c: Column, now: number): Note[] => [
  ...c.asks.map((a) => ({ id: a.chatId, tone: 'asks' as const, says: `${a.name} waits for you`, text: a.text || `${a.name} waits for you` })),
  ...TONES.slice(1).flatMap((tone) =>
    flat(c.pieces).flatMap((x) => {
      if (x.is !== tone) return [];
      const says = x.is === 'failed' ? `${x.name} failed` : `${x.name} silent for ${lasted(now - Date.parse(x.since!))}`;
      return [{ id: x.id, tone, says, text: says }];
    }),
  ),
];

// It names them. From three on who ask, how many there are of each tells more than their names; each opens the first of them.
export function headOf(notes: readonly Note[]): { said: readonly Note[]; more: number } {
  if (notes.filter((x) => x.tone === 'asks').length < 3) return { said: notes.slice(0, 3), more: Math.max(0, notes.length - 3) };
  const said = TONES.flatMap((tone) => {
    const [first, ...more] = notes.filter((x) => x.tone === tone);
    const n = more.length + 1;
    return first ? [{ ...first, says: tone === 'asks' ? `${n} chats wait for you` : tone === 'failed' ? `${n} failed` : `${n} silent` }] : [];
  });
  return { said, more: 0 };
}

/* ---------- too many for the room ---------- */

// So many of them show. What asks or failed always does, with those that lead it; of the calm ones the last go first into a number.
export function fitted(pieces: readonly Piece[], room: number): { pieces: readonly Piece[]; more: number } {
  const all = flat(pieces).length;
  let left = all;
  const trim = (list: readonly Piece[]): readonly Piece[] => {
    const out: Piece[] = [];
    for (const x of list.toReversed()) {
      const kids = left > room ? trim(x.kids) : x.kids;
      if (left > room && !kids.length && x.is !== 'asks' && x.is !== 'failed') left--;
      else out.unshift(kids === x.kids ? x : { ...x, kids: [...kids] });
    }
    return out.length === list.length && out.every((x, i) => x === list[i]) ? list : out;
  };
  return { pieces: trim(pieces), more: all - left };
}

/* ---------- in words ---------- */

// 14:05 today, else the day.
export function dayOf(at: IsoTime, now: number, clock: (at: IsoTime) => string): string {
  const [then, today] = [new Date(at), new Date(now)];
  const days = Math.round((new Date(today).setHours(0, 0, 0, 0) - new Date(then).setHours(0, 0, 0, 0)) / DAY);
  if (days <= 0) return clock(at);
  if (days === 1) return 'Yesterday';
  if (days < 7) return then.toLocaleDateString('en', { weekday: 'long' });
  return then.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(then.getFullYear() !== today.getFullYear() && { year: 'numeric' }) });
}
