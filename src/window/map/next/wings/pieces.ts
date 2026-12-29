// The map from afar, where the letters on the cards can no longer be read: which pieces of work stand on it, what each of them says in
// letters that keep their size, and where these words stand. A piece is a task with its branch, or else a chat that he gave an order to,
// each with all that it leads, down to the next task. Nothing changes its place for it, and nothing is drawn here (paint.ts).
import { agentsAtWork } from '../../../../shared/describe';
import type { Id } from '../../../../shared/protocol';
import { chatSays, commandFailed, endedAsking, onlyReady, planNow, planSays } from '../../../../shared/says';
import { isShort } from '../../../counts';
import { stepText } from '../../../model';
import { startsNow } from '../../../../shared/map-data';
import { namesAgents } from '../../../../shared/verdict';
import { farY } from './beyond';
import { FOOT, ROOF } from './camera';
import { rightOf } from './edge';
import { MIN, clamp, ease, isLive, one, type Chat, type Look, type Model } from './model';
import { half } from './paths';
import { countsOf } from './questions';
import { clean, grown, widthAt, wrapAt } from './text';
import { allOf, atWorkIn, brokenIn, doesIn, doesOf, groundOf, leadsLine, nameOf, readerOf, wayOf, wordOf, type Track, type Way } from './tracks';
import { askers, broke, failedOnes, lasted, plural, wantHim, when } from './world';

