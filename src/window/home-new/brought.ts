// What stands on the new Home, worked out from the model alone: each piece of work that he gave (a task, or a chat with those it
// started), who of it waits for him, what it does or brought, and the first line of the page. places.ts says where each stands. Pure.
import { countOf, endedWords, farWords, isSilent, NOBODY_WAITS, questionWords, suggestedWait } from '../counts';
import type { Chat, Id, IsoTime, Provider, Task, TranscriptItem, UserQuestion } from '../../shared/protocol';
import { toolArgs } from '../../shared/describe';
import { staysCutOff } from '../../shared/cuts';
import { startsNow, works } from '../../shared/map-data';
import { howItRuns } from '../../shared/request';
import { BEHIND, SILENT, canceledThere, chatSays, endedAsking, endsAsking, isNew, lineOf, nameOf, onlyReady, saidNothing, planNow, planSays, taskSays, type Says } from '../../shared/says';
import { CUT_OFF, LOW_LEFT, Model, STILL_READING, asksThere, clock, foundPlace, isWorking, limitsText, resetTime, stepText } from '../model';
import type { JobNow } from '../../shared/jobs';
import type { Verdict } from '../../shared/verdict';
import { foundFolders, fullUntil, needCards, openAt, readyTasks, verdictsOf, type FoundFolder, type Merges, type NeedCard, type ReadyTask } from '../home';
import { inOneRow } from '../markdown';
import { morning, notStarted } from '../night';
import { limitEnds, limitSays, limitWords, nextThere, triesAgain, USED_UP, usedUpNow } from '../accountWords';
import { dayOf } from '../projects/columns';
import { besideJobs, goesOn as jobGoesOn, jobsWords, standOf } from '../calm/jobs';
import { openOf } from '../calm/task/unheardLines';
import { readWith, type ReadWith } from '../requestAbout';
import type { Thing } from '../side/thing';
import { haltedAt } from '../waitsSince';
import { askedOf, called, pairOf, pairThing, saysBoth, standing, standsOf, whoBuilds, type Asked } from '../both/words';
import { endedOf, isFresh, type Ended } from './ended';
import { NEWS_FOR, noticedOf, type Away, type Noticed } from './noticed';

/* ---------- the parts ---------- */

// Something that came out, or did not.
export interface Out {
  key: string;
  is: 'came' | 'failed' | 'stopped' | 'made' | 'unknown'; // unknown: while the app is not connected. stopped: on purpose, no failure. made: a new chat that has said nothing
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
  merged?: true; // `at` is when its work came into the base
  asks?: true; // its last words are a question to him: that stands in HomeNow.ended, and is no result
  both?: true; // the two answers to one question are finished: he chooses one
  failed?: number; // agents of one chat that failed: so many stand in this line
}

interface AnyWaiting {
  key: string; // of this request: another one of the same chat has another key
  turn: number; // first what one press lets go on, and what holds up the most (needCards)
  chat: Id; // whose request it is; '' of a suggested task
  who: string; // its name, where the piece has another one; ''
  is: 'waits' | 'failed' | 'silent'; // yellow, red, and grey: one without a sign may only be slow
  at: IsoTime | null; // when it asked, if known
  question: string; // the whole of it
  choices: UserQuestion[]; // of a question that is answered elsewhere: only to be read
  about: ReadWith | null; // where the command would run, and what the app knows that it does
  where: string; // "your terminal" when it can be answered only there; ''
  job?: string; // the job whose agent wants this, by its name
}

export type Asking = AnyWaiting & { card: NeedCard; offer: null; both: Asked | null }; // a chat. both: whether both answers of its question can be built
export type Waiting = Asking | (AnyWaiting & { card: null; offer: Offer }); // or a suggested task

