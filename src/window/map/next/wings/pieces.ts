// Which pieces of work stand on the map, and what a small card says of its chat. A piece is a task with its
// branch, or else a chat that he gave an order to, each with all that it leads, down to the next task. Nothing is drawn here (paint.ts).
import type { Id } from '../../../../shared/protocol';
import { chatSays, commandFailed, endedAsking, onlyReady, planSays } from '../../../../shared/says';
import { stepText } from '../../../model';
import { startsNow } from '../../../../shared/map-data';
import { isLive, type Chat, type Model } from './model';
import { half } from './paths';
import { countsOf } from './questions';
import { clean } from './text';
import { groundOf } from './tracks';

export type Stands = 'asks' | 'failed' | 'works' | 'still' | 'ended' | 'over' | 'rests'; // still: silent, or its limit is used up; ended: with a question to him; over: finished; rests: new, stopped or waiting
export interface Piece {
  first: Chat; // it leads the others
  chats: Chat[];
  /* all of it, on the map */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  name: string;
}
const MOST_SAID = 300; // letters: more never has room in two lines

const time = (iso: string | null | undefined): number => (iso ? Date.parse(iso) : -Infinity);

// Of two that build both answers of a question the app itself made the second one: they are one piece.
function taskOf(m: Model, c: Chat): Id | null {
  const pair = m.tasks.get(c.now.taskId ?? '')?.pair;
  return pair?.made ? pair.other : c.now.taskId;
}
// It begins at a chat that nobody on the map leads, at one that another chat only started for another job (Chat.startedBy), and at one
// whose lead stands in another task or in none.
const begins = (m: Model, c: Chat): boolean => !c.parent || !c.now.parentId || (!!c.now.taskId && taskOf(m, c.parent) !== taskOf(m, c));

export function piecesOf(m: Model): Piece[] {
  const all = new Map<Id, Chat[]>();
  const of = new Map<Id, Id>();
  for (const c of m.chats) {
    if (c.vis < 0.3) continue;
    const id = (begins(m, c) ? undefined : of.get(c.parent!.id)) ?? taskOf(m, c) ?? c.id; // who leads comes before whom it leads
    of.set(c.id, id);
    all.set(id, [...(all.get(id) ?? []), c]);
  }
  return [...all.values()].map((chats) => pieceOf(m, chats));
}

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

// Who leads a task that is not over although all of it rests, and the sign of that task: a tick would say that nothing is left to do.
export function heldOf(m: Model, all = piecesOf(m)): Map<Chat, 'open' | 'failed'> {
  return new Map(all.flatMap(({ first, chats }) => {
    const is = m.signs.get(first.now.taskId ?? '');
    return is && chats.every((c) => c.t.st.k === 'rests' && !question(m, c)) ? [[first, is] as const] : [];
  }));
}

function pieceOf(m: Model, chats: Chat[]): Piece {
  const H = half(m);
  const [first] = chats as [Chat];
  const jobs = chats.flatMap((c) => c.jobs);
  const marks = chats.flatMap((c) => c.agents.filter((a) => a.app > 0.5 && (isLive(a) || c.open > 0.5)).map((a) => a.gx));
  return {
    first, chats, name: m.tasks.get(taskOf(m, first) ?? '')?.name ?? first.name,
    x0: Math.min(...chats.map((c) => c.x - H), ...marks.map((x) => x - 8)), x1: Math.max(...chats.map((c) => c.x + H), ...marks.map((x) => x + 8), ...jobs.map((t) => t.x + H)),
    y0: Math.min(...chats.map((c) => c.y - c.U), ...jobs.map((t) => groundOf(m, t)[1])), y1: Math.max(...chats.map((c) => c.y + c.D), ...jobs.map((t) => groundOf(m, t)[3])),
  };
}
