// What the list at the left says, worked out from the model alone: the projects, in each its pieces of work in the order of Home, and
// in a piece its chats, its agents at work and its short questions to other models. ChatList.tsx draws it. Pure.
// A tip, and what a chat in a piece says, are functions: they write times, which is slow, and only the rows that are drawn need them.
import { asksHim, atWork, works } from '../../../shared/map-data';
import type { Chat, Id, IsoTime, Provider, Task } from '../../../shared/protocol';
import type { Verdict } from '../../../shared/verdict';
import { FAILED, TOGETHER, chatSays, commandFailed, endedAsking, isNew, nameOf, presentAgents } from '../../../shared/says';
import { holds } from '../../../shared/text';
import { pairOf, pairThing } from '../../both/words';
import { MODELS, isShort, isSilent, modelAtWork, needsUser, pieceAtWork, questionWords } from '../../counts';
import { openAt, verdictsOf, type Merges } from '../../home';
import { besideOf, foundIn, signOf } from '../../home-new/brought';
import { chatsAtWork, listWords as wordsOf, nowWords, taskWords, type ListWords } from '../../listWords';
import { moreFinished, type JobNow } from '../../../shared/jobs';
import { clock, type Model } from '../../model';
import { dayOf } from '../../projects/columns';
import type { Thing } from '../../side/thing';
import { agentsText } from '../../taskFold';
import { haltedAt, waitsSince } from '../../waitsSince';
import { lasted } from '../parts';
import { JOB_SIGN, behindOf, besideJobs, goesOn, inTurn, jobSays, opensJob, standOf } from '../jobs';
import type { WorkIs } from '../work';

export interface Kid {
  key: string;
  kind: 'chat' | 'job' | 'more' | 'agents' | 'asked'; // job: of agents, and no chat (shared/jobs.ts). more: opens the finished jobs that are behind it. asked: short questions to one model, all together
  name: string;
  says?: () => { end: string; tone: 'asks' | 'failed' | '' }; // of a chat: its state in one word, or the time
  job?: { is: WorkIs; says?: string; by: Provider | null; opens: Thing }; // its sign, with the word for it where that is another one here, and in whose colour
  behind?: true; // a job that shows only while the line for the rest is open
  vendor: Provider | null;
  ids: Id[]; // the chat, or the chats that were asked; of agents their own ids, of a job none
  chatId: Id; // of agents and of a job: whose they are; of short questions: who leads the piece
  title: () => string;
  lit?: boolean; // a chat that is at work
  ended?: boolean; // a chat with an open question to him at the end of a turn, also while it is at work
  hit?: true; // it is what he looks for
  gone?: true;
}

// Under which words it stands: they and the order of the heads in a project say at a glance who needs him, who works and who is idle.
export type Head = 'needs' | 'works' | 'idle' | 'still';
export const HEADS: Record<Head, string> = { needs: 'Needs you', works: 'At work', idle: 'Idle', still: 'Stands still' };
const ORDER = Object.keys(HEADS) as Head[];

export interface Piece {
  key: string; // "t:…" of a task, else the id of the chat that leads it: also what is open is kept by it
  head: Head;
  by: Provider | null; // whose colour its sign has while it is at work (pieceAtWork)
  is: WorkIs;
  says?: string; // what its ring stands for, where that is no result with something open: silent, used up, waits
  name: string;
  end: string;
  strong: boolean; // new, at work, asks him or failed
  still: boolean; // silent or used up: its sign is quiet
  title: () => string;
  opens: Thing;
  taskId: Id | null;
  tasks: Id[]; // two when they build two answers to one question
  chats: Id[]; // all of it, the one that leads first
  kids: Kid[];
  jobs: boolean; // agents go on with a job of it now: it opens by itself, once
  rank: number;
  last: number; // what its place in its group is by
  gone?: true; // it has left while he points at the list: only its place is still there
}

