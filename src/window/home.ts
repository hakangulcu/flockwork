// What the home screen shows, worked out from the model alone: who needs the user and in which order, what is at work, what
// happened since they last looked, and how much of each fits. Home.tsx draws it.
import type { Account, Chat, Id, IsoTime, MergeState, Project, Task, UserQuestion } from '../shared/protocol';
import { accountProblem, usedAccount } from '../shared/protocol';
import { agentsAtWork } from '../shared/describe';
import { presentAgents } from '../shared/says';
import type { Verdict, VerdictKind } from '../shared/verdict';
import { workingAgents } from './agents';
import { accountIsFull, asksThere, clock, failedAgents, fileOf, foundPlace, freeMoveAccount, inputText, isQuiet, isWorking, limitsText, LOW_LEFT, Model, modelIsFull, modelLimitLabel, type Pending, resetTime, saysMore, type Shape, span, stepText, STILL_READING, wantsTo } from './model';
import { literal, textIsAll } from './literal';
import { FAILED, SILENT } from '../shared/says';
import { NEXT } from './state/pages';
import { blockEnds, limitWords, modelUsedUp, paceWords, triesAgain, usedUpNow, usedUpUntil } from './accountWords';
import { asSettings } from './settingsName';
import { agentsText } from './taskFold';
import { needsDetail } from './triage';
import { trustAsk, type TrustAsk } from './trust';
import { isReady, verdictIn } from './verdict';
import { waitsSince } from './waitsSince';

const MIN = 60_000;
const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];
export const inWords = (n: number) => WORDS[n] ?? String(n);
export const counted = (n: number, one: string, many = one + 's') => `${inWords(n)} ${n === 1 ? one : many}`;
const lower = (s: string) => s[0]!.toLowerCase() + s.slice(1);
const ended = (s: string) => (/[.?!…]$/.test(s) ? s : `${s}.`);
const joined = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

// The chats that need the user: the one list behind every count (the title, the top bar, the Dock).
export const needYou = (model: Model): Chat[] => model.chats.filter((c) => model.live(c) && model.needsYou(c));

/* ---------- needs you ---------- */

// What a chat needs, in the order in which they stand: first what one press lets go on. How many of each the line of the rest
// says in these words.
const KINDS = {
  permission: ['permission', 'permissions'],
  question: ['question', 'questions'],
  stuck: ['silent', 'silent'],
  crashed: ['failed', 'failed'],
  limit: ['at its limit', 'at their limit'],
  cut: ['cut off', 'cut off'],
} as const;
type Kind = keyof typeof KINDS;
const ORDER = Object.keys(KINDS) as Kind[];

export interface NeedCard {
  id: Id;
  kind: Kind;
  word: string; // which of them it is: "Wants to run a command"
  head?: string; // the same over the whole request, which has its own line for what leaves the sandbox
  shape: Shape;
  name: string; // with its task: "Coder in Refund flow"
  where: string; // its project, its account, and where it is open
  account: Pick<Account, 'name' | 'look'>;
  text: string; // the reason itself: the command, the question, since when nothing came
  waits: string; // what else it has for the user, and who else is held up
  pending: (Pending & { short: boolean }) | null; // short: the text is all of it, and shows it if there is room
  ask: { requestId: string; questions: UserQuestion[]; raw: string | null } | null;
  trust: TrustAsk | null; // it asks whether its project is trusted, for all chats of that
  screen: boolean; // something else waits in its terminal: only there he can answer it
  since: IsoTime | null; // since when it needs him, if known
  can: 'stop' | 'restart' | null;
  move: { id: Id; name: string } | null; // an account with room, for a chat at its limit
  open: 'Look' | 'Open the chat' | 'See what it asks';
}

const SHORT = 400; // a longer command never fits on a line

function kindOf(model: Model, c: Chat): Kind {
  if (isQuiet(c)) return 'stuck';
  const { open, asks } = model.infoOf(c);
  if (asks.length || asksThere(c) || (c.state === 'asked_you' && !open.length)) return 'question';
  if (open.length || c.state === 'needs_permission' || c.screenWaits) return 'permission';
  if (c.state === 'crashed') return 'crashed';
  if (c.state === 'account_limit') return 'limit';
  return c.needs?.length ? 'question' : 'cut';
}

