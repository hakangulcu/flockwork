// Which pieces of work stand on the map, how each of them stands, and what a small card says of its chat. A piece is a task with its
// branch, or else a chat that he gave an order to, each with all that it leads, down to the next task. Nothing is drawn here (paint.ts).
import type { Id } from '../../../../shared/protocol';
import { chatSays, commandFailed, endedAsking, onlyReady, planSays } from '../../../../shared/says';
import { isShort } from '../../../counts';
import { stepText } from '../../../model';
import { startsNow } from '../../../../shared/map-data';
import { MIN, isLive, type Chat, type Model } from './model';
import { half } from './paths';
import { countsOf } from './questions';
import { clean } from './text';
import { atWorkIn, groundOf, wayOf, type Track } from './tracks';
import { askers, broke, lasted, wantHim, when } from './world';

export type Stands = 'asks' | 'failed' | 'works' | 'still' | 'ended' | 'over' | 'rests'; // still: silent, or its limit is used up; ended: with a question to him; over: finished or merged; rests: new, stopped or waiting
export interface Piece {
  id: string; // piece:<task>, or piece:<chat>
  first: Chat; // it leads the others
  chats: Chat[];
  jobs: Track[]; // of agents, from top to bottom
  /* all of it, on the map */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  name: string;
  is: Stands;
  sign: Stands; // that of the verdict on its task where it rests
  state: string;
  vendor: Chat['vendor']; // whose colour its dot has while it is at work
  count: string; // how many of its chats or jobs work: "2 of 3 chats at work"
}
export const PIECE = 'piece:';
const MOST_SAID = 300; // letters: more never has room in two lines

const isOver = (c: Chat): boolean => c.t.st.k === 'rests' && c.t.st.text.startsWith('Finished');
const time = (iso: string | null | undefined): number => (iso ? Date.parse(iso) : -Infinity);

// Of two that build both answers of a question the app itself made the second one: they are one piece.
function taskOf(m: Model, c: Chat): Id | null {
  const pair = m.tasks.get(c.now.taskId ?? '')?.pair;
  return pair?.made ? pair.other : c.now.taskId;
}
// It begins at a chat that nobody on the map leads, at one that another chat only started for another job (Chat.startedBy), and at one
// whose lead stands in another task or in none.
export const begins = (m: Model, c: Chat): boolean => !c.parent || !c.now.parentId || (!!c.now.taskId && taskOf(m, c.parent) !== taskOf(m, c));

export function piecesOf(m: Model): Piece[] {
  const all = new Map<string, Chat[]>();
  const of = new Map<Id, string>();
  for (const c of m.chats) {
    if (c.vis < 0.3) continue;
    const id = m.deal?.framed ? PIECE + (c.group ?? c).id : (begins(m, c) ? undefined : of.get(c.parent!.id)) ?? PIECE + (taskOf(m, c) ?? c.id); // who leads comes before whom it leads
    of.set(c.id, id);
    all.set(id, [...(all.get(id) ?? []), c]);
  }
  const waits = askers(m);
  // Where groups stand in frames each has exactly those that stand in its frame: what its head says is true of them, and of nobody else.
  const pieces = [...all].map(([id, chats]) => pieceOf(m, id, chats, waits.filter((c) => chats.includes(c))));
  if (!m.deal?.framed) return pieces;
  const tasks = pieces.map((p) => p.first.now.taskId);
  // Two of one task have the name of the task and of the chat.
  return pieces.map((p, i) => (tasks[i] && tasks.indexOf(tasks[i]!) !== tasks.lastIndexOf(tasks[i]!) && !(p.first.group && isFirst(pieces, p)) ? { ...p, name: p.first.name } : p));
}

// Of those of one task the first group has its name.
const isFirst = (all: readonly Piece[], p: Piece): boolean => all.find((q) => q.first.group && q.first.now.taskId === p.first.now.taskId) === p;

