// The agents of a chat, as lines of a tree: on its card, or all of them below the cards of the area once the user unfolds
// them. Pure.
import type { ChatAgent, Id } from '../../shared/protocol';
import { agentLines, countsOf, type AgentLine } from '../agents';

const MANY = 7; // so many under one agent are a line that says how many
const LEVELS = 3; // of a tree; what is deeper is counted

export type { AgentLine };

// The tree, a line each. `open`: the groups the user unfolded.
export const linesOf = (agents: readonly ChatAgent[], open: readonly Id[] = [], now = 0): AgentLine[] => agentLines(agents, { open, now, levels: LEVELS, many: MANY });

// How far they are, as a card says it. Few agents have it beside their number, with the two that say the most, and the others
// on a line of its own: a count is never cut.
export const MANY_AGENTS = 10;
export function tallyText(agents: readonly ChatAgent[]): string {
  const { working, done, failed, stopped } = countsOf(agents);
  if (done === agents.length) return 'all done';
  const parts = [failed && `${failed} failed`, working && `${working} work`, stopped && `${stopped} stopped`, done && `${done} done`].filter(Boolean);
  return parts.slice(0, agents.length < MANY_AGENTS || agents.length > 999 ? 2 : 3).join(', ');
}
