// One HTTP server on 127.0.0.1 and a random port: the window's WebSocket on "/" and the chats' MCP server on /mcp/<chatId>.

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { timingSafeEqual } from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';
import { appError } from '../shared/clean.js';
import { PROTOCOL_VERSION, type EngineEvent, type WindowCommand } from '../shared/protocol.js';
import type { Engine } from './engine.js';
import type { Viewer } from './screens.js';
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

  // The path of a request, or null when it cannot be read (e.g. "//" or a broken %-escape).
  const pathOf = (raw: string | undefined): string | null => {
    try {
      return new URL(raw ?? '/', 'http://127.0.0.1').pathname;
    } catch {
      return null;
    }
  };

  const httpServer = http.createServer((req, res) => {
    try {
      const pathname = pathOf(req.url);
      if (pathname === null) {
        res.writeHead(400).end();
        return;
      }
      const m = /^\/mcp\/([^/]+)$/.exec(pathname);
      if (!m) {
        res.writeHead(404).end();
        return;
      }
      let chatId: string;
      try {
        chatId = decodeURIComponent(m[1]!);
      } catch {
        res.writeHead(400).end();
        return;
      }
      if (!hostOk(req.headers.host) || !originOk(req.headers.origin)) {
        res.writeHead(403).end();
        return;
      }
      handleMcpRequest(engine, chatId, req, res).catch((err: unknown) => {
        log(`MCP request failed: ${appError(err)}`);
        if (!res.headersSent) res.writeHead(500).end();
        else res.destroy();
      });
    } catch (err) {
      log(`request failed: ${appError(err)}`);
      if (!res.headersSent) res.writeHead(500).end();
    }
  });
  // A tool call (an ask) may take minutes; the request itself arrives at once.
  httpServer.requestTimeout = 0;
  httpServer.headersTimeout = 30_000;

  // One message per round of the event loop: a window that opens asks for the transcripts of many chats at once.
  const wss = new WebSocketServer({ noServer: true, allowSynchronousEvents: false });
  const windows = new Map<WebSocket, Duplex>();
  const old = new Set<WebSocket>(); // windows and tools that did not say that they speak this protocol
  // What a window is told in one round of the event loop goes out together at its end: a step of a chat is several events,
  // and each write of its own takes longer than all the rest that sending it does.
  let held: Duplex[] = [];
  const letOut = (): void => held.splice(0).forEach((socket) => socket.uncork());
  const begin = (ws: WebSocket): void => [{ type: 'snapshot' as const, state: engine.snapshot() }, ...engine.liveNow()].forEach((e) => send(ws, e));
  const send = (ws: WebSocket, event: EngineEvent, text = JSON.stringify(event)): void => {
    if (ws.readyState !== ws.OPEN) return;
    const socket = windows.get(ws);
    if (socket && !held.includes(socket)) {
      if (!held.length) setImmediate(letOut);
      held.push(socket);
      socket.cork();
    }
    ws.send(text);
  };
  // What the user is to hear, from before the first window is there: the engine says at its start what waits.
  let early: EngineEvent[] | null = [];
  const unsubscribe = engine.onEvent((event) => {
    if (event.type === 'notify') early?.push(event);
    if (!windows.size) return;
    const text = engine.textOf(event);
    const other = old.size ? engine.forOldWindow(event) : event;
    const whole = other === event ? text : JSON.stringify(other); // not textOf, which leaves out what the others have
    for (const ws of windows.keys()) send(ws, event, old.has(ws) ? whole : text);
  });

  httpServer.on('upgrade', (req, socket, head) => {
    socket.on('error', (err) => log(`window socket error: ${appError(err)}`));
    try {
      let url: URL;
      try {
        url = new URL(req.url ?? '/', 'http://127.0.0.1');
      } catch {
        return refuse(socket, 400, 'Bad Request');
      }
      if (url.pathname !== '/') return refuse(socket, 404, 'Not Found');
      if (!sameSecret(url.searchParams.get('token') ?? '', token)) return refuse(socket, 401, 'Unauthorized');
      if (!hostOk(req.headers.host) || !originOk(req.headers.origin)) return refuse(socket, 403, 'Forbidden');
      wss.handleUpgrade(req, socket, head, (ws) => {
        windows.set(ws, socket);
        if (url.searchParams.get('protocol') !== String(PROTOCOL_VERSION)) old.add(ws);
        // Closing a window never stops a chat.
        const viewer: Viewer = { send: (event) => send(ws, event), waiting: () => ws.bufferedAmount };
        ws.on('close', () => {
          windows.delete(ws);
          old.delete(ws);
          engine.screens.left(viewer);
          engine.auth.screens.left(viewer);
        });
        ws.on('error', (err) => log(`window connection error: ${appError(err)}`));
        ws.on('message', (data) => void onCommand(ws, viewer, String(data)));
        begin(ws);
        for (const event of early ?? []) send(ws, event);
        early = null;
      });
    } catch (err) {
      log(`upgrade failed: ${appError(err)}`);
      if (!socket.destroyed) refuse(socket, 500, 'Internal Server Error');
    }
  });
  wss.on('error', (err) => log(`WebSocket server error: ${appError(err)}`));

  const onCommand = async (ws: WebSocket, viewer: Viewer, raw: string): Promise<void> => {
    try {
      await runCommand(ws, viewer, raw);
    } catch (err) {
      log(`command failed: ${appError(err)}`);
    }
  };

  const runCommand = async (ws: WebSocket, viewer: Viewer, raw: string): Promise<void> => {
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
      const data = await engine.handleCommand(cmd, viewer);
      if (cmd.type === 'hello') begin(ws);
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
      letOut();
      for (const ws of windows.keys()) ws.terminate();
      wss.close();
      httpServer.closeAllConnections();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}
