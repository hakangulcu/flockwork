// One played day of the engine: node day.mjs <build> <number> <record file> <empty folder> <answers of git>
// The number is the seed. A day has a theme, so that together the days come everywhere; each has a restart in the middle,
// by a quit or because the app dies. The world is made up (room.mjs, clis.mjs), but for git, SQLite and the files. It uses
// only what the rest of the app uses of the engine too, so it also plays on an engine that was taken apart.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { duplexPair } from 'node:stream';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { Cli, FakeScreen, MODELS, PNG, Session } from './clis.mjs';
import { Recorder, parsed, sorted } from './record.mjs';
import { answers, clock, engineStarts, enter, files, git, luckOf, outcome, pass, processes, settle, sleep } from './room.mjs';

const [build, number, recordFile, root, gitFile] = process.argv.slice(2);
const seed = Number(number);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const STEPS_A_DAY = 110;
const dir = (name) => path.join(root, name);
const home = dir('home');
const data = dir('data');
const bin = dir('bin');

const LOCAL = { kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', contextWindow: 65_536, maxConcurrent: 1, defaultModel: 'qwen' };
const ACCOUNTS = [
  { name: 'Work', provider: 'claude', configDir: null, look: { color: 'blue', icon: 'briefcase' } },
  { name: 'Personal', provider: 'claude', configDir: '~/.claude-personal', look: { color: 'orange', icon: 'person' } },
  { name: 'Spare', provider: 'claude', configDir: '~/.claude-spare', look: { color: 'purple', icon: 'star' } },
  { name: 'Gem', provider: 'gemini', configDir: null, look: { color: 'green', icon: 'star' } },
  { name: 'Gem Two', provider: 'gemini', configDir: '~/.gemini-two', look: { color: 'teal', icon: 'diamond' } },
  { name: 'Mac', provider: 'local', configDir: '~/.claude-local-mac', look: { color: 'gray', icon: 'server' }, local: LOCAL },
];
const THEMES = ['work', 'limits', 'tasks', 'outside', 'accounts', 'walls', 'screens', 'local'];
const theme = THEMES[seed % THEMES.length];

/* ---------- the house ---------- */

function furnish() {
  for (const d of [home, data, bin, dir('code')]) fs.mkdirSync(d, { recursive: true });
  for (const cli of ['claude', 'agy']) fs.writeFileSync(path.join(bin, cli), '', { mode: 0o755 });
  for (const d of ['.claude/sessions', '.claude/projects', '.claude/skills/one', '.claude-personal/projects', '.claude-spare/projects', '.claude-local-mac', '.gemini/config', '.gemini/antigravity-cli/brain', '.gemini-two/.gemini/antigravity-cli/brain', 'notes']) fs.mkdirSync(path.join(home, d), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude/settings.json'), '{"model":"opus"}\n');
  fs.writeFileSync(path.join(home, '.claude/CLAUDE.md'), 'Be kind.\n');
  fs.writeFileSync(path.join(data, 'accounts.json'), JSON.stringify(ACCOUNTS, null, 2));
  git(root, 'init', '--quiet', '--bare', '-b', 'main', dir('origin.git'));
  for (const name of ['demo', 'solo', 'third']) {
    const repo = dir(`code/${name}`);
    fs.mkdirSync(repo);
    git(repo, 'init', '--quiet', '-b', 'main');
    fs.mkdirSync(path.join(repo, 'src'));
    fs.writeFileSync(path.join(repo, 'README.md'), `${name}\n`);
    fs.writeFileSync(path.join(repo, 'src/parser.js'), 'one\ntwo\nthree\n');
    fs.writeFileSync(path.join(repo, '.gitignore'), 'out/\n.env.local\n');
    fs.writeFileSync(path.join(repo, '.env.local'), 'A=1\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '--quiet', '-m', 'first');
  }
  git(dir('code/demo'), 'remote', 'add', 'origin', dir('origin.git'));
  git(dir('code/demo'), 'push', '--quiet', '-u', 'origin', 'main');
}

/* ---------- one start of the engine ---------- */

class Life {
  over = false;
  clis = [];
  turns = new Map();
  asks = []; // what waits for the user
  signedOut = new Set();
  missing = new Set(); // accounts whose CLI is not there
  constructor(world, no) {
    Object.assign(this, { world, no });
  }
  say(where, what = null) {
    if (this.over) return;
    if (what === null) record.say('cli', where);
    else record.say(where, what);
  }
  luck(...what) {
    return luckOf(seed, this.no, ...what);
  }
  count(name) {
    this.turns.set(name, (this.turns.get(name) ?? 0) + 1);
    return this.turns.get(name);
  }

  adapter(provider) {
    const { world } = this;
    const real = provider === 'claude' ? code.createClaudeAdapter({ home, command: 'false' }) : provider === 'gemini' ? code.createGeminiAdapter({ home, command: 'false' }) : null;
    const reads = {};
    for (const k of ['listExisting', 'openElsewhereIds', 'openSessions', 'openSigns', 'openSince', 'describeSession', 'peerLines', 'outsideStatus', 'sessionFile', 'readTranscript']) if (real?.[k]) reads[k] = real[k].bind(real);
    return {
      listExisting: async () => [],
      ...reads,
      provider,
      probe: (account) => this.probe(account),
      ...(provider === 'local' ? { probeUrl: async (kind, url) => ({ reachable: !url.includes('9999'), models: MODELS.local, error: url.includes('9999') ? 'no answer' : null }) } : { readLimits: (account, o) => this.limits(account, o?.signal) }),
      signIn: (account, o) => this.signIn(account, o),
      signOut: async (account) => {
        this.say('cli', `${account.name}: sign out`);
        await sleep(500);
        if (this.luck('sign out', account.name, clock.now()).chance(0.2)) throw new Error('sign-out failed');
        this.signedOut.add(account.name);
      },
      start: (options) => this.start(options),
    };
  }
  async probe(account) {
    const luck = this.luck('probe', account.name, this.count(`probe ${account.name}`));
    await sleep(luck.ms(900));
    if (luck.chance(0.04)) throw new Error('the check broke');
    const signedIn = luck.chance(0.04) ? null : !this.signedOut.has(account.name);
    return {
      installed: !this.missing.has(account.name), signedIn, plan: 'max', email: `${account.name.toLowerCase().replace(' ', '.')}@example.com`, orgName: account.provider === 'claude' ? 'Test Org' : null,
      loginExpiresAt: account.name === 'Spare' ? clock.iso(clock.now() + 2 * DAY) : null,
      models: signedIn ? MODELS[account.provider].map((id) => ({ id, label: id, efforts: account.provider === 'claude' ? ['low', 'medium', 'high', 'max'] : account.provider === 'gemini' ? ['low', 'high'] : [], contextWindow: account.provider === 'local' ? 65_536 : 200_000 })) : [],
      cliVersion: '1.0.0', testedVersion: account.name !== 'Spare',
      ...(account.provider === 'local' ? { localStatus: { reachable: !this.world.localDown, loadedModels: [{ name: 'qwen', contextLength: 65_536 }], error: this.world.localDown ? 'no answer' : null } } : {}),
    };
  }
  async limits(account, signal) {
    const luck = this.luck('read', account.name, this.count(`read ${account.name}`));
    await sleep(luck.ms(luck.chance(0.2) ? 9_000 : 1_500));
    if (luck.chance(0.05)) return new Promise((resolve) => signal?.addEventListener('abort', () => resolve(null)));
    if (luck.chance(0.05)) throw new Error('usage failed');
    if (luck.chance(0.05)) return null;
    if (account.provider === 'gemini' && account.name !== 'Gem') return 'unsupported';
    const full = this.world.fullness(account.name);
    const at = (usedPct, until) => ({ usedPct, resetsAt: until ? clock.iso(until) : null });
    const room = (days) => at(luck.ms(95), clock.now() + days * DAY);
    return {
      fiveHour: full && !full.model ? at(100, full.says === 'when' ? full.until : null) : room(0.1),
      weekly: room(3),
      ...(account.provider === 'claude' ? { models: { [full?.model ?? 'opus']: full?.model ? at(100, full.until) : room(3) } } : {}),
    };
  }
  async signIn(account, { method, screen } = {}) {
    this.say('cli', `${account.name}: sign in ${method ?? ''} ${JSON.stringify(screen ?? null)}`);
    const luck = this.luck('sign in', account.name, this.count(`sign in ${account.name}`));
    await sleep(luck.ms(500));
    if (luck.chance(0.1)) throw new Error('no login here');
    const s = new FakeScreen(screen, (line) => this.say('cli', `${account.name} signs in: ${line}`));
    let end;
    const done = new Promise((r) => (end = r));
    const pid = processes.add({ command: `${account.provider} auth login`, ppid: process.pid, onSignal: () => (end({ code: null, signal: 15 }), true) });
    void (async () => {
      await sleep(1_000);
      s.draw('Open https://accounts.google.com/o/oauth2/auth?prompt=consent&x=1\r\n');
      await sleep(5_000 + luck.ms(40_000));
      if (luck.chance(0.25)) return; // nobody goes on there
      if (luck.chance(0.8)) this.signedOut.delete(account.name);
      processes.drop(pid);
      end({ code: 0 });
    })();
    return { pid, screen: s, done, cancel: async () => (this.say('cli', `${account.name}: sign-in cancelled`), processes.drop(pid), end({ code: null, signal: 15 })) };
  }
  async start(options) {
    const name = /^You are "([^"]+)"/.exec(options.instructions)?.[1] ?? '?';
    this.say('cli', { start: name, ...Object.fromEntries(Object.entries(options).filter(([, v]) => typeof v !== 'function')), account: options.account.name });
    const luck = this.luck('start', name, this.count(`start ${name}`));
    await sleep(luck.ms(800));
    if (luck.chance(0.02)) throw new Error('spawn failed');
    if (options.resumeSessionId && luck.chance(options.forkSession ? 0.12 : 0.04)) throw Object.assign(new Error('No conversation found with that session ID'), { code: 'SESSION_LOAD_FAILED' });
    const cli = new Cli(this, name, options);
    this.clis.push(cli);
    if (cli.screen) void cli.opens();
    return cli;
  }
}

/* ---------- the world ---------- */

// What the user and the chats know of the app, kept from its events as a window does. To ask the engine each time would cost
// a third of the day.
class Seen {
  all = {};
  see(e) {
    const { all } = this;
    if (e.type === 'snapshot') {
      for (const k of ['accounts', 'removedAccounts', 'projects', 'tasks', 'chats', 'removedChats', 'messages']) all[k] = new Map(e.state[k].map((x) => [x.id, x]));
    } else if (e.type === 'account') {
      all.accounts.set(e.account.id, e.account);
      all.removedAccounts.delete(e.account.id);
    } else if (e.type === 'account_removed') {
      all.accounts.delete(e.accountId);
      all.removedAccounts.set(e.accountId, { id: e.accountId });
    } else if (e.type === 'project') {
      if (!e.project.removedAt) return void all.projects.set(e.project.id, e.project);
      for (const k of ['projects', 'tasks', 'chats']) for (const [id, x] of all[k]) if ((x.projectId ?? id) === e.project.id) all[k].delete(id);
    } else if (e.type === 'task') all.tasks.set(e.task.id, e.task);
    else if (e.type === 'chat') {
      const gone = e.chat.removedAt || e.chat.leftAt;
      all[gone ? 'chats' : 'removedChats'].delete(e.chat.id);
      all[gone ? 'removedChats' : 'chats'].set(e.chat.id, e.chat);
    } else if (e.type === 'message') all.messages.set(e.message.id, e.message);
  }
  get state() {
    return Object.fromEntries(Object.entries(this.all).map(([k, v]) => [k, [...v.values()]]));
  }
}

class World {
  home = home;
  accountNames = ACCOUNTS.map((a) => a.name);
  full = new Map(); // account -> what it says when it is full, until when, for which model
  terminals = [];
  counts = new Map();
  commands = 0;
  lives = 0;
  localDown = false;
  refuses = 0; // until then the user refuses all that is asked, at once
  worktrees = [];
  views = [1, 2].map((n) => ({ behind: 0, send: (e) => this.life.say('view', { view: n, ...e }), waiting: () => this.views[n - 1].behind }));

  count(what) {
    this.counts.set(what, (this.counts.get(what) ?? 0) + 1);
    return this.counts.get(what);
  }
  // An id as a CLI makes one, the same in each build.
  id(what) {
    const luck = luckOf(seed, 'id', what, this.count(`id ${what}`));
    const hex = Array.from({ length: 32 }, () => luck.ms(16).toString(16)).join('');
    return what === 'session' ? `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20)}` : `${what}_${this.count(`id ${what}`)}${hex.slice(0, 3)}`;
  }
  get state() {
    return this.seen.state;
  }
  chat(name) {
    return this.state.chats.find((c) => c.name === name);
  }
  get own() {
    return this.state.chats.filter((c) => !c.found);
  }
  // Those that can work: not in a done task, not only shown.
  get awake() {
    const { tasks, chats } = this.state;
    return chats.filter((c) => !c.found && !c.openElsewhere && (!c.taskId || tasks.find((t) => t.id === c.taskId)?.status === 'open'));
  }
  // The name of another chat, and of one that this one manages.
  other(luck, id) {
    if (luck.chance(0.02)) return 'nobody';
    const all = this.state.chats.filter((c) => c.id !== id);
    return (luck.pick(luck.chance(0.85) ? this.awake.filter((c) => c.id !== id) : all) ?? all[0])?.name ?? 'nobody';
  }
  kid(luck, id) {
    const mine = this.own.filter((c) => c.parentId === id);
    return (luck.chance(0.9) && (mine.find((c) => c.state === 'working') ?? luck.pick(mine))?.name) || this.other(luck, id);
  }
  taskName(luck) {
    const { tasks } = this.state;
    const t = luck.pick(tasks);
    return t ? (luck.chance(0.5) ? t.name : t.id) : 'none';
  }
  account(name) {
    return this.state.accounts.find((a) => a.name === name)?.id ?? 'gone';
  }
  fullness(account, model) {
    const f = this.full.get(account);
    if (!f || f.until <= clock.now()) return null;
    return f.model && model && !model.includes(f.model) ? null : f;
  }

  // A chat asks the user, who answers later, or at once when nothing is allowed now.
  asked(life, ask) {
    life.asks.push(ask);
    if (this.refuses > clock.now()) void sleep(1_500).then(() => life.asks.includes(ask) && (life.asks.splice(life.asks.indexOf(ask), 1), this.answer(ask, false)));
  }
  answers(luck) {
    const ask = this.life.asks.splice(luck.ms(this.life.asks.length), 1)[0];
    if (ask) void this.answer(ask, luck.chance(0.6));
  }
  answer({ chatId, requestId, question }, yes) {
    return this.cmd(question ? { type: 'answer_question', chatId, requestId, answers: yes ? { 'Which one?': 'This' } : null } : { type: 'answer_permission', chatId, requestId, allow: yes });
  }

  /* what goes in */

  async cmd(body, view = 0) {
    const no = ++this.commands;
    const { life } = this;
    life.say('step', `> ${no} ${JSON.stringify(body)}`);
    try {
      const reply = await this.engine.handleCommand({ id: `c${no}`, ...body }, this.views[view]);
      if (!life.over) record.say('reply', `${no} ${body.type}: ${JSON.stringify(sorted(reply ?? null))}`);
      return reply;
    } catch (err) {
      if (!life.over) record.say('reply', `${no} ${body.type} fails: ${err.message}`);
      return null;
    }
  }
  // An MCP call as a CLI makes it, over a connection that is only in memory. gives: the CLI gives up after this long.
  async call(life, name, mcp, tool, args, { progress, gives } = {}) {
    const no = ++this.commands;
    const url = new URL(mcp.url);
    const stop = new AbortController();
    const post = (body) =>
      new Promise((resolve, reject) => {
        const [mine, engines] = duplexPair();
        life.server.emit('connection', engines);
        const req = http.request({ createConnection: () => mine, method: 'POST', path: url.pathname, signal: stop.signal, headers: { ...mcp.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' } }, (res) => {
          let text = '';
          res.on('data', (d) => (text += d));
          res.on('end', () => resolve(text));
          res.on('error', reject);
        });
        req.on('error', reject);
        req.end(JSON.stringify(body));
      });
    if (gives !== undefined) void sleep(gives).then(() => (luckOf(seed, 'gives', no).chance(0.5) ? stop.abort() : void post({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: no } }).catch(() => {})));
    let out;
    try {
      const text = await post({ jsonrpc: '2.0', id: no, method: 'tools/call', params: { name: tool, arguments: args, ...(progress ? { _meta: { progressToken: no } } : {}) } });
      const told = text.startsWith('{') ? [JSON.parse(text)] : [...text.matchAll(/^data: (.*)$/gm)].map((m) => JSON.parse(m[1]));
      const { result, error } = told.find((m) => m.id !== undefined) ?? {};
      out = result ? { text: result.content.map((c) => c.text).join('\n'), isError: !!result.isError, progress: told.length - 1 } : { text: `error ${JSON.stringify(error ?? text)}`, isError: true, progress: 0 };
    } catch (err) {
      out = { text: `(${stop.signal.aborted ? 'the CLI gave up' : `BUG: ${err.stack}`})`, isError: true, progress: 0 };
    }
    if (life.over) return null;
    record.say('tool', `${no} ${tool} of ${name} ${JSON.stringify(args)}${out.progress ? ` (told ${out.progress} times that it waits)` : ''} ${out.isError ? 'fails' : 'returns'}: ${out.text}`);
    await sleep(1); // so that nothing hangs on who hears first within one moment
    return out;
  }

  /* a CLI that a command of a chat runs, or that is open in a terminal */

  terminal(luck, { command = 'claude', gemini = command.startsWith('agy'), cwd, account = 'Work', tty = 'ttys001', ppid = 1, headless = false, sid = this.id('session'), group } = {}) {
    const entry = ACCOUNTS.find((a) => a.name === account);
    const at = gemini ? (entry.provider === 'gemini' && entry.configDir ? path.join(home, '.gemini-two') : home) : entry.provider === 'claude' && entry.configDir ? path.join(home, entry.configDir.slice(2)) : path.join(home, '.claude');
    const pid = processes.add({ command, tty: headless ? null : tty, ppid, group });
    const p = processes.all.get(pid);
    const session = new Session(this, gemini ? 'gemini' : 'claude', at, cwd, sid);
    const lock = path.join(at, '.gemini/antigravity-cli/presence', `${sid}.lock`);
    const says = (status) => {
      if (gemini) return;
      files.write(path.join(at, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId: t.session.id, cwd, procStart: p.startedAt, kind: 'interactive', entrypoint: headless ? 'sdk-cli' : luck.chance(0.1) ? 'claude-desktop' : 'cli', status, updatedAt: clock.now() }));
    };
    const t = {
      pid, cwd, gemini, session, says, at, headless, open: true,
      close: () => {
        t.open = false;
        processes.drop(pid);
        if (!gemini) fs.rmSync(path.join(at, 'sessions', `${pid}.json`), { force: true });
      },
      goTo: (id) => {
        t.session = new Session(this, gemini ? 'gemini' : 'claude', at, cwd, id);
        says('idle');
      },
    };
    if (gemini) {
      files.write(lock, '');
      Object.assign(p, { cwd, files: [lock] });
    }
    says('idle');
    this.terminals.push(t);
    return t;
  }
  // A chat's command runs another CLI for one prompt.
  async runs(cli, luck) {
    const gemini = luck.chance(0.4);
    const sid = this.id('session');
    const asks = `Look at part ${this.count('part')} of the parser and say what it does.`;
    const command = gemini ? `agy --conversation ${sid} -p "${asks}"` : `claude -p "${asks}" --session-id ${sid}`;
    const callId = this.id('call');
    cli.item({ type: 'tool_call', callId, name: 'Bash', input: { command }, subagentOf: null });
    const t = this.terminal(luck, { command, cwd: cli.options.cwd, account: gemini ? 'Gem' : 'Work', headless: true, ppid: cli.pid, sid, group: cli.pid });
    t.session.user(asks);
    t.says('busy');
    await sleep(8_000 + luck.ms(20_000));
    t.session.says('It parses.');
    t.close();
    cli.item({ type: 'tool_result', callId, ok: true, text: 'It parses.' });
    if (luck.chance(0.4)) {
      // The same one goes on, outside the chat's turn.
      await sleep(luck.ms(5_000));
    }
  }

  /* its days */

  async boot() {
    const life = new Life(this, ++this.lives);
    this.life = life;
    engineStarts();
    const hidden = (store) => new Set([...code.parseHiddenAccounts(store.setting('hiddenAccounts')), ...code.parseRemovedAccounts(store.setting('removedAccounts')).map((r) => code.normalizedAccountKey(r, home))]);
    const store = new code.Store(data);
    this.store = store;
    const luck = life.luck('options');
    this.engine = life.engine = new code.Engine({
      store,
      adapters: { claude: life.adapter('claude'), gemini: life.adapter('gemini'), local: life.adapter('local') },
      accounts: code.loadAccountEntries(data, home, process.env.PATH, hidden(store)),
      accountsFile: path.join(data, 'accounts.json'),
      saveAccount: (entry) => code.updateAccountEntry(data, entry),
      addAccountEntry: (entry) => code.addAccountEntry(data, entry, home),
      removeAccountEntry: (entry) => code.removeAccountEntry(data, entry, home),
      rescanAccounts: (h) => code.loadAccountEntries(data, home, process.env.PATH, h),
      imagesDir: path.join(data, 'images'),
      worktreesDir: dir('worktrees'),
      home,
      log: (line) => life.say('log', line),
      askWaitMs: 60_000,
      geminiAskWaitMs: 25_000,
      askProgressMs: 20_000,
      quietMs: 90_000,
      quietCheckMs: 15_000,
      interruptMs: 3_000,
      stopTimeoutMs: 4_000,
      limitRetryMs: luck.pick([30_000, 120_000]),
      loopMessages: 6,
      limitsPoll: { intervalMs: 3 * MINUTE, afterTurnMs: 5_000, timeoutMs: 6_000 },
      mergeLook: { firstMs: 20_000, waitingMs: MINUTE, usualMs: 10 * MINUTE },
      openElsewhereCheckMs: 8_000,
      followPollMs: 5_000,
      authTimeoutMs: MINUTE,
    });
    life.server = http.createServer((req, res) => {
      const chatId = decodeURIComponent(req.url.split('/').pop());
      void code.handleMcpRequest(life.engine, chatId, req, res).catch((err) => life.say('log', `BUG: ${err.stack}`));
    });
    life.server.requestTimeout = life.server.headersTimeout = 0;
    this.seen = new Seen();
    const hears = (e) => (this.seen.see(e), life.say('window', e));
    hears({ type: 'snapshot', state: this.engine.snapshot() });
    this.engine.onEvent(hears);
    this.engine.setMcpBase('http://127.0.0.1:1');
    await outcome(this.engine.probeAccounts());
  }
  // The app ends, by a quit or because it dies, and starts again.
  async again(dies) {
    record.say('step', dies ? '--- the app dies' : '--- the app quits');
    const { life } = this;
    if (dies) {
      life.over = true;
      clock.stopAll();
      regular?.clear();
      processes.drop(process.pid);
      for (const p of processes.all.values()) if (p.ppid === process.pid) p.ppid = 1; // its CLIs are left
      // What runs in terminals goes on, but nothing of what they had planned.
    } else {
      await outcome(this.engine.shutdown());
      await settle();
      life.over = true;
      processes.drop(process.pid);
    }
    this.store.close();
    await pass(2_000);
  }
}

