// What stands on the new Home, worked out from the model alone: each piece of work that he gave (a task, or a chat with those it
// started), who of it waits for him, what it does or brought, and what stands under his name. Home.tsx draws it. Pure.
import type { Chat, ChatAgent, Id, IsoTime, Provider, TranscriptItem, UserQuestion } from '../../shared/protocol';
import { toolArgs } from '../../shared/describe';
import { teams, type Team } from '../../shared/map-data';
import { agentsSay, chatSays, isNew, lineOf, nameOf, taskSays, type Says } from '../../shared/says';
import { LOW_LEFT, Model, asksThere, clock, foundPlace, isWorking, limitsText, resetTime, shortPath } from '../model';
import { counted, foundFolders, fullUntil, inWords, needCards, readyTasks, type FoundFolder, type Merges, type NeedCard, type ReadyTask } from '../home';
import type { Thing } from '../side/thing';

/* ---------- the parts ---------- */

// Something that came out, or did not: a line of "Came out".
export interface Out {
  key: string;
  is: 'came' | 'failed' | 'stopped'; // stopped: on purpose, no failure
  isNew: boolean; // until he opened it or its chat, or wrote to that
  text: string; // in the words of the one who made it
  name: string; // the work it is the result of
  by: string; // the chat it was made in, where that is another than `name`; ''
  project: string;
  at: IsoTime;
  thing: Thing;
  marks: Id[]; // the chats that he has read with it
  ready: ReadyTask | null; // its branch can be merged now
}

export interface Waiting {
  key: string; // of this request: another one of the same chat has another key
  turn: number; // first what one press lets go on, and what holds up the most (needCards)
  card: NeedCard;
  who: string; // the chat, where the piece has another name; ''
  failed: boolean; // it stands still because something broke: red, not yellow
  since: string; // what it said before it asked; ''
  at: IsoTime | null; // when it asked, if known
  question: string; // the whole of it
  choices: UserQuestion[]; // of a question that is answered elsewhere: only to be read
  folder: string; // where the command would run; ''
  where: string; // "your terminal" when it can be answered only there; ''
}

export interface Piece {
  key: string; // "t:…" of a task, else the id of its first chat
  is: 'waits' | 'works' | 'rests';
  name: string;
  project: { id: Id; name: string };
  vendor: Provider | null;
  account: string;
  chatId: Id; // that is opened with it: whose words these are, or its first one
  taskId: Id | null;
  waits: Waiting[];
  says: string;
  saysAt: IsoTime | null;
  old: boolean; // the sentence is from before what it does now
  leads: string; // "Leads 2 chats and 34 agents"
  out: Out | null; // what it ended with, once it rests
  inside: Out[]; // what its agents brought meanwhile
  lastAt: number;
  ready: ReadyTask | null;
}

export interface HomeNow {
  offline: boolean;
  title: string;
  lines: string[]; // under it
  order: { text: string; at: IsoTime; chatId: Id } | null; // his last one
  since: string; // from when on the title counts, for him to read
  pieces: Piece[];
  folders: FoundFolder[] | null; // he has no project yet
}

/* ---------- the pieces of work ---------- */

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const NEWS_FOR = 3 * DAY;
const PER_CHAT = 5; // results of one chat with words, the rest in one line
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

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

const atWork = (c: Chat): boolean => isWorking(c) || c.state === 'starting' || c.state === 'waiting_for_chat' || c.state === 'account_limit';
const lastOf = (c: Chat): number => Math.max(...[c.lastTurnAt, c.words?.answeredAt, c.words?.userAt, c.createdAt].map((x) => (x ? Date.parse(x) : 0)));

