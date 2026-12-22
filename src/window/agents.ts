// A chat's agents as the window lists them, in the panel and on the map: what goes wrong or gives no sign first, then those
// at work, then those that ended; each under the one that started it, those of a workflow under its name and phase. Pure.
import { span } from '../shared/describe';
import type { Chat, ChatAgent, Id } from '../shared/protocol';
import type { Shape } from './model';

export const SILENT_MS = 5 * 60_000; // as long as for a chat
const FEW = 5; // so many that ended side by side are one line

export interface AgentLine {
  key: Id;
  depth: number;
  a: ChatAgent | null; // null: a line about a group
  group: ChatAgent[]; // that group; for an agent what it started below the last level
  is?: 'run' | 'ended'; // of a group: a phase of a workflow, or those that ended. Missing: what one agent started
  open?: boolean; // of a group: its agents stand below it. Missing: they always do
}

export interface Listing {
  open?: readonly Id[] | 'all'; // the groups the user unfolded: see foldOf
  now?: number;
  levels?: number; // of agents under agents; what is deeper is counted
  many?: number; // so many under one agent are a line that says how many
}

/* ---------- one agent ---------- */

export const workingAgents = (c: Chat): ChatAgent[] => (c.agents ?? []).filter((a) => a.state === 'working');

export const agentState = (a: ChatAgent): string => ({ working: 'working', done: 'finished', failed: 'did not finish', stopped: 'stopped' })[a.state];
// The dot of an agent, as chats have them.
export const agentDot = (a: ChatAgent): Shape => ({ working: 'working', done: 'done', failed: 'crashed', stopped: 'paused' } as const)[a.state];

// Who started it: another agent, or the chat itself.
export const startedBy = (c: Chat, a: ChatAgent): ChatAgent | Chat => c.agents?.find((x) => x.id === a.parentId) ?? c;

// It works since then: an agent that was called again counts from there.
export const worksSince = (a: ChatAgent): string => a.wokenAt ?? a.startedAt;
const signAt = (a: ChatAgent): number => Date.parse(a.lastAt ?? '') || Infinity; // not known: it is not silent
const ends = (a: ChatAgent): number => Date.parse(a.endedAt ?? '') || 0;

// What it does or brought back, and since when it works or how long ago it ended. sign: when one under it last gave a sign.
export function doingOf(a: ChatAgent, now: number, sign = signAt(a)): { text: string; time: string } {
  const silent = now - sign >= SILENT_MS;
  const text =
    a.state === 'working'
      ? `${silent ? `No sign for ${span(now - sign)}: ` : ''}${a.step ?? 'Working'}`
      : a.state === 'done'
        ? (a.result ?? 'Done')
        : `${a.state === 'failed' ? 'Failed' : 'Stopped'}${a.result ? `: ${a.result}` : ''}`;
  const ms = now - (a.state === 'working' ? Date.parse(worksSince(a)) : ends(a));
  return { text, time: a.state === 'working' ? span(Math.max(0, ms)) : `${span(Math.max(0, ms))} ago` };
}

/* ---------- their order ---------- */

type Rank = readonly [rank: 0 | 1 | 2 | 3, at: number]; // failed, silent, at work, over; then the lower number first
const before = (x: Rank, y: Rank): number => x[0] - y[0] || x[1] - y[1];

interface Unit {
  key: Id;
  a: ChatAgent | null;
  run?: ChatAgent['run'];
  kids: Unit[];
  rank: Rank; // of the most urgent in it
  all: ChatAgent[]; // it and what is under it
}

// What stands side by side, in its order.
function unitsOf(agents: readonly ChatAgent[], now: number): { units: Unit[]; signs: Map<Id, number> } {
  const ids = new Set(agents.map((a) => a.id));
  const under = new Map<Id | null, ChatAgent[]>();
  for (const a of agents) {
    const by = a.parentId && a.parentId !== a.id && ids.has(a.parentId) ? a.parentId : null;
    const list = under.get(by);
    if (list) list.push(a);
    else under.set(by, [a]);
  }
  const signs = new Map<Id, number>(); // one that waits for its own agents is as silent as they are
  const sorted = (list: Unit[]) => list.sort((x, y) => before(x.rank, y.rank));
  const unit = (a: ChatAgent): Unit => {
    const kids = sorted((under.get(a.id) ?? []).map(unit));
    const sign = Math.max(signAt(a), ...kids.flatMap((k) => (k.a!.state === 'working' ? [signs.get(k.a!.id)!] : [])));
    signs.set(a.id, sign);
    const own: Rank = a.state === 'failed' ? [0, -ends(a)] : a.state !== 'working' ? [3, -ends(a)] : now - sign >= SILENT_MS ? [1, sign] : [2, Date.parse(a.startedAt)];
    return { key: a.id, a, kids, rank: kids.length && before(kids[0]!.rank, own) < 0 ? kids[0]!.rank : own, all: [a, ...kids.flatMap((k) => k.all)] };
  };
  const units: Unit[] = [];
  const runs = new Map<Id, Unit>();
  for (const u of (under.get(null) ?? []).map(unit)) {
    const { run } = u.a!;
    if (!run) {
      units.push(u);
      continue;
    }
    const key = `run:${run.id}:${run.phase}`;
    const head = runs.get(key);
    if (head) head.kids.push(u);
    else {
      const made: Unit = { key, a: null, run, kids: [u], rank: u.rank, all: [] };
      runs.set(key, made);
      units.push(made);
    }
  }
  for (const r of runs.values()) {
    r.kids = sorted(r.kids);
    r.rank = r.kids[0]!.rank;
    r.all = r.kids.flatMap((k) => k.all);
  }
  return { units: sorted(units), signs };
}