/* ---------- what happens ---------- */

const rules = (scope, more = {}) => ({ scope, allowedAccounts: null, allowedProviders: null, defaults: { accountId: null, model: null, effort: null }, mayPublish: null, localFirst: null, maxChatAgeMinutes: null, handover: null, text: '', ...more });
const idOf = (w, name) => w.chat(name)?.id ?? 'gone';
const openTasks = (w) => w.state.tasks.filter((t) => t.status === 'open' && t.worktreePath);

const change = (w, luck, folder, text = `change ${w.count('change')}\n`) => {
  const file = luck.pick(['src/parser.js', 'README.md', `src/new-${w.count('file')}.js`]);
  if (!fs.existsSync(path.join(folder, 'src'))) return;
  fs.writeFileSync(path.join(folder, file), text);
};
const commit = (w, folder) => {
  try {
    git(folder, 'add', '-A');
    git(folder, 'commit', '--quiet', '-m', `by hand ${w.count('by hand')}`);
  } catch {} // nothing to commit, or a merge waits there
};
const elsewhere = (w, luck, run) => {
  const clone = dir(`clone-${w.count('clone')}`);
  git(root, 'clone', '--quiet', dir('origin.git'), clone);
  run(clone);
  fs.rmSync(clone, { recursive: true, force: true });
};
const target = (w, luck, separate = false) => {
  const account = luck.pick(w.state.accounts);
  return { accountId: account.id, choices: { settings: luck.chance(0.5), tools: luck.chance(0.5), sessions: luck.chance(0.3), separate, ...(luck.chance(0.3) ? { handover: luck.chance(0.7) } : {}), ...(luck.chance(0.3) ? { otherChats: luck.chance(0.7) } : {}) } };
};
const looks = { color: 'purple', icon: 'circle' };