export function piecesOf(model: Model, merges: Merges = new Map(), opened: ReadonlySet<string> = new Set(), alone: ReadonlySet<string> = new Set()): Piece[] {
  const cards = needCards(model);
  const cardOf = new Map(cards.map((c) => [c.id, c]));
  const ready = new Map(readyTasks(model, merges).map((r) => [r.taskId, r]));
  const around = { now: model.now, clock, account: (id: Id) => model.account(id).name, until: (iso: string) => resetTime(iso, model.now).replace(/^at /, '') };
  return [...groups(model, new Set(cardOf.keys()), alone)].map(([key, chats]) => {
    const task = key.startsWith('t:') ? model.task(key.slice(2)) : undefined;
    const lead = chats.find((c) => !c.parentId) ?? chats[0]!;
    const waits = cards.filter((x) => chats.some((c) => c.id === x.id)).map((x) => ({ ...waitingOf(model, model.chat(x.id)!, x, !!task), turn: cards.indexOf(x) }));
    const works = !model.offline && !waits.length && chats.some(atWork);
    const says = chats.length > 1 ? taskSays(chats, model.app.messages, around) : chatSays(lead, around);
    const name = task?.name ?? nameOf(lead);
    const project = { id: lead.projectId, name: model.project(lead.projectId)?.name ?? '' };
    const shown = chats.find((c) => c.id === says?.chatId) ?? lead;
    const { provider } = model.account(lead.accountId);
    const piece: Piece = {
      key,
      is: waits.length ? 'waits' : works ? 'works' : 'rests',
      name,
      project,
      vendor: provider,
      account: model.accountOf(lead).name,
      chatId: shown.id,
      taskId: task?.id ?? null,
      waits,
      says: says ? lineOf(says, around) : 'It has not said anything yet.',
      saysAt: says?.at ?? null,
      old: !!says && (says.kind === 'you-asked' || !!says.old),
      leads: leadsOf(chats),
      out: null,
      inside: model.offline ? [] : chats.flatMap((c) => insideOf(model, c, name, project.name, opened, atWork(c) || cardOf.has(c.id))),
      lastAt: Math.max(...chats.map(lastOf)),
      ready: (task && ready.get(task.id)) ?? null,
    };
    if (piece.is === 'rests' && (says || shown.state === 'stopped')) piece.out = endOf(model, piece, chats, shown, says, opened);
    return piece;
  });
}

function leadsOf(chats: readonly Chat[]): string {
  const [first, ...others] = chats;
  if (!others.length) return agentsSay(first!);
  const agents = chats.flatMap((c) => c.agents ?? []).filter((a) => a.state === 'working').length;
  return `${counted(chats.length, 'chat')}${agents ? ` and ${agents} ${agents === 1 ? 'agent' : 'agents'} at work` : ''}`;
}

/* ---------- who waits for him ---------- */