// A sentence that only says that the chat waits, thanks or passed something on tells him nothing. This is a guess from how it begins or
// ends, so it knows few of them: in doubt the sentence stands.
const EMPTY = [
  /^(?:i(?:['’]m| am| will|['’]ll)? |now i |still )?(?:wait(?:ing)?\b|thank(?:s| you)\b|(?:have |['’]ve )?(?:passed|forwarded|relayed) )/i,
  /^(?:understood|noted|got it|okay|ok|teşekkür(?:ler)?|sağ ol|anladım|anlaşıldı|tamam)(?:[\s,][^.!?]{0,20})?[.!]?$/i,
  /(?:bekliyorum|bekliyoruz|ilettim|aktardım|teşekkür ederim)[.!]?$/i,
];
// What is left of it without them, in one or more sentences.
export function telling(text: string): string {
  const all = clean(text.slice(0, MOST_SAID)).split(/(?<=[.!?])\s+/);
  while (all[0] !== undefined && EMPTY.some((e) => e.test(all[0]!))) all.shift();
  return all.join(' ');
}
// What a chat does now, as far as the app knows it: the step of its plan first. Whether that still holds says planSays alone.
const stepOfPlan = (c: Chat): string => planSays(c.now as Parameters<typeof planSays>[0]) ?? '';
const stepNow = (c: Chat): string => (c.works && !startsNow(c.now) && !c.now.quietSince && stepText(c.now as Parameters<typeof stepText>[0])) || '';
// Its question to him at the end of a turn, as long as it is open.
const openIn = (m: Model, c: Chat) => (m.offline ? null : endedAsking(c.now as Parameters<typeof endedAsking>[0]));
export const question = (m: Model, c: Chat): string => openIn(m, c)?.text ?? '';
const askedSince = (m: Model, c: Chat): number => time(openIn(m, c)?.at);
const ofCommand = (c: Chat): string => (commandFailed(c.now) ? (chatSays(c.now as Parameters<typeof chatSays>[0])?.text ?? '') : '');
const whyOf = (c: Chat): string => c.inShort || c.now.words?.failed?.text || ofCommand(c);
// The newest sentences of a chat that tell something, the newest first. That it is ready is no result.
function cameOf(m: Model, c: Chat): { at: number; text: string }[] {
  const asked = question(m, c);
  const [step, why] = [stepNow(c), ofCommand(c)];
  // Its card may say something else now, as what it asks: the last sentence that the engine kept counts too.
  const { said } = c.now.words ?? {};
  const last = said && !said.weak && !c.says.some((s) => s.at >= time(said.at)) ? [{ at: time(said.at), text: clean(said.text) }] : [];
  return [...c.says, ...last].filter((s) => s.text !== step && s.text !== why && !(asked && s.text.endsWith(asked))).map((s) => ({ at: s.at, text: telling(s.text) })).filter((s) => s.text && !onlyReady(s.text)).reverse();
}

// The second line of its small card, and how it is meant.
export function sentenceOf(m: Model, c: Chat): { s: string; is: Stands } {
  const { k } = c.t.st;
  if (c.asked) return { s: countsOf(c).map((x) => x.text).join(', '), is: c.asked.some((q) => q.is === 'works') ? 'works' : 'rests' };
  if (k === 'asks') return { s: clean(c.inShort || c.asks || ''), is: 'asks' };
  if (k === 'failed') return { s: clean(whyOf(c)), is: 'failed' };
  if (k === 'limit' || k === 'silent') return { s: c.t.st.text, is: 'still' };
  const came = cameOf(m, c)[0]?.text ?? '';
  if (c.works || stepOfPlan(c)) return { s: stepOfPlan(c) || stepNow(c) || came, is: 'works' };
  // What it said after its question to him is the news, and the question stands beside it.
  const asked = question(m, c);
  const later = asked ? (cameOf(m, c).find((s) => s.at > askedSince(m, c))?.text ?? '') : came;
  return { s: [later, asked && (later ? `Ended with a question: ${asked}` : asked)].filter(Boolean).join(' '), is: asked ? 'ended' : 'rests' };
}

// The same as in the list (pieceAtWork in counts.ts): its lead while he or his agents work, else who works longest.
function atWorkOf(m: Model, lead: Chat, all: readonly Chat[]): Chat {
  const isLit = (c: Chat) => c.works || atWorkIn(m, c) || c.agents.some((a) => a.st === 'work');
  const since = ({ now }: Chat) => now.words?.orderAt ?? now.lastTurnAt ?? now.createdAt;
  return (isLit(lead) ? undefined : all.filter((c) => c !== lead && isLit(c)).sort((a, b) => since(a).localeCompare(since(b)))[0]) ?? lead;
}
function pieceOf(m: Model, id: string, whole: Chat[], asks: Chat[]): Piece {
  const H = half(m);
  const first = whole.find((c) => c.group === c) ?? whole[0]!;
  const chats = whole.filter((c) => c === first || !isShort(c.now)); // short questions are counted for themselves
  const task = m.tasks.get(taskOf(m, first) ?? '') ?? null;
  const its = (...k: Chat['t']['st']['k'][]) => chats.filter((c) => k.includes(c.t.st.k));
  // What he has seen fail says how the piece stands only once nothing else goes on there, and a command that failed only that of who leads.
  const [failed, works, still, over] = [chats.filter((c) => broke(m, c)), its('works'), its('limit', 'silent'), chats.filter(isOver)];
  const jobs = whole.some((c) => c.jobs.length) ? whole.flatMap((c) => c.jobs).filter((t) => !m.laid?.out?.has(t.id)).sort((a, b) => a.y - b.y) : [];
  const isWork = !!works[0] || whole.some((c) => (isShort(c.now) && c.works) || atWorkIn(m, c));
  const waits = chats.find((c) => c.now.state === 'waiting_for_chat');
  const seen = failed[0] || isWork || still[0] || waits ? undefined : (chats.find((c) => c.now.state === 'crashed') ?? (commandFailed(first.now) && first.t.st.k === 'failed' ? first : undefined));
  // An open question to him comes before what else goes on there: it needs him.
  const is: Stands = asks[0] ? 'asks' : failed[0] || seen ? 'failed' : chats.some((c) => question(m, c)) ? 'ended' : isWork ? 'works' : still[0] ? 'still' : waits ? 'rests' : task?.merged || isOver(first) ? 'over' : 'rests';
  const one1 = asks[0] ?? failed[0] ?? seen ?? still[0] ?? waits ?? first;
  const state = is === 'asks' ? `${asks.length > 1 ? `${asks.length} ${wantHim(asks.length, asks.some((c) => c.cut))}` : one1.t.st.text}${!one1.timed || m.now - one1.since < MIN ? '' : `, ${lasted(m.now - one1.since)}`}`
    : is === 'works' ? 'At work'
    : is === 'ended' ? 'Ended with a question'
    : is === 'over' ? (task?.merged ? 'Merged' : `Finished ${when(m, Math.max(...over.map((c) => c.last)))}`)
    : one1.t.st.text;
  const v = is === 'ended' || is === 'over' || is === 'rests' ? (m.verdicts.get(task?.id ?? '') ?? null) : null;
  const own = jobs.filter((t) => t.now);
  const busy = own.length ? own.filter((t) => wayOf(m, t) === 'works').length : chats.filter((c) => c.t.st.k === 'works').length;
  const marks = whole.flatMap((c) => c.agents.filter((a) => a.app > 0.5 && (isLive(a) || c.open > 0.5)).map((a) => a.gx));
  return {
    id, first, chats: whole, jobs, is, sign: is === 'over' && v ? ({ tick: 'over', cross: 'failed' } as const)[v.sign as 'tick'] ?? 'still' : is === 'rests' && (waits || m.offline) ? 'still' : is, state,
    x0: Math.min(...whole.map((c) => c.x - H), ...marks.map((x) => x - 8)), x1: Math.max(...whole.map((c) => c.x + H), ...marks.map((x) => x + 8), ...jobs.map((t) => t.x + H)),
    y0: Math.min(...whole.map((c) => c.y - c.U), ...jobs.map((t) => groundOf(m, t)[1])), y1: Math.max(...whole.map((c) => c.y + c.D), ...jobs.map((t) => groundOf(m, t)[3])),
    name: task?.name ?? first.name, vendor: atWorkOf(m, first, chats).vendor,
    count: !busy ? '' : own.length ? `${busy} of ${own.length} jobs at work` : chats.length > 1 ? `${busy} of ${chats.length} chats at work` : '',
  };
}
