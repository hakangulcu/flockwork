// What went to and from the chat that led the work on a pushed branch, for the two questions of unheard.ts: the user's words, its words to
// him, the orders to its agents, their reports and whose commands count. A task says which chats are its own; a branch does not. So an agent
// counts when its order names this branch and no other one (its name, its folder, its pull request), and one that pushed it always.
import type { Chat, Id, IsoTime, Task, TranscriptItem } from '../shared/protocol.js';
import { isShell, ranIn, toolArgs } from '../shared/request.js';
import type { WholeCall } from './adapters/claude-whole.js';
import { gitDoes } from './record.js';
import { newReports, pauses, type Said, SayingsIn } from './sayings.js';
import type { Store } from './store.js';
import type { HeardReport, ToldWords } from './unheard.js';
import { TaskNames } from './unheard-about.js';
import type { Order, Whose } from './unheard-done.js';

const CUT = 4_000; // letters: so much of a text the app keeps of a call that ran outside
const SHORT = 200; // letters: "yes, do that" began nothing by itself: what it agrees to stands before it
const BACK = { steps: 5, ms: 12 * 3_600_000 };
const SHOWS = new Set(['AskUserQuestion', 'ExitPlanMode']); // what a chat outside the app shows him by a tool
const ONE_WORD = /^\p{L}+$/u; // a branch "docs" is a word like any other
const CREATES = /\bgh\s+pr\s+create\b/;

export interface Named {
  branch: string;
  folder: string | null; // where it is checked out
  pull: number | null;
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
  pull: number | null;
}
// The calls as the CLI's own file has them. agent: the CLI's id.
export type Whole = (chat: Chat, agent: string | null, callIds: readonly string[], since?: number) => Promise<Map<string, WholeCall>>;
type Call = Extract<TranscriptItem, { type: 'tool_call' }>;

