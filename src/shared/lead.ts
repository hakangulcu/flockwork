import type { Chat } from './protocol.js';

// Who leads a task: the oldest chat that no other of its chats leads. By age, not by what it does now: what he writes must not
// change its reader while he writes.
export function leadOf(chats: readonly Chat[]): Chat | undefined {
  const its = new Set(chats.map((c) => c.id));
  const roots = chats.filter((c) => !c.parentId || !its.has(c.parentId)).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  return roots.find((c) => !c.closedAt) ?? roots[0];
}
