// The load test: the built app, engine and window, with many chats whose CLIs are played by this process (clis.mjs). It
// costs no quota and touches nothing of the user's own app: a home, a data folder and repositories of its own.
//   npm run build && npm run load -- --chats 200 --agents 1000 --minutes 5
// See docs/load-test.md.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { agy } from './agy.mjs';
import { App, load, ROOT } from './app.mjs';
import { claude } from './claude.mjs';
import { Gone, serve, sleep } from './clis.mjs';
import { Played, random } from './played.mjs';
import { print, results } from './report.mjs';
import { allIsRight, chatsAreRight, gluedLine, mapIsRight, messagesAreRight } from './truth.mjs';
import { Chat } from './work.mjs';

const { values: o } = parseArgs({
  options: {
    chats: { type: 'string', default: '200' },
    agents: { type: 'string', default: '1000' }, // at work at the same time
    minutes: { type: 'string', default: '5' },
    idle: { type: 'string', default: '60' }, // seconds in which nothing happens, at the end
    seed: { type: 'string', default: '1' },
    out: { type: 'string' },
    keep: { type: 'boolean', default: false }, // the run's folder
    'max-gb': { type: 'string', default: '8' },
  },
});
const want = { chats: Math.max(5, Number(o.chats)), agents: Number(o.agents), minutes: Number(o.minutes), idle: Number(o.idle), seed: o.seed, maxGb: Number(o['max-gb']) };
const MIN_DISK = 10 * 1024 ** 3;
const PROJECTS = 3;
const TASKS = 6;
const UNDER_ONE = 50; // agents under one chat
const pty = createRequire(import.meta.url)('node-pty');

if (!fs.existsSync(path.join(ROOT, 'dist/main/main.js'))) throw new Error('Build the app first: npm run build');
const run = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'orch-load-'));
const at = (...p) => path.join(run, ...p);
const folders = { home: at('home'), data: at('data'), worktrees: at('home/.orchestrator/worktrees'), bin: at('bin'), control: at('control'), log: fs.openSync(at('app.log'), 'a') };
const say = (text) => console.log(`${new Date().toTimeString().slice(0, 8)}  ${text}`);

/* ---------- the cast ---------- */

const rnd = random(want.seed);
const played = new Played();
const everyPid = new Set();
const faults = []; // of the test itself: a CLI that it played wrong
const wrong = []; // of the app: { what, chat, message, at }, more in truth.mjs
let limit = null; // { root, reached, now }
const world = {
  closing: false,
  lastTree: null,
  resets: '',
  chat: (name) => played.chats.get(name),
  chatOf: (session) => [...played.chats.values()].find((c) => c.session === session),
  atLimit: (root) => limit?.root === root,
  limitOf: (root) => (limits.root === root ? limits.reached : null),
  wrong: (chat, err) => faults.push(`${chat.name}: ${err.stack ?? err}`),
};
const limits = { name: 'personal', root: at('home/.claude-personal') };
limits.reached = new Promise((resolve) => (limits.hit = () => ((limit = limits), resolve())));

// Who takes part: 65 % chats of the app (a lead for each task, workers and reviewers under it, some without a task), 25 % in
// terminals, 10 % that a command starts. Of every ten, three are on the second Claude account and two on Gemini.
function cast() {
  const n = want.chats;
  const commands = Math.max(1, Math.round(n * 0.1));
  const terminals = Math.max(1, Math.round(n * 0.25));
  const inApp = n - commands - terminals;
  const late = Math.min(30, Math.max(1, Math.round(n * 0.15)));
  const leads = Math.min(PROJECTS * TASKS, Math.max(1, Math.floor((inApp - late) / 3)));
  const account = (i) => (i % 10 < 3 ? 'personal' : i % 10 < 5 ? 'gemini' : 'work');
  for (let i = 0; i < n; i++) {
    const name = `c${String(i + 1).padStart(3, '0')}`;
    const facts = { name, account: account(i + 5), project: i % PROJECTS, task: null, parent: null, opened: false };
    if (i < leads) Object.assign(facts, { kind: 'app', role: 'lead', task: Math.floor(i / PROJECTS) });
    else if (i < leads + late) Object.assign(facts, { kind: 'app', role: 'late', task: i % 4 ? i % TASKS : null });
    else if (i < inApp && i % 7 === 0) Object.assign(facts, { kind: 'app', role: 'alone' });
    else if (i < inApp) {
      const lead = played.chats.get(`c${String(((i - leads - late) % leads) + 1).padStart(3, '0')}`);
      Object.assign(facts, { kind: 'app', role: i % 3 ? 'worker' : 'reviewer', project: lead.project, task: lead.task, parent: lead.name });
    } else if (i < inApp + terminals) Object.assign(facts, { kind: 'terminal', role: 'terminal', task: i % 3 ? null : i % TASKS });
    else Object.assign(facts, { kind: 'command', role: 'command', account: i % 2 ? 'gemini' : 'work' });
    played.chats.set(name, new Chat(played, random(`${want.seed} ${name}`), facts));
  }
}
const of = (kind) => [...played.chats.values()].filter((c) => c.kind === kind);
const open = () => of('app').filter((c) => c.opened && !c.stopped);

