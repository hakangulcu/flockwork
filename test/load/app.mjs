// The app under test, from outside: starts it, listens to its engine as a second window does, works its real window, and
// measures its processes.
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import path from 'node:path';
import electron from 'electron';
import { WebSocket } from 'ws';

const here = import.meta.dirname;
const REPLY_MS = 60_000; // a command without a reply for so long gets none
const STEP = /\b(c\d+(?:\.a\d+)?) #(\d+)/;
export const ROOT = path.resolve(here, '../..');

export class App extends EventEmitter {
  state = null; // what the engine says, kept up to date by its events
  engine = null; // { pid, port, token }
  pid = null;
  seenAgents = new Map(); // name -> { ids, parents, states, chats }: all that the engine ever said of an agent
  blocks = []; // of the engine's event loop
  helpers = {}; // what the engine started, by name
  starts = []; // { from, ready } of each engine
  steps = []; // [source, number, when]: what the engine's events said of the steps
  replies = new Map();
  newest = new Map();
  orders = new Map();
  window = null;

  constructor(folders) {
    super();
    this.folders = folders;
  }
  async listen() {
    this.server = net.createServer((socket) => this.connected(socket));
    await new Promise((resolve) => this.server.listen(this.folders.control, resolve));
  }

  // Starts it, and returns once the window shows the map.
  async start() {
    const { home, data, bin, control, worktrees, log } = this.folders;
    const page = new Promise((resolve) => this.once('page', resolve));
    const from = Date.now();
    this.launched = from;
    this.child = spawn(electron, [path.join(here, 'window.mjs')], {
      env: {
        HOME: home,
        PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
        USER: 'load',
        SHELL: '/bin/sh',
        LANG: 'en_US.UTF-8',
        TMPDIR: process.env.TMPDIR ?? '/tmp',
        ORCHESTRATOR_DATA_DIR: data,
        ORCHESTRATOR_WORKTREES_DIR: worktrees,
        LOAD_CONTROL: control,
        LOAD_ROOT: ROOT,
        ...this.folders.env,
      },
      stdio: ['ignore', log, log],
    });
    this.over = new Promise((resolve) => this.child.once('exit', resolve));
    await Promise.race([Promise.all([this.ready(), page]), this.over.then((code) => Promise.reject(new Error(`the app ended at its start (code ${code})`)))]);
    return Date.now() - from;
  }
  ready() {
    return this.state ? Promise.resolve() : new Promise((resolve) => this.once('ready', resolve));
  }
  async stop() {
    if (!this.child || this.child.exitCode !== null || this.child.signalCode !== null) return;
    this.child.kill('SIGTERM');
    const late = setTimeout(() => this.child.kill('SIGKILL'), 20_000);
    await this.over;
    clearTimeout(late);
    this.state = this.window = null;
  }
  close() {
    this.ws?.terminate();
    this.server.close();
    this.window?.destroy();
  }

  /* ---------- the window's process and the engine's (window.mjs, probe.cjs) ---------- */

  connected(socket) {
    let rest = '';
    let from = null;
    socket.on('error', () => {});
    socket.on('data', (d) => {
      const lines = (rest + d).split('\n');
      rest = lines.pop();
      for (const l of lines) {
        const m = JSON.parse(l);
        if (m.from === 'window') Object.assign(this, { window: socket, pid: m.pid });
        else if (m.from === 'engine') {
          from = m.pid;
          this.probe = socket;
          this.starts.push({ from: m.began, ready: null });
        } else if (m.type === 'ready') this.listenTo({ pid: from, port: m.port, token: m.token, protocol: m.protocolVersion });
        else if (m.type === 'block') this.blocks.push(m);
        else if (m.type === 'helpers') for (const [k, n] of Object.entries(m.helpers)) this.helpers[k] = (this.helpers[k] ?? 0) + n;
        else if (m.type === 'page') this.emit('page');
        else if (m.type === 'reply') this.did(m.id, m.value);
      }
    });
  }
  // Something for window.mjs to do.
  order(type, more = {}) {
    const id = randomUUID();
    if (!this.window?.writable) return Promise.resolve(null);
    this.window.write(`${JSON.stringify({ id, type, ...more })}\n`);
    return new Promise((resolve) => {
      this.orders.set(id, resolve);
      setTimeout(() => this.did(id, null), 30_000).unref();
    });
  }
  did(id, value) {
    this.orders.get(id)?.(value?.error ? null : value);
    this.orders.delete(id);
  }
  page(code) {
    return this.order('run', { code: `window.load?.${code}` });
  }

  /* ---------- the engine's events and commands ---------- */

