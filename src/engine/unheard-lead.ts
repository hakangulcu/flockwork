// What went to and from the chat that led the work on a pushed branch, for the two questions of unheard.ts: the user's words, its words to
// him, the orders to its agents, their reports and whose commands count. A task says which chats are its own; a branch does not. So an agent
// counts when its order names this branch and no other one (its name, its folder, its pull request), and one that pushed it always. Most orders
// name none, as the branch is made later. When this one is alone, such an agent worked for it; when it is one of several, the commands of the
// agent can say for which, and else nobody can: then the model gets its order and report, and is told so.
import type { Chat, Id, IsoTime, Task, TranscriptItem } from '../shared/protocol.js';
import { isShell, ranIn, toolArgs } from '../shared/request.js';
import { fold } from '../shared/text.js';
import { isPeerNote } from './adapters/claude-history.js';
import type { WholeCall } from './adapters/claude-whole.js';
import { gitDoes } from './record.js';
import { newReports, pauses, type Said, SayingsIn } from './sayings.js';
import type { Store } from './store.js';
import type { HeardReport, ToldWords } from './unheard.js';
import { TaskNames } from './unheard-about.js';
import { type Commands, namesBranch, ONE_WORD, pushesTo } from './unheard-commands.js';
import type { Away, Beside, Order, Whose } from './unheard-done.js';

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
  seen?: boolean; // but the app knows that it was pushed under this one before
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
const PULLS = /(?:#|\b(?:pull request |pr )#?|\bpull\/)(\d+)\b/gi;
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

// The lines that the lead wrote in a turn for the user: one that he began, or the report of an agent of its own. Not in one that another chat or
// the app began, or of which nobody knows who did: what it says there it says to that one. began: when he began the work.
export async function turnsForHim(store: Store, lead: Chat, began: IsoTime): Promise<(seq: number) => boolean> {
  const source = new SayingsIn(store);
  const pause = pauses();
  const from: { seq: number; his: boolean }[] = [];
  let [runs, reported] = [false, false]; // reported: while the last turn ran, and that can begin the next one
  for (let after: number | null = 0; after !== null; await pause()) {
    const page = source.page(lead.id, after, began);
    for (const { item, seq } of page.events) {
      if (item.type === 'user_text' || isPeerNote(item)) {
        runs = true;
        reported = false;
        from.push({ seq, his: item.type === 'user_text' && item.from === 'user' });
      } else if (item.type === 'turn_end') {
        runs = false;
        from.push({ seq, his: reported });
        reported = false;
      } else if (item.type === 'subagent' && (item.status === 'done' || item.status === 'failed')) {
        if (runs) reported = true;
        else from.push({ seq, his: true });
      }
    }
    after = page.to;
  }
  return (seq) => !!from.findLast((t) => t.seq < seq)?.his;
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
  const ran: Ran[] = []; // by the lead and its agents, also what only reads
  let own: IsoTime | null = null; // its own first command that has the branch in it
  const outside = (seq: number) => ranOutside(lead, seq);
  const me = { chatId: lead.id };
  for (let after: number | null = 0; after !== null; await pause()) {
    const page = source.page(lead.id, after, since);
    for (const e of page.events) {
      const { item, seq, at } = e;
      if (item.type === 'subagent' && item.agentId) ids.set(item.callId, item.agentId);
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

  // One that is only here can be a pushed one under another name: it stands at the same commit, or was pushed to that.
  const pushedAs = async (list: readonly Ran[]): Promise<Map<string, Set<string>>> => {
    const as = new Map(others.filter((n) => n.here).map((n) => [n.branch, new Set([branch, ...others].filter((r) => !r.here && r.commit === n.commit).map((r) => r.branch))]));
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
  const names = namesOf(all.map((n) => ({ ...n, pull: numbers.get(idOf(n.branch)) ?? null })), known);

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
  const made = new Set([...then, ...ofOther].flatMap((c) => ((f) => [...f.pushes.flatMap(([, to]) => to ?? []), ...f.makes])(commands.of(c.command))));
  const wide = namesOf([branch, ...others], known);
  const ordered = said.flatMap((s) => {
    const to = agentIn(s.to);
    const of = s.kind === 'order' && to && forThem(startOf(to, s.at)) ? wide.in(read(s.text, s.at)) : null;
    return of?.size === 1 ? [{ agent: to!, of: [...of][0]! }] : [];
  });
  const isOther = ({ branch: b, here, pushes }: Named): boolean => {
    if (here && (local.get(b)!.size || !(commands.hasStood(branch.branch) || [...local.values()].some((of) => of.has(branch.branch))))) return false;
    return !!pushes?.some((p) => ((from) => from >= began && forThem(from))(startOfPush(p))) || ordered.some((o) => o.of === idOf(b)) || made.has(b);
  };
  const startOfPush = ({ chat, agent, at }: Pusher): IsoTime => (chat.id !== lead.id ? source.sent(lead.id, since).findLast((m) => m.to === chat.id && m.at <= at)?.at : startOf(agent, at)) ?? at;
  const beside = others.filter(isOther);
  const besides = new Set(beside.map((n) => n.branch));
  const pushedOnes = new Set(others.flatMap((n) => (n.here && !n.seen ? [] : [n.branch])));

  // Whose is a command? In doubt nobody's: then it is shown.
  type Is = 'mine' | 'theirs' | 'else' | 'doubt';
  const reals = (b: string): string[] => (local.get(b)?.size ? [...local.get(b)!] : [b]);
  const whoseIs = ({ command, at }: Ran): Is => {
    const f = commands.of(command);
    if (namesBranch(command, branch.branch)) return 'mine';
    const known = (all: readonly string[]): Is | null => {
      const of = all.flatMap(reals);
      return of.includes(branch.branch) ? 'mine' : !of.length || !of.every((b) => besides.has(b) || pushedOnes.has(b)) ? null : of.some((b) => besides.has(b)) ? 'theirs' : 'else';
    };
    const stood = f.dirs.map((d) => d && commands.on(d, Date.parse(at)));
    const there = stood.every((b) => b) ? known(stood as string[]) : stood.some((b) => b && reals(b).includes(branch.branch)) ? 'mine' : null;
    const to = f.pushes.map((p) => p[1]);
    const named = to.includes(null) ? null : known([...(to as string[]), ...f.makes, ...f.goes]);
    if (there === 'mine' || named === 'mine') return 'mine';
    if (there && f.works !== 'somewhere') return there;
    return (f.works === 'no' && named) || 'doubt';
  };
  // Agents that worked for another one only. One that got orders for more than one branch, or a second one without a name, is no such agent.
  const theirAgents = new Set([
    ...ordered.filter((o) => o.of !== mine).map((o) => o.agent),
    ...then.flatMap((c) => (c.agent && commands.of(c.command).pushes.some(([, to]) => to && besides.has(to)) ? [c.agent] : [])),
    ...beside.flatMap((n) => (n.pushes ?? []).flatMap((p) => (p.agent && p.chat.id === lead.id ? [p.agent] : []))),
  ]);
  const onlyTheirs = (agent: string): boolean => theirAgents.has(agent) && !given.get(agent)?.has(mine) && ((begun.count(agent) ?? 1) < 2 || given.get(agent)?.size === 1);
  const ofElse = (agent: string): boolean => ((of) => of?.size === 1 && !of.has(mine) && !theirAgents.has(agent))(given.get(agent));

  /* ---------- agents of the same messages whose order does not name this branch ---------- */

  // One that the chat started after his next message can be of that one: it counts only when its order names this branch, or its commands ran on it.
  const next = his.find((s) => s.at > by.at)?.at;
  const isLate = (agent: string, at: IsoTime): boolean => !!next && startOf(agent, at) >= next && !given.get(agent)?.has(mine) && !did.get(agent)?.has('mine');
  const did = new Map<string, Set<Is>>();
  for (const c of then) {
    if (c.agent) did.set(c.agent, (did.get(c.agent) ?? new Set()).add(whoseIs(c)));
    await pause();
  }
  const notHere = elsewhere.filter((s) => s.at >= began && forThem(startOf(s.agent, s.at)) && !isLate(s.agent, s.at));
  // What their orders name, also of the tasks: an agent without a name in its order works for the one that started it.
  const [pull, every] = [numbers.get(mine), namesOf([branch, ...others].map((n) => ({ ...n, pull: numbers.get(idOf(n.branch)) ?? null })), known, tasks)];
  const titles = tasks.filter((t) => t.status === 'open' && !ONE_WORD.test(t.name));
  const says = new Map<string, Set<Id>>();
  for (const s of notHere) {
    if (s.kind !== 'order') continue;
    const other = pull ? [...s.text.matchAll(PULLS)].filter((m) => Number(m[1]) !== pull).map((m) => `pull ${m[1]}`) : [];
    const [quoted, text] = [inQuotes(s.text), read(s.text, s.at)];
    other.push(...titles.filter((t) => quoted.includes(`"${fold(t.name.trim())}"`)).map((t) => t.id), ...apart.filter((f) => text.split(f).slice(1).some((rest) => !/^[\w-]/.test(rest))));
    says.set(s.agent, new Set([...(says.get(s.agent) ?? says.get(agentIn(s.from) ?? '') ?? []), ...every.in(text), ...other]));
    await pause();
  }
  // here: it worked for this branch. away: for something else. nobody: its order names several others.
  const placeOf = (agent: string): 'here' | 'away' | 'else' | 'doubt' | 'nobody' => {
    const [worked, of] = [did.get(agent), beside.length ? given.get(agent) : says.get(agent)];
    const onOthers = !!worked && (worked.has('theirs') || worked.has('else'));
    if (beside.length && (onlyTheirs(agent) || ofElse(agent))) return ofElse(agent) ? 'else' : 'away';
    if (worked?.has('mine') && !onOthers) return 'here';
    if (of?.size && !of.has(mine)) return beside.length ? 'nobody' : 'away';
    if (beside.length && !of?.size && says.get(agent)?.size && !says.get(agent)!.has(mine)) return 'else';
    if (!beside.length) return onOthers && !worked!.has('mine') && !worked!.has('doubt') && !of?.has(mine) ? 'away' : 'here';
    return onOthers && !worked!.has('mine') && !of?.has(mine) ? 'away' : 'doubt';
  };
  const places = new Map(notHere.map((s) => [s.agent, placeOf(s.agent)]));
  const isShown = (agent: string): boolean => ['here', 'doubt'].includes(places.get(agent) ?? '');
  const unplaced = new Map<Said, 'here' | 'doubt'>();
  for (const s of notHere) {
    if (!isShown(s.agent)) continue;
    unplaced.set(s, places.get(s.agent) as 'here' | 'doubt');
    (s.kind === 'order' ? orders! : reports!).push(s);
  }
  for (const list of unplaced.size ? [orders!, reports!] : []) list.sort((a, b) => a.at.localeCompare(b.at));
  for (const [s, agent] of behind) if (places.get(agent) === 'here') about.add(s);
  const countOf = (kind: Said['kind'], ...is: ReturnType<typeof placeOf>[]): number => notHere.filter((s) => (s.kind === 'order') === (kind === 'order') && is.includes(places.get(s.agent)!)).length;

  // What of the lead and its agents the model gets. A branch alone: as for a task, only what is of it.
  const takes = (c: Ran): 'yes' | 'no' | 'doubt' => {
    if (c.agent && agents.has(c.agent)) return beside.length && theirAgents.has(c.agent) && whoseIs(c) === 'doubt' ? 'doubt' : 'yes';
    if (c.agent && !beside.length) return !(c.at >= began && forThem(startOf(c.agent, c.at))) ? 'no' : isShown(c.agent) ? 'doubt' : whoseIs(c) === 'mine' ? 'yes' : 'no'; // doubt: the others go first
    if (c.agent && ofElse(c.agent)) return 'no';
    const is = whoseIs(c);
    if (is === 'mine') return 'yes';
    if (is !== 'doubt' || (c.agent && (onlyTheirs(c.agent) || !forThem(startOf(c.agent, c.at)) || isLate(c.agent, c.at) || places.get(c.agent) === 'else'))) return 'no';
    return beside.length ? 'doubt' : !other && !by.agent ? 'yes' : 'no';
  };
  const more = { theirs: new Set<string>(), unnamed: new Set<string>(), away: new Set<string>() };
  for (const c of ran) {
    await pause();
    if (c.at < began || commands.of(c.command).reads) continue;
    if (!beside.length) {
      if (c.agent && places.get(c.agent) === 'away' && takes(c) === 'no' && forThem(startOf(c.agent, c.at))) more.away.add(c.command);
      continue;
    }
    const is = takes(c);
    if (is === 'doubt') more.unnamed.add(c.command);
    else if (is === 'no' && ((c.agent && onlyTheirs(c.agent)) || whoseIs(c) === 'theirs')) more.theirs.add(c.command);
  }
  for (const c of ofOther) if (beside.length && !commands.of(c.command).reads && whoseIs(c) === 'doubt') more.unnamed.add(c.command);
  const away: Away = { commands: more.away.size, orders: countOf('order', 'away'), reports: countOf('report', 'away') };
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
    helpers: new Set([...places.keys()].filter(isShown)),
    beside: beside.length
      ? {
          ...{ branch: branch.branch, others: beside.map((n) => n.branch), unnamed: more.unnamed.size },
          theirs: { commands: more.theirs.size, reports: countOf('report', 'away') },
          orders: countOf('order', 'away', 'else', 'nobody'),
          nobodys: countOf('report', 'nobody'),
        }
      : null,
    away: !beside.length && (away.commands || away.orders || away.reports) ? away : null,
    pull: numbers.get(mine) ?? null,
  };
}
