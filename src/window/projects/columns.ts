// What All projects says of each project, from the state of the app: how it goes, who needs him, what is at work, what came of it and
// when. A piece of work is what it is on Home (brought.ts), so both pages count the same. No look, no sizes. Pure. ProjectsPage.tsx
// draws it.
import type { JobNow } from '../../shared/jobs';
import type { Chat, Id, IsoTime, ProjectDay, Task } from '../../shared/protocol';
import { lineOf, nameOf, onlyReady, taskSays } from '../../shared/says';
import { goesOn as jobGoesOn, jobsIn } from '../calm/jobs';
import type { WorkIs } from '../calm/work';
import { countOf, isSilent, needsHim, questionOf, ranForAnother } from '../counts';
import type { Merges } from '../home';
import { besideOf, heardOf, piecesOf, signOf, type Piece, type Waiting } from '../home-new/brought';
import { isWorking, type Model } from '../model';
import type { Thing } from '../side/thing';
import { newLooks } from '../told';
import { isReady } from '../verdict';
import { startOfDay, type Worker } from './day';

const DAY = 24 * 3_600_000;

// What came of a piece, or that it ended.
export interface Row {
  key: string; // of the piece, or of the chat that is gone
  name: string;
  is: WorkIs;
  word: string; // what its time is of, where the head of the list does not say it: "Merged"
  at: IsoTime;
  text: string;
  link: { says: string; failed?: boolean; beside?: string; thing: Thing } | null; // the verdict on its task, in place of the text. beside: what he may not have heard
  isNew: boolean;
  thing: Thing;
  chats: Id[];
  finished: boolean; // it came to its end by itself, and with no question to him
  merged: boolean;
  ready: 'merge' | 'push' | null;
  jobs?: JobNow[]; // as of a piece
}
// The question that a turn of a chat ended with, while it is open. Nothing stands still for it.
export interface Open {
  id: Id; // for close_need
  chatId: Id;
  text: string;
  at: IsoTime;
  who: string; // the chat, where the piece has another name; ''
  row: Row | null; // nothing came of the piece but this question: what its row would say. Else it has that row, or goes on, below
}
export type Lane =
  | { p: Piece; w: Waiting; q?: undefined; works: boolean } // works: another chat of the piece is at work meanwhile
  | { p: Piece; w?: undefined; q: Open; works: false };
export interface Column {
  id: Id;
  name: string;
  found: boolean;
  waits: number; // for him, as the tab of the project counts them
  chats: number; // at work
  agents: number;
  order: { text: string; at: IsoTime; chatId: Id } | null; // his last one there
  lanes: Lane[]; // who asks, whose turn ended with a question, then what failed
  works: Piece[]; // the last sign first, as the two below
  limit: Piece[];
  silent: Piece[];
  rests: Row[]; // the newest first
  started: Row[]; // chats that a command of another one started, which is on the map no more, and to which he never wrote. In no number either
  known: ProjectDay['chats']; // the last turn of each chat since yesterday, as the window itself knows it
  jobs: JobNow[]; // of all its chats, for the strip of the day also those that stand in no row. No pieces of work: they are in none of these numbers
}