export interface Group {
  id: Id;
  name: string;
  busy: boolean; // somebody asks, failed, works or is silent, or something came of it since yesterday
  is: WorkIs | null; // of a project that is shut: the piece that matters most; null: nothing there calls him
  rests: { is: WorkIs; says?: string }; // then the sign of its newest piece, for the strip, where each project that is shut has one
  says?: string; // as of that piece
  by: Provider | null; // whose colour its sign has while it is at work, as in its tab (modelAtWork)
  end: string; // when something was there last
  fresh: boolean; // something new came of it
  title: () => string;
  pieces: Piece[];
  older: Piece[]; // seen, and from before yesterday
  closed: number; // chats that are only in History
}

export interface Need {
  id: Id; // of the chat
  is: WorkIs;
  name: string;
  project: string;
  word: string;
  title: () => string;
  gone?: true;
}

export interface WorkList {
  groups: Group[];
  needs: Need[]; // the chats that need him
  need: number; // how many need him now, also while he points at the list and the rows wait
  calm: boolean; // nobody of these asks: they only failed
}

const RANK = { asks: 0, offers: 0.5, failed: 1, works: 2, still: 3, new: 4, seen: 5 } as const;
const time = (at: IsoTime | null | undefined): number => (at ? Date.parse(at) : 0);
const upper = (s: string): string => s.replace(/^./, (x) => x.toLocaleUpperCase('en'));
const vendorOf = (model: Model, c: Chat): Provider | null => model.account(c.accountId).provider;
// Of one from outside createdAt is when the app saw it first.
const lastOf = (c: Chat): number => Math.max(time(c.lastTurnAt), time(c.words?.answeredAt), time(haltedAt(c))) || time(c.createdAt);
// What was worked out for one model is worked out once: it stands for one moment.
function once<K, V>(work: (model: Model, of: K) => V): (model: Model, of: K) => V {
  const known = new WeakMap<Model, Map<K, V>>();
  return (model, of) => {
    let at = known.get(model);
    if (!at) known.set(model, (at = new Map<K, V>()));
    let v = at.get(of);
    if (v === undefined) at.set(of, (v = work(model, of)));
    return v;
  };
}
const listWords = once<Chat, ListWords>(wordsOf);
const words = once<number, string>((model, at) => dayOf(new Date(at).toISOString(), model.now, (iso) => clock(iso, model.now)));
const placeOf = (model: Model, c: Chat): string => [...new Set([upper(openAt(c)), model.accountOf(c).name])].filter(Boolean).join(', ');

/* ---------- which chats belong together ---------- */

interface Together {
  key: string;
  tasks: Task[];
  chats: Chat[];
  lead?: Chat; // the first of them, also where only the chats of another account show
}

// As works() says who leads whom, and each task with its chats is a piece of its own, wherever its lead stands. A chat that only
// another chat started for another job leads its own. A task that he dismissed is none. Short questions of chats that are gone stand together.
function together(model: Model, project: Id): Together[] {
  const out = new Map<string, Together>();
  const put = (key: string, tasks: Task[], c?: Chat) => {
    const at = out.get(key);
    if (!at) out.set(key, { key, tasks, chats: c ? [c] : [], lead: c });
    else if (c) at.chats.push(c), (at.lead ??= c);
  };
  const ofTask = (t: Task) => {
    const both = pairOf(model, t) ?? [t];
    return { key: `t:${both[0].id}`, tasks: [...both] };
  };
  for (const t of model.tasks) if (t.projectId === project && t.status !== 'dismissed') put(ofTask(t).key, ofTask(t).tasks);
  for (const w of works(model.app, project)) {
    const at = new Map<Id, { key: string; tasks: Task[] }>();
    for (const m of w.chats) {
      const c = model.chat(m.id);
      if (!c) continue; // on its way out, until Undo is over
      const its = model.task(c.taskId);
      const task = its?.status === 'dismissed' ? undefined : its;
      const by = m.by ? at.get(m.by) : undefined;
      const lost = c.found === 'command' && !m.depth && !task;
      const to = task ? ofTask(task) : (by ?? { key: lost ? `asked:${project}:${vendorOf(model, c)}` : c.id, tasks: [] });
      at.set(c.id, to);
      put(to.key, to.tasks, c);
    }
  }
  return [...out.values()];
}

