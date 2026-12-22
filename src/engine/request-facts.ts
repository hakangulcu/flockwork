// What a permission request does, as far as the app can state it without guessing: facts about its target, in plain words.
// The list is closed. It never says that something is harmless. Where anything is left out (a script, a program, a word that
// only the shell knows, a third fact) it says that too: `tellsAll` is false. When in doubt it says less.
import path from 'node:path';
import { toolArgs } from '../shared/describe.js';
import { readShell, SETS_NAMES, type Word } from './shell-read.js';

export const MOST_FACTS = 2;

// What the disk and git say. null (kind: undefined) is always "not known": it may not look there, cannot, or git has not
// answered yet.
export interface Disk {
  real(p: string): string | null; // without symbolic links, also when the end of it is not there
  kind(p: string): 'folder' | 'file' | null | undefined; // null: nothing is there
  names(dir: string): string[] | null;
  root(p: string): string | null; // the checkout (main folder or worktree) it lies in
  unknown(paths: string[]): string[] | null; // the files at or below these that git does not have, a whole folder as one
  changed(dir: string, paths: string[], head: boolean): string[] | null; // the files there with changes that are not staged (head: not committed)
  remote(dir: string, name: string | null, push: boolean): { name: string; urls: string[] } | null; // name null: the one git takes by itself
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
  tellsAll: boolean;
  folders: (string | null)[]; // that its commands run in, in their order; null: one that is not certain
}

// The weightiest first.
const ORDER = ['admin', 'sends', 'whole', 'main-delete', 'history', 'unknown', 'discard', 'outside-delete', 'main-write', 'push', 'settings', 'inner', 'outside-write', 'main-run', 'network'] as const;
type Kind = (typeof ORDER)[number];
const IS_PATH: readonly Kind[] = ['main-delete', 'inner', 'history', 'unknown', 'discard', 'outside-delete', 'main-write', 'outside-write'];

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
  if (command !== null) facts.line(command, ground.cwd);
  else if (CHANGES_FILE.has(tool)) {
    const file = [i.file_path, i.notebook_path, i.TargetFile, i.Path, i.AbsolutePath].find(isText);
    if (file && (path.isAbsolute(file) || ground.cwd)) facts.write(path.resolve(ground.cwd ?? '/', file));
    else facts.untold();
  } else if (tool === 'WebSearch' || tool === 'search_web') facts.add('network');
  else if (tool === 'WebFetch' || tool === 'read_url_content') facts.visits([i.url, i.Url].find(isText) ?? '');
  else facts.untold();
  return facts.said();
}

// The folder a shell is in after a command that ran in `cwd`; null: not certain.
export const folderAfter = (command: string, cwd: string | null, home: string, disk: Disk): string | null =>
  readShell(command, { cwd, home, isFolder: (dir) => disk.kind(dir) === 'folder' })?.cwd ?? null;

interface Push {
  name: string | null;
  where: string; // '' when it is not known
  force: boolean;
  deletes: boolean;
}

class Facts {
  private readonly found = new Map<Kind, Set<string>>();
  private readonly pushes: Push[] = [];
  private readonly folders: (string | null)[] = [];
  private tellsAll = true;
  private readdressed = false; // the line changes where git's remotes lead
  private elsewhere = false; // a name that is set tells git to work somewhere else
  private switched = false; // it changes the branch, and so which remote git takes by itself
  private readonly sentTo = new Set<string>(); // hosts
  private stdin: string[] | null = null; // the files whose content the command reads as its input; null: not certain
  private commits = false; // git may have taken files up, or changed them, before what comes next
  private before = 0; // commands read so far: they may have changed what the disk says now

  constructor(private readonly ground: Ground) {}

  add(kind: Kind, what?: string): void {
    const all = this.found.get(kind) ?? new Set();
    if (what) all.add(what);
    this.found.set(kind, all);
  }

  untold(): void {
    this.tellsAll = false;
  }

  said(): RequestFacts {
    const { ownIs, main } = this.ground;
    const own = `the ${ownIs}'s folder`;
    const place = `the main folder of ${main?.project}`;
    const texts: Record<Kind, (what: string) => string> = {
      admin: () => 'Runs as administrator',
      'main-delete': (x) => `Deletes in ${place}: ${x}`,
      sends: (x) => `Sends the content of ${x}`,
      whole: (x) => `${x} ${own} itself`,
      inner: (x) => `Changes files of ${x}`,
      history: (x) => `Deletes a git repository with its history: ${x}`,
      unknown: (x) => `Deletes files that git does not know${x && `: ${x}`}`,
      discard: (x) => `Discards changes that are not committed${x ? `: ${x}` : ', if there are any'}`,
      'outside-delete': (x) => `Deletes outside ${own}: ${x}`,
      'main-write': (x) => `Writes in ${place}: ${x}`,
      push: (x) => `Pushes to ${x}`,
      settings: (x) => `Changes the settings of ${x}`,
      'outside-write': (x) => `Writes outside ${own}: ${x}`,
      'main-run': () => `Runs in ${place}`,
      network: (x) => `Uses the network${x && `: ${x}`}`,
    };
    for (const { name, where, force, deletes } of this.pushes) {
      const to = this.readdressed ? `${name || 'a remote'}, whose address this line changes` : name && where ? `${name} (${where})` : name || where || 'a remote';
      this.add('push', `${to}${force ? ', by force' : ''}${deletes ? ', and deletes there' : ''}`);
    }
    const net = this.found.get('network');
    if (net?.size && [...net].every((host) => this.sentTo.has(host))) this.found.delete('network'); // said already
    const all = ORDER.flatMap((kind) => {
      const what = this.found.get(kind);
      return what ? [texts[kind](listed([...what], IS_PATH.includes(kind)))] : [];
    });
    return { facts: all.slice(0, MOST_FACTS), tellsAll: this.tellsAll && all.length <= MOST_FACTS, folders: this.folders.filter((f, i, list) => list.indexOf(f) === i) };
  }

