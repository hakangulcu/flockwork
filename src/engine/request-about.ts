// What stands beside a permission request (RequestAbout): from the disk, git's own files and the chat's transcript, at once,
// and what git itself has to answer a moment later. It only looks. What it cannot see, or not in time, it leaves out and
// says so.
import { opendirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { NO_PLACE, type Chat, type Message, type Project, type RequestAbout, type Task, type TranscriptEvent } from '../shared/protocol.js';
import { neverBegan } from '../shared/checks.js';
import { commandIn, folderIn, NO_PLACE_OF_AGENT, startsAnew } from '../shared/request.js';
import type { RequestCall } from './adapters/types.js';
import { GIT_LINE, namedIn, worktreeOf } from './linked.js';
import { GIT_FILE, isNotPlain, readPlain } from './plain-file.js';
import { PRIVATE_FOLDERS } from './repos.js';
import { folderAfter, requestFacts, shown, type Disk, type Ground } from './request-facts.js';
import { git } from './worktrees.js';

export const EVENTS_READ = 1_000; // of the chat's transcript, the last ones
const LOOK_MS = 100; // the engine waits this long at most while it looks at the disk for one request
const GIT_MS = 2_000; // all calls of git for one request; the engine goes on meanwhile
const GIT_CALLS = 6; // for one request
const GIT_PATHS = 500;
const NAMES = 5_000; // a folder with more is not searched for a pattern
const WORDS = 160;
// What can take a shell to another folder. Looked for without the signs that quote: c'd' is cd.
const MOVES = /\b(?:cd|chdir|pushd|popd|source|eval)\b|(?:^|[\s;&|(){}!`])\.[ \t]+(?!-\w)[^\s;&|)]/;
const QUOTES = /\\\n|\$(?=['"])|['"\\]/g;

export interface Asked {
  chat: Chat;
  gemini: boolean; // whether it is a chat of agy
  tool: string;
  input: unknown;
  call: RequestCall;
  project: Project;
  projects: Project[];
  tasks: Task[];
  home: string;
  events: TranscriptEvent[]; // the last EVENTS_READ, oldest first
  message(id: string): Message | undefined;
  had(messageId?: string): boolean | null; // had the chat read this message when it asked? null: not known
  waits: string[];
}

// more: the same with what git says; null when it has nothing to say.
export function aboutRequest(asked: Asked): { about: RequestAbout; more: Promise<RequestAbout> | null } {
  const a = { ...asked, home: realOr(asked.home) };
  const { chat, project, home } = a;
  const task = a.tasks.find((t) => t.id === chat.taskId);
  const disk = new Looks(home, [chat.cwd, project.repoPath].map(realOr));
  disk.ours = new Set(a.projects.flatMap((p) => disk.checkout(p.repoPath)?.main ?? []));
  const real = (p: string) => disk.real(p) ?? p;
  const mainPath = disk.root(project.repoPath) ?? real(project.repoPath);
  const its = [task?.worktreePath, task?.codeWorktreePath].flatMap((p) => (p ? [real(p)] : []));
  const here = disk.checkout(chat.cwd);
  const ground: Ground = {
    cwd: folderNow(a, disk),
    home,
    own: its.length ? its : [real(project.repoPath), ...(here?.main === mainPath ? [here.root] : [])],
    ownIs: its.length ? 'task' : 'project',
    main: its.length ? { path: mainPath, project: project.name } : null,
    disk,
  };
  const words = { why: whyOf(a), order: orderOf(a), waits: a.waits };
  const look = (): RequestAbout => {
    const { facts, tellsAll, folders } = requestFacts(a.tool, a.input, ground);
    return { ...placeOf(folders, commandIn(a.tool, a.input) === null && !strays(a) ? chat.cwd : ground.cwd, a, disk), ...words, facts, tellsAll: tellsAll && !disk.gaveUp };
  };
  const about = look();
  return { about, more: disk.asks() ? disk.answer().then(look) : null };
}

// A subagent of agy can have a copy of the workspace, which only a folder in the request would tell.
const strays = ({ gemini, tool, input, call }: Asked): boolean => gemini && !!call.byAgent && !call.cwd && !folderIn(tool, input);

// The folder the request runs in, where that is certain: a shell of Claude stays where an earlier command went.
function folderNow(asked: Asked, disk: Looks): string | null {
  const { chat, tool, input, call, events, home } = asked;
  const said = call.cwd ?? folderIn(tool, input);
  if (said) return path.resolve(chat.cwd, said);
  if (strays(asked)) return null;
  if (startsAnew(tool)) return chat.cwd;
  if (events.length >= EVENTS_READ) return null;
  let at: string | null = chat.cwd;
  const own = disk.real(chat.cwd);
  const last = events.findLastIndex((e) => e.item.type === 'tool_call'); // most often this request itself
  const ran = new Set(events.flatMap(({ item }) => (item.type === 'tool_result' && item.ok ? [item.callId] : [])));
  const never = neverRan(events);
  events.forEach(({ item }, n) => {
    if (item.type !== 'tool_call' || item.subagentOf || startsAnew(item.name) || never.has(item.callId)) return;
    const command = commandIn(item.name, item.input);
    if (!command || !MOVES.test(command.replace(QUOTES, '')) || (n === last && command === commandIn(tool, input))) return;
    if (disk.late()) return void (at = null);
    // Where it goes on after a command that went elsewhere depends on how that ended.
    const after = folderAfter(command, at, home, disk);
    at = after && own && disk.real(after) === own && (at !== null || ran.has(item.callId)) ? chat.cwd : null;
  });
  return at;
}

// The calls that did not begin: refused, or their turn ended while the user was still asked. A request names no call: where two that
// have not ended are alike, the app does not know whose it is.
function neverRan(events: TranscriptEvent[]): Set<string> {
  const never = new Set<string>();
  const open = new Map<string, string>(); // calls without a result, and what they are
  const asked = new Map<string, string>(); // requests without an answer, and for what
  const like = (name: string, input: unknown) => JSON.stringify([name, input]);
  const add = (what: string | undefined) => {
    const calls = [...open].filter(([, is]) => is === what);
    if (calls.length === 1) never.add(calls[0]![0]);
  };
  for (const { item } of events) {
    if (item.type === 'tool_call') open.set(item.callId, like(item.name, item.input));
    else if (item.type === 'permission_request') asked.set(item.requestId, like(item.tool, item.input));
    else if (item.type === 'permission_closed') {
      if (item.allow === false) add(asked.get(item.requestId));
      asked.delete(item.requestId);
    } else if (item.type === 'tool_result') {
      open.delete(item.callId);
      if (item.ok) never.delete(item.callId);
      else if (neverBegan(item.text)) never.add(item.callId);
    } else if (item.type === 'turn_end') {
      for (const what of asked.values()) add(what);
      open.clear();
      asked.clear();
    }
  }
  return never;
}

// Where it runs. Only one folder, when that is certain; else where it starts, and that it goes on somewhere else.
function placeOf(folders: (string | null)[], start: string | null, a: Asked, disk: Looks): Pick<RequestAbout, 'place' | 'folder' | 'branch'> {
  const [first, ...rest] = !folders.length ? [start] : folders[0] === null && start !== null ? [start, ...folders] : folders;
  if (!first) return { place: strays(a) ? NO_PLACE_OF_AGENT : NO_PLACE, folder: a.chat.cwd, branch: null };
  const name = nameOf(first, a, disk);
  if (!rest.length) return { place: name, folder: first, branch: disk.checkout(first)?.branch ?? null };
  const on = rest.includes(null) ? 'the app cannot tell in which folder it goes on' : rest.length > 1 ? 'goes on in other folders' : `goes on in ${nameOf(rest[0]!, a, disk)}`;
  return { place: `Starts in ${name}; ${on}`, folder: first, branch: null };
}

function nameOf(folder: string, { chat, project, projects, tasks, home }: Asked, disk: Looks): string {
  const real = (p: string) => disk.real(p) ?? p;
  const dir = real(folder);
  const checkout = disk.checkout(folder);
  const named = [
    ...projects.map((p) => ({ at: real(p.repoPath), name: `${p.name}, main folder`, projectId: p.id })),
    ...tasks.flatMap((t) => [t.worktreePath, t.codeWorktreePath].flatMap((at) => (at ? [{ at: real(at), name: `${projects.find((p) => p.id === t.projectId)?.name ?? project.name} · ${t.name}`, projectId: t.projectId }] : []))),
  ]
    .filter((x) => inside(dir, x.at))
    .sort((x, y) => y.at.length - x.at.length)[0];
  // A worktree that the app did not make, wherever it lies.
  const other = checkout && checkout.main !== checkout.root && (!named || !inside(named.at, checkout.root));
  const owner = other ? projects.find((p) => disk.root(p.repoPath) === checkout.main) : undefined;
  const base = owner ? { at: checkout!.root, name: `${owner.name}, worktree ${path.basename(checkout!.root)}`, projectId: owner.id } : other ? undefined : named;
  if (!base) return `Outside the project: ${shown(dir, home)}`;
  const below = path.relative(base.at, dir);
  return `${base.projectId === chat.projectId ? '' : 'Outside the project: '}${base.name}${below ? `, in ${below}` : ''}`;
}

// Why, in the chat's own words. What an agent of it asks for has nothing to do with what the chat wrote last.
function whyOf({ input, tool, call, events }: Asked): RequestAbout['why'] {
  const i = (input ?? {}) as Record<string, unknown>;
  const said = tool === 'Bash' ? i.description : i.toolSummary; // Claude's, and agy's
  if (typeof said === 'string' && said.trim()) return { text: oneLine(said), from: 'call' };
  if (call.byAgent) return null;
  const turn = events.slice(events.findLastIndex(({ item }) => item.type === 'turn_end' || item.type === 'user_text') + 1);
  const last = turn.findLast(({ item }) => item.type === 'assistant_text')?.item;
  const text = last?.type === 'assistant_text' ? lastSentence(last.text) : '';
  return text ? { text, from: 'text' } : null;
}

// An agent of the chat may do something else than what the chat was asked last. An order that still waits behind the request is not
// what it is for; where the app does not know whether the chat has read one, it names none.
function orderOf({ call, events, message, had }: Asked): RequestAbout['order'] {
  if (call.byAgent) return null;
  for (const { item } of events.toReversed()) {
    if (item.type !== 'user_text' || item.from === 'app') continue;
    const m = item.messageId ? message(item.messageId) : undefined;
    if (m ? ['answer', 'note', 'interrupt'].includes(m.kind) : item.from !== 'user') continue;
    const text = oneLine(m?.summary || (m?.text ?? item.text));
    const read = !!text && had(item.messageId);
    if (read === null) return null;
    if (read) return { from: item.from, text };
  }
  return null;
}

const oneLine = (text: string): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > WORDS ? `${line.slice(0, WORDS - 1).trimEnd()}…` : line;
};

// Without Markdown's signs, and without what stands in a block of code.
export function lastSentence(text: string): string {
  const lines = text.replace(/^```[^]*?(?:^```|$(?![^]))/gm, '').split('\n').map((l) => l.replace(/^\s*(?:[-*+>]|#+|\d+[.)])\s+/, '').replace(/\*\*|`/g, '').trim());
  return oneLine(lines.findLast((l) => /\p{L}/u.test(l))?.split(/(?<=[.!?…])\s+(?=["'(“]?[\p{Lu}\p{N}])/u).at(-1) ?? '');
}

const inside = (child: string, parent: string): boolean => child === parent || child.startsWith(parent + path.sep);

interface Checkout {
  root: string;
  main: string; // of the repository: the same as root there
  branch: string | null;
}

const realOr = (p: string): string => {
  try {
    return realpathSync.native(p);
  } catch {
    return p;
  }
};

interface Remotes {
  config: Map<string, string>;
  urls: Map<string, string[]>;
}

// Looks at the disk while a request comes in. Not into the folders that macOS asks the user about, unless the chat or its
// project is there already. What only git knows is noted at the first look, and there at the second.
class Looks implements Disk {
  ours = new Set<string>(); // the main folders of the app's projects
  private readonly closed: string[];
  private readonly checkouts = new Map<string, Checkout | null>();
  private readonly reals = new Map<string, string | null>();
  private readonly lists = new Map<string, string[] | null>();
  gaveUp = false; // something was not looked at for want of time
  private until = performance.now() + LOOK_MS;
  private readonly kinds = new Map<string, 'folder' | 'file' | null>();
  private readonly wantUnknown = new Map<string, Set<string>>(); // by checkout
  private readonly wantChanged = new Map<string, Set<string>>(); // by checkout, and whether since the last commit
  private readonly wantRemotes = new Map<string, Set<string>>(); // by checkout: the names, '' for the one git takes by itself
  private readonly untracked = new Map<string, string[]>();
  private readonly changes = new Map<string, string[]>();
  private readonly remotes = new Map<string, Remotes>();

  constructor(home: string, known: string[]) {
    this.closed = PRIVATE_FOLDERS.map((f) => path.join(home, f).toLowerCase()).filter((f) => !known.some((k) => inside(k.toLowerCase(), f)));
  }

  private isClosed(p: string): boolean {
    return this.closed.some((f) => inside(p.toLowerCase(), f));
  }

  late(): boolean {
    this.gaveUp ||= performance.now() > this.until;
    return performance.now() > this.until;
  }

  real(p: string): string | null {
    if (this.isClosed(p)) return p;
    const known = this.reals.get(p);
    if (known !== undefined) return known;
    if (this.late()) return null;
    let found: string | null = null;
    try {
      found = realpathSync.native(p);
    } catch (err) {
      const up = path.dirname(p);
      // Nothing is there. Any other error: it may be a link that nobody can read.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT' && up !== p) {
        const above = this.real(up);
        found = above && path.join(above, path.basename(p));
      }
    }
    this.reals.set(p, found);
    return found;
  }

  kind(p: string): 'folder' | 'file' | null | undefined {
    const known = this.kinds.get(p);
    if (known !== undefined || this.isClosed(p) || this.late()) return known;
    try {
      this.kinds.set(p, statSync(p).isDirectory() ? 'folder' : 'file');
    } catch (err) {
      if (!['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '')) return undefined; // it may be there
      this.kinds.set(p, null);
    }
    return this.kinds.get(p);
  }

  names(dir: string): string[] | null {
    if (!this.lists.has(dir)) this.lists.set(dir, this.isClosed(dir) || this.late() ? null : namesIn(dir));
    return this.lists.get(dir)!;
  }

  root(p: string): string | null {
    return this.checkout(p)?.root ?? null;
  }

  // From git's own files, without a call of git.
  checkout(p: string): Checkout | null {
    const real = this.real(p);
    if (!real) return null;
    if (!this.checkouts.has(real)) this.checkouts.set(real, this.checkoutAt(real));
    return this.checkouts.get(real)!;
  }

  private checkoutAt(dir: string): Checkout | null {
    if (this.isClosed(dir)) return null;
    const dotGit = path.join(dir, '.git');
    const kind = this.kind(dotGit);
    if (kind) {
      try {
        const own = kind === 'folder' ? dotGit : namedIn(readPlain(dotGit, GIT_FILE), dir, GIT_LINE);
        const branch = /^ref:\s*refs\/heads\/(.+)$/.exec(readPlain(`${own}/HEAD`, GIT_FILE).trim())?.[1] ?? null;
        if (kind === 'folder') return { root: dir, main: dir, branch };
        readPlain(`${own}/commondir`, GIT_FILE);
        // One that the repository does not know only says that it is of it.
        const git = worktreeOf(dir);
        return { root: dir, main: git ? path.dirname(git) : dir, branch };
      } catch (err) {
        // A repository that nobody can read: what is in it is not known, and nothing above it counts.
        if (isNotPlain(err)) return { root: dir, main: dir, branch: null };
        // a submodule, or no repository: what lies above it counts
      }
    }
    const up = path.dirname(dir);
    if (up === dir) return null;
    if (!this.checkouts.has(up)) this.checkouts.set(up, this.checkoutAt(up));
    return this.checkouts.get(up)!;
  }

  unknown(paths: string[]): string[] | null {
    let known = true;
    const found: string[] = [];
    for (const p of paths) {
      const at = this.real(path.dirname(p));
      const real = at && path.join(at, path.basename(p));
      const root = real && (this.root(path.dirname(real)) ?? this.root(real));
      if (!real) known = false;
      if (!real || !root) continue; // outside every repository there is nothing to say about git
      const files = this.untracked.get(root);
      if (files) found.push(...files.filter((f) => inside(f, real)), ...(files.some((f) => f !== real && inside(real, f)) ? [real] : []));
      else {
        known = false;
        const wanted = this.wantUnknown.get(root) ?? new Set();
        this.wantUnknown.set(root, wanted.add(real));
      }
    }
    return known ? found : null;
  }

  changed(dir: string, paths: string[], head: boolean): string[] | null {
    const checkout = this.checkout(dir);
    // git compares with the programs that the repository's settings name: never those of a strange one, before the user said yes.
    if (!checkout || !this.ours.has(checkout.main)) return null;
    const { root } = checkout;
    const key = JSON.stringify([root, head]);
    const [wanted, its] = [this.wantChanged.get(key) ?? new Set<string>(), paths.length ? paths : [root]];
    const real = its.map((p) => this.real(path.dirname(p))).map((at, n) => at && path.join(at, path.basename(its[n]!)));
    if (!real.every((p) => p !== null)) return null;
    this.wantChanged.set(key, new Set([...wanted, ...real]));
    return this.changes.get(key)?.filter((f) => real.some((p) => inside(f, p))) ?? null;
  }

  remote(dir: string, given: string | null, push: boolean): { name: string; urls: string[] } | null {
    const checkout = this.checkout(dir);
    if (!checkout) return null;
    const known = this.remotes.get(checkout.root);
    if (!known) {
      const wanted = this.wantRemotes.get(checkout.root) ?? new Set();
      this.wantRemotes.set(checkout.root, wanted.add(given ?? ''));
      return null;
    }
    // git may write an address in the line anew by a rule of the user's.
    if (given && /[:/]/.test(given)) return [...known.config.keys()].some((k) => k.startsWith('url.')) ? null : { name: '', urls: [given] };
    const name = given ?? usual(known.config, checkout.branch, push);
    const urls = known.urls.get(`${push} ${name}`);
    return urls ? { name, urls } : null;
  }

  // Whether something is left that git has to say.
  asks(): boolean {
    return this.wantUnknown.size + this.wantChanged.size + this.wantRemotes.size > 0;
  }

  // One call of git for all paths of a checkout, all calls side by side, and one time limit for all of them.
  async answer(): Promise<void> {
    const signal = AbortSignal.timeout(GIT_MS);
    let calls = 0;
    const run = async (dir: string, args: string[]): Promise<string | null> => {
      if (++calls > GIT_CALLS) return null;
      const done = await git(dir, ['--literal-pathspecs', '-c', 'core.fsmonitor=false', ...args], { limitMs: GIT_MS, signal });
      return done.ok ? done.raw : null;
    };
    const files = (root: string, out: string) => out.split('\0').filter(Boolean).map((f) => path.join(root, f));
    await Promise.all([
      ...[...this.wantUnknown].map(async ([root, paths]) => {
        const out = paths.size > GIT_PATHS ? null : await run(root, ['ls-files', '--others', '--directory', '--no-empty-directory', '-z', '--', ...paths]);
        if (out !== null) this.untracked.set(root, files(root, out));
      }),
      ...[...this.wantChanged].map(async ([key, paths]) => {
        const [root, head] = JSON.parse(key) as [string, boolean];
        const out = paths.size > GIT_PATHS ? null : await run(root, ['diff', '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', '--name-only', '-z', ...(head ? ['HEAD'] : []), '--', ...paths]);
        if (out !== null) this.changes.set(key, files(root, out));
      }),
      ...[...this.wantRemotes].map(async ([root, names]) => {
        const out = await run(root, ['config', '-z', '--get-regexp', '^(branch|remote|url)\\.']);
        if (out === null) return;
        const config = new Map(out.split('\0').filter(Boolean).map((x) => [x.slice(0, x.indexOf('\n')), x.slice(x.indexOf('\n') + 1)]));
        const urls = new Map<string, string[]>();
        const branch = this.checkouts.get(root)?.branch ?? null;
        const wanted = new Set([true, false].flatMap((push) => [...names].filter((n) => !/[:/]/.test(n)).map((n) => `${push} ${n || usual(config, branch, push)}`)));
        await Promise.all([...wanted].map(async (key) => {
          const [push, name] = [key.startsWith('true '), key.slice(key.indexOf(' ') + 1)];
          const said = await run(root, ['remote', 'get-url', '--all', ...(push ? ['--push'] : []), '--', name]);
          if (said) urls.set(key, said.trim().split('\n'));
        }));
        this.remotes.set(root, { config, urls });
      }),
    ]);
    this.until = performance.now() + LOOK_MS;
  }
}

// The remote that git takes when the command names none.
function usual(config: Map<string, string>, branch: string | null, push: boolean): string {
  const names = new Set([...config.keys()].flatMap((k) => /^remote\.(.+)\.url$/.exec(k)?.[1] ?? []));
  return (push && (config.get(`branch.${branch}.pushremote`) ?? config.get('remote.pushdefault'))) || (config.get(`branch.${branch}.remote`) ?? (names.size === 1 ? [...names][0]! : 'origin'));
}

function namesIn(dir: string): string[] | null {
  try {
    const open = opendirSync(dir);
    try {
      const names: string[] = [];
      for (let e = open.readSync(); e; e = open.readSync()) if (names.push(e.name) > NAMES) return null;
      return names;
    } finally {
      open.closeSync();
    }
  } catch {
    return null;
  }
}
