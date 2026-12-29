// What went to and from the chat that led the work on a pushed branch, for the two questions of unheard.ts: the user's words, its words to
// him, the orders to its agents, their reports and whose commands count. A task says which chats are its own; a branch does not. Where an agent
// worked is told by what it did, not by what its order mentions (placeOf). Most orders name no branch, as it is made later. In doubt the model
// gets the order and the report, and is told so: only what shows that it worked elsewhere hides an agent.
import type { Chat, Id, IsoTime, Task, TranscriptItem } from '../shared/protocol.js';
import { isShell, ranIn, toolArgs } from '../shared/request.js';
import { ChatReader } from '../shared/sayings.js';
import { askedAtEnd } from '../shared/sentence.js';
import { fold } from '../shared/text.js';
import { callKind } from '../shared/trail.js';
import { isPeerNote } from './adapters/claude-history.js';
import { slashName } from './adapters/common.js';
import type { WholeCall } from './adapters/claude-whole.js';
import { SMALL_COMMANDS } from './handover.js';
import { gitDoes } from './record.js';
import { newReports, pauses, type Said, SayingsIn } from './sayings.js';
import type { Store } from './store.js';
import type { HeardReport, ToldWords } from './unheard.js';
import { TaskNames } from './unheard-about.js';
import { type Commands, namesBranch, ONE_WORD, pushesTo } from './unheard-commands.js';
import type { Away, Beside, Order, Takes, Whose } from './unheard-done.js';
import { realParent } from './worktrees.js';

const CUT = 4_000; // letters: so much of a text the app keeps of a call that ran outside
const SHORT = 200; // letters: "yes, do that" began nothing by itself: what it agrees to stands before it
const BACK = { steps: 5, ms: 12 * 3_600_000 };
const SHOWS = new Set(['AskUserQuestion', 'ExitPlanMode']); // what a chat outside the app shows him by a tool
const CREATES = /\bgh\s+pr\s+create\b/;

export interface Named {
  branch: string;
  folder: string | null; // where it is checked out
  commit: string;
  pull: number | null;
  here?: boolean; // git has it only on this Mac: it can be this one under another name
  follows?: string | null; // the pushed branch that git compares it with, when that one is not here under its own name
  seen?: boolean; // git has it on no remote any more, but the app knows that it was pushed
  pushedAt?: IsoTime; // last, as far as that is known
  pushes?: readonly Pusher[]; // of this branch, as far as the app knows them, by the same lead or for it
}
export interface Pusher {
  chat: Chat;
  agent: string | null; // the call that started the agent that did it
  at: IsoTime;
}
export interface BranchWork {
  began: IsoTime;
  asked: { at: IsoTime; text: string }[];
  orders: Order[];
  reports: HeardReport[];
  told: ToldWords[];
  whose: Whose[];
  agents: ReadonlySet<string>; // of the lead, that worked for this branch
  helpers: ReadonlySet<string>; // and those that no order says it of, but that worked for it, or may have
  beside: Beside | null; // the other branches of the same work. Null: the app knows of none
  away: Away | null; // of a branch alone: what is not shown, as it is of agents whose order names something else
  pull: number | null;
}
// The calls as the CLI's own file has them. agent: the CLI's id.
export type Whole = (chat: Chat, agent: string | null, callIds: readonly string[], since?: number) => Promise<Map<string, WholeCall>>;
type Call = Extract<TranscriptItem, { type: 'tool_call' }>;