  listenTo(engine) {
    this.engine = engine;
    this.starts.at(-1).ready = Date.now();
    const ws = (this.ws = new WebSocket(`ws://127.0.0.1:${engine.port}/?token=${engine.token}&protocol=${engine.protocol}`, { maxPayload: 1 << 30 }));
    ws.on('error', () => {});
    ws.on('close', () => {
      if (this.ws !== ws) return;
      this.state = null;
      for (const id of this.replies.keys()) this.answered(id, { ok: false, error: 'the engine ended' });
    });
    ws.on('message', (data) => this.heard(JSON.parse(String(data))));
  }
  heard(e) {
    if (e.type === 'snapshot') {
      const first = !this.state;
      this.state = e.state;
      this.chats = new Map(e.state.chats.map((c) => [c.id, c]));
      this.messages ??= new Map();
      for (const m of e.state.messages) this.messages.set(m.id, m);
      // An engine that starts knows no agent of the one before, which may have died before it could tell of an end.
      for (const seen of this.seenAgents.values()) if (seen.state === 'working') seen.state = 'gone';
      for (const c of e.state.chats) this.seeAgents(c);
      if (first) this.emit('ready');
    } else if (e.type === 'chat') {
      if (e.sameAgents) e.chat.agents = this.chats.get(e.chat.id)?.agents;
      if (e.chat.removedAt || e.chat.leftAt) this.chats.delete(e.chat.id);
      else this.chats.set(e.chat.id, e.chat);
      this.step(e.chat.step?.text);
      this.seeAgents(e.chat);
    } else if (e.type === 'agents') {
      // Only those that changed: the others are as they were.
      const c = this.chats.get(e.chatId);
      const next = new Map([...(c?.agents ?? []), ...e.agents].map((a) => [a.id, a]));
      if (c) this.heard({ type: 'chat', chat: { ...c, agents: [...next.values()] } });
    } else if (e.type === 'message') this.messages.set(e.message.id, e.message);
    else if (e.type === 'reply') this.answered(e.id, e);
  }
  seeAgents(chat) {
    for (const a of chat.agents ?? []) {
      this.step(a.step);
      if (!this.seenAgents.has(a.name)) this.seenAgents.set(a.name, { ids: new Set(), chats: new Set(), parent: null, state: null });
      const seen = this.seenAgents.get(a.name);
      seen.ids.add(a.id);
      seen.chats.add(chat.id);
      seen.parent = a.parentId === null ? null : (chat.agents.find((x) => x.id === a.parentId)?.name ?? '?');
      seen.state = a.state;
    }
  }
  step(text) {
    const m = STEP.exec(text ?? '');
    if (!m || Number(m[2]) <= (this.newest.get(m[1]) ?? 0)) return;
    this.newest.set(m[1], Number(m[2]));
    this.steps.push([m[1], Number(m[2]), Date.now()]);
  }
  answered(id, value) {
    this.replies.get(id)?.(value);
    this.replies.delete(id);
  }
  async command(body) {
    if (this.ws?.readyState !== WebSocket.OPEN) throw new Error('the engine does not run');
    const id = randomUUID();
    const reply = await new Promise((resolve) => {
      this.replies.set(id, resolve);
      this.ws.send(JSON.stringify({ id, ...body }));
      setTimeout(() => {
        if (!this.replies.has(id)) return;
        this.emit('silent', body.type);
        this.answered(id, { ok: false, error: 'no reply' });
      }, REPLY_MS).unref();
    });
    if (!reply.ok) throw new Error(`${body.type}: ${reply.error}`);
    return reply.data;
  }
  chatNamed(name) {
    // The app names a chat outside it after its first words, which hold the test's name for it.
    return [...(this.chats?.values() ?? [])].filter((c) => nameIn(c.name) === name);
  }
  async wholeTranscript(chatId) {
    const all = [];
    for (;;) {
      const page = await this.command({ type: 'get_transcript', chatId, afterSeq: all.at(-1)?.seq ?? 0 });
      if (!page.length) return all;
      all.push(...page);
    }
  }
  async allMessages() {
    const all = [];
    for (let before = null; ; ) {
      const page = await this.command({ type: 'get_messages', beforeId: before, limit: 1000 });
      all.unshift(...page);
      if (page.length < 1000) return all;
      before = page[0].id;
    }
  }

  // Memory and processor time of the app and of the test's own processes.
  async measure(clis) {
    const rows = await processes();
    const children = Map.groupBy(rows, (p) => p.ppid);
    const under = (pid) => (children.get(pid) ?? []).flatMap((p) => [p, ...under(p.pid)]);
    const stand = new Set(clis);
    const window = rows.filter((p) => p.pid === this.pid);
    const engine = rows.filter((p) => p.pid === this.engine?.pid);
    window.push(...under(this.pid).filter((p) => /Electron Helper|Electron$|crashpad/.test(p.command) && p.pid !== this.engine?.pid));
    const sum = (list, k) => list.reduce((n, p) => n + p[k], 0);
    const mine = rows.filter((p) => stand.has(p.pid) || p.pid === process.pid);
    const of = (list) => ({ mb: Math.round(sum(list, 'kb') / 1024), cpu: new Map(list.map((p) => [p.pid, p.seconds])) });
    return { at: Date.now(), window: of(window), engine: of(engine), test: of(mine) };
  }
}

export const nameIn = (text) => /\bc\d{3}\b/.exec(text ?? '')?.[0] ?? null;

function processes() {
  return new Promise((resolve) =>
    execFile('ps', ['-axo', 'pid=,ppid=,rss=,time=,command='], { maxBuffer: 1 << 28 }, (_, out) =>
      resolve(
        out.split('\n').flatMap((l) => {
          const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(l);
          return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), kb: Number(m[3]), seconds: m[4].split(/[:-]/).reduce((s, x) => s * 60 + Number(x), 0), command: m[5].slice(0, 200) }] : [];
        }),
      ),
    ),
  );
}
// Percent of one core between two measurements.
export const load = (a, b, of) => (100 * [...b[of].cpu].reduce((n, [pid, s]) => n + s - (a[of].cpu.get(pid) ?? 0), 0)) / ((b.at - a.at) / 1000);