function waitingOf(model: Model, c: Chat, card: NeedCard, inTask: boolean): Omit<Waiting, 'turn'> {
  const says = chatSays(c, { now: model.now, clock });
  const { said, orderAt = '' } = c.words ?? {};
  const there = asksThere(c) || ((!!c.found || c.openElsewhere) && !card.pending && !card.ask && card.kind === 'question');
  const asked = says?.kind === 'asks' ? says.text : '';
  const question = card.ask?.questions.length ? card.ask.questions.map((q) => q.question).join(' ') : card.pending || !asked ? card.text : asked;
  return {
    key: `${c.id}:${card.pending?.requestId ?? card.ask?.requestId ?? c.words?.asks?.id ?? card.kind}`,
    card,
    who: inTask ? nameOf(c) : '',
    failed: card.kind === 'stuck' || card.kind === 'crashed',
    since: said && !said.weak && said.at >= orderAt && said.text !== question ? said.text : '',
    at: says?.at ?? (there ? (c.step?.since ?? null) : null),
    question,
    choices: there ? choicesOf(model, c) : [],
    folder: card.pending ? shortPath(c.cwd) : '',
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
function endOf(model: Model, p: Piece, chats: readonly Chat[], shown: Chat, says: Says | null, opened: ReadonlySet<string>): Out {
  const stopped = shown.state === 'stopped' && says?.kind !== 'failed';
  const failed = says?.kind === 'failed';
  const at = (stopped && shown.stoppedAt) || says?.at || shown.lastTurnAt || shown.createdAt;
  const key = `${p.key}:${at}`;
  const merged = !!model.task(p.taskId)?.merged;
  return {
    key,
    is: failed ? 'failed' : stopped ? 'stopped' : 'came',
    isNew: !model.offline && !opened.has(key) && isNew(chats, { now: model.now, merged }),
    text: stopped ? (shown.stoppedAt ? 'You stopped it.' : 'It was stopped.') : says!.old ? lineOf({ ...says!, old: undefined }) : lineOf({ ...says!, before: undefined, goesOn: undefined }),
    name: p.name,
    by: '',
    project: p.project.name,
    at,
    thing: { kind: 'chat', id: shown.id },
    marks: chats.map((c) => c.id),
    ready: p.ready,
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
    if (t.failed) add(key, { is: 'failed', text: teamText(t), name: '', at: t.lastAt, thing });
    else if (!t.working && t.done && goesOn) add(key, { is: 'came', text: teamText(t), name: '', at: t.lastAt, thing });
  }
  const came = out.filter((x) => x.is === 'came').sort(newest);
  const failed = out.filter((x) => x.is === 'failed').sort(newest);
  const rest = came.slice(PER_CHAT);
  const more = rest.length > 1 ? [outOf(c, { key: `${c.id}:more:${rest[0]!.at}`, is: 'came', isNew: rest.some((x) => x.isNew), text: `${counted(rest.length, 'more result', 'more results')}: ${rest.slice(0, 3).map((x) => x.name || x.text).join(', ')}${rest.length > 3 ? ' and others' : ''}`, name: '', by, project, at: rest[0]!.at, thing: { kind: 'chat', id: c.id } })] : rest;
  const last = stopped.map((a) => a.endedAt!).sort().at(-1);
  const names = stopped.slice(0, 2).map((a) => a.name).join(', ');
  const halted = last ? [outOf(c, { key: `${c.id}:stopped:${last}`, is: 'stopped', isNew: false, text: `${counted(stopped.length, 'agent')} ${stopped.length === 1 ? 'was' : 'were'} stopped`, name: stopped.length > 2 ? `${names} and ${stopped.length - 2} more` : names, by, project, at: last, thing: stopped.length > 1 ? { kind: 'team', chatId: c.id, name: 'Stopped', agentIds: stopped.map((a) => a.id) } : { kind: 'agent', chatId: c.id, agentId: stopped[0]!.id } })] : [];
  return [...failed, ...came.slice(0, PER_CHAT), ...more, ...halted];
}

// "Fault hunt, Find: all 24 are through."
function teamText(t: Team): string {
  const n = t.agents.length;
  const parts = [t.done && (t.done === n ? `all ${n} are through` : `${t.done} of ${n} are through`), t.failed && `${t.failed} failed`, t.stopped && `${t.stopped} ${t.stopped === 1 ? 'was' : 'were'} stopped`, t.working && `${t.working} at work`];
  return `${t.name}: ${parts.filter(Boolean).join(', ')}.`;
}

const newest = (a: { at: string; key: string }, b: { at: string; key: string }) => b.at.localeCompare(a.at) || a.key.localeCompare(b.key);

/* ---------- where each stands ---------- */

const SEEN = 8; // of those he knows, from the last seven days
const SEEN_FOR = 7 * DAY;

// A place in the middle: a piece of work, or, when nobody waits for him, the newest result.
export type Slot = { key: string; piece: Piece; out?: undefined } | { key: string; out: Out; piece?: undefined };
export interface Laid {
  slots: Slot[]; // the chats that wait or work, and those that did when he came in
  out: Out[]; // failed, came, stopped, and those that he has seen
  older: number; // pieces that are not on the page
}
const BIG = 'out:';

// The order is made when he comes in: who waits first, then who spoke last. While he is there a card keeps its place, also when
// its work ends or it begins to ask; who is new stands behind them. was: the keys of the slots as they stood, null when he comes.
export function layOut(pieces: readonly Piece[], was: readonly string[] | null, now: number): Laid {
  const by = new Map(pieces.map((p) => [p.key, p]));
  const outs = pieces.flatMap((p) => [...p.inside, ...(p.out ? [p.out] : [])]);
  const slotOf = (piece: Piece): Slot => ({ key: piece.key, piece });
  const stay = (was ?? []).flatMap((key): Slot[] => {
    const piece = by.get(key);
    const out = key.startsWith(BIG) && outs.find((x) => BIG + x.key === key);
    return piece ? [slotOf(piece)] : out ? [{ key, out }] : [];
  });
  const fresh = pieces.filter((p) => p.is !== 'rests' && !was?.includes(p.key)).sort((a, b) => rank(a) - rank(b) || (a.is === 'waits' ? a.waits[0]!.turn - b.waits[0]!.turn : b.lastAt - a.lastAt));
  let slots = [...stay, ...fresh.map(slotOf)];
  if (!was) {
    const waits = fresh.filter((p) => p.is === 'waits').map(slotOf);
    const works = fresh.filter((p) => p.is === 'works').map(slotOf);
    const big = outs.filter((x) => x.is === 'came' && x.isNew && x.thing.kind !== 'team').sort(newest)[0];
    slots = [...(waits.length ? waits : big ? [{ key: BIG + big.key, out: big }] : []), ...works];
  }
  const there = new Set(slots.map((x) => x.piece));
  const big = new Set(slots.map((x) => x.out?.key));
  const ends = pieces.flatMap((p) => (p.out && !there.has(p) && !big.has(p.out.key) ? [p.out] : []));
  const told = [...pieces.flatMap((p) => p.inside.filter((x) => !big.has(x.key))), ...ends.filter((x) => x.isNew)];
  const seen = ends.filter((x) => !x.isNew && now - Date.parse(x.at) < SEEN_FOR).sort(newest).slice(0, SEEN);
  const fresher = (is: Out['is']) => told.filter((x) => x.is === is && x.isNew).sort(newest);
  const out = [...fresher('failed'), ...fresher('came'), ...[...told.filter((x) => x.is === 'stopped' || !x.isNew), ...seen].sort(newest)];
  const shown = new Set([...out.map((x) => x.key), ...big]);
  return { slots, out, older: pieces.filter((p) => !there.has(p) && !(p.out && shown.has(p.out.key))).length };
}
const rank = (p: Piece): number => (p.is !== 'waits' ? 2 : p.waits.every((w) => w.failed) ? 1 : 0);

/* ---------- what stands under his name ---------- */

// As All projects writes it: 14:05, Yesterday, Friday, 28 Apr.
export function whenOf(at: string | number, now: number): string {
  const then = new Date(at);
  const today = new Date(now);
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((midnight(today) - midnight(then)) / DAY);
  if (days <= 0) return clock(then.toISOString());
  if (days === 1) return 'Yesterday';
  if (days < 7) return then.toLocaleDateString('en', { weekday: 'long' });
  return then.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(then.getFullYear() !== today.getFullYear() && { year: 'numeric' }) });
}