// What it asks where only one line stands for it: the command alone would hide that it leaves the sandbox or goes on in the background.
export const inOneLine = ({ card, question }: Waiting): string => (card?.pending && howItRuns(card.pending.tool, card.pending.input) ? `${card.word}: ${question}` : question);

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
  is: 'waits' | 'works' | 'limit' | 'silent' | 'rests'; // limit, silent: nobody in it is at work as far as the app knows, and one is at its limit, or gave no sign for long
  failed: boolean; // its chat ended with an error, also once he has seen it: red, as on the map and in All projects
  name: string;
  project: { id: Id; name: string };
  vendor: Provider | null; // of the one that leads, or that is at its limit or silent
  account: string;
  far: Far;
  chatId: Id; // that is opened with it: whose words these are, or its first one. '': of a suggested task
  taskId: Id | null;
  chats: Id[]; // all that belong to it, the one that leads first
  waits: Waiting[];
  says: string; // of one at work: what was said last since its order, else what it does, else when it began
  by: string; // who said or does that, where it is not the one that leads; ''
  saysAt: IsoTime | null;
  out: Out | null; // what it ended with, once it rests
  inside: Out[]; // its agents that failed, and what other chats of the task answered him
  lastAt: number;
  ready: ReadyTask | null;
  verdict: Verdict | null; // on its task once it rests, when that says more than the row: ready, or what holds it back
  found: number; // things in its task that he may not have heard and did nothing with. 0 while somebody works on it again
  way?: { chatId: Id; name: string; to: NonNullable<NeedCard['move']> }; // at its limit: another account has room for that chat
  pair?: Thing; // two tasks that build two answers to one question are one piece: the two side by side
  jobs?: JobNow[]; // of agents of its chats: they stand below it, and are no pieces
}

// How far it is, as far as the app knows. '' and null: nothing to say.
export interface Far {
  vendor: Provider | null;
  at: string; // its account, or "In your terminal"
  more: { says: string; failed?: true; checks?: true; bad?: string; is?: 'jobs' | 'agents' }[]; // checks: that they failed on GitHub. bad: the end of it that failed. is: of its jobs, or how many agents are at work beside them. The step of its plan, its pull request, its chats, its jobs, its other agents, its short questions and who helps whom
  agents: { says: string; thing: Thing } | null; // those that failed since he looked at their chat
}

export interface HomeNow {
  offline: boolean;
  title: string;
  asks: boolean; // somebody asked him, so the title is yellow. Not for one that only failed or went silent
  lines: string[]; // under it, only what he would not expect
  night: string; // that Night mode is on, and what it did: he can turn it off there
  pieces: Piece[];
  ended: Ended[]; // whose last message to him ended with a question
  noticed: Noticed[]; // by the app, and nobody asked: in no number
  folders: FoundFolder[] | null; // he has no project yet
}

/* ---------- the pieces of work ---------- */

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// The chats of each piece, by its key: "t:…" of a task, else the id of the chat that leads. works() says who leads whom, as on the
// map, in the list and in All projects; and a task with its chats is a piece of its own, wherever its lead stands. A chat that another
// one only started for another job (Chat.startedBy) leads its own.
function groups(model: Model, waiting: ReadonlySet<Id>): Map<string, Chat[]> {
  const out = new Map<string, Chat[]>();
  for (const { id } of model.projects)
    for (const w of works(model.app, id)) {
      const at = new Map<Id, string>();
      for (const m of w.chats) {
        const c = model.chat(m.id);
        if (!c || !model.live(c)) continue;
        const task = model.task(c.taskId);
        const key = task ? `t:${task.id}` : ((m.by && at.get(m.by)) ?? c.id);
        at.set(c.id, key);
        // What a command ran for nobody that the app knows is no chat of his: it is here only while it works.
        if (key === c.id && ranForAnother(c) && !isWorking(c) && !waiting.has(c.id)) continue;
        out.set(key, [...(out.get(key) ?? []), c]);
      }
    }
  return out;
}

const atWork = (c: Chat): boolean => !isSilent(c) && (isWorking(c) || (c.state === 'starting' && !c.asksTrust));
// A command of another chat started it, in a terminal too, and he never wrote to it since: its first order was no word of his.
export const ranForAnother = (c: Chat): boolean => c.found === 'command' || (!!c.found && !!c.parentId && !c.words?.hisAt);
export const isHis = (c: Chat | undefined): boolean => c?.words?.orderBy === 'user'; // he gave its last order himself
const atLimit = (c: Chat): boolean => c.state === 'account_limit';
const standsAt = (chats: readonly Chat[]): Exclude<Piece['is'], 'waits'> =>
  // Who waits for another chat stands as that one does, where it is in the same piece.
  chats.some(atWork) ? 'works' : chats.some(atLimit) ? 'limit' : chats.some(isSilent) ? 'silent' : chats.some((c) => c.state === 'waiting_for_chat') ? 'works' : 'rests';
