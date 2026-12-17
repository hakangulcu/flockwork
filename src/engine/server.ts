// One HTTP server on 127.0.0.1 and a random port: the window's WebSocket on "/" and the chats' MCP server on /mcp/<chatId>.

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { timingSafeEqual } from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';
import type { EngineEvent, WindowCommand } from '../shared/protocol.js';
import type { Engine } from './engine.js';
import { handleMcpRequest } from './mcp.js';

export interface ServerOptions {
  engine: Engine;
  token: string; // the window's token
  allowedOrigins: string[]; // an Origin header must be one of these; requests without one pass
  log?: (line: string) => void;
}

export interface RunningServer {
  port: number;
  close(): Promise<void>;
}

export function parseOrigins(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
}

const sameSecret = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

const refuse = (socket: Duplex, status: number, text: string): void => {
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
};

export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const { engine, token, allowedOrigins } = options;
  const log = options.log ?? (() => {});
  let port = 0;

  // Only this machine's names for the server pass, against DNS rebinding.
  const hostOk = (host: string | undefined): boolean => host === `127.0.0.1:${port}` || host === `localhost:${port}`;
  const originOk = (origin: string | undefined): boolean => origin === undefined || allowedOrigins.includes(origin);

  const httpServer = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const m = /^\/mcp\/([^/]+)$/.exec(url.pathname);
    if (!m) {
      res.writeHead(404).end();
      return;
    }
    if (!hostOk(req.headers.host) || !originOk(req.headers.origin)) {
      res.writeHead(403).end();
      return;
    }
    handleMcpRequest(engine, decodeURIComponent(m[1]!), req, res).catch((err: unknown) => {
      log(`MCP request failed: ${String(err)}`);
      if (!res.headersSent) res.writeHead(500).end();
    });
  });
  // A tool call (an ask) may take minutes; the request itself arrives at once.
  httpServer.requestTimeout = 0;
  httpServer.headersTimeout = 30_000;

  const wss = new WebSocketServer({ noServer: true });
  const windows = new Set<WebSocket>();
  const send = (ws: WebSocket, event: EngineEvent): void => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(event));
  };
  const unsubscribe = engine.onEvent((event) => {
    for (const ws of windows) send(ws, event);
  });

  httpServer.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== '/') return refuse(socket, 404, 'Not Found');
    if (!sameSecret(url.searchParams.get('token') ?? '', token)) return refuse(socket, 401, 'Unauthorized');
    if (!hostOk(req.headers.host) || !originOk(req.headers.origin)) return refuse(socket, 403, 'Forbidden');
    wss.handleUpgrade(req, socket, head, (ws) => {
      windows.add(ws);
      // Closing a window never stops a chat.
      ws.on('close', () => windows.delete(ws));
      ws.on('message', (data) => void onCommand(ws, String(data)));
      send(ws, { type: 'snapshot', state: engine.snapshot() });
    });
  });

  const onCommand = async (ws: WebSocket, raw: string): Promise<void> => {
    let cmd: WindowCommand;
    try {
      cmd = JSON.parse(raw) as WindowCommand;
      if (typeof cmd !== 'object' || cmd === null || typeof cmd.type !== 'string') throw new Error('not a command');
    } catch {
      send(ws, { type: 'reply', id: '', ok: false, error: 'A command must be a JSON object with an id and a type.' });
      return;
    }
    const id = typeof cmd.id === 'string' ? cmd.id : '';
    try {
      const data = await engine.handleCommand(cmd);
      if (cmd.type === 'hello') send(ws, { type: 'snapshot', state: engine.snapshot() });
      send(ws, { type: 'reply', id, ok: true, data: data ?? null });
    } catch (err) {
      send(ws, { type: 'reply', id, ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  };

  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  port = (httpServer.address() as AddressInfo).port;

  return {
    port,
    close: async () => {
      unsubscribe();
      for (const ws of windows) ws.terminate();
      wss.close();
      httpServer.closeAllConnections();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}
