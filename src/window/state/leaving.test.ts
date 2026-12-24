import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppState, Chat, Id } from '../../shared/protocol';
import { makeDemo } from '../demo/data';
import { commandOf, forgetLeaving, keepLeaving, leaving, removeEach, stillThere, type LeavingChats, type LeavingOne } from './leaving';
import { initialState, reduce } from './reducer';

afterEach(() => vi.unstubAllGlobals());

const onDisk = () => {
  const disk = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => disk.get(k) ?? null, setItem: (k: string, v: string) => disk.set(k, v), removeItem: (k: string) => disk.delete(k) });
  return disk;
};

it('what the user removed is still to be carried out by the next window, until the engine took it or it was undone', () => {
  const disk = onDisk();
  const app = makeDemo(Date.parse('2026-12-17T12:00:00Z')).events.reduce(reduce, initialState).app!;
  const chat = { type: 'remove_chat', id: app.chats[0]!.id, name: 'Coder' } as const;
  const project = { type: 'remove_project', id: app.projects[0]!.id, name: 'Web app' } as const;
  keepLeaving(chat);
  keepLeaving(project);
  expect(leaving()).toEqual([chat, project]);
  expect((leaving() as LeavingOne[]).map(commandOf)).toEqual([{ type: 'remove_chat', chatId: chat.id }, { type: 'remove_project', projectId: project.id }]);
  expect((leaving() as LeavingOne[]).every((l) => stillThere(app, l))).toBe(true);
  expect(stillThere({ ...app, chats: [] }, chat)).toBe(false);
  forgetLeaving(chat.id);
  expect(leaving()).toEqual([project]);
  disk.set('leaving', '[{"type":"finish_task","id":"t","name":"x"}, 3]'); // nothing but what Undo can hold
  expect(leaving()).toEqual([]);
});

describe('several chats of History at once', () => {
  // Five closed ones: two on the map still, three that left it.
  const closed = (id: Id, x: Partial<Chat> = {}) => ({ id, found: 'terminal', closedAt: '2026-12-17T11:00:00Z', ...x }) as Chat;
  const history = (): AppState => ({ chats: [closed('a'), closed('b')], removedChats: ['c', 'd', 'e'].map((id) => closed(id, { leftAt: '2026-12-17T11:30:00Z' })), projects: [], tasks: [] }) as unknown as AppState;
  const entry: LeavingChats = { type: 'remove_chats', id: 'chats:a', ids: ['a', 'b', 'c', 'd', 'e'] };

  it('are one entry, and one that is open again, goes on here or is gone is not removed', async () => {
    onDisk();
    keepLeaving(entry);
    expect(leaving()).toEqual([entry]);
    let app = history();
    const sent: Id[] = [];
    const failed = await removeEach(entry, () => app, async (id) => {
      sent.push(id);
      // Meanwhile: b is opened again in its terminal, c goes on in the app and works, d was removed.
      app = { ...app, chats: [closed('b', { closedAt: null }), closed('c', { found: null, closedAt: null, state: 'working' })], removedChats: [closed('d', { removedAt: '2026-12-17T12:00:00Z' }), closed('e')] };
    });
    expect(sent).toEqual(['a', 'e']);
    expect(failed).toBe(0);
    expect(leaving()).toEqual([]);
  });

  it('go one after the other; what the engine refused is counted, and what it never heard of is kept for the next window', async () => {
    onDisk();
    keepLeaving(entry);
    const sent: Id[] = [];
    let atOnce = 0;
    let connected = true;
    const send = async (id: Id) => {
      expect(++atOnce).toBe(1);
      await Promise.resolve();
      atOnce--;
      sent.push(id);
      if (id === 'c') connected = false;
      if (id === 'b' || id === 'c') throw new Error(id === 'b' ? 'refused' : 'The connection to the engine was lost.');
    };
    await expect(removeEach(entry, history, send, () => !connected)).rejects.toThrow('lost');
    expect(sent).toEqual(['a', 'b', 'c']);
    expect(leaving()).toEqual([{ ...entry, ids: ['c', 'd', 'e'] }]);
    // The next one goes on with those, and only with them.
    const failed = await removeEach(leaving()[0] as LeavingChats, history, async (id) => {
      sent.push(id);
      if (id === 'd') throw new Error('refused');
    });
    expect(sent.slice(3)).toEqual(['c', 'd', 'e']);
    expect(failed).toBe(1);
    expect(leaving()).toEqual([]);
  });
});