// lookedAt: when he last had the window in front.
export function homeNow(model: Model, pieces: Piece[], lookedAt: string): HomeNow {
  const orders = model.chats.flatMap((c) => (c.words?.asked && !c.words.asked.byChat ? [{ ...c.words.asked, chatId: c.id }] : []));
  const last = orders.sort((a, b) => b.at.localeCompare(a.at))[0];
  const from = Math.max(Date.parse(lookedAt), ...model.chats.map((c) => (c.words?.userAt ? Date.parse(c.words.userAt) : 0)));
  const news = pieces.flatMap((p) => [...p.inside, ...(p.out ? [p.out] : [])]).filter((x) => x.isNew);
  const day = whenOf(Math.min(from, model.now), model.now);
  const since = day === 'Yesterday' ? `yesterday at ${clock(new Date(from).toISOString())}` : day;
  const waiting = pieces.flatMap((p) => p.waits);
  const broken = waiting.filter((w) => w.failed).length;
  const asking = waiting.length - broken;
  const working = pieces.filter((p) => p.is === 'works');
  const busy = model.offline ? [] : model.chats.filter((c) => model.live(c) && isWorking(c));
  return {
    offline: model.offline,
    title: titleOf(model, asking, broken, waiting.filter((w) => !w.failed && w.card.kind === 'question').length === asking, busy.length + working.length > 0),
    lines: model.offline ? ['What stands here is from before. What the chats do now is not known.'] : [broken && asking ? `${counted(broken, 'chat')} ${broken === 1 ? 'does' : 'do'} not go on.` : '', workLine(busy, waiting.length > 0), newsLine(news, from, since, busy.length > 0 || waiting.length > 0), ...accountLines(model)].filter(Boolean),
    order: last ? { text: last.text, at: last.at, chatId: last.chatId } : null,
    since,
    pieces,
    folders: model.ownProjects.length ? null : foundFolders(model),
  };
}

