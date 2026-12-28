// Which chat pushed a branch, for unheard-branches.ts. Git says when it was pushed, and the lines of the chats which commands ran then. In doubt
// nobody did: the look goes to the account of that chat, and speaks of what it told the user.
import type { Chat, IsoTime } from '../shared/protocol.js';
import { wentOn } from '../shared/checks.js';
import { isShell, ranIn, toolArgs } from '../shared/request.js';
import { gitDoes } from './record.js';
import { pauses, SayingsIn } from './sayings.js';
import type { Store } from './store.js';
import { namesBranch, pushesTo, type Pusher, type Whole } from './unheard-lead.js';
import type { Head } from './unheard-pushed.js';
import { inside } from './worktrees.js';

const LONG_MS = 2 * 3_600_000; // a push behind the turn, or whose hooks run all tests, began so long before it was through
const WRITES = ['commit', 'merge', 'push', 'rebase', 'cherry-pick', 'revert', 'am'];
const GOES = /\b(?:cd|pushd|checkout|switch)\b|\s-C\s/;

export interface Around {
  store: Store;
  whole: Whole;
  heads: readonly Head[];
  folders: ReadonlyMap<string, string>; // of the branches that are checked out
}
interface Call extends Pusher {
  callId: string;
  command: string;
  fit: number; // how surely it was this branch
}

const forms = (folder: string): string[] => [folder, folder.replace(/^\/private/, '')];
// The branch in whose folder it says that it runs: one folder can lie in another.
const folderIn = (text: string, folders: ReadonlyMap<string, string>): string | undefined =>
  [...folders].filter(([, f]) => forms(f).some((x) => new RegExp(`${x.replace(/[^\w/-]/g, '\\$&')}(?![\\w.-])`).test(text))).sort(([, a], [, b]) => b.length - a.length)[0]?.[0];
export const branchAt = (cwd: string, folders: ReadonlyMap<string, string>): string | undefined => [...folders].filter(([, f]) => forms(f).some((x) => inside(cwd, x))).sort(([, a], [, b]) => b.length - a.length)[0]?.[0];

// 4: it names the branch to git, or git named it. 3: it names it. 2: it runs in its folder. 1: it says nothing of a branch. 0: it was another one.
function fitOf(command: string, printed: string, head: Head, { heads, folders }: Around): number {
  const to = pushesTo(command);
  if (to.includes(head.branch) || new RegExp(`-> ${head.branch.replace(/[^\w/-]/g, '\\$&')}(?:\\s|$)`, 'm').test(printed)) return 4;
  if (to.length && !to.includes(null)) return 0;
  const there = folderIn(command, folders);
  if (there && there !== head.branch) return 0;
  if (namesBranch(command, head.branch)) return 3;
  return there ? 2 : heads.some((h) => h.branch !== head.branch && namesBranch(command, h.branch)) ? 0 : 1;
}

const cliOf = (store: Store, chat: Chat, agent: string | null): string | null => agent && (new SayingsIn(store).idOf(chat.id, agent) ?? agent);
// On which branch the session file has that line. Null: it does not say, or the command went elsewhere first.
async function branchOf(c: Call, { store, whole }: Around): Promise<string | null> {
  const found = await whole(c.chat, cliOf(store, c.chat, c.agent), [c.callId]).catch(() => null);
  return GOES.test(c.command) ? null : (found?.get(c.callId)?.branch ?? null);
}

// Of the calls of one kind. Undefined: none fits. Null: two chats fit, and nobody can tell which of them it was.
async function oneOf(calls: Call[], head: Head, around: Around): Promise<Pusher | null | undefined> {
  const best = Math.max(0, ...calls.map((c) => c.fit));
  let top = calls.filter((c) => c.fit === best && best > 0).sort((a, b) => b.at.localeCompare(a.at));
  if (best === 1) {
    const on = await Promise.all(top.map((c) => branchOf(c, around)));
    const sure = top.filter((_, i) => on[i] === head.branch);
    top = sure.length ? sure : top.filter((_, i) => on[i] === null);
  }
  return new Set(top.map((c) => c.chat.id)).size > 1 ? null : top[0];
}

export async function pusherOf(chats: readonly Chat[], head: Head, pushed: number, around: Around): Promise<Pusher | null> {
  const { store } = around;
  const source = new SayingsIn(store);
  const pause = pauses();
  const [from, to] = [pushed - LONG_MS, pushed + 5 * 60_000].map((ms) => new Date(ms).toISOString()) as [IsoTime, IsoTime];
  const then: Call[] = []; // that ran at that moment
  const behind: Call[] = []; // that may have: they went on behind the turn, or nobody knows when they ended
  for (const chat of chats) {
    const open = new Map<string, Call & { on: boolean }>();
    for (let after: number | null = source.lastUpTo(chat.id, from); after !== null; await pause()) {
      const page = source.page(chat.id, after, from);
      after = page.to;
      for (const { item, seq, at } of page.events) {
        if (at > to) after = null;
        if (item.type === 'tool_call' && Date.parse(at) < pushed + 1_999 && isShell(item.name)) {
          const command = ranIn(item.name, item.input);
          if (gitDoes(command).includes('push')) open.set(item.callId, { chat, agent: item.subagentOf, at, callId: item.callId, command, fit: 0, on: toolArgs(item.input).run_in_background === true });
        } else if (item.type === 'tool_result' && open.has(item.callId)) {
          const { on, ...c } = open.get(item.callId)!;
          open.delete(item.callId);
          const got = source.line(chat.id, seq)?.item;
          const printed = got?.type === 'tool_result' ? got.text : '';
          const call = { ...c, fit: fitOf(c.command, printed, head, around) };
          if (on || wentOn(printed)) behind.push(call);
          else if (Date.parse(at) >= pushed - 1_000) then.push(call); // one that was over before pushed something else
        }
      }
    }
    for (const { on: _, ...c } of open.values()) behind.push({ ...c, fit: fitOf(c.command, '', head, around) });
  }
  const now = await oneOf(then, head, around);
  return now === undefined ? ((await oneOf(behind, head, around)) ?? null) : now;
}

// Did one of these chats write on the branch, as far as nobody can rule it out?
export async function mayHaveWritten(chats: readonly Chat[], head: Head, from: number, to: number, around: Around): Promise<boolean> {
  const { store, folders } = around;
  const folder = folders.get(head.branch);
  const source = new SayingsIn(store);
  const pause = pauses();
  const since = new Date(from).toISOString();
  for (const chat of chats) {
    const at = branchAt(chat.cwd, folders);
    const calls: Call[] = [];
    for (let after: number | null = source.lastUpTo(chat.id, since); after !== null; await pause()) {
      const page = source.page(chat.id, after, since);
      after = page.to;
      for (const e of page.events) {
        const { item } = e;
        if (Date.parse(e.at) > to) after = null;
        else if (item.type === 'tool_call') {
          if (at === head.branch) return true;
          if (!isShell(item.name)) {
            if (folder && folderIn(JSON.stringify(item.input ?? ''), folders) === head.branch) return true;
            continue;
          }
          const command = ranIn(item.name, item.input);
          if (!gitDoes(command).some((d) => WRITES.includes(d))) continue;
          const fit = fitOf(command, '', head, around);
          if (fit > 1) return true;
          if (fit) calls.push({ chat, agent: item.subagentOf, at: e.at, callId: item.callId, command, fit });
        }
      }
    }
    for (const c of calls) {
      const on = await branchOf(c, around);
      if (on === null || on === head.branch) return true;
    }
  }
  return false;
}