/* ---------- a piece ---------- */

// Nothing was said yet in a new one: a dash, as on Home. A ring has the same sign, and is of one that stands still.
const isOf = (w: Pick<ListWords, 'sign' | 'still'>): WorkIs => {
  switch (w.sign) {
    case 'new':
      return w.still ? 'open' : 'stopped';
    case 'waiting':
      return 'asks';
    case 'ended':
      return 'ended';
    case 'crashed':
      return 'failed';
    case 'working':
    case 'starting':
      return 'works';
    case 'paused':
      return 'stopped';
    case 'offline':
      return 'unknown';
    case 'done':
    case 'unread':
    case 'problem':
      return 'done';
    default:
      return 'open';
  }
};

// Its state in one word, or the time.
function endOf(model: Model, c: Chat): ReturnType<NonNullable<Kid['says']>> {
  const w = nowWords(model, c);
  const is = isOf(w);
  if (is === 'works') return { end: w.short, tone: '' };
  return { end: is === 'done' ? words(model, lastOf(c)) : w.short, tone: is === 'asks' || is === 'failed' ? is : '' };
}

const chatKid = (model: Model, c: Chat, name: string): Kid => ({
  key: `c:${c.id}`, kind: 'chat', name, says: () => endOf(model, c), lit: isOf(nowWords(model, c)) === 'works', ended: listWords(model, c).sign === 'ended', vendor: vendorOf(model, c), ids: [c.id], chatId: c.id, title: () => `${nameOf(c)}: ${[...new Set([listWords(model, c).full, nowWords(model, c).full])].join('. ')}\n${placeOf(model, c)}`,
});

const jobKid = (model: Model, j: JobNow): Kid => {
  const at = j.at ? Date.parse(j.at) : null;
  const end = at === null || j.is === 'works' ? '' : j.is === 'asks' ? lasted(Math.max(60_000, model.now - at)) : words(model, at);
  return { key: `j:${j.key}`, kind: 'job', name: j.name, says: () => ({ end, tone: j.is === 'asks' || j.is === 'failed' ? j.is : '' }), job: { is: JOB_SIGN[j.is], says: jobSays(j), by: vendorOf(model, model.chat(j.leadId)!), opens: opensJob(model, j) }, vendor: null, ids: [], chatId: j.leadId, title: () => [`${j.name}: ${j.word}`, j.does, j.pull?.text, j.branch && `On the branch ${j.branch}`].filter(Boolean).join('\n') };
};

// Of the finished ones three stand there, as on Home; one line opens the others.
function jobKids(model: Model, own: readonly Chat[]): Kid[] {
  const jobs = inTurn(standOf(model, own));
  const behind = behindOf(jobs);
  const kids = jobs.map((j): Kid => ({ ...jobKid(model, j), ...(behind.includes(j) && { behind: true as const }) }));
  if (!behind.length) return kids;
  const says = moreFinished(behind);
  const more: Kid = { key: `more:${own[0]!.id}`, kind: 'more', name: says.split(' · ')[0]!, vendor: null, ids: [], chatId: behind[0]!.leadId, title: () => says };
  return [...kids.filter((k) => !k.behind), more, ...kids.filter((k) => k.behind)];
}