// opened: the results that he opened on Home. looks: what he opened of the branches.
export function columnsOf(model: Model, merges: Merges = new Map(), opened: ReadonlySet<string> = new Set(), looks: ReadonlySet<Id> = new Set()): Column[] {
  const by = new Map<Id, Piece[]>();
  for (const p of piecesOf(model, merges, opened)) by.set(p.project.id, [...(by.get(p.project.id) ?? []), p]);
  const closed = new Map(model.history('').map((g) => [g.key, [...g.chats, ...g.started.flatMap((s) => s.chats)]]));
  const removed = new Map(model.app.removedChats.map((c) => [c.id, c]));
  const since = startOfDay(model.now, 1);
  const told = new Map(newLooks(model, looks).map((l) => [l.chatId, l]));
  const jobs = [...jobsIn(model)].map(([lead, { stand, more }]) => ({ in: model.chat(lead)?.projectId, of: [...stand, ...more] }));
  return model.projects.map((project): Column => {
    const own = by.get(project.id) ?? [];
    const placed = new Set(own.flatMap((p) => p.chats));
    // Those that no piece has, as Home leaves them out: they belong to the piece of the one that started them.
    const more = new Map<string, Id[]>();
    const alone: Chat[] = [];
    const live = model.chats.filter((c) => c.projectId === project.id);
    for (const c of new Map([...live, ...(closed.get(project.id) ?? [])].map((c) => [c.id, c])).values()) {
      if (placed.has(c.id) || !ranForAnother(c) || model.task(c.taskId)) continue;
      const path = new Set<Id>([c.id]);
      let up = c.parentId;
      while (up && !placed.has(up) && !path.has(up)) up = (path.add(up), (model.chat(up) ?? removed.get(up))?.parentId ?? null);
      const p = up && own.find((x) => x.chats.includes(up));
      if (p) more.set(p.key, [...(more.get(p.key) ?? []), c.id]);
      else alone.push(c);
    }
    const pieces = own.map((p) => (more.has(p.key) ? { ...p, chats: [...p.chats, ...more.get(p.key)!] } : p));
    const at = countOf(model, project.id);
    const is = (x: Piece['is']) => pieces.filter((p) => p.is === x).sort((a, b) => b.lastAt - a.lastAt);
    const waits = pieces.flatMap((p) => p.waits.map((w) => ({ p, w, works: p.chats.some((id) => goesOn(model, id)) }))).sort((a, b) => a.w.turn - b.w.turn);
    const only = new Set<string>(); // the pieces whose row is their question
    const open = at.ended.flatMap((c): Lane[] => {
      const p = pieces.find((x) => x.chats.includes(c.id));
      const ends = questionOf(model, c);
      if (!p || !ends) return [];
      const row = p.is === 'rests' && p.out?.asks && !only.has(p.key) ? restOf(model, p, told) : null;
      if (row) only.add(p.key);
      return [{ p, q: { id: ends.id, chatId: c.id, text: ends.text, at: ends.at, who: p.chats.length > 1 && nameOf(c) !== p.name ? nameOf(c) : '', row }, works: false }];
    });
    const lanes = [...waits.filter((l) => l.w.is === 'waits'), ...open, ...waits.filter((l) => l.w.is !== 'waits')];
    const there = new Set(pieces.flatMap((p) => p.chats));
    const rests = [
      ...is('rests').filter((p) => !only.has(p.key)).map((p) => restOf(model, p, told)),
      ...model.tasks.filter((t) => t.projectId === project.id && t.status === 'done').map((t) => doneOf(model, t)),
      ...(closed.get(project.id) ?? []).filter((c) => !there.has(c.id) && !model.task(c.taskId) && !ranForAnother(c)).map((c) => closedOf(model, c)),
    ].sort(newest);
    const known = [...live, ...model.app.removedChats.filter((c) => c.projectId === project.id)].flatMap((c) => lastTurnOf(c, since)).sort((a, b) => a.chatId.localeCompare(b.chatId));
    return { id: project.id, name: project.name, found: !!project.found, waits: needsHim(at), chats: at.chats, agents: at.agents, order: orderOf(model, project.id), lanes, works: is('works'), limit: is('limit'), silent: is('silent'), rests, started: alone.map((c) => closedOf(model, c)).sort(newest), known, jobs: jobs.flatMap((x) => (x.in === project.id ? x.of : [])) };
  });
}

const newest = (a: Row, b: Row): number => b.at.localeCompare(a.at) || a.key.localeCompare(b.key);
export const startedSays = (n: number): string => (n === 1 ? '1 chat that another chat started' : `${n} chats that other chats started`);

// What a chat keeps of itself says when its last turn began and what it did last, not what was before.
function lastTurnOf(c: Chat, since: number): ProjectDay['chats'] {
  const at = [c.words?.orderAt, c.words?.answeredAt, c.lastTurnAt].flatMap((x) => (x && Date.parse(x) >= since ? [x] : [])).sort();
  return at.length ? [{ chatId: c.id, spans: [{ from: at[0]!, to: at.at(-1)!, ...(isWorking(c) && { open: true as const }) }] }] : [];
}

const goesOn = (model: Model, id: Id): boolean => {
  const c = model.chat(id);
  return !!c && isWorking(c) && !isSilent(c);
};

function orderOf(model: Model, project: Id): Column['order'] {
  let last: Column['order'] = null;
  for (const c of model.chats) {
    const asked = c.projectId === project && !ranForAnother(c) ? c.words?.asked : undefined;
    if (asked && !asked.byChat && asked.at > (last?.at ?? '')) last = { text: asked.text, at: asked.at, chatId: c.id };
  }
  return last;
}

/* ---------- what came of it ---------- */

const SIGNS: Record<NonNullable<Piece['out']>['is'], WorkIs> = { came: 'done', failed: 'failed', stopped: 'stopped', made: 'stopped', unknown: 'unknown' };
const WORDS = { came: '', failed: 'Failed', stopped: 'Stopped', made: 'New', unknown: '' };

