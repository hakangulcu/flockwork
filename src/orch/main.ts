// The `orch` command: opens a chat in the running app and shows its CLI's screen in this terminal. It runs no CLI itself.
import { execFileSync } from 'node:child_process';
import { writeSync } from 'node:fs';
import net from 'node:net';
import { createInterface } from 'node:readline';
import { StringDecoder } from 'node:string_decoder';
import { IN_CHAT, ORCH_VERSION, SCREEN_LINE_MAX, dataDirOf, doorPath, lineReader, pathFits, type FromDoor, type ToDoor } from '../shared/orch.js';
import { USAGE, readArgs, type Args } from './args.js';
import { Keys } from './keys.js';
import { Picture, type Size } from './picture.js';

const DRAIN_MS = 100; // answers and mouse reports still on their way must not land in the user's shell
const { stdin, stdout } = process;

const stty = (...args: string[]): string => execFileSync('/bin/stty', args, { stdio: ['inherit', 'pipe', 'ignore'], encoding: 'utf8' }).trim();
const ownSize = (): Size => ({ cols: stdout.columns || 80, rows: stdout.rows || 24 });

// At once, also while the process ends. A terminal that is gone takes nothing.
function put(fd: 1 | 2, text: string): void {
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

function run(args: Args): void {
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
      say('orch stopped because of an error of its own. The chat goes on in the app.', false);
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
      say(text, ok);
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
  socket.on('connect', () => {
    connected = true;
    send({ type: 'start', version: ORCH_VERSION, ...args, cwd: process.cwd(), configDir: process.env.CLAUDE_CONFIG_DIR || null, ...ownSize() });
  });
  socket.on('error', () => {}); // 'close' follows
  socket.on('close', () =>
    end(connected ? 'Lost the connection to Orchestrator. If the chat was open, it is in the app.' : `Orchestrator is not open. Start it, or run \`${args.cli}\` as usual.`, false),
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
    else if (m.type === 'opened') open(plain(m.text));
    else if (m.type === 'screen') {
      if (m.start) picture?.start(m.data, m.start);
      else {
        if (m.size) picture?.resize(m.size);
        if (m.data) picture?.draw(m.data);
      }
    } else if (m.type === 'ask_project') {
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
    if (!ended && !read(decoder.write(chunk))) end('The app sent something orch does not understand.', false);
  });
}

try {
  const args = readArgs(process.argv.slice(2));
  if (!args) say(USAGE);
  else if (process.env[IN_CHAT]) throw new Error('orch does not run inside a chat of the app. Open a terminal window of your own.');
  else if (!stdin.isTTY || !stdout.isTTY) throw new Error('orch needs a terminal window.');
  else run(args);
} catch (err) {
  say(err instanceof Error ? err.message : String(err), false);
  process.exitCode = 1;
}