// opens: what a press on the piece opens. A chat that it does not open has a row, also when it is the only one.
function kidsOf(model: Model, { tasks, chats, lead }: Together, opens: Thing): Kid[] {
  if (!lead) return [];
  const groups = questionWords(chats.filter((c) => c !== lead), (c) => vendorOf(model, c) ?? 'local');
  const grouped = new Set(groups.flatMap((g) => g.of));
  const own = chats.filter((c) => !grouped.has(c));
  const role = (c: Chat) => {
    const name = nameOf(c);
    const task = tasks.find((t) => t.id === c.taskId)?.name;
    return task && name.startsWith(`${task} · `) ? name.slice(task.length + 3) : !task && c === lead ? 'Lead' : name;
  };
  return [
    ...(own.length > 1 || !(opens.kind === 'chat' && opens.id === own[0]?.id) ? own.map((c) => chatKid(model, c, role(c))) : []),
    ...jobKids(model, own),
    ...(model.offline ? [] : own).flatMap((c): Kid[] => {
      const beside = besideJobs(model, c);
      const at = presentAgents(c).filter((a) => a.state === 'working' && beside.includes(a));
      return at.length ? [{ key: `a:${c.id}`, kind: 'agents', name: `${agentsText(at.length)} at work`, vendor: null, ids: at.map((a) => a.id), chatId: c.id, title: () => `${agentsText(at.length)} of ${nameOf(c)} at work` }] : [];
    }),
    ...groups.map(({ of, says, failed }): Kid => {
      const vendor = vendorOf(model, of[0]!);
      const name = `${says}${failed && `${says.includes(': ') ? ', ' : ': '}${failed}`}`;
      return { key: `q:${of[0]!.parentId}:${vendor}`, kind: 'asked', name, vendor, ids: of.map((c) => c.id), chatId: of[0]!.parentId!, title: () => name };
    }),
  ];
}

// Its state. While somebody in it is not done yet, neither a command that failed at the end of another one nor a failure that he has
// seen says how it stands, as on Home.
function stateOf(model: Model, chats: readonly Chat[]): ReturnType<typeof taskWords> {
  const w = taskWords(model, chats);
  if (w.sign !== 'problem' && (w.sign !== 'crashed' || w.needCount)) return w;
  const all = chats.map((c) => listWords(model, c));
  const on = all.find((x) => isOf(x) === 'works') ?? all.find((x) => x.still) ?? all.find((x) => x.sign === 'blocked');
  return on ? { ...w, sign: on.sign, short: on.short, still: on.still } : w;
}

// The place of a piece among the others, and what stands at its right.
function standsAt(model: Model, all: readonly Chat[], tasks: readonly Task[], w: ReturnType<typeof taskWords>, is: WorkIs): Pick<Piece, 'rank' | 'last' | 'end'> {
  const newest = Math.max(0, ...all.map(lastOf));
  if (is === 'asks') {
    const since = all.flatMap((c) => (asksHim(c) || model.cutOff(c) ? [waitsSince(c, !asksHim(c), model.linesOf(c.id))] : []));
    const known = since.filter((x) => x !== null);
    return { rank: RANK.asks, last: known.length ? Math.min(...known) : model.now, end: known.length && model.now - Math.min(...known) >= 60_000 ? lasted(model.now - Math.min(...known)) : w.short };
  }
  if (is === 'failed') {
    const at = Math.max(...all.filter((c) => c.state === 'crashed').map((c) => time(c.words?.failed?.at) || lastOf(c)));
    // Once he has seen it, it is like any other that he has seen, but for its red sign.
    return { rank: w.needCount ? RANK.failed : RANK.seen, last: at, end: words(model, at) };
  }
  // By the order that it works on: its words would change its place all the time. While only a job of it goes on, it keeps that place.
  if (is === 'works') {
    const at = all.filter((c) => atWork(c));
    return { rank: RANK.works, last: Math.max(...(at.length ? at : all).map((c) => time(c.words?.orderAt) || time(c.createdAt)), 0), end: w.short === 'At work' ? '' : w.short };
  }
  if (w.still) {
    const c = all.find((x) => listWords(model, x).still)!;
    return { rank: RANK.still, last: time(c.quietSince) || newest, end: listWords(model, c).full.replace(/^(Silent for|Used up(?= until)) /, '') };
  }
  if (w.sign === 'blocked') return { rank: RANK.works, last: newest, end: w.short };
  const merged = tasks.find((t) => t.merged)?.merged?.at;
  const over = tasks.filter((t) => t.status === 'done').map((t) => time(t.log.at(-1)?.at));
  const last = Math.max(newest, time(merged), ...over) || Math.max(0, ...tasks.map((t) => time(t.createdAt)));
  return { rank: RANK.seen, last, end: merged ? 'Merged' : w.sign === 'new' ? w.short : words(model, last) };
}

