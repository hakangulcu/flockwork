// An Orchestrator of the run's own: the built engine on its own data folder, the built window at an address on this Mac, and a
// connection as a window has it. It never touches the user's running app.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import readline from 'node:readline';
import { WebSocket } from 'ws';
import type { ConnectionInfo, OrchestratorBridge } from '../../src/main/bridge.js';
import { PROTOCOL_VERSION, type AccountLimits, type AppState, type Chat, type ChatAgent, type EngineEvent, type EngineReady, type Id, type Message, type Project, type TranscriptEvent, type WindowCommandBody } from '../../src/shared/protocol.js';

const DIST = path.resolve(import.meta.dirname, '../../dist');
// The window without Electron: what its preload script would give it. It has the type of the real one, so that nothing the window
// calls is missing. The page gets it as text: it uses nothing from outside itself.
const bridge = (): OrchestratorBridge => {
  const none = () => () => {};
  const no = async () => {
    throw new Error('Not in the real test.');
  };
  return {
    times: 'en-GB', // the browser would write days and months in the language of the Mac
    home: undefined,
    connection: async () => {
      for (;;) {
        const now = (await (await fetch('/connection')).json()) as ConnectionInfo | null;
        if (now) return now;
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
    },
    setRunningCount() {},
    setAwake() {},
    setUnsaved() {},
    notify() {},
    setNeedsYou() {},
    onNotesOff: none,
    onReader: none,
    lastRun: async () => null,
    onOpenChat: none,
    onEngineState: none,
    retryEngine() {},
    useDemo() {},
    pickFolder: async () => null,
    openPage: no,
    openProduct: no,
    onNewBuild: none,
    orchCommand: no,
    shellLines: no,
    pathOf: () => '',
    zoom: () => 1,
    setZoom() {},
    setSmall() {},
    setPin() {},
    onPin: none,
    restart() {},
  };
};
const BRIDGE = `<script>window.orchestrator = (${bridge})()</script>`;
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

export class TestApp {
  engine: ChildProcess | null = null;
  ready: EngineReady | null = null;
  url = '';
  onLost = () => {}; // the engine ended, and nobody told it to
  private server: Server | null = null;

  readonly dataDir: string;
  readonly worktrees: string;

  // dir: the run's own folder.
  constructor(
    private readonly dir: string,
    private readonly env: NodeJS.ProcessEnv,
  ) {
    this.dataDir = path.join(dir, 'app');
    this.worktrees = path.join(dir, 'worktrees');
  }

  async start(): Promise<void> {
    if (!fs.existsSync(path.join(DIST, 'engine/main.js')) || !fs.existsSync(path.join(DIST, 'window/index.html'))) throw new Error('The app is not built: run npm run build.');
    this.server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      if (req.headers.host !== new URL(this.url).host) return void res.writeHead(403).end(); // a page of another name
      if (url.pathname === '/connection') {
        return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(this.ready && { mode: 'engine', port: this.ready.port, token: this.ready.token }));
      }
      const root = path.join(DIST, 'window');
      const file = path.join(root, url.pathname === '/' ? 'index.html' : path.normalize(url.pathname));
      if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return void res.writeHead(404).end();
      const body = fs.readFileSync(file);
      const ext = path.extname(file);
      res.writeHead(200, { 'content-type': TYPES[ext] ?? 'application/octet-stream' }).end(ext === '.html' ? body.toString().replace('<title>', `${BRIDGE}<title>`) : body);
    });
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    this.url = `http://localhost:${(this.server.address() as AddressInfo).port}`;
    await this.startEngine();
  }

  async startEngine(): Promise<void> {
    fs.mkdirSync(path.join(this.dataDir, 'logs'), { recursive: true });
    const log = fs.openSync(path.join(this.dataDir, 'logs', 'real-test.log'), 'a');
    const engine = spawn(process.execPath, [path.join(DIST, 'engine/main.js')], {
      cwd: this.dataDir,
      detached: true, // Ctrl+C is for the script, which then stops the chats and still checks
      stdio: ['pipe', 'pipe', log], // it ends when this process ends, however that happens
      // Of the user's own open chats it shows and keeps nothing.
      env: { ...this.env, ORCHESTRATOR_DATA_DIR: this.dataDir, ORCHESTRATOR_WORKTREES_DIR: this.worktrees, ORCHESTRATOR_ONLY_CHATS_BELOW: this.dir, ORCHESTRATOR_ALLOWED_ORIGINS: this.url },
    });
    fs.closeSync(log);
    this.engine = engine;
    this.ready = await new Promise<EngineReady>((resolve, reject) => {
      engine.once('exit', () => reject(new Error(`The engine did not start: see ${this.dataDir}/logs/real-test.log`)));
      readline.createInterface({ input: engine.stdout! }).once('line', (line) => resolve(JSON.parse(line) as EngineReady));
    });
    engine.once('exit', () => {
      if (!this.ready || this.engine !== engine) return;
      this.ready = null;
      this.onLost();
    });
  }

  async stopEngine(): Promise<void> {
    const { engine } = this;
    this.ready = null;
    if (!engine || engine.exitCode !== null || engine.signalCode) return;
    const ended = new Promise((resolve) => engine.once('exit', resolve));
    engine.kill('SIGTERM');
    const timer = setTimeout(() => engine.kill('SIGKILL'), 12_000);
    await ended;
    clearTimeout(timer);
  }

  async close(): Promise<void> {
    await this.stopEngine();
    this.server?.closeAllConnections();
    this.server?.close();
  }
}