// Since when it needs them. null: nobody tells.
function neededAt(model: Model, c: Chat, kind: Kind): number | null {
  if (kind === 'stuck') return Date.parse(c.quietSince!);
  if (kind === 'crashed' || kind === 'limit') return Date.parse(c.lastTurnAt ?? c.createdAt);
  return waitsSince(c, kind === 'cut', model.linesOf(c.id));
}
// One that asks since nobody knows when comes after all whose question has a time.
const orderOf = ({ kind, at }: { kind: Kind; at: number | null }): number => (at === null && kind === 'permission' ? ORDER.indexOf('question') + 0.5 : ORDER.indexOf(kind) + (at === null ? 0.5 : 0));

// How many chats go on only once this one does: those that wait for it, those that wait for them, and so on.
function heldUp(model: Model, c: Chat): number {
  const held = new Set<Id>([c.id]);
  for (const r of c.openRequests ?? []) for (const id of r.askers ?? []) if (model.chat(id)) held.add(id);
  for (let before = 0; before !== held.size; ) {
    before = held.size;
    for (const x of model.chats) if (x.state === 'waiting_for_chat' && x.waitingFor && held.has(x.waitingFor)) held.add(x.id);
  }
  return held.size - 1;
}

export function needCards(model: Model, chats: readonly Chat[] = needYou(model)): NeedCard[] {
  return chats
    .map((c) => {
      const kind = kindOf(model, c);
      return { c, kind, held: heldUp(model, c), at: neededAt(model, c, kind) };
    })
    // The trust in a project comes first: all its chats wait for that.
    .sort((a, b) => Number(!!b.c.asksTrust) - Number(!!a.c.asksTrust) || orderOf(a) - orderOf(b) || b.held - a.held || (a.at ?? 0) - (b.at ?? 0) || (a.c.lastTurnAt ?? '').localeCompare(b.c.lastTurnAt ?? '') || a.c.id.localeCompare(b.c.id))
    .map(({ c, kind, held, at }) => cardOf(model, c, kind, held, at));
}

function cardOf(model: Model, c: Chat, kind: Kind, held: number, at: number | null): NeedCard {
  const task = model.task(c.taskId);
  const { name, look } = model.accountOf(c);
  const info = model.infoOf(c);
  // The oldest thing shows. The others are requests, questions, and what it said that it needs.
  const shown = kind === 'permission' ? info.open.length : kind === 'question' ? info.asks.length || (!asksThere(c) && c.state !== 'asked_you' && c.needs?.length) : 0;
  const others = info.open.length + info.asks.length + (c.needs?.length ?? 0) - (shown ? 1 : 0);
  const card: NeedCard = {
    id: c.id,
    kind,
    word: 'Needs you',
    shape: 'waiting',
    name: task ? `${c.name} in ${task.name}` : c.name,
    where: [model.project(c.projectId)?.name, usedAccount(c) && name, openAt(c)].filter(Boolean).join(', '),
    account: { name, look },
    text: '',
    waits: [others > 0 && `And ${lower(inWords(others))} more.`, held > (NEXT ? 1 : 0) && `${counted(held, 'chat')} ${held === 1 ? 'waits' : 'wait'} for this.`].filter(Boolean).join(' '),
    pending: null,
    ask: null,
    trust: null,
    screen: false,
    since: at === null ? null : new Date(at).toISOString(),
    can: null,
    move: null,
    open: 'Open the chat',
  };
  const ours = !c.openElsewhere && !c.found; // what runs outside the app is only shown
  switch (kind) {
    case 'permission': {
      const p = info.open[0];
      if (!p && c.screenWaits) {
        const trust = trustAsk(model, c);
        return { ...card, word: trust ? 'Asks you' : 'Waits in its terminal', text: asSettings(c.screenWaits), trust, screen: !trust, open: 'See what it asks' };
      }
      if (!p) return { ...card, word: 'Wants your permission', text: 'Open it to see for what.' };
      const said = literal(inputText(p.tool, p.input));
      const file = fileOf(p.tool, p.input);
      const wants = (input?: unknown) => `Wants to ${file ? `change ${literal(file.split('/').at(-1)!)}` : wantsTo(p.tool, input)}`;
      return { ...card, word: wants(p.input), head: wants(), text: file ? literal(file.startsWith(`${c.cwd}/`) ? file.slice(c.cwd.length + 1) : file) : said, pending: { ...p, short: textIsAll(p.tool, p.input) && !saysMore(p, c.cwd) && said.length <= SHORT } };
    }
    case 'question': {
      const ask = info.asks[0];
      if (ask) {
        const more = ask.questions.length - 1;
        return { ...card, word: 'Asks a question', text: (ask.questions[0]?.question ?? 'The app could not read it.') + (more > 0 ? ` And ${lower(counted(more, 'more question', 'more questions'))}.` : ''), ask };
      }
      if (asksThere(c)) return { ...card, word: `Waits in ${foundPlace(c)}`, text: `It asked you something ${span(model.now - Date.parse(c.step!.since))} ago. Answer it there.`, open: 'See what it asks' };
      if (c.needs?.length && c.state !== 'asked_you') return { ...card, text: ended(c.needs[0]!.what) };
      return { ...card, word: 'Asks a question', text: info.doing.replace(/^Asked you: /, '') };
    }
    case 'stuck': {
      const last = c.step && stepText(c)!.replace(/^Running (?!a )/, '');
      return {
        ...card,
        word: SILENT,
        shape: 'crashed',
        text: `Nothing new for ${span(model.now - Date.parse(c.quietSince!))}${last ? `, last: ${last === c.step!.text ? lower(last) : last}` : ''}`,
        can: ours ? 'stop' : null,
        open: 'Look',
      };
    }
    case 'crashed':
      return { ...card, word: FAILED, shape: 'crashed', text: needsDetail(model, c).body ?? '', can: ours ? 'restart' : null, open: 'Look' };
    case 'limit': {
      const to = freeMoveAccount(model, c);
      const { says, next } = limitWords(model, c);
      return { ...card, word: 'At its limit', shape: 'limit', text: `${says} ${next}`, move: to && { id: to.id, name: to.name } };
    }
    case 'cut':
      return { ...card, word: 'Cut off', text: 'The app quit in the middle of its turn. Your last message may not have been handled.' };
  }
}

