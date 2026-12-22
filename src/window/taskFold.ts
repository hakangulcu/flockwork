// Rollup status and attention summary for a task, shared by folded map cards, the chat tree, and TaskPanel.
import type { Chat, ChatAgent } from '../shared/protocol';
import { workingAgents } from './agents';
import { Model, isQuiet, isWorking, type Shape } from './model';

export interface TaskSummary {
  dot: Shape; // 'new': no chats
  border: 'waiting' | 'bad' | '';
  needCount: number; // chats counted as needing you
  badCount: number; // chats crashed or at account limit
  working: number;
  agents: number;
  alerts: Chat[]; // every chat that waits for the user, crashed, or hit its account limit (most urgent first)
}

export function chatUrgency(model: Model, c: Chat): number {
  if (model.waitsForYou(c)) return 0;
  if (isQuiet(c) || model.needsYou(c)) return 1;
  if (c.state === 'crashed') return 2;
  if (c.state === 'account_limit') return 3;
  if (isWorking(c)) return 4;
  return 5;
}

// The sign of chats of which none wants anything from the user: a task's in the chats list, and an area's on the map.
export function signTogether(model: Model, chats: readonly Chat[]): Shape {
  const signs = new Set(chats.map((c) => model.dot(c)));
  return (['offline', 'working', 'starting', 'blocked', 'unread', 'done', 'new', 'paused'] as const).find((s) => signs.has(s)) ?? 'new';
}

export function taskSummary(model: Model, chats: readonly Chat[]): TaskSummary {
  const needs = chats.filter((c) => model.needsYou(c));
  const waiting = chats.filter((c) => model.waitsForYou(c) || isQuiet(c) || (model.needsYou(c) && c.state !== 'crashed'));
  const crashed = chats.filter((c) => c.state === 'crashed');
  const limited = chats.filter((c) => c.state === 'account_limit');
  const working = chats.filter(isWorking).length;
  const agents = chats.reduce((n, c) => n + workingAgents(c).length, 0);
  const alerts = chats
    .filter((c) => model.needsYou(c) || model.waitsForYou(c) || isQuiet(c) || c.state === 'crashed' || c.state === 'account_limit')
    .sort((a, b) => chatUrgency(model, a) - chatUrgency(model, b));

  const hasWait = waiting.length > 0;
  const hasBad = crashed.length > 0 || limited.length > 0;
  const dot = hasWait ? 'waiting' : crashed.length > 0 ? 'crashed' : limited.length > 0 ? 'limit' : signTogether(model, chats);
  const border = hasWait ? 'waiting' : hasBad ? 'bad' : '';
  return { dot, border, needCount: needs.length, badCount: crashed.length + limited.length, working, agents, alerts };
}

// Consistent chat-count label and tooltip wording across sidebar, folded cards, and project cards.
export const chatsText = (n: number) => `${n} ${n === 1 ? 'chat' : 'chats'}`;
export const agentsText = (n: number) => `${n} ${n === 1 ? 'agent' : 'agents'}`;

export function countsOf(agents: readonly ChatAgent[]): Record<ChatAgent['state'], number> {
  const n = { working: 0, done: 0, failed: 0, stopped: 0 };
  for (const a of agents) n[a.state]++;
  return n;
}

export function chatsTitle(chats: readonly Chat[], where: string): string {
  const w = chats.filter(isWorking).length;
  return `${chatsText(chats.length)} ${where}${w ? `, ${w} working` : ''}`;
}
