// What stands beside a permission request (RequestAbout), put together at the moment it comes: from the disk, git's own
// files and the chat's transcript. It only looks, and what it cannot see it leaves out.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Chat, Message, Project, RequestAbout, Task, TranscriptEvent } from '../shared/protocol.js';
import type { RequestCall } from './adapters/types.js';
import { PRIVATE_FOLDERS } from './repos.js';
import { commandOf, folderAfter, requestFacts, shown, type Disk } from './request-facts.js';

export const EVENTS_READ = 1_000; // of the chat's transcript, the last ones
const GIT_MS = 400; // the engine waits for these calls of git, which only read: one that takes longer says nothing
const WORDS = 160;

export interface Asked {
  chat: Chat;
  tool: string;
  input: unknown;
  call: RequestCall;
  project: Project;
  projects: Project[];
  tasks: Task[];
  home: string;
  events: TranscriptEvent[]; // the last EVENTS_READ, oldest first
  message(id: string): Message | undefined;
  waits: string[];
}

export function aboutRequest(a: Asked): RequestAbout {
  const { chat, project } = a;
  const home = realOr(a.home);
  const task = a.tasks.find((t) => t.id === chat.taskId);
  const disk = new Looks(home, [chat.cwd, project.repoPath].map(realOr));
  const mainPath = disk.root(project.repoPath) ?? disk.real(project.repoPath);
  const its = [task?.worktreePath, task?.codeWorktreePath].flatMap((p) => (p ? [disk.real(p)] : []));
  const here = disk.checkout(chat.cwd);
  const own = its.length ? its : [disk.real(project.repoPath), ...(here?.main === mainPath ? [here.root] : [])];
  const { facts, runsIn } = requestFacts(a.tool, a.input, {
    cwd: folderNow(a, disk),
    home,
    own,
    ownIs: its.length ? 'task' : 'project',
    main: its.length ? { path: mainPath, project: project.name } : null,
    disk,
  });
  const folder = runsIn ?? a.call.cwd ?? chat.cwd;
  return { place: placeOf(folder, { ...a, home }, disk), folder, branch: disk.checkout(folder)?.branch ?? null, why: whyOf(a), order: orderOf(a), waits: a.waits, facts };
}

// The folder the request runs in, where that is certain: a shell of a chat stays where an earlier command went.
function folderNow({ chat, tool, input, call, events, home }: Asked, disk: Disk): string | null {
  const said = call.cwd ?? (commandOf(tool, input) !== null ? (input as Record<string, unknown>).Cwd : undefined);
  if (typeof said === 'string' && said) return path.resolve(chat.cwd, said);
  if (events.length >= EVENTS_READ) return null;
  let at: string | null = chat.cwd;
  const own = disk.real(chat.cwd);
  const last = events.findLastIndex((e) => e.item.type === 'tool_call'); // most often this request itself
  const ran = new Set(events.flatMap(({ item }) => (item.type === 'tool_result' && item.ok ? [item.callId] : [])));
  events.forEach(({ item }, n) => {
    if (item.type !== 'tool_call' || item.subagentOf) return;
    const command = commandOf(item.name, item.input);
    if (!command || !/\b(?:cd|pushd|popd|source|eval)\b|^\s*\. /m.test(command) || (n === last && command === commandOf(tool, input))) return;
    const after = folderAfter(command, at, home, disk);
    at = after && disk.real(after) === own && (at !== null || ran.has(item.callId)) ? chat.cwd : null;
  });
  return at;
}

