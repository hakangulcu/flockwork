// The companion of a chat that the user started by typing `claude` or `agy` in his own terminal: it runs that CLI in a pseudo-terminal
// inside his, hands every byte on unchanged both ways, and gives the app a copy of what is drawn. It reads nothing of it.
//
// A running turn of the user hangs on this process. So it is small, what the terminal needs comes first, and whatever goes wrong
// with the copy or with the app is dropped without a word. It loads all it needs as it starts: an update of the app may take its files away.
// The copy is kept in memory only. The keys are never in it. There is no log.
//
// Its parent is the small `claude` that is found first on the PATH (terminal-front.ts). That hears two signals from here: the CLI starts here
// (without it, it starts the CLI itself), and the terminal is given back (without it, it mends the terminal).
import { execFile, execFileSync } from 'node:child_process';
import * as net from 'node:net';
import type { IPty } from 'node-pty';
import type { FromCompanion, Size } from '../shared/orch.js' with { 'resolution-mode': 'import' };

const { spawn } = require('node-pty') as typeof import('node-pty');
const [door, settings, real, ...args] = process.argv.slice(2) as [string, string, string, ...string[]];
const { stdin, stdout } = process;

// Between here and the CLI. It says that it runs, and starts the CLI only once it is told to: by then the parent knows, so the CLI starts here
// or there, never at both and never at none. Where this shell itself cannot start, as in a folder that is gone, nothing is said.
// A CLI stops itself for Ctrl+Z, and macOS ignores that where nobody of the same session could wake it: this shell
// is that somebody. It says that the CLI has stopped, stops too, and brings the CLI back once it is woken. The new terminal first gets the settings of
// the user's (as stty names them). Of its own it prints nothing.
const [HERE, GOES] = ['1', '2'];
const HOLDER = `exec 3>&2 2>/dev/null
printf ${HERE}; read -r go || exit
/bin/stty "$1"; shift
printf ${GOES}
set -m
"$@" 2>&3 3>&-; code=$?
while kill -0 %1; do kill -USR2 $PPID; kill -STOP $$; fg >/dev/null; code=$?; done
exit $code`;
const LAST_WORDS_MS = 30; // what a CLI drew before it stopped itself is on its way
const NOBODY_MS = 300; // nobody can stop us: the CLI goes on
const SAME_MS = 1_000; // a signal to all of a job comes from the parent too
const WOKE_MS = 100; // the signal that woke it may be heard of after the timer
const HANGUP_MS = 5_000; // the terminal is gone: so long the CLI has to end

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NODE_OPTIONS;
if (env.FLOCKWORK_NODE_OPTIONS !== undefined) env.NODE_OPTIONS = env.FLOCKWORK_NODE_OPTIONS;
delete env.FLOCKWORK_NODE_OPTIONS;

const now = (): Size => ({ cols: stdout.columns || 80, rows: stdout.rows || 24 });
let size = now();
const cli: IPty = spawn('/bin/dash', ['-c', HOLDER, 'flockwork', settings, real, ...args], { ...size, name: env.TERM!, cwd: env.PWD || process.cwd(), env, encoding: null });
const signal = (pid: number, name: NodeJS.Signals): void => {
  try {
    process.kill(pid, name);
  } catch {
    // it is gone
  }
};
const parent = process.ppid;

/* ---------- the terminal ---------- */

// Node's own raw mode still turns each line end into two signs: what the CLI drew went through a terminal's line already.
// Where the shell has the terminal now (`bg`), stty is stopped, and with it this whole job, until the user brings it back.
// stty opens the terminal itself: a child that is given our stdin makes its reads wait, and then nothing else here goes on.
let isRaw = false;
const raw = (on: boolean): void => {
  if (isRaw === on) return;
  isRaw = on;
  try {
    execFileSync('/bin/stty', ['-f', '/dev/tty', ...(on ? ['raw', '-echo'] : [settings])], { stdio: 'ignore' });
  } catch {
    try {
      stdin.setRawMode(on);
    } catch {
      // the terminal is gone
    }
  }
};
let begun: 'no' | 'told' | 'yes' = 'no';
cli.onData((all) => {
  let data = all as unknown as Buffer;
  if (begun === 'no') {
    if (data[0] !== HERE.charCodeAt(0)) return;
    begun = 'told';
    signal(parent, 'SIGUSR1');
    cli.write('\n');
    raw(true);
  }
  if (begun === 'told') {
    const at = data.indexOf(GOES);
    if (at < 0) return; // what the new terminal made of the line above
    begun = 'yes';
    data = data.subarray(at + 1);
    stdin.on('data', (keys: Buffer) => cli.write(keys as unknown as string));
  }
  if (!data.length) return;
  stdout.write(data);
  keep({ type: 'data', data });
});
const resized = (): void => {
  const next = now();
  if (next.cols === size.cols && next.rows === size.rows) return;
  size = next;
  try {
    cli.resize(size.cols, size.rows);
  } catch {
    // it has just ended
  }
  keep({ type: 'size', ...size });
};
stdout.on('resize', resized);
cli.onExit(({ exitCode, signal: by }) => {
  if (begun === 'no') process.exit(1);
  raw(false);
  signal(parent, 'SIGUSR2'); // given back
  process.exit(by ? 128 + by : exitCode);
});