function makeHome() {
  for (const d of ['home', 'data', 'bin']) fs.mkdirSync(at(d));
  for (const d of ['.claude', '.claude-personal']) {
    fs.mkdirSync(at('home', d, 'projects'), { recursive: true });
    fs.writeFileSync(at('home', d, 'settings.json'), '{}');
  }
  fs.mkdirSync(at('home/.gemini/antigravity-cli'), { recursive: true });
  for (const name of ['claude', 'agy']) fs.copyFileSync(path.join(import.meta.dirname, 'cli.pl'), at('bin', name));
  fs.writeFileSync(at('bin/socket'), at('clis'));
  if (at('control').length > 100) throw new Error(`The folder for temporary files has too long a name for a socket: ${run}`);
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Load', '-c', 'user.email=load@example.com', ...args], { cwd, stdio: 'ignore', env: { PATH: process.env.PATH, HOME: folders.home } });
  return Array.from({ length: PROJECTS }, (_, i) => {
    const repo = at('home/code', `project-${i + 1}`);
    fs.mkdirSync(repo, { recursive: true });
    fs.writeFileSync(path.join(repo, 'README.md'), 'A project of the load test.\n');
    git(repo, 'init', '-b', 'main');
    git(repo, 'add', '.');
    git(repo, 'commit', '-m', 'First');
    return repo;
  });
}

/* ---------- what happens ---------- */

const app = new App(folders);
app.on('silent', (type) => wrong.push({ what: `the engine did not reply to "${type}" within a minute`, chat: '', message: null, at: Date.now() }));
let clis = null;
const views = []; // what stood in front, since when: { at, project }; null: all projects; undefined: nothing to measure
const window = { seen: [], shown: [], layers: [], pauses: [], pages: {}, said: { looks: 0, old: 0, longest: 0 }, cost: 0 }; // what page.js saw
const opened = []; // how long each page took until it stood there: { at, page, ms }
const samples = [];
const moves = []; // when the map was moved
let stopped = null; // why the brake stopped it
const work = new AbortController(); // the brake ends the waits of the run

const wait = (ms) => sleep(ms, work.signal);
async function until(what, ms, ready) {
  const end = Date.now() + ms;
  while (!ready()) {
    if (Date.now() > end) return say(`Not within ${ms / 1000} s: ${what}`), false;
    await wait(200);
  }
  return true;
}
let cutFile = null; // the chat whose session file lost its end
const event = (what) => (played.event(what), say(what));