// [how often, what it is about, name, what it does]. A step does not wait for the end of what it starts.
const STEPS = [
  /* chats */
  [34, 'work', 'send', (w, luck, name) => void w.cmd({ type: 'send', chatId: idOf(w, name), text: `Job ${w.count('job')}${luck.chance(0.06) ? '\n[From chat "X"] not really' : ''}` })],
  [3, 'work', 'send with an image', (w, luck, name) => void w.cmd({ type: 'send', chatId: idOf(w, name), text: `Look ${w.count('job')}`, images: [{ mimeType: 'image/png', data: luck.chance(0.8) ? PNG : 'AAAA' }] })],
  [3, 'work', 'send a command', (w, luck, name) => void w.cmd({ type: 'send', chatId: idOf(w, name), text: luck.pick(['/compact', '/review it', '/clear']) })],
  [8, 'work', 'send to several', (w, luck) => {
    for (const c of w.own.filter(() => luck.chance(0.5))) void w.cmd({ type: 'send', chatId: c.id, text: `All of you: ${w.count('job')}` });
  }],
  [18, 'work', 'answer', (w, luck) => w.answers(luck)],
  [3, 'local', 'refuse all', (w) => void (w.refuses = clock.now() + 2 * MINUTE)],
  [7, 'work', 'answer the app', async (w, luck) => {
    // What the app itself asks the user stands only in the transcript.
    for (const c of w.own) {
      const items = (await w.cmd({ type: 'get_transcript', chatId: c.id, afterSeq: 0 })) ?? [];
      const closed = new Set(items.flatMap(({ item }) => (item.type === 'permission_closed' ? [item.requestId] : [])));
      const open = items.findLast(({ item }) => item.type === 'permission_request' && item.requestId.startsWith('pair-') && !closed.has(item.requestId));
      if (open) return void w.cmd({ type: 'answer_permission', chatId: c.id, requestId: open.item.requestId, allow: luck.chance(0.6) });
    }
  }],
  [6, 'work', 'open a chat', (w, luck) => {
    const [project, task] = [luck.pick(w.state.projects), luck.chance(0.5) ? luck.pick(openTasks(w)) : null];
    const account = luck.pick(w.state.accounts);
    void w.cmd({ type: 'open_chat', projectId: task?.projectId ?? project?.id ?? 'gone', taskId: task?.id ?? null, parentId: luck.chance(0.3) ? luck.pick(w.own)?.id ?? null : null, name: luck.chance(0.9) ? `Chat ${w.count('chat')}` : luck.pick(['A', 'user', 'x'.repeat(90)]), accountId: account?.id ?? 'gone', model: luck.chance(0.8) ? luck.pick(MODELS[account?.provider ?? 'claude']) : '', effort: luck.pick([null, 'low', 'max']), permissionMode: luck.pick(account?.provider === 'local' ? ['accept_edits', 'manual', 'auto'] : ['auto', 'auto', 'manual', 'accept_edits']), firstMessage: luck.chance(0.6) ? `Begin with ${w.count('job')}` : null, ...(luck.chance(0.4) ? { coder: true } : {}) });
  }],
  [6, 'work', 'stop', (w, luck, name) => {
    const chat = luck.pick(w.own.filter((c) => c.state === 'working')) ?? w.chat(name);
    // Also one that would start again with another model after its turn.
    if (chat && luck.chance(0.35)) void w.cmd({ type: 'set_model', chatId: chat.id, model: luck.pick(Object.values(MODELS).find((all) => all.includes(chat.model)) ?? ['opus']) });
    void sleep(luck.ms(2_000)).then(() => w.cmd({ type: 'stop_chat', chatId: chat?.id ?? 'gone' }));
    if (luck.chance(0.5)) void sleep(8_000).then(() => w.cmd({ type: 'send', chatId: chat?.id ?? 'gone', text: `Go on with ${w.count('job')}` }));
  }],
  [6, 'work', 'restart', (w, luck, name) => void w.cmd({ type: 'restart_chat', chatId: luck.pick(w.own.filter((c) => ['stopped', 'crashed'].includes(c.state)))?.id ?? idOf(w, name) })],
  [2, 'work', 'remove', (w, luck) => void w.cmd({ type: 'remove_chat', chatId: luck.pick(luck.chance(0.7) ? w.state.chats : w.state.removedChats)?.id ?? 'gone' })],
  [7, 'work', 'settings', (w, luck, name) => {
    const chatId = idOf(w, name);
    const p = w.state.accounts.find((a) => a.id === w.chat(name)?.accountId)?.provider ?? 'claude';
    void w.cmd(luck.pick([{ type: 'set_model', chatId, model: luck.pick(MODELS[p]), ...(luck.chance(0.4) ? { resume: true } : {}) }, { type: 'set_effort', chatId, effort: luck.pick(['low', 'medium', 'max']) }, { type: 'set_permission_mode', chatId, mode: luck.pick(['auto', 'accept_edits', 'manual']) }]));
  }],
  [2, 'work', 'read', (w, _l, name) => void w.cmd({ type: 'mark_read', chatId: idOf(w, name) })],
  [4, 'work', 'close a need', (w, luck) => {
    const chat = luck.pick(w.own.filter((c) => c.needs?.length));
    if (chat) void w.cmd({ type: 'close_need', chatId: chat.id, needId: chat.needs[0].id });
  }],
  [6, 'work', 'shell', (w, luck, name) => {
    const chatId = idOf(w, name);
    void w.cmd({ type: 'run_shell', chatId, command: luck.pick(['echo hello', 'echo a; warn b; exit 2', 'print 900', 'sleep 40; echo late', 'deaf; sleep 90', 'leave 5; echo gone on', 'nothing', '']) });
    if (luck.chance(0.5)) void sleep(luck.ms(20_000)).then(() => w.cmd({ type: 'stop_shell', chatId }));
  }],
  [2, 'work', 'end the shell', (w, luck) => void w.cmd({ type: 'stop_shell', chatId: luck.pick(w.own)?.id ?? 'gone' })],
  [5, 'work', 'look back', (w, luck, name) => {
    const { messages } = w.state;
    void w.cmd({ type: 'get_messages', beforeId: luck.pick([null, messages.at(-1)?.id ?? null]), limit: 5 });
    void w.cmd({ type: 'get_transcript', chatId: idOf(w, name), afterSeq: 3 });
    void w.cmd({ type: 'get_trail', of: luck.chance(0.5) && messages.length ? { messageId: luck.pick(messages).id } : { chatId: idOf(w, name) } });
    void w.cmd({ type: 'hello' });
  }],
  [1, 'work', 'an image', async (w, luck, name) => {
    const image = ((await w.cmd({ type: 'get_transcript', chatId: idOf(w, name), afterSeq: 0 })) ?? []).flatMap(({ item }) => item.images ?? [])[0];
    void w.cmd({ type: 'get_image', imageId: image?.id ?? 'none' });
  }],
  [4, 'work', 'hand over', (w, luck, name) => void w.cmd({ type: 'hand_over_master', fromChatId: luck.pick(w.own.filter((c) => w.own.some((k) => k.parentId === c.id)))?.id ?? idOf(w, name), toChatId: luck.pick(w.own)?.id ?? 'gone' })],
  [3, 'work', 'fresh', (w, _l, name) => void w.cmd({ type: 'start_fresh_chat', chatId: idOf(w, name) })],
  [2, 'work', 'loop brake', (w, luck) => void w.cmd({ type: 'set_loop_brake', on: luck.chance(0.6) })],
  [1, 'work', 'the Mac sleeps', (w, luck) => clock.sleeps(luck.pick([MINUTE, 30 * MINUTE]))],
  /* limits */
  [5, 'limits', 'fill', (w, luck) => {
    const account = luck.pick(['Work', 'Work', 'Personal', 'Spare', 'Gem']);
    w.full.set(account, { until: clock.now() + luck.pick([5_000, 60_000, 10 * MINUTE, 60 * MINUTE]), says: luck.pick(['when', 'when', 'nothing', 'past']), model: account !== 'Gem' && luck.chance(0.35) ? luck.pick(['sonnet', 'opus']) : null });
  }],
  [3, 'limits', 'free', (w, luck) => void w.full.delete(luck.pick(w.accountNames))],
  [4, 'limits', 'rules for a limit', (w, luck) => void w.cmd({ type: 'set_rules', rules: rules({ level: 'app' }, { handover: { mode: luck.pick(['order', 'most_weekly', 'off']), accounts: w.state.accounts.filter(() => luck.chance(0.7)).map((a) => a.id) } }) })],
  [7, 'limits', 'move', (w, luck, name) => void w.cmd({ type: 'move_chat_account', chatId: idOf(w, name), accountId: w.account(luck.pick(w.accountNames)) })],
  [3, 'limits', 'move a Gemini chat', (w, luck) => {
    const chat = luck.pick(w.awake.filter((c) => MODELS.gemini.includes(c.model)));
    const from = w.state.accounts.find((a) => a.id === chat?.accountId)?.name;
    if (chat) void w.cmd({ type: 'move_chat_account', chatId: chat.id, accountId: w.account(from === 'Gem' ? 'Gem Two' : 'Gem') });
  }],
  /* tasks */
  [4, 'tasks', 'make a task', (w, luck) => void w.cmd({ type: 'create_task', projectId: luck.pick(w.state.projects)?.id ?? 'gone', name: luck.chance(0.9) ? `Work ${w.count('work')}` : 'fix', ...(luck.chance(0.1) ? { baseBranch: 'nothing' } : {}) })],
  [5, 'tasks', 'start a suggested task', (w, luck) => void w.cmd({ type: 'start_suggested_task', taskId: (luck.pick(w.state.tasks.filter((t) => t.status === 'suggested')) ?? luck.pick(w.state.tasks))?.id ?? 'gone' })],
  [1, 'tasks', 'dismiss a task', (w, luck) => void w.cmd({ type: 'dismiss_task', taskId: (luck.pick(w.state.tasks.filter((t) => t.status === 'suggested')) ?? luck.pick(w.state.tasks))?.id ?? 'gone' })],
  [4, 'tasks', 'finish a task', async (w, luck) => {
    const task = luck.pick(openTasks(w));
    if (!task) return;
    const r = await w.cmd({ type: 'finish_task', taskId: task.id });
    if (!r || r.removed || luck.chance(0.3)) return;
    await sleep(2_000);
    if (r.ignored.length) await w.cmd({ type: 'finish_task', taskId: task.id, deleteIgnored: { entries: r.ignored, listedAt: r.checkedAt } });
    else if (luck.chance(0.6)) await w.cmd({ type: 'finish_task', taskId: task.id, anyway: true });
  }],
  [5, 'tasks', 'open a task again', (w, luck) => void w.cmd({ type: 'reopen_task', taskId: (luck.pick(w.state.tasks.filter((t) => t.status === 'done')) ?? luck.pick(w.state.tasks))?.id ?? 'gone' })],
  [11, 'tasks', 'merge', async (w, luck) => {
    const task = luck.pick(openTasks(w));
    const state = task && (await w.cmd({ type: 'get_merge', taskId: task.id }));
    if (!state) return;
    const changes = await w.cmd({ type: 'get_merge_changes', taskId: task.id, at: state.at });
    if (changes?.files[0]) await w.cmd({ type: 'get_merge_diff', taskId: task.id, at: state.at, path: changes.files[0].path });
    void w.cmd({ type: state.way === 'push' ? 'push_task' : 'merge_task', taskId: task.id, at: state.at });
    if (luck.chance(0.15)) void sleep(luck.ms(1_500)).then(() => w.cmd({ type: 'cancel_merge', taskId: task.id }));
  }],
  [5, 'tasks', 'ask the coder', (w, luck) => void w.cmd({ type: 'ask_coder', taskId: luck.pick(openTasks(w))?.id ?? 'gone', job: luck.pick(['commit', 'merge', 'pull']) })],
  [8, 'tasks', 'work by hand', (w, luck) => {
    const folder = luck.pick(openTasks(w))?.worktreePath;
    if (!folder || !fs.existsSync(folder)) return;
    change(w, luck, folder);
    if (luck.chance(0.75)) commit(w, folder);
    if (luck.chance(0.2)) fs.writeFileSync(path.join(folder, '.env.local'), 'A=2\n');
  }],
  [4, 'tasks', 'work on the base', (w, luck) => {
    if (luck.chance(0.5)) return elsewhere(w, luck, (c) => (change(w, luck, c), commit(w, c), git(c, 'push', '--quiet', 'origin', 'HEAD:main')));
    change(w, luck, dir('code/solo'));
    if (luck.chance(0.8)) commit(w, dir('code/solo'));
  }],
  [5, 'tasks', 'merged on the remote', (w, luck) => elsewhere(w, luck, (c) => {
    const branches = git(c, 'branch', '-r', '--format=%(refname:short)').split('\n').filter((b) => b.startsWith('origin/task/'));
    if (!branches.length) return;
    try {
      git(c, 'merge', '--quiet', ...(luck.chance(0.5) ? ['--no-ff', '--no-edit'] : ['--squash']), luck.pick(branches));
      git(c, 'commit', '--quiet', '--allow-empty', '-m', 'merged there');
    } catch {}
    try {
      git(c, 'push', '--quiet', 'origin', 'HEAD:main');
    } catch {}
  })],
  [1, 'tasks', 'stop a task', (w, luck) => void w.cmd({ type: 'stop_task', taskId: luck.pick(w.state.tasks)?.id ?? 'gone' })],
  [3, 'tasks', 'set up a project', (w, luck) => {
    const project = luck.pick(w.state.projects);
    if (project) void w.cmd({ type: 'update_project', projectId: project.id, baseBranch: project.baseBranch, setupCommand: luck.pick([null, 'echo ready', 'sleep 20; write out.txt', 'warn no; exit 3', 'leave 30; echo on']), copyFiles: luck.pick([[], ['.env.local'], ['../x']]) });
  }],
  [2, 'tasks', 'order the map', async (w, luck) => {
    const projectId = luck.pick(w.state.projects)?.id ?? 'gone';
    const group = await w.cmd({ type: 'make_group', projectId, name: `Group ${w.count('group')}`, place: { x: 10, y: 20 } });
    const task = luck.pick(w.state.tasks.filter((t) => t.projectId === projectId));
    if (group) await w.cmd({ type: 'arrange_map', projectId, places: { shared: { x: 1, y: 2 } }, groups: { [group.id]: null }, tasks: task ? { [task.id]: group.id } : {} });
    if (group) await w.cmd(luck.pick([{ type: 'rename_group', projectId, groupId: group.id, name: 'Later' }, { type: 'remove_group', projectId, groupId: group.id }, { type: 'tidy_map', projectId }]));
  }],
  [3, 'tasks', 'projects', (w, luck) => {
    const folder = luck.pick(['third', 'third', 'demo', 'solo']);
    void w.cmd({ type: 'create_project', name: folder, repoPath: dir(`code/${folder}`), baseBranch: luck.chance(0.9) ? 'main' : 'other' });
    void w.cmd({ type: 'list_branches', from: luck.chance(0.5) ? { repoPath: dir('code/third') } : { projectId: luck.pick(w.state.projects)?.id ?? 'gone' }, remote: luck.chance(0.5) });
    void w.cmd({ type: 'list_repos' });
  }],
  [1, 'tasks', 'remove a project', (w, luck) => {
    const project = luck.pick(w.state.projects);
    if (!project) return;
    void w.cmd({ type: 'remove_project', projectId: project.id });
    if (luck.chance(0.9)) void sleep(20_000 + luck.ms(MINUTE)).then(() => w.cmd({ type: 'create_project', name: project.name, repoPath: project.repoPath, baseBranch: project.baseBranch }));
  }],
  /* accounts */
  [2, 'accounts', 'look for accounts', (w, luck) => {
    if (luck.chance(0.4)) fs.mkdirSync(path.join(home, `.claude-found${w.count('found')}/projects`), { recursive: true });
    void w.cmd({ type: 'rescan_accounts' });
  }],
  [3, 'accounts', 'add an account', (w, luck) => {
    const p = luck.pick(['claude', 'gemini', 'local']);
    void w.cmd({ type: 'add_account', provider: p, name: luck.chance(0.8) ? `New ${w.count('account')}` : 'Work', shareSettings: luck.chance(0.5), signIn: luck.chance(0.5), ...(p === 'local' ? { local: { ...LOCAL, maxConcurrent: 2 } } : {}) });
    if (p === 'local') void w.cmd({ type: 'probe_local_url', kind: 'ollama', baseUrl: luck.pick(['http://127.0.0.1:11434', 'http://127.0.0.1:9999']) });
  }],
  [4, 'accounts', 'sign in', (w, luck) => {
    const accountId = w.account(luck.pick([...w.life.signedOut, ...w.accountNames]));
    void w.cmd({ type: 'sign_in_account', accountId, method: 'claudeai' });
    void w.cmd({ type: 'open_auth_screen', accountId });
    void w.cmd({ type: 'resize_auth_screen', accountId, cols: 90, rows: 20 });
    void sleep(3_000).then(() => w.cmd(luck.chance(0.5) ? { type: 'type_auth_screen', accountId, data: '1' } : { type: 'cancel_account_auth', accountId }));
    void sleep(50_000).then(() => w.cmd({ type: 'close_auth_screen', accountId }));
  }],
  [3, 'accounts', 'sign out', (w, luck) => void w.cmd({ type: 'sign_out_account', accountId: w.account(luck.pick(w.accountNames)), stopRunning: luck.chance(0.6) })],
  [2, 'accounts', 'signed out outside', (w, luck) => {
    const { signedOut, missing } = w.life;
    (luck.chance(0.7) ? signedOut : missing).add(luck.pick(w.accountNames));
    void w.cmd({ type: 'rescan_accounts' });
    void sleep(3 * MINUTE).then(() => (signedOut.clear(), missing.clear(), w.cmd({ type: 'rescan_accounts' })));
  }],
  [2, 'accounts', 'remove an account', (w, luck) => void w.cmd({ type: 'remove_account', accountId: w.account(luck.pick(w.accountNames)) })],
  [2, 'accounts', 'bring an account back', (w, luck) => void w.cmd({ type: 'restore_account', accountId: luck.pick(w.state.removedAccounts)?.id ?? 'gone' })],
  [3, 'accounts', 'rename an account', (w, luck) => {
    const a = luck.pick(w.state.accounts);
    if (!a) return;
    void w.cmd({ type: 'rename_account', accountId: a.id, name: luck.chance(0.7) ? a.name : luck.pick(['Work', '', 'user']), look: luck.chance(0.9) ? looks : { color: 'pink', icon: 'x' }, ...(a.provider === 'gemini' ? { shareSettings: luck.chance(0.5) } : {}) });
  }],
  /* a local model */
  [4, 'local', 'change the local model', (w, luck) => {
    const a = w.state.accounts.find((x) => x.name === 'Mac');
    if (a) void w.cmd({ type: 'rename_account', accountId: a.id, name: 'Mac', look: a.look, local: { ...LOCAL, contextWindow: luck.pick([32_768, 65_536]), maxConcurrent: luck.pick([1, 2]), baseUrl: `http://127.0.0.1:${luck.pick([11434, 11434, 11435])}` } });
  }],
  [2, 'local', 'the local server is gone', (w) => {
    w.localDown = true;
    void w.cmd({ type: 'rescan_accounts' });
    void sleep(2 * MINUTE).then(() => ((w.localDown = false), w.cmd({ type: 'rescan_accounts' })));
  }],
  [10, 'local', 'work for the local model', (w, luck) => {
    const mac = w.account('Mac');
    for (const c of w.own.filter((x) => x.accountId === mac)) if (luck.chance(0.7)) void w.cmd({ type: 'send', chatId: c.id, text: `Small job ${w.count('job')}` });
  }],
  /* walls and rules */
  [4, 'walls', 'share', async (w, luck) => {
    const targets = [target(w, luck, luck.chance(0.4)), ...(luck.chance(0.3) ? [{ newAccount: { provider: luck.pick(['claude', 'gemini']), name: `Shared ${w.count('shared')}` }, choices: { settings: true, tools: true, sessions: false, separate: false } }] : [])];
    const plans = await w.cmd({ type: 'plan_sharing', targets });
    if (!plans) return;
    await sleep(luck.ms(3_000));
    void w.cmd({ type: 'apply_sharing', plans: (Array.isArray(plans) ? plans : plans.plans ?? []).map((p, i) => ({ target: targets[i], fingerprint: luck.chance(0.9) ? p.fingerprint : 'old' })), ...(luck.chance(0.3) ? { chatsCrossAccount: luck.chance(0.6) } : {}), ...(luck.chance(0.3) ? { completeSetup: true } : {}) });
  }],
  [2, 'walls', 'chats across accounts', (w, luck) => {
    void w.cmd({ type: 'set_chats_cross_account', on: false });
    void sleep(luck.ms(4 * MINUTE)).then(() => w.cmd({ type: 'set_chats_cross_account', on: true }));
  }],
  [1, 'walls', 'setup', (w, luck) => void w.cmd(luck.chance(0.5) ? { type: 'mark_setup_opened' } : { type: 'complete_setup', skipped: luck.chance(0.5) })],
  [6, 'walls', 'rules', (w, luck) => {
    const [task, project] = [luck.pick(w.state.tasks), luck.pick(w.state.projects)];
    const scope = luck.pick([{ level: 'app' }, ...(project ? [{ level: 'project', projectId: project.id }] : []), ...(task ? [{ level: 'task', taskId: task.id }] : [])]);
    const some = w.state.accounts.filter(() => luck.chance(0.75)).map((a) => a.id);
    void w.cmd({ type: 'set_rules', rules: rules(scope, {
      text: luck.chance(0.6) ? `Rule ${w.count('rule')}: be short.` : '', mayPublish: luck.pick([null, true, false]), localFirst: luck.pick([null, true, false]), maxChatAgeMinutes: luck.pick([null, null, 5]),
      allowedAccounts: luck.chance(0.2) ? some : null, allowedProviders: luck.chance(0.1) ? ['claude', 'local'] : null,
      defaults: { accountId: luck.chance(0.3) ? luck.pick(w.state.accounts)?.id ?? null : null, model: luck.chance(0.3) ? luck.pick(Object.values(MODELS).flat()) : null, effort: luck.pick([null, null, 'low', 'high']) },
      handover: luck.chance(0.4) ? { mode: 'most_weekly', accounts: some } : null,
    }) });
    void sleep(4 * MINUTE).then(() => w.cmd({ type: 'set_rules', rules: rules(scope, { text: luck.chance(0.5) ? 'Be kind.' : '' }) }));
  }],
  /* screens */
  [6, 'screens', 'look at a screen', (w, luck, name) => {
    const [chatId, view] = [idOf(w, name), luck.ms(2)];
    void w.cmd({ type: 'open_screen', chatId }, view);
    void w.cmd({ type: 'resize_screen', chatId, cols: luck.pick([80, 120, 5]), rows: 30, ...(luck.chance(0.4) ? { focus: true } : {}) }, view);
    if (luck.chance(0.3)) void sleep(luck.ms(MINUTE)).then(() => (luck.chance(0.5) ? w.cmd({ type: 'close_screen', chatId }, view) : w.engine.screens.left(w.views[view])));
  }],
  [12, 'screens', 'type on a screen', (w, luck, name) => {
    const chat = luck.pick(w.own.filter((c) => c.runs === 'screen')) ?? w.chat(name);
    void w.cmd({ type: 'type_screen', chatId: chat?.id ?? 'gone', data: luck.pick([`typed ${w.count('typed')}\r`, `typed ${w.count('typed')}\r`, 'y', '/clear\r', '/branch\r', '/model\r', '/effort\r', '/plan\r', '/exit\r']) }, luck.ms(2));
  }],
  [2, 'screens', 'own screens', (w, luck) => void w.cmd({ type: 'set_own_screen', provider: luck.pick(['claude', 'gemini', 'local']), on: luck.chance(0.7) })],
  /* outside */
  [8, 'outside', 'open a terminal', (w, luck) => {
    const gemini = luck.chance(0.3);
    const again = luck.chance(0.35) && luck.pick(w.terminals.filter((t) => !t.open && t.gemini === gemini));
    const cwd = again ? again.cwd : luck.pick([dir('code/demo'), dir('code/solo'), dir('code/third'), path.join(home, 'notes'), ...w.worktrees.filter((x) => fs.existsSync(x))]);
    const sid = again ? again.session.id : undefined;
    const t = w.terminal(luck, { command: gemini ? 'agy' : `claude${sid ? ` --resume ${sid}` : ''}`, gemini, cwd, account: gemini ? 'Gem' : 'Work', tty: `ttys00${luck.ms(9)}`, sid });
    if (!again) t.session.user(`Do the thing ${w.count('thing')}`);
    if (!again) t.session.says('Done with it.');
  }],
  [14, 'outside', 'work in a terminal', async (w, luck) => {
    const t = luck.pick(w.terminals.filter((x) => x.open && !x.headless));
    if (!t) return;
    const { session } = t;
    t.says('busy');
    session.user(`More of thing ${w.count('thing')}`);
    await sleep(luck.ms(4_000));
    if (luck.chance(0.5)) session.calls('Edit', { file_path: path.join(t.cwd, 'README.md'), old_string: 'a', new_string: 'b' }, 'ok');
    if (luck.chance(0.6)) {
      // It calls another chat with a command.
      const gemini = luck.chance(0.5);
      const old = luck.chance(0.5) && luck.pick(w.terminals.filter((x) => !x.open && x.gemini === gemini));
      const [sid, asks] = [old ? old.session.id : w.id('session'), `Check part ${w.count('part')} for me, please.`];
      const command = gemini ? `agy ${old ? '-r' : '--conversation'} ${sid} -p "${asks}"` : `claude -p "${asks}" ${old ? '--resume' : '--session-id'} ${sid}`;
      session.calls('Bash', { command }, null);
      const run = w.terminal(luck, { command, gemini, cwd: old ? old.cwd : t.cwd, account: gemini ? 'Gem' : 'Work', headless: true, ppid: t.pid, sid });
      run.session.user(asks);
      await sleep(5_000 + luck.ms(15_000));
      run.session.says('It is fine.');
      run.close();
    }
    const other = luck.chance(0.4) && !t.gemini && luck.pick(w.terminals.filter((x) => x.open && !x.gemini && x !== t && !x.headless));
    if (other) {
      const [msg, text, id] = [w.id('peer'), `Note ${w.count('peer note')} between terminals`, w.id('toolu')];
      session.write({ type: 'assistant', message: { model: 'claude-opus-5-5', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name: 'SendMessage', input: { to: 'the other', summary: 'A note', message: text } }] } }, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'Message sent' }] }, toolUseResult: { success: true, msg_id: msg } });
      await sleep(luck.ms(4_000));
      other.session.write({ type: 'user', isMeta: true, origin: { kind: 'peer', from: 'uds:/tmp/x.sock', verifiedPeerPid: t.pid, msg_id: msg, name: 'planner', body: text }, message: { role: 'user', content: text } });
    }
    await sleep(luck.ms(8_000));
    session.says(`Thing done ${w.count('done')}.`);
    t.says('idle');
  }],
  [4, 'outside', 'close a terminal', (w, luck) => luck.pick(w.terminals.filter((x) => x.open && !x.headless))?.close()],
  [2, 'outside', 'another session in a terminal', (w, luck) => {
    const t = luck.pick(w.terminals.filter((x) => x.open && !x.gemini && !x.headless));
    t?.goTo(w.id('session'));
    if (t && luck.chance(0.7)) t.session.user('Something new');
  }],
  [4, 'outside', "a chat's session in a terminal", (w, luck, name) => {
    const chat = w.chat(name);
    const account = w.state.accounts.find((a) => a.id === chat?.accountId);
    if (!chat?.sessionId || account?.provider !== 'claude' || !ACCOUNTS.some((a) => a.name === account.name)) return;
    const t = w.terminal(luck, { command: `claude --resume ${chat.sessionId}`, cwd: chat.cwd, account: account.name, sid: chat.sessionId });
    void sleep(5_000 + luck.ms(MINUTE)).then(() => t.session.user('I go on here'));
    void sleep(90_000 + luck.ms(MINUTE)).then(() => (t.session.says('Yes, here.'), t.close()));
  }],
  [7, 'outside', 'take over', (w, luck) => {
    const found = luck.pick([...w.state.chats.filter((c) => c.found), ...w.state.removedChats]);
    if (found) void w.cmd({ type: 'take_over_chat', chatId: found.id, ...(luck.chance(0.6) ? { copy: true } : {}) });
  }],
  [8, 'outside', 'import', async (w, luck) => {
    const list = await w.cmd({ type: 'list_existing_chats', ...(luck.chance(0.5) ? { accountId: w.account(luck.pick(['Work', 'Gem'])) } : {}) });
    const some = (list ?? []).filter(() => luck.chance(0.4)).slice(0, 3);
    const [project, task] = [luck.pick(w.state.projects), luck.chance(0.5) ? luck.pick(openTasks(w)) : null];
    if (!some.length) return;
    if (luck.chance(0.3)) return void w.cmd({ type: 'continue_chat', accountId: some[0].accountId, sessionId: some[0].sessionId, projectId: project?.id ?? 'gone', taskId: null });
    void w.cmd({ type: 'import_chats', projectId: task?.projectId ?? project?.id ?? 'gone', taskId: task?.id ?? null, items: some.map((c) => ({ accountId: c.accountId, sessionId: c.sessionId, ...(luck.chance(0.4) ? { name: `Imported ${w.count('imported')}` } : {}), ...(luck.chance(0.5) ? { forkOpen: true } : {}), ...(luck.chance(0.2) ? { coder: true } : {}) })) });
  }],
  [2, 'outside', 'a called chat', (w, luck) => {
    const chat = luck.pick(w.state.chats.filter((c) => c.called?.length));
    if (chat) void w.cmd({ type: 'ignore_called', chatId: chat.id, sessionId: chat.called[0].sessionId });
  }],
  [2, 'outside', 'show open chats', (w, luck) => void w.cmd({ type: 'set_show_open_chats', on: luck.chance(0.7) })],
];

