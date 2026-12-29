// Which chat pushed a branch, for unheard-branches.ts. Git says when it was pushed, and the lines of the chats which commands ran then. In doubt
// nobody did: the look goes to the account of that chat, and speaks of what it told the user.
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Chat, IsoTime } from '../shared/protocol.js';
import { wentOn } from '../shared/checks.js';
import { isShell, ranIn, toolArgs } from '../shared/request.js';
import { gitDoes } from './record.js';
import { pauses, SayingsIn } from './sayings.js';
import type { WholeCall } from './adapters/claude-whole.js';
import type { Store } from './store.js';
import { namesBranch, pushesTo, wayOf, WORD } from './unheard-commands.js';
import { isCut, type Pusher, type Whole } from './unheard-lead.js';
import type { Folders, Head, Pushed } from './unheard-pushed.js';
import { inside, real, realParent } from './worktrees.js';

const LONG_MS = 2 * 3_600_000; // a push behind the turn, or whose hooks run all tests, began so long before it was through
// The app reads the lines of its own chats some seconds after the CLI wrote them, and keeps them under that time. What the CLI wrote down counts;
// without it so many seconds are allowed for, in both directions.
export const READ_MS = 5_000;
const CUTS = 5; // commands that are read whole for one push
const LOOK_MS = 60_000; // so late a line can be, and is still looked up in the file of the CLI
const WRITES = ['commit', 'merge', 'push', 'rebase', 'cherry-pick', 'revert', 'am'];

export interface Around {
  store: Store;
  whole: Whole;
  heads: readonly Head[];
  folders: Folders;
}
export type Cuts = Map<string, string>; // the commands that were read whole for one push, by call. '': it was not found
interface Call extends Pusher {
  callId: string;
  command: string;
  fit: number; // how surely it was this branch
  line?: WholeCall; // as the CLI wrote it down
}

interface Ran {
  c: Call;
  exact: boolean;
  end: IsoTime | null;
  on: boolean; // behind the turn
}

type ByBranch = Folders['of'];
const forms = (folder: string): string[] => {
  const all = [folder, folder.replace(/^\/private/, '')];
  const home = os.homedir();
  return folder.startsWith(`${home}/`) ? [...all, ...['~', '$HOME', '${HOME}'].map((h) => h + folder.slice(home.length))] : all;
};
const plain = (text: string): string => text.replace(/[^\w/-]/g, '\\$&');
export const branchAt = (dir: string, of: ByBranch): string | undefined => [...of].filter(([, f]) => forms(f).some((x) => inside(dir, x))).sort(([, a], [, b]) => b.length - a.length)[0]?.[0];
// The branch in whose folder it says that it runs: one folder can lie in another.
const folderIn = (text: string, of: ByBranch): string | undefined =>
  [...of].filter(([, f]) => forms(f).some((x) => new RegExp(`${plain(x)}(?![\\w.-])`).test(text))).sort(([, a], [, b]) => b.length - a.length)[0]?.[0];

const PUSH = /\bgit\b[^\n;|&]{0,300}?\s(?=push(?:\s|$))/;
// Where it pushes, without a link in the path: so git names its folders.
function pushesIn(command: string, cwd: string | null): string | null {
  const push = PUSH.exec(command);
  const before = command.slice(0, push?.index ?? command.length).replace(/\([^()]*\)/g, ' '); // a shell of its own that is over
  let dir = wayOf(before, cwd).at(-1)!;
  for (const [, to] of (push?.[0] ?? '').matchAll(new RegExp(`\\s-C\\s+${WORD}`, 'g'))) dir = wayOf(`cd ${to}`, dir).at(-1)!;
  return dir && realParent(dir);
}
const isHere = (dir: string, { all }: Folders): boolean => all.some((f) => forms(f).some((x) => inside(dir, x)));

// 4: it names the branch to git, or git named it. 3: it names it. 2: it runs in its folder. 1: it says nothing of a branch. 0: it was another one.
function fitOf(command: string, printed: string, head: Head, { heads, folders }: Around): number {
  const dir = pushesIn(command, null);
  if (dir && !isHere(dir, folders)) return 0; // another repository
  const to = pushesTo(command);
  if (to.includes(head.branch) || new RegExp(`-> ${head.branch.replace(/[^\w/-]/g, '\\$&')}(?:\\s|$)`, 'm').test(printed)) return 4;
  if (to.length && !to.includes(null)) return 0;
  const there = folderIn(command, folders.of);
  if (there && there !== head.branch) return 0;
  if (namesBranch(command, head.branch)) return 3;
  return there ? 2 : heads.some((h) => h.branch !== head.branch && namesBranch(command, h.branch)) ? 0 : 1;
}

