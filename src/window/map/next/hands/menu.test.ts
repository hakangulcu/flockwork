import { expect, it, vi } from 'vitest';
import type { Task } from '../../../../shared/protocol';
import { stateDay } from '../../../demo/map-states';
import { Model } from '../../../model';
import { menuOf, type MenuActs, type MenuOf } from './menu';

it('a right click offers a chat all that the earlier map offers, its task too, and an agent the menu of its chat', () => {
  const day = stateDay('asks');
  const [c] = day.app.chats;
  const task = { id: 't', projectId: 'shop', name: 'Receipts', status: 'open', branch: 'task/receipts', coderChatId: c!.id, log: [] } as unknown as Task;
  day.app.tasks = [task];
  day.app.chats = day.app.chats.map((x) => (x === c ? { ...x, taskId: 't', state: 'working' } : x));
  const did = vi.fn();
  const acts = new Proxy({ model: new Model(day.app, day.transcripts) } as MenuActs, { get: (o, k) => (k === 'model' ? o.model : k === 'moves' ? undefined : (...x: unknown[]) => did(k, ...x)) });
  let shown: MenuOf | null = null;
  const show = (m: MenuOf | null) => (shown = m);
  const words = () => shown!.items.map((x) => (x === 'line' ? x : x.label));
  const pick = (label: string) => shown!.items.find((x) => x !== 'line' && x.label === label) as Exclude<MenuOf['items'][number], 'line'>;

  show(menuOf(acts, { kind: 'agent', chatId: c!.id, agentId: 'a' }, show));
  pick('Its chat…').onPick();
  expect(words()).toEqual(expect.arrayContaining(['Open', 'Full size', 'What happened', 'Its branch…']));
  expect(words().at(-1)).toBe('Remove');
  pick('Its branch…').onPick();
  expect(words()).toEqual(['Branch details', 'New chat', 'Stop everyone']);
  pick('Stop everyone').onPick();
  expect(did.mock.calls).toEqual([['onStopTask', 't']]);
  expect(menuOf(acts, { kind: 'you' }, show)).toBeNull();
});