function titleOf(model: Model, asking: number, broken: number, allQuestions: boolean, works: boolean): string {
  if (model.offline) return 'Not connected';
  if (asking) return `${counted(asking, allQuestions ? 'question' : 'chat')} ${asking === 1 ? 'waits' : 'wait'} for you.`;
  if (broken) return `${counted(broken, 'chat')} ${broken === 1 ? 'does' : 'do'} not go on.`;
  return works ? 'Nobody waits for you.' : 'Nobody waits for you, and nobody is at work.';
}

function workLine(busy: readonly Chat[], waits: boolean): string {
  if (!busy.length) return waits ? 'Nobody else is at work.' : '';
  const agents = busy.flatMap((c) => c.agents ?? []).filter((a) => a.state === 'working').length;
  const places = new Set(busy.map((c) => c.projectId)).size;
  return `${counted(busy.length, 'chat')}${agents ? ` and ${agents} ${agents === 1 ? 'agent' : 'agents'}` : ''} ${busy.length + agents === 1 ? 'is' : 'are'} at work${places > 1 ? `, in ${lower(inWords(places))} projects` : ''}.`;
}

function newsLine(news: readonly Out[], from: number, since: string, goesOn: boolean): string {
  const failed = news.filter((x) => x.is === 'failed').length;
  const n = news.length;
  if (!n) return goesOn ? '' : 'You have read everything.';
  if (failed === n) return `${counted(n, 'thing')} failed.`;
  const but = failed ? `, and ${lower(inWords(failed))} of them failed` : '';
  // One from before that he has not opened is new too, so the time would not be true.
  return news.every((x) => Date.parse(x.at) >= from) ? `${counted(n, 'thing')} came out since ${since}${but}.` : `${counted(n, 'result')} ${n === 1 ? 'is' : 'are'} new${but}.`;
}

function accountLines(model: Model): string[] {
  return model.accounts.flatMap((a) => {
    if (a.provider === 'local' || !model.usableAccounts.includes(a)) return [];
    const until = fullUntil(model, a);
    if (until !== null) return [`${a.name} is used up${until ? ` until ${resetTime(until, model.now).replace(/^at /, '')}` : ''}.`];
    const low = limitsText(a, model.limits(a.id), model.now).parts.filter((w) => w.left < LOW_LEFT && (!w.resetsAt || Date.parse(w.resetsAt) > model.now)).sort((x, y) => x.left - y.left)[0];
    return low ? [`${a.name} has ${low.left}% left of its ${low.label === 'week' ? 'week' : '5 hours'}${low.resetsAt ? `, until ${resetTime(low.resetsAt, model.now).replace(/^at /, '')}` : ''}.`] : [];
  });
}