const cannot = (what, where) => wrong.push({ what: `the window ${what}`, chat: where, message: null, at: Date.now() });
const nameOf = (project) => (project === 'home' ? 'Home' : project === null ? 'All projects' : `Project ${project + 1}`);
// The user turns to a project, to all of them (null) or to Home. A page that has just loaded cannot do it yet.
async function look(project) {
  views.push({ at: Date.now(), project: undefined });
  let there = null;
  for (let i = 0; i < 100 && (there = await app.page(`turn(${JSON.stringify(project)})`)) == null; i++) await wait(100);
  if (there) views.push({ at: Date.now(), project }), opened.push({ at: Date.now(), page: project === 'home' ? 'home' : project === null ? 'all' : 'near', ms: there });
  else cannot('does not turn there', nameOf(project));
}
// The page moves for 4 s, while the test goes on.
function moveIt() {
  if (typeof views.at(-1).project === 'number') moves.push(Date.now());
  return app.page('move(4000)');
}
// The user presses the card of a chat: it opens at the side, and its agents unfold.
async function openOne() {
  const spot = await app.page('busiest()');
  if (!spot) return;
  await app.order('click', spot);
  await wait(500);
  if (!(await app.page('open()'))) cannot('does not open a chat whose card was pressed', nameOf(views.at(-1).project));
}
async function take() {
  const got = await app.page('take()');
  if (!got) return;
  for (const k of ['seen', 'shown', 'layers', 'pauses']) window[k].push(...got[k]);
  // While the window is closed, or a page still comes, nobody sees how smooth it is.
  for (const [page, { frames, ms }] of Object.entries(views.at(-1)?.project === undefined ? {} : got.pages)) {
    const all = (window.pages[page] ??= { frames: 0, ms: 0 });
    all.frames += frames;
    all.ms += ms;
  }
  window.cost += got.cost;
  window.said.looks += got.said.looks;
  window.said.old += got.said.old;
  window.said.longest = Math.max(window.said.longest, got.said.longest);
}
const accountId = (name) => {
  const { accounts } = app.state;
  if (name === 'gemini') return accounts.find((a) => a.provider === 'gemini');
  return accounts.find((a) => a.provider === 'claude' && !!a.configDir?.endsWith('personal') === (name === 'personal'));
};
const tasks = []; // by project and number
async function userOpens(chat) {
  const { id, models } = accountId(chat.account);
  const { text } = played.message('user', chat.name, 'user', 'start with your part of the work');
  await app.command({ type: 'open_chat', projectId: app.projects[chat.project], taskId: chat.task === null ? null : tasks[chat.project][chat.task].id, parentId: null, name: chat.name, accountId: id, model: models[0]?.id ?? 'default', effort: null, permissionMode: 'auto', firstMessage: text, coder: false });
  chat.opened = true;
}
// A lead opens the chats under it itself.
const opens = (kid) => async (chat, voice) => {
  const got = await voice.tool('open_chat', { name: kid.name, account: accountId(kid.account).name, purpose: `The ${kid.role} of this task`, reason: 'The task needs it', summary: `Open ${kid.name}` });
  if (got.isError) return void wrong.push({ what: `could not open ${kid.name}: ${got.text}`, chat: chat.name, message: null, at: Date.now() });
  kid.opened = true;
  await chat.send(voice, 'tell', [kid.name]);
};
async function userWrites(chat, text = 'go on with your part') {
  const m = played.message('user', chat.name, 'user', text);
  try {
    await app.command({ type: 'send', chatId: app.chatNamed(chat.name)[0].id, text: m.text });
  } catch (err) {
    played.messages.get(m.id).refused = err.message;
  }
}
function openTerminal(chat) {
  const cwd = chat.task === null ? app.repos[chat.project] : tasks[chat.project][chat.task].worktreePath;
  const env = { HOME: folders.home, PATH: `${folders.bin}:/usr/bin:/bin`, TERM: 'xterm-256color', LOAD_CHAT: chat.name, ...(chat.account === 'personal' ? { CLAUDE_CONFIG_DIR: at('home/.claude-personal') } : {}) };
  const screen = pty.spawn(at('bin', chat.account === 'gemini' ? 'agy' : 'claude'), [], { cwd, env, cols: 100, rows: 30 });
  screen.onData(() => {});
  chat.terminal = screen;
  chat.opened = true;
}