export interface SeenAgent {
  last: ChatAgent;
  parents: Set<Id | null>;
  states: Set<ChatAgent['state']>;
}

// All that a window hears during the run. The agents of a chat and the session it had before leave the map: they stay here.
export class Seen {
  chats = new Map<Id, Chat>();
  messages = new Map<Id, Message>();
  limits = new Map<Id, AccountLimits>();
  readonly sessions = new Map<Id, { sessionId: string; accountId: Id }[]>(); // of each chat, one after the other
  readonly agents = new Map<Id, Map<Id, SeenAgent>>();
  readonly twice: { chatId: Id; agent: ChatAgent; at: string }[] = []; // one agent two times in one list
  readonly turns = new Map<Id, number>(); // that ended
  readonly rows = new Map<Id, TranscriptEvent[]>();
  readonly trusts = new Set<string>(); // each time that the user said that he trusts a project

  event(e: EngineEvent): void {
    if (e.type === 'snapshot') {
      this.chats = new Map([...e.state.removedChats, ...e.state.chats].map((c) => [c.id, c])); // an outside chat leaves the map, not this list
      this.messages = new Map(e.state.messages.map((m) => [m.id, m]));
      for (const l of e.state.limits) this.limits.set(l.accountId, l);
      for (const c of e.state.chats) this.chat(c);
    } else if (e.type === 'chat') {
      const chat = e.chat as Chat; // with its commands, for this connection names no protocol
      this.chats.set(chat.id, chat);
      this.chat(chat);
    } else if (e.type === 'agents') {
      const c = this.chats.get(e.chatId);
      if (c) this.event({ type: 'chat', chat: { ...c, agents: [...new Map([...(c.agents ?? []), ...e.agents].map((a) => [a.id, a])).values()] } });
    } else if (e.type === 'project') {
      if (e.project.trusted) this.trusts.add(`${e.project.id} ${e.project.trusted.at}`);
    } else if (e.type === 'message') this.messages.set(e.message.id, e.message);
    else if (e.type === 'limits') this.limits.set(e.limits.accountId, e.limits);
    else if (e.type === 'transcript') {
      const { chatId, item } = e.event;
      this.has(chatId, [e.event]);
      if (item.type === 'turn_end') this.turns.set(chatId, (this.turns.get(chatId) ?? 0) + 1);
    }
  }

  // Lines of a transcript, in their order; those that are here already count once.
  has(chatId: Id, rows: TranscriptEvent[]): void {
    const known = this.rows.get(chatId) ?? [];
    this.rows.set(chatId, [...known, ...rows.filter((r) => !known.some((k) => k.seq === r.seq))].sort((a, b) => a.seq - b.seq));
  }

  private chat(c: Chat): void {
    const had = this.sessions.get(c.id) ?? [];
    if (c.sessionId && !had.some((s) => s.sessionId === c.sessionId && s.accountId === c.accountId)) this.sessions.set(c.id, [...had, { sessionId: c.sessionId, accountId: c.accountId }]);
    const known = this.agents.get(c.id) ?? new Map<Id, SeenAgent>();
    this.agents.set(c.id, known);
    const now = new Set<Id>();
    for (const agent of c.agents ?? []) {
      if (now.has(agent.id)) this.twice.push({ chatId: c.id, agent, at: new Date().toISOString() });
      now.add(agent.id);
      const seen = known.get(agent.id) ?? { last: agent, parents: new Set(), states: new Set() };
      seen.last = agent;
      seen.parents.add(agent.parentId);
      seen.states.add(agent.state);
      known.set(agent.id, seen);
    }
  }
}

// A connection to the engine, as the window makes it.
export class WindowLink {
  private socket: WebSocket | null = null;
  private count = 0;
  private readonly open = new Map<string, (e: Pick<EngineEvent & { type: 'reply'; ok: false }, 'ok' | 'error'> | { ok: true; data: unknown }) => void>();
  private readonly listeners = new Set<(e: EngineEvent) => void>();