  line(command: string, cwd: string | null): void {
    const { home, disk } = this.ground;
    const read = readShell(command, { cwd, home, isFolder: (dir) => disk.kind(dir) === 'folder' });
    if (!read) {
      this.folders.push(cwd, null);
      return this.untold();
    }
    let shown: string[] | null = null; // the files that the command before writes out as they are
    for (const c of read.commands) {
      const name = c.words[0]?.text;
      // zsh joins a file and a pipe.
      const input = c.input?.raw ? this.paths(c.input, c.cwd) : null;
      this.stdin = c.input ? (c.piped || !input?.length ? null : input) : c.piped ? shown : null;
      const files = c.words.slice(1);
      shown = name === 'cat' && c.pipes && !c.writes.length && files.length && files.every((w) => w.text !== null && !isOption(w)) ? files.flatMap((w) => this.paths(w, c.cwd)) : null;
      if (c.words.length ? c.sets.length : c.sets.some((n) => !own(n, command))) this.untold();
      c.sets.forEach((n) => this.setsName(n));
      const nested = c.words.length ? this.command(c.words, c.cwd) : false;
      for (const to of c.writes) for (const p of this.paths(to, c.cwd)) to.adds ? this.write(p) : this.replaces(p);
      if (!nested && (c.writes.length || (c.words[0]?.raw && !name) || (name && !(name === 'cd' || SETS_NAMES.has(name))))) this.folders.push(c.cwd);
      this.before++;
    }
  }

  // A name that a command gets can change what it does: which program runs, where git works.
  private setsName(name: string): void {
    if (/^GIT_/.test(name)) this.elsewhere = this.readdressed = true;
  }

  write(p: string): void {
    this.touches(p, 'write');
  }