const isCut = (x: unknown): boolean => (typeof x === 'string' ? x.length >= CUT && x.endsWith('…') : !!x && typeof x === 'object' && Object.values(x).some(isCut));
const NAMES = /\bgit\b[^\n;|&]{0,300}?\s(push|checkout|switch)(?=\s|$)([^\n;|&<>]{0,1000})/g;
// The branches that a command names to `git push`. Null: one that only git knows, as HEAD, or one in a variable.
export function pushesTo(command: string): (string | null)[] {
  return [...command.matchAll(NAMES)].flatMap(([, verb, rest]) => {
    const [, ...refs] = verb === 'push' ? rest!.split(/\s+/).map((w) => w.replace(/["']/g, '')).filter((w) => w && !w.startsWith('-')) : [];
    return refs.map((r) => ((to) => (!to || to === 'HEAD' || to === '@' || /[$`(){}*]/.test(to) ? null : to))(r.replace(/^\+/, '').split(':').at(-1)!.replace(/^refs\/heads\//, '')));
  });
}
// Does it speak of this branch? One whose name is a word is meant only where git takes a branch.
export function namesBranch(command: string, branch: string): boolean {
  if (ONE_WORD.test(branch)) return pushesTo(command).includes(branch) || [...command.matchAll(NAMES)].some(([, verb, rest]) => verb !== 'push' && rest!.split(/\s+/).includes(branch));
  return new RegExp(`(?<![\\w./-])(?:refs/heads/)?${branch.replace(/[^\w/-]/g, '\\$&')}(?![\\w-]|[./]\\w)`).test(command);
}
const idOf = (branch: string): Id => `refs/heads/${branch}`;
const namesOf = (all: readonly Named[]): TaskNames =>
  new TaskNames(all.map(({ branch, folder, pull }) => ({ id: idOf(branch), name: '', baseBranch: '', branch: ONE_WORD.test(branch) ? null : branch, worktreePath: folder, ...(pull ? { pull: { number: pull } } : {}) }) as unknown as Task), []);

function shown({ name, input }: Call): string {
  const args = toolArgs(input);
  if (name === 'ExitPlanMode') return typeof args.plan === 'string' ? args.plan : '';
  const asks = (Array.isArray(args.questions) ? args.questions : []) as { question?: unknown; options?: { label?: unknown; description?: unknown }[] }[];
  return asks.flatMap((q) => [q?.question, ...(Array.isArray(q?.options) ? q.options.map((o) => `- ${o?.label ?? ''}: ${o?.description ?? ''}`) : [])]).filter(Boolean).join('\n');
}

// others: the other branches that he may speak of. since: nothing before that is read.
export async function workOf(store: Store, lead: Chat, by: Pusher, branch: Named, others: readonly Named[], whole: Whole, since: IsoTime): Promise<BranchWork> {
  const source = new SayingsIn(store);
  const reader = source.reader(lead.id);
  const pause = pauses();
  const said: Said[] = [];
  const cut = new Map<number, Call>(); // by line
  const ids = new Map<string, string>(); // the call that started an agent -> the CLI's id of it
  const asks = new Set<string>();
  const creates = new Map<string, { command: string; agent: string | null }>();
  const pulls: { command: string; agent: string | null; pull: number }[] = [];
  const pushed: { command: string; agent: string }[] = []; // by agents
  let own: IsoTime | null = null; // its own first command that has the branch in it
  const outside = (seq: number) => !!lead.found || !!lead.outside?.some(([from, to]) => seq >= from && (to === null || seq <= to));
  const me = { chatId: lead.id };
  for (let after: number | null = 0; after !== null; await pause()) {
    const page = source.page(lead.id, after, since);
    for (const e of page.events) {
      const { item, seq, at } = e;
      if (item.type === 'subagent' && item.agentId) ids.set(item.callId, item.agentId);
      if (item.type === 'tool_call') {
        if (isCut(item.input)) cut.set(seq, item);
        const command = isShell(item.name) ? ranIn(item.name, item.input) : '';
        if (CREATES.test(command)) creates.set(item.callId, { command, agent: item.subagentOf });
        if (item.subagentOf && gitDoes(command).includes('push')) pushed.push({ command, agent: item.subagentOf });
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
    for (const m of between) if (m.kind !== 'user' && m.kind !== 'shell' && ['delivered', 'answered'].includes(m.status)) said.push({ kind: m.kind, from: { chatId: m.from }, to: { chatId: m.to as Id }, at: m.at, chatId: m.to as Id, text: m.text, messageId: m.id });
  }
  said.sort((a, b) => a.at.localeCompare(b.at));

  // Whose pull request is which.
  const mine = idOf(branch.branch);
  const all = [branch, ...others];
  const numbers = new Map(all.flatMap((n) => (n.pull ? [[idOf(n.branch), n.pull]] : [])));
  const first = namesOf(all);
  for (const { command, agent, pull } of pulls) {
    const named = first.in(command);
    const of = named.size === 1 ? [...named][0]! : !named.size && !other && agent === by.agent ? mine : null;
    if (of) numbers.set(of, pull);
  }
  const names = namesOf(all.map((n) => ({ ...n, pull: numbers.get(idOf(n.branch)) ?? null })));

  // Which agents worked for it. One without a name in its order works for the one that started it.
  const agentIn = (x: Said['from'] | null): string | null => (x && typeof x !== 'string' && x.chatId === lead.id ? (x.agent ?? null) : null);
  const given = new Map<string, Set<Id>>();
  for (const s of said) {
    const [from, to] = [agentIn(s.from), agentIn(s.to)];
    if (s.kind === 'order' && to) given.set(to, new Set([...(given.get(to) ?? (from && given.get(from)) ?? []), ...names.in(s.text)]));
  }
  const agents = new Set([...given].flatMap(([agent, of]) => (of.size === 1 && of.has(mine) ? [agent] : [])));
  for (const { command, agent } of pushed) if (names.in(command).has(mine) || pushesTo(command).includes(branch.branch)) agents.add(agent);
  if (!other) for (let a = by.agent, n = 0; a && n < 20; a = reader.agents.get(a)?.by ?? null, n++) agents.add(a);

  // The user's message that it began with.
  const isWork = (s: Said) => (s.kind === 'order' && agents.has(agentIn(s.to) ?? '')) || (!!other && s.to !== null && typeof s.to !== 'string' && s.to.chatId === other.id);
  const work = said.find(isWork)?.at ?? (own && own < by.at ? own : by.at);
  const his = said.filter((s) => s.kind === 'order' && s.from === 'user' && s.tool !== 'shell' && s.text.trim());
  let start = his.findLastIndex((s) => s.at <= work);
  for (let n = 0; n < BACK.steps && start > 0 && his[start]!.text.length < SHORT && Date.parse(his[start]!.at) - Date.parse(his[start - 1]!.at) < BACK.ms; n++) start--;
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
  const isNew = newReports();
  let speaks = false; // what it heard or gave out last was about this branch
  for (const s of said) {
    const named = s.kind === 'order' || s.kind === 'words' ? names.in(s.text) : new Set<Id>();
    const reported = isNew(s);
    const [from, to] = [agentIn(s.from), agentIn(s.to)];
    if (s.kind === 'order' && s.from === 'user') {
      speaks = named.has(mine);
      if (s.tool !== 'shell' && s.at >= began && (s === his[start] || !named.size || speaks)) asked!.push(s);
    } else if (s.kind === 'order' && to) {
      speaks = agents.has(to);
      if (speaks) orders!.push(s);
    } else if (s.kind === 'words' && !from) {
      if (s.at < began) continue;
      told!.push(s);
      if (named.size ? named.has(mine) : speaks) about.add(s);
    } else if (reported && from) {
      speaks = agents.has(from);
      if (speaks) reports!.push(s);
    } else if (other && typeof s.from !== 'string' && s.messageId) {
      speaks = true;
      (s.from.chatId === other.id ? reports! : orders!).push(s);
    }
  }
  const at = told!.map((s) => about.has(s));
  const nameOf = (s: Said) => (agentIn(s.from) ? (reader.agents.get(agentIn(s.from)!)?.name ?? 'Subagent') : other!.name);
  return {
    began,
    asked: asked!.map(({ at, text }) => ({ at, text })),
    orders: (await full(orders!)).map((s) => ({ at: s.at, to: agentIn(s.to) ? 'an agent' : other!.name, text: s.text })),
    reports: (await full(reports!)).map((s): HeardReport => {
      const [agent, name] = [agentIn(s.from), nameOf(s)];
      const place = agent ? { chatId: lead.id, seq: s.seq! } : { chatId: other!.id, seq: source.lastUpTo(other!.id, s.at) || 1 };
      return { by: { chatId: place.chatId, ...(agent ? { agent: name } : {}) }, name, at: s.at, text: s.text, place, got: true, ...(agent ? { agent } : { messageId: s.messageId }) };
    }),
    told: (await full(told!)).map((s, i): ToldWords => ({ chatId: lead.id, name: null, at: s.at, text: s.text, place: { chatId: lead.id, seq: s.seq! }, about: at[i] })),
    whose: [
      { chatId: lead.id, times: [{ from: began }], agents, own: (command) => ((of) => of.has(mine) || (!of.size && !other && !by.agent))(names.in(command)) },
      ...(other ? [{ chatId: other.id, times: [{ from: said.find(isWork)?.at ?? began }] }] : []),
    ],
    agents,
    pull: numbers.get(mine) ?? null,
  };
}
