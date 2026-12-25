// The window's link to the engine: one WebSocket, reconnects by itself,
// and every command gets a promise that settles on the engine's 'reply' with the same id.
import type { EngineEvent, WindowCommand, WindowCommandBody } from '../../shared/protocol';

export type ConnectionStatus = 'connecting' | 'open' | 'closed';

export interface Connection {
  send(body: WindowCommandBody): Promise<unknown>;
  subscribe(listener: (event: EngineEvent) => void): () => void;
  onStatus(listener: (status: ConnectionStatus) => void): () => void;
  close(): void;
}

// The part of the browser WebSocket the client uses, so tests can pass a fake.
export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
}

export interface ClientOptions {
  createSocket?: (url: string) => SocketLike;
  makeId?: () => string;
  minRetryMs?: number;
  maxRetryMs?: number;
}

const OPEN = 1;
export const LOST = 'The connection to the engine was lost.'; // what was on its way may have come there, or not

export class EngineClient implements Connection {
  private socket: SocketLike | null = null;
  private status: ConnectionStatus = 'connecting';
  private readonly pending = new Map<string, { resolve: (data: unknown) => void; reject: (error: Error) => void }>();
  private readonly listeners = new Set<(event: EngineEvent) => void>();
  private readonly statusListeners = new Set<(status: ConnectionStatus) => void>();
  private retries = 0;
  private opened = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private readonly createSocket: (url: string) => SocketLike;
  private readonly makeId: () => string;
  private readonly minRetryMs: number;
  private readonly maxRetryMs: number;

  constructor(
    private readonly url: string,
    options: ClientOptions = {},
  ) {
    this.createSocket = options.createSocket ?? ((u) => new WebSocket(u) as unknown as SocketLike);
    let n = 0;
    this.makeId = options.makeId ?? (() => `w${++n}-${Math.random().toString(36).slice(2, 8)}`);
    this.minRetryMs = options.minRetryMs ?? 250;
    this.maxRetryMs = options.maxRetryMs ?? 5000;
    this.connect();
  }

  send(body: WindowCommandBody): Promise<unknown> {
    const socket = this.socket;
    if (!socket || socket.readyState !== OPEN) return Promise.reject(new Error('Not connected to the engine.'));
    const id = this.makeId();
    const command: WindowCommand = { id, ...body };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        socket.send(JSON.stringify(command));
      } catch (error) {
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  subscribe(listener: (event: EngineEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onStatus(listener: (status: ConnectionStatus) => void): () => void {
    this.statusListeners.add(listener);
    listener(this.status);
    return () => this.statusListeners.delete(listener);
  }

  close(): void {
    this.closed = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.socket?.close();
    this.failPending('The window closed the connection.');
    this.setStatus('closed');
  }

  private connect(): void {
    if (this.closed) return;
    this.setStatus('connecting');
    const socket = this.createSocket(this.url);
    this.socket = socket;
    socket.onopen = () => {
      this.retries = 0;
      this.setStatus('open');
      // The engine sends a snapshot to every new connection; after a reconnect ask again anyway,
      // so nothing that happened while the link was down is missed.
      if (this.opened) this.send({ type: 'hello' }).catch(() => {});
      this.opened = true;
    };
    socket.onmessage = (ev) => this.receive(ev.data);
    socket.onerror = () => {}; // onclose follows and handles it
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.failPending(LOST);
      if (this.closed) return;
      this.setStatus('connecting');
      const wait = Math.min(this.maxRetryMs, this.minRetryMs * 2 ** this.retries++);
      this.retryTimer = setTimeout(() => this.connect(), wait);
    };
  }

  private receive(data: unknown): void {
    let event: EngineEvent;
    try {
      event = JSON.parse(String(data)) as EngineEvent;
    } catch {
      return; // not ours
    }
    if (!event || typeof event !== 'object' || typeof event.type !== 'string') return;
    if (event.type === 'reply') {
      const waiter = this.pending.get(event.id);
      if (waiter) {
        this.pending.delete(event.id);
        if (event.ok) waiter.resolve(event.data);
        else waiter.reject(new Error(event.error));
      }
    }
    for (const listener of this.listeners) listener(event);
  }

  private failPending(reason: string): void {
    for (const waiter of this.pending.values()) waiter.reject(new Error(reason));
    this.pending.clear();
  }

  private setStatus(status: ConnectionStatus): void {
    if (this.status === status) return;
    this.status = status;
    for (const listener of this.statusListeners) listener(status);
  }
}