const cliOf = (store: Store, chat: Chat, agent: string | null): string | null => agent && (new SayingsIn(store).idOf(chat.id, agent) ?? agent);
const lineOf = async (c: Call, { store, whole }: Around) => (await whole(c.chat, cliOf(store, c.chat, c.agent), [c.callId]).catch(() => null))?.get(c.callId);
// A push that says nothing of a branch: was it this one? Null: it can be. It must have run in a folder of the project. unclear: what it
// is when nobody can tell where it ran.
async function isMine(c: Call, head: Head, around: Around, unclear: false | null = false): Promise<boolean | null> {
  const line = c.line ?? (await lineOf(c, around));
  const from = line?.cwd ?? c.chat.cwd;
  const dir = pushesIn(c.command, from);
  if (!dir) return unclear;
  if (!isHere(dir, around.folders)) return false;
  if (dir !== realParent(from)) return branchAt(dir, around.folders.of) === head.branch || null;
  return !line?.branch || /\b(?:checkout|switch)\b/.test(c.command) ? null : line.branch === head.branch;
}

// 'two': two chats fit, and nobody can tell which of them it was. Null: none is known. gone: nor is this one, but a command that names the
// branch ran in a folder that is not there any more, and it can have been of another repository.
// cuts: kept from one time to the next, so that none is read twice.
export async function pusherOf(chats: readonly Chat[], head: Head, { at: pushed, before }: Pushed, around: Around, cuts: Cuts): Promise<Pusher | 'two' | 'gone' | null> {
  const { store } = around;
  const source = new SayingsIn(store);
  const pause = pauses();
  const [from, to] = [pushed - LONG_MS, pushed + 5 * 60_000].map((ms) => new Date(ms).toISOString()) as [IsoTime, IsoTime];
  const then: Call[] = []; // that ran at that moment
  let gone = false;
  const behind: Call[] = []; // that may have: they went on behind the turn, or nobody knows when they ended
  // One command counts for one push: the first one behind its beginning. Git's log has whole seconds, so in doubt it was that one.
  const isOver = (ms: number) => before.some((p) => p >= Math.floor(ms / 1000) * 1000);
  const long: { ran: Ran; printed: string }[] = []; // of which the app keeps only the beginning, and that ran then
  const isThen = ({ end, on }: Ran) => on || !end || Date.parse(end) >= pushed - 1_000;
  for (const chat of chats) {
    const open = new Map<string, Call & { on: boolean; cut: boolean }>();
    const calls: Ran[] = [];
    const exact = (seq: number) => !!chat.found || !!chat.outside?.some(([a, b]) => seq >= a && (b === null || seq <= b)); // read from the file of the CLI, with its times
    const times = new Map<string, boolean>();
    const add = (ran: Ran, printed: string, cut: boolean) => {
      if (cut && isThen(ran)) long.push({ ran, printed });
      if (gitDoes(ran.c.command).includes('push')) calls.push({ ...ran, c: { ...ran.c, fit: fitOf(ran.c.command, printed, head, around) } });
    };
    for (let after: number | null = source.lastUpTo(chat.id, from); after !== null; await pause()) {
      const page = source.page(chat.id, after, from);
      after = page.to;
      for (const { item, seq, at } of page.events) {
        if (at > to) after = null;
        // A line is never kept under a time before its own: what is over by that is over.
        if (item.type === 'tool_call' && Date.parse(at) < pushed + LOOK_MS && isShell(item.name) && !isOver(Date.parse(at))) {
          const command = ranIn(item.name, item.input);
          const cut = isCut(item.input);
          if (!cut && !gitDoes(command).includes('push')) continue;
          open.set(item.callId, { chat, agent: item.subagentOf, at, callId: item.callId, command, fit: 0, cut, on: toolArgs(item.input).run_in_background === true });
          times.set(item.callId, exact(seq));
        } else if (item.type === 'tool_result' && open.has(item.callId)) {
          const { on, cut, ...c } = open.get(item.callId)!;
          open.delete(item.callId);
          const got = source.line(chat.id, seq)?.item;
          const printed = got?.type === 'tool_result' ? got.text : '';
          add({ c, exact: times.get(c.callId)!, end: at, on: on || wentOn(printed) }, printed, cut);
        }
      }
    }
    for (const { on, cut, ...c } of open.values()) add({ c, exact: times.get(c.callId)!, end: null, on }, '', cut);
    await sort(chat, calls);
  }
  async function sort(chat: Chat, calls: readonly Ran[]): Promise<void> {
    const ranThen = calls.filter(isThen);
    const fits = ranThen.filter(({ c }) => c.fit > 0);
    gone ||= ranThen.some(({ c }) => !c.fit && pushesTo(c.command).includes(head.branch) && !existsSync(pushesIn(c.command, null) ?? '/'));
    const lines = new Map<string, WholeCall>();
    for (const agent of new Set(fits.map(({ c }) => c.agent))) {
      const ids = fits.flatMap(({ c }) => (c.agent === agent ? [c.callId] : []));
      for (const [id, line] of await around.whole(chat, cliOf(store, chat, agent), ids, pushed - LONG_MS).catch(() => new Map<string, WholeCall>())) lines.set(id, line);
    }
    for (const { c, exact: known, end: read, on } of fits) {
      const line = lines.get(c.callId);
      if (line) c.line = line;
      const [at, over] = [line?.at, line?.over].map((t) => (t && !Number.isNaN(Date.parse(t)) ? t : null)); // a time that is none says nothing
      const sure = known || !!at;
      const began = Date.parse(at ?? c.at);
      const end = over ?? read;
      if (began >= pushed + (sure ? 1_000 : READ_MS) || isOver(sure ? began : began - READ_MS)) continue;
      if (on || !end) behind.push(c);
      else if (Date.parse(end) >= pushed - 1_000) then.push(c); // one that was over before pushed something else
    }
  }
  const found = await decided();
  if (found && found !== 'gone') return found;
  // Nobody is known. The push can stand behind the letters that the app keeps of a long command: only then the CLI's file is asked for that.
  const late = ({ ran }: (typeof long)[number]) => Number(Date.parse(ran.c.at) >= pushed + 1_000);
  const near = long.sort((a, b) => late(a) - late(b) || b.ran.c.at.localeCompare(a.ran.c.at)).slice(0, CUTS);
  if (!near.length) return found;
  for (const { ran, printed } of near) {
    const { c } = ran;
    if (!cuts.has(c.callId) && cuts.size < CUTS) {
      const line = (await around.whole(c.chat, cliOf(store, c.chat, c.agent), [c.callId], pushed - LONG_MS).catch(() => null))?.get(c.callId);
      cuts.set(c.callId, line ? ranIn('Bash', line.input) : '');
    }
    const command = cuts.get(c.callId) ?? '';
    if (gitDoes(command).includes('push')) await sort(c.chat, [{ ...ran, c: { ...c, command, fit: fitOf(command, printed, head, around) } }]);
  }
  return decided();
  async function decided(): Promise<Pusher | 'two' | 'gone' | null> {
    const newest = (calls: Call[]) => calls.sort((a, b) => b.at.localeCompare(a.at))[0];
    const chatsOf = (calls: Call[]) => new Set(calls.map((c) => c.chat.id)).size;
    const [mine, may]: [Call[], Call[]] = [[], []]; // those that mean this branch, and those that say nothing of one
    for (const c of [...then, ...behind]) {
      const is = c.fit > 1 || (c.fit === 1 && (await isMine(c, head, around)));
      if (is) mine.push(c);
      else if (is === null) may.push(c);
    }
    if (chatsOf(mine) > 1) return 'two';
    const ran = may.filter((c) => then.includes(c));
    const [sure] = mine;
    // It went on behind its turn, while another chat pushed something at that very moment.
    if (sure && !mine.some((c) => then.includes(c)) && ran.some((c) => c.chat.id !== sure.chat.id)) return 'two';
    const left = [mine.filter((c) => then.includes(c)), mine, ran, may].find((l) => l.length) ?? [];
    const by = newest(left);
    return chatsOf(left) > 1 ? 'two' : by ? { chat: by.chat, agent: by.agent, at: by.at } : gone ? 'gone' : null;
  }
}