  // What stood in the file is lost, and the request does not show it.
  private replaces(p: string): void {
    if (this.ground.disk.kind(p) === 'file' && !/^\/dev\//.test(p)) this.untold();
    this.write(p);
  }

  visits(url: string): void {
    const host = hostOf(url);
    if (host) this.add('network', host);
    else if (!isLocalUrl(url)) this.untold();
  }

  // Never all of it: what is sent can come from an earlier command, and an address can lead on to another.
  private sends(files: string[], more: boolean, hosts: string[]): void {
    if (!files.length) return;
    this.untold();
    const names = [...new Set(files.map((p) => this.nameOf(this.ground.disk.real(p) ?? p)))];
    // The chat chooses the order, so each one is named, or their number stands first.
    const all = more ? [...names, 'more'] : names;
    const what = all.length > 6 ? `${names.length} files or more` : all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all.at(-1)}` : all[0]!;
    hosts.forEach((host) => this.sentTo.add(host));
    this.add('sends', `${what} to ${hosts[0] ?? 'an address the app cannot read'}`);
  }

  private touches(given: string, how: 'write' | 'delete'): void {
    if (/^\/dev\/(?:null|zero|tty|std(?:in|out|err)|fd\/\d+)$/.test(given)) return;
    const { own, home, disk } = this.ground;
    const p = how === 'delete' ? this.itself(given) : disk.real(given);
    if (p === null) return this.untold();
    const mine = own.find((dir) => inside(p, dir));
    const name = mine ? path.relative(mine, p) || 'all of it' : shown(p, home);
    const settings = [given, p].map((x) => settingsIn(x, home)).find(Boolean);
    if (settings) {
      this.add('settings', `${settings}: ${name}`);
      if (settings.startsWith('git')) this.readdressed = true;
    }
    // git's own folder and the CLI's: more than settings lies there. All of .git that goes is said in deletes().
    const inner = settings || inside(p, path.join(home, '.claude')) ? null : /\/\.(git|claude|gemini)(?:\/(.)|$)/i.exec(`/${name}`);
    if (inner && !(how === 'delete' && /^git$/i.test(inner[1]!) && !inner[2]) && !/\/\.claude\/worktrees\//i.test(`/${name}`)) {
      this.add('inner', `${{ git: 'git', claude: 'Claude Code', gemini: 'Antigravity' }[inner[1]!.toLowerCase()]}: ${name}`);
    }
    if (mine === p) this.add('whole', how === 'delete' ? 'Deletes' : 'Changes');
    if (mine) return;
    if (this.inMain(p)) this.add(`main-${how}`, path.relative(this.ground.main!.path, p) || 'all of it');
    else if (!settings) this.add(`outside-${how}`, name);
  }

  // Another worktree can lie in the main folder: that is not touched then.
  private inMain(p: string | null): boolean {
    const { main, disk, own } = this.ground;
    return !!p && !!main && !own.some((dir) => inside(p, dir)) && inside(p, main.path) && disk.root(p) === main.path;
  }

  private deletes(paths: string[]): void {
    if (!paths.length) return;
    const { disk } = this.ground;
    const inGit = new Map<string, string[]>(); // by checkout
    for (const given of paths) {
      this.touches(given, 'delete');
      const p = this.itself(given);
      if (p === null) {
        this.untold();
        continue;
      }
      const isGit = /^\.git$/i.test(path.basename(p));
      const dotGit = isGit ? p : path.join(p, '.git');
      const kind = disk.kind(dotGit);
      if (kind === 'folder') this.add('history', this.nameOf(dotGit));
      else if (kind !== null) this.untold(); // a worktree or a submodule
      if (isGit || /\/\.git\//i.test(p)) continue;
      const root = disk.root(path.dirname(p)) ?? disk.root(p);
      if (root) inGit.set(root, [...(inGit.get(root) ?? []), p]);
    }
    for (const [root, list] of inGit) {
      const [unknown, changed] = [disk.unknown(list), disk.changed(root, list, false)];
      const known = unknown && changed && disk.kind(path.join(root, '.gitmodules')) === null; // of a submodule it says nothing
      if (!known || (this.commits && unknown.length + changed.length)) this.untold();
      if (this.commits) continue;
      for (const file of unknown ?? []) this.add('unknown', this.nameOf(this.itself(file) ?? file));
      for (const file of changed ?? []) this.add('discard', this.nameOf(this.itself(file) ?? file));
    }
  }

  private nameOf(p: string): string {
    const mine = this.ground.own.find((dir) => inside(p, dir));
    return mine ? path.relative(mine, p) || 'all of it' : shown(p, this.ground.home);
  }

  // A link is deleted itself, not what it leads to.
  private itself(p: string): string | null {
    const dir = this.ground.disk.real(path.dirname(p));
    if (!dir) return null;
    const [own, real] = [path.join(dir, path.basename(p)), this.ground.disk.real(p)];
    return real?.toLowerCase() === own.toLowerCase() ? real : own; // the disk may not tell .GIT from .git
  }

  // The files that a word names; none when only the shell knows.
  private paths(word: Word | undefined, cwd: string | null): string[] {
    const { disk } = this.ground;
    const text = word?.text;
    if (text === '' || !word) return [];
    const p = text && (cwd !== null || path.isAbsolute(text)) ? this.resolved(cwd ?? '/', text) : null;
    if (!p) {
      this.untold();
      return [];
    }
    if (!word.glob) return [p];
    const [dir, pattern] = [path.dirname(p), path.basename(p)];
    const names = /[*?[]/.test(dir) || pattern.includes('[') ? null : disk.names(dir);
    if (!names) this.untold();
    return (names ?? []).filter((n) => (pattern.startsWith('.') || !n.startsWith('.')) && fits(pattern, n)).map((n) => path.join(dir, n));
  }

  // "link/.." is what stands above the target of the link.
  private resolved(cwd: string, text: string): string | null {
    if (!/(?:^|\/)\.\.(?:\/|$)/.test(text)) return path.resolve(cwd, text);
    let at: string | null = path.isAbsolute(text) ? '/' : cwd;
    for (const part of text.split('/')) {
      if (at === null) return null;
      if (part === '..') {
        const real = this.ground.disk.real(at);
        at = real && path.dirname(real);
      } else at = path.join(at, part);
    }
    return at;
  }

  // What cp and mv put at the last of these: into it, when it is a folder.
  private puts(words: Word[], cwd: string | null): void {
    const { disk } = this.ground;
    const to = words.at(-1)!;
    const from = words.slice(0, -1).flatMap((w) => this.paths(w, cwd));
    if (from.some((p) => disk.kind(p) !== 'file')) this.untold(); // what is in it, or that it is not there
    for (const p of this.paths(to, cwd)) {
      const kind = disk.kind(p);
      if (kind === undefined || (kind === null && (to.text?.endsWith('/') || this.before))) this.untold();
      if (kind === 'folder') from.forEach((f) => this.replaces(path.join(p, path.basename(f))));
      else this.replaces(p);
    }
  }

  // Whether it only runs a line of its own, which was read too.
  private command(all: Word[], cwd: string | null): boolean {
    const words = this.unwrapped(all);
    if (!words) this.untold();
    if (!words?.length) return false;
    if (words[0]!.text === null) {
      this.untold();
      return false;
    }
    const name = words[0]!.text.replace(/^\/(?:usr\/|usr\/local\/|opt\/homebrew\/)?s?bin\//, '');
    const args = words.slice(1);
    const { main, disk } = this.ground;
    if (SETS_NAMES.has(name) && name !== 'set') {
      this.untold();
      for (const w of args) this.setsName(w.text ?? 'GIT_');
    }
    const looks = STAYS.has(name) || SETS_NAMES.has(name);
    if (cwd && cwd !== this.ground.cwd && !looks && main && this.inMain(disk.real(cwd))) this.add('main-run');
    // Also a command that only reads: what the user cannot see, they are told.
    if (args.some((w) => w.text === null)) this.untold();
    for (const w of args) if (w.glob && w.text !== null) this.paths(w, cwd);
    if (looks || LOOKS.has(name)) return false;
    const plain = afterOptions(args);
    const { has, short } = options(args);
    const write = (list: (Word | undefined)[]) => list.flatMap((w) => this.paths(w, cwd)).forEach((p) => this.write(p));
    switch (name) {
      case 'git':
        this.git(args, cwd);
        return false;
      case 'eval':
        if (args.length !== 1 || args[0]!.text === null) this.untold();
        return args.length === 1 && args[0]!.text !== null;
      case 'sh':
      case 'bash':
      case 'zsh':
      case 'dash': {
        const at = args.findIndex((w) => /^-[a-z]*c$/.test(w.text ?? ''));
        const line = at >= 0 && args.slice(0, at).every((w) => w.text?.startsWith('-')) ? args[at + 1]?.text : null;
        if (!line) break;
        this.line(line, cwd);
        return true;
      }
      case 'rm':
      case 'unlink': {
        const whole = short('[rR]') || has('--recursive');
        const found: string[] = [];
        for (const w of afterOptions(args)) {
          for (const p of this.paths(w, cwd)) {
            const kind = disk.kind(p);
            // With a slash at its end, a link is what it leads to.
            const it = whole && /\/\.?$/.test(w.text ?? '') ? disk.real(p) : p;
            if (kind === undefined || it === null || (kind === null && this.before)) this.untold();
            else if (kind === 'file' || (kind && whole)) found.push(it);
          }
        }
        this.deletes(found);
        return false;
      }
      case 'touch':
        if (short('[trdA]')) break;
        write(plain);
        return false;
      case 'tee':
        plain.flatMap((w) => this.paths(w, cwd)).forEach((p) => (short('a') ? this.write(p) : this.replaces(p)));
        return false;
      case 'mkdir':
        if (short('m') || has('--mode')) break;
        plain.flatMap((w) => this.paths(w, cwd)).filter((p) => disk.kind(p) !== 'folder').forEach((p) => this.write(p));
        return false;
      case 'mv': // takes them away from where they are, too
        if (plain.length < 2 || short('t')) break;
        write(plain.slice(0, -1));
        this.puts(plain, cwd);
        return false;
      case 'cp':
      case 'ditto':
        if (plain.length < 2 || short('t')) break;
        this.puts(plain, cwd);
        return false;
      case 'ln': // what is written through a link later goes somewhere else
        if (plain.length > 1 && !short('t')) this.puts(plain, cwd);
        break;
      case 'sed': {
        // Its program can write files and run commands: only the plainest are read.
        const isProgram = (w: Word, n: number) => (has('-e', '-ne') ? /^-n?e$/.test(args[n - 1]?.text ?? '') : w === plain.find((x) => x.text !== ''));
        if (args.some((w, n) => (isOption(w) ? !/^-(?:[nEr]|n?e|i.*)$/.test(w.text ?? '') : isProgram(w, n) && !SED.test(w.text ?? '')))) this.untold();
        if (!args.some((w) => /^(?:-[a-zA-Z]*i|--in-place)/.test(w.text ?? ''))) return false;
        const files = args.filter((w, n) => !isOption(w) && w.text !== '' && !isProgram(w, n)).flatMap((w) => this.paths(w, cwd));
        files.filter((p) => disk.kind(p) === 'file').forEach((p) => this.write(p));
        if (files.some((p) => disk.kind(p) !== 'file')) break;
        return false;
      }
      case 'dd': {
        const to = args.find((w) => w.text?.startsWith('of=') && !w.raw.includes('~'))?.text!.slice(3);
        if (!to || !(cwd || path.isAbsolute(to))) break;
        this.replaces(path.resolve(cwd ?? '/', to));
        return false;
      }
      case 'curl':
      case 'wget': {
        const file = name === 'curl' ? /^(?:-[a-zA-Z]*o|--output)$/ : /^(?:-[a-zA-Z]*O|--output-document)$/;
        // Without a name for it, the file that comes gets one that the other side can choose.
        if (name === 'curl' ? short('[OJ]') || has('--remote-name') : !args.some((w) => file.test(w.text ?? '') || /^-[a-zA-Z]*O-$/.test(w.text ?? ''))) this.untold();
        const sent: string[] = [];
        const urls: string[] = [];
        let more = false; // it sends something that is not known
        let leads = true; // no option of it can lead somewhere else
        const reads = args.map((w, n) => sentFile(args[n - 1]?.text ?? '', w));
        args.forEach((w, n) => {
          const before = args[n - 1]?.text ?? '';
          const it = reads[n];
          const free = !n || !before.startsWith('-') || BEFORE_URL.test(before) || !!reads[n - 1]; // no value of an option
          if (it) {
            const files = it.text === '-' ? this.stdin : this.paths(it, cwd);
            const there = (files ?? []).filter((p) => disk.kind(p) === 'file' || disk.kind(p) === undefined);
            if (!there.length) more = true;
            sent.push(...there);
            return;
          }
          if (reads[n + 1] && /^(?:-[sSLfkivgdTF]+|--[a-z-]+)$/.test(w.text ?? '')) return;
          if (/^(?:-[a-zA-Z]*[TF]|--(?:form|upload-file|post-file|body-file))$/.test(before) || (/^(?:-[a-zA-Z]*d|--data(?:-ascii|-binary|-urlencode)?|--json)$/.test(before) && /^[\w.-]*@/.test(w.known || '@'))) more = true;
          if (isOption(w) && ![BEFORE_URL, file, SAME_HOST].some((x) => x.test(w.text ?? ''))) leads = false;
          const bare = name === 'curl' && free ? BARE_HOST.exec(w.text ?? '')?.[1] : null;
          if (bare) return void urls.push(`http://${bare}`);
          if (n && file.test(before) && w.text !== '-') return this.paths(w, cwd).forEach((p) => this.replaces(p));
          if (/^(?:https?|ftp):\/\//i.test(w.known) && free) {
            if (w.text === null) this.untold(); // it can carry anything
            return void urls.push(w.text ?? hostKnown(w.known));
          }
          // What it sends, or anything else that is not read here.
          if (!BEFORE_URL.test(w.text ?? '') && !file.test(w.text ?? '') && !/^(?:-m|--max-time)$/.test(w.text ?? '') && !/^(?:-m|--max-time)$/.test(before)) this.untold();
        });
        const hosts = urls.flatMap((url) => hostOf(url) ?? []);
        if (!leads && hosts.length) this.add('network');
        else urls.forEach((url) => this.visits(url));
        if (sent.length || more) this.untold();
        if (!urls.length || !urls.every(isLocalUrl)) this.sends(sent, more, leads && urls.length === 1 ? hosts : []);
        return false;
      }
      case 'ssh': {
        const n = args.findIndex((w, k) => !isOption(w) && !/^-[a-zA-Z0-9]*[BbcDEeFIiJLlmopRSWw]$/.test(args[k - 1]?.text ?? ''));
        const host = args[n]?.text?.replace(/^ssh:\/\//, '').replace(/^.*@/, '').replace(/[:/].*$/, '');
        if (host && !isHere(host) && !short('[GVQO]')) {
          this.add('network', host);
          this.sends(this.stdin ?? [], false, [host]);
        }
        break; // what it does there
      }
      case 'scp':
      case 'sftp':
      case 'rsync':
        for (const w of plain) {
          const host = /^(?:[\w.-]+@)?([\w.-]+):(?!\/\/)/.exec(w.known)?.[1];
          if (host && !isHere(host)) this.add('network', host);
        }
        if (name !== 'sftp') {
          const to = /^(?:[\w.-]+@)?([\w.-]+):(?!\/\/)/.exec(plain.at(-1)?.text ?? '')?.[1];
          const value = name === 'scp' ? /^-[a-zA-Z0-9]*[iPoFlcSJDX]$/ : /^-[a-zA-Z]*[efTBM]$|^--[a-z-]+$/;
          const from = plain.slice(0, -1).filter((w) => !value.test(args[args.indexOf(w) - 1]?.text ?? '') && !/^[^/]*:/.test(w.known));
          if (to && !isHere(to)) this.sends(from.flatMap((w) => this.paths(w, cwd)).filter((p) => disk.kind(p) !== null), name === 'rsync' && from.length < plain.length - 1, [to]);
        }
        break;
      case 'gh':
        if (['pr', 'issue', 'api', 'run', 'release', 'workflow', 'search'].includes(args[0]?.text ?? '') && args.length > 1 && !has('--help', '-h')) this.add('network');
        break;
      case 'claude':
        if (!((args[0]?.text === 'mcp' && ['add', 'add-json', 'remove'].includes(args[1]?.text ?? '')) || (args[0]?.text === 'config' && ['set', 'add', 'remove'].includes(args[1]?.text ?? '')))) break;
        if (!has('--help', '-h')) this.add('settings', 'Claude Code');
        return false;
      case 'find':
        if (args.some((w) => w.text === null || /^-(?:exec|ok|delete|fprint|fls)/.test(w.text))) break;
        return false;
      case 'sort':
        if (args.some((w) => /^-(?:[a-zA-Z]*o|-o|-co)/.test(w.text ?? ''))) break;
        return false;
      case 'uniq':
        if (plain.length > 1) break;
        return false;
    }
    this.untold();
    return false;
  }

  // Without what only stands around a command: sudo, env, timeout and the like. Null: it cannot tell what runs.
  private unwrapped(all: Word[]): Word[] | null {
    let words = all;
    for (;;) {
      const name = words[0]?.text?.replace(/^\/(?:usr\/)?bin\//, '');
      if (name === 'command' || name === 'builtin' || name === 'exec' || name === 'nohup' || name === 'env' || name === 'nice') {
        words = words.slice(1);
        for (; name === 'env' && words[0]?.known.includes('='); words = words.slice(1)) {
          this.untold();
          this.setsName(words[0].known);
        }
        if (words[0] && isOption(words[0])) return null;
      } else if (name === 'timeout' || name === 'gtimeout') {
        if (!/^\d/.test(words[1]?.text ?? '')) return null;
        words = words.slice(2);
      } else if (name === 'sudo' || name === 'doas') {
        let n = 1;
        let user = 'root';
        for (; words[n] && (isOption(words[n]!) || words[n]!.known.includes('=')); n++) {
          const option = words[n]!.text ?? '';
          if (option.includes('=') && !isOption(words[n]!)) {
            this.untold();
            this.setsName(option);
          }
          if (option === '--') {
            n++;
            break;
          }
          if (option === '-u' || option === '--user') user = words[++n]?.text ?? '';
          else if (/^--user=/.test(option)) user = option.slice(7);
          else if (!/^(?:-[AEHnSbsi]+|--(?:preserve-env(?:=.*)?|set-home|non-interactive|stdin|background|shell|login|askpass)|\w+=.*)$/s.test(option)) return null; // it only asks, or changes more
        }
        const shell = words.slice(1, n).some((w) => /^-\w*[si]|^--(?:shell|login)$/.test(w.text ?? ''));
        if (user === 'root' && (words[n] || shell)) this.add('admin');
        else this.untold();
        if (shell) return null;
        words = words.slice(n);
      } else return words;
    }
  }

  private git(all: Word[], cwd: string | null): void {
    let dir = cwd;
    let n = 0;
    let set = false;
    for (; all[n] && isOption(all[n]!); n++) {
      const option = all[n]!.text;
      if (option === '-C') dir = this.paths(all[++n], dir)[0] ?? null;
      else if (option === '-c') {
        n++;
        set = true;
      } else if (option === null || !/^(?:-p|-P|--no-pager|--paginate|--no-optional-locks|--literal-pathspecs)$/.test(option)) return this.untold();
    }
    const sub = all[n]?.text;
    const args = all.slice(n + 1);
    const { has, short } = options(args);
    if (!sub) return this.untold();
    if (args[0]?.text === '--help') return;
    if (set || this.elsewhere) this.untold();
    const { disk, own, home } = this.ground;
    const place = dir && disk.real(dir);
    // The settings of a repository name programs that git runs, also when it only looks.
    const root = place && disk.root(place);
    if (!root || !(root === this.ground.main?.path || own.some((x) => disk.root(x) === root))) this.untold();
    if (place && dir !== cwd && !own.some((x) => inside(place, x))) {
      if (this.inMain(place)) this.add('main-run');
      else if (GIT_WRITES.has(sub)) this.touches(place, 'write');
    }
    if (!GIT_LOOKS.has(sub) && !GIT_KEEPS.has(sub)) this.commits = true;
    const plain = args.filter((w, k) => !isOption(w) && !['-o', '--push-option', '--receive-pack', '--upload-pack', '--depth', '-b', '-B', '--branch', '--repo', '-j', '--jobs', '--reference', '--origin', '-m', '--message', '-F'].includes(args[k - 1]?.text ?? ''));
    if (GIT_LOOKS.has(sub)) {
      if (args.some((w) => /^--(?:ou|op|ext|textc|filt)|^-O/.test(w.known))) this.untold();
      return;
    }
    switch (sub) {
      case 'add':
      case 'commit':
        return;
      case 'push': {
        const first = plain[0];
        if (args.some((w) => w.text === null)) this.untold();
        if (first?.text === null && !first.raw.startsWith('"')) return; // that may be an option
        // Another option can name another place, or a program for the other side.
        const read = args.every((w) => !isOption(w) || PUSH_OPTION.test(w.text ?? ''));
        if (read && args.some((w) => /^(?:--dry-run|-[a-z]*n[a-z]*)$/.test(w.text ?? ''))) return;
        this.readdressed ||= set;
        const refs = plain.slice(1).map((w) => w.known);
        const force = args.some((w) => /^(?:-[a-z]*f[a-z]*$|--force(?!-if-includes)|--mirror$)/.test(w.known)) || refs.some((r) => r.startsWith('+'));
        const deletes = args.some((w) => /^(?:-[a-z]*d[a-z]*|--delete|--mirror|--prune)$/.test(w.text ?? '')) || refs.some((r) => /^\+?:./.test(r));
        const remote = read ? this.remote(first, dir, true) : null;
        const where = remote?.urls.map((u) => remotePlace(u, home)) ?? [];
        this.pushes.push({ name: remote?.name || null, where: where.filter(Boolean).join(' and '), force, deletes });
        return where.length && where.every(Boolean) ? undefined : this.untold();
      }
      case 'pull':
        this.untold(); // what it merges
      // falls through
      case 'fetch':
      case 'ls-remote': {
        if (this.readdressed || args.some((w) => isOption(w) && !FETCH_OPTION.test(w.text ?? ''))) {
          this.add('network');
          return this.untold();
        }
        const remote = this.remote(plain[0], dir, false);
        return remote?.urls.length ? remote.urls.forEach((u) => this.visits(u)) : this.untold();
      }
      case 'clone':
        if (!plain[1] || args.some((w) => isOption(w) && !CLONE_OPTION.test(w.text ?? ''))) this.untold();
        this.visits(plain[0]?.text ?? '');
        return this.paths(plain[1], dir).forEach((p) => this.write(p));
      case 'worktree':
        if (plain[0]?.text === 'add') return this.paths(plain[1], dir).forEach((p) => this.write(p));
        return plain[0]?.text === 'list' ? undefined : this.untold();
      case 'clean':
        if (args.some((w) => isOption(w) && !/^-[dfxXqn]+$/.test(w.text ?? ''))) this.untold();
        else if (short('n')) return;
        return short('f') || has('--force') ? this.add('unknown') : this.untold();
      case 'config':
        return this.gitConfig(args, dir);
      case 'remote': {
        const verb = plain[0]?.text;
        if (plain.length === 0 || verb === 'get-url' || (verb === 'show' && !plain[1])) return;
        if (!['add', 'set-url', 'rename', 'remove', 'rm', 'set-head', 'set-branches'].includes(verb ?? '')) return this.untold();
        this.readdressed = true;
        return this.add('settings', `git in this repository: remote ${plain[1]?.text ?? ''}`.trimEnd());
      }
      case 'reset':
        if (has('--hard')) this.discards(dir, null, true);
        if (!has('--hard') || plain.length) this.untold(); // it moves the branch, or takes files from the index
        return;
      case 'checkout': {
        this.switched = true;
        const at = args.findIndex((w) => w.raw === '--');
        if (at >= 0 || plain.some((w) => w.text === '.')) {
          const from = (at >= 0 ? args.slice(0, at) : plain.slice(0, plain.findIndex((w) => w.text === '.'))).some((w) => !isOption(w));
          return this.discards(dir, (at >= 0 ? args.slice(at + 1) : plain.filter((w) => w.text === '.')).flatMap((w) => this.paths(w, dir)), from);
        }
        if (short('f') || has('--force')) this.discards(dir, null, true);
        return has('-b') && !has('-f', '--force') ? undefined : this.untold(); // a branch or a file: only git knows
      }
      case 'switch':
        this.switched = true;
        if (args.some((w) => w.known.startsWith('--') && !/^--(?:force|discard-changes|create|detach|track|quiet)$/.test(w.text ?? ''))) this.untold();
        if (short('f') || has('--force', '--discard-changes')) return this.discards(dir, null, true);
        return short('C') ? this.untold() : undefined;
      case 'restore':
        if (args.some((w) => isOption(w) && !/^(?:--staged|--worktree|--quiet|--source(?:=.*)?|-[SWqs]+)$/.test(w.text ?? ''))) this.untold();
        else if ((has('--staged') || short('S')) && !(has('--worktree') || short('W'))) return;
        return this.discards(dir, plain.filter((w, k) => !['-s', '--source'].includes(args[args.indexOf(plain[k]!) - 1]?.text ?? '')).flatMap((w) => this.paths(w, dir)), args.some((w) => /^(?:-s|--source|--staged|-S)/.test(w.known)));
      case 'branch':
      case 'tag':
        return !plain.length && args.every((w) => /^(?:-[avrl]+|--(?:list|all|remotes|show-current|verbose|merged|no-merged|sort=.*|format=.*))$/.test(w.text ?? '')) ? undefined : this.untold();
      case 'stash':
        return ['list', 'show'].includes(plain[0]?.text ?? '') ? undefined : this.untold();
    }
    this.untold();
  }

  // paths null: all files of the checkout.
  private discards(dir: string | null, paths: string[] | null, head: boolean): void {
    if (paths && !paths.length) return;
    const { disk } = this.ground;
    const files = dir && !this.before && !this.elsewhere ? disk.changed(dir, paths ?? [], head) : null; // a command before it may have changed more
    if (!files) this.add('discard');
    else for (const file of files) this.add('discard', this.nameOf(this.itself(file) ?? file));
  }

  private remote(word: Word | undefined, dir: string | null, push: boolean): { name: string; urls: string[] } | null {
    if (word && !word.text) return null;
    if (!word && this.switched) return null;
    const { disk, home } = this.ground;
    const name = word?.text ?? null;
    if (name?.startsWith('.') && dir) return { name: '', urls: [shown(path.resolve(dir, name), home)] };
    return (dir && disk.remote(dir, name, push)) || (name && !/[:/]/.test(name) ? { name, urls: [] } : null);
  }

  private gitConfig(args: Word[], dir: string | null): void {
    if (args.some((w) => w.text === null)) this.untold();
    const option = (w: Word | undefined) => w?.text ?? '';
    const file = args.findIndex((w) => /^(?:-f|--file)$/.test(option(w)));
    const rest = args.filter((w, n) => !isOption(w) && !/^(?:-f|--file|--type|--default|--blob|--comment|--value|--url)$/.test(option(args[n - 1])));
    const said = args.filter((w) => isOption(w)).map(option);
    if (said.some((o) => /^(?:--get|--list|-l$|--show-|--blob|--name-only)/.test(o)) || ['get', 'list'].includes(option(rest[0]))) return;
    const verb = ['set', 'unset', 'edit', 'rename-section', 'remove-section'].includes(option(rest[0]));
    if (!verb && rest.length < 2 && !said.some((o) => /^(?:--unset|--add|--replace-all|--rename-section|--remove-section|--edit|-e$)/.test(o))) return;
    const key = option(rest[verb ? 1 : 0]);
    if (!/^(?:user|commit|color|core\.(?!ssh|git)|init|merge|diff|alias|fetch|pull)\b/i.test(key)) this.readdressed = true;
    if (file >= 0) return this.paths(args[file + 1], dir).forEach((p) => this.write(p));
    if (said.some((o) => o.startsWith('--file='))) return this.untold();
    const whose = said.includes('--global') ? 'git' : said.includes('--system') ? 'git for every user of this Mac' : 'git in this repository';
    this.add('settings', key ? `${whose}: ${key}` : whose);
  }
}

