// What a permission request does, as far as the app can state it without guessing: facts about its target, in plain words.
// The list is closed. It never says that something is harmless, and no fact means only that the app has none to state: a
// script, a program or a tool of another server does what it does. When in doubt it says nothing.
import path from 'node:path';
import { toolArgs } from '../shared/describe.js';
import { readShell, type Command, type Word } from './shell-read.js';

export const MOST_FACTS = 2;

// What the disk and git say. A path that the app may not look at has kind null and no names.
export interface Disk {
  real(p: string): string; // without symbolic links, also when the end of it is not there
  kind(p: string): 'folder' | 'file' | null;
  names(dir: string): string[];
  root(p: string): string | null; // the checkout (main folder or worktree) it lies in
  unknown(paths: string[]): string[]; // the files at or below these that git does not have, a whole folder as one; none outside a repository
  remote(dir: string, name: string | null, push: boolean): { name: string; url: string } | null; // null: the one git takes by itself
}

export interface Ground {
  cwd: string | null; // where the request runs; null: not certain
  home: string;
  own: string[]; // the folders that its work belongs in
  ownIs: 'task' | 'project';
  main: { path: string; project: string } | null; // the project's main folder, when that is not its own
  disk: Disk;
}

export interface RequestFacts {
  facts: string[]; // the weightiest first, at most MOST_FACTS
  runsIn: string | null; // the folder that a command goes to before it does anything else
}

// The weightiest first.
const ORDER = ['admin', 'main-delete', 'unknown', 'outside-delete', 'main-write', 'push', 'settings', 'outside-write', 'main-run', 'network'] as const;
type Kind = (typeof ORDER)[number];

const inside = (child: string, parent: string): boolean => child === parent || child.startsWith(parent === '/' ? '/' : `${parent}/`);
const isText = (x: unknown): x is string => typeof x === 'string' && !!x;

const CHANGES_FILE = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'write_to_file', 'replace_file_content', 'multi_replace_file_content']);

export const commandOf = (tool: string, input: unknown): string | null => {
  const i = toolArgs(input);
  const command = tool === 'Bash' ? i.command : tool === 'run_command' ? i.CommandLine : null;
  return isText(command) ? command : null;
};

export function requestFacts(tool: string, input: unknown, ground: Ground): RequestFacts {
  const facts = new Facts(ground);
  const i = toolArgs(input);
  const command = commandOf(tool, input);
  let runsIn: string | null = null;
  if (command !== null) runsIn = facts.line(command, ground.cwd);
  else if (CHANGES_FILE.has(tool)) {
    const file = [i.file_path, i.notebook_path, i.TargetFile, i.Path, i.AbsolutePath].find(isText);
    if (file && (path.isAbsolute(file) || ground.cwd)) facts.write(path.resolve(ground.cwd ?? '/', file));
  } else if (tool === 'WebSearch' || tool === 'search_web') facts.add('network');
  else if (tool === 'WebFetch' || tool === 'read_url_content') facts.visits([i.url, i.Url].find(isText) ?? '');
  return { facts: facts.said(), runsIn };
}

// The folder a shell is in after a command that ran in `cwd`; null: not certain.
export const folderAfter = (command: string, cwd: string | null, home: string, disk: Disk): string | null =>
  readShell(command, { cwd, home, isFolder: (dir) => disk.kind(dir) === 'folder' })?.cwd ?? null;

class Facts {
  private readonly found = new Map<Kind, Set<string>>();
  private forced = false;

  constructor(private readonly ground: Ground) {}

  add(kind: Kind, what?: string): void {
    const all = this.found.get(kind) ?? new Set();
    if (what) all.add(what);
    this.found.set(kind, all);
  }

