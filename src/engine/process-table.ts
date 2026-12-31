// The list of processes for the looks at the chats that are open outside the app. One `ps` over all of this Mac takes 0.15 s
// of a core with 1,600 processes, and there is a look every second or two. So the CLIs' own signs are asked first, and the
// list is read again only when one of them is new; what has ended goes from the list that is there.
import type { Account } from '../shared/protocol.js';
import { isPidAlive, listProcesses, type Process } from './adapters/common.js';
import type { Adapter } from './adapters/types.js';

const READ_AGAIN_MS = 5 * 60_000; // whatever the signs say: each chat that a look can find has one, its record (Claude) or its process (agy, codex)
const MAY_BE_CLI = /claude|agy/;

export type ProcessTable = (open: ReadonlyMap<Adapter, Account[]>) => Promise<Process[]>;

export function processTable(list = listProcesses, alive = isPidAlive): ProcessTable {
  let table: Process[] = [];
  let readAt = -Infinity;
  let known = new Set<string>(); // the signs there were when the list was read, or since
  let clis = new Set<number>(); // who can end: the others only stand above them, and what stood there is what counts
  return async (open) => {
    const asked = await Promise.all([...open].map(([adapter, accounts]) => adapter.openSigns?.(accounts).catch(() => null) ?? null));
    const signs = asked.includes(null) ? null : new Set(asked.flatMap((s) => s!));
    if (!signs || performance.now() - readAt > READ_AGAIN_MS || [...signs].some((s) => !known.has(s))) {
      table = await list();
      readAt = table.length ? performance.now() : -Infinity;
      const told = new Set([...(signs ?? [])].map((s) => parseInt(s, 10))); // most begin with the process
      clis = new Set(table.filter((p) => told.has(p.pid) || MAY_BE_CLI.test(p.command)).map((p) => p.pid));
    } else {
      const ended = new Set([...clis].filter((pid) => !alive(pid)));
      if (ended.size) table = table.filter((p) => !ended.has(p.pid));
      for (const pid of ended) clis.delete(pid);
    }
    known = signs ?? new Set();
    return table;
  };
}
