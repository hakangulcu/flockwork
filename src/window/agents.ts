// A chat's agents as the window lists them: each under the one that started it, in the order they started.
import type { Chat, ChatAgent } from '../shared/protocol';

export interface AgentLine {
  agent: ChatAgent;
  depth: number;
}

export function agentTree(agents: readonly ChatAgent[]): AgentLine[] {
  const ids = new Set(agents.map((a) => a.id));
  const under = new Map<string | null, ChatAgent[]>();
  for (const a of agents) {
    const parent = a.parentId && ids.has(a.parentId) ? a.parentId : null;
    under.set(parent, [...(under.get(parent) ?? []), a]);
  }
  const out: AgentLine[] = [];
  const add = (parent: string | null, depth: number) => {
    for (const agent of under.get(parent) ?? []) {
      out.push({ agent, depth });
      add(agent.id, depth + 1);
    }
  };
  add(null, 0);
  return out;
}

export const workingAgents = (c: Chat): ChatAgent[] => (c.agents ?? []).filter((a) => a.state === 'working');

// What the map shows under a card: the working ones, `max` lines at most. One whose starter has ended stands under the
// nearest one that still works.
export function mapLines(c: Chat, max: number): { lines: AgentLine[]; more: number } {
  const working = workingAgents(c);
  const byId = new Map(c.agents?.map((a) => [a.id, a]));
  const shownParent = (a: ChatAgent): string | null => {
    const p = a.parentId ? byId.get(a.parentId) : undefined;
    return !p ? null : p.state === 'working' ? p.id : shownParent(p);
  };
  const all = agentTree(working.map((a) => ({ ...a, parentId: shownParent(a) })));
  return { lines: all.slice(0, max), more: Math.max(0, all.length - max) };
}

export const agentState = (a: ChatAgent): string => ({ working: 'working', done: 'finished', failed: 'did not finish' })[a.state];