  said(): string[] {
    const { ownIs, main } = this.ground;
    const own = `the ${ownIs}'s folder`;
    const place = `the main folder of ${main?.project}`;
    const texts: Record<Kind, (what: string) => string> = {
      admin: () => 'Runs as administrator',
      'main-delete': (x) => `Deletes in ${place}: ${x}`,
      unknown: (x) => `Deletes files that git does not know${x && `: ${x}`}`,
      'outside-delete': (x) => `Deletes outside ${own}: ${x}`,
      'main-write': (x) => `Writes in ${place}: ${x}`,
      push: (x) => `Pushes to ${x || 'a remote'}${this.forced ? ', by force' : ''}`,
      settings: (x) => `Changes the settings of ${x}`,
      'outside-write': (x) => `Writes outside ${own}: ${x}`,
      'main-run': () => `Runs in ${place}`,
      network: (x) => `Uses the network${x && `: ${x}`}`,
    };
    return ORDER.flatMap((kind) => {
      const what = this.found.get(kind);
      return what ? [texts[kind](listed([...what], !['push', 'network', 'settings'].includes(kind)))] : [];
    }).slice(0, MOST_FACTS);
  }

  line(command: string, cwd: string | null): string | null {
    const { home, disk } = this.ground;
    const read = readShell(command, { cwd, home, isFolder: (dir) => disk.kind(dir) === 'folder' });
    if (!read) return null;
    for (const c of read.commands) {
      for (const to of c.writes) for (const p of this.paths(to, c.cwd)) this.write(p);
      if (c.words.length) this.command(c.words, c.cwd);
    }
    return read.commands.find((c) => c.words[0]?.text !== 'cd')?.cwd ?? null;
  }

  write(p: string): void {
    this.touches(p, 'write');
  }

  visits(url: string): void {
    const host = hostOf(url);
    if (host) this.add('network', host);
  }

  private touches(given: string, how: 'write' | 'delete'): void {
    if (/^\/dev\/(?:null|zero|tty|std(?:in|out|err)|fd\/\d+)$/.test(given)) return;
    const { own, home, disk } = this.ground;
    const p = how === 'delete' ? this.itself(given) : disk.real(given);
    const mine = own.find((dir) => inside(p, dir));
    const name = mine ? path.relative(mine, p) || '.' : shown(p, home);
    const settings = [given, p].map((x) => settingsIn(x, home)).find(Boolean);
    if (settings) this.add('settings', `${settings}: ${name}`);
    if (mine) return;
    if (this.inMain(p)) this.add(`main-${how}`, path.relative(this.ground.main!.path, p) || '.');
    else if (!settings) this.add(`outside-${how}`, name);
  }

  // Another worktree can lie in the main folder: that is not touched then.
  private inMain(p: string): boolean {
    const { main, disk, own } = this.ground;
    return !!main && !own.some((dir) => inside(p, dir)) && inside(p, main.path) && disk.root(p) === main.path;
  }

  private deletes(paths: string[]): void {
    const { own, home, disk } = this.ground;
    for (const p of paths) this.touches(p, 'delete');
    for (const file of paths.length ? disk.unknown(paths).map((x) => this.itself(x)) : []) {
      const mine = own.find((dir) => inside(file, dir));
      this.add('unknown', mine ? path.relative(mine, file) : shown(file, home));
    }
  }

  // A link is deleted itself, not what it leads to.
  private itself(p: string): string {
    return path.join(this.ground.disk.real(path.dirname(p)), path.basename(p));
  }

