import { afterEach, expect, it, vi } from 'vitest';
import { makeDemo } from '../demo/data';
import { commandOf, forgetLeaving, keepLeaving, leaving, stillThere } from './leaving';
import { initialState, reduce } from './reducer';

afterEach(() => vi.unstubAllGlobals());

it('what the user removed is still to be carried out by the next window, until the engine took it or it was undone', () => {
  const disk = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => disk.get(k) ?? null, setItem: (k: string, v: string) => disk.set(k, v), removeItem: (k: string) => disk.delete(k) });
  const app = makeDemo(Date.parse('2026-12-17T12:00:00Z')).events.reduce(reduce, initialState).app!;
  const chat = { type: 'remove_chat', id: app.chats[0]!.id, name: 'Coder' } as const;
  const project = { type: 'remove_project', id: app.projects[0]!.id, name: 'Web app' } as const;
  keepLeaving(chat);
  keepLeaving(project);
  expect(leaving()).toEqual([chat, project]);
  expect(leaving().map(commandOf)).toEqual([{ type: 'remove_chat', chatId: chat.id }, { type: 'remove_project', projectId: project.id }]);
  expect(leaving().every((l) => stillThere(app, l))).toBe(true);
  expect(stillThere({ ...app, chats: [] }, chat)).toBe(false);
  forgetLeaving(chat.id);
  expect(leaving()).toEqual([project]);
  disk.set('leaving', '[{"type":"finish_task","id":"t","name":"x"}, 3]'); // nothing but what Undo can hold
  expect(leaving()).toEqual([]);
});