// Did one of these chats write on the branch, as far as nobody can rule it out?
export async function mayHaveWritten(chats: readonly Chat[], head: Head, from: number, to: number, around: Around): Promise<boolean> {
  const { store, folders } = around;
  const folder = folders.of.get(head.branch);
  // Does it name something in the folder of the branch, and not in one that lies in that?
  const names = (text: string, cwd: string): boolean => {
    if (!folder) return false;
    const near = path.relative(real(cwd), folder);
    return [...forms(folder), ...(near && !path.isAbsolute(near) ? [near] : [])].some((x) => [...text.matchAll(new RegExp(`(?<![\\w./-])${plain(x)}(?![\\w.-])([^\\s"'\`;|&)<>:,]*)`, 'g'))].some(([, rest]) => branchAt(path.normalize(folder + rest), folders.of) === head.branch));
  };
  const source = new SayingsIn(store);
  const pause = pauses();
  const since = new Date(from).toISOString();
  for (const chat of chats) {
    const at = branchAt(chat.cwd, folders.of);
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
            if (names(JSON.stringify(item.input ?? ''), chat.cwd)) return true;
            continue;
          }
          const command = ranIn(item.name, item.input);
          // Any command: a script can write without a word of git. One that only read there costs the look too.
          if (names(command, chat.cwd) || wayOf(command, chat.cwd).some((d) => d && branchAt(d, folders.of) === head.branch)) return true;
          if (!gitDoes(command).some((d) => WRITES.includes(d))) continue;
          const fit = fitOf(command, '', head, around);
          if (fit > 1) return true;
          if (fit) calls.push({ chat, agent: item.subagentOf, at: e.at, callId: item.callId, command, fit });
        }
      }
    }
    for (const c of calls) {
      if ((await isMine(c, head, around, null)) !== false) return true;
    }
  }
  return false;
}
