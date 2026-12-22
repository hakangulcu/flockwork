// The agents of a chat, as lines of a tree: on its card, or all of them below the cards of the area once the user unfolds
// them. Pure.
import type { ChatAgent, Id } from '../../shared/protocol';
import { countsOf } from '../taskFold';

const MANY = 7; // so many under one agent are a line that says how many
const LEVELS = 3; // of a tree; what is deeper is counted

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
      if (kids.length >= MANY && !open.includes(a.id)) out.push({ key: `${a.id}/`, depth: depth + 1, a: null, group: all(a.id) });
      else add(a.id, depth + 1);
    }
  };
  add(null, 0);
  return out;
}

export function countsText(agents: readonly ChatAgent[]): string {
  const { done, failed, stopped } = countsOf(agents);
  if (done === agents.length) return done > 1 ? 'all done' : 'done';
  return [failed && `${failed} failed`, stopped && `${stopped} stopped`, done && `${done} done`].filter(Boolean).join(', ');
}

// The same with who works, as a card says it. Few agents have it beside their number, with the two that say the most, and
// the others on a line of its own: a count is never cut.
export const MANY_AGENTS = 10;
export function tallyText(agents: readonly ChatAgent[]): string {
  const { working, done, failed, stopped } = countsOf(agents);
  if (!working && !failed && !stopped) return 'all done';
  const parts = [failed && `${failed} failed`, working && `${working} work`, stopped && `${stopped} stopped`, done && `${done} done`].filter(Boolean);
  return parts.slice(0, agents.length < MANY_AGENTS || agents.length > 999 ? 2 : 3).join(', ');
}