// A ring stands still: silent, used up, or it waits for another chat. The app does not know that it works, and it has not finished.
const headOf = (is: WorkIs, rank: number, stands: boolean): Head => (is === 'asks' || is === 'ended' || rank === RANK.failed ? 'needs' : is === 'works' ? 'works' : stands ? 'still' : 'idle');

function pieceOf(model: Model, all: Together, verdicts: ReadonlyMap<Id, Verdict>): Piece {
  const { key, tasks, chats, lead } = all;
  const [task] = tasks;
  const lost = key.startsWith('asked:');
  const name = task?.name ?? (lost && chats.length >= TOGETHER ? `${chats.length} questions to ${MODELS[vendorOf(model, lead!) ?? 'local']}` : nameOf(lead!));
  const pair = pairOf(model, task);
  const base = { key, name, taskId: task?.id ?? null, tasks: tasks.map((t) => t.id), chats: chats.map((c) => c.id) };
  if (task?.status === 'suggested' && !chats.length)
    return { ...base, head: model.offline ? 'idle' : 'needs', by: null, kids: [], jobs: false, is: model.offline ? 'unknown' : 'asks', end: 'Suggested', strong: true, still: false, title: () => `${name}: a suggested task, it waits for you to start it`, opens: { kind: 'task', id: task.id }, rank: RANK.offers, last: time(task.createdAt) };

  const done = !!task && tasks.every((t) => t.status === 'done');
  // While agents go on with a job of it, it is at work, also when it rests itself: one of another chat can do it.
  const jobs = standOf(model, chats);
  const goes = jobs.some(goesOn);
  const stands = done ? { sign: 'done' as const, short: 'Finished', still: false, needCount: 0, calm: false, failed: false } : stateOf(model, chats);
  const w = goes && !stands.still && !stands.needCount && !['works', 'asks', 'unknown'].includes(isOf(stands)) ? { ...stands, sign: 'working' as const, short: 'At work' } : stands;
  let is = isOf(w);
  const ring = is === 'open' ? w.short : undefined;
  const at = standsAt(model, chats, tasks, w, is);
  const found = tasks.reduce((n, t) => n + foundIn(t), 0);
  // As on Home, who leads speaks for work without a task.
  const failed = is === 'done' && !!lead && commandFailed(lead);
  const ended = is === 'ended' || (is === 'done' && !failed && chats.some((c) => endedAsking(c)));
  if (ended) at.end = words(model, at.last); // also of one that is merged: the question is what is open there
  // Of a task what its verdict says, as on Home and in All projects.
  const verdict = is === 'done' && !done && !pair && task ? (verdicts.get(task.id) ?? null) : null;
  if (is === 'done' || ended) is = ended ? 'ended' : verdict?.sign === 'cross' || failed ? 'failed' : found ? 'open' : verdict ? signOf(verdict) : 'done';
  // Nothing was said yet in a new chat: it is no result that he has seen.
  const fresh = at.rank === RANK.seen && (is !== 'failed' || !!verdict) && !model.offline && (ended || isNew(chats, { now: model.now, merged: !!task?.merged }) || (w.sign === 'new' && at.last >= sinceYesterday(model.now)));
  if (fresh) at.rank = RANK.new;
  const end = jobs.length && is === 'works' && !at.end ? `${jobs.length} ${jobs.length === 1 ? 'job' : 'jobs'}` : at.end;
  // In a piece without a task, the one that he has to look at; a task shows on its page who that is.
  const asked = ended ? chats.filter((c) => endedAsking(c)).sort((a, b) => endedAsking(b)!.at.localeCompare(endedAsking(a)!.at))[0] : undefined; // the newest, as everywhere
  const first = asked ?? (is === 'asks' || is === 'failed' ? chats.find((c) => isOf(listWords(model, c)) === is) : undefined) ?? lead;
  const opens: Thing = pair ? pairThing(pair[0]) : task ? { kind: 'task', id: task.id } : { kind: 'chat', id: first!.id };
  const kids = lost && chats.length >= TOGETHER ? chats.map((c) => chatKid(model, c, nameOf(c))) : kidsOf(model, all, opens);
  const still = w.still && chats.find((c) => listWords(model, c).still);
  const word = failed ? FAILED : ended ? 'Ended with a question' : verdict ? 'Finished' : still ? listWords(model, still).full : w.short;
  const tip = () => [
    `${name}: ${word}${at.end && !word.includes(at.end) && !at.end.startsWith(word) ? `, ${at.end}` : ''}`,
    failed && chatSays(lead)!.text,
    verdict?.words,
    besideOf(verdict, found),
    task?.merged && `Its work is in ${task.baseBranch}`,
    done && 'Its chats can still be read',
    chats.filter((c) => !isShort(c)).length > 1 && chatsAtWork(model, chats, 'in this piece of work'),
    lead && placeOf(model, lead),
  ];
  return { ...base, head: headOf(is, at.rank, w.still || w.sign === 'blocked'), by: is === 'works' ? pieceAtWork(model, chats) : null, is, says: ring ?? (is === 'open' && verdict ? verdict.words : undefined), end, strong: at.rank < RANK.still || at.rank === RANK.new, still: w.still, title: () => tip().filter(Boolean).join('\n'), opens, kids, jobs: goes, rank: at.rank, last: at.last };
}