/* ---------- the day ---------- */

fs.mkdirSync(root, { recursive: true });
enter({ seed, home, env: { PATH: `${bin}:/usr/bin:/bin` } });
if (gitFile && fs.existsSync(gitFile)) for (const [k, v] of JSON.parse(fs.readFileSync(gitFile, 'utf8'))) answers.set(k, v);
furnish();
const load = (file) => import(pathToFileURL(path.join(build, file)).href);
const record = new Recorder(clock, [[root, '<day>'], [build, '<build>']]);
record.tapDatabase({ DatabaseSync, StatementSync });
const { looks: regular } = await load('engine/clock.js').catch(() => ({})); // an older build has none
const code = Object.assign({}, ...(await Promise.all(['engine/engine.js', 'engine/store.js', 'engine/mcp.js', 'engine/accounts.js', 'engine/adapters/claude.js', 'engine/adapters/gemini.js'].map(load))));
processes.tell = (line) => record.say('runs', line);
process.on('unhandledRejection', (err) => record.say('log', `BUG: nobody caught ${err?.stack ?? err}`));

const w = new World();
const day = luckOf(seed, 'day');
const often = STEPS.map(([n, about, ...step]) => [about === theme ? n * 3 : about === 'work' ? n : n * 0.5, ...step]);
const all = often.reduce((n, [x]) => n + x, 0);
record.say('step', `--- day ${seed}, about ${theme}`);
try {
  await w.boot();
  if (day.chance(0.3)) await w.cmd({ type: 'set_own_screen', provider: 'claude', on: false });
  const run = (body) => {
    const p = w.cmd(body);
    return outcome(p).then(() => p);
  };
  const projects = [await run({ type: 'create_project', name: 'Demo', repoPath: dir('code/demo'), baseBranch: 'main' }), await run({ type: 'create_project', name: 'Solo', repoPath: dir('code/solo'), baseBranch: 'main' })];
  for (const p of projects) await run({ type: 'trust_project', projectId: p.id, on: true });
  const tasks = [];
  for (const [i, name] of ['fix', 'grow'].entries()) tasks.push(await run({ type: 'create_task', projectId: projects[i].id, name }));
  const open = (name, account, more = {}) =>
    run({ type: 'open_chat', projectId: projects[0].id, taskId: null, parentId: null, name, accountId: w.account(account), model: '', effort: null, permissionMode: account === 'Mac' ? 'accept_edits' : 'auto', firstMessage: null, ...more });
  const boss = await open('A', 'Work');
  await open('B', 'Work', { parentId: boss.id });
  await open('C', 'Personal', { parentId: boss.id });
  await open('D', 'Gem');
  await open('E', 'Mac');
  if (theme === 'local') for (const n of ['F', 'G']) await open(n, 'Mac', { parentId: boss.id });
  await open('K', 'Work', { taskId: tasks[0].id, coder: true });
  await open('L', day.pick(['Gem', 'Personal']), { projectId: projects[1].id, taskId: tasks[1].id, coder: true });
  if (day.chance(0.6)) await run({ type: 'set_rules', rules: rules({ level: 'app' }, { handover: { mode: day.pick(['order', 'most_weekly']), accounts: ['Personal', 'Spare', 'Gem'].map((n) => w.account(n)) } }) });

  const restarts = new Set([Math.floor(STEPS_A_DAY / 2), ...(day.chance(0.5) ? [10 + day.ms(STEPS_A_DAY - 15)] : [])]);
  for (let n = 1; n <= STEPS_A_DAY; n++) {
    if (restarts.has(n)) {
      await w.again(day.chance(0.5));
      await w.boot();
    }
    w.worktrees = openTasks(w).map((t) => t.worktreePath);
    let at = day() * all;
    const [, name, act] = often.find(([x]) => (at -= x) < 0);
    const who = day.chance(0.25) ? 'A' : (day.pick(day.chance(0.9) ? w.awake : w.own)?.name ?? 'A');
    record.say('step', `--- ${n}: ${name} (${who})`);
    void Promise.resolve(act(w, luckOf(seed, 'step', n), who, n)).catch((err) => record.say('step', `BUG in the day: ${err.stack}`));
    await settle();
    const wait = day.pick([0, 0, 10, 300, 1_500, 4_000, 4_000, 15_000, 65_000, 65_000, 310_000]);
    if (wait) await pass(day.ms(wait) + 1);
  }
  record.say('step', '--- evening');
  for (const ask of w.life.asks.splice(0)) void w.answer(ask, false);
  await pass(3 * MINUTE);
  record.say('window', { type: 'snapshot', state: w.engine.snapshot() });
  await w.again(false);
} catch (err) {
  record.say('step', `BUG in the day: ${err.stack}`);
}

