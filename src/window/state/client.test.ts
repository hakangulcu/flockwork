import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EngineEvent } from '../../shared/protocol';
import { EngineClient, type SocketLike } from './client';

class FakeSocket implements SocketLike {
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  onopen: SocketLike['onopen'] = null;
  onclose: SocketLike['onclose'] = null;
  onerror: SocketLike['onerror'] = null;
  onmessage: SocketLike['onmessage'] = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.drop();
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  drop() {
    this.readyState = 3;
    this.onclose?.({});
  }
  push(event: EngineEvent) {
    this.onmessage?.({ data: JSON.stringify(event) });
  }
}

const connect = () => {
  FakeSocket.all = [];
  let n = 0;
  const client = new EngineClient('ws://127.0.0.1:1/?token=t', {
    createSocket: (u) => new FakeSocket(u),
    makeId: () => `id${++n}`,
    minRetryMs: 10,
  });
  const socket = FakeSocket.all[0]!;
  socket.open();
  return { client, socket };
};

afterEach(() => vi.useRealTimers());

describe('EngineClient', () => {
  it('sends commands with ids and settles each on the reply with its id', async () => {
    const { client, socket } = connect();
    const first = client.send({ type: 'mark_read', chatId: 'c1' });
    const second = client.send({ type: 'get_transcript', chatId: 'c1', afterSeq: 0 });
    const third = client.send({ type: 'stop_chat', chatId: 'c2' });
    expect(socket.sent).toEqual([
      { id: 'id1', type: 'mark_read', chatId: 'c1' },
      { id: 'id2', type: 'get_transcript', chatId: 'c1', afterSeq: 0 },
      { id: 'id3', type: 'stop_chat', chatId: 'c2' },
    ]);
    let firstDone = false;
    void first.then(() => (firstDone = true));

    socket.push({ type: 'reply', id: 'id2', ok: true, data: ['events'] });
    socket.push({ type: 'reply', id: 'id3', ok: false, error: 'No such chat.' });
    await expect(second).resolves.toEqual(['events']);
    await expect(third).rejects.toThrow('No such chat.');
    expect(firstDone).toBe(false);

    socket.push({ type: 'reply', id: 'id1', ok: true, data: null });
    await expect(first).resolves.toBeNull();
  });

  it('passes every event to subscribers', () => {
    const { client, socket } = connect();
    const seen: string[] = [];
    client.subscribe((e) => seen.push(e.type));
    socket.push({ type: 'notify', chatId: 'c1', title: 'Done', body: 'It finished.' });
    socket.onmessage?.({ data: 'not json' });
    expect(seen).toEqual(['notify']);
  });

  it('fails waiting commands when the connection drops, then reconnects and asks for a fresh snapshot', async () => {
    vi.useFakeTimers();
    const { client, socket } = connect();
    const statuses: string[] = [];
    client.onStatus((s) => statuses.push(s));
    const pending = client.send({ type: 'hello' });
    socket.drop();
    await expect(pending).rejects.toThrow('lost');
    await expect(client.send({ type: 'hello' })).rejects.toThrow('Not connected');

    vi.advanceTimersByTime(10);
    expect(FakeSocket.all).toHaveLength(2);
    FakeSocket.all[1]!.open();
    expect(statuses).toEqual(['open', 'connecting', 'open']);
    expect(FakeSocket.all[1]!.sent.map((c) => c.type)).toEqual(['hello']); // re-sync after a reconnect
    expect(socket.sent.map((c) => c.type)).toEqual(['hello']); // the first connect gets its snapshot unasked
    client.close();
  });
});