/* ---------- the list ---------- */

function sinceYesterday(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - 1);
  return d.getTime();
}

const restOf = (p: Piece | undefined, offline: boolean): Group['rests'] => (p ? { is: p.is, says: p.says } : { is: offline ? 'unknown' : 'stopped', says: 'Nothing goes on there' });

// shows: which chats, where he chose one account; then only what holds one of them stands there. view: a project, or all of them.
// merges: what git said of the branches.
export function listOf(model: Model, shows?: (c: Chat) => boolean, view = 'all', merges: Merges = new Map()): WorkList {
  const verdicts = verdictsOf(model, merges);
  const yesterday = sinceYesterday(model.now);
  const closed = new Map(shows ? [] : model.history(view).map((g) => [g.key, g.chats]));
  const groups = model.projects.flatMap((p): Group[] => {
    if (view !== 'all' && p.id !== view) return [];
    const pieces = together(model, p.id).flatMap((x) => {
      const chats = shows ? x.chats.filter(shows) : x.chats;
      // The chats of a task that is done are no longer in works().
      const has = !shows || chats.length > 0 || x.tasks.some((t) => t.status === 'done' && model.chats.some((c) => c.taskId === t.id && shows(c)));
      return has ? [pieceOf(model, { ...x, chats }, verdicts)] : [];
    });
    if (shows && !pieces.length) return [];
    // Under each head: who waits longest for him stands first, as on Home; of all else the newest.
    pieces.sort((a, b) => ORDER.indexOf(a.head) - ORDER.indexOf(b.head) || a.rank - b.rank || (a.rank < RANK.failed ? a.last - b.last : b.last - a.last) || (a.key < b.key ? -1 : 1));
    const isOlder = (x: Piece) => x.head !== 'needs' && x.rank === RANK.seen && x.last < yesterday;
    const [now, older] = [pieces.filter((x) => !isOlder(x)), pieces.filter(isOlder)];
    const first = now.find((x) => x.head !== 'idle');
    const last = Math.max(0, ...pieces.map((x) => (x.rank < RANK.failed || x.rank === RANK.works ? Math.max(x.last, model.now) : x.last)));
    const busy = now.some((x) => x.head !== 'idle' || x.last >= yesterday);
    const here = new Set(pieces.flatMap((x) => x.chats)); // one that ended outside is in History already while it still stands here
    const live = [...here].flatMap((id) => model.chat(id) ?? []);
    return [{ id: p.id, name: p.name, busy, is: first?.is ?? null, says: first?.says, rests: restOf(pieces[0], model.offline), by: modelAtWork(model, live), end: last ? words(model, last) : '', fresh: now.some((x) => x.rank === RANK.new), title: () => chatsAtWork(model, live, `in ${p.name}`), pieces: now, older, closed: (closed.get(p.id) ?? []).filter((c) => !here.has(c.id)).length }];
  });
  const need = model.chats.filter((c) => model.live(c) && (view === 'all' || c.projectId === view) && (!shows || shows(c)) && needsUser(model, c));
  const needs = need.map((c): Need => {
    const w = listWords(model, c);
    return { id: c.id, is: isOf(w), name: nameOf(c), project: view === 'all' ? (model.project(c.projectId)?.name ?? '') : '', word: isOf(w) === 'ended' ? endOf(model, c).end : w.word, title: () => `${nameOf(c)}: ${w.full}\n${placeOf(model, c)}` };
  });
  return { groups, needs, need: needs.length, calm: needs.length > 0 && needs.every((n) => n.is === 'failed') };
}