// "Coder used up until 21:00", "Coder: Haiku on Claude A is used up until 21:00."
export const ofWhom = (who: string, says: string, between = ' '): string => ([USED_UP, SILENT].some((x) => says.startsWith(x)) ? `${who}${between}${says[0]!.toLowerCase()}${says.slice(1)}` : `${who}: ${says}`);

// Of whom a piece at its limit speaks: one that can go on in another account, else the one that has room again first. Where only one
// model is used up it says which: another one would do, and nothing else on the page names it.
function heldOf(model: Model, chats: readonly Chat[]): { c: Chat; says: string; way?: Piece['way'] } | null {
  const all = chats.filter(atLimit).map((c) => {
    const [card] = c.found || c.openElsewhere ? [] : needCards(model, [c]);
    return { c, until: limitEnds(model, c) ?? '', way: card?.move ? { chatId: c.id, name: card.name, to: card.move } : undefined };
  });
  const [first] = all.sort((a, b) => Number(!!b.way) - Number(!!a.way) || Number(!!b.until) - Number(!!a.until) || Date.parse(a.until) - Date.parse(b.until) || 0);
  if (!first) return null;
  const { c, way } = first;
  const { says, next } = limitWords(model, c);
  return { c, says: c.limitModel ? `${says} ${next}` : limitSays(model, c), way };
}
// createdAt says little of a chat from outside: it is when the app first saw it.
const lastOf = (c: Chat): number => Math.max(...[c.lastTurnAt, c.words?.answeredAt, c.words?.userAt].map((x) => (x ? Date.parse(x) : 0))) || Date.parse(c.createdAt);

// As at the foot of the task.
export const heardOf = (n: number): string => (n ? `${n} ${n === 1 ? 'thing' : 'things'} you may not have heard` : '');
// Behind the verdict of a task: what he may not have heard, unless the words name it already.
export const besideOf = (v: Verdict | null, found: number): string => (v?.words.endsWith(heardOf(found)) ? '' : heardOf(found));
export const signOf = (v: Verdict): 'done' | 'failed' | 'open' => (v.sign === 'tick' ? 'done' : v.sign === 'cross' ? 'failed' : 'open');
export const foundIn = (t: Task | undefined): number => (t?.status === 'open' && !t.merged ? openOf(t.unheard).length : 0);

const newestOf = <T extends { at: IsoTime | null }>(list: T[]): T | undefined => list.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))[0];

// What stands in the row of one at work, the first of these that there is: the last sentence of anybody in it since his order; what
// it does now, as the map says it; when it began. Never that nothing was said.
function goesOn(model: Model, chats: readonly Chat[], lead: Chat): { text: string; at: IsoTime | null; by: string } {
  const by = (c: Chat) => (c === lead ? '' : nameOf(c));
  const said = chats.flatMap((c) => {
    if (isSilent(c) || ['crashed', 'account_limit', 'stopped'].includes(c.state)) return []; // that is said elsewhere
    const says = chatSays(c, { now: model.now });
    const asked = endedAsking(c, model.now)?.at ?? ''; // as its question to him is: only what it said after that stands here
    return says?.kind === 'said' && !says.old && says.at! > asked && !onlyReady(says.text) ? [{ text: lineOf({ ...says, before: undefined, goesOn: undefined }), at: says.at, by: by(c) }] : [];
  });
  const last = newestOf(said);
  if (last) return last;
  const works = chats.filter((c) => atWork(c) && (startsNow(c) || (stepText(c) && !/^\d+ agents? at work$/.test(stepText(c)!)))); // the third line has that number
  const c = works.includes(lead) ? lead : works.sort((x, y) => (y.step?.since ?? '').localeCompare(x.step?.since ?? ''))[0];
  if (c) return { text: startsNow(c) ? 'Starting' : stepText(c)!, at: startsNow(c) ? null : c.step!.since, by: by(c) };
  if (!chats.some(atWork) && lead.state === 'waiting_for_chat') return { text: model.label(lead), at: null, by: '' };
  return { text: `Started ${clock(lead.words?.orderAt ?? lead.createdAt, model.now)}`, at: null, by: '' };
}

// The step of the plan of the chat that leads; one that it has not touched for a while says of when it is.
function planOf(lead: Chat, now: number): string | null {
  const [says, at] = [planSays(lead), planNow(lead)?.at];
  return says && at && now - Date.parse(at) > 10 * MIN ? `${says} (plan of ${clock(at, now)})` : says;
}