// Once a second: who writes to whom, and more agents where some ended.
function direct(second) {
  const all = open();
  const busy = all.filter((c) => c.busy);
  for (const c of all) if (!c.busy && rnd.chance(0.12)) void userWrites(c);
  for (let left = all.length / 15; left > 0; left--) {
    if (!rnd.chance(Math.min(1, left)) || !busy.length) continue;
    const from = rnd.pick(busy);
    if (from.todo.length > 1) continue;
    const others = all.filter((c) => c !== from);
    // A stopped chat, or one that ran outside: the app refuses such a message and says why.
    const closed = [...of('app').filter((c) => c.stopped), ...of('terminal')];
    const roll = rnd.next();
    const [a, b, c] = [rnd.pick(others), rnd.pick(others), rnd.pick(others)];
    if (!a) continue;
    if (roll < 0.05 && closed.length) from.todo.push((x, voice) => x.send(voice, 'ask', [rnd.pick(closed).name]));
    else if (roll < 0.35) from.todo.push((x, voice) => x.send(voice, 'tell', [a.name]));
    else if (roll < 0.5) from.todo.push((x, voice) => x.send(voice, 'ask', [...new Set([a.name, b.name, c.name])]));
    else from.todo.push((x, voice) => x.send(voice, 'ask', [a.name], roll < 0.65 ? { back: true } : {}));
  }
  // In small steps, so that they do not all begin and end together.
  const outside = of('terminal').filter((c) => c.busy);
  let more = want.agents - [...played.chats.values()].reduce((n, c) => n + Math.max(c.working, c.wants ?? 0), 0);
  const slots = [...busy, ...outside].filter((c) => !c.wants && !c.working && c.todo.length < 2);
  while (more > 0 && slots.length) {
    const [c] = slots.splice(rnd.int(0, slots.length - 1), 1);
    const size = Math.min(more, second % 20 === 0 ? UNDER_ONE : rnd.int(2, Math.max(4, Math.ceil((2 * want.agents) / (busy.length + outside.length)))), UNDER_ONE);
    c.wants = size;
    more -= size;
    c.todo.push((x, voice) => x.tree(voice, size, 0, world).finally(() => (c.wants = 0)));
  }
}

// The trouble, each at its share of the time.
const trouble = [
  [0.1, `Many chats start at once`, () => Promise.all(of('app').filter((c) => c.role === 'late').map(userOpens))],
  [0.22, 'The CLI of a chat dies', async () => {
    const chat = rnd.pick(open().filter((c) => c.busy && c.account !== 'gemini'));
    if (!chat) return;
    const { cli } = chat;
    process.kill(cli.pid, 'SIGKILL');
    // Or it runs again already: another chat's message starts it.
    if (await until(`${chat.name} stands as crashed`, 5_000, () => app.chatNamed(chat.name)[0]?.state === 'crashed' || chat.cli !== cli)) say(`  ${chat.name} stands as "${app.chatNamed(chat.name)[0]?.state}"`);
    else wrong.push({ what: `its CLI was killed, and after 5 s it stands as "${app.chatNamed(chat.name)[0]?.state}"`, chat: chat.name, message: null, at: Date.now() });
    await wait(2_000);
    if (app.chatNamed(chat.name)[0].state === 'crashed') await app.command({ type: 'restart_chat', chatId: app.chatNamed(chat.name)[0].id });
    await userWrites(chat);
  }],
  [0.32, 'The user closes the window', async () => {
    await take();
    views.push({ at: Date.now(), project: undefined });
    await app.order('close');
  }],
  [0.4, 'The user opens the window again', async () => {
    await app.order('open');
    await look(0);
  }],
  [0.45, 'The user stops a chat', async () => {
    const chat = open().filter((c) => c.role === 'worker' || c.role === 'reviewer').at(-1);
    if (!chat) return;
    chat.stopped = true;
    await app.command({ type: 'stop_chat', chatId: app.chatNamed(chat.name)[0].id });
  }],
  [0.5, 'An account is at its limit', () => {
    world.resets = new Date(Date.now() + 3 * 3600_000).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Europe/Brussels' }).replace(', ', ' at ').replace(' AM', 'am').replace(' PM', 'pm') + ' (Europe/Brussels)';
    limits.hit();
  }],
  [0.55, 'The user lets chats at a limit move to another account', async () => {
    const accounts = [accountId('work').id];
    await app.command({ type: 'set_rules', rules: { scope: { level: 'app' }, allowedAccounts: null, allowedProviders: null, defaults: { accountId: null, model: null, effort: null }, mayPublish: null, maxChatAgeMinutes: null, handover: { mode: 'order', accounts }, text: '' } });
    for (const c of open()) if (c.limited) await userWrites(c);
  }],
  [0.62, 'A session file gets a line that cannot be read, and another one is cut', () => {
    const [a, b = a] = of('terminal').filter((c) => c.account !== 'gemini' && c.file && fs.existsSync(c.file));
    if (!a) return;
    fs.appendFileSync(a.file, '{"type":"assistant","message":"half a li\n');
    fs.truncateSync(b.file, Math.max(0, fs.statSync(b.file).size - 1_500));
    cutFile = b;
  }],
  [0.7, 'The engine is killed', async () => {
    await take();
    const cut = open().filter((c) => c.busy);
    views.push({ at: Date.now(), project: undefined });
    const page = new Promise((resolve) => app.once('page', resolve));
    const from = Date.now();
    process.kill(app.engine.pid, 'SIGKILL');
    await Promise.race([Promise.all([new Promise((resolve) => app.once('ready', resolve)), page]), wait(30_000)]);
    say(`  It runs again after ${((Date.now() - from) / 1000).toFixed(1)} s`);
    await look(1);
    for (const c of cut) await userWrites(c);
  }],
  [0.85, 'The user closes a terminal', () => {
    const chat = of('terminal').at(-1);
    chat.closed = true;
    process.kill(chat.cli.pid, 'SIGTERM');
  }],
];