function placeOf(folder: string, { chat, project, projects, tasks, home }: Asked, disk: Looks): string {
  const dir = disk.real(folder);
  const checkout = disk.checkout(folder);
  const named = [
    ...projects.map((p) => ({ at: disk.real(p.repoPath), name: `${p.name}, main folder`, projectId: p.id })),
    ...tasks.flatMap((t) => [t.worktreePath, t.codeWorktreePath].flatMap((at) => (at ? [{ at: disk.real(at), name: `${projects.find((p) => p.id === t.projectId)?.name ?? project.name} · ${t.name}`, projectId: t.projectId }] : []))),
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
  const said = i.toolSummary ?? (tool === 'Bash' ? i.description : null); // agy's, and Claude's
  if (typeof said === 'string' && said.trim()) return { text: oneLine(said), from: 'call' };
  if (call.byAgent) return null;
  const turn = events.slice(events.findLastIndex(({ item }) => item.type === 'turn_end' || item.type === 'user_text') + 1);
  const last = turn.findLast(({ item }) => item.type === 'assistant_text')?.item;
  const text = last?.type === 'assistant_text' ? lastSentence(last.text) : '';
  return text ? { text, from: 'text' } : null;
}

function orderOf({ events, message }: Asked): RequestAbout['order'] {
  for (const { item } of events.toReversed()) {
    if (item.type !== 'user_text' || item.from === 'app') continue;
    const m = item.messageId ? message(item.messageId) : undefined;
    if (m ? ['answer', 'note', 'interrupt'].includes(m.kind) : item.from !== 'user') continue;
    const text = oneLine(m?.summary || (m?.text ?? item.text));
    if (text) return { from: item.from, text };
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

// Looks at the disk while a request comes in. Not into the folders that macOS asks the user about, unless the chat or its
// project is there already.
class Looks implements Disk {
  private readonly closed: string[];
  private readonly seen = new Map<string, Checkout | null>();

  constructor(home: string, known: string[]) {
    this.closed = PRIVATE_FOLDERS.map((f) => path.join(home, f).toLowerCase()).filter((f) => !known.some((k) => inside(k.toLowerCase(), f)));
  }

  private isClosed(p: string): boolean {
    return this.closed.some((f) => inside(p.toLowerCase(), f));
  }

  real(p: string): string {
    if (this.isClosed(p)) return p;
    for (let at = p, rest = ''; ; rest = path.join(path.basename(at), rest), at = path.dirname(at)) {
      try {
        return path.join(realpathSync.native(at), rest);
      } catch {
        if (at === path.dirname(at)) return p;
      }
    }
  }

  kind(p: string): 'folder' | 'file' | null {
    if (this.isClosed(p)) return null;
    const stat = statSync(p, { throwIfNoEntry: false });
    return stat ? (stat.isDirectory() ? 'folder' : 'file') : null;
  }

  names(dir: string): string[] {
    try {
      return this.isClosed(dir) ? [] : readdirSync(dir);
    } catch {
      return [];
    }
  }

  root(p: string): string | null {
    return this.checkout(p)?.root ?? null;
  }

  // From git's own files, without a call of git.
  checkout(p: string): Checkout | null {
    const real = this.real(p);
    for (let at = real; !this.isClosed(at) && at !== path.dirname(at); at = path.dirname(at)) {
      const known = this.seen.get(at);
      if (known) return known;
      const dotGit = path.join(at, '.git');
      const kind = this.kind(dotGit);
      if (!kind) continue;
      try {
        const own = kind === 'folder' ? dotGit : path.resolve(at, readFileSync(dotGit, 'utf8').replace(/^gitdir:\s*/, '').trim());
        const branch = /^ref:\s*refs\/heads\/(.+)$/.exec(readFileSync(path.join(own, 'HEAD'), 'utf8').trim())?.[1] ?? null;
        const common = kind === 'folder' ? own : path.resolve(own, readFileSync(path.join(own, 'commondir'), 'utf8').trim());
        const found = { root: at, main: this.real(path.dirname(common)), branch };
        this.seen.set(at, found);
        return found;
      } catch {
        // a submodule, or no repository: what lies above it counts
      }
    }
    return null;
  }

  unknown(paths: string[]): string[] {
    const all = paths.map((p) => path.join(this.real(path.dirname(p)), path.basename(p))).map((p) => ({ p, root: this.root(path.dirname(p)) ?? this.root(p) }));
    return [...new Set(all.map((x) => x.root))].flatMap((root) => {
      const list = all.filter((x) => x.root === root).map((x) => x.p);
      const out = root && this.git(root, ['--literal-pathspecs', '-c', 'core.fsmonitor=false', 'ls-files', '--others', '--directory', '--no-empty-directory', '-z', '--', ...list]);
      return out ? out.split('\0').filter(Boolean).map((f) => path.join(root, f)) : [];
    });
  }

  remote(dir: string, given: string | null, push: boolean): { name: string; url: string } | null {
    let name = given;
    if (!name) {
      const branch = this.checkout(dir)?.branch;
      const set = new Map((this.git(dir, ['config', '-z', '--get-regexp', '^(branch|remote)\\.']) ?? '').split('\0').map((x) => x.split('\n') as [string, string]));
      const names = new Set([...set.keys()].flatMap((k) => /^remote\.(.+)\.url$/.exec(k)?.[1] ?? []));
      name = (push && (set.get(`branch.${branch}.pushremote`) ?? set.get('remote.pushdefault'))) || (set.get(`branch.${branch}.remote`) ?? (names.size === 1 ? [...names][0]! : 'origin'));
    }
    const url = this.git(dir, ['remote', 'get-url', ...(push ? ['--push'] : []), '--', name])?.trim();
    return url ? { name, url } : null;
  }

  private git(dir: string, args: string[]): string | null {
    if (this.isClosed(dir)) return null;
    try {
      return execFileSync('git', args, { cwd: dir, timeout: GIT_MS, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } });
    } catch {
      return null; // no repository, or it takes too long
    }
  }
}
