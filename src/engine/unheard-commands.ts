// What a command says of a branch, for unheard-lead.ts and unheard-pusher.ts: which one it pushes, makes or goes to, and in whose folder it
// runs. A folder says something only of the time in which that branch was checked out there, as git's own log of the folder has it. A command
// that is hidden wrongly hides the very fault that the user has to see: so in doubt it says nothing.
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { callKind, isReading } from '../shared/trail.js';
import { readShell } from './shell-read.js';
import { ownGitDir, realParent } from './worktrees.js';

const NAMES = /\bgit\b[^\n;|&]{0,300}?\s(push|checkout|switch)(?=\s|$)([^\n;|&<>]{0,1000})/g;
export const ONE_WORD = /^\p{L}+$/u; // a branch "docs" is a word like any other
const refsIn = (rest: string): [from: string | null, to: string | null][] => {
  const [, ...refs] = rest.split(/\s+/).map((w) => w.replace(/["']/g, '')).filter((w) => w && !w.startsWith('-'));
  const named = (ref: string | undefined) => (!ref || ref === 'HEAD' || ref === '@' || /[$`(){}*]/.test(ref) ? null : ref.replace(/^refs\/heads\//, ''));
  return refs.map((r) => r.replace(/^\+/, '').split(':')).map((r) => [named(r[0]), named(r.at(-1))]);
};
// The branches that a command names to `git push`. Null: one that only git knows, as HEAD, or one in a variable.
export const pushesTo = (command: string): (string | null)[] => [...command.matchAll(NAMES)].flatMap(([, verb, rest]) => (verb === 'push' ? refsIn(rest!).map(([, to]) => to) : []));
// Does it speak of this branch? One whose name is a word is meant only where git takes a branch.
export function namesBranch(command: string, branch: string): boolean {
  if (!command.includes(branch)) return false;
  if (ONE_WORD.test(branch)) return pushesTo(command).includes(branch) || [...command.matchAll(NAMES)].some(([, verb, rest]) => verb !== 'push' && rest!.split(/\s+/).includes(branch));
  return new RegExp(`(?<![\\w./-])(?:refs/heads/)?${branch.replace(/[^\w/-]/g, '\\$&')}(?![\\w-]|[./]\\w)`).test(command);
}

export const WORD = String.raw`("[^"\n]*"|'[^'\n]*'|[^\s;&|)]+)`;
const CDS = new RegExp(String.raw`(?:^|[\n;&|({]|\b(?:then|do|else)\s)\s*(?:cd|pushd|(popd))(?![\w-])(?:[ \t]+--)?(?:[ \t]+${WORD})?`, 'g');
// The folders that a command goes to, one after the other, from the one that it begins in. Null: that cannot be told.
export function wayOf(command: string, cwd: string | null): (string | null)[] {
  const way = [cwd];
  const go = (word: string | undefined) => {
    const to = word === undefined ? os.homedir() : word.replace(/^(["'])(.*)\1$/, '$2').replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/, os.homedir());
    const from = way.at(-1)!;
    way.push(to === '-' || /[$`*?~]/.test(to) ? null : path.isAbsolute(to) ? path.normalize(to) : from && path.resolve(from, to));
  };
  for (const [, back, word] of command.matchAll(CDS)) back ? way.push(null) : go(word);
  return way;
}

export interface GitStep {
  tool: 'git' | 'gh';
  words: (string | null)[]; // behind its name, without git's own options in front. Null: a word that only the shell knows
  at: string | null; // the folder in which it does it. Null: that cannot be told
}
// What git and gh do in a command, one after the other. Null: the app cannot read it. Never what only stands in a text.
export function gitSteps(command: string, cwd: string | null): GitStep[] | null {
  const read = readShell(command, { cwd, home: os.homedir(), isFolder: () => true });
  return read && read.commands.flatMap(({ words: all, sets, cwd }): GitStep[] => {
    const words = all.map((w) => w.text);
    while (['sudo', 'env', 'nohup', 'timeout'].includes(words[0] ?? '')) {
      words.shift();
      while (/^(?:\w+=|\d+[smh]?$)/.test(words[0] ?? '')) words.shift();
    }
    const tool = words.shift();
    if (tool === 'gh') return [{ tool, words, at: cwd }];
    if (tool !== 'git') return [];
    let at = sets.some((s) => s.startsWith('GIT_')) ? null : cwd;
    for (; words[0]?.startsWith('-'); words.shift()) {
      if (words[0] === '-C') at = words[1] && (at || path.isAbsolute(words[1])) ? path.resolve(at ?? '/', words[1]) : null;
      else if (/^--(?:git-dir|work-tree)/.test(words[0])) at = null;
      if (['-C', '-c', '--git-dir', '--work-tree'].includes(words[0])) words.shift();
    }
    return [{ tool, words, at }];
  });
}

const MAKES = new RegExp(String.raw`\bgit\b[^\n;|&]{0,300}?\s(?:(?:checkout|switch)\s+-[bBcC]|worktree\s+add\b[^\n;|&]{0,300}?\s-[bB]|branch(?:\s+(?:-f|--force))?)\s+["']?([^\s"';|&<>-][^\s"';|&<>]*)`, 'g');
const GOES = /\bgit\b[^\n;|&]{0,300}?\s(?:checkout|switch)\s+["']?([^\s"';|&<>-][^\s"';|&<>]*)["']?[ \t]*(?=$|[\n;|&)])/g; // to one that is there
const AT = new RegExp(String.raw`\bgit\s+-C\s+${WORD}`, 'g');
const QUOTED = /'[^']*'|"(?:[^"\\]|\\.)*"/g;
const MOST = 20_000; // letters of a command that are taken apart; one that is longer does more than git
const RUNS = /\$\(|`/;
// Steps that change no file of a branch, but for a commit of what stands there.
const HARMLESS = /^(?:\w+=\S*\s+)*(?:cd|pushd|popd|sleep|echo|true|export|gh|git\s+(?:-C\s+\S+\s+)?(?:push|fetch|pull|status|log|branch|checkout(?!.*\s--(?:\s|$))|switch|worktree|remote|diff|show|rev-parse|add|commit))(?=\s|$)/;

export interface Facts {
  reads: boolean; // it only reads
  pushes: [from: string | null, to: string | null][];
  makes: string[];
  goes: string[]; // to one that was there
  dirs: (string | null)[]; // where it goes to, in full and without a link. Null: that cannot be told
  works: 'no' | 'there' | 'somewhere'; // does it more than git with branches: only behind the first folder that it goes to, or anywhere?
}
function factsOf(command: string): Facts {
  const git = command.includes('git');
  const all = (re: RegExp) => (git ? [...command.matchAll(re)].map((m) => m[1]!) : []);
  const own = all(AT).map((w) => wayOf(`cd ${w}`, null).at(-1)!);
  const dirs = [...(/\b(?:cd|pushd|popd)\b/.test(command) ? wayOf(command, null).slice(1) : []), ...own].map((d) => d && realParent(d));
  const steps = command.slice(0, MOST).replace(QUOTED, (q) => (RUNS.test(q) && q[0] === '"' ? '$(' : "''")).split(/&&|[;\n|&]/).map((s) => s.trim().replace(/^[({]\s*/, '')).filter(Boolean);
  const other = [...steps.map((s) => !HARMLESS.test(s) || RUNS.test(s)), command.length > MOST];
  const first = steps.findIndex((s) => /^(?:cd|pushd)(?=\s|$)/.test(s));
  return {
    reads: isReading(callKind('Bash', { command })),
    pushes: git ? [...command.matchAll(NAMES)].flatMap(([, verb, rest]) => (verb === 'push' ? refsIn(rest!) : [])) : [],
    makes: all(MAKES),
    goes: all(GOES),
    dirs,
    works: !other.includes(true) ? 'no' : first >= 0 && other.indexOf(true) > first ? 'there' : 'somewhere',
  };
}

/* ---------- what stood in a folder, and when ---------- */

const LOG_MOST = 512 * 1024;
const LATE_MS = 6_000; // so long after it ran the app can have read a command, and git's log has whole seconds
interface Stood {
  from: number; // ms
  branch: string | null; // null: none
}
// From git's log of the folder, the oldest first. Empty: that is not known.
async function stoodIn(folder: string, now: string | null): Promise<Stood[]> {
  const dir = ownGitDir(folder);
  const file = dir && (await fs.open(path.join(dir, 'logs', 'HEAD'), 'r').catch(() => null));
  if (!file) return [];
  try {
    const { size } = await file.stat();
    const from = Math.max(0, size - LOG_MOST);
    const { buffer, bytesRead } = await file.read(Buffer.alloc(Math.min(size, LOG_MOST)), 0, Math.min(size, LOG_MOST), from);
    const lines = buffer.toString('utf8', 0, bytesRead).split('\n').slice(from ? 1 : 0).flatMap((l) => {
      const m = /^[^\t]*> (\d+) [-+]\d+(?:\t(.*))?$/.exec(l);
      if (!m) return [];
      const [, was, is] = /^checkout: moving from (\S+) to (\S+)$/.exec(m[2] ?? '') ?? /^Branch: renamed refs\/heads\/(\S+) to refs\/heads\/(\S+)$/.exec(m[2] ?? '') ?? [];
      return [{ at: Number(m[1]) * 1000, was, is }];
    });
    const moves = lines.filter((l) => l.is);
    if (!lines.length || (now !== null && moves.length && moves.at(-1)!.is !== now)) return []; // something else moved it
    return [{ from: lines[0]!.at, branch: moves.length ? moves[0]!.was! : now }, ...moves.map((l) => ({ from: l.at, branch: l.is! }))];
  } catch {
    return [];
  } finally {
    await file.close();
  }
}

// For one round through the branches: what each command says is read once, and not for each branch.
export class Commands {
  private readonly facts = new Map<string, Facts>();
  private readonly roots = new Map<string, string | null>();
  private readonly stood = new Map<string, Stood[]>();

  // folders: those that git has now, with the branch that is checked out there.
  async know(folders: ReadonlyMap<string, string | null>): Promise<void> {
    this.stood.clear();
    for (const [f, branch] of folders) this.stood.set(f, await stoodIn(f, branch));
  }

  of(command: string): Facts {
    const known = this.facts.get(command) ?? factsOf(command);
    this.facts.set(command, known);
    return known;
  }

  // The folder of the project in which this one lies. Null: in none, or in another repository.
  private rootOf(dir: string): string | null {
    let root = this.roots.get(dir);
    if (root === undefined) {
      let up = dir;
      while (!existsSync(path.join(up, '.git')) && path.dirname(up) !== up) up = path.dirname(up);
      this.roots.set(dir, (root = existsSync(dir) && this.stood.has(up) ? up : null));
    }
    return root;
  }

  // The branch in this folder at that time. lasting: and since then no other one. Null: that is not known, or it was just being changed.
  on(dir: string, at: number, lasting = false): string | null {
    const root = this.rootOf(dir);
    const all = root ? this.stood.get(root)! : [];
    const i = all.findLastIndex((s) => s.from <= at);
    if (i < 0) return null;
    const near = all.slice(i).filter((s) => lasting || s.from <= at);
    for (let n = i; n > 0 && all[n]!.from + LATE_MS > at; n--) near.push(all[n - 1]!);
    return near.every((s) => s.branch === near[0]!.branch) ? near[0]!.branch : null;
  }

  // The folder of a file, as `on` takes it.
  folderOf(file: string): string {
    return this.realOf(path.dirname(file));
  }

  // When one of these branches was first checked out in a folder that is still there.
  firstOn(branches: readonly string[]): string | null {
    const at = Math.min(...[...this.stood.values()].flat().flatMap((s) => (s.branch !== null && branches.includes(s.branch) ? [s.from] : [])));
    return Number.isFinite(at) ? new Date(at).toISOString() : null;
  }

  // Was it ever checked out in a folder that is still there?
  hasStood(branch: string): boolean {
    return [...this.stood.values()].some((all) => all.some((s) => s.branch === branch));
  }

  // The text with this in the place of each folder of the project that it names.
  withFolders(text: string, say: (branch: string | null) => string, at: number): string {
    return text.includes('/') ? text.replace(PATHS, (p, home: string | undefined, rest: string) => (this.rootOf(this.realOf(home ? os.homedir() + rest : p)) ? say(this.on(this.realOf(home ? os.homedir() + rest : p), at, true)) : p)) : text;
  }
  private readonly reals = new Map<string, string>();
  private realOf(p: string): string {
    const known = this.reals.get(p) ?? realParent(p.replace(/[.,:]+$/, ''));
    this.reals.set(p, known);
    return known;
  }
}
const PATHS = /(?<![\w./:~}-])(~|\$HOME|\$\{HOME\})?(\/[^\s"'`;|&<>()\[\],]+)/g;
