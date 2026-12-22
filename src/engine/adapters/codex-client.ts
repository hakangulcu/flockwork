// Talks to `codex app-server` (0.167): one server per chat, on a unix socket in a folder that only this user can open. The
// protocol is JSON-RPC without its "jsonrpc" field, one message in each WebSocket text frame, and both sides ask: the
// server's own requests (may it run this?) wait for an answer of ours. On a socket, and not over stdin, because the real
// Codex screen can then open the same chat: `codex resume <thread> --remote unix://<socket>`.

import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { StderrTail, parseLine, removeDir, stopProcess, withTimeout } from './common.js';
import { watchGroup } from './own-group.js';

type Json = Record<string, any>;

export class CodexError extends Error {
  constructor(
    message: string,
    readonly code: number | null,
    readonly data: unknown,
  ) {
    super(message);
    this.name = 'CodexError';
  }
}

export interface CodexHandlers {
  notification(method: string, params: Json): void;
  request(id: string | number, method: string, params: Json): void; // answer it with reply() or refuse()
  unreadable(): void; // a frame that is no message
  closed(): void; // the server went away, or its socket did
}

const OVERLOADED = -32001; // "retry later": the server took nothing of it
const RETRY_MS = [200, 800, 3_200];
const LOOK_MS = 25;

// Servers of this app, so that the look for chats open elsewhere leaves them out.
export const ownCodexPids = new Set<number>();

export class CodexClient {
  private readonly open = new Map<number, { resolve: (result: any) => void; reject: (error: Error) => void }>();
  private nextId = 1;
  private handlers: CodexHandlers | null = null;
  private gone = false;

  constructor(private readonly socket: WebSocket) {
    socket.on('message', (data) => this.onFrame(String(data)));
    socket.on('error', () => {}); // 'close' follows
    socket.on('close', () => this.onClose());
  }

  listen(handlers: CodexHandlers): void {
    this.handlers = handlers;
  }

  // Asks, again after a while where the server says that it is overloaded. No time limit of its own: the callers have one.
  async request<T = Json>(method: string, params: Json = {}): Promise<T> {
    for (const wait of [...RETRY_MS, null]) {
      try {
        return await this.ask<T>(method, params);
      } catch (error) {
        if (wait === null || !(error instanceof CodexError) || error.code !== OVERLOADED) throw error;
        await new Promise((r) => setTimeout(r, wait));
      }
    }
    throw new Error('unreachable');
  }

  private ask<T>(method: string, params: Json): Promise<T> {
    if (this.gone) return Promise.reject(new Error('Codex has ended.'));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.open.set(id, { resolve, reject });
      this.write({ id, method, params });
    });
  }

  notify(method: string): void {
    this.write({ method });
  }

  reply(id: string | number, result: Json): void {
    this.write({ id, result });
  }

  refuse(id: string | number, message: string): void {
    this.write({ id, error: { code: -32601, message } });
  }

  close(): void {
    this.socket.close();
  }

  private write(message: Json): void {
    if (!this.gone) this.socket.send(JSON.stringify(message), () => {}); // a write after the end: 'close' reports it
  }

  private onFrame(text: string): void {
    const m = parseLine(text);
    if (!m || Array.isArray(m)) return this.handlers?.unreadable();
    if (typeof m.method === 'string') {
      const params = m.params && typeof m.params === 'object' ? m.params : {};
      if (m.id === undefined || m.id === null) this.handlers?.notification(m.method, params);
      else this.handlers?.request(m.id, m.method, params);
      return;
    }
    const waiting = this.open.get(m.id);
    if (!waiting) return this.handlers?.unreadable();
    this.open.delete(m.id);
    if (m.error) waiting.reject(new CodexError(String(m.error.message ?? 'Codex refused'), typeof m.error.code === 'number' ? m.error.code : null, m.error.data));
    else waiting.resolve(m.result ?? {});
  }

  private onClose(): void {
    if (this.gone) return;
    this.gone = true;
    for (const { reject } of this.open.values()) reject(new Error('Codex has ended.'));
    this.open.clear();
    this.handlers?.closed();
  }
}

export interface CodexServer {
  child: ChildProcess;
  client: CodexClient;
  address: string; // what `codex --remote` takes
  stderr: StderrTail;
}

// Starts a server in `cwd` and says hello. Rejects with what it wrote when it ends first or does not answer in time.
export async function startCodexServer(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number, stopGraceMs = 1_000): Promise<CodexServer> {
  // A socket's path has room for 104 bytes on macOS, and the user's temporary folder takes half of them.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-')); // 0700: whoever opens the socket controls the chat
  const file = path.join(dir, 's');
  const stderr = new StderrTail();
  let child: ChildProcess;
  try {
    child = spawn(command, [...args, 'app-server', '--listen', `unix://${file}`], { cwd, env, stdio: ['ignore', 'ignore', 'pipe'], detached: true });
    void watchGroup(child);
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
  } catch (error) {
    removeDir(dir);
    throw error;
  }
  child.on('error', () => {}); // later errors (a failed kill) show up as the exit event
  child.stderr!.on('data', (d) => stderr.push(d));
  const pid = child.pid!;
  ownCodexPids.add(pid);
  let ended = false;
  child.once('exit', () => {
    ended = true;
    ownCodexPids.delete(pid);
    removeDir(dir);
  });
  try {
    const client = await withTimeout(connect(file, () => ended), timeoutMs, 'codex app-server');
    const hello = client.request('initialize', {
      clientInfo: { name: 'orchestrator', title: 'Orchestrator', version: '0' },
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    await withTimeout(hello, timeoutMs, 'codex app-server');
    client.notify('initialized');
    return { child, client, address: `unix://${file}`, stderr };
  } catch (error) {
    await stopProcess(child, stopGraceMs);
    const why = stderr.value;
    throw new Error(why ? `${why} (${error instanceof Error ? error.message : String(error)})` : error instanceof Error ? error.message : String(error));
  }
}

// The socket is there a moment after the server starts.
async function connect(file: string, ended: () => boolean): Promise<CodexClient> {
  for (;;) {
    if (ended()) throw new Error('Codex ended before it answered.');
    const socket = fs.existsSync(file) ? await dial(file) : null;
    if (socket) return new CodexClient(socket);
    await new Promise((r) => setTimeout(r, LOOK_MS));
  }
}

function dial(file: string): Promise<WebSocket | null> {
  return new Promise((resolve) => {
    const socket = new WebSocket(`ws+unix://${file}:/`, { perMessageDeflate: false });
    socket.once('open', () => resolve(socket));
    socket.once('error', () => resolve(null));
  });
}