// The line that stands for the rest: "4 more: 3 questions, 1 crashed".
export function foldedText(rest: readonly NeedCard[]): string {
  const of = ORDER.map((kind) => [kind, rest.filter((c) => c.kind === kind).length] as const).filter(([, n]) => n);
  return `${rest.length} more: ${of.map(([kind, n]) => `${n} ${KINDS[kind][n === 1 ? 0 : 1]}`).join(', ')}`;
}

export const MOST_NEEDS = 8; // lines before the rest is folded into one

// The cards on screen. While the user points at them or at what stands below, or writes in one (`held`), nothing moves: a card
// that was answered leaves its place empty (null), also in the list of the rest, and what is new waits at the end of that.
export interface Slots {
  slots: (Id | null)[];
  rest: (Id | null)[];
  folded: boolean; // one line stands for the rest
  all: boolean; // the user asked for all of them
}

export function placeCards(was: Slots, ids: readonly Id[], room: number, all: boolean, held: boolean): Slots {
  if (!held || was.all !== all) {
    const folded = !all && ids.length > room + 1; // a line that stands for one saves no room
    const shown = folded ? room : ids.length;
    return { slots: ids.slice(0, shown), rest: ids.slice(shown), folded, all };
  }
  const still = (id: Id | null) => (id && ids.includes(id) ? id : null);
  const slots = was.slots.map(still);
  const rest = was.rest.map(still);
  return { slots, rest: [...rest, ...ids.filter((id) => !slots.includes(id) && !rest.includes(id))], folded: was.folded, all };
}

// The same for the lines of a list: while it is held, each keeps its place, one that is over says so (`over`), and new ones wait
// (`more`). was: what showed before, null at first.
export function holdRows<T extends { key: string }>(was: readonly T[] | null, now: readonly T[], held: boolean, over: (row: T) => T = (row) => row): { rows: T[]; more: number } {
  if (!held || !was) return { rows: [...now], more: 0 };
  const by = new Map(now.map((r) => [r.key, r]));
  const had = new Set(was.map((r) => r.key));
  return { rows: was.map((r) => by.get(r.key) ?? over(r)), more: now.filter((r) => !had.has(r.key)).length };
}

/* ---------- at work ---------- */

export interface WorkRow {
  key: string;
  name: string;
  where: string; // its project, and where it is open or how many of its chats work
  account: Pick<Account, 'name' | 'look'>;
  state: Shape;
  says: string; // its state in words
  does: string;
  time: string; // for how long
  chatId: Id;
  taskId: Id | null; // it stands for this task
  projectId: Id;
}

// Where a chat is open outside the app: "in your terminal". '' when it is not.
export const openAt = (c: Chat): string => (c.closedAt || !(c.found || c.openElsewhere) ? '' : c.found === 'command' ? 'run by a command' : `in ${foundPlace(c)}`);