const upper = (s: string) => s.replace(/^./, (x) => x.toLocaleUpperCase('en'));
// failing: the agents of each chat that failed since he looked at it (failedOf).
function farOf(model: Model, chats: readonly Chat[], its: Chat, task: Task | undefined, failing: readonly Out[], jobs: readonly JobNow[] = []): Far {
  const agents = chats.flatMap((c) => besideJobs(model, c)).filter((a) => a.state === 'working').length;
  const failed = failing.reduce((n, x) => n + x.failed!, 0);
  const open = task?.status === 'open' && !task.merged;
  const checks = open ? task.pullNews?.failed?.count : 0;
  const says = (text: string | false | 0 | undefined | null): Far['more'] => (text ? [{ says: text }] : []);
  const bad = (text: string | false | 0 | undefined): Far['more'] => (text ? [{ says: text, failed: true }] : []);
  return {
    vendor: model.account(its.accountId).provider,
    at: upper(openAt(its)) || model.accountOf(its).name,
    more: [
      ...says(planOf(chats[0]!, model.now)),
      ...bad(checks && `${count(checks, 'check')} failed`).map((x) => ({ ...x, checks: true as const })),
      ...says(open && task.pull && !task.pull.merged && `Pull request ${task.pull.number} open`),
      ...says(farWords(chats)),
      ...jobsWords(jobs),
      ...says(agents && `${count(agents, 'agent')} at work`).map((x) => (jobs.length ? { ...x, is: 'agents' as const } : x)),
      ...questionWords(chats, (c) => model.account(c.accountId).provider).flatMap((x) => [...says(x.says), ...bad(x.failed)]),
    ],
    agents: failed ? { says: `${count(failed, 'agent')} failed`, thing: failing[0]!.thing } : null,
  };
}