async function brake() {
  const now = await app.measure([...clis.live].map((c) => c.pid));
  samples.push({ ...now, live: clis.live.size, agents: [...played.chats.values()].reduce((n, c) => n + c.working, 0) });
  const { bavail, bsize } = fs.statfsSync(run);
  const gb = (now.window.mb + now.engine.mb + now.test.mb) / 1024;
  if (gb > want.maxGb) stopped = `its processes used ${gb.toFixed(1)} GB of memory`;
  if (bavail * bsize < MIN_DISK) stopped = 'the disk has less than 10 GB free';
  if (stopped) work.abort(new Gone(`The brake stopped the test: ${stopped}.`));
}
const every = (ms, what) => {
  let on = false;
  return setInterval(() => {
    if (on) return;
    on = true;
    Promise.resolve(what()).catch((err) => err instanceof Gone || work.signal.aborted || faults.push(String(err.stack ?? err))).finally(() => (on = false));
  }, ms);
};
let lag = 0; // of this process: it plays every CLI, and must not be what is late
let last = performance.now();
const own = setInterval(() => {
  const now = performance.now();
  lag = Math.max(lag, now - last - 50);
  last = now;
}, 50);

async function play() {
  cast();
  app.repos = makeHome();
  clis = await serve(at('clis'), (cli) => {
    everyPid.add(cli.pid);
    const chat = cli.name === 'claude' ? claude : agy;
    Promise.resolve(chat(cli, world)).catch((err) => {
      if (cli.dead.signal.aborted) return void (cli.chat && played.chats.get(cli.chat)?.cut());
      faults.push(`${cli.name} ${cli.args.slice(0, 2).join(' ')}: ${err.stack ?? err}`);
      cli.exit(1);
    });
  });
  await app.listen();
  const result = { want, run, startMs: await app.start(), dbStart: 0 };
  everyPid.add(app.pid);
  say(`The app runs (${(result.startMs / 1000).toFixed(1)} s to the first page)`);

  await app.command({ type: 'complete_setup', skipped: true });
  await app.command({ type: 'set_own_screen', provider: 'gemini', on: false });
  await app.command({ type: 'set_loop_brake', on: false });
  await until('the accounts are known', 30_000, () => app.state && app.state.accounts.length === 3);
  await app.command({ type: 'rescan_accounts' });
  await app.command({ type: 'hello' });
  app.projects = [];
  for (const [i, repoPath] of app.repos.entries()) app.projects.push((await app.command({ type: 'create_project', name: `Project ${i + 1}`, repoPath, baseBranch: 'main' })).id);
  for (const projectId of app.projects) {
    await app.command({ type: 'trust_project', projectId, on: true });
    const list = [];
    for (let i = 0; i < TASKS; i++) list.push(await app.command({ type: 'create_task', projectId, name: `Task ${i + 1}` }));
    tasks.push(list);
  }
  await app.command({ type: 'hello' });
  say(`${PROJECTS} projects with ${TASKS} tasks each`);

  const timers = [every(1_000, take), every(5_000, brake)];
  await brake();
  result.dbStart = dbBytes();
  await look(0);
  await take();
  Object.assign(window, { pages: {}, cost: 0 }); // the start is no work yet
  const from = (result.from = Date.now());
  const total = want.minutes * 60_000;
  lag = 0;
  for (const c of of('app').filter((x) => x.parent)) played.chats.get(c.parent).todo.push(opens(c));
  await Promise.all(of('app').filter((c) => c.role === 'lead' || c.role === 'alone').map(userOpens));
  of('terminal').forEach(openTerminal);
  const calls = of('command');
  event(`${want.chats} chats and ${want.agents} agents work for ${want.minutes} min`);
  for (let second = 1, next = 0, called = 0; Date.now() - from < total; second++) {
    direct(second);
    const share = (Date.now() - from) / total;
    while (called < calls.length && share > 0.1 + (0.75 * called) / calls.length) {
      const by = rnd.pick(open().filter((c) => c.busy && !c.todo.length));
      if (!by) break;
      const c = calls[called++];
      Object.assign(c, { parent: by.name, project: by.project, task: by.task, opened: true });
      by.todo.unshift((x, voice) => x.command(voice, c.name, (text) => `${c.account === 'gemini' ? 'agy' : 'claude'} -p '${text}'`));
    }
    if (trouble[next] && share > trouble[next][0]) {
      const [, what, happens] = trouble[next++];
      event(what);
      try {
        await happens();
      } catch (err) {
        if (work.signal.aborted) throw err;
        wrong.push({ what: `${what}: ${err.message}`, chat: '', message: null, at: Date.now() });
      }
    } else if (views.at(-1).project !== undefined) {
      // On each map in turn: a chat opens at the side and stays; one looks at all of it; a chat opens, then the map is moved.
      const onMap = typeof views.at(-1).project === 'number';
      const does = onMap ? ['open', 'fit', 'move'][(Math.floor(second / 12) + 2 * Math.floor(second / 60)) % 3] : 'move';
      if (second % 12 === 0) await look([0, null, 1, 'home', 2][(second / 12) % 5]);
      else if (onMap && does !== 'fit' && second % 12 === 2) await openOne();
      else if (does === 'fit' && second % 12 === 2) await app.page('fit()');
      else if (does === 'move' && second % 12 === 5) void moveIt();
      else if (second % 12 === 11) await app.page('shut()');
    }
    await wait(1_000);
  }

  event('The work ends');
  result.to = Date.now();
  await take();
  views.push({ at: Date.now(), project: undefined });
  world.closing = true;
  const quiet = () => [...played.chats.values()].every((c) => !c.busy) && [...app.chats.values()].every((c) => !['working', 'starting', 'waiting_for_chat'].includes(c.state));
  await until('every chat ends its turn', 120_000, quiet);
  // Once more a word from the user to each: what still waits for a chat is read with it. A few run agents, which stay on the
  // map when they are done.
  const trees = [...open().filter((_, i) => i % 3 === 0), ...of('terminal').filter((c) => !c.closed).slice(0, 5)];
  world.lastTree = new Map(trees.map((c, i) => [c.name, Math.min(UNDER_ONE, i % 4 === 1 ? 12 : rnd.int(1, 6))]));
  for (const c of open()) {
    if (c.account === limits.name) c.moved = 'work';
    await userWrites(c, 'one last thing');
  }
  await wait(5_000);
  await until('every chat ends its last turn', 120_000, () => !world.lastTree.size && quiet());
  await until('no message waits', 30_000, () => ![...app.messages.values()].some((m) => m.status === 'queued' && ['ask', 'tell', 'user'].includes(m.kind) && !stoppedName(m.to)));
  await wait(3_000);
  timers.forEach(clearInterval);
  await brake();
  result.dbEnd = dbBytes();

  say('Comparing the app with what was played');
  result.wrong = wrong;
  const glued = (played.glued = cutFile && gluedLine(cutFile));
  if (glued) {
    say(`  Nobody can read the ${glued.order ? 'order' : 'line'} that ${glued.chat} got at ${new Date(glued.at).toTimeString().slice(0, 8)}: it follows the cut`);
    const lines = await app.wholeTranscript(app.chatNamed(glued.chat)[0].id);
    if (!lines.some(({ item }) => item.type === 'note' && item.text.startsWith('The app could not read part of what'))) wrong.push({ what: 'does not say that a part could not be read', chat: glued.chat, message: null, at: glued.at });
  }
  wrong.push(...messagesAreRight(played, app, await app.allMessages(), result));
  wrong.push(...chatsAreRight(played, app, tasks));
  for (const project of app.projects.keys()) {
    await look(project);
    wrong.push(...mapIsRight(played, project, await app.page(`map(${project})`)));
  }
  await look(null);
  wrong.push(...allIsRight(played, app, await app.page('far()')));
  await look('home');
  const home = await app.page('home()');
  if (!home || home.length) wrong.push({ what: `on Home: ${home ? `"${home.join('", "')}" stand as at work` : 'the page did not come'} while nobody is at work`, chat: 'Home', message: null, at: Date.now() });
  await look(0);
  await app.order('picture', { file: at('map.png') });

  say(`Nothing happens for ${want.idle} s`);
  app.probe.write('rest\n');
  await app.page('frames(false)');
  const calm = await app.measure([]);
  await wait(want.idle * 1000);
  const after = await app.measure([]);
  result.idle = { engine: load(calm, after, 'engine'), window: load(calm, after, 'window') };

  say('The app starts again with this database');
  await app.stop();
  result.restartMs = await app.start();
  result.restartEngineMs = app.starts.at(-1).ready - app.starts.at(-1).from;
  await wait(5_000);
  const again = chatsAreRight(played, app, tasks, true);
  for (const project of app.projects.keys()) {
    await look(project);
    again.push(...mapIsRight(played, project, await app.page(`map(${project})`)));
  }
  wrong.push(...again.map((w) => ({ ...w, what: `after a new start: ${w.what}` })));
  return result;
}
const stoppedName = (id) => played.chats.get(app.chats.get(id)?.name)?.stopped;
const dbBytes = () => ['', '-wal'].reduce((n, end) => n + (fs.statSync(at(`data/orchestrator.db${end}`), { throwIfNoEntry: false })?.size ?? 0), 0);