// What it does now and for how long. own: the chats at work that the line stands for; all: those that rest too.
function doesNow(model: Model, c: Chat, own: readonly Chat[] = [c], all = own): { does: string; time: string } {
  const agents = own.flatMap(workingAgents);
  const since = agents.length ? agents.map((a) => a.startedAt).sort()[0] : c.step?.since;
  const failed = failedAgents(all);
  const does = agents.length ? agentsAtWork(agents.length) : (stepText(c) ?? (model.does(c) || model.label(c)));
  return { does: `${does}${failed ? `, ${agents.length ? failed : agentsText(failed)} failed` : ''}`, time: since ? span(model.now - Date.parse(since)) : '' };
}

function rowOf(model: Model, c: Chat, more: Partial<WorkRow> = {}): WorkRow {
  const { name, look } = model.accountOf(c);
  const where = [model.project(c.projectId)?.name, openAt(c)].filter(Boolean).join(', ');
  return { key: c.id, name: c.name, where, account: { name, look }, state: model.outcome(c).is, says: model.outcome(c).label, ...doesNow(model, c), chatId: c.id, taskId: null, projectId: c.projectId, ...more };
}

// The chats outside every task that are open and do not need the user. What a command runs is no window of the user's: it is
// here only while it works.
const outsideTasks = (model: Model, chats: readonly Chat[]): Chat[] =>
  chats.filter((c) => ['terminals', 'shared'].includes(model.standsIn(c)) && !c.closedAt && !model.needsYou(c) && (c.found !== 'command' || isWorking(c)));
const RESTS: readonly Shape[] = ['done', 'new', 'unread', 'paused', 'offline'];

// One line for each task in which a chat works that does not need the user, in the order of the projects, and then the chats
// outside a task: those at work, and those that wait for something else than the user.
export function atWork(model: Model, chats: readonly Chat[]): WorkRow[] {
  const working = chats.filter((c) => model.atWork(c));
  const order = new Map(model.projects.map((p, i) => [p.id, i]));
  const tasks = model.tasks.filter((t) => t.status === 'open').sort((a, b) => (order.get(a.projectId) ?? 0) - (order.get(b.projectId) ?? 0));
  const rows = tasks.flatMap((t): WorkRow[] => {
    const own = working.filter((c) => model.standsIn(c) === t.id);
    if (!own.length) return [];
    const shown = own.reduce((a, b) => (workingAgents(b).length - workingAgents(a).length || Number(b.isCoder) - Number(a.isCoder)) > 0 ? b : a);
    const where = [model.project(t.projectId)?.name, own.length > 1 && `${own.length} chats work`].filter(Boolean).join(', ');
    return [rowOf(model, shown, { key: `t:${t.id}`, name: t.name, where, taskId: t.id, ...doesNow(model, shown, own, chats.filter((c) => c.taskId === t.id)) })];
  });
  const alone = outsideTasks(model, chats).filter((c) => !RESTS.includes(model.dot(c)));
  return [...rows, ...[...alone.filter(isWorking), ...alone.filter((c) => !isWorking(c))].map((c) => rowOf(model, c))];
}

// The others outside a task: in one folded line, the last one first.
export function quietChats(model: Model, chats: readonly Chat[]): { rows: WorkRow[]; text: string } {
  const last = (c: Chat) => Date.parse(c.lastTurnAt ?? c.createdAt);
  const quiet = outsideTasks(model, chats).filter((c) => RESTS.includes(model.dot(c))).sort((a, b) => last(b) - last(a));
  if (!quiet.length) return { rows: [], text: '' };
  const rows = quiet.map((c) => rowOf(model, c, { does: model.offline ? 'Not known' : model.problem([c]) ? model.outcome(c).label : c.lastTurnAt ? 'Quiet' : model.label(c), time: c.lastTurnAt && !model.offline ? span(model.now - last(c)) : '' }));
  const problems = quiet.filter((c) => model.problem([c])).length;
  return { rows, text: model.offline ? `${counted(quiet.length, 'chat')} outside the tasks` : `${counted(quiet.length, 'quiet chat')}, the last one ${span(model.now - last(quiet[0]!))} ago${problems ? `, ${lower(inWords(problems))} with a problem` : ''}` };
}

/* ---------- ready to merge ---------- */