// The pieces that open without him: a job of theirs goes on, and they were neither opened nor shut before.
export const opensItself = ({ groups }: WorkList, byHand: Record<string, boolean>): string[] =>
  groups.flatMap((g) => [...g.pieces, ...g.older]).flatMap((p) => (p.jobs && byHand[p.key] === undefined ? [p.key] : []));

// While he points at the list: what stood there stands where it stood, with what is so now. Who comes waits until he looks away, and
// who left keeps its place until then, so nothing moves under his pointer.
export function hold(now: WorkList, was: WorkList): WorkList {
  const keep = <T extends object>(old: readonly T[], all: readonly T[], key: (x: T) => string, over: (x: T, was: T) => T = (x) => x): T[] => {
    const at = new Map(all.map((x) => [key(x), x]));
    return old.map((x) => (at.has(key(x)) ? over(at.get(key(x))!, x) : { ...x, gone: true }));
  };
  const groups = new Map(now.groups.map((g) => [g.id, g]));
  return {
    ...now,
    groups: was.groups.flatMap((w) => {
      const g = groups.get(w.id);
      if (!g) return []; // he removed the project himself
      const all = [...g.pieces, ...g.older];
      const pieces = (l: readonly Piece[]) => keep(l, all, (p) => p.key, (p, old) => ({ ...p, head: old.head, kids: keep(old.kids, p.kids, (k) => k.key, (k, o) => ({ ...k, behind: o.behind })) }));
      return [{ ...g, busy: w.busy, pieces: pieces(w.pieces), older: pieces(w.older), closed: w.closed }];
    }),
    needs: keep(was.needs, now.needs, (n) => n.id),
  };
}

/* ---------- what he looks for ---------- */

// While Needs you is pressed: only among those.
export function needsFound(model: Model, needs: readonly Need[], typed: string): Need[] {
  const fits = holds(typed);
  return needs.filter((n) => !fits || fits(n.name) || fits(model.chat(n.id)?.name ?? ''));
}

export interface Found {
  piece: Piece;
  project: string;
  open: boolean; // a chat in it is what he looks for: it stands open
  first: Thing; // what Return opens
  kids: Kid[]; // with a row for each short question that he looks for
}

export function finds(model: Model, list: WorkList, typed: string): Found[] {
  const fits = holds(typed);
  if (!fits) return [];
  return list.groups.flatMap((g) =>
    [...g.pieces, ...g.older].flatMap((piece): Found[] => {
      const hits = piece.chats.filter((id) => {
        const c = model.chat(id);
        return !!c && (fits(c.name) || fits(nameOf(c)));
      });
      const own = fits(piece.name);
      if (!own && !hits.length) return [];
      const rows = new Set(piece.kids.flatMap((k) => (k.kind === 'chat' ? k.ids : [])));
      const kids = piece.kids.flatMap((k): Kid[] => {
        if (k.kind === 'chat') return [hits.includes(k.ids[0]!) ? { ...k, hit: true } : k];
        if (k.kind !== 'asked') return [k];
        return [k, ...k.ids.filter((id) => hits.includes(id) && !rows.has(id)).map((id): Kid => ({ ...chatKid(model, model.chat(id)!, nameOf(model.chat(id)!)), hit: true }))];
      });
      const [hit] = kids.filter((k) => k.hit);
      return [{ piece, project: g.name, open: !!hit, first: !own && hit ? { kind: 'chat', id: hit.ids[0]! } : piece.opens, kids }];
    }),
  );
}