  constructor(private readonly app: TestApp) {}

  on(listener: (e: EngineEvent) => void): void {
    this.listeners.add(listener);
  }

  // Resolves with the first snapshot.
  async connect(): Promise<AppState> {
    const { port, token } = this.app.ready!;
    const socket = new WebSocket(`ws://127.0.0.1:${port}/?token=${token}`, { origin: this.app.url, maxPayload: 256 * 1024 * 1024 });
    this.socket = socket;
    return new Promise((resolve, reject) => {
      socket.once('error', reject);
      socket.on('close', () => {
        for (const answer of this.open.values()) answer({ ok: false, error: 'the engine has gone' });
      });
      socket.on('message', (data) => {
        const e = JSON.parse(String(data)) as EngineEvent;
        if (e.type === 'reply') return this.open.get(e.id)?.(e);
        for (const l of this.listeners) l(e);
        if (e.type !== 'snapshot') return;
        if (e.state.protocolVersion !== PROTOCOL_VERSION) return reject(new Error('The built engine is not of this checkout: run npm run build.'));
        resolve(e.state);
      });
    });
  }

  send<T = unknown>(command: WindowCommandBody): Promise<T> {
    const id = `r${++this.count}`;
    return new Promise((resolve, reject) => {
      this.open.set(id, (e) => {
        this.open.delete(id);
        if (e.ok) resolve(e.data as T);
        else reject(new Error(`${command.type}: ${e.error}`));
      });
      if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ id, ...command }));
      else this.open.get(id)!({ ok: false, error: 'the engine has gone' });
    });
  }

  close(): void {
    this.socket?.close();
  }
}

export const AGAIN = 'Start again with a new folder for --dir, and press Trust when the app asks';
// So long the script waits until the app asks for his trust, and until he has given it.
export const TRUST_MS = { asked: 2 * 60_000, given: 10 * 60_000 };

// The user's trust in a project, before a task of it can start. A chat with no order asks him for it, and leaves when he has given it.
// In a folder that its CLI knows no question comes.
export async function trustOf(link: WindowLink, seen: Seen, project: Project, accountId: Id, model: { id: string; effort: Chat['effort'] }, stopped: () => unknown, says: () => void, ms = TRUST_MS): Promise<void> {
  const chat = await link.send<Chat>({ type: 'open_chat', projectId: project.id, taskId: null, parentId: null, name: 'Trust', accountId, model: model.id, effort: model.effort, permissionMode: 'manual', firstMessage: null });
  says();
  const given = () => [...seen.trusts].some((t) => t.startsWith(`${project.id} `));
  let asked = false;
  let waited = 0;
  for (; !given() && !stopped() && waited < (asked ? ms.given : ms.asked); waited += 100) {
    await new Promise((r) => setTimeout(r, 100));
    asked ||= !!seen.chats.get(chat.id)?.asksTrust;
  }
  const why = given() || stopped() ? null : asked ? `your Trust in "${project.name}", and nobody pressed it` : `the question whether you trust "${project.name}", and the app did not ask it, as when a CLI knows the folder from an earlier run`;
  await link.send({ type: 'remove_chat', chatId: chat.id });
  if (why) throw new Error(`waited ${Math.round(waited / 1000)} s for ${why}. ${AGAIN}`);
}

// What a window that opens now gets: the state, every message, and the transcripts of the chats that `ours` names.
export interface WindowView {
  state: AppState;
  messages: Message[];
  transcripts: Map<Id, TranscriptEvent[]>;
}
export async function openWindow(app: TestApp, ours: (chat: Chat) => boolean): Promise<WindowView> {
  const link = new WindowLink(app);
  const state = await link.connect();
  try {
    const messages = [...state.messages];
    for (let left = state.messagesHidden; left > 0; ) {
      const older = await link.send<Message[]>({ type: 'get_messages', beforeId: messages[0]?.id ?? null, limit: 500 });
      if (!older.length) break;
      messages.unshift(...older);
      left -= older.length;
    }
    const transcripts = new Map<Id, TranscriptEvent[]>();
    for (const c of state.chats.filter(ours)) {
      const rows: TranscriptEvent[] = [];
      for (;;) {
        const more = await link.send<TranscriptEvent[]>({ type: 'get_transcript', chatId: c.id, afterSeq: rows.at(-1)?.seq ?? 0 });
        if (!more.length) break;
        rows.push(...more);
      }
      transcripts.set(c.id, rows);
    }
    return { state, messages, transcripts };
  } finally {
    link.close();
  }
}