// Tasks whose branch may be ready, and that no other chat is still at, each with a key that changes whenever git could say something else about it.
export function mergeAsks(model: Model): { taskId: Id; key: string }[] {
  return model.tasks.flatMap((t) => (t.pair ? [] : mergeAsk(model, t)));
}
// The same of one task, also of one of two: that is never ready to merge, but it can be all committed.
export function mergeAsk(model: Model, t: Task): { taskId: Id; key: string }[] {
  if (t.status !== 'open' || !t.branch || !t.worktreePath || t.merged || t.waitsFor?.length || model.offline) return [];
  const own = model.chats.filter((c) => c.taskId === t.id);
  const coder = own.find((c) => c.id === t.coderChatId);
  if (!coder?.lastTurnAt || !atRest(coder) || own.some(isWorking)) return [];
  // The base went on with another task of the project: what git said is from before that. One of two is never ready to merge, and the
  // earlier look goes on as it was.
  const wentOn = NEXT && !t.pair ? model.tasks.reduce((last, x) => (x.projectId === t.projectId && x.merged && x.merged.at > last ? x.merged.at : last), '') : '';
  return [{ taskId: t.id, key: [t.id, coder.lastTurnAt, coder.state, t.codeBranch, t.log.length].join(' ') + (wentOn && BASE_AT + wentOn) }];
}
const BASE_AT = ' base ';
export const withoutBase = (key: string): string => key.split(BASE_AT)[0]!; // what is the same until somebody works on the task itself
// What of it the verdict weighs. error: git could not say.
export type GitSaid = Pick<MergeState, 'step' | 'way'> & Partial<Pick<MergeState, 'conflicts' | 'blocker' | 'running' | 'base' | 'link' | 'at'>> & { error?: true };
export type Merges = ReadonlyMap<string, GitSaid & { again?: number }>; // by the key above; again: ask once more at that time, as git could not say, or it was ready and that can change

// The next one to ask git about, and when to look again when there is none now.
export function nextMerge(asks: readonly { taskId: Id; key: string }[], known: Merges | null, now: number): { ask: { taskId: Id; key: string } | undefined; at: number | null } {
  const again = asks.flatMap((a) => known?.get(a.key)?.again ?? []);
  const at = again.length ? Math.min(...again) : null;
  // The one that waits longest first: a question that goes on is not dropped for the next one.
  return { ask: asks.find((a) => !known?.has(a.key)) ?? (at !== null && at <= now ? asks.find((a) => known!.get(a.key)!.again === at) : undefined), at };
}

export interface ReadyTask {
  taskId: Id;
  projectId: Id;
  name: string;
  push: boolean; // its project has a remote: the app pushes the branch, and the merge is done there
  verdict: Verdict; // git has nothing against it, but something else can
}
const weighed = (model: Model, merges: Merges): { t: Task; m: GitSaid; verdict: Verdict }[] => {
  const before = new Map([...merges].map(([key, m]) => [withoutBase(key), m])); // stands until git has said it again
  return mergeAsks(model).flatMap(({ taskId, key }) => {
    const m = merges.get(key) ?? before.get(withoutBase(key));
    const t = model.task(taskId)!;
    return m ? [{ t, m, verdict: verdictIn(model, t, m.error ? 'error' : m) }] : [];
  });
};
export const readyTasks = (model: Model, merges: Merges): ReadyTask[] =>
  weighed(model, merges).flatMap(({ t, m, verdict }) => (m.step === 'ready' ? [{ taskId: t.id, projectId: t.projectId, name: t.name, push: m.way === 'push', verdict }] : []));

// The verdict on it, for a row that says already who asks, works, failed or cannot go on: then nothing.
const ROW_SAYS: readonly VerdictKind[] = ['asks', 'failed', 'cut', 'works', 'limit', 'silent'];
export const readyWords = (r: ReadyTask | null | undefined): string => (r && !ROW_SAYS.includes(r.verdict.kind) ? r.verdict.words : '');
// Of every task that rests, also one that is not ready. Nothing where there is nothing to merge, or git has not said it.
const NO_NEWS: readonly VerdictKind[] = [...ROW_SAYS, 'runs', 'merged', 'finished', 'empty', 'unknown', 'reading'];
export const verdictsOf = (model: Model, merges: Merges): Map<Id, Verdict> => new Map(weighed(model, merges).flatMap(({ t, verdict }) => (NO_NEWS.includes(verdict.kind) ? [] : [[t.id, verdict] as const])));
export function readyText(ready: readonly ReadyTask[]): string {
  const push = ready.filter((r) => r.push).length;
  const merge = ready.length - push;
  if (merge && push) return `${counted(merge, 'task')} ${merge === 1 ? 'is' : 'are'} ready to merge, and ${lower(inWords(push))} to push`;
  return `${counted(ready.length, 'task')} ${ready.length === 1 ? 'is' : 'are'} ready to ${push ? 'push' : 'merge'}`;
}

/* ---------- since the last look ---------- */

