// What stands on the new Home, worked out from the model alone: each piece of work that he gave (a task, or a chat with those it
// started), who of it waits for him, what it does or brought, and what stands under his name. Home.tsx draws it. Pure.
import { agentWords, atWorkWords, countOf, isSilent, NOBODY_WAITS, suggestedWait } from '../counts';
import type { Chat, Id, IsoTime, Provider, Task, TranscriptItem, UserQuestion } from '../../shared/protocol';
import { toolArgs } from '../../shared/describe';
import { staysCutOff } from '../../shared/cuts';
import { startsNow } from '../../shared/map-data';
import { howItRuns } from '../../shared/request';
import { BEHIND, SILENT, canceledThere, chatSays, endedAsking, isNew, lineOf, nameOf, presentAgents, taskSays, type Says } from '../../shared/says';
import { CUT_OFF, LOW_LEFT, Model, STILL_READING, asksThere, clock, foundPlace, isWorking, limitsText, resetTime } from '../model';
import { foundFolders, fullUntil, needCards, readyTasks, type FoundFolder, type Merges, type NeedCard, type ReadyTask } from '../home';
import { inOneRow } from '../markdown';
import { letGoOn, morning, notStarted } from '../night';
import { limitEnds, limitSays, limitWords, nextThere, triesAgain, USED_UP, usedUpNow } from '../accountWords';
import { dayOf } from '../projects/columns';
import { readWith, type ReadWith } from '../requestAbout';
import type { Thing } from '../side/thing';
import { haltedAt } from '../waitsSince';
import { askedOf, buildsOf, called, pairOf, pairThing, saysBoth, standing, standsOf, whoBuilds, type Asked } from '../both/words';
import { endedOf, type Ended } from './Ended';
import { noticedOf, type Noticed } from './noticed';

/* ---------- the parts ---------- */

// Something that came out, or did not: a line of "Came out".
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
  asks?: true; // it ended with a question: that stands in HomeNow.ended
  both?: true; // the two answers to one question are finished: he chooses one
  failed?: number; // agents of one chat that failed: so many stand in this line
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
  chatId: Id; // that is opened with it: whose words these are, or its first one. '': of a suggested task
  taskId: Id | null;
  chats: Id[]; // all that belong to it, the one that leads first
  waits: Waiting[];
  says: string;
  saysAt: IsoTime | null;
  old: boolean; // the sentence is from before what it does now
  order: { text: string; at: IsoTime; chatId: Id } | null; // his last one for it
  leads: string; // "Leads Designer, Frontend lead and 34 agents"; of one that leads no other chat: the same as `agents`
  agents: string; // "6 of 14 agents finished": those of all its chats
  out: Out | null; // what it ended with, once it rests
  inside: Out[]; // its agents that failed, and what other chats of the task answered him
  lastAt: number;
  ready: ReadyTask | null;
  way?: { chatId: Id; name: string; to: NonNullable<NeedCard['move']> }; // at its limit: another account has room for that chat
  pair?: Thing; // two tasks that build two answers to one question are one piece: the two side by side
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
export const NEWS_FOR = 3 * DAY;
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

const atWork = (c: Chat): boolean => !isSilent(c) && (isWorking(c) || (c.state === 'starting' && !c.asksTrust));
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

// Without its time: that stands beside it, on a card and on a line.
const sentenceOf = (says: Says): string => `${says.old ? 'Its last answer: ' : ''}${lineOf({ ...says, old: undefined, before: undefined, goesOn: undefined })}`;

