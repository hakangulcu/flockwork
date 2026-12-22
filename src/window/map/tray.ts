// The agents of a chat, as the map draws them. Under its card: up to six are a line each, more are a cluster of dots with
// their count and the failed ones by name. Unfolded they are the whole tree, below all cards of the area. Pure.
import type { Chat, ChatAgent, Id } from '../../shared/protocol';
import { workingAgents } from '../agents';
import { countsOf } from '../taskFold';
import { LINE } from './layout';

const CLUSTER = 7; // so many are a cluster
const LEVELS = 3; // of a tree; what is deeper is counted
export const DOT = 12;
const DOT_COLS = 11; // what the narrowest card has room for
const TOP = 8; // between the card and its agents
const NAMED = 2; // failed ones by name

export interface AgentLine {
  key: Id;
  depth: number;
  a: ChatAgent | null; // null: a group that is folded, or the ones too many
  group: ChatAgent[]; // that group; for an agent what it started below the last level
}

// The tree, a line each. `open`: the groups the user unfolded, by the agent that started them.
export function linesOf(agents: readonly ChatAgent[], open: readonly Id[] = []): AgentLine[] {
  const ids = new Set(agents.map((a) => a.id));
  const under = new Map<Id | null, ChatAgent[]>();
  for (const a of agents) {
    const by = a.parentId && a.parentId !== a.id && ids.has(a.parentId) ? a.parentId : null;
    under.set(by, [...(under.get(by) ?? []), a]);
  }
  const all = (id: Id): ChatAgent[] => (under.get(id) ?? []).flatMap((a) => [a, ...all(a.id)]);
  const out: AgentLine[] = [];
  const add = (by: Id | null, depth: number) => {
    for (const a of under.get(by) ?? []) {
      const kids = under.get(a.id) ?? [];
      out.push({ key: a.id, depth, a, group: depth === LEVELS - 1 ? all(a.id) : [] });
      if (depth === LEVELS - 1 || !kids.length) continue;
      if (kids.length >= CLUSTER && !open.includes(a.id)) out.push({ key: `${a.id}/`, depth: depth + 1, a: null, group: all(a.id) });
      else add(a.id, depth + 1);
    }
  };
  add(null, 0);
  return out;
}

export interface Foot {
  h: number; // with the gap above it
  as: 'lines' | 'cluster' | 'count';
  failed: ChatAgent[]; // by name in a cluster
}

const IN_TURN: Chat['state'][] = ['starting', 'working', 'needs_permission', 'asked_you', 'waiting_for_chat'];

// The ways its agents can show under its card, the fullest first: the layout takes the first that has room. After the turn
// only their count is left.
export function feetOf(c: Chat): Foot[] {
  const n = c.agents?.length ?? 0;
  if (!n) return [];
  const count: Foot = { h: TOP + LINE, as: 'count', failed: [] };
  if (!IN_TURN.includes(c.state) && !workingAgents(c).length) return [count];
  if (n < CLUSTER) return [{ h: TOP + n * LINE, as: 'lines', failed: [] }, ...(n > 1 ? [count] : [])];
  const dots: Foot = { h: TOP + 2 * 12 + 20 + 8 + Math.ceil(n / DOT_COLS) * DOT, as: 'cluster', failed: [] };
  const failed = c.agents!.filter((a) => a.state === 'failed').slice(0, NAMED);
  return [...(failed.length ? [{ ...dots, h: dots.h + 4 + failed.length * LINE, failed }] : []), dots, count];
}
export const footIn = (c: Chat, room: number): Foot | undefined => feetOf(c).find((f) => f.h <= room);

export function countsText(agents: readonly ChatAgent[]): string {
  const { done, failed } = countsOf(agents);
  if (done === agents.length) return done > 1 ? 'all done' : 'done';
  return [failed && `${failed} failed`, done && `${done} done`].filter(Boolean).join(', ');
}