export interface SinceRow {
  key: string;
  sign: 'done' | 'problem' | 'moved' | 'failed';
  name: string;
  project: string;
  text: string;
  at: string;
  act: 'Review' | 'Open' | 'Look' | null;
  chatId: Id | null;
  taskId: Id | null;
  projectId: Id;
  trail: Id | null; // the chat whose last order tells what happened, for work that ended or failed
}

const atRest = (c: Chat) => (c.state === 'idle' || c.state === 'finished_unread') && !workingAgents(c).length;

// The facts are in the state itself: when a turn, an agent or a merge ended, and when a chat changed its account. What a
// later turn overtook is not news any more.
export function sinceLook(model: Model, chats: readonly Chat[], since: string, ready: readonly ReadyTask[]): SinceRow[] {
  const from = Date.parse(since);
  const news = (at: string | null | undefined): at is string => !!at && Date.parse(at) > from;
  const rows: SinceRow[] = [];
  const told = new Set<Id>(); // chats whose failed agents a line of ended work has
  const row = (key: string, sign: SinceRow['sign'], c: Chat, text: string, at: string, act: SinceRow['act']) => rows.push({ key: `${key}:${c.id}`, sign, name: model.task(c.taskId)?.name ?? c.name, project: model.project(c.projectId)?.name ?? '', text, at, act, chatId: c.id, taskId: null, projectId: c.projectId, trail: sign === 'moved' ? null : c.id });

  for (const t of model.tasks) {
    if (t.status !== 'open' && t.status !== 'done') continue;
    const of = { name: t.name, project: model.project(t.projectId)?.name ?? '', chatId: null, taskId: t.id, projectId: t.projectId, trail: null };
    if (news(t.merged?.at)) rows.push({ key: `merged:${t.id}`, sign: 'done', ...of, text: `Merged into ${t.baseBranch}`, at: t.merged.at, act: null });
    if (t.status !== 'open' || t.merged) continue;
    const own = model.chats.filter((c) => c.taskId === t.id && !c.found);
    const last = own.filter((c) => atRest(c) && c.lastTurnAt).sort((a, b) => a.lastTurnAt!.localeCompare(b.lastTurnAt!)).at(-1);
    if (!last || !news(last.lastTurnAt) || own.some((c) => (!atRest(c) && c.state !== 'stopped') || model.needsYou(c))) continue;
    const r = ready.find((x) => x.taskId === t.id);
    const problem = model.problem(own);
    if (problem) for (const c of own) told.add(c.id);
    const text = r ? r.verdict.words : problem ? `Done, ${problem}` : 'Finished';
    rows.push({ key: `ended:${t.id}`, sign: problem ? 'problem' : 'done', ...of, text, at: last.lastTurnAt, trail: last.id, act: r ? 'Review' : problem ? 'Look' : 'Open' });
  }
  for (const c of chats) {
    if ((!c.taskId || c.found) && c.found !== 'command' && atRest(c) && news(c.lastTurnAt) && !model.needsYou(c)) {
      const problem = model.problem([c]);
      if (problem) told.add(c.id);
      row('ended', problem ? 'problem' : 'done', c, problem ? `Done, ${problem}` : 'Finished', c.lastTurnAt, problem ? 'Look' : 'Open');
    }
    if (c.moved?.why === 'limit' && news(c.moved.at)) row('moved', 'moved', c, `${model.account(c.moved.fromAccountId).name} was used up, it went on in ${model.account(c.accountId).name}`, c.moved.at, null);
    const present = presentAgents(c);
    const failed = present.filter((a) => a.state === 'failed' && news(a.endedAt));
    if (failed.length && !told.has(c.id)) row('agents', 'failed', c, `${failed.length} of ${present.length} agents failed${isWorking(c) ? ', the chat went on' : ''}`, failed.map((a) => a.endedAt!).sort().at(-1)!, 'Look');
    const broke = c.state === 'crashed' ? (model.linesOf(c.id).findLast((e) => e.item.type === 'error')?.at ?? c.lastTurnAt) : null;
    if (news(broke)) row('crashed', 'failed', c, FAILED, broke, 'Look');
  }
  return rows.sort((a, b) => b.at.localeCompare(a.at) || a.key.localeCompare(b.key));
}

/* ---------- what is left ---------- */

export interface Left {
  id: Id;
  account: Pick<Account, 'name' | 'look'>;
  windows: { left: number; what: string; resets: string; low: boolean }[]; // the week first
  pace: string[]; // which of them will be used up before it resets
  note: string; // why there is no number, or since when it is old
}