// These do nothing to the folder they stand in.
const STAYS = new Set(['cd', 'echo', 'printf', 'true', 'false', ':', 'exit', 'test', '[', 'sleep']);
// These only read, whatever their options say.
const LOOKS = new Set(['basename', 'cat', 'cmp', 'cut', 'df', 'diff', 'dirname', 'du', 'grep', 'head', 'id', 'jq', 'ls', 'nl', 'ps', 'pwd', 'realpath', 'stat', 'tail', 'tr', 'type', 'uname', 'wc', 'which', 'whoami']);
const GIT_LOOKS = new Set(['blame', 'cat-file', 'describe', 'diff', 'for-each-ref', 'grep', 'log', 'ls-files', 'ls-tree', 'merge-base', 'rev-list', 'rev-parse', 'shortlog', 'show', 'status']);
const GIT_KEEPS = new Set(['push', 'fetch', 'ls-remote', 'clone', 'config', 'remote', 'worktree']); // the files here, and what is committed
const GIT_WRITES = new Set(['add', 'am', 'apply', 'checkout', 'cherry-pick', 'clean', 'commit', 'merge', 'mv', 'pull', 'rebase', 'reset', 'restore', 'revert', 'rm', 'switch']);
const BEFORE_URL = /^(?:-[sSLfkIvgi#0-9O]+|--(?:silent|show-error|location|fail|insecure|head|verbose|include|compressed|url|quiet|remote-name|no-verbose)|-[qncv]+(?:O-)?)$/;

const PUSH_OPTION = /^(?:-[fuqvnd]+|-o|--push-option(?:=.*)?|--set-upstream|--force|--force-with-lease(?:=.*)?|--force-if-includes|--tags|--follow-tags|--all|--branches|--mirror|--delete|--prune|--atomic|--quiet|--verbose|--progress|--porcelain|--no-verify|--dry-run)$/;
const FETCH_OPTION = /^(?:-[pPqvtf]+|--prune|--prune-tags|--tags|--no-tags|--force|--quiet|--verbose|--progress|--depth(?:=\d+)?|--unshallow|--rebase|--ff-only|--no-rebase|--heads|--refs|--symref|--exit-code)$/;
const CLONE_OPTION = /^(?:-[qvb]|--quiet|--verbose|--progress|--depth(?:=\d+)?|--branch(?:=.*)?|--single-branch|--no-tags|--bare)$/;
// "1,20p", "/a/d", or one s/// that only replaces.
const SED = /^(?:(?:\d+|\$)?(?:,(?:\d+|\$))?[pdq]|\/(?:[^\/\\\n]|\\[^\n])+\/[pdq]|s([/|#,:@!%_])(?:(?!\1)[^\\\n]|\\[^\n])*\1(?:(?!\1)[^\\\n]|\\[^\n])*\1[gpIi\d]*)$/;

const isOption = (w: Word): boolean => (w.text ?? (w.known || w.raw)).startsWith('-');

// Whether a name that a line sets is one for its own use: the line names it again, and no program is known to look at it.
const own = (name: string, line: string): boolean =>
  !/^(?:PATH|path|fpath|HOME|SHELL|ENV|TMPDIR|PS4|ZDOTDIR|\w*(?:PAGER|EDITOR|VISUAL)|(?:GIT|LD|DYLD|SSH|XDG|BASH|ZSH|LC|LESS|GREP|RSYNC|CURL)_\w*)$/.test(name) && new RegExp(`\\$\\{?${name}\\b`).test(line);

// The file whose content curl or wget sends, as this word after that option names it.
function sentFile(option: string, w: Word): Word | null {
  const at = /^(?:-[a-zA-Z]*d|--data(?:-ascii|-binary|-urlencode)?|--json)$/.test(option)
    ? /^[\w.-]*@(.+)$/s.exec(w.known)
    : /^(?:-[a-zA-Z]*F|--form)$/.test(option)
      ? /^[^=;,]+=[@<]([^;,"\\]+)(?:;type=[\w/.+-]+)?$/.exec(w.known)
      : /^(?:-[a-zA-Z]*T|--upload-file|--(?:post|body)-file)$/.test(option)
        ? /^([^{}[\]]+)$/.exec(w.known) // curl reads those as a pattern
        : /^(?:-[a-zA-Z]*d@|--(?:post|body)-file=)(.+)$/s.exec(w.known);
  return at && w.text !== null && !w.glob ? { ...w, text: at[1]!, known: at[1]!, raw: at[1]! } : null;
}
// Options of curl that change neither where it goes nor name a file that it sends.
const SAME_HOST = /^(?:-[sSLfkIvgi]*[HXAuewmdTF]|--(?:header|request|user-agent|user|referer|write-out|max-time|connect-timeout|retry|data(?:-\w+)?|json|form|upload-file|post-file|body-file))$/;
const BARE_HOST = /^((?:[\w-]+\.)+[a-z]{2,}|\d+(?:\.\d+){3})(?::\d+)?(?:[/?#]|$)/i;

const options = (args: Word[]) => ({
  has: (...list: string[]) => args.some((w) => list.includes(w.text ?? '')),
  short: (letter: string) => args.some((w) => new RegExp(`^-[A-Za-z]*${letter}`).test(w.text ?? '')),
});

const afterOptions = (args: Word[]): Word[] => {
  const end = args.findIndex((w) => w.text === '--');
  return end < 0 ? args.filter((w) => !isOption(w)) : [...args.slice(0, end).filter((w) => !isOption(w)), ...args.slice(end + 1)];
};

// Whether a name fits a pattern of * and ?. Goes back to the last * only, so a long pattern takes no longer.
export function fits(pattern: string, name: string): boolean {
  let [p, n, star, from] = [0, 0, -1, 0];
  while (n < name.length) {
    if (pattern[p] === '*') [star, from] = [p++, n];
    else if (pattern[p] === '?' || (p < pattern.length && pattern[p] === name[n])) [p, n] = [p + 1, n + 1];
    else if (star >= 0) [p, n] = [star + 1, ++from];
    else return false;
  }
  while (pattern[p] === '*') p++;
  return p === pattern.length;
}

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
    if (/^\.(?:zshrc|zshenv|zprofile|zlogin|zlogout|bashrc|bash_profile|bash_login|bash_logout|profile)$|^\.config\/fish\/./i.test(inHome)) return 'your shell';
    if (/^\.gitconfig$|^\.config\/git\/./i.test(inHome)) return 'git';
    if (/^\.claude[^/]*\.json$|^\.claude[^/]*\/\.claude\.json$/i.test(inHome)) return 'Claude Code';
    if (/^\.gemini[^/]*\/(?:.*\/)?settings\.json$/i.test(inHome)) return 'Antigravity';
  }
  if (/^(?:\/private)?\/etc\/(?:zshrc|zshenv|zprofile|bashrc|profile|shells|paths(?:\.d\/.+)?)$/i.test(p)) return 'the shell for every user of this Mac';
  if (/\/\.git\/(?:config|hooks\/[^/]+|info\/[^/]+)$/i.test(p)) return 'git in that repository';
  if (/\/\.mcp\.json$/i.test(p) || /\/\.claude[^/]*\/settings(?:\.local)?\.json$/i.test(p)) return 'Claude Code';
  return null;
}

const isHere = (host: string): boolean => /^(?:localhost|.*\.localhost|127(?:\.\d+){3}|0\.0\.0\.0|\[?::1\]?)$/i.test(host);

// Programs do not agree on where an address with other signs in its host leads.
const PLAIN_HOST = /^[a-z]+:\/\/(?:[\w.:-]*@)?[\w.:\-[\]]+(?:[/?#][^\s\\\p{Cc}]*)?$/iu;

// A path, or an address on this Mac.
const isLocalUrl = (url: string): boolean => {
  if (/^(?:\/|\.{0,2}\/|~\/|file:)/.test(url)) return true;
  if (!PLAIN_HOST.test(url)) return false;
  try {
    return isHere(new URL(url).hostname);
  } catch {
    return false;
  }
};

// The computer that an address leads to; null: this one, or not certain.
function hostOf(url: string): string | null {
  const far = /^(?:https?|ftp|ssh|git|wss?):\/\//i.test(url);
  if (/^\w+::/.test(url)) return null; // a program of git's leads there
  if (!far) {
    const host = /^(?:[\w.-]+@)?([\w.-]+):(?!\/\/)/.exec(url)?.[1]; // git@github.com:x/y.git
    return host && !isHere(host) ? host : null;
  }
  if (!PLAIN_HOST.test(url)) return null;
  try {
    const { hostname } = new URL(url);
    return hostname && !isHere(hostname) ? hostname : null;
  } catch {
    return null;
  }
}

// Of an address that ends in what only the shell knows: as far as its host, when that is whole.
const hostKnown = (known: string): string => /^[a-z]+:\/\/[^/?#]+(?=[/?#])/i.exec(known)?.[0] ?? '';

// "github.com/x/y". An address can hold a password: only its host and path show.
function remotePlace(url: string, home: string): string {
  const host = hostOf(url);
  if (host) {
    const at = /^[a-z]+:\/\//i.test(url) ? new URL(url).pathname : url.slice(url.indexOf(':') + 1);
    return `${host}/${at.replace(/^\/+/, '').replace(/\.git\/?$/, '')}`;
  }
  return path.isAbsolute(url) ? shown(url, home) : /^~\//.test(url) ? url : '';
}