// To all of the CLI's job, as the user's shell does it.
const pass = (name: NodeJS.Signals): void => {
  execFile('/usr/bin/pgrep', ['-P', String(cli.pid)], (_err, out) => {
    const pid = parseInt(out, 10);
    signal(pid ? -pid : cli.pid, name);
    if (asleep) signal(cli.pid, 'SIGCONT');
  });
};
const handed = new Set<string>();
const hand = (name: NodeJS.Signals): void => {
  if (handed.has(name)) return;
  handed.add(name);
  setTimeout(() => handed.delete(name), SAME_MS).unref();
  pass(name);
  if (name === 'SIGHUP') setTimeout(() => process.exit(129), HANGUP_MS);
};
for (const name of ['SIGHUP', 'SIGINT', 'SIGQUIT', 'SIGTERM'] as const) process.on(name, () => hand(name));
for (const it of [stdin, stdout]) it.on('error', () => hand('SIGHUP'));
stdin.on('end', () => hand('SIGHUP'));

// The CLI has stopped itself: so does the user's job, and his shell comes back.
let asleep = false;
process.on('SIGUSR2', () =>
  setTimeout(() => {
    if (asleep) return;
    asleep = true;
    tell({ type: 'suspended', on: true });
    raw(false);
    stdin.pause();
    signal(0, 'SIGTSTP');
    setTimeout(() => {
      if (!asleep) return;
      wake();
      late = Date.now() + WOKE_MS;
    }, NOBODY_MS);
  }, LAST_WORDS_MS),
);
const inFront = (): boolean => {
  try {
    return execFileSync('/bin/ps', ['-o', 'stat=', '-p', String(process.pid)], { encoding: 'latin1' }).includes('+');
  } catch {
    return false;
  }
};
let late = 0;
// behind: a signal from the shell woke it, whose terminal it is now. Most end the CLI. Else the user brings it back at some time.
const wake = (behind = handed.size > 0, again = 100): void => {
  if (!asleep) return;
  if (behind && !inFront()) return void setTimeout(wake, again, true, Math.min(again * 2, 1_000));
  asleep = false;
  raw(true);
  stdin.resume();
  process.emit('SIGWINCH', 'SIGWINCH'); // it may have another size now
  tell({ type: 'suspended', on: false });
  signal(cli.pid, 'SIGCONT');
};
process.on('SIGCONT', () => {
  if (asleep) return wake();
  if (begun !== 'yes' || Date.now() < late) return;
  // Something else than the CLI had stopped the job, and the shell has set the terminal since.
  isRaw = false;
  raw(true);
  process.emit('SIGWINCH', 'SIGWINCH');
  pass('SIGCONT');
});

/* ---------- the copy ---------- */

const KEEP = 1_000_000; // bytes: what the app can show when it comes back
const HEAD = 20_000; // of these the first, where a CLI switches its terminal; what is in between goes
const BEHIND = 4_000_000; // an app that does not read gets no more
const PAUSE_MS = [250, 8_000] as const;

type Kept = { type: 'data'; data: Buffer } | ({ type: 'size' | 'gap' } & Size);
let log: Kept[] = [{ type: 'size', ...size }];
let bytes = 0;
let app: net.Socket | null = null; // only once it said that it wants it
const lengthOf = (k: Kept): number => (k.type === 'data' ? k.data.length : 0);
const lineOf = (k: Kept): FromCompanion => (k.type === 'data' ? { type: 'data', data: k.data.toString('base64') } : k);

function keep(k: Kept): void {
  try {
    const last = log.at(-1)!;
    if (k.type === 'size' && last.type === 'size') log.pop();
    log.push(k);
    bytes += lengthOf(k);
    if (bytes > KEEP * 1.25) cut();
    tell(lineOf(k));
  } catch {
    app?.destroy();
  }
}

function cut(): void {
  let from = 0;
  for (let seen = 0; seen < HEAD; from++) seen += lengthOf(log[from]!);
  let to = from;
  for (; bytes > KEEP; to++) bytes -= lengthOf(log[to]!);
  const { cols, rows } = log.slice(0, to).findLast((k) => k.type !== 'data') as Size;
  log = [...log.slice(0, from), { type: 'gap', cols, rows }, ...log.slice(to)];
}

function tell(m: FromCompanion): void {
  if (!app) return;
  if (app.writableLength > BEHIND) app.destroy();
  else app.write(`${JSON.stringify(m)}\n`);
}

// It calls the app, and again when nobody is there, or when the app closed or does not know what this is: less and less often.
let pause: number = PAUSE_MS[0];
function call(): void {
  const socket = net.connect(door);
  let heard = '';
  socket.on('connect', () => socket.write(`${JSON.stringify({ type: 'shows', form: 1, pid: cli.pid } satisfies FromCompanion)}\n`));
  socket.on('data', (data) => {
    if (app === socket) return;
    heard += data.toString('latin1');
    if (heard.startsWith('{"type":"watching"}')) {
      app = socket;
      pause = PAUSE_MS[0];
      for (const k of log) socket.write(`${JSON.stringify(lineOf(k))}\n`);
    } else if (heard.length > 1_000) socket.destroy();
  });
  socket.on('error', () => {}); // 'close' follows
  socket.on('close', () => {
    if (app === socket) app = null;
    setTimeout(call, pause);
    pause = Math.min(pause * 2, PAUSE_MS[1]);
  });
}
setTimeout(call, pause);

// Whatever it is, the terminal goes on.
for (const event of ['uncaughtException', 'unhandledRejection'] as const) process.on(event, () => app?.destroy());