function restOf(model: Model, p: Piece, told: ReadonlyMap<Id, { id: Id }>): Row {
  const out = p.out!;
  const task = model.task(p.taskId);
  const merged = !!task?.merged && out.at === task.merged.at;
  const look = p.chats.map((id) => told.get(id)).find(Boolean);
  const { verdict } = p;
  const beside = besideOf(verdict, p.found);
  const link: Row['link'] = model.offline
    ? null
    : task && (verdict || beside)
      ? { says: verdict?.words ?? beside, ...(verdict?.colour === 'failed' && { failed: true }), ...(verdict && beside && { beside }), thing: { kind: 'task', id: task.id } }
      : look
        ? { says: heardOf(1), thing: { kind: 'told', chatId: p.chats.find((id) => told.get(id) === look)!, look: look.id } }
        : null;
  const text = out.by && out.text ? `${out.by}: ${out.text}` : out.text;
  const is = model.offline ? 'unknown' : out.asks ? 'ended' : out.is !== 'came' ? SIGNS[out.is] : verdict && !beside ? signOf(verdict) : link ? (verdict?.sign === 'cross' ? 'failed' : 'open') : 'done';
  return { key: p.key, name: p.name, is, word: merged ? 'Merged' : model.offline ? '' : WORDS[out.is], at: out.at, text: merged ? saidOf(model, p.chats.flatMap((id) => model.chat(id) ?? [])) : text, link, isNew: out.isNew || is === 'open', thing: p.pair ?? out.thing, chats: p.chats, finished: !model.offline && out.is === 'came' && !out.asks, merged, ready: p.ready && isReady(p.ready) ? (p.ready.push ? 'push' : 'merge') : null, ...(p.jobs && { jobs: p.jobs }) };
}

// What these chats said last, when it says more than that it is ready.
function saidOf(model: Model, chats: readonly Chat[]): string {
  const says = taskSays(chats, model.app.messages, { now: model.now });
  const text = says?.kind === 'said' ? lineOf({ ...says, old: undefined, before: undefined, goesOn: undefined }) : '';
  return onlyReady(text) ? '' : text;
}

// Its chats are stopped and its copy of the code is gone.
function doneOf(model: Model, t: Task): Row {
  const chats = model.chats.filter((c) => c.taskId === t.id);
  return { key: `t:${t.id}`, name: t.name, is: 'done', word: t.merged ? 'Merged' : '', at: t.merged?.at ?? t.log.at(-1)?.at ?? t.createdAt, text: saidOf(model, chats), link: null, isNew: false, thing: { kind: 'task', id: t.id }, chats: chats.map((c) => c.id), finished: true, merged: !!t.merged, ready: null };
}

// Of the history. When its window was closed says nothing about when it answered.
function closedOf(model: Model, c: Chat): Row {
  const text = c.words?.said?.text ?? '';
  return { key: c.id, name: nameOf(c), is: model.offline ? 'unknown' : 'done', word: '', at: c.words?.said?.at ?? c.lastTurnAt ?? c.closedAt ?? c.leftAt ?? c.createdAt, text, link: null, isNew: false, thing: { kind: 'chat', id: c.id }, chats: [c.id], finished: !!c.words?.answeredAt, merged: false, ready: null };
}

/* ---------- its days ---------- */

export interface Days {
  now: Row[];
  head: 'today' | 'yesterday'; // of `now`
  yesterday: Row[];
  before: Row[];
}
export const askedOf = (c: Column): Row[] => c.lanes.flatMap((l) => l.q?.row ?? []);
const daysAgo = (at: IsoTime, now: number): number => Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / DAY);
// Did nothing end today, the day before stands in its place. asked: what ended with a question, and stands with those that ask.
export function daysOf(rests: readonly Row[], now: number, asked: readonly Row[] = []): Days {
  const [today, yesterday, before]: [Row[], Row[], Row[]] = [[], [], []];
  for (const r of rests) (daysAgo(r.at, now) <= 0 ? today : daysAgo(r.at, now) === 1 ? yesterday : before).push(r);
  return today.length || asked.some((r) => daysAgo(r.at, now) <= 0) ? { now: today, head: 'today', yesterday, before } : { now: yesterday, head: 'yesterday', yesterday: [], before };
}

/* ---------- how it goes, in numbers ---------- */