  // The files that a word names; none when only the shell knows.
  private paths(word: Word | undefined, cwd: string | null): string[] {
    const text = word?.text;
    if (!text || (cwd === null && !path.isAbsolute(text))) return [];
    const p = path.resolve(cwd ?? '/', text);
    if (!word.glob) return [p];
    const [dir, pattern] = [path.dirname(p), path.basename(p)];
    if (/[*?[]/.test(dir) || pattern.includes('[')) return [];
    const fits = new RegExp(`^${pattern.replace(/[.+^${}()|\\\]]/g, '\\$&').replace(/\*+/g, '.*').replace(/\?/g, '.')}$`, 's');
    return this.ground.disk.names(dir).filter((n) => fits.test(n) && (pattern.startsWith('.') || !n.startsWith('.'))).map((n) => path.join(dir, n));
  }

  private command(all: Word[], cwd: string | null): void {
    const words = this.unwrapped(all);
    if (!words?.length || words[0]!.text === null) return;
    const name = words[0]!.text.replace(/^\/(?:usr\/|usr\/local\/|opt\/homebrew\/)?s?bin\//, '');
    const args = words.slice(1);
    const { main, disk } = this.ground;
    if (cwd && cwd !== this.ground.cwd && !STAYS.has(name) && main && this.inMain(disk.real(cwd))) this.add('main-run');
    const plain = args.filter((w) => !w.raw.startsWith('-'));
    const last = plain.at(-1);
    const has = (...options: string[]) => args.some((w) => options.includes(w.text ?? ''));
    const short = (letter: string) => args.some((w) => new RegExp(`^-[A-Za-z]*${letter}`).test(w.text ?? ''));
    const write = (list: (Word | undefined)[]) => list.flatMap((w) => this.paths(w, cwd)).forEach((p) => this.write(p));
    switch (name) {
      case 'git':
        return this.git(args, cwd);
      case 'sh':
      case 'bash':
      case 'zsh':
      case 'dash': {
        const at = args.findIndex((w) => /^-[a-z]*c$/.test(w.text ?? ''));
        const line = at >= 0 && args.slice(0, at).every((w) => w.text?.startsWith('-')) ? args[at + 1]?.text : null;
        if (line) this.line(line, cwd);
        return;
      }
      case 'rm':
      case 'unlink': {
        if (has('--help')) return;
        const whole = short('[rR]') || has('--recursive');
        return this.deletes(
          afterOptions(args)
            .flatMap((w) => this.paths(w, cwd))
            .filter((p) => (whole ? disk.kind(p) : disk.kind(p) === 'file')),
        );
      }
      case 'touch':
        return short('[trdA]') ? undefined : write(plain);
      case 'tee':
        return write(plain);
      case 'mkdir':
        if (short('m') || has('--mode')) return;
        return plain.flatMap((w) => this.paths(w, cwd)).filter((p) => disk.kind(p) !== 'folder').forEach((p) => this.write(p));
      case 'mv': // takes them away from where they are, too
        return plain.length > 1 && !short('t') ? write(plain) : undefined;
      case 'cp':
      case 'ln':
      case 'ditto':
        return plain.length > 1 && !short('t') ? write([last]) : undefined;
      case 'sed': {
        if (!args.some((w) => /^(?:-[a-zA-Z]*i|--in-place)/.test(w.text ?? ''))) return;
        const files = plain.filter((w) => w.text !== '').slice(short('[ef]') ? 0 : 1);
        // The program of sed can look like a path.
        return files.flatMap((w) => this.paths(w, cwd)).filter((p) => disk.kind(p) === 'file').forEach((p) => this.write(p));
      }
      case 'dd': {
        const to = args.find((w) => w.text?.startsWith('of=') && !w.raw.includes('~'))?.text!.slice(3);
        if (to && (cwd || path.isAbsolute(to))) this.write(path.resolve(cwd ?? '/', to));
        return;
      }
      case 'curl':
      case 'wget': {
        const file = name === 'curl' ? /^(?:-[a-zA-Z]*o|--output)$/ : /^(?:-[a-zA-Z]*O|--output-document)$/;
        args.forEach((w, n) => {
          const before = args[n - 1]?.text ?? '';
          if (n && file.test(before) && w.text !== '-') return write([w]);
          if (/^(?:https?|ftp):\/\//i.test(w.known) && (!before.startsWith('-') || GOES_BEFORE_URL.test(before))) this.visits(w.text ?? hostKnown(w.known));
        });
        return;
      }
      case 'ssh': {
        if (short('[GVQO]')) return;
        const n = args.findIndex((w, k) => !w.raw.startsWith('-') && !/^-[a-zA-Z0-9]*[BbcDEeFIiJLlmopRSWw]$/.test(args[k - 1]?.text ?? ''));
        const host = args[n]?.text?.replace(/^ssh:\/\//, '').replace(/^.*@/, '').replace(/[:/].*$/, '');
        if (host && !isHere(host)) this.add('network', host);
        return;
      }
      case 'scp':
      case 'sftp':
      case 'rsync':
        for (const w of plain) {
          const host = /^(?:[\w.-]+@)?([\w.-]+):(?!\/\/)/.exec(w.known)?.[1];
          if (host && !isHere(host)) this.add('network', host);
        }
        return;
      case 'gh':
        if (['pr', 'issue', 'api', 'run', 'release', 'workflow', 'search'].includes(args[0]?.text ?? '') && args.length > 1 && !has('--help', '-h')) this.add('network');
        return;
      case 'claude':
        if ((args[0]?.text === 'mcp' && ['add', 'add-json', 'remove'].includes(args[1]?.text ?? '')) || (args[0]?.text === 'config' && ['set', 'add', 'remove'].includes(args[1]?.text ?? ''))) {
          if (!has('--help', '-h')) this.add('settings', 'Claude Code');
        }
    }
  }

  // Without what only stands around a command: sudo, env, timeout and the like. Null: it cannot tell what runs.
  private unwrapped(all: Word[]): Word[] | null {
    let words = all;
    for (;;) {
      const name = words[0]?.text?.replace(/^\/(?:usr\/)?bin\//, '');
      if (name === 'command' || name === 'builtin' || name === 'exec' || name === 'nohup' || name === 'env' || name === 'nice') {
        words = words.slice(1);
        while (name === 'env' && /^\w+=/.test(words[0]?.raw ?? '')) words = words.slice(1);
        if (words[0]?.raw.startsWith('-')) return null;
      } else if (name === 'timeout' || name === 'gtimeout') {
        if (!/^\d/.test(words[1]?.text ?? '')) return null;
        words = words.slice(2);
      } else if (name === 'sudo' || name === 'doas') {
        let n = 1;
        let user = 'root';
        for (; words[n]?.raw.startsWith('-') || /^\w+=/.test(words[n]?.raw ?? ''); n++) {
          const option = words[n]!.text ?? '';
          if (option === '-u' || option === '--user') user = words[++n]?.text ?? '';
          else if (/^--user=/.test(option)) user = option.slice(7);
          else if (!/^(?:-[EHnSbsi]+|--(?:preserve-env(?:=.*)?|set-home|non-interactive|stdin|background|shell|login)|\w+=.*)$/s.test(option)) return null; // it only asks, or changes more
        }
        if (user === 'root' && (words[n] || words.slice(1, n).some((w) => /^-\w*[si]|^--(?:shell|login)$/.test(w.text ?? '')))) this.add('admin');
        words = words.slice(n);
      } else return words;
    }
  }

  private git(all: Word[], cwd: string | null): void {
    let dir = cwd;
    let n = 0;
    for (; all[n]?.raw.startsWith('-'); n++) {
      const option = all[n]!.text;
      if (option === '-C') dir = this.paths(all[++n], dir)[0] ?? null;
      else if (option === '-c') n++;
      else if (option === null || /^--(?:git-dir|work-tree|namespace|exec-path|help|version)/.test(option)) return;
    }
    const sub = all[n]?.text;
    const args = all.slice(n + 1);
    if (!sub || args.some((w) => w.text === '--help' || w.text === '-h')) return;
    const { disk, own } = this.ground;
    const place = dir && disk.real(dir);
    if (place && dir !== cwd && !own.some((x) => inside(place, x))) {
      if (this.inMain(place)) this.add('main-run');
      else if (GIT_WRITES.has(sub)) this.touches(place, 'write');
    }
    const has = (...options: string[]) => args.some((w) => options.includes(w.text ?? ''));
    const short = (letter: string) => args.some((w) => new RegExp(`^-[A-Za-z]*${letter}`).test(w.text ?? ''));
    const plain = args.filter((w, k) => !w.raw.startsWith('-') && !['-o', '--push-option', '--receive-pack', '--upload-pack', '--depth', '-b', '-B', '--branch', '--repo', '-j', '--jobs', '--reference', '--origin'].includes(args[k - 1]?.text ?? ''));
    switch (sub) {
      case 'push': {
        if (has('--dry-run') || short('n') || (plain[0]?.text === null && !plain[0].raw.startsWith('"'))) return; // that may be an option
        const remote = this.remote(plain[0], dir, true);
        this.forced ||= short('f') || args.some((w) => /^--force(?!-if-includes)/.test(w.known)) || plain.slice(1).some((w) => w.known.startsWith('+'));
        return this.add('push', remote ? remoteName(remote, this.ground.home) : undefined);
      }
      case 'fetch':
      case 'pull':
      case 'ls-remote': {
        if (has('--dry-run', '--all', '--multiple')) return;
        const remote = this.remote(plain[0], dir, false);
        return remote ? this.visits(remote.url) : undefined;
      }
      case 'clone':
        this.visits(plain[0]?.text ?? '');
        return this.paths(plain[1], dir).forEach((p) => this.write(p));
      case 'worktree':
        return plain[0]?.text === 'add' ? this.paths(plain[1], dir).forEach((p) => this.write(p)) : undefined;
      case 'clean':
        return (short('f') || has('--force')) && !short('n') && !has('--dry-run') ? this.add('unknown') : undefined;
      case 'config':
        return this.gitConfig(args, dir);
    }
  }

  private remote(word: Word | undefined, dir: string | null, push: boolean): { name: string; url: string } | null {
    if (word && !word.text) return null;
    const { disk, home } = this.ground;
    if (word?.text && /[:/]/.test(word.text)) return { name: '', url: word.text.startsWith('.') && dir ? shown(path.resolve(dir, word.text), home) : word.text };
    return (dir && disk.remote(dir, word?.text ?? null, push)) || (word?.text ? { name: word.text, url: '' } : null);
  }

  private gitConfig(args: Word[], dir: string | null): void {
    if (args.some((w) => w.text === null && w.raw.startsWith('-'))) return;
    const option = (w: Word | undefined) => w?.text ?? '';
    const file = args.findIndex((w) => /^(?:-f|--file)$/.test(option(w)));
    const rest = args.filter((w, n) => !w.raw.startsWith('-') && !/^(?:-f|--file|--type|--default|--blob|--comment|--value|--url)$/.test(option(args[n - 1])));
    const said = args.filter((w) => w.raw.startsWith('-')).map(option);
    if (said.some((o) => /^(?:--get|--list|-l$|--show-|--blob|--name-only)/.test(o)) || ['get', 'list'].includes(option(rest[0]))) return;
    const verb = ['set', 'unset', 'edit', 'rename-section', 'remove-section'].includes(option(rest[0]));
    if (!verb && rest.length < 2 && !said.some((o) => /^(?:--unset|--add|--replace-all|--rename-section|--remove-section|--edit|-e$)/.test(o))) return;
    if (file >= 0 || said.some((o) => o.startsWith('--file='))) return this.paths(args[file + 1], file >= 0 ? dir : null).forEach((p) => this.write(p));
    const key = option(rest[verb ? 1 : 0]);
    const whose = said.includes('--global') ? 'git' : said.includes('--system') ? 'git for every user of this Mac' : 'git in this repository';
    this.add('settings', key ? `${whose}: ${key}` : whose);
  }
}

// These do nothing to the folder they stand in.
const STAYS = new Set(['cd', 'echo', 'printf', 'export', 'set', 'true', 'false', ':', 'exit', 'test', '[', 'sleep']);
const GIT_WRITES = new Set(['add', 'am', 'apply', 'checkout', 'cherry-pick', 'clean', 'commit', 'merge', 'mv', 'pull', 'rebase', 'reset', 'restore', 'revert', 'rm', 'switch']);
const GOES_BEFORE_URL = /^(?:-[sSLfkIvgi#0-9O]+|--(?:silent|show-error|location|fail|insecure|head|verbose|include|compressed|url|quiet|remote-name|no-verbose)|-[qncv]+(?:O-)?)$/;

const afterOptions = (args: Word[]): Word[] => {
  const end = args.findIndex((w) => w.raw === '--');
  return end < 0 ? args.filter((w) => !w.raw.startsWith('-')) : [...args.slice(0, end).filter((w) => !w.raw.startsWith('-')), ...args.slice(end + 1)];
};

// "a and 3 more". Where something goes is never cut, a long path in its middle.
function listed(all: string[], paths: boolean): string {
  const cut = all.map((x) => (paths && x.length > 90 ? `${x.slice(0, 40)}…${x.slice(-45)}` : x));
  return cut.length > 2 ? `${cut[0]} and ${cut.length - 1} more` : cut.join(' and ');
}

export const shown = (p: string, home: string): string => (inside(p, home) ? `~${p.slice(home.length)}` : p);

// Whose settings a file holds.
function settingsIn(p: string, home: string): string | null {
  const inHome = inside(p, home) ? p.slice(home.length + 1) : null;
  if (inHome !== null) {
    if (/^\.(?:zshrc|zshenv|zprofile|zlogin|zlogout|bashrc|bash_profile|bash_login|bash_logout|profile)$|^\.config\/fish\/./.test(inHome)) return 'your shell';
    if (/^\.gitconfig$|^\.config\/git\/./.test(inHome)) return 'git';
    if (/^\.claude[^/]*\.json$|^\.claude[^/]*\/\.claude\.json$/.test(inHome)) return 'Claude Code';
    if (/^\.gemini[^/]*\/(?:.*\/)?settings\.json$/.test(inHome)) return 'Antigravity';
  }
  if (/^(?:\/private)?\/etc\/(?:zshrc|zshenv|zprofile|bashrc|profile|shells|paths(?:\.d\/.+)?)$/.test(p)) return 'the shell for every user of this Mac';
  if (/\/\.git\/(?:config|hooks\/[^/]+|info\/[^/]+)$/.test(p)) return 'git in that repository';
  if (/\/\.claude[^/]*\/settings(?:\.local)?\.json$/.test(p)) return 'Claude Code';
  return null;
}

const isHere = (host: string): boolean => /^(?:localhost|.*\.localhost|127(?:\.\d+){3}|0\.0\.0\.0|\[?::1\]?)$/i.test(host);

// The computer that an address leads to; null: this one, or not certain.
function hostOf(url: string): string | null {
  const far = /^(?:https?|ftp|ssh|git|wss?):\/\//i.test(url);
  if (!far) {
    const host = /^(?:[\w.-]+@)?([\w.-]+):(?!\/\/)/.exec(url)?.[1]; // git@github.com:x/y.git
    return host && !isHere(host) ? host : null;
  }
  try {
    const { hostname } = new URL(url);
    return hostname && !/[{}$*]/.test(hostname) && !isHere(hostname) ? hostname : null;
  } catch {
    return null;
  }
}

// Of an address that ends in what only the shell knows: as far as its host, when that is whole.
const hostKnown = (known: string): string => /^[a-z]+:\/\/[^/?#]+(?=[/?#])/i.exec(known)?.[0] ?? '';

// "origin (github.com/x/y)". An address can hold a password: only its host and path show.
function remoteName({ name, url }: { name: string; url: string }, home: string): string {
  const host = hostOf(url);
  let where = '';
  if (host) {
    const at = /^[a-z]+:\/\//i.test(url) ? new URL(url).pathname : url.slice(url.indexOf(':') + 1);
    where = `${host}/${at.replace(/^\/+/, '').replace(/\.git\/?$/, '')}`;
  } else if (path.isAbsolute(url)) where = shown(url, home);
  else if (/^~\//.test(url)) where = url;
  return name && where ? `${name} (${where})` : name || where;
}