export type Stands = 'asks' | 'failed' | 'works' | 'still' | 'ended' | 'over' | 'rests'; // still: silent, or its limit is used up; ended: with a question to him; over: finished or merged; rests: new, stopped or waiting
interface Bit { s: string; bad?: boolean; joined?: boolean } // bad: something failed. joined: a comma stands before it, and no point
export interface Piece {
  id: string; // piece:<task>, or piece:<chat>
  first: Chat; // it leads the others
  chats: Chat[];
  /* all of it, on the map */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /* its words */
  name: string;
  is: Stands;
  sign: Stands; // that of the verdict on its task where it rests
  failed: boolean; // something in it did, also when it stands otherwise
  state: string;
  goes: Bit[]; // what goes on: what it asks, why it failed, its step, or at rest how far it came
  then: string; // the next step of its plan
  jobs: Track[]; // of agents, from top to bottom: each has a row of its own below that of the piece
  leads: Bit[]; // how many jobs these are, and how they stand
  who: Bit[]; // who works on it, and what of its pull request goes on did not say
  came: { at: string; text: string }[]; // the last two things that came of it, the newest first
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
const begins = (m: Model, c: Chat): boolean => !c.parent || !c.now.parentId || (!!c.now.taskId && taskOf(m, c.parent) !== taskOf(m, c));

export function piecesOf(m: Model): Piece[] {
  const all = new Map<string, Chat[]>();
  const of = new Map<Id, string>();
  for (const c of m.chats) {
    if (c.vis < 0.3) continue;
    const id = (begins(m, c) ? undefined : of.get(c.parent!.id)) ?? PIECE + (taskOf(m, c) ?? c.id); // who leads comes before whom it leads
    of.set(c.id, id);
    all.set(id, [...(all.get(id) ?? []), c]);
  }
  const waits = askers(m);
  const out = [...all].map(([id, chats]) => pieceOf(m, id, chats, waits.filter((c) => chats.includes(c))));
  // Whom a chat of his works for since his last word to it. It keeps its own piece: only the words say so.
  const at = new Map(out.map((p) => [p.id, p]));
  for (const p of out) {
    const whom = at.get(of.get(helps(m, p.first)?.id ?? '') ?? '');
    if (!whom || whom === p) continue;
    p.who.push({ s: `Helps ${whom.name}` });
    whom.who.push({ s: `${p.name} helps` });
  }
  return out;
}
// The chat that wrote to it last, when all its orders since his last word to it came from chats.
function helps(m: Model, c: Chat): Chat | null {
  const { orderBy, userAt } = c.now.words ?? {};
  if (c.now.parentId || orderBy !== 'chat') return null;
  const all = [...m.talks.values()].filter((t) => t.a === c || t.b === c).flatMap((t) => t.list.filter((x) => x.to === c && x.at > time(userAt)));
  return all.sort((a, b) => b.at - a.at)[0]?.from ?? null;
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
// Its own turn is over: the engine knows no better step of it than its agents.
const onlyAgents = (c: Chat): boolean => /^\d+ agents? at work$/.test(stepNow(c));
const question = (m: Model, c: Chat): string => endedAsking(c.now as Parameters<typeof endedAsking>[0], m.now)?.text ?? '';
const askedSince = (m: Model, c: Chat): number => time(endedAsking(c.now as Parameters<typeof endedAsking>[0], m.now)?.at);
const ofCommand = (c: Chat): string => (commandFailed(c.now) ? (chatSays(c.now as Parameters<typeof chatSays>[0])?.text ?? '') : '');
const whyOf = (c: Chat): string => c.inShort || c.now.words?.failed?.text || ofCommand(c);
// The newest sentences of a chat that tell something, the newest first. That it is ready is no result. Not its answer to another chat, unless it works for that one.
function cameOf(m: Model, c: Chat, forChats: boolean): { at: number; text: string }[] {
  const { orderAt, orderBy } = c.now.words ?? {};
  const answers = !forChats && orderBy === 'chat' ? time(orderAt) : Infinity;
  const asked = question(m, c);
  const [step, why] = [stepNow(c), ofCommand(c)];
  // Its card may say something else now, as what it asks: the last sentence that the engine kept counts too.
  const { said } = c.now.words ?? {};
  const last = said && !said.weak && !c.says.some((s) => s.at >= time(said.at)) ? [{ at: time(said.at), text: clean(said.text) }] : [];
  return [...c.says, ...last].filter((s) => s.at < answers && s.text !== step && s.text !== why && !(asked && s.text.endsWith(asked))).map((s) => ({ at: s.at, text: telling(s.text) })).filter((s) => s.text && !onlyReady(s.text)).reverse();
}

// The second line of its small card, and how it is meant.
export function sentenceOf(m: Model, c: Chat): { s: string; is: Stands } {
  const { k } = c.t.st;
  if (c.asked) return { s: countsOf(c).map((x) => x.text).join(', '), is: c.asked.some((q) => q.is === 'works') ? 'works' : 'rests' };
  if (k === 'asks') return { s: clean(c.inShort || c.asks || ''), is: 'asks' };
  if (k === 'failed') return { s: clean(whyOf(c)), is: 'failed' };
  if (k === 'limit' || k === 'silent') return { s: c.t.st.text, is: 'still' };
  const came = cameOf(m, c, true)[0]?.text ?? '';
  if (c.works || stepOfPlan(c)) return { s: stepOfPlan(c) || stepNow(c) || came, is: 'works' };
  // What it said after its question to him is the news, and the question stands beside it.
  const asked = question(m, c);
  const later = asked ? (cameOf(m, c, true).find((s) => s.at > askedSince(m, c))?.text ?? '') : came;
  return { s: [later, asked && (later ? `Ended with a question: ${asked}` : asked)].filter(Boolean).join(' '), is: 'rests' };
}

function pieceOf(m: Model, id: string, whole: Chat[], asks: Chat[]): Piece {
  const H = half(m);
  const [first] = whole as [Chat];
  const chats = whole.filter((c) => c === first || !isShort(c.now)); // short questions are counted for themselves
  const task = m.tasks.get(taskOf(m, first) ?? '') ?? null;
  const its = (...k: Chat['t']['st']['k'][]) => chats.filter((c) => k.includes(c.t.st.k));
  // What he has seen fail says how the piece stands only once nothing else goes on there, and a command that failed only that of who leads.
  const [failed, works, still, over, ended] = [chats.filter((c) => broke(m, c)), its('works'), its('limit', 'silent'), chats.filter(isOver), chats.filter((c) => question(m, c))];
  const jobs = whole.some((c) => c.jobs.length) ? whole.flatMap((c) => c.jobs).sort((a, b) => a.y - b.y) : [];
  const isWork = !!works[0] || whole.some((c) => (isShort(c.now) && c.works) || atWorkIn(m, c));
  const waits = chats.find((c) => c.now.state === 'waiting_for_chat');
  const seen = failed[0] || isWork || still[0] || waits ? undefined : (chats.find((c) => c.now.state === 'crashed') ?? (commandFailed(first.now) && first.t.st.k === 'failed' ? first : undefined));
  const is: Stands = asks[0] ? 'asks' : failed[0] || seen ? 'failed' : isWork ? 'works' : still[0] ? 'still' : waits ? 'rests' : ended[0] ? 'ended' : task?.merged ? 'over' : isOver(first) ? 'over' : 'rests';
  const by = (c: Chat, s: string) => (s ? `${c !== first ? `${c.role}: ` : ''}${clean(s.slice(0, MOST_SAID))}` : '');
  const one1 = asks[0] ?? failed[0] ?? seen ?? still[0] ?? waits ?? first;
  const since = first.order && first.now.words?.orderBy !== 'chat' ? ` since ${when(m, first.order.at)}` : '';
  const state = is === 'asks' ? `${asks.length > 1 ? `${asks.length} ${wantHim(asks.length, asks.some((c) => c.cut))}` : one1.t.st.text}${!one1.timed || m.now - one1.since < MIN ? '' : `, ${lasted(m.now - one1.since)}`}`
    : is === 'works' ? `At work${since}`
    : is === 'ended' ? 'Ended with a question'
    : is === 'over' ? (task?.merged ? 'Merged' : `Finished ${when(m, Math.max(...over.map((c) => c.last)))}`)
    : one1.t.st.text;

  // What the head counts as failed and nothing else here names: chats, also one that answered a short question, and agents.
  const [broken, lost] = [whole.filter((c) => !c.asked && broke(m, c)).length, whole.reduce((a, c) => a + failedOnes(m, c.id).length, 0)];
  const n = chats.length;
  const agents = chats.reduce((a, c) => a + c.t.n.work, 0);
  const v = is === 'ended' || is === 'over' || is === 'rests' ? (m.verdicts.get(task?.id ?? '') ?? null) : null;
  const checks = v?.kind === 'hubFailed' ? 0 : task?.pullNews?.failed?.count;
  const far: Bit[] = [
    v ? { s: v.words, bad: v.colour === 'failed' } : { s: '' },
    checks ? { s: `${plural(checks, 'check')} failed`, bad: true } : { s: '' },
    { s: task?.pull && !task.pull.merged && !v?.words.includes(`Pull request ${task.pull.number} `) ? `Pull request ${task.pull.number} open` : '' },
    { s: n < 2 ? '' : over.length === n ? `${n === 2 ? 'Both' : `All ${n}`} chats finished` : [works.length && `${works.length} of ${n} chats at work`, over.length && `${over.length}${works.length ? '' : ` of ${n} chats`} finished`].filter(Boolean).join(', ') },
  ].filter((b) => b.s);
  const step = is === 'works' || is === 'rests' ? stepOfPlan(first) : ''; // also while it waits for a chat
  const next = step && planNow(first.now as Parameters<typeof planNow>[0])?.next;
  const busy = [first, ...works.sort((a, b) => time(b.now.step?.since) - time(a.now.step?.since))].filter(stepNow);
  const does = busy.find((c) => !onlyAgents(c)) ?? busy[0];
  const rests = is === 'over' || is === 'rests' || is === 'still';
  const says = is === 'asks' ? by(one1, one1.inShort || one1.asks || '') : is === 'failed' ? by(one1, whyOf(one1)) : is === 'ended' ? by(ended[0]!, question(m, ended[0]!)) : step || (is === 'works' && does ? (agents && onlyAgents(does) ? agentsAtWork(agents) : by(does, stepNow(does))) : '');
  const open = (is === 'ended' ? ended.slice(1) : ended).map((c) => ({ s: `Ended with a question: ${by(c, question(m, c))}` })); // its chat works on, or something else comes first
  const forChats = !!helps(m, first);
  const marks = whole.flatMap((c) => c.agents.filter((a) => a.app > 0.5 && (isLive(a) || c.open > 0.5)).map((a) => a.gx));
  return {
    id, first, chats: whole, is, sign: is === 'over' && v ? ({ tick: 'over', cross: 'failed' } as const)[v.sign as 'tick'] ?? 'still' : is === 'rests' && (waits || m.offline) ? 'still' : is, state, failed: broken + lost > 0 || whole.some((c) => brokenIn(m, c).length > 0) || whole.some((c) => c.asked?.some((q) => q.is === 'failed' && !m.saw.has(q.id))),
    jobs, leads: leadsLine(m, whole.flatMap(allOf)),
    x0: Math.min(...whole.map((c) => c.x - H), ...marks.map((x) => x - 8)), x1: Math.max(...whole.map((c) => c.x + H), ...marks.map((x) => x + 8), ...jobs.map((t) => t.x + H)),
    y0: Math.min(...whole.map((c) => c.y - c.U), ...jobs.map((t) => groundOf(m, t)[1])), y1: Math.max(...whole.map((c) => c.y + c.D), ...jobs.map((t) => groundOf(m, t)[3])),
    name: task?.name ?? first.name,
    goes: says ? [{ s: says }] : rests ? far : [],
    then: next ? `Then: ${next}` : '',
    who: [
      ...(broken > Number(!!failed[0] && is === 'failed') ? [{ s: `${broken} failed`, bad: true }] : []),
      ...(lost && !namesAgents(v) ? [{ s: `${plural(lost, 'agent')} failed`, bad: true }] : []),
      ...open,
      ...(rests && !says ? [] : far),
      ...(agents && says !== agentsAtWork(agents) ? [{ s: agentsAtWork(agents) }] : []),
      ...whole.filter((c) => c.asked).map((c) => ({ s: `${c.name}${c.asked!.every((q) => q.is === 'over') ? ', ' : ': '}${countsOf(c).map((x) => x.text).join(', ')}`, bad: c.asked!.some((q) => q.is === 'failed') })),
    ],
    came: chats.flatMap((c) => cameOf(m, c, c !== first || forChats).slice(0, 2).map((s) => ({ ...s, text: by(c, s.text) }))).sort((a, b) => b.at - a.at).slice(0, 2).map((s) => ({ at: when(m, s.at), text: s.text })),
  };
}

/* ---------- when they come and go ---------- */

// Letters of the cards on the screen, in px: smaller than the first the words of the pieces come, larger than the second they go.
const [FAR, NEAR] = [10, 10.8];
const letters = (m: Model, k: number): number => grown(m, one(m, 'type-words')) * k;
export const farSize = (m: Model): number => (FAR - 0.1) / grown(m, one(m, 'type-words')); // the largest at which they are there
const CARD = [146, 150] as const; // px: narrower than the first a card has only its sign, from the second on its name and a sentence
const BESIDE = [620, 660] as const; // px beside the map: below the first the rows go while the cards have words, from the second on they come
export const NEEDS = BESIDE[1];
export const cardsRead = (m: Model, k: number): boolean => 2 * half(m) * k >= CARD[1];
export const cardsOf = (m: Model): number => stepOf(m, 'cards', 2 * half(m) * m.k, ...CARD);
export const isAfar = (m: Model): boolean => !m.heard && !!m.steps.get('away')?.on;
// Whether they stand there once the map is so large.
export const willBeAfar = (m: Model, k: number): boolean => !m.heard && letters(m, k) < (isAfar(m) ? NEAR : FAR);
export const awayOf = (m: Model): number => stepOf(m, 'away', m.heard ? -Infinity : -letters(m, m.k), -NEAR, -FAR);
// There or not, and never half: it comes and goes within 0.2 s. Between off and on it stays as it is, so nothing goes to and fro at a limit.
export function stepOf(m: Model, key: string, v: number, off: number, on: number): number {
  let s = m.steps.get(key);
  if (!s) m.steps.set(key, (s = { on: v >= (off + on) / 2, a: v >= (off + on) / 2 ? 1 : 0 }));
  else s.on = s.on ? v >= off : v >= on;
  ease(m, s, 'a', s.on ? 1 : 0, 16);
  if (Math.abs(s.a - Number(s.on)) < 0.02) s.a = Number(s.on);
  return s.a;
}

/* ---------- the words of one row, in px from its first letter's left and from its upper edge ---------- */

export interface Word { s: string; x: number; y: number; size: number; weight: number; ink: 'ink' | 'ink1' | 'ink2' | 'ink3' | 'failed' | 'state'; branch?: true } // branch: its sign stands before it
interface Columns { wide: number; two: boolean; left: number; state: number; time: number; behind: number } // wide: all of it; left: the first part; state, behind: where the state begins, and what stands behind that
const [FIRST, LOW, LINE, BETWEEN] = [28, 14, 26, 48]; // px: the first baseline, below the last one, a row of one line, between the two parts
const TWO = 1000; // px: from here on a row has two parts
// 0.3: the rows of jobs at rest go; 0.6: each job has one line; 1: each sentence in one line, without the next step, and of who works on it only what failed; 2: one line, and of its jobs only who asks or failed; 2.5: also these go; 3: no words
type Level = 0 | 0.3 | 0.6 | 1 | 2 | 2.5 | 3;

// Words that are joined by a point, in so many lines at most. One that has no room at all is cut.
function flow(m: Model, bits: readonly Bit[], x: number, y: number, room: number, size: number, most: number, high: number, ink: Word['ink']): { words: Word[]; lines: number } {
  const words: Word[] = [];
  const point = widthAt(m, ' · ', size);
  let [at, line] = [0, 0];
  for (const { s, bad, joined } of bits) {
    const dot = joined ? widthAt(m, ', ', size) : point;
    const long = widthAt(m, s, size, bad ? 500 : 400);
    const beside = at > 0 && at + dot + long <= room;
    if (at > 0 && !beside) {
      if (line + 1 >= most) break;
      [at, line] = [0, line + 1];
    }
    if (beside) words.push({ s: joined ? ',' : '·', x: x + at + (joined ? 0 : widthAt(m, ' ', size)), y: y + line * high, size, weight: 400, ink });
    if (beside) at += dot;
    const all = long <= room ? [s] : wrapAt(m, s, size, bad ? 500 : 400, room, most - line);
    all.forEach((t, i) => words.push({ s: t, x: x + at, y: y + (line + i) * high, size, weight: bad ? 500 : 400, ink: bad ? 'failed' : ink }));
    line += all.length - 1;
    at += long <= room ? long : room;
  }
  return { words, lines: words.length ? line + 1 : 0 };
}
export interface JobRow { t: Track; is: Way; y: number; high: number; words: Word[] } // y: of the window
interface Said { words: Word[]; high: number; jobs: JobRow[] } // high: with the rows of its jobs
export const INTO = 20; // px: so much farther right than its lead a job stands
const SPARE = 8; // px: between the row of the lead and the first job, and as much below the last one
const hasEnded = (t: Track): boolean => !t.now || !['asks', 'works', 'failed'].includes(t.now.is);
const calls = (t: Track): boolean => t.now?.is === 'asks' || t.now?.is === 'failed';
const stateIn = (m: Model, t: Track): string => {
  const [says, ms] = [wordOf(m, t), m.now - time(t.now?.at)];
  return wayOf(m, t) === 'asks' && ms >= MIN && ms < Infinity ? `${says}, ${lasted(ms)}` : says;
};
// One job: its name and state in the columns of the pieces, below it what it does or what came of it; at the right its branch, its pull
// request and who works on it.
function jobRow(m: Model, t: Track, one1: boolean, c: Columns): JobRow {
  const [is, goes] = [wayOf(m, t), { s: doesOf(t) }];
  if (!t.now) return { t, is, y: 0, high: LINE, words: flow(m, [{ s: nameOf(t) }, ...doesIn(t)], INTO, 18, c.wide - INTO, 14, 1, 22, 'ink2').words };
  const y = one1 ? 18 : 24;
  const [name] = wrapAt(m, nameOf(t), 15, 600, Math.max(30, c.state - INTO - 18), 1);
  const words: Word[] = [{ s: name!, x: INTO, y, size: 15, weight: 600, ink: 'ink' }, { s: stateIn(m, t), x: c.state, y, size: 14, weight: 600, ink: 'state' }];
  const ink = hasEnded(t) ? 'ink2' : 'ink1';
  if (one1) {
    if (goes.s && c.wide - c.behind >= 120) words.push(...flow(m, [goes], c.behind, y, c.wide - c.behind, 14, 1, 22, ink).words);
    return { t, is, y: 0, high: LINE, words };
  }
  const n = m.offline ? 0 : t.now.atWork;
  const [pull, agents, branch] = [t.now.pull?.text ?? '', n ? `${plural(n, 'agent')} at work` : '', t.now.branch ?? ''];
  const some = (...all: string[]): Bit[] => all.filter(Boolean).map((s) => ({ s }));
  const room = (c.two ? c.left : c.wide) - INTO;
  if (goes.s) words.push(...flow(m, [goes], INTO, y + 22, room, 14, 1, 22, ink).words);
  if (!c.two) {
    words.push(...flow(m, some(pull, agents, branch), INTO, y + 42, room, 13, 1, 20, 'ink3').words);
    return { t, is, y: 0, high: y + 42 + 10, words };
  }
  const x = c.left + BETWEEN + c.time;
  if (branch) words.push({ s: wrapAt(m, branch, 13, 400, c.wide - x - 17, 1)[0]!, x: x + 17, y, size: 13, weight: 400, ink: 'ink2', branch: true });
  const open = t.now.job.pull?.state === 'open';
  words.push(...flow(m, some(pull, agents), x, branch ? y + 22 : y, c.wide - x, 13, 1, 20, 'ink3').words.map((w) => (open && w.s === pull ? { ...w, ink: 'ink1' as const } : w)));
  return { t, is, y: 0, high: y + 22 + 12, words };
}
function wordsOf(m: Model, p: Piece, level: Level, c: Columns): Said {
  if (level === 3) return { words: [], high: 0, jobs: [] };
  if (!p.jobs.length) return { ...pieceWords(m, p, level === 2.5 ? 2 : level < 1 ? 0 : (level as 1 | 2), c), jobs: [] };
  const jobs = p.jobs.filter((t) => (level === 0 ? true : level <= 1 ? !hasEnded(t) : level === 2 && calls(t))).map((t) => jobRow(m, t, level >= 0.6, c));
  const own = pieceWords(m, p, level < 1 ? 0 : level === 1 ? 1 : 2, c);
  return { words: own.words, high: own.high + jobs.reduce((a, j) => a + j.high, 0) + (jobs.length ? 2 * SPARE : 0), jobs };
}
// Its own words. A lead in one line says only what its jobs do.
function pieceWords(m: Model, p: Piece, level: 0 | 1 | 2, c: Columns): { words: Word[]; high: number } {
  const one1 = level === 2;
  const y = one1 ? 18 : FIRST;
  const [name] = wrapAt(m, p.name, one1 ? 15 : 18, 600, Math.max(30, c.state - 18), 1);
  const words: Word[] = [{ s: name!, x: 0, y, size: one1 ? 15 : 18, weight: 600, ink: 'ink' }, { s: p.state, x: c.state, y, size: 14, weight: 600, ink: 'state' }];
  const goes = p.is === 'over' || p.is === 'rests' ? 'ink2' : 'ink1';
  const [newest] = p.came;
  if (one1) {
    const bad = flow(m, p.who.filter((b) => b.bad), c.behind, y, c.wide - c.behind, 14, 1, 22, goes).words;
    words.push(...bad);
    const x = bad.length ? Math.max(...bad.map((w) => w.x + widthAt(m, w.s, 14, w.weight))) + 16 : c.behind;
    if (c.wide - x >= 120) words.push(...flow(m, p.leads.length ? p.leads : p.goes.length ? p.goes : newest ? [{ s: newest.text }] : [], x, y, c.wide - x, 14, 1, 22, goes).words);
    return { words, high: LINE };
  }
  const [lines, right] = [level ? 1 : 2, c.two ? p.came : []];
  const room = right.length ? c.left : c.wide;
  let low = y;
  const add = (bits: readonly Bit[], size: number, ink: Word['ink'], most: number, x = 0) => {
    const high = size === 14 ? 22 : 20;
    const l = flow(m, bits, x, low + high, room - x, size, most, high, ink);
    words.push(...l.words);
    low += l.lines * high;
  };
  if (p.goes.length) add(p.goes, 14, goes, lines);
  if (!level && p.then) add([{ s: p.then }], 13, 'ink3', 1);
  if (!c.two && newest) {
    const at = p.state.endsWith(newest.at) ? '' : newest.at;
    if (at) words.push({ s: at, x: 0, y: low + 22, size: 13, weight: 400, ink: 'ink3' });
    add([{ s: newest.text }], 14, goes, lines, at ? widthAt(m, at, 13) + 12 : 0);
  }
  const who = [...p.leads, ...(level && !p.leads.length ? p.who.filter((b) => b.bad) : p.who)]; // the line of its jobs stands anyway
  if (who.length) add(who, 13, 'ink3', level ? 1 : 2);
  let down = y;
  right.forEach((q, i) => {
    const x = c.left + BETWEEN;
    if (i) down += 28;
    words.push({ s: q.at, x, y: down, size: 13, weight: 400, ink: 'ink3' });
    const all = wrapAt(m, q.text, 14, 400, c.wide - x - c.time, lines);
    all.forEach((s, n) => words.push({ s, x: x + c.time, y: down + n * 22, size: 14, weight: 400, ink: i || goes === 'ink2' ? 'ink2' : 'ink1' }));
    down += (all.length - 1) * 22;
  });
  return { words, high: Math.max(low, down) + LOW };
}
// The columns are the same in all rows. wide: from the first letter to the end.
function columnsOf(m: Model, all: readonly Piece[], wide: number): Columns {
  const most = (of: (p: Piece) => number) => Math.max(0, ...all.map(of));
  const jobs = all.flatMap((p) => p.jobs.filter((t) => t.now));
  const name = Math.max(most((p) => widthAt(m, p.name, 18, 600)), ...jobs.map((t) => INTO + widthAt(m, nameOf(t), 15, 600)));
  const state = Math.max(most((p) => widthAt(m, p.state, 14, 600)), ...jobs.map((t) => widthAt(m, stateIn(m, t), 14, 600)));
  const two = wide >= TWO;
  const who = most((p) => [...p.leads, ...p.who].reduce((w, b) => w + widthAt(m, b.s, 13, b.bad ? 500 : 400) + widthAt(m, ' · ', 13), 0));
  const left = two ? clamp(Math.max(name + 22 + state, who), Math.min(480, 0.45 * wide), 0.45 * wide) : wide;
  const at = Math.max(60, Math.min(name + 22, left - state));
  return { wide, two, left, state: at, behind: at + state + 26, time: most((p) => Math.max(0, ...p.came.map((q) => widthAt(m, q.at, 13)))) + 12 };
}

/* ---------- where their words stand, in px of the window ---------- */

export interface Slice { x0: number; x1: number; y0: number; y1: number }
export interface Row {
  p: Piece;
  // Its ground, from left to right: from its first card to the end of its words. Its edge goes around the cards of those above and below.
  lane: Slice[];
  y0: number; // of the lane where its words stand
  y1: number;
  x: number; // its sign; its letters begin LETTERS behind that
  right: number;
  y: number; // where its words begin: they stand in the middle of its height
  words: Word[];
  jobs: JobRow[];
}
export const LETTERS = 22;
export interface Afar {
  there: number; // 0: beside cards that have words of their own there is no room for rows
  rows: Row[];
  over: Slice | null; // no room beside the small map: the words lie over this part of it
  quiet: Piece[]; // these have no words
  more: { text: string; x: number; y: number } | null; // the line that counts them
  lanes: boolean; // false: he put the cards so that no lane goes from each piece to its words
}
type Box = [x0: number, y0: number, x1: number, y1: number];
interface Part { p: Piece | null; boxes: Box[]; x0: number; x1: number; y: number }
// Between the cards and the words; a row at most, and at least; inside a lane; beside the edge of the window.
export const [GAP, WIDEST] = [30, 1480];
const [LEAST, PAD, EDGE] = [300, 14, 28];
type Step = (key: string, v: number, off: number, on: number) => number;

// step: how a limit is kept; left out, only the places are asked for, and between two limits it is as it is now.
export function rowsAt(m: Model, [k, tx, ty]: Look, step: Step = (key, v, off, on) => Number(v >= on || (v >= off && !!m.steps.get(key)?.on))): Afar {
  const [X, Y, H] = [(x: number) => x * k + tx, (y: number) => y * k + ty, half(m)];
  const every = piecesOf(m);
  const none = { rows: [], over: null, more: null, lanes: true };
  if (!every.length) return { ...none, there: 0, quiet: [] };
  // The words begin beside the widest piece, or over the small map where the window ends before that.
  const end = Math.max(...every.map((p) => X(p.x1))) + GAP;
  const last = rightOf(m) - EDGE;
  const there = Math.max(1 - step('cards', 2 * H * k, ...CARD), step('beside', last - end, ...BESIDE));
  if (there < 0.01) return { ...none, there: 0, quiet: every };
  const boxOf = (c: Chat): Box => [X(c.x - H), Y(c.y - c.h! / 2), X(c.x + H), Y(c.y + c.h! / 2 + (c.listH ?? 0) * c.open + (c.askedH ?? 0))];
  const boxesOf = (c: Chat): Box[] => {
    const wing = (sg: 1 | -1): Box[] => {
      const l = c.agents.filter((a) => a.sg === sg && a.app > 0.5 && (isLive(a) || c.open > 0.5));
      const [xs, ys] = [l.map((a) => a.gx), l.map((a) => a.gy)];
      return l.length ? [[X(Math.min(...xs)) - 3, Y(Math.min(...ys)) - 3, X(Math.max(...xs)) + 3, Y(Math.max(...ys)) + 3]] : [];
    };
    const beyond = m.far.filter((f) => f.here === c).map((f): Box => [X(c.x - H), Y(farY(f) - f.h / 2), X(c.x + H - 40), Y(farY(f) + f.h / 2)]);
    return [boxOf(c), ...wing(1), ...wing(-1), ...beyond];
  };
  const gap = clamp(k * 20, 4, 8);
  const x = Math.max(Math.min(...every.map((p) => X(p.x0))) + PAD, Math.min(end, last - LEAST));
  const right = Math.max(x + 120, Math.min(last, x + WIDEST));
  const from = x < end - GAP / 2 ? x - 12 : end - GAP / 2;
  const columns = columnsOf(m, every, right - x - LETTERS);
  // The words of all are never higher than the window, or than the map if that is higher, and they stand in it.
  const [high, low] = [Math.min(m.top.bottom + ROOF, ...every.map((p) => Y(p.y0))), Math.max(m.VH - FOOT, ...every.map((p) => Y(p.y1)))];
  const says = fitted(m, every, columns, gap, Math.max(m.VH - m.top.bottom - ROOF - FOOT, (Math.max(...every.map((p) => p.y1)) - Math.min(...every.map((p) => p.y0))) * k));
  const [quiet, own] = [every.filter((p) => !says.get(p)!.high), every.filter((p) => says.get(p)!.high)];

  const parts: Part[] = every.map((p) => {
    const boxes = [...p.chats.flatMap(boxesOf), ...p.jobs.map((t): Box => [X(t.x - H), Y(t.y - 34 * m.Z), X(t.x + H), Y(t.y + (2 * H * k < CARD[0] ? 34 : 58) * m.Z)])];
    const has = !quiet.includes(p);
    return { p: has ? p : null, boxes, x0: Math.min(...boxes.map((b) => b[0])) - (has ? PAD : 0), x1: has ? Infinity : Math.max(...boxes.map((b) => b[2])), y: Y(p.first.y) };
  });
  const lanes = lanesOf(parts, from, gap);
  const wants = own.map((p) => {
    const l = lanes?.get(p)?.at(-1);
    const [y0, y1] = [l?.y0 ?? Y(p.y0), l?.y1 ?? Math.min(Y(p.y1), Y(p.y0) + 84)];
    const { jobs, high } = says.get(p)!;
    const [first, end] = [jobs[0], jobs.at(-1)];
    if (!first || !end) return { p, y0, y1 };
    // The row of a job stands at the height of its line, and that of its lead above all of them.
    return { p, y0: Math.min(y0, Y(first.t.y) - first.high / 2 - leadHigh(jobs, high)), y1: Math.max(y1, Y(end.t.y) + end.high / 2 + SPARE) };
  });
  // For that the lanes beside it give the height away that their own words do not need.
  if (own.some((p) => says.get(p)!.jobs.length)) {
    wants.sort((a, b) => a.y0 + a.y1 - b.y0 - b.y1);
    wants.forEach((w, i) => {
      if (!says.get(w.p)!.jobs.length) return;
      const [up, dn] = [wants[i - 1], wants[i + 1]];
      if (up) up.y1 = Math.max(up.y0 + says.get(up.p)!.high, Math.min(up.y1, w.y0 - gap));
      if (dn) dn.y0 = Math.min(dn.y1 - says.get(dn.p)!.high, Math.max(dn.y0, w.y1 + gap));
    });
  }
  const spots = apart(wants, (p) => says.get(p)!.high, gap, low - high - (quiet.length ? LINE : 0), high);
  const rows = spots.map(({ p, y0, y1 }): Row => {
    const lane = lanes?.get(p) ?? [];
    const near = lane.at(-1);
    if (near && Math.abs(near.y0 - y0) < 4) near.y0 = y0; // no step for a hair's breadth
    if (near && Math.abs(near.y1 - y1) < 4) near.y1 = y1;
    const { words, high, jobs: all } = says.get(p)!;
    const jobs = placed(all, y0 + leadHigh(all, high), y1 - SPARE, (t) => Y(t.y));
    return { p, lane: [...lane, { x0: lanes ? from : x - 12, x1: right + PAD, y0, y1 }], y0, y1, x, right, y: jobs[0] ? Math.max(y0, jobs[0].y - leadHigh(all, high)) : (y0 + y1 - high) / 2, words, jobs };
  });
  const ys = [...parts.flatMap((p) => p.boxes.flatMap((b) => [b[1], b[3]])), ...spots.flatMap((q) => [q.y0, q.y1])];
  const n = moreOf(quiet);
  return { there, rows, quiet, more: n ? { text: n, x: x + LETTERS, y: Math.max(...spots.map((q) => q.y1)) + gap + 17 } : null, over: from < end - GAP / 2 ? { x0: from, x1: right + PAD, y0: Math.min(...ys) - 12, y1: Math.max(...ys) + 12 } : null, lanes: !!lanes };
}

// How high the words of the lead are, down to the first job.
const leadHigh = (jobs: readonly JobRow[], high: number): number => high - SPARE - jobs.reduce((a, j) => a + j.high, 0);
// Each as near to the height of its line as it can be, one below the other, between top and end.
function placed(all: readonly JobRow[], top: number, end: number, at: (t: Track) => number): JobRow[] {
  const out = all.map((j) => ({ ...j, y: at(j.t) - j.high / 2 }));
  let y = top;
  for (const j of out) y = (j.y = Math.max(j.y, y)) + j.high;
  y = end;
  for (const j of [...out].reverse()) y = j.y = Math.min(j.y, y - j.high);
  return out;
}

// More words than there is room for go in steps (Level), each time first of those at rest, then of who is silent, at work, failed;
// who asks him loses them last, and in each the oldest first. One row always stays.
const RANK: readonly Stands[] = ['asks', 'failed', 'works', 'still', 'ended', 'over', 'rests'];
const rankOf = (p: Piece): number => Math.min(p.failed ? 1 : 4, [0, 1, 2, 3, 3, 4, 4][RANK.indexOf(p.is)]!);
function fitted(m: Model, all: readonly Piece[], columns: Columns, gap: number, free: number): Map<Piece, Said> {
  const out = new Map(all.map((p) => [p, wordsOf(m, p, 0, columns)]));
  let sum = [...out.values()].reduce((a, w) => a + w.high + gap, -gap);
  const newest = new Map(all.map((p) => [p, Math.max(...p.chats.map((c) => c.last))]));
  const order = [...all].sort((a, b) => rankOf(b) - rankOf(a) || newest.get(a)! - newest.get(b)!);
  for (const level of [0.3, 0.6, 1, 2, 2.5, 3] as const)
    for (const [i, p] of (level === 3 ? order.slice(0, -1) : order).entries()) {
      if (sum + (level === 3 && i ? LINE : 0) <= free) return out; // the line that counts the others has room too
      if ((level < 1 || level === 2.5) && !p.jobs.length) continue;
      const w = wordsOf(m, p, level, columns);
      sum += w.high - out.get(p)!.high - (level === 3 ? gap : 0);
      out.set(p, w);
    }
  return out;
}
function moreOf(quiet: readonly Piece[]): string {
  const all = ['ask you', 'failed', 'at work', 'stand still', 'at rest'].flatMap((s, i) => {
    const n = quiet.filter((p) => rankOf(p) === i).length;
    return n ? [[n, s] as const] : [];
  });
  return all.length > 1 ? `${quiet.length} more: ${all.map(([n, s]) => `${n} ${s}`).join(', ')}` : all.map(([n, s]) => `${n} more ${s}`).join('');
}

// The lane of each piece up to where the words begin (until), from left to right in slices of the same height. Between two that follow
// each other lies one edge, as straight as the cards on both sides let it be. null: a card stands in the way of another piece.
function lanesOf(all: readonly Part[], until: number, gap: number): Map<Piece, Slice[]> | null {
  const parts = [...all].sort((a, b) => a.y - b.y);
  const cuts = [...new Set([until, ...parts.flatMap((p) => [p.x0, p.x1, ...p.boxes.flatMap((b) => [b[0], b[2]])])].filter((v) => v <= until).map(Math.round))].sort((a, b) => a - b);
  // For each two neighbours the room between them, slice by slice.
  const edges = new Map<string, { i: number; lo: number; hi: number }[]>();
  const slices: { x0: number; x1: number; now: number[] }[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const mid = (cuts[i]! + cuts[i + 1]!) / 2;
    const now = parts.flatMap((p, n) => (p.x0 < mid && p.x1 > mid ? [n] : []));
    slices.push({ x0: cuts[i]!, x1: cuts[i + 1]!, now });
    const at = now.map((n) => parts[n]!.boxes.filter((b) => b[0] < mid && b[2] > mid));
    let lo = -Infinity;
    const los = at.map((l) => (lo = Math.max(lo, ...l.map((b) => b[3]))));
    let hi = Infinity;
    const his = at.map(() => 0);
    for (let n = at.length - 1; n >= 0; n--) his[n] = hi = Math.min(hi, ...at[n]!.map((b) => b[1]));
    for (let n = 0; n + 1 < now.length; n++) {
      if (los[n]! > his[n + 1]! + 1) return null;
      const key = `${now[n]}|${now[n + 1]}`;
      const l = edges.get(key);
      const edge = { i, lo: los[n]!, hi: his[n + 1]! };
      if (l) l.push(edge);
      else edges.set(key, [edge]);
    }
  }
  const edgeAt = new Map<string, number>();
  for (const [key, l] of edges) {
    const [up, dn] = key.split('|').map((n) => parts[Number(n)]!.y) as [number, number];
    for (let a = 0; a < l.length; ) {
      let [lo, hi, b] = [l[a]!.lo, l[a]!.hi, a + 1];
      for (; b < l.length && l[b]!.i === l[b - 1]!.i + 1 && Math.max(lo, l[b]!.lo) <= Math.min(hi, l[b]!.hi); b++) [lo, hi] = [Math.max(lo, l[b]!.lo), Math.min(hi, l[b]!.hi)];
      const y = lo === -Infinity ? (hi === Infinity ? (up + dn) / 2 : hi - 12) : hi === Infinity ? lo + 12 : (lo + hi) / 2;
      for (; a < b; a++) edgeAt.set(`${key}|${l[a]!.i}`, y);
    }
  }
  const out = new Map<Piece, Slice[]>();
  const reach = parts.map((p) => [Math.min(...p.boxes.map((b) => b[1])) - 12, Math.max(...p.boxes.map((b) => b[3])) + 12] as const);
  slices.forEach(({ x0, x1, now }, i) =>
    now.forEach((at, n) => {
      const { p } = parts[at]!;
      if (!p) return;
      const [up, dn] = [now[n - 1], now[n + 1]];
      let y0 = Math.max(reach[at]![0], up === undefined ? -Infinity : edgeAt.get(`${up}|${at}|${i}`)! + gap / 2);
      let y1 = Math.min(reach[at]![1], dn === undefined ? Infinity : edgeAt.get(`${at}|${dn}|${i}`)! - gap / 2);
      if (y1 - y0 < 2) [y0, y1] = [(y0 + y1) / 2 - 1, (y0 + y1) / 2 + 1];
      const l = out.get(p) ?? [];
      out.set(p, l);
      const was = l.at(-1);
      if (was && Math.abs(was.y0 - y0) < 0.5 && Math.abs(was.y1 - y1) < 0.5) was.x1 = x1;
      else l.push({ x0, x1, y0, y1 });
    }));
  return out;
}
// One below the other, each at least as high as it has to be, and each as near as it can be to where it wants to stand. Where all together are higher
// than free, from top on, the highest get lower.
function apart<T extends { p: Piece; y0: number; y1: number }>(all: readonly T[], least: (p: Piece) => number, gap: number, free: number, top: number): T[] {
  let most = Infinity;
  const high = (t: T) => Math.max(least(t.p), Math.min(most, t.y1 - t.y0));
  const sum = () => all.reduce((a, t) => a + high(t) + gap, -gap);
  if (sum() > free) for (let i = 0, [lo, hi] = [LINE, free]; i < 12; i++) {
    most = (lo + hi) / 2;
    if (sum() > free) hi = most;
    else lo = most;
    most = lo;
  }
  const groups: { of: T[]; at: number; h: number }[] = [];
  for (const t of [...all].sort((a, b) => a.y0 + a.y1 - b.y0 - b.y1)) {
    let now = { of: [t], h: high(t), at: (t.y0 + t.y1 - high(t)) / 2 };
    for (let up = groups.at(-1); up && up.at + up.h + gap > now.at; up = groups.at(-1)) {
      groups.pop();
      const [a, b] = [up.of.length, now.of.length];
      now = { of: [...up.of, ...now.of], h: up.h + gap + now.h, at: (up.at * a + (now.at - up.h - gap) * b) / (a + b) };
    }
    groups.push(now);
  }
  const out = groups.flatMap(({ of, at }) => {
    let y = at;
    return of.map((t) => {
      const o = { ...t, y0: y, y1: y + high(t) };
      y = o.y1 + gap;
      return o;
    });
  });
  // None above the free room, and none below it.
  const by = (o: T, d: number) => ([o.y0, o.y1] = [o.y0 + d, o.y1 + d]);
  let y = top;
  for (const o of out) (by(o, Math.max(0, y - o.y0)), (y = o.y1 + gap));
  y = top + free;
  for (const o of [...out].reverse()) (by(o, Math.min(0, y - o.y1)), (y = o.y0 - gap));
  return out;
}

// What a screen reader says of each, from top to bottom: the pieces stand there in the place of the chats.
export function afarReader(m: Model): { id: string; name: string }[] {
  const says = (p: Piece) => [p.name, p.state, p.goes.map((b) => b.s).join(', '), p.then, ...p.came.map((q) => q.text), [...p.leads, ...p.who].map((b) => b.s).join(', ')].filter(Boolean).map((t) => t.replace(/[.]$/, '')).join('. ');
  return piecesOf(m).sort((a, b) => a.y0 + a.y1 - b.y0 - b.y1).flatMap((p) => [{ id: p.id, name: says(p) }, ...p.jobs.map((t) => ({ id: t.id, name: readerOf(m, t, p.name) }))]);
}