export interface Goes {
  is: 'asks' | 'failed' | 'works' | 'quiet';
  says: string;
}
export interface HowItGoes {
  parts: Goes[];
  done: string; // "6 finished today: 2 merged"
  ready: { says: string; rows: Row[] } | null; // "2 ready to merge", behind it
  jobs: string; // "3 jobs at work": beside the pieces, and in none of their numbers
}
// Pieces of work, not chats. Of one piece several can be true: a chat of it asks, another one failed, a third is at work.
export function goesOf(c: Column, now: number): HowItGoes {
  const pieces = (is: 'waits' | 'failed') => new Set(c.lanes.filter((l) => (!l.w || l.w.is === 'waits') === (is === 'waits')).map((l) => l.p.key));
  const asks = pieces('waits');
  const failed = pieces('failed').size;
  const works = c.works.length + new Set(c.lanes.filter((l) => l.works).map((l) => l.p.key)).size;
  const part = (is: Goes['is'], n: number, word: string): Goes[] => (n ? [{ is, says: `${n} ${word}` }] : []);
  const days = daysOf(c.rests, now, askedOf(c));
  const today = days.head === 'today' ? days.now.filter((r) => r.finished) : [];
  const merged = today.filter((r) => r.merged).length;
  const rows = today.filter((r) => r.ready);
  const jobs = c.jobs.filter((j) => j.is === 'works').length;
  return {
    jobs: jobs ? `${jobs} ${jobs === 1 ? 'job' : 'jobs'} at work` : '',
    parts: [...part('asks', asks.size, asks.size === 1 ? 'asks you' : 'ask you'), ...part('failed', failed, 'failed'), ...part('works', works, 'at work'), ...part('quiet', c.limit.length, 'used up'), ...part('quiet', c.silent.length, 'silent')],
    done: today.length ? `${today.length} finished today${merged ? `: ${merged} merged` : ''}` : '',
    ready: rows.length ? { says: `${rows.length} ready to ${rows.every((r) => r.ready === 'push') ? 'push' : 'merge'}`, rows } : null,
  };
}

/* ---------- which ones are busy, and where each stands ---------- */

export const needsNow = (c: Column): boolean => c.lanes.length > 0;
// Somebody asks, failed, works or is silent there, or something came of it since yesterday.
export const isBusy = (c: Column, now: number): boolean => needsNow(c) || c.works.length + c.limit.length + c.silent.length > 0 || (!!c.rests[0] && daysAgo(c.rests[0].at, now) <= 1);

// In his order; are there more than places beside each other, those that need him come first.
export function inTurn(busy: readonly Column[], places: number): Column[] {
  return busy.length > places ? busy.toSorted((a, b) => Number(needsNow(b)) - Number(needsNow(a))) : [...busy];
}

// The ids of each place, from the left, and where the quiet ones stand. tall: how high one is, with the room around it. Each finds its place below what is
// shortest, once the first ones stand beside each other.
export function placesOf(ids: readonly Id[], places: number, tall: (id: Id) => number): { of: Id[][]; quiet: number } {
  const of: Id[][] = Array.from({ length: places }, () => []);
  const ends = of.map(() => 0);
  const shortest = () => ends.indexOf(Math.min(...ends));
  ids.forEach((id, i) => {
    const at = i < places ? i : shortest();
    of[at]!.push(id);
    ends[at]! += tall(id);
  });
  return { of, quiet: ids.length && ids.length < places ? places - 1 : shortest() };
}

export const STARTED = 'started'; // their one line in the strip
// The pieces for the strip of the day, then the jobs of their agents. A suggested task has no line: nobody has worked on it.
export function workersOf(c: Column): Worker[] {
  const now = ({ key, name, chats }: Pick<Worker, 'key' | 'name' | 'chats'>, is: Worker['is'], at: number | null = null, failed: number | null = null): Worker => {
    const its = c.jobs.filter((j) => chats.includes(j.leadId)); // while one of them goes on, its lead does
    return { key, name, chats, is: is === 'over' && its.some(jobGoesOn) ? 'works' : is, at, failed, ...(its.length && { agents: its.flatMap((j) => j.agents) }) };
  };
  const since = (l: Lane | undefined) => (l?.w?.at ? Date.parse(l.w.at) : null);
  const asked = c.lanes.filter((l) => l.w && !l.w.offer);
  const rests = [...askedOf(c), ...c.rests];
  const lanes = [...new Set(asked.map((l) => l.p.key))].map((key) => {
    const of = asked.filter((l) => l.p.key === key);
    const asks = of.find((l) => l.w?.is === 'waits');
    return now(of[0]!.p, asks ? 'asks' : of[0]!.works ? 'works' : 'over', since(asks), since(of.find((l) => l.w?.is === 'failed')));
  });
  const at = (j: JobNow, is: JobNow['is']) => (j.is === is && j.at ? Date.parse(j.at) : null);
  const jobs = c.jobs.map((j): Worker => ({ key: j.key, name: j.name, chats: [], is: j.is === 'asks' || j.is === 'works' ? j.is : 'over', at: at(j, 'asks'), failed: at(j, 'failed'), job: true, agents: j.agents }));
  const started = c.started.length ? [now({ key: STARTED, name: startedSays(c.started.length), chats: c.started.flatMap((r) => r.chats) }, 'over')] : [];
  return [...lanes, ...c.works.map((p) => now(p, 'works')), ...[...c.limit, ...c.silent].map((p) => now(p, 'over')), ...rests.map((r) => now(r, 'over', null, r.is === 'failed' ? Date.parse(r.at) : null)), ...started, ...jobs];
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