export function piecesOf(model: Model, merges: Merges = new Map(), opened: ReadonlySet<string> = new Set(), alone: ReadonlySet<string> = new Set()): Piece[] {
  const { tasks, waits: his } = countOf(model);
  const cards = needCards(model, his);
  const cardOf = new Map(cards.map((c) => [c.id, c]));
  const ready = new Map(readyTasks(model, merges).map((r) => [r.taskId, r]));
  const around = { now: model.now, clock, account: (id: Id) => model.account(id).name, until: (iso: string) => resetTime(iso, model.now).replace(/^at /, '') };
  const all = groups(model, new Set(cardOf.keys()), alone);
  const keyOf = new Map([...all].flatMap(([key, chats]) => chats.map((c) => [c.id, key])));
  // After who asks him, before who failed or went silent.
  const asking = cards.filter((c) => c.kind === 'permission' || c.kind === 'question').length;
  const offers = tasks.map((t, i) => offerOf(model, t, asking - 1 + (i + 1) / (tasks.length + 1), keyOf.get(t.suggestedBy ?? '') ?? null));
  const merged = mergedBy(model);
  const pieces = [...all].map(([key, chats]) => {
    const task = key.startsWith('t:') ? model.task(key.slice(2)) : undefined;
    const lead = chats.find((c) => !c.parentId) ?? chats[0]!;
    const waits = cards.filter((x) => chats.some((c) => c.id === x.id)).map((x) => ({ ...waitingOf(model, model.chat(x.id)!, x, !!task), turn: cards.indexOf(x) }));
    const is = waits.length ? 'waits' : model.offline ? 'rests' : standsAt(chats);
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
    const agents = model.offline ? '' : agentWords(chats.flatMap((c) => presentAgents(c)));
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
      says: held ? (chats.length > 1 && nameOf(held.c) !== name ? ofWhom(nameOf(held.c), held.says) : held.says) : says ? sentenceOf(says) : startsNow(shown) ? 'Starting' : 'It has not said anything yet.',
      saysAt: says?.at ?? null,
      old: !!says && (says.kind === 'you-asked' || !!says.old),
      order: orderOf(chats, name),
      leads: leadsOf(chats, lead) || agents,
      agents,
      out: null,
      inside: model.offline ? [] : chats.flatMap((c) => failedOf(model, c, name, project.name, opened)),
      lastAt: Math.max(...chats.map(lastOf)),
      ready: (task && ready.get(task.id)) ?? null,
      ...(held?.way ? { way: held.way } : {}),
    };
    const behind = piece.is === 'rests' && chats.find((c) => c.asksTrust);
    if (behind) piece.out = outOf(behind, { key: `${key}:trust`, is: 'made', isNew: false, text: `${BEHIND}.`, name, by: '', project: project.name, at: behind.asksTrust!.since, thing: { kind: 'chat', id: behind.id }, waits: true });
    else if (piece.is === 'rests') {
      piece.out = endOf(model, told ? { ...piece, by: nameOf(shown) } : piece, shown, says, opened, told);
      const t = merged.get((told ?? shown).id);
      // What it said before the merge, such as "ready for you to merge", is not so any more, nor that a quit cut it off.
      if (t && (piece.out.is === 'came' || (piece.out.is === 'stopped' && shown.state !== 'stopped')) && !piece.out.asks && Date.parse(piece.out.at) < Date.parse(t.merged!.at)) piece.out = { ...piece.out, is: 'came', key: `${key}:merged:${t.merged!.at}`, isNew: false, text: key === `t:${t.id}` ? `Merged into ${t.baseBranch}.` : `“${t.name}” was merged into ${t.baseBranch}.`, at: t.merged!.at };
    }
    // Others of the same task that answered him too: what he has not read of them has a line of its own. Also while one is at its limit
    // or silent, as that can last for days; while one works, the result comes at the end.
    if (!behind && ['rests', 'limit', 'silent'].includes(piece.is) && !model.offline && !task?.merged) {
      const others = chats.filter((c) => c !== shown && c !== told && standsAt([c]) === 'rests' && isNew([c], { now: model.now }));
      piece.inside.push(...others.flatMap((c) => {
        const own = chatSays(c, around);
        return own ? [endOf(model, { ...piece, key: c.id, name: nameOf(c), by: name, ready: null }, c, own, opened)] : [];
      }));
    }
    return piece;
  });
  return [...onePair(model, pieces, opened), ...offers];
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
      const asks = x.chats.some((id) => endedAsking(model.chat(id)!));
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
    const says = speaks ? `${name(speaks)}: ${speaks.says}` : at ? held.map((x) => ofWhom(name(x), x.says, ': ')).reduce((a, b) => `${a}${a.endsWith('.') ? '' : ','} ${b}`) : both;
    return [
      {
        ...p,
        ...{ pair: pairThing(first), is, failed, waits, chats: [...p.chats, ...q.chats], ready: null, inside: two.flatMap((x) => x.inside), lastAt: Math.max(p.lastAt, q.lastAt) },
        ...{ says, saysAt: (at ?? speaks ?? newest!).saysAt, old: !!speaks?.old, way: at?.way },
        ...(at ? { chatId: at.chatId, vendor: at.vendor, account: at.account } : {}),
        ...{ leads: `Builds “${name(p)}” and “${name(q)}”`, agents: agentWords([...p.chats, ...q.chats].flatMap((id) => presentAgents(model.chat(id)!))) },
        // Its line in Results opens the two side by side, and is new as long as one of them is.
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
    agents: '',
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
  const others = chats.filter((c) => c !== lead);
  if (!others.length) return '';
  const n = chats.flatMap((c) => c.agents ?? []).filter((a) => a.state === 'working').length;
  const names = others.map(nameOf).join(', ');
  return `Leads ${[names.length > NAMES ? count(others.length, 'chat') : names, n && count(n, 'agent')].filter(Boolean).join(' and ')}`;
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
    at: card.kind === 'crashed' ? (says?.at ?? null) : card.since,
    question,
    choices: there ? choicesOf(model, c) : [],
    about: card.pending && readWith(c.cwd, card.pending),
    where: there ? foundPlace(c) : '',
    both: card.ask ? askedOf(model, c, card.ask.requestId) : null,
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
  return {
    key,
    is: failed ? 'failed' : stopped ? 'stopped' : says ? 'came' : 'made',
    isNew: !model.offline && !opened.has(key) && isNew([told], { now: model.now, merged }),
    text: stopped ? (staysCutOff(shown) ? `${CUT_OFF}.` : canceledThere(shown) ? 'You stopped it in its terminal.' : halted ? 'You stopped it.' : 'It was stopped.') : !says ? 'It has not said anything yet.' : says.old ? lineOf({ ...says, old: undefined }) : lineOf({ ...says, before: undefined, goesOn: undefined }),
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

// The agents of a chat that failed since he last looked at it or wrote to it, in one line. What the others brought is no result of
// the piece: it is in the chat's panel and on the map.
function failedOf(model: Model, c: Chat, name: string, project: string, opened: ReadonlySet<string>): Out[] {
  const seen = Math.max(...[c.lookedAt, c.words?.userAt].map((x) => (x ? Date.parse(x) : 0)), model.now - NEWS_FOR);
  const failed = (c.agents ?? []).flatMap((a) => (a.state === 'failed' && a.endedAt && Date.parse(a.endedAt) > seen ? [{ ...a, at: a.endedAt, key: a.id }] : [])).sort(newest);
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

// What he opened from Home while he is there: it keeps its place, though it waits for him no more.
export interface Look {
  lastAt: number; // of its piece then: once something went on in it, it is as any other
  asked: ReadonlySet<string>; // who waited then
  row: { w: Waiting; above: readonly string[] } | null; // it had no card, but this line, above those of these
}
export type LookedAt = ReadonlyMap<string, Look>;
const NONE: LookedAt = new Map();
const lookOf = (p: Piece, looked: LookedAt): Look | null => {
  const look = p.is === 'waits' || p.is === 'works' ? undefined : looked.get(p.key);
  return look?.lastAt === p.lastAt ? look : null;
};

// Whether a press on Home can answer it. Else a press opens the chat, and no other card gives its place for that.
export const answersHere = (w: Waiting): boolean => !w.card || !!(w.card.pending || w.card.ask || w.card.trust || w.card.can || w.card.move || w.card.screen);

// Who takes the middle: the first who waits, once the one there is done; or the one there itself, when it begins to wait. One that
// still works keeps its place, and so does one that is open, and one that is done only because he looked at it, until somebody new
// asks. null: all stays. The done one goes to the results.
export function takesMiddle(pieces: readonly Piece[], places: { keys: string[]; main: string }, open: string | null, looked: LookedAt = NONE): { p: Piece; w: Waiting; keys: string[] } | null {
  const at = pieces.find((p) => p.key === places.main);
  if (at?.is === 'works') return null;
  const seen = at && lookOf(at, looked);
  if (seen && !pieces.some((x) => x.waits.some((w) => !seen.asked.has(w.key)))) return null;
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

// Where the first card has to stand (top), and how far the page goes up for it (up), so that a card stands still in the window while
// those above it change. want: where the first card would stand for that. least: the highest place, below the head: only what
// has no room there moves the page. scrolled: how far down the page is; it goes back first when there is less above.
export function holds(at: { top: number; up?: number }, want: number, least: number, scrolled: number): { top: number; up: number } {
  const up = at.up ?? 0;
  if (want > at.top) {
    const back = Math.min(up, scrolled, want - at.top);
    return { top: want - back, up: up - back };
  }
  const top = Math.max(want, Math.min(least, at.top));
  return { top, up: up + top - want };
}

const SEEN = 8; // results that he knows, from the last seven days
export const SEEN_FOR = 7 * DAY;

export interface Beside {
  also: { p: Piece; w: Waiting; seen?: boolean }[]; // who waits and has no card, or waits for more than his card shows. seen: he looked, and it waits no more
  out: Out[]; // pieces that failed, results, agents that failed, and those that he has seen
  work: Piece[]; // who works and has no card
  limit: Piece[]; // who goes on by itself or in Settings
  silent: Piece[]; // who has given no sign for long: he has looked, and the app does not know
  older: number; // pieces that are not on the page
}

// What stands at the right of the cards. A piece whose work ends while it has a card says so there.
export function besides(pieces: readonly Piece[], cards: readonly string[], open: string | null, now: number, looked: LookedAt = NONE): Beside {
  const carded = new Set(cards);
  const rowOf = (p: Piece) => (carded.has(p.key) ? null : lookOf(p, looked)?.row);
  const alone = pieces.filter((p) => !carded.has(p.key) && !rowOf(p));
  const waits = pieces.flatMap((p) => p.waits.filter((w) => !carded.has(p.key) || w !== shownOf(p, open)).map((w) => ({ p, w })));
  const also: Beside['also'] = waits.sort((a, b) => a.w.turn - b.w.turn);
  for (const p of pieces) {
    const row = rowOf(p);
    if (!row) continue;
    const at = also.findIndex((x) => row.above.includes(x.w.key));
    also.splice(at < 0 ? also.length : at, 0, { p, w: row.w, seen: true });
  }
  const ends = alone.flatMap((p) => (p.out && !p.out.asks && !p.out.waits ? [p.out] : []));
  const seen = ends.filter((x) => !x.isNew && now - Date.parse(x.at) < SEEN_FOR).sort(newest).slice(0, SEEN);
  const told = [...pieces.flatMap((p) => p.inside.filter((x) => !x.asks)), ...ends.filter((x) => x.isNew)];
  const news = (is: Out['is'], agents = false) => told.filter((x) => x.is === is && x.isNew && !!x.failed === agents).sort(newest);
  const out = [...news('failed'), ...news('came'), ...news('failed', true), ...[...told.filter((x) => x.is === 'stopped' || !x.isNew), ...seen].sort(newest)];
  const shown = new Set(out);
  const at = (is: Piece['is']) => alone.filter((p) => p.is === is).sort((a, b) => b.lastAt - a.lastAt);
  return { also, out, work: at('works'), limit: at('limit'), silent: at('silent'), older: alone.filter((p) => p.is === 'rests' && !(p.out && (p.out.asks || p.out.waits || shown.has(p.out)))).length };
}
// Of several requests in one piece, the one that he opened, else the first.
export const shownOf = (p: Piece, open: string | null): Waiting | undefined => p.waits.find((w) => w.key === open) ?? p.waits[0];

/* ---------- what stands under his name ---------- */

export const whenOf = (at: string | number, now: number): string => dayOf(new Date(at).toISOString(), now, clock);

// lookedAt: when he last had the window in front. opened: what he had opened when he came to this page.
export function homeNow(model: Model, pieces: Piece[], lookedAt: string, opened: ReadonlySet<string> = new Set()): HomeNow {
  const from = Math.min(model.now, Math.max(Date.parse(lookedAt), ...model.chats.map((c) => (c.words?.userAt ? Date.parse(c.words.userAt) : 0))));
  const news = pieces.flatMap((p) => [...p.inside, ...(p.out ? [p.out] : [])]).filter((x) => x.isNew && !x.asks);
  const dead = news.reduce((n, x) => n + (x.failed ?? 0), 0);
  const ended = endedOf(model);
  const at = countOf(model);
  const waiting = pieces.flatMap((p) => p.waits).filter((w) => at.waits.some((c) => c.id === w.card?.id));
  return {
    offline: model.offline,
    title: model.offline ? 'Not connected' : at.reads && !at.waits.length && !at.tasks.length ? STILL_READING : titleOf(at.waits.length, at.tasks.length, waiting[0], ended.length),
    asks: at.asks.length + at.tasks.length > 0,
    lines: model.offline ? ['What stands here is from before. What the chats do now is not known.'] : [at.reads ? (at.waits.length || at.tasks.length ? STILL_READING : '') : [newsLine(news.filter((x) => !x.failed), from, model.now, pieces), dead ? `${count(dead, 'agent')} failed` : '', atWorkWords(at) || (at.waits.length ? 'Nobody else is at work' : 'Nobody is at work')].filter(Boolean).join(' · '), ...lowAccounts(model).map((x) => x.says), ...movedLines(model, lookedAt)].filter(Boolean),
    night: morning(model, lookedAt),
    // How each ended is not known then either.
    pieces: model.offline ? pieces.map((p) => ({ ...p, failed: false, out: p.out && { ...p.out, is: 'unknown' } })) : pieces,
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

export type Answer = { text: string; at: number; restart?: true; night?: true; both?: true }; // restart: no answer, he started it again. both: nor one alone, he let both be built. night: nor here, Night mode let it go on
// What he answered on a card stands there until the chat says something new. While something of it waits it does not: he may
// not have answered that one, or his answer did not arrive. Nor when it rests: it goes on no more, also when its last words were
// too few to be told. Only one that he started again rests at once.
export const answered = (p: Piece, last: Answer | undefined): Answer | null =>
  last && !p.waits.length && (p.is !== 'rests' || last.restart) && (!p.saysAt || Date.parse(p.saysAt) <= last.at) ? last : null;

// Since when it is as it says. Nobody knows it of one at its limit: its last words can be much older.
export const sinceOf = (p: Piece): IsoTime | null => (p.is === 'limit' ? null : p.saysAt);

// The same where a brake asked him, and Night mode went on in his place.
export function letByNight(model: Model, p: Piece): Answer | null {
  const at = letGoOn(model, p.chatId);
  return at === null ? null : answered(p, { text: '', at: Date.parse(at), night: true });
}

// He has pressed Restart and the chat still stands there as before: it takes a moment, and when it fails App says why.
export const restarts = (w: Waiting, last: Answer | undefined, now: number): boolean => w.is === 'failed' && !!last?.restart && now - last.at < 10_000;