const weekday = (iso: string, now: number) => {
  const days = (Date.parse(iso) - now) / 86_400_000;
  return days > 1 && days < 6 ? new Date(iso).toLocaleDateString('en', { weekday: 'long' }) : resetTime(iso, now);
};

export function whatIsLeft(model: Model): Left[] {
  return model.accounts.map((a) => {
    const of = { id: a.id, account: { name: a.name, look: a.look }, pace: [] };
    const problem = accountProblem(a);
    if (problem) return { ...of, windows: [], note: `${problem.what[0]!.toUpperCase()}${problem.what.slice(1)}.` };
    if (a.provider === 'local') return { ...of, windows: [], note: 'Runs on your own machine, without a limit.' };
    const l = model.limits(a.id);
    const text = limitsText(a, l, model.now);
    const windows = text.parts.map((x) => ({ left: x.left, what: x.label === 'week' ? 'left this week' : 'left of its 5 hours', resets: x.resetsAt ? `resets ${weekday(x.resetsAt, model.now)}` : '', low: x.left < LOW_LEFT })).reverse();
    // Its CLI refused a turn, whatever the last numbers say.
    const blocked = l?.blockedUntil && Date.parse(l.blockedUntil) > model.now && windows.every((w) => w.left > 0) ? [`U${usedUpUntil(blockEnds(l), model.now).slice(1)}.`, triesAgain(model, a)] : [];
    const models = Object.keys(l?.models ?? {}).filter((k) => modelIsFull(l, k, model.now)).flatMap((k) => [modelUsedUp(model, a, k).says, triesAgain(model, a, k)]);
    const none = text.none?.startsWith('limit not known') ? 'Not known yet: it says so with its next turn.' : text.none ? 'It does not say how much is left.' : '';
    return { ...of, windows, pace: paceWords(model, a).map((p) => p.says), note: [none, ...blocked, ...models, text.asOf ? `As of ${clock(text.asOf, model.now)}.` : ''].filter(Boolean).join(' ') };
  });
}

/* ---------- the title and the line under it ---------- */

export function fullUntil(model: Model, a: Account): string | null {
  const l = model.limits(a.id);
  if (!l || !accountIsFull(l, model.now)) return null;
  const ends = [blockEnds(l), ...[l.fiveHour, l.weekly].flatMap((w) => (w && w.usedPct >= 100 ? [w.resetsAt] : []))].filter((x): x is string => !!x && Date.parse(x) > model.now);
  return ends.sort().at(-1) ?? '';
}

const STALE = 6 * 60 * MIN; // an older reading says how much was left, not how much there is

// The windows of its limits that go on now, as far as the last reading knows.
const windowsNow = (model: Model, a: Account) => limitsText(a, model.limits(a.id), model.now).parts;

// Nothing says that it cannot be used now, or soon not any more.
function hasRoom(model: Model, a: Account): boolean {
  const l = model.limits(a.id);
  if (!l || !model.usableAccounts.includes(a) || accountIsFull(l, model.now) || l.reported === false || !(l.fiveHour || l.weekly)) return false;
  const windows = windowsNow(model, a);
  return windows.every((w) => w.left >= LOW_LEFT) && !paceWords(model, a).length && (!windows.length || model.now - Date.parse(l.updatedAt) <= STALE);
}

// What goes on: how many chats work, and what the user should know about the accounts.
export function sentence(model: Model, chats: readonly Chat[], needs: number, since: string): string {
  if (model.offline) return '';
  const works = chats.filter((c) => model.atWork(c));
  const places = new Set(works.map((c) => c.projectId)).size;
  const used = model.accounts.filter((a) => a.provider !== 'local');
  const room = used.length > 1 && used.every((a) => hasRoom(model, a));
  const goesOn = model.app.readsOpenChats ? `${STILL_READING}.` : `${works.length ? counted(works.length, 'chat') : needs ? 'Nothing else' : 'Nothing'} ${works.length > 1 ? 'are' : 'is'} at work${places > 1 ? ` in ${places} projects` : ''}${room ? ', and every account has room' : ''}.`;
  const low = used.flatMap((a) => {
    const windows = model.usableAccounts.includes(a) && fullUntil(model, a) === null ? windowsNow(model, a).filter((w) => w.left < LOW_LEFT) : [];
    const said = windows.map((w, i) => `${w.left}% of its ${w.label === 'week' ? 'week' : '5 hours'}${i ? '' : ' left'}${w.resetsAt ? ` (resets ${resetTime(w.resetsAt, model.now)})` : ''}`);
    return said.length ? [`${a.name} has ${joined(said)}.`] : [];
  });
  return [goesOn, fullOrMoved(model, chats, since), ...low].filter(Boolean).join(' ');
}