// Ends every process that this test started, and says so.
async function end() {
  clearInterval(own);
  await app.stop().catch(() => {});
  for (const c of played.chats.values()) c.terminal?.kill('SIGKILL');
  clis?.close();
  app.close();
  await sleep(1_000);
  const left = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', maxBuffer: 1 << 28 })
    .split('\n')
    .flatMap((l) => /^\s*(\d+)\s+(.*)$/.exec(l) ?? [])
    .flatMap((x, i, all) => (i % 3 === 0 ? [{ pid: Number(all[i + 1]), command: all[i + 2] }] : []))
    .filter((p) => p.pid !== process.pid && (p.command.includes(run) || (everyPid.has(p.pid) && /claude|agy|Electron/.test(p.command))));
  for (const p of left) process.kill(p.pid, 'SIGKILL');
  say(`Ended every process it started (${everyPid.size} CLIs and the app${left.length ? `; ${left.length} only by force` : ''}).`);
  fs.closeSync(folders.log);
  if (o.keep) say(`Kept: ${run}`);
  else fs.rmSync(run, { recursive: true, force: true });
}
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => work.abort(new Gone(`${s} stopped the test.`)));
for (const e of ['uncaughtException', 'unhandledRejection']) process.on(e, (err) => err instanceof Gone || work.abort(err)); // still ends what it started

let code = 1;
try {
  const result = await play();
  const report = results({ ...result, played, app, samples, views, moves, faults, lag, window, opened });
  code = print(report) ? 0 : 1;
  const out = path.resolve(o.out ?? path.join(ROOT, 'out', `load-${new Date().toISOString().slice(0, 19).replaceAll(':', '-')}.json`));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify(report, (_, v) => (v === Infinity ? 'never' : v), 1)}\n`);
  say(`All numbers: ${out}`);
} catch (err) {
  const why = work.signal.reason ?? err;
  console.error(why instanceof Gone ? why.message : why);
  for (const f of faults.slice(0, 10)) console.error(f);
} finally {
  await end();
}
process.exit(code);