// The chat that a chat of his works for now: every order since his own last word to it came from another one, and that one wrote last.
function helpsOf(model: Model, c: Chat): Id | null {
  const his = c.words?.userAt ?? c.createdAt;
  const last = model.app.messages.filter((m) => m.to === c.id && (m.kind === 'ask' || m.kind === 'tell') && m.at > his && m.status !== 'failed' && m.status !== 'dropped').sort((a, b) => b.at.localeCompare(a.at))[0];
  return last && last.from !== 'user' && last.from !== 'app' && model.chat(last.from) ? last.from : null;
}
// Two pieces of which one works for the other keep a row each, and both say it.
function helping(model: Model, pieces: Piece[]): Piece[] {
  const of = new Map(pieces.flatMap((p) => p.chats.map((id) => [id, p] as const)));
  const helps = pieces.flatMap((p) => {
    const by = p.is === 'works' ? of.get(helpsOf(model, model.chat(p.chats[0])!) ?? '') : undefined;
    return by && by !== p ? [{ p, by }] : [];
  });
  if (!helps.length) return pieces;
  return pieces.map((p) => {
    const names = helps.filter((x) => x.by === p).map((x) => x.p.name);
    const his = helps.find((x) => x.p === p);
    const says = [names.length && `${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)} help` : `${names[0]} helps`}`, his && `Helps ${his.by.name}`].flatMap((x) => (x ? [{ says: x }] : []));
    return says.length ? { ...p, far: { ...p.far, more: [...p.far.more, ...says] } } : p;
  });
}

export function piecesOf(model: Model, merges: Merges = new Map(), opened: ReadonlySet<string> = new Set()): Piece[] {
  const { tasks, waits: his } = countOf(model);
  const cards = needCards(model, his);
  const cardOf = new Map(cards.map((c) => [c.id, c]));
  const ready = new Map(readyTasks(model, merges).map((r) => [r.taskId, r]));
  const verdicts = verdictsOf(model, merges);
  const around = { now: model.now, clock, account: (id: Id) => model.account(id).name, until: (iso: string) => resetTime(iso, model.now).replace(/^at /, '') };
  const all = groups(model, new Set(cardOf.keys()));
  const keyOf = new Map([...all].flatMap(([key, chats]) => chats.map((c) => [c.id, key])));
  // After who asks him, before who failed or went silent.
  const asking = cards.filter((c) => c.kind === 'permission' || c.kind === 'question').length;
  const offers = tasks.map((t, i) => offerOf(model, t, asking - 1 + (i + 1) / (tasks.length + 1), keyOf.get(t.suggestedBy ?? '') ?? null));
  const merged = mergedBy(model);
  const pieces = [...all].map(([key, chats]) => {
    const task = key.startsWith('t:') ? model.task(key.slice(2)) : undefined;
    const lead = chats.find((c) => !c.parentId) ?? chats[0]!;
    const jobs = standOf(model, chats);
    const waits = cards.filter((x) => chats.some((c) => c.id === x.id)).map((x) => ({ ...waitingOf(model, model.chat(x.id)!, x, !!task || model.chat(x.id) !== lead, jobs), turn: cards.indexOf(x) }));
    const at = standsAt(chats);
    const is = waits.length ? 'waits' : model.offline ? 'rests' : at === 'rests' && jobs.some(jobGoesOn) ? 'works' : at; // an agent of another chat can work on a job of it
    const quiet = is === 'silent' && chats.find(isSilent);
    const held = is === 'limit' ? heldOf(model, chats) : quiet ? { c: quiet, says: `${SILENT} since ${clock(quiet.quietSince!, model.now)}` } : null;
    // A task speaks through any of its chats. A chat that leads others speaks for itself: its card has its name.
    const says = held ? chatSays(held.c, around) : task && chats.length > 1 ? taskSays(chats, model.app.messages, around) : chatSays(lead, around);
    const name = task?.name ?? nameOf(lead);
    const project = { id: lead.projectId, name: model.project(lead.projectId)?.name ?? '' };
    const shown = chats.find((c) => c.id === says?.chatId) ?? lead;
    const told = chats.find((c) => c.id === says?.over?.chatId); // who only said to him that it is ready
    const its = held?.c ?? lead;
    const { provider } = model.account(its.accountId);
    const now = is === 'works' ? goesOn(model, chats, lead) : null;
    const failing = model.offline ? [] : chats.flatMap((c) => failedOf(model, c, name, project.name, opened));
    const piece: Piece = {
      key,
      is,
      failed: !waits.length && shown.state === 'crashed',
      name,
      project,
      vendor: provider,
      account: model.accountOf(its).name,
      chatId: shown.id,
      taskId: task?.id ?? null,
      chats: [lead, ...chats.filter((c) => c !== lead)].map((c) => c.id),
      waits,
      far: farOf(model, chats, its, task, failing, jobs),
      says: now ? now.text : held ? (chats.length > 1 && nameOf(held.c) !== name ? ofWhom(nameOf(held.c), held.says) : held.says) : '',
      by: now?.by ?? '',
      saysAt: now ? now.at : (says?.at ?? null),
      out: null,
      inside: [...failing],
      lastAt: Math.max(...chats.map(lastOf)),
      ready: (task && ready.get(task.id)) ?? null,
      verdict: (task && verdicts.get(task.id)) ?? null,
      found: is === 'works' ? 0 : foundIn(task),
      ...(held?.way ? { way: held.way } : {}),
      ...(jobs.length ? { jobs } : {}),
    };
    const behind = piece.is === 'rests' && chats.find((c) => c.asksTrust);
    if (behind) piece.out = outOf(behind, { key: `${key}:trust`, is: 'made', isNew: false, text: `${BEHIND}.`, name, by: '', project: project.name, at: behind.asksTrust!.since, thing: { kind: 'chat', id: behind.id }, waits: true });
    else if (piece.is === 'rests') {
      piece.out = endOf(model, told ? { ...piece, by: nameOf(shown) } : piece, shown, says, opened, told);
      const t = merged.get((told ?? shown).id);
      // What it said before the merge, such as "ready for you to merge", is not so any more, nor that a quit cut it off.
      if (t && (piece.out.is === 'came' || (piece.out.is === 'stopped' && shown.state !== 'stopped')) && !piece.out.asks && Date.parse(piece.out.at) < Date.parse(t.merged!.at)) piece.out = { ...piece.out, is: 'came', merged: true, key: `${key}:merged:${t.merged!.at}`, isNew: false, text: key === `t:${t.id}` ? `Merged into ${t.baseBranch}.` : `“${t.name}” was merged into ${t.baseBranch}.`, at: t.merged!.at };
    }
    // Others of the same piece that answered him too: what he has not read of them has a line of its own. While one works or asks him, the
    // result comes at the end, which can be days away: until then only what one answered to his own words.
    if (!behind && !model.offline && !task?.merged) {
      const others = chats.filter((c) => (piece.is === 'works' || piece.is === 'waits' ? c !== lead && isHis(c) && !cardOf.has(c.id) : c !== shown && c !== told) && standsAt([c]) === 'rests' && isNew([c], { now: model.now }));
      piece.inside.push(...others.flatMap((c) => {
        const own = chatSays(c, around);
        return own ? [endOf(model, { ...piece, key: c.id, name: nameOf(c), by: name, ready: null }, c, own, opened)] : [];
      }));
    }
    return piece;
  });
  return [...helping(model, onePair(model, pieces, opened)), ...offers];
}

// Two tasks that build two answers to one question are one piece of work, in the place of the first.
function onePair(model: Model, pieces: Piece[], opened: ReadonlySet<string>): Piece[] {
  return pieces.flatMap((p) => {
    const pair = pairOf(model, model.task(p.taskId));
    if (!pair) return [p];
    const [first, second] = pair;
    const q = pieces.find((x) => x.taskId === (p.taskId === first.id ? second.id : first.id));
    if (!q) return [p];
    if (p.taskId === second.id) return [];
    const two = [p, q];
    const name = (x: Piece) => called(x === p ? first.pair.here : second.pair.here);
    const stands = two.map((x) => {
      const t = x === p ? first : second;
      const asks = x.chats.some((id) => endsAsking(model.chat(id)!));
      return { name: name(x), is: standing(t, x.is === 'works' ? 'works' : standsOf(model.chat(whoBuilds(t))), asks) };
    });
    const works = two.filter((x) => x.is === 'works').length;
    const [newest] = [...two].sort((x, y) => (y.saysAt ?? '').localeCompare(x.saysAt ?? ''));
    const waits = two.flatMap((x) => x.waits.map((w) => ({ ...w, who: name(x) })));
    const held = two.filter((x) => x.is === 'limit' || x.is === 'silent').sort((x, y) => x.is.localeCompare(y.is));
    const is = waits.length ? 'waits' : works ? 'works' : (held[0]?.is ?? 'rests');
    const outs = two.flatMap((x) => (x.out ? [x.out] : []));
    const [last] = [...outs].sort((x, y) => y.at.localeCompare(x.at));
    const failed = !waits.length && two.some((x) => x.failed);
    const both = saysBoth(stands);
    const at = is === 'limit' || is === 'silent' ? held[0]! : null;
    // Not "still at work" of one that is silent: then only the other one speaks.
    const speaks = works === 2 ? newest! : works && held.some((x) => x.is === 'silent') ? two.find((x) => x.is === 'works')! : null;
    const jobs = two.flatMap((x) => x.jobs ?? []);
    const says = speaks ? speaks.says : at ? held.map((x) => ofWhom(name(x), x.says, ': ')).reduce((a, b) => `${a}${a.endsWith('.') ? '' : ','} ${b}`) : both;
    return [
      {
        ...p,
        ...{ pair: pairThing(first), is, failed, waits, chats: [...p.chats, ...q.chats], ready: null, verdict: null, found: works ? 0 : p.found + q.found, inside: two.flatMap((x) => x.inside), lastAt: Math.max(p.lastAt, q.lastAt) },
        ...{ says, by: speaks ? name(speaks) : '', saysAt: (at ?? speaks ?? newest!).saysAt, way: at?.way },
        ...(at ? { chatId: at.chatId, vendor: at.vendor, account: at.account } : {}),
        far: farOf(model, [...p.chats, ...q.chats].map((id) => model.chat(id)!), model.chat((at ?? p).chats[0])!, undefined, two.flatMap((x) => x.inside.filter((o) => o.failed)), jobs),
        jobs: jobs.length ? jobs : undefined,
        // Its row opens the two side by side, and is new as long as one of them is.
        out: is === 'rests' && last ? { ...last, key: `${p.key}:pair:${last.at}`, is: outs.some((x) => x.is === 'failed') ? 'failed' : outs.every((x) => x.is === 'came') ? 'came' : 'stopped', isNew: outs.some((x) => x.isNew) && !opened.has(`${p.key}:pair:${last.at}`), text: both, name: p.name, by: '', thing: pairThing(first), marks: outs.flatMap((x) => x.marks), ready: null, both: stands.every((x) => x.is === 'rests') || undefined, asks: stands.some((x) => x.is === 'ended') || undefined } : null,
      },
    ];
  });
}

// Who led a task that is merged, with the last one of each: who suggested it, and who leads its coder, or the coder itself.
function mergedBy(model: Model): Map<Id, Task> {
  const done = model.tasks.filter((t) => t.merged).sort((a, b) => a.merged!.at.localeCompare(b.merged!.at));
  return new Map(
    done.flatMap((t) => {
      const coder = model.named(t.coderChatId);
      return [t.suggestedBy, coder?.parentId ?? coder?.id].flatMap((id) => (id ? [[id, t] as const] : []));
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
    far: { vendor: null, at: '', more: [], agents: null },
    chatId: '',
    taskId: t.id,
    chats: [],
    waits: [{ key: `t:${t.id}`, turn, card: null, offer, chat: '', who: '', is: 'waits', at: t.createdAt, question: `Start the task “${t.name}”?`, choices: [], about: null, where: '' }],
    says: '',
    by: '',
    saysAt: null,
    out: null,
    inside: [],
    lastAt: Date.parse(t.createdAt),
    ready: null,
    verdict: null,
    found: 0,
  };
}

/* ---------- who waits for him ---------- */

function waitingOf(model: Model, c: Chat, card: NeedCard, inTask: boolean, jobs: readonly JobNow[]): Omit<Asking, 'turn'> {
  const says = chatSays(c, { now: model.now, clock });
  const there = asksThere(c) || ((!!c.found || c.openElsewhere) && !card.pending && !card.ask && card.kind === 'question');
  const asked = says?.kind === 'asks' ? says.text : '';
  // 137 and 143: something else on this Mac ended it.
  const plain = (x: string) => x.replace(/(?:the )?(?:CLI|process) ended with code (137|143)\b/i, 'The program was ended from outside, code $1');
  // The window has not read its lines yet. That it failed stands above it.
  const why = card.text.startsWith('Open the chat') && says?.kind === 'failed' ? (c.words?.failed?.text.replace(/^./, (x) => x.toLocaleUpperCase('en')) ?? says.text) : '';
  const choices = there ? choicesOf(model, c) : [];
  // Two requests at once: nobody says which of them is of the job.
  const job = card.pending && (c.openRequests?.length ?? 0) < 2 ? jobs.find((j) => j.is === 'asks' && j.job.agents.some((a) => a.chatId === c.id)) : undefined;
  // The question itself, and only where nobody knows it that it asks something.
  const known = choices.length && (!asked || !c.words?.asks) ? choices.map((q) => q.question).join(' ') : '';
  const question = known || (card.ask?.questions.length ? card.ask.questions.map((q) => q.question).join(' ') : card.pending || !asked ? plain(why || card.text) : asked);
  return {
    key: `${c.id}:${card.pending?.requestId ?? card.ask?.requestId ?? c.words?.asks?.id ?? (card.kind === 'crashed' ? `crashed ${c.words?.failed?.at ?? ''}` : card.kind)}`,
    card,
    offer: null,
    chat: c.id,
    who: inTask ? nameOf(c) : '',
    is: card.kind === 'crashed' ? 'failed' : card.kind === 'stuck' ? 'silent' : 'waits',
    at: card.kind === 'crashed' ? (says?.at ?? null) : card.since,
    question,
    choices,
    about: card.pending && readWith(c.cwd, card.pending),
    where: there ? foundPlace(c) : '',
    both: card.ask ? askedOf(model, c, card.ask.requestId) : null,
    ...(job && { job: job.name }),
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
  // What it said until it was stopped is no result. What another chat of it said after that is one.
  const halted = haltedAt(shown);
  const stopped = (shown.state === 'stopped' || (!!halted && halted >= (says?.over?.at ?? says?.at ?? ''))) && says?.kind !== 'failed';
  const failed = says?.kind === 'failed';
  const at = (stopped && halted) || says?.over?.at || says?.at || shown.lastTurnAt || shown.createdAt;
  const key = `${p.key}:${at}`;
  const merged = !!model.task(p.taskId)?.merged;
  const line = !says ? '' : says.old ? lineOf({ ...says, old: undefined }) : lineOf({ ...says, before: undefined, goesOn: undefined });
  return {
    key,
    is: failed ? 'failed' : stopped ? 'stopped' : saidNothing(shown) ? 'made' : 'came',
    isNew: !model.offline && !opened.has(key) && isNew([told], { now: model.now, merged }),
    text: stopped ? (staysCutOff(shown) ? `${CUT_OFF}.` : canceledThere(shown) ? 'You stopped it in its terminal.' : halted ? 'You stopped it.' : 'It was stopped.') : onlyReady(line) ? '' : line, // that it is ready is no result: its sign says that it ended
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

// The agents of a chat that failed since he last looked at it or wrote to it, in one line; not those of its jobs, which say it themselves. What the others brought is no result of
// the piece: it is in the chat's panel and on the map.
function failedOf(model: Model, c: Chat, name: string, project: string, opened: ReadonlySet<string>): Out[] {
  const seen = Math.max(...[c.lookedAt, c.words?.userAt].map((x) => (x ? Date.parse(x) : 0)), model.now - NEWS_FOR);
  const failed = besideJobs(model, c).flatMap((a) => (a.state === 'failed' && a.endedAt && Date.parse(a.endedAt) > seen ? [{ ...a, at: a.endedAt, key: a.id }] : [])).sort(newest);
  const [last] = failed;
  if (!last) return [];
  const n = failed.length;
  const key = n > 1 ? `${c.id}:failed:${last.at}` : `${c.id}:${last.id}`; // one more of them is new again
  const names = failed.slice(0, 2).map((a) => a.name).join(', ');
  return [
    outOf(c, {
      key, is: 'failed', isNew: !opened.has(key), failed: n, by: nameOf(c) === name ? name : `${nameOf(c)}, ${name}`, project, at: last.at,
      text: n > 1 ? `${n} agents failed` : (last.result ?? 'It did not finish.'),
      name: n > 2 ? `${names} and ${n - 2} more` : names,
      thing: n > 1 ? { kind: 'team', chatId: c.id, name: 'Failed', agentIds: failed.map((a) => a.id) } : { kind: 'agent', chatId: c.id, agentId: last.id },
    }),
  ];
}

const newest = (a: { at: string; key: string }, b: { at: string; key: string }) => b.at.localeCompare(a.at) || a.key.localeCompare(b.key);

export const SEEN_FOR = 7 * DAY;

/* ---------- the first line of the page ---------- */

export const whenOf = (at: string | number, now: number): string => dayOf(new Date(at).toISOString(), now, clock);

// lookedAt: when he last had the window in front. opened: what he had opened when he came to this page. visit: when that was, and
// when he was there before. away: what he put away of what the app noticed.
export function homeNow(model: Model, pieces: Piece[], lookedAt: string, opened: ReadonlySet<string> = new Set(), visit = { came: model.now, been: Date.parse(lookedAt) }, away: Away = []): HomeNow {
  const ended = endedOf(model);
  const at = countOf(model);
  const waiting = pieces.flatMap((p) => p.waits).filter((w) => at.waits.some((c) => c.id === w.chat));
  const some = at.waits.length + at.tasks.length > 0;
  return {
    offline: model.offline,
    title: model.offline ? 'Not connected' : at.reads && !some ? STILL_READING : titleOf(at.waits.length, at.tasks.length, waiting[0], ended.filter((x) => isFresh(x.at, visit)).length),
    asks: at.asks.length + at.tasks.length > 0,
    lines: model.offline ? ['What stands here is from before. What the chats do now is not known.'] : [at.reads && some ? STILL_READING : '', ...movedLines(model, lookedAt)].filter(Boolean),
    night: morning(model, lookedAt),
    // How each ended is not known then either.
    pieces: model.offline ? pieces.map((p) => ({ ...p, failed: false, out: p.out && { ...p.out, is: 'unknown' } })) : pieces,
    ended,
    noticed: noticedOf(model, opened, away),
    folders: model.ownProjects.length ? null : foundFolders(model),
  };
}

function titleOf(n: number, tasks: number, first: Waiting | undefined, ended: number): string {
  if (tasks) return n ? `${count(n, 'chat')} and ${count(tasks, 'suggested task')} need you` : suggestedWait(tasks);
  if (!n) return ended ? endedWords(ended) : NOBODY_WAITS;
  if (n > 1) return `${n} chats need you`; // also those that failed or went silent: only a question waits for him
  return first?.is === 'silent' ? '1 chat went silent' : first?.is === 'failed' ? '1 chat failed' : '1 chat waits for you';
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

// What he said in a lane: it stands there until that goes. restart, both, seen: no answer to the chat.
export type Answer = { text: string; at: number; is?: 'restart' };

// He has pressed Restart and the chat still stands there as before: it takes a moment, and when it fails App says why.
export const restarts = (w: Waiting, last: Answer | undefined, now: number): boolean => w.is === 'failed' && last?.is === 'restart' && now - last.at < 10_000;