export const isCut = (x: unknown): boolean => (typeof x === 'string' ? x.length >= CUT && x.endsWith('…') : !!x && typeof x === 'object' && Object.values(x).some(isCut));
const idOf = (branch: string): Id => `refs/heads/${branch}`;
// How a folder stands in a text for the branch that is checked out there.
const folderOf = (branch: string | null): string => (branch ? `\u0001${branch}\u0001` : '\u0001');
// pushedAs: of a branch that is only here, the names under which it was pushed. Then it stands for these.
type PushedAs = ReadonlyMap<string, ReadonlySet<string>>;
const namesOf = (all: readonly Named[], pushedAs: PushedAs, tasks: readonly Task[] = []): TaskNames => {
  const named = all.flatMap(({ branch, pull }) => {
    const as = [...(pushedAs.get(branch) ?? [])];
    return (as.length ? as : [branch]).map((of) => ({ id: idOf(of), name: '', baseBranch: '', branch: ONE_WORD.test(branch) ? null : branch, worktreePath: folderOf(branch), ...(pull ? { pull: { number: pull } } : {}) }) as unknown as Task);
  });
  return new TaskNames([...named, ...tasks.map((t) => ({ ...t, name: '' }))], []);
};
const PULLS = /\b(?:pull request #?|pr #?|pull\/)(\d+)\b/gi; // a bare #12 is one only when the app knows it
// The name of a task can be words like any other: it counts in quote marks.
const inQuotes = (text: string): string => fold(text).replace(/["'`“”„‘’«»]+/g, '"');

function shown({ name, input }: Call): string {
  const args = toolArgs(input);
  if (name === 'ExitPlanMode') return typeof args.plan === 'string' ? args.plan : '';
  const asks = (Array.isArray(args.questions) ? args.questions : []) as { question?: unknown; options?: { label?: unknown; description?: unknown }[] }[];
  return asks.flatMap((q) => [q?.question, ...(Array.isArray(q?.options) ? q.options.map((o) => `- ${o?.label ?? ''}: ${o?.description ?? ''}`) : [])]).filter(Boolean).join('\n');
}

interface Ran {
  command: string;
  agent: string | null;
  at: IsoTime;
}

// Which of his words began a work that the lead gave out at this time. -1: none is known.
function beginningOf(his: readonly Pick<Said, 'at' | 'text'>[], work: IsoTime): number {
  let start = his.findLastIndex((s) => s.at <= work);
  for (let n = 0; n < BACK.steps && start > 0 && his[start]!.text.length < SHORT && Date.parse(his[start]!.at) - Date.parse(his[start - 1]!.at) < BACK.ms; n++) start--;
  return start;
}
const isHis = (s: Pick<Said, 'kind' | 'from' | 'tool' | 'text'>): boolean => s.kind === 'order' && s.from === 'user' && s.tool !== 'shell' && !!s.text.trim();

// When the lead gave out the work that an order to one of its agents is of: that agent may have got it from another one.
class Orders {
  private readonly to = new Map<string, { at: IsoTime; from: IsoTime }[]>();
  add(to: string, from: string | null, at: IsoTime): void {
    this.to.set(to, [...(this.to.get(to) ?? []), { at, from: this.startOf(from, at) }]);
  }
  startOf(agent: string | null, at: IsoTime): IsoTime {
    return (agent && this.to.get(agent)?.findLast((o) => o.at <= at)?.from) || at;
  }
  count(agent: string): number | undefined {
    return this.to.get(agent)?.length;
  }
}

// The user's message that led to a push. '': none is known.
export async function orderBehind(store: Store, lead: Chat, by: Pusher, since: IsoTime): Promise<IsoTime> {
  const source = new SayingsIn(store);
  const reader = source.reader(lead.id);
  const pause = pauses();
  const his: Said[] = [];
  const orders = new Orders();
  for (let after: number | null = 0; after !== null; await pause()) {
    const page = source.page(lead.id, after, since);
    for (const e of page.events) {
      const s = reader.read(e);
      if (s && isHis(s as Said)) his.push(s as Said);
      else if (s?.kind === 'order' && typeof s.from !== 'string' && s.to && typeof s.to !== 'string' && s.to.agent) orders.add(s.to.agent, s.from.agent ?? null, s.at);
    }
    after = page.to;
  }
  const given = by.chat.id === lead.id ? orders.startOf(by.agent, by.at) : (source.sent(lead.id, since).findLast((m) => m.to === by.chat.id && m.at <= by.at)?.at ?? by.at);
  return his[beginningOf(his, given)]?.at ?? '';
}

// To whom the lead speaks at a line, by who began the turn. him: the user did. other: another chat did, and what it says there it says to that
// one. A turn that the report of an agent begins is for whoever the turn was for in which that agent got its order. null: the app does not know,
// or it can be to both: the app began it, a command in the background or nothing that is written down, a chat came back that it had given work
// itself, another one wrote into a turn that ran, or agents of two turns reported. Only 'him' takes a finding away that it was given to tell him;
// only 'other' keeps its words from counting as told, or he would be shown what he has read.
export type SpeaksTo = 'him' | 'other' | null;
// The message that began a turn. by: the other chat, where it is known.
interface Cause {
  to: SpeaksTo;
  by?: Id;
}
const UNKNOWN: Cause = { to: null };
const both = (a: Cause, b: Cause): Cause => (a === b || (a.to === 'him' && b.to === 'him') ? a : UNKNOWN);
const TO_CHAT = /^(?:SendMessage|send_message)$|__(?:tell|ask)$/;

export async function turnsOf(store: Store, lead: Chat, since: IsoTime): Promise<(seq: number) => SpeaksTo> {
  const source = new SayingsIn(store);
  const reader = new ChatReader(lead.id); // an agent from before that is not looked up: for whom it works stays unknown
  const pause = pauses();
  const sent = source.sent(lead.id, since).filter((m) => m.kind !== 'answer' && m.kind !== 'note');
  const got = source.got(lead.id, since, '9');
  const turns: { seq: number; at: IsoTime; of: Cause }[] = [];
  const wrote: { at: IsoTime; text: string; of: Cause }[] = []; // to other chats, which can read it much later
  const causes = new Map<Id, Cause>(); // of the turns in which these messages were written
  const sentIn = (m: (typeof sent)[number]): Cause => {
    const known = causes.get(m.id);
    if (known) return known;
    const { of } = wrote.findLast((w) => w.at <= m.at && w.text.includes(m.text.trim().slice(0, SHORT))) ?? turns.findLast((t) => t.at <= m.at) ?? { of: UNKNOWN };
    causes.set(m.id, of);
    return of;
  };
  // What it wrote to a chat in a turn that this one began is an answer, and gives it no work.
  const gave = (to: Id | undefined, at: IsoTime): boolean => sent.some((m) => m.to === to && m.at <= at && !(sentIn(m).to === 'other' && sentIn(m).by === to));
  const causeOf = (item: TranscriptItem, at: IsoTime): Cause => {
    // Outside the app the line of a message is a note, without its sender.
    const m = item.type !== 'user_text' ? got.findLast((x) => x.at <= at && item.type === 'note' && item.text.includes(x.text.slice(0, SHORT))) : item.messageId ? store.getMessage(item.messageId) : undefined;
    const by = item.type === 'user_text' ? item.from : m?.from;
    return by !== 'app' && (m?.kind === 'ask' || !gave(by, at)) ? { to: 'other', ...(by ? { by } : {}) } : UNKNOWN;
  };
  const agents = new Map<string, Cause>(); // of the turn in which each got its order
  const busy = new Set<string>(); // which of them did not report yet
  const returned = new Set<string>(); // calls with a result: an agent that reports after that ran in the background
  const shown = new Set<number>(); // what it asks him or shows him he sees, whoever began the turn
  // woken: a report began the turn. reported: while the turn ran, and that can begin the next one. may: that one, before it is seen to run
  let [runs, woken, may] = [false, false, false];
  let reported: Cause | null = null;
  for (let after: number | null = 0; after !== null; await pause()) {
    const page = source.page(lead.id, after, since);
    for (const e of page.events) {
      const { item, seq, at } = e;
      const now = turns.at(-1)?.of ?? UNKNOWN;
      const begin = (of: Cause) => void turns.push({ seq, at, of });
      const s = reader.read(e);
      const by = s && typeof s.from !== 'string' && s.from.agent ? (agents.get(s.from.agent) ?? UNKNOWN) : now;
      if (s?.kind === 'order' && s.to && typeof s.to !== 'string' && s.to.agent) {
        const { agent } = s.to;
        agents.set(agent, busy.has(agent) ? both(agents.get(agent)!, by) : by);
        busy.add(agent);
      } else if (s?.kind === 'call' && s.tool && TO_CHAT.test(s.tool)) wrote.push({ at, text: s.text, of: by });

      const ended = item.type === 'turn_end';
      if (item.type === 'user_text' || isPeerNote(item)) {
        if (item.type === 'user_text' && item.from === 'user') {
          begin({ to: 'him' });
          // He is there now: what an agent of another chat reports from here on, he can be told too.
          for (const [agent, of] of agents) if (of.to === 'other') agents.set(agent, UNKNOWN);
        } else if (!runs) begin(causeOf(item, at));
        else if (now.to !== 'other') begin(UNKNOWN);
        [runs, woken, may, reported] = [true, false, false, null];
      } else if (ended || (item.type === 'assistant_text' && !item.goesOn && ranOutside(lead, seq))) {
        // What ran outside has no end of a turn but its last words. Behind those of a turn of his nobody knows more than before.
        if (ended || ((runs || may) && (reported || now.to === 'other'))) begin(reported ?? UNKNOWN);
        [runs, woken, may, reported] = [false, false, !!reported, null];
      } else if (item.type === 'subagent' && item.status === 'started') {
        // One whose order is not known as such, as of a workflow.
        const { callId, by: parent } = reader.agent(item.callId, seq);
        if (!agents.has(callId)) agents.set(callId, parent ? (agents.get(parent) ?? UNKNOWN) : now);
      } else if (item.type === 'subagent' && (item.status === 'done' || item.status === 'failed')) {
        const { callId } = reader.agent(item.callId, seq);
        const of = agents.get(callId) ?? UNKNOWN;
        busy.delete(callId);
        if (!runs) {
          begin(may ? both(now, of) : of);
          [runs, woken, may] = [true, true, false];
        } else {
          // What the lead says from here on can be about this one too. A turn that he began himself stays his.
          if (now.to === 'other' || woken) begin(both(now, of));
          if (of.to === 'him' || returned.has(item.callId)) reported = reported ? both(reported, of) : of;
        }
      } else if (item.type === 'tool_call' && !item.subagentOf && ranOutside(lead, seq)) [runs, woken, may] = [true, woken || may, false];
      else if (item.type === 'tool_result') returned.add(item.callId);
      if (now.to === 'other' && item.type !== 'assistant_text') shown.add(seq);
    }
    after = page.to;
  }
  return (seq) => ((to) => (to === 'other' && shown.has(seq) ? null : to))(turns.findLast((t) => t.seq < seq)?.of.to ?? null);
}

// Did it say something to him since then, in a turn that was for him?
export async function spokeSince(store: Store, lead: Chat, since: IsoTime, forHim: (seq: number) => boolean): Promise<boolean> {
  const source = new SayingsIn(store);
  const pause = pauses();
  // Also in the same moment.
  for (let after: number | null = source.lastUpTo(lead.id, new Date(Date.parse(since) - 1).toISOString()); after !== null; await pause()) {
    const page = source.page(lead.id, after, since);
    if (page.events.some(({ item, seq }) => forHim(seq) && ((item.type === 'assistant_text' && !!item.text.trim()) || item.type === 'question' || (item.type === 'tool_call' && !item.subagentOf && SHOWS.has(item.name) && ranOutside(lead, seq))))) return true;
    after = page.to;
  }
  return false;
}
const ranOutside = (lead: Chat, seq: number): boolean => !!lead.found || !!lead.outside?.some(([from, to]) => seq >= from && (to === null || seq <= to));

// others: the other branches that he may speak of. since: nothing before that is read. tasks: of the project. apart: the folders of other projects.
export async function workOf(store: Store, lead: Chat, by: Pusher, branch: Named, others: readonly Named[], commands: Commands, whole: Whole, since: IsoTime, tasks: readonly Task[] = [], apart: readonly string[] = []): Promise<BranchWork> {
  const source = new SayingsIn(store);
  const reader = source.reader(lead.id);
  const pause = pauses();
  const said: Said[] = [];
  const cut = new Map<number, Call>(); // by line
  const ids = new Map<string, string>(); // the call that started an agent -> the CLI's id of it
  const asks = new Set<string>();
  const creates = new Map<string, Ran>();
  const pulls: (Ran & { pull: number })[] = [];
  const pushed: Ran[] = []; // by agents
  const touched: { agent: string; at: IsoTime; file: string; opens: boolean }[] = []; // files, by agents; opens: only to read
  const starts = new Map<string, Said>(); // the order that an agent was started with, by the call
  const begins: IsoTime[] = []; // his orders: only messages that begin a turn, but for an answer to a question that the turn before ended with
  let [runs, ended] = [false, '']; // a turn; the lead's last words
  const ran: Ran[] = []; // by the lead and its agents, also what only reads
  let own: IsoTime | null = null; // its own first command that has the branch in it
  const outside = (seq: number) => ranOutside(lead, seq);
  const me = { chatId: lead.id };
  for (let after: number | null = 0; after !== null; await pause()) {
    const page = source.page(lead.id, after, since);
    for (const e of page.events) {
      const { item, seq, at } = e;
      if (item.type === 'subagent' && item.agentId) ids.set(item.callId, item.agentId);
      if (item.type === 'user_text' && item.from === 'user' && !item.within && !runs && !SMALL_COMMANDS.has(slashName(item.text) ?? '') && !askedAtEnd(ended)) begins.push(at);
      if (item.type === 'user_text' || item.type === 'turn_end') runs = item.type === 'user_text';
      if (item.type === 'assistant_text' && item.text.trim()) ended = item.text;
      if (item.type === 'tool_call') {
        if (isCut(item.input)) cut.set(seq, item);
        const command = isShell(item.name) ? ranIn(item.name, item.input) : '';
        if (command) ran.push({ command, agent: item.subagentOf, at });
        if (CREATES.test(command)) creates.set(item.callId, { command, agent: item.subagentOf, at });
        if (item.subagentOf && gitDoes(command).includes('push')) pushed.push({ command, agent: item.subagentOf, at });
        if (!item.subagentOf && (namesBranch(command, branch.branch) || (branch.folder && command.includes(branch.folder)))) own ??= at;
        if (!item.subagentOf && SHOWS.has(item.name) && outside(seq)) {
          said.push({ kind: 'words', from: me, to: 'user', at, chatId: lead.id, seq, text: shown(item) });
          if (item.name === 'AskUserQuestion') asks.add(item.callId);
          continue;
        }
      } else if (item.type === 'tool_result' && item.ok && (asks.has(item.callId) || creates.has(item.callId))) {
        const got = source.line(lead.id, seq)?.item;
        const text = got?.type === 'tool_result' ? got.text : '';
        if (asks.has(item.callId)) said.push({ kind: 'order', from: 'user', to: me, at, chatId: lead.id, seq, text });
        const pull = Number(/\/pull\/(\d+)/.exec(text)?.[1]);
        const made = creates.get(item.callId);
        if (made && pull) pulls.push({ ...made, pull });
      }
      const s = reader.read(e);
      if (s?.file && typeof s.from !== 'string' && s.from.agent) touched.push({ agent: s.from.agent, at, file: s.file, opens: item.type === 'tool_call' && callKind(item.name, item.input) === 'read' });
      // Of an agent of a chat in a terminal the app can store the start before it has read the words of the order, and once more with them.
      if (s?.kind === 'order' && item.type === 'tool_call' && s.to && typeof s.to !== 'string' && s.to.agent === item.callId) {
        const twin = starts.get(item.callId);
        if (twin && s.text.length > twin.text.length) Object.assign(twin, s);
        if (twin) continue;
        starts.set(item.callId, s);
      }
      if (s && s.kind !== 'call' && s.kind !== 'message') said.push(s);
      else if (!s && item.type === 'subagent' && item.status === 'done') {
        const agent = reader.agent(item.callId, seq);
        const text = source.answerIn(lead.id, agent, seq);
        if (text) said.push({ kind: 'report', from: { ...me, agent: agent.callId }, to: me, at, chatId: lead.id, seq, text });
      }
    }
    after = page.to;
  }
  // A chat that it started did the work: what went between the two.
  const other = by.chat.id === lead.id ? null : by.chat;
  if (other) {
    const between = [...source.sent(lead.id, since).filter((m) => m.to === other.id), ...source.sent(other.id, since).filter((m) => m.to === lead.id)];
    // An answer that the lead did not read yet is a report too: a look that it asks for is the only one.
    const there = (m: (typeof between)[number]) => ['delivered', 'answered'].includes(m.status) || (m.kind === 'answer' && m.status === 'queued' && m.to === lead.id);
    for (const m of between) if (m.kind !== 'user' && m.kind !== 'shell' && there(m)) said.push({ kind: m.kind, from: { chatId: m.from }, to: { chatId: m.to as Id }, at: m.at, chatId: m.to as Id, text: m.text, messageId: m.id });
  }
  said.sort((a, b) => a.at.localeCompare(b.at));

  // One that is only here can be a pushed one under another name: it was pushed to that, or git compares it with that. That both stand at one
  // commit says nothing: a new branch stands where it was made.
  const pushedAs = async (list: readonly Ran[]): Promise<Map<string, Set<string>>> => {
    const as = new Map(others.filter((n) => n.here).map((n) => [n.branch, new Set(n.follows ? [n.follows] : [])]));
    for (const c of list) {
      if (!c.command.includes('push')) continue;
      const { pushes, dirs } = commands.of(c.command);
      for (const [from, to] of pushes) {
        const was = from ?? (dirs.at(-1) ? commands.on(dirs.at(-1)!, Date.parse(c.at)) : null);
        if (to && was) as.get(was)?.add(to);
      }
      await pause();
    }
    return as;
  };
  const known = await pushedAs(ran);

  // Whose pull request is which.
  const mine = idOf(branch.branch);
  const all = [branch, ...others.filter((n) => !n.here || n.seen || known.get(n.branch)!.size)];
  const numbers = new Map(all.flatMap((n) => (n.pull ? [[idOf(n.branch), n.pull]] : [])));
  const first = namesOf(all, known);
  // A folder that a text names stands for the branch there, when no other one was checked out there since.
  const read = (text: string, at: IsoTime): string => commands.withFolders(text, folderOf, Date.parse(at));
  for (const { command, agent, at, pull } of pulls) {
    const named = first.in(read(command, at));
    const of = named.size === 1 ? [...named][0]! : !named.size && !other && agent === by.agent ? mine : null;
    if (of) numbers.set(of, pull);
  }
  // Whom an order names: one that is deleted, or only the local name of another one, takes nobody away from this branch.
  const names = namesOf(all.filter((n) => (n.here ? known.get(n.branch)!.has(branch.branch) : !n.seen)).map((n) => ({ ...n, pull: numbers.get(idOf(n.branch)) ?? null })), known);

  // Which agents worked for it. One without a name in its order works for the one that started it.
  const agentIn = (x: Said['from'] | null): string | null => (x && typeof x !== 'string' && x.chatId === lead.id ? (x.agent ?? null) : null);
  const given = new Map<string, Set<Id>>();
  const begun = new Orders();
  const startOf = (agent: string | null, at: IsoTime): IsoTime => begun.startOf(agent, at);
  for (const s of said) {
    await pause();
    const [from, to] = [agentIn(s.from), agentIn(s.to)];
    if (s.kind === 'order' && to) begun.add(to, from, s.at);
    if (s.kind === 'order' && to) given.set(to, new Set([...(given.get(to) ?? (from && given.get(from)) ?? []), ...names.in(read(s.text, s.at))]));
  }
  const agents = new Set([...given].flatMap(([agent, of]) => (of.size === 1 && of.has(mine) ? [agent] : [])));
  for (const c of pushed) if (names.in(read(c.command, c.at)).has(mine) || pushesTo(c.command).includes(branch.branch)) agents.add(c.agent!);
  if (!other) for (let a = by.agent, n = 0; a && n < 20; a = reader.agents.get(a)?.by ?? null, n++) agents.add(a);

  // The user's message that it began with.
  const isWork = (s: Said) => (s.kind === 'order' && agents.has(agentIn(s.to) ?? '')) || (!!other && s.to !== null && typeof s.to !== 'string' && s.to.chatId === other.id);
  const work = said.find(isWork)?.at ?? (own && own < by.at ? own : by.at);
  const his = said.filter(isHis);
  const start = beginningOf(his, work);
  const began = his[start]?.at ?? said[0]?.at ?? by.at;

  // Long texts as the CLI has them.
  const full = async (list: Said[]): Promise<Said[]> => {
    const files = new Map<string | null, Said[]>();
    for (const s of list) {
      if (s.seq === undefined || !cut.has(s.seq)) continue;
      const agent = agentIn(s.from);
      files.set(agent, [...(files.get(agent) ?? []), s]);
    }
    const texts = new Map<number, string>();
    for (const [agent, lines] of files) {
      const id = agent === null ? null : ids.get(agent);
      if (id === undefined) continue;
      const found = await whole(lead, id, lines.map((s) => cut.get(s.seq!)!.callId)).catch(() => new Map<string, WholeCall>());
      for (const { seq, at } of lines) {
        const item = cut.get(seq!)!;
        const got = found.get(item.callId);
        const now = got && { ...item, input: got.input };
        const text = now && (SHOWS.has(item.name) ? shown(now) : source.reader(lead.id).read({ chatId: lead.id, seq: seq!, at, item: now })?.text);
        if (text) texts.set(seq!, text);
      }
    }
    return list.map((s) => (texts.has(s.seq ?? -1) ? { ...s, text: texts.get(s.seq!)! } : s));
  };

  const [asked, orders, reports, told]: Said[][] = [[], [], [], []];
  const about = new Set<Said>();
  const elsewhere: (Said & { agent: string })[] = []; // orders and reports of agents whose order does not say that they are of this branch
  const behind = new Map<Said, string>(); // words that name nothing, behind what went to or from such an agent
  const isNew = newReports();
  let speaks = false; // what it heard or gave out last was about this branch
  let last: string | null = null; // and the agent, when it was one
  for (const s of said) {
    await pause();
    const named = s.kind === 'order' || s.kind === 'words' ? names.in(read(s.text, s.at)) : new Set<Id>();
    const reported = isNew(s);
    const [from, to] = [agentIn(s.from), agentIn(s.to)];
    if (s.kind === 'order' && s.from === 'user') {
      speaks = named.has(mine);
      last = null;
      if (s.tool !== 'shell' && s.at >= began && (s === his[start] || !named.size || speaks)) asked!.push(s);
    } else if (s.kind === 'order' && to) {
      speaks = agents.has(to);
      last = to;
      if (speaks) orders!.push(s);
      else elsewhere.push({ ...s, agent: to });
    } else if (s.kind === 'words' && !from) {
      if (s.at < began) continue;
      told!.push(s);
      if (named.size ? named.has(mine) : speaks) about.add(s);
      else if (!named.size && last) behind.set(s, last);
    } else if (reported && from) {
      speaks = agents.has(from);
      last = from;
      if (speaks) reports!.push(s);
      else elsewhere.push({ ...s, agent: from });
    } else if (other && typeof s.from !== 'string' && s.messageId) {
      speaks = true;
      (s.from.chatId === other.id ? reports! : orders!).push(s);
    }
  }

  /* ---------- the other branches that the same messages of his led to ---------- */

  const turns = his.map((s) => ({ at: s.at, counts: asked!.includes(s) }));
  const forThem = (when: IsoTime): boolean => !!turns.findLast((s) => s.at <= when)?.counts;
  const ofOther: Ran[] = []; // of the other chat, all of which are shown
  for (let after: number | null = other ? 0 : null; after !== null; await pause()) {
    const page = source.page(other!.id, after, said.find(isWork)?.at ?? began);
    for (const { item, at } of page.events) if (item.type === 'tool_call' && isShell(item.name)) ofOther.push({ command: ranIn(item.name, item.input), agent: null, at });
    after = page.to;
  }
  const then: Ran[] = [];
  for (const c of ran) {
    if (c.at >= began && forThem(startOf(c.agent, c.at))) then.push(c);
    await pause();
  }
  const local = await pushedAs([...then, ...ofOther]);
  const reals = (b: string): string[] => (local.get(b)?.size ? [...local.get(b)!] : [b]);
  // Other branches for certain: one that is only here can be this one, until it is known under which name this one stands here.
  const isKnown = commands.hasStood(branch.branch) || [...local.values()].some((of) => of.has(branch.branch));
  const foreign = new Set([...others.flatMap((n) => (n.here && !n.seen && (!isKnown || local.get(n.branch)!.size) ? [] : [n.branch])), ...tasks.flatMap((t) => [t.branch, t.codeBranch].filter((b) => !!b && b !== t.baseBranch && b !== branch.branch) as string[])]);

  // Where a command ran and what it names to git: this branch, only others, or that cannot be told.
  type Spot = 'mine' | readonly string[] | null;
  const spotOf = (all: readonly string[]): Spot => {
    const of = all.flatMap(reals);
    return of.includes(branch.branch) ? 'mine' : of.length && of.every((b) => foreign.has(b)) ? of : null;
  };
  const spotsOf = ({ command, at }: Ran): { there: Spot; named: Spot } => {
    const f = commands.of(command);
    const stood = f.dirs.map((d) => d && commands.on(d, Date.parse(at)));
    const to = f.pushes.map((p) => p[1]);
    return {
      there: stood.every((b) => b) ? spotOf(stood as string[]) : stood.some((b) => b && reals(b).includes(branch.branch)) ? 'mine' : null,
      named: to.includes(null) ? null : spotOf([...(to as string[]), ...f.makes, ...f.goes]),
    };
  };
  // Is it a command of this branch? In doubt it is shown.
  const placeIn = (c: Ran): Spot => {
    const { works } = commands.of(c.command);
    const { there, named } = spotsOf(c);
    if (namesBranch(c.command, branch.branch) || there === 'mine' || named === 'mine') return 'mine';
    return there && works !== 'somewhere' ? there : works === 'no' ? named : null;
  };
  const roots = apart.map(realParent);
  const isApart = (dir: string): boolean => roots.some((f) => `${dir}/`.startsWith(`${f}/`));
  // What does it say of the agent that ran it? One that works on another branch can name this one: to merge it, or to begin there.
  const deedOf = (c: Ran): Spot => {
    const { works, makes, dirs, reads } = commands.of(c.command);
    const { there, named } = spotsOf(c);
    if (named && named !== 'mine' && works === 'no' && (makes.length || !there)) return named;
    if (there && there !== 'mine' && named !== 'mine' && works !== 'somewhere') return there;
    if (!reads && dirs.length && dirs.every((d) => d && isApart(d))) return [];
    return placeIn(c);
  };

  // What each agent did for an order: its commands, and the files that it wrote or opened. In: only other branches; none: another project.
  interface Deed {
    in: Spot;
    reads: boolean;
    opens?: boolean; // only a file: no proof that it worked there
  }
  const deeds = new Map<string, Deed[]>();
  const elsewhereToo = new Set<string>();
  const keyOf = (agent: string, at: IsoTime): string => `${agent} ${startOf(agent, at)}`;
  const add = (agent: string, at: IsoTime, deed: Deed) => {
    const key = keyOf(agent, at);
    if (!deeds.get(key)?.push(deed)) deeds.set(key, [deed]);
    if (deed.in && deed.in !== 'mine') elsewhereToo.add(key);
  };
  for (const c of then) {
    if (c.agent) add(c.agent, c.at, { in: deedOf(c), reads: commands.of(c.command).reads });
    await pause();
  }
  for (const { agent, at, file, opens } of touched) {
    const dir = commands.folderOf(file);
    const on = commands.on(dir, Date.parse(at));
    add(agent, at, { in: on ? spotOf([on]) : isApart(dir) ? [] : null, reads: false, opens });
    await pause();
  }
  for (const n of others) for (const p of n.pushes ?? []) if (p.agent && p.chat.id === lead.id) add(p.agent, p.at, { in: spotOf([n.branch]), reads: false });
  const didOf = (agent: string, at: IsoTime): Deed[] => deeds.get(keyOf(agent, at)) ?? [];

  const made = new Set([...then, ...ofOther].flatMap((c) => ((f) => [...f.pushes.flatMap(([, to]) => to ?? []), ...f.makes])(commands.of(c.command))));
  const wide = namesOf([branch, ...others], known);
  const ordered = said.flatMap((s) => {
    const to = agentIn(s.to);
    const of = s.kind === 'order' && to && forThem(startOf(to, s.at)) && !didOf(to, s.at).some((d) => d.in === 'mine') ? wide.in(read(s.text, s.at)) : null;
    // Of a branch that was pushed before these messages an order can speak as of an example.
    const old = others.find((n) => of?.has(idOf(n.branch)) && n.pushedAt && n.pushedAt < began);
    const there = !old || didOf(to!, s.at).some((d) => d.in && d.in !== 'mine' && d.in.includes(old.branch));
    return of?.size === 1 && !of.has(mine) && there ? [{ agent: to!, of: [...of][0]! }] : [];
  });
  const startOfPush = ({ chat, agent, at }: Pusher): IsoTime => (chat.id !== lead.id ? source.sent(lead.id, since).findLast((m) => m.to === chat.id && m.at <= at)?.at : startOf(agent, at)) ?? at;
  const isOther = ({ branch: b, here, pushes }: Named): boolean => {
    if (here && (local.get(b)!.size || !isKnown)) return false;
    return !!pushes?.some((p) => ((from) => from >= began && forThem(from))(startOfPush(p))) || ordered.some((o) => o.of === idOf(b)) || made.has(b);
  };
  const beside = others.filter(isOther);
  const besides = new Set(beside.map((n) => n.branch));
  const isTheirs = (spot: Spot): boolean => !!spot && spot !== 'mine' && spot.some((b) => besides.has(b));

  /* ---------- the agents whose order does not name this branch, or not it alone ---------- */

  const inThese = (agent: string | null, at: IsoTime): boolean => at >= began && forThem(startOf(agent, at));
  const notHere = elsewhere.filter((s) => inThese(s.agent, s.at));
  // What else their orders name, also of the tasks.
  const [pull, every] = [numbers.get(mine), namesOf([branch, ...others].map((n) => ({ ...n, pull: numbers.get(idOf(n.branch)) ?? null })), known, tasks)];
  const titles = tasks.filter((t) => t.status === 'open' && !ONE_WORD.test(t.name));
  const says = new Map<string, Set<Id>>();
  for (const s of notHere) {
    if (s.kind !== 'order') continue;
    const [quoted, text] = [inQuotes(s.text), read(s.text, s.at)];
    const other = [
      ...[...s.text.matchAll(PULLS)].filter((m) => Number(m[1]) !== pull).map((m) => `pull ${m[1]}`),
      ...titles.filter((t) => quoted.includes(`"${fold(t.name.trim())}"`)).map((t) => t.id),
      ...apart.filter((f) => text.split(f).slice(1).some((rest) => !/^[\w-]/.test(rest))),
    ];
    says.set(s.agent, new Set([...(says.get(s.agent) ?? []), ...every.in(text), ...other]));
    await pause();
  }

  const nextOrder = (after: IsoTime): IsoTime | undefined => begins.find((at) => at > after);
  // Of an agent whose order names other branches, and of which nothing shows where it worked: it was theirs when it had reported before this
  // branch was made, and was started before his next order after the last push of each.
  const madeAt = ran.find((c) => commands.of(c.command).makes.flatMap(reals).includes(branch.branch))?.at ?? commands.firstOn([branch.branch, ...[...local].flatMap(([b, of]) => (of.has(branch.branch) ? [b] : []))]);
  const wasTheirs = (agent: string, at: IsoTime): boolean => {
    const report = notHere.findLast((s) => s.agent === agent && s.kind !== 'order')?.at;
    if (!report || !madeAt || report >= madeAt) return false;
    return [...says.get(agent)!].every((id) => {
      const last = others.find((n) => idOf(n.branch) === id)?.pushedAt;
      return !!last && startOf(agent, at) < (nextOrder(last) ?? '9');
    });
  };

  // Where an agent worked is told by what it did, and not by what its order mentions:
  // here: it did something on this branch, or its order names this one and no other.
  // theirs, else: it worked on another branch, for a task or in another project, and not here; or the lead started it for a later order of the user.
  // doubt: it did something on both, or it only opened files here, or nothing shows where it worked and its order does not name this branch alone.
  // Also when this branch stands alone.
  type Place = 'here' | 'theirs' | 'else' | 'doubt';
  const placeOf = (agent: string, at: IsoTime, n = 0): Place => {
    if (agents.has(agent)) return 'here';
    const did = didOf(agent, at);
    const away = did.filter((d) => d.in && d.in !== 'mine');
    const onThis = did.filter((d) => d.in === 'mine');
    // To open a file here is no work here, but it hides nothing.
    const opened = !!onThis.length && !away.length && onThis.every((d) => d.opens);
    if (onThis.length && !opened) return away.length ? 'doubt' : 'here';
    // To read there is no work there, when it did something else too.
    if (away.length && (away.length === did.length || away.some((d) => !d.reads))) return away.some((d) => isTheirs(d.in)) ? 'theirs' : 'else';
    const names = says.get(agent);
    // One without a name in its order works for the one that started it.
    const up = reader.agents.get(agent)?.by;
    const over = up && !names?.size && n < 20 ? placeOf(up, at, n + 1) : null;
    if (opened) return over === 'here' ? 'here' : 'doubt';
    if (over) return over;
    const later = nextOrder(by.at);
    if (later && startOf(agent, at) >= later && !names?.has(mine)) return 'else';
    if (names?.size) return !wasTheirs(agent, at) ? 'doubt' : [...names].some((id) => beside.some((b) => idOf(b.branch) === id)) ? 'theirs' : 'else';
    return 'doubt';
  };
  const places = new Map<string, Place>();
  const place = (agent: string, at: IsoTime): Place => {
    const [key, is] = [keyOf(agent, at), places.get(keyOf(agent, at)) ?? placeOf(agent, at)];
    places.set(key, is);
    return is;
  };
  const unplaced = new Map<Said, 'here' | 'doubt'>();
  const helpers = new Set<string>();
  for (const s of notHere) {
    const is = place(s.agent, s.at);
    if (is === 'theirs' || is === 'else') continue;
    unplaced.set(s, is);
    (s.kind === 'order' ? orders! : reports!).push(s);
    // The look does not wait for one whose order names something else, until it does something here.
    if (!says.get(s.agent)?.size || didOf(s.agent, s.at).some((d) => d.in === 'mine')) helpers.add(s.agent);
  }
  for (const list of unplaced.size ? [orders!, reports!] : []) list.sort((a, b) => a.at.localeCompare(b.at));
  // With several branches the lead can speak of another one there.
  for (const [s, agent] of behind) if (inThese(agent, s.at) && (beside.length ? ['here'] : ['here', 'doubt']).includes(place(agent, s.at))) about.add(s);
  const countOf = (kind: 'order' | 'report', is: Place): number => notHere.filter((s) => (s.kind === 'order') === (kind === 'order') && place(s.agent, s.at) === is).length;

  // What of the lead and its agents the model gets. A branch alone: as for a task, only what is of it.
  const takes = (c: Ran): Takes => {
    const spot = placeIn(c);
    if (c.agent && agents.has(c.agent)) return beside.length && !spot && (elsewhereToo.has(keyOf(c.agent, c.at)) || ordered.some((o) => o.agent === c.agent)) ? 'doubt' : 'yes';
    if (c.agent) {
      if (!beside.length && !inThese(c.agent, c.at)) return 'no';
      const is = inThese(c.agent, c.at) ? place(c.agent, c.at) : 'else';
      if ((is === 'here' || is === 'doubt') && (!beside.length || !spot)) return is === 'here' || spot === 'mine' ? 'last' : 'doubt';
      return spot === 'mine' ? 'yes' : 'no';
    }
    if (spot) return spot === 'mine' ? 'yes' : 'no';
    return beside.length ? 'doubt' : !other && !by.agent ? 'yes' : 'no';
  };
  const more = { theirs: new Set<string>(), unnamed: new Set<string>(), away: new Set<string>() };
  for (const c of ran) {
    await pause();
    if (c.at < began || commands.of(c.command).reads) continue;
    const is = takes(c);
    const at = c.agent && !agents.has(c.agent) && inThese(c.agent, c.at) ? place(c.agent, c.at) : null;
    if ((is === 'doubt' || is === 'last') && beside.length) more.unnamed.add(c.command);
    else if (is === 'no' && (at === 'theirs' || isTheirs(placeIn(c)))) more.theirs.add(c.command);
    else if (is === 'no' && at === 'else') more.away.add(c.command);
  }
  for (const c of ofOther) if (beside.length && !commands.of(c.command).reads && !placeIn(c)) more.unnamed.add(c.command);
  const away: Away = { commands: more.away.size, orders: countOf('order', 'else'), reports: countOf('report', 'else') };
  const flag = (s: Said) => (unplaced.has(s) ? { unplaced: unplaced.get(s)! } : {});
  const nameOf = (s: Said) => (agentIn(s.from) ? (reader.agents.get(agentIn(s.from)!)?.name ?? 'Subagent') : other!.name);
  return {
    began,
    asked: asked!.map(({ at, text }) => ({ at, text })),
    orders: (await full(orders!)).map((s, i) => ({ at: s.at, to: agentIn(s.to) ? 'an agent' : other!.name, text: s.text, ...flag(orders![i]!) })),
    reports: (await full(reports!)).map((s, i): HeardReport => {
      const [agent, name] = [agentIn(s.from), nameOf(s)];
      const place = agent ? { chatId: lead.id, seq: s.seq! } : { chatId: other!.id, seq: source.lastUpTo(other!.id, s.at) || 1 };
      return { by: { chatId: place.chatId, ...(agent ? { agent: name } : {}) }, name, at: s.at, text: s.text, place, got: true, ...(agent ? { agent } : { messageId: s.messageId }), ...flag(reports![i]!) };
    }),
    told: (await full(told!)).map((s, i): ToldWords => ({ chatId: lead.id, name: null, at: s.at, text: s.text, place: { chatId: lead.id, seq: s.seq! }, about: about.has(told![i]!) })),
    whose: [
      { chatId: lead.id, times: [{ from: began }], takes },
      ...(other ? [{ chatId: other.id, times: [{ from: said.find(isWork)?.at ?? began }] }] : []),
    ],
    agents,
    helpers,
    beside: beside.length
      ? {
          ...{ branch: branch.branch, others: beside.map((n) => n.branch), unnamed: more.unnamed.size },
          theirs: { commands: more.theirs.size, reports: countOf('report', 'theirs') },
          orders: countOf('order', 'theirs'),
        }
      : null,
    away: away.commands || away.orders || away.reports ? away : null,
    pull: numbers.get(mine) ?? null,
  };
}