// An account is used up, or a chat went on in another one because of that.
function fullOrMoved(model: Model, chats: readonly Chat[], since: string): string {
  const moved = chats.filter((c) => c.moved?.why === 'limit' && model.live(c));
  const went = (list: Chat[]) => {
    const to = [...new Set(list.map((c) => model.account(c.accountId).name))];
    return `${lower(counted(list.length, 'chat'))} went on in ${joined(to)}`;
  };
  const full = model.accounts.flatMap((a) => {
    const says = usedUpNow(model, a);
    return says ? [{ a, says }] : [];
  });
  if (full.length === 1) {
    const { a, says } = full[0]!;
    const from = moved.filter((c) => c.moved!.fromAccountId === a.id && model.now - Date.parse(c.moved!.at) < 24 * 60 * MIN);
    return `${a.name} is ${says}${from.length ? `, so ${went(from)}` : ''}.`;
  }
  if (full.length) return `${joined(full.map((x) => x.a.name))} are used up.`;
  const lately = moved.filter((c) => Date.parse(c.moved!.at) > Date.parse(since));
  if (lately.length) {
    const said = went(lately);
    return `${said[0]!.toUpperCase()}${said.slice(1)}, because ${joined([...new Set(lately.map((c) => model.account(c.moved!.fromAccountId).name))])} was used up.`;
  }
  return '';
}

/* ---------- the first start ---------- */

export interface FoundFolder {
  project: Project;
  chats: WorkRow[];
}

// The open chats that the app found, by folder: the one with the most first.
export function foundFolders(model: Model): FoundFolder[] {
  return model.projects
    .filter((p) => p.found)
    .map((project) => ({
      project,
      chats: model.chats
        .filter((c) => c.projectId === project.id && model.standsIn(c) === 'terminals' && !c.closedAt && c.found !== 'command')
        .map((c) => rowOf(model, c, asksThere(c) ? { does: `Asks you in ${foundPlace(c)}` } : RESTS.includes(model.dot(c)) && c.lastTurnAt ? { does: `Quiet for ${span(model.now - Date.parse(c.lastTurnAt))}` } : {})),
    }))
    .filter((f) => f.chats.length)
    .sort((a, b) => b.chats.length - a.chats.length);
}

/* ---------- all of it ---------- */

export interface HomeState {
  title: string;
  line: string;
  needs: NeedCard[];
  work: WorkRow[];
  quiet: { rows: WorkRow[]; text: string };
  open: boolean; // a chat or task is open here, at work or not
  ready: ReadyTask[];
  since: SinceRow[];
  left: Left[];
  folders: FoundFolder[] | null; // the user has no project yet
}

// Always about all projects: one alone has its tab.
export function homeOf(model: Model, merges: Merges, since: string): HomeState {
  const needs = needCards(model, needYou(model));
  const chats = model.chats.filter((c) => model.live(c));
  const ready = readyTasks(model, merges);
  return {
    title: model.offline ? 'Not connected' : needs.length ? `${counted(needs.length, 'chat')} ${needs.length === 1 ? 'needs' : 'need'} you` : 'Nothing needs you',
    line: sentence(model, chats, needs.length, since),
    needs,
    work: atWork(model, chats),
    quiet: quietChats(model, chats),
    open: chats.length > 0 || model.tasks.some((t) => t.status === 'open' || t.status === 'suggested'),
    ready: ready.filter(isReady),
    since: sinceLook(model, chats, since, ready),
    left: whatIsLeft(model),
    folders: model.ownProjects.length ? null : foundFolders(model),
  };
}

// The new value with every part of the old one that is the same, so that a part of the screen whose data did not change is
// not drawn again.
export function share<T>(was: T, now: T): T {
  if (Object.is(was, now) || typeof was !== 'object' || typeof now !== 'object' || !was || !now || Array.isArray(was) !== Array.isArray(now)) return now;
  const a = was as Record<string, unknown>;
  const b = now as Record<string, unknown>;
  const keys = Object.keys(b);
  let same = keys.length === Object.keys(a).length;
  const next = (Array.isArray(now) ? [] : {}) as Record<string, unknown>;
  for (const k of keys) {
    next[k] = share(a[k], b[k]);
    if (!Object.is(next[k], a[k]) || !(k in a)) same = false;
  }
  return (same ? was : next) as T;
}