export const lastSigns = (agents: readonly ChatAgent[], now: number): Map<Id, number> => unitsOf(agents, now).signs;

// The name under which `open` has a group: of what one agent started that agent's id.
export const foldOf = (key: Id): Id => key.replace(/\/$/, '');

// The whole list, a line each.
export function agentLines(agents: readonly ChatAgent[], { open = [], now = 0, levels = Infinity, many = Infinity }: Listing = {}): AgentLine[] {
  const out: AgentLine[] = [];
  const opened = (key: Id) => open === 'all' || open.includes(key);
  const add = (units: readonly Unit[], by: Id, depth: number, level: number) => {
    const over = units.filter((u) => u.rank[0] === 3);
    const folds = over.length >= FEW;
    for (const u of units) if (!folds || u.rank[0] !== 3) one(u, depth, level);
    if (!folds) return;
    const key = `ended:${by}`;
    out.push({ key, depth, a: null, group: over.flatMap((u) => u.all), is: 'ended', open: opened(key) });
    if (opened(key)) for (const u of over) one(u, depth, level);
  };
  const one = (u: Unit, depth: number, level: number) => {
    if (!u.a) {
      const over = u.rank[0] === 3 && u.kids.length >= FEW;
      out.push({ key: u.key, depth, a: null, group: u.all, is: 'run', ...(over ? { open: opened(u.key) } : {}) });
      if (!over) add(u.kids, u.key, depth + 1, level);
      else if (opened(u.key)) for (const k of u.kids) one(k, depth + 1, level);
      return;
    }
    const last = level === levels - 1;
    out.push({ key: u.key, depth, a: u.a, group: last ? u.all.slice(1) : [] });
    if (last || !u.kids.length) return;
    if (u.kids.length >= many && !opened(u.key)) out.push({ key: `${u.key}/`, depth: depth + 1, a: null, group: u.all.slice(1), open: false });
    else add(u.kids, u.key, depth + 1, level + 1);
  };
  add(unitsOf(agents, now).units, '', 0, 0);
  return out;
}

// The lines as they stand, with what their agents do now: nothing moves under the pointer. Those that came since: `more`.
export function heldLines(lines: readonly AgentLine[], agents: readonly ChatAgent[]): { lines: AgentLine[]; more: AgentLine[] } {
  const now = new Map(agents.map((a) => [a.id, a]));
  const has = new Set(lines.flatMap((l) => [...(l.a ? [l.a.id] : []), ...l.group.map((g) => g.id)]));
  const as = (a: ChatAgent) => now.get(a.id) ?? a;
  return {
    lines: lines.map((l) => ({ ...l, a: l.a && as(l.a), group: l.group.map(as) })),
    more: agents.filter((a) => !has.has(a.id)).map((a) => ({ key: a.id, depth: 0, a, group: [] })),
  };
}

/* ---------- groups in words ---------- */

export function countsOf(agents: readonly ChatAgent[]): Record<ChatAgent['state'], number> {
  const n = { working: 0, done: 0, failed: 0, stopped: 0 };
  for (const a of agents) n[a.state]++;
  return n;
}

// "2 failed, 13 at work, 11 done"
export function farText(agents: readonly ChatAgent[]): string {
  const n = countsOf(agents);
  if (n.done === agents.length) return n.done > 1 ? 'all done' : 'done';
  return [n.failed && `${n.failed} failed`, n.working && `${n.working} at work`, n.stopped && `${n.stopped} stopped`, n.done && `${n.done} done`].filter(Boolean).join(', ');
}

// What the line of a group says: its name, and how far it is.
export function groupText({ group, is }: Pick<AgentLine, 'group' | 'is'>): { name: string; far: string } {
  const run = is === 'run' ? group[0]?.run : undefined;
  if (run) return { name: [run.name, run.phase].filter(Boolean).join(', '), far: group.length === 1 ? farText(group) : farText(group).replace(/^all done$/, `${group.length} done`) };
  const { done, stopped } = countsOf(group);
  if (is === 'ended') return { name: `${group.length} ${stopped ? 'ended' : 'done'}`, far: stopped && done ? `${stopped} stopped` : '' };
  return { name: `${group.length} ${group.length === 1 ? 'agent' : 'agents'}`, far: farText(group) };
}
