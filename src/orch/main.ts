// The `flockwork` command: opens a chat in the running app and shows its CLI's screen in this terminal. It runs no CLI itself.
// Without words it opens the app. `flockwork unheard` is for a chat: it prints what the user was not told of its work.
import { execFile, execFileSync } from 'node:child_process';
import { writeSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { StringDecoder } from 'node:string_decoder';
import { IN_CHAT, NOT_UNDERSTOOD, ORCH_VERSION, OTHER_VERSION, SCREEN_LINE_MAX, dataDirOf, doorPath, lineReader, pathFits, type FromDoor, type ToDoor } from '../shared/orch.js';
import { USAGE, readArgs, readBranches, type Args } from './args.js';
import { Keys } from './keys.js';
import { openApp } from './open-app.js';
import { Picture, type Size } from './picture.js';

const DRAIN_MS = 100; // answers and mouse reports still on their way must not land in the user's shell
const { stdin, stdout } = process;
// In place of a plain `claude` or `agy`: the installed command puts this word first, once it has seen nothing against it.
// As long as no chat is open, every way out is silent for the user, and the shell starts the CLI itself.
const CHECKED = 'checked';
const OPENED_FD = 3; // there it hears that the chat is open
const COULD_MS = 1_000; // an app that hangs does not hold the user up
const OPEN_MS = 10_000; // a chat that opens takes a moment, and must not open twice
const CLIS = new Set(['claude', 'agy', 'codex']);
const UNHEARD = 'unheard';
const ANSWER_MS = 130_000; // the app answers `unheard` within two minutes
const NO_ANSWER = 2; // the exit code when it could not

const stty = (...args: string[]): string => execFileSync('/bin/stty', args, { stdio: ['inherit', 'pipe', 'ignore'], encoding: 'utf8' }).trim();
const ownSize = (): Size => ({ cols: stdout.columns || 80, rows: stdout.rows || 24 });

// At once, also while the process ends. A terminal that is gone takes nothing.
function put(fd: 1 | 2 | 3, text: string): void {
  let rest = Buffer.from(text);
  for (const until = Date.now() + 1_000; rest.length && Date.now() < until; ) {
    try {
      rest = rest.subarray(writeSync(fd, rest));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EAGAIN') return;
    }
  }
}

const say = (text: string, ok = true): void => put(ok ? 1 : 2, `${text}\n`);
// What the app sends may name folders and models: nothing in it steers the terminal.
const plain = (text: string): string => text.replace(/\p{C}+/gu, ' ');

// Does a CLI's own shell tool run this? Then the model typed it, not the user.
const inCli = (): Promise<boolean> =>
  new Promise((resolve) => {
    execFile('ps', ['-A', '-o', 'pid=,ppid=,comm='], { maxBuffer: 16 * 1024 * 1024 }, (_err, out) => {
      const all = new Map(out.split('\n').flatMap((l) => {
        const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
        return m ? [[m[1]!, { parent: m[2]!, name: path.basename(m[3]!) }] as const] : [];
      }));
      let above = all.get(String(process.ppid));
      for (let i = 0; above && i < all.size; i++, above = all.get(above.parent)) if (CLIS.has(above.name)) return resolve(true);
      resolve(!all.size);
    });
  });

// The folder that names the account, as the CLI itself takes it here. The installed command looks at the same one.
const configDir = (cli: Args['cli']): string => (cli === 'agy' ? os.homedir() : process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'));

function run(args: Args, instead: boolean): void {
  let opened = false;

  let picture: Picture | null = null;
  let line = ''; // the terminal's own settings, as stty names them
  let keys: Keys | null = null;
  let ended = false;
  let asking: ReturnType<typeof createInterface> | null = null;

  const giveBack = (): void => {
    if (picture) {
      const last = picture.end();
      picture = null;
      put(1, last);
    }
    if (!line) return;
    try {
      stdin.setRawMode(false);
      stty(line);
    } catch {
      // the same
    }
    line = '';
  };
  // Every way out but this one is sudden: the terminal is given back at once.
  process.on('exit', giveBack);
  for (const [signal, code] of [['SIGTERM', 143], ['SIGHUP', 129], ['SIGINT', 130], ['SIGQUIT', 131]] as const) process.on(signal, () => process.exit(code));
  for (const event of ['uncaughtException', 'unhandledRejection'] as const) {
    process.on(event, () => {
      giveBack();
      say('flockwork stopped because of an error of its own. The chat goes on in the app.', opened && instead);
      process.exit(1);
    });
  }

  const end = (text: string, ok: boolean): void => {
    if (ended) return;
    ended = true;
    asking?.close();
    keys?.stop();
    socket.destroy();
    const finish = (): void => {
      giveBack();
      say(text, ok || (opened && instead)); // the shell drops what goes to stderr then
      process.exit(ok ? 0 : 1);
    };
    if (!picture) return finish();
    const shown = picture;
    shown.drawn(() => {
      // What the terminal still sends is read and dropped, while the modes that make it send are off.
      const last = shown.end();
      picture = null;
      put(1, last);
      setTimeout(finish, DRAIN_MS);
    });
  };

  const socketPath = doorPath(dataDirOf(process.env));
  const socket = net.connect(pathFits(socketPath) ? socketPath : '/nonexistent');
  let connected = false;
  const send = (m: ToDoor): void => void (socket.writable && socket.write(`${JSON.stringify(m)}\n`));
  const start = (type: 'start' | 'could') => send({ type, version: ORCH_VERSION, ...args, cwd: process.cwd(), configDir: configDir(args.cli), ...ownSize() });
  const inside = instead ? inCli() : null;
  socket.on('connect', () => {
    connected = true;
    start(instead ? 'could' : 'start');
  });
  const within = (ms: number) => setTimeout(() => opened || process.exit(1), ms);
  let patience = instead ? within(COULD_MS) : undefined;
  socket.on('error', () => {}); // 'close' follows
  socket.on('close', () =>
    end(connected ? 'Lost the connection to Flockwork. If the chat was open, it is in the app.' : `Flockwork is not open. Run \`flockwork\` to open it, or run \`${args.cli}\` as usual.`, false),
  );

  const open = (about: string): void => {
    say(about);
    line = stty('-g');
    stdin.setRawMode(true);
    stty('-opost'); // what the CLI draws went through a terminal's line already
    const shown = (picture = new Picture((data) => void (picture && stdout.write(data)), ownSize()));
    keys = new Keys({
      keys: (data) => send({ type: 'keys', data }),
      focus: () => send({ type: 'focus' }),
      leave: () => end('You left the chat. It goes on in the app.', true),
    });
    stdin.on('data', (chunk: Buffer) => {
      if (ended) return;
      keys!.wantsFocus = shown.wantsFocus;
      keys!.push(chunk);
    });
    stdin.on('end', () => process.exit(129));
    stdin.on('error', () => process.exit(129));
    stdout.on('error', () => process.exit(129));
    stdin.resume();
    const sized = (): void => send({ type: 'size', ...ownSize() });
    stdout.on('resize', () => {
      shown.fits(ownSize());
      sized();
    });
    sized(); // it may have changed since the start
  };

  const decoder = new StringDecoder('utf8');
  const read = lineReader((text) => {
    if (ended) return;
    const m = JSON.parse(text) as FromDoor;
    if (m.type === 'end') end(plain(m.text), m.ok);
    else if (m.type === 'could') {
      clearTimeout(patience);
      patience = within(OPEN_MS);
      void inside?.then((no) => (no ? process.exit(1) : start('start')));
    }
    else if (m.type === 'opened') {
      opened = true;
      clearTimeout(patience);
      if (instead) put(OPENED_FD, 'opened');
      open(plain(m.text) + (instead ? ` For the plain CLI: command ${args.cli}` : ''));
    }
    else if (m.type === 'screen') {
      if (m.start) picture?.start(m.data, m.start);
      else {
        if (m.size) picture?.resize(m.size);
        if (m.data) picture?.draw(m.data);
      }
    } else if (m.type === 'ask_project') {
      if (instead) process.exit(1);
      let answered = false;
      const no = (): void => end('Nothing was opened.', false);
      asking = createInterface({ input: stdin, output: stdout });
      asking.question(`Add ${plain(m.folder)} as a project? [Y/n] `, (answer) => {
        answered = true;
        asking!.close();
        if (/^\s*(?:y|yes)?\s*$/i.test(answer)) send({ type: 'add_project' });
        else no();
      });
      asking.on('close', () => {
        asking = null;
        if (answered || ended) return;
        say('');
        no();
      });
    }
  }, () => SCREEN_LINE_MAX);
  socket.on('data', (chunk) => {
    if (!ended && !read(decoder.write(chunk))) end('The app sent something flockwork does not understand.', false);
  });
}

// A chat runs this in its own shell, so it needs no terminal and shows nothing of the app's screens. The code says whether there was an answer.
function unheard(what: NonNullable<ReturnType<typeof readBranches>>): void {
  let over = false;
  let connected = false;
  let shut = false; // by a sandbox around this shell
  const end = (text: string, ok = false): void => {
    if (over) return;
    over = true;
    socket.destroy();
    say(text, ok);
    process.exit(ok ? 0 : NO_ANSWER);
  };
  const socketPath = doorPath(dataDirOf(process.env));
  const socket = net.connect(pathFits(socketPath) ? socketPath : '/nonexistent');
  socket.on('connect', () => {
    connected = true;
    socket.write(`${JSON.stringify({ type: 'unheard', version: ORCH_VERSION, ...what } satisfies ToDoor)}\n`);
  });
  socket.on('error', (err: NodeJS.ErrnoException) => (shut = ['EPERM', 'EACCES'].includes(err.code ?? ''))); // 'close' follows
  socket.on('close', () =>
    end(connected ? 'Flockwork closed before it answered.' : shut ? 'This shell may not reach Flockwork, as in a sandbox. Run the command outside it.' : 'Flockwork is not open, so it can say nothing of these branches.'),
  );
  setTimeout(() => end('Flockwork did not answer in time.'), ANSWER_MS);
  const decoder = new StringDecoder('utf8');
  const read = lineReader((line) => {
    const m = JSON.parse(line) as FromDoor;
    if (m.type === 'unheard') end(m.text.split('\n').map(plain).join('\n'), true);
    else if (m.type === 'end') end(m.text === NOT_UNDERSTOOD ? OTHER_VERSION : m.text.split('\n').map(plain).join('\n'));
  }, () => SCREEN_LINE_MAX);
  socket.on('data', (chunk) => {
    try {
      if (!over && !read(decoder.write(chunk))) throw new Error();
    } catch {
      end('The app sent something flockwork does not understand.');
    }
  });
}

try {
  const words = process.argv.slice(2);
  const asks = words[0] === UNHEARD;
  if (asks) process.exitCode = NO_ANSWER; // when what follows throws
  const what = asks ? readBranches(words.slice(1)) : null;
  const instead = words[0] === CHECKED;
  const args = words.length && !asks ? readArgs(instead ? words.slice(1) : words) : null;
  if (what) unheard(what);
  else if (words.length && !args) {
    say(USAGE, !instead);
    process.exitCode = 0;
  }
  else if (process.env[IN_CHAT]) throw new Error('flockwork does not run inside a chat of the app. Open a terminal window of your own.');
  else if (!stdin.isTTY || !stdout.isTTY) throw new Error('flockwork needs a terminal window.');
  else if (args) run(args, instead);
  else {
    openApp(path.resolve(import.meta.dirname, '../..'), dataDirOf(process.env));
    say('Opening Flockwork.', true);
  }
} catch (err) {
  say(err instanceof Error ? err.message : String(err), false);
  process.exitCode ||= 1;
}
