// A sealed room for the engine: in it the time, the ids, the programs and the files' times come from the run, so that the
// same build does the same twice, however busy the Mac is. Import it before the engine. It stands in for
// - the clock and the timers: they move only by pass(), and only once all that is ready has run;
// - random ids and tokens: numbers from the seed, in the order they are asked for;
// - other programs: git runs for real, but one at a time, when its made-up time is over, and with that time in its commits;
//   ps, pgrep and lsof answer from the room's own list of processes; a shell knows a few words (Shell); nothing else can start.
//   No signal leaves the room;
// - files read or watched in the background: done at once. A file's times are the room's, and so are its numbers.
import childProcess from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

const RealDate = Date;
const realImmediate = setImmediate;
const realNow = RealDate.now();
const real = { ...fs };
const { spawnSync } = childProcess;
const realHash = crypto.createHash;
// On a Mac /usr/bin/git only looks for this one, each time.
const GIT = ['/Library/Developer/CommandLineTools/usr/bin/git', '/Applications/Xcode.app/Contents/Developer/usr/bin/git'].find((f) => fs.existsSync(f)) ?? 'git';

/* ---------- luck ---------- */

// Numbers from the seed and what they are for, so that two builds draw the same ones also where one does more in between.
export function luckOf(...what) {
  let h = 0x811c9dc5;
  for (const c of what.join('|')) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  const next = () => {
    h = (h + 0x6d2b79f5) >>> 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  return Object.assign(next, {
    ms: (max) => Math.floor(next() * max),
    pick: (list) => list[Math.floor(next() * list.length)],
    chance: (p) => next() < p,
  });
}

/* ---------- time ---------- */

const START = RealDate.parse('2026-12-01T08:00:00Z'); // before the real time: see stamped()
let now = START;
let timers = []; // sorted by time, then by when they were set
let count = 0;

class Timer {
  constructor(fn, ms, args, every) {
    Object.assign(this, { fn, args, ms: Math.max(1, Math.min(Number(ms) || 0, 2 ** 31 - 1)), every, no: 0, at: 0 });
    this.refresh();
  }
  refresh() {
    this.close();
    this.no = ++count;
    this.at = now + this.ms;
    let i = timers.length;
    while (i && timers[i - 1].at > this.at) i--;
    timers.splice(i, 0, this);
    return this;
  }
  close() {
    const i = timers.indexOf(this);
    if (i >= 0) timers.splice(i, 1);
    return this;
  }
  ref() {
    return this;
  }
  unref() {
    return this;
  }
  hasRef() {
    return true;
  }
  [Symbol.toPrimitive]() {
    return this.no;
  }
}
const stop = (t) => void (t instanceof Timer ? t.close() : timers.find((x) => x.no === t)?.close());

export const clock = {
  now: () => now,
  iso: (at = now) => new RealDate(at).toISOString(),
  // Nothing that waits for a time comes any more: the engine died.
  stopAll: () => void (timers = []),
  // The Mac sleeps: the clock goes on, and what was due meanwhile comes late.
  sleeps: (ms) => void (now += ms),
};

// All that is ready runs before this.
export async function settle() {
  do await new Promise((r) => realImmediate(r));
  while (process.getActiveResourcesInfo().some((r) => /^(Immediate|FSReq|GetAddrInfo|ProcessWrap)/.test(r)));
}

function next() {
  const t = timers.shift();
  now = Math.max(now, t.at);
  if (t.every) t.refresh();
  t.fn(...t.args);
}

export async function pass(ms) {
  await settle();
  for (const until = now + ms; ; await settle()) {
    if (!timers.length || timers[0].at > until) return void (now = until);
    const { at } = timers[0];
    while (timers[0]?.at === at) next(); // what is due at the same time is one step
  }
}

export async function outcome(what) {
  let over = false;
  what.catch(() => {}).then(() => (over = true));
  await settle();
  for (const until = now + 24 * 60 * 60_000; !over; await settle()) {
    if (!timers.length || now > until) throw new Error('it never ends');
    next();
  }
}

export const sleep = (ms) => new Promise((r) => new Timer(r, ms, [], false));

/* ---------- files ---------- */

const seen = new Map(); // a time of a file that was written in the room -> when the room first saw it
const last = new Map(); // inode -> the last of these
const numbers = new Map(); // inode -> its number here
function stamped(st) {
  if (typeof st?.mtimeMs === 'bigint') return bigStamped(st);
  if (!st || typeof st.mtimeMs !== 'number') return st;
  const time = (ms) => {
    if (ms < realNow - 1000) return ms;
    const key = `${st.ino} ${ms}`;
    if (!seen.has(key)) {
      const before = last.get(st.ino) ?? 0;
      last.set(st.ino, before < now ? now : before + 0.001); // two writes at one moment differ
      seen.set(key, last.get(st.ino));
    }
    return seen.get(key);
  };
  const [mtimeMs, ctimeMs, birthtimeMs] = [time(st.mtimeMs), time(Math.max(st.mtimeMs, st.ctimeMs)), time(st.birthtimeMs)];
  if (!numbers.has(st.ino)) numbers.set(st.ino, 1000 + numbers.size);
  Object.assign(st, { mtimeMs, ctimeMs, birthtimeMs, atimeMs: mtimeMs, ino: numbers.get(st.ino), dev: 1 });
  for (const k of ['mtime', 'ctime', 'birthtime', 'atime']) Object.defineProperty(st, k, { value: new RealDate(st[`${k}Ms`]), configurable: true });
  return st;
}
// Which folder it is (trust.ts), in numbers of their own: those of the files hang on which file is asked about first.
const folders = new Map();
function bigStamped(st) {
  if (!folders.has(st.ino)) folders.set(st.ino, BigInt(folders.size + 1));
  return Object.assign(st, { ino: folders.get(st.ino), birthtimeNs: 0n });
}
const watchers = new Map(); // file -> who watches it
export const files = {
  // What a CLI outside the engine writes: with the room's time, and whoever watches the file hears of it.
  append(file, text) {
    real.mkdirSync(path.dirname(file), { recursive: true });
    real.appendFileSync(file, text);
    this.touched(file);
  },
  write(file, text) {
    real.mkdirSync(path.dirname(file), { recursive: true });
    real.writeFileSync(file, text);
    this.touched(file);
  },
  touched(file) {
    real.utimesSync(file, now / 1000, now / 1000);
    for (const w of watchers.get(file) ?? []) w.emit('change', 'change', path.basename(file));
  },
};
const byName = (list) => list.sort((a, b) => ((a.name ?? a) < (b.name ?? b) ? -1 : 1));
const opened = new Map(); // fd -> file, for a program that writes into it

function roomFiles() {
  for (const k of ['statSync', 'lstatSync', 'fstatSync']) fs[k] = (...a) => stamped(real[k](...a));
  fs.readdirSync = (...a) => byName(real.readdirSync(...a));
  fs.openSync = (file, ...a) => {
    const fd = real.openSync(file, ...a);
    opened.set(fd, String(file));
    return fd;
  };
  fs.mkdtempSync = (prefix) => {
    const dir = `${prefix}${crypto.randomBytes(3).toString('hex')}`;
    real.mkdirSync(dir, { mode: 0o700 });
    return dir;
  };
  fs.createReadStream = (file) => {
    const s = new PassThrough();
    try {
      s.end(real.readFileSync(file));
    } catch (err) {
      s.destroy(err);
    }
    return s;
  };
  fs.watch = (file, ...a) => {
    if (!real.existsSync(file)) throw Object.assign(new Error(`ENOENT: no such file, watch '${file}'`), { code: 'ENOENT' });
    const w = new EventEmitter();
    const all = watchers.get(file) ?? new Set();
    watchers.set(file, all.add(w));
    w.close = () => void all.delete(w);
    w.ref = w.unref = () => w;
    if (typeof a.at(-1) === 'function') w.on('change', a.at(-1));
    return w;
  };
  for (const k of ['rm', 'mkdir', 'readFile', 'writeFile', 'stat', 'unlink']) {
    fs[k] = (...a) => {
      const done = a.pop();
      let out;
      try {
        out = [null, fs[`${k}Sync`](...a)];
      } catch (err) {
        out = [err];
      }
      queueMicrotask(() => done(...out));
    };
  }
  const { promises } = fs;
  for (const k of Object.keys(promises)) if (typeof fs[`${k}Sync`] === 'function') promises[k] = async (...a) => fs[`${k}Sync`](...a);
  promises.open = async (file, flags) => {
    const fd = real.openSync(file, flags);
    return {
      fd,
      stat: async () => fs.fstatSync(fd),
      read: async (buffer, offset, length, position) => ({ buffer, bytesRead: real.readSync(fd, buffer, offset, length, position) }),
      readFile: async (o) => real.readFileSync(fd, o),
      close: async () => real.closeSync(fd),
    };
  };
}

/* ---------- other programs ---------- */

const pad = (n) => String(n).padStart(2, '0');
// As `LC_ALL=C TZ=UTC ps -o lstart` prints it.
const lstart = (at) => {
  const d = new RealDate(at);
  const [day, month] = [d.toUTCString().slice(0, 3), d.toUTCString().slice(8, 11)];
  return `${day} ${month} ${String(d.getUTCDate()).padStart(2)} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} ${d.getUTCFullYear()}`;
};
let nextPid = 4000;
export const processes = {
  all: new Map(),
  tell: () => {}, // hears each signal and each program that starts
  // onSignal: true when the signal ends it.
  add({ command, ppid = 1, tty = null, group = null, onSignal = () => true }) {
    const pid = (nextPid += 7);
    this.all.set(pid, { pid, ppid, pgid: group ?? pid, tty, startedAt: lstart(now), command, onSignal });
    return pid;
  },
  drop(pid) {
    this.all.delete(pid);
  },
  kill(target, signal = 'SIGTERM') {
    const hit = [...this.all.values()].filter((p) => (target < 0 ? p.pgid === -target : p.pid === target));
    if (!hit.length) throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
    if (signal === 0) return true;
    this.tell(`signal ${signal} to ${target < 0 ? `the group of ${-target}` : target} (${hit.map((p) => p.command).join(', ')})`);
    for (const p of hit) if (p.onSignal(signal)) this.drop(p.pid);
    return true;
  },
};

// The process of the engine itself: a new one each time the app starts.
export function engineStarts() {
  const pid = processes.add({ command: 'orchestrator engine' });
  Object.defineProperty(process, 'pid', { value: pid, configurable: true });
  return pid;
}

const LIST = {
  'pid=,ppid=,pgid=': (p) => `${p.pid} ${p.ppid} ${p.pgid}`,
  'pid=,lstart=': (p) => `${p.pid} ${p.startedAt}`,
  'pid=,ppid=,tty=,lstart=,command=': (p) => `${p.pid} ${p.ppid} ${p.tty ?? '??'} ${p.startedAt} ${p.command}`,
};
function ps(args) {
  const only = args.includes('-p') ? args[args.indexOf('-p') + 1].split(',').map(Number) : null;
  const line = LIST[args[args.indexOf('-o') + 1]];
  if (!line) throw new Error(`The room does not know ps ${args.join(' ')}`);
  return [...processes.all.values()].filter((p) => !only || only.includes(p.pid)).map((p) => `${line(p)}\n`).join('');
}

function pgrep(args) {
  const [names, whole] = [args.at(-1), args.includes('-x')];
  const fits = new RegExp(whole ? `^(?:${names})$` : names, args.includes('-i') ? 'i' : '');
  const nameOf = (p) => path.basename(p.command.split(' ')[0]);
  return [...processes.all.values()].filter((p) => fits.test(nameOf(p))).map((p) => `${p.pid}${args.includes('-l') ? ` ${nameOf(p)}` : ''}\n`).join('');
}

// Which files a process holds open (its `files` and `cwd`), asked by process or by file.
function lsof(args) {
  const only = args.includes('-p') ? args.at(-1).split(',').map(Number) : null;
  const asked = only ? null : args.slice(args.indexOf('--') + 1);
  return [...processes.all.values()].flatMap((p) => {
    const held = (p.files ?? []).filter((f) => !asked || asked.includes(f) || args.includes('+d'));
    if (only ? !only.includes(p.pid) : !held.length) return [];
    return [`p${p.pid}\0\n`, ...(only ? [`fcwd\0n${p.cwd ?? '/'}\0\n`] : []), ...held.map((f) => `f9\0n${f}\0\n`)];
  }).join('');
}

// How long git takes here. What talks to a remote is slow enough that something else can happen meanwhile.
const SLOW = { fetch: 1_500, push: 4_000, 'ls-remote': 1_000, worktree: 600, merge: 800, commit: 200 };
const gitCommand = (args) => args.find((a, i) => !a.startsWith('-') && !['-c', '-C'].includes(args[i - 1]));

class Child extends EventEmitter {
  exitCode = null;
  signalCode = null;
  spawnargs = [];
  constructor(command, args, options, run) {
    super();
    const [i, o, e] = Array.isArray(options.stdio) ? options.stdio : Array(3).fill(options.stdio ?? 'pipe');
    this.stdin = i === 'pipe' ? new PassThrough() : null;
    this.input = [];
    this.stdin?.on('data', (d) => this.input.push(d));
    this.stdout = o === 'pipe' ? new PassThrough() : null;
    this.stderr = e === 'pipe' ? new PassThrough() : null;
    this.into = { out: typeof o === 'number' ? opened.get(o) : null, err: typeof e === 'number' ? opened.get(e) : null };
    const cwd = options.cwd ?? process.cwd();
    if (!real.existsSync(cwd)) {
      process.nextTick(() => {
        this.emit('error', Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' }));
        this.emit('close', -2, null);
      });
      return;
    }
    this.pid = processes.add({ command: [command, ...args].join(' '), ppid: process.pid, onSignal: (s) => this.signalled(s) });
    void run(this, cwd, options.env ?? process.env).then(
      (code) => this.over(code, null),
      (err) => this.over(1, null, String(err)),
    );
  }
  say(text, to = 'out') {
    if (!text?.length || this.done) return;
    if (this.into[to]) real.appendFileSync(this.into[to], text);
    else this[to === 'out' ? 'stdout' : 'stderr']?.write(text);
  }
  signalled(signal) {
    if (this.deaf && signal !== 'SIGKILL') return false;
    queueMicrotask(() => this.over(null, signal));
    return true;
  }
  over(code, signal, why) {
    if (this.done) return;
    if (why) this.say(why, 'err');
    this.done = true;
    processes.drop(this.pid);
    Object.assign(this, { exitCode: code, signalCode: signal });
    this.stdout?.end();
    this.stderr?.end();
    this.emit('exit', code, signal);
    realImmediate(() => this.emit('close', code, signal)); // once its output is read
  }
  kill(signal = 'SIGTERM') {
    try {
      return processes.kill(this.pid, signal);
    } catch {
      return false;
    }
  }
  ref() {}
  unref() {}
}

// Git is most of what a day costs. What these say hangs on nothing but the refs and the config of the repository, for a commit
// is named by all that is in it: the same question about the same state is asked once, for both builds (answers).
const READS = new Set(['rev-parse', 'for-each-ref', 'merge-base', 'log', 'rev-list', 'show-ref', 'symbolic-ref', 'cat-file', 'check-ref-format', 'diff-tree', 'merge-tree', 'cherry']);
const LOOKS = new Set(['status', 'ls-files', 'diff', 'check-ignore', 'ls-remote', 'hash-object', 'diff-index']); // on the files too, or on a remote
const reads = (args, name = gitCommand(args)) => READS.has(name) || (name === 'worktree' && args.includes('list')) || (name === 'remote' && !args.includes('add')) || name === 'config' || (name === 'branch' && args.some((a) => /^--(format|list|show-current)/.test(a)));
export const answers = new Map(); // question -> [status, stdout, stderr]
const states = new Map(); // the .git folder -> what is in its config, and in its refs, until git changes something

function gitDirOf(cwd) {
  const at = path.join(cwd, '.git');
  const st = real.statSync(at, { throwIfNoEntry: false });
  if (!st) return path.dirname(cwd) === cwd ? null : gitDirOf(path.dirname(cwd));
  return st.isDirectory() ? at : (/^gitdir: (.*)\/worktrees\/[^/]+$/m.exec(real.readFileSync(at, 'utf8'))?.[1] ?? null);
}
function stateOf(dir) {
  const known = states.get(dir);
  if (known) return known;
  const text = (file) => (real.existsSync(file) ? real.readFileSync(file, 'utf8') : '');
  const below = (folder, only = () => true) => (real.existsSync(folder) ? real.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && only(f.name)).map((f) => path.join(f.parentPath, f.name)).sort().map((f) => `${f} ${text(f)}`) : []);
  const config = text(path.join(dir, 'config'));
  const refs = [config, text(path.join(dir, 'HEAD')), text(path.join(dir, 'packed-refs')), ...below(path.join(dir, 'refs')), ...below(path.join(dir, 'worktrees'), (f) => f === 'HEAD' || f === 'gitdir' || f === 'locked')];
  const folders = below(path.join(dir, 'worktrees'), (f) => f === 'gitdir').map((l) => l.split(' ').at(-1).trim()); // git says which of them are gone
  const state = { config, refs: hash(refs.join('\n')), folders };
  states.set(dir, state);
  return state;
}
const hash = (text) => realHash('sha256').update(text).digest('hex');

function callGit(args, cwd, env, input = '') {
  const name = gitCommand(args);
  const dir = reads(args) ? gitDirOf(cwd) : null;
  const about = dir ? (['remote', 'config'].includes(name) ? stateOf(dir).config : stateOf(dir).refs + (name === 'worktree' ? stateOf(dir).folders.map((f) => real.existsSync(f)) : '')) : reads(args) ? 'no repository' : null;
  const key = about ? hash(JSON.stringify([about, args, cwd, String(input)])) : null;
  const known = answers.get(key);
  if (known) return { status: known[0], stdout: Buffer.from(known[1], 'base64'), stderr: known[2] };
  if (!reads(args) && !LOOKS.has(name)) states.clear();
  const when = `${Math.floor(now / 1000)} +0000`;
  const r = spawnSync(GIT, args, { cwd, input, maxBuffer: 256 * 1024 * 1024, env: { ...env, ...GIT_ENV, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } });
  if (key) answers.set(key, [r.status, r.stdout.toString('base64'), String(r.stderr)]);
  return r;
}
const runGit = (args) => async (child, cwd, env) => {
  await sleep(SLOW[gitCommand(args)] ?? 5);
  if (child.done) return;
  const r = callGit(args, cwd, env, Buffer.concat(child.input));
  child.say(r.stdout);
  child.say(r.stderr, 'err');
  return r.status;
};
const GIT_ENV = {
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_COUNT: '3', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false', GIT_CONFIG_KEY_2: 'core.fsync', GIT_CONFIG_VALUE_2: 'none',
};
// Git for the run itself, as the user or somebody else would call it.
export function git(cwd, ...args) {
  const r = callGit(args, cwd, process.env);
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return String(r.stdout).trim();
}

// echo, warn (to stderr), print <n> (that many lines), sleep <s>, write <file>, deaf (to SIGTERM), leave <s> (something in
// the background) and exit <code>, with ; between them.
const runWords = (command) => async (child, cwd) => {
  for (const words of command.split(';').map((w) => w.trim().split(' '))) {
    if (child.done) return;
    const [word, ...rest] = words;
    if (word === 'echo') child.say(`${rest.join(' ')}\n`);
    else if (word === 'warn') child.say(`${rest.join(' ')}\n`, 'err');
    else if (word === 'print') for (let i = 0; i < Number(rest[0]); i++) child.say(`line ${i} ${'.'.repeat(60)}\n`);
    else if (word === 'sleep') await sleep(Number(rest[0]) * 1000);
    else if (word === 'write') real.writeFileSync(path.join(cwd, rest[0]), `${now}\n`);
    else if (word === 'deaf') child.deaf = true;
    else if (word === 'leave') {
      const pid = processes.add({ command: 'left behind', ppid: 1, group: child.pid });
      void sleep(Number(rest[0]) * 1000).then(() => processes.drop(pid));
    } else if (word === 'exit') return Number(rest[0]);
    else {
      child.say(`${word}: command not found\n`, 'err');
      return 127;
    }
  }
  return 0;
};

function roomPrograms() {
  childProcess.spawn = (command, args = [], options = {}) => {
    const shell = args[0] === '-lc';
    if (command !== 'git' && !shell) throw Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' });
    // What only reads is no act of the engine.
    if (shell || !(reads(args) || LOOKS.has(gitCommand(args)))) processes.tell(`runs ${shell ? args[1] : `git ${args.join(' ')}`} in ${options.cwd}`);
    return new Child(command, args, options, shell ? runWords(args[1]) : runGit(args));
  };
  childProcess.execFile = (command, args, options, done = options) => {
    const name = path.basename(command);
    const out = name === 'ps' ? ps(args) : name === 'lsof' ? lsof(args) : name === 'pgrep' ? pgrep(args) : null;
    const err = out === null ? Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' }) : out ? null : Object.assign(new Error('none'), { code: 1 });
    new Timer(() => done(err, out ?? '', ''), 1, [], false);
    return new EventEmitter();
  };
  childProcess.execFileSync = (command, args, options = {}) => {
    if (path.basename(command) === 'ps') return ps(args);
    if (command !== 'git') throw Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' });
    const r = callGit(args, options.cwd, options.env ?? process.env);
    if (r.status !== 0) throw Object.assign(new Error(`Command failed: git ${args.join(' ')}`), { status: r.status, stderr: String(r.stderr) });
    return options.encoding ? String(r.stdout) : r.stdout;
  };
  for (const k of ['exec', 'fork', 'spawnSync', 'execSync']) {
    childProcess[k] = () => {
      throw new Error(`The room knows no ${k}`);
    };
  }
  process.kill = (pid, signal) => processes.kill(pid, signal);
}

/* ---------- the door closes ---------- */

export function enter({ seed, home, env }) {
  for (const k of Object.keys(process.env)) if (!['PATH', 'TMPDIR', 'NODE_V8_COVERAGE'].includes(k)) delete process.env[k];
  Object.assign(process.env, { HOME: home, TZ: 'UTC', LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', SHELL: '/bin/zsh', ...env });
  os.homedir = () => home;
  os.uptime = () => (now - START) / 1000 + 1_000_000;

  globalThis.Date = new Proxy(RealDate, {
    construct: (d, args) => (args.length ? new d(...args) : new d(now)),
    apply: () => new RealDate(now).toString(),
    get: (d, k) => (k === 'now' ? clock.now : d[k]),
  });
  performance.now = () => now - START;
  globalThis.setTimeout = (fn, ms, ...args) => new Timer(fn, ms, args, false);
  globalThis.setInterval = (fn, ms, ...args) => new Timer(fn, ms, args, true);
  globalThis.clearTimeout = globalThis.clearInterval = stop;
  AbortSignal.timeout = (ms) => {
    const c = new AbortController();
    new Timer(() => c.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), ms, [], false);
    return c.signal;
  };

  // Ids and tokens each have numbers of their own: one more token changes no id.
  const ids = luckOf(seed, 'ids');
  const some = new Map();
  crypto.randomBytes = (n) => {
    if (!some.has(n)) some.set(n, luckOf(seed, 'bytes', n));
    return Buffer.from(Array.from({ length: n }, () => some.get(n).ms(256)));
  };
  crypto.randomUUID = () => {
    const h = Buffer.from(Array.from({ length: 16 }, () => ids.ms(256))).toString('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
  };
  Math.random = luckOf(seed, 'random');
  roomFiles();
  roomPrograms();
  syncBuiltinESMExports();
}
