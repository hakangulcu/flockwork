import { expect, it } from 'vitest';
import type { Chat, ChatAgent } from '../shared/protocol';
import { atWorkWords, countOf } from './counts';
import { DemoEngine } from './demo/engine';
import { Model } from './model';

const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
const plain = (over: Partial<Chat>): Chat => ({ ...app.chats[0]!, taskId: null, state: 'idle', screenWaits: undefined, needs: undefined, quietSince: null, found: undefined, agents: [], limitResetsAt: null, ...over }) as Chat;
const agents = (...states: ChatAgent['state'][]) => states.map((state, i) => ({ id: `${i}`, name: 'Look', state }) as ChatAgent);

it.each<[string, Partial<Chat>, [waits: number, chats: number, agents: number]]>([
  ['at rest', {}, [0, 0, 0]],
  ['at work', { state: 'working' }, [0, 1, 0]],
  ['at rest while its agents work', { agents: agents('working', 'working', 'done', 'failed') }, [0, 1, 2]],
  ['a permission, while its agents work', { state: 'needs_permission', agents: agents('working') }, [1, 0, 1]],
  ['a question', { state: 'asked_you' }, [1, 0, 0]],
  ['crashed', { state: 'crashed' }, [1, 0, 0]],
  ['no sign for long', { state: 'working', quietSince: '2026-12-22T14:00:00Z' }, [1, 0, 0]],
  ['at its limit', { state: 'account_limit' }, [0, 0, 0]],
])('%s', (_, over, counted) => {
  const model = new Model({ ...app, chats: [plain(over)] }, {});
  const c = countOf(model);
  expect([c.waits.length, c.chats, c.agents]).toEqual(counted);
  expect(countOf(new Model({ ...app, chats: [plain(over)] }, {}, new Set(), Date.now(), undefined, true))).toEqual({ waits: [], chats: 0, agents: 0 }); // not connected
});

it('says them in one way', () => {
  expect([atWorkWords({ chats: 1, agents: 2 }), atWorkWords({ chats: 0, agents: 1 }), atWorkWords({ chats: 0, agents: 0 })]).toEqual(['1 chat and 2 agents at work', '1 agent at work', 'Nobody is at work']);
});
