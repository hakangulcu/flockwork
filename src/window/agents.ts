// A chat's agents as the window lists them: each under the one that started it, in the order they started.
import type { Chat, ChatAgent } from '../shared/protocol';
import type { Shape } from './model';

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

// Those that work first, each with the ones above it; else as they started.
export function workFirst(agents: readonly ChatAgent[]): ChatAgent[] {
  const byId = new Map(agents.map((a) => [a.id, a]));
  const busy = new Set<ChatAgent>();
  for (const a of agents) if (a.state === 'working') for (let at: ChatAgent | undefined = a; at && !busy.has(at); at = byId.get(at.parentId ?? '')) busy.add(at);
  return [...agents].sort((a, b) => Number(busy.has(b)) - Number(busy.has(a)));
}

export const workingAgents = (c: Chat): ChatAgent[] => (c.agents ?? []).filter((a) => a.state === 'working');

export const agentState = (a: ChatAgent): string => ({ working: 'working', done: 'finished', failed: 'did not finish', stopped: 'stopped' })[a.state];
// The dot of an agent, as chats have them.
export const agentDot = (a: ChatAgent): Shape => ({ working: 'working', done: 'done', failed: 'crashed', stopped: 'paused' } as const)[a.state];

// Who started it: another agent, or the chat itself.
export const startedBy = (c: Chat, a: ChatAgent): ChatAgent | Chat => c.agents?.find((x) => x.id === a.parentId) ?? c;