/* ---------- what is left ---------- */

const db = new DatabaseSync(fs.readdirSync(data).filter((f) => /\.(db|sqlite3?)$/.test(f)).map((f) => path.join(data, f))[0], { readOnly: true });
for (const { name } of db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()) {
  if (['transcript', 'messages'].includes(name)) continue; // each of their rows is in the record already, and never changes without a write
  const all = db.prepare(`SELECT * FROM "${name}"`);
  all.setReadBigInts(true); // the search has numbers that a JavaScript number cannot hold
  for (const row of all.all()) record.say('left', `${name} ${JSON.stringify(Object.fromEntries(Object.entries(row).map(([k, v]) => [k, parsed(typeof v === 'bigint' ? String(v) : v)])))}`);
}
db.close();
const tree = (folder) =>
  fs.readdirSync(folder, { withFileTypes: true }).flatMap((f) => {
    const file = path.join(folder, f.name);
    if (f.name === '.git') return [];
    if (f.isDirectory()) return tree(file);
    return [f.isSymbolicLink() ? `${file} -> ${fs.readlinkSync(file)}` : /\.(json|md|txt)$/.test(f.name) ? `${file}: ${fs.readFileSync(file, 'utf8').slice(0, 20_000)}` : file];
  });
for (const folder of [data, home, dir('worktrees')]) if (fs.existsSync(folder)) for (const line of tree(folder)) record.say('left', line);
fs.writeFileSync(recordFile, record.lines.join('\n'));
if (gitFile) fs.writeFileSync(gitFile, JSON.stringify([...answers]));
process.exit(0);
