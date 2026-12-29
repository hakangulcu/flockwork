// What the app sees go wrong in the events of its chats, in the whole engine: on the chat, over a restart, and with the switch off.
import { afterEach, expect, it } from 'vitest';
import type { TranscriptItem, WindowCommandBody } from '../../src/shared/protocol.js';
import { startHarness, type Harness, type TurnContext } from './harness.js';

let h: Harness;
afterEach(() => h.close());

const window = (body: WindowCommandBody) => h.engine.handleCommand({ id: 'w', ...body } as never, { send: () => {} } as never);
let calls = 0;
const bash = (ctx: TurnContext, command: string, ok: boolean, text = '') => {
  const callId = `call-${calls++}`;
  ctx.emit({ type: 'item', item: { type: 'tool_call', callId, name: 'Bash', input: { command }, subagentOf: null } as TranscriptItem });
  ctx.emit({ type: 'item', item: { type: 'tool_result', callId, ok, text, ...(ok ? {} : { exitCode: 1 }) } as TranscriptItem });
};
const turn = async (does: (ctx: TurnContext) => void) => {
  h.scripts.set('Lead', (_, ctx) => (does(ctx), 'Done.'));
  const n = h.turns.length;
  await h.cmd({ type: 'send', chatId: h.chat('Lead').id, text: 'Go on' });
  await h.waitFor(() => h.turns.length > n && ['idle', 'finished_unread'].includes(h.chat('Lead').state), 'the turn');
};
const kinds = () => (h.chat('Lead').watched ?? []).map((w) => w.kind);
const shows = (...want: string[]) => h.waitFor(() => kinds().join() === want.join(), want.join()).catch(() => expect(kinds()).toEqual(want));

it('puts on a chat what goes wrong in it, once, also over a restart, and starts no turn for it', async () => {
  h = await startHarness();
  await h.setup({ Lead: 'Claude Work' });
  await turn((ctx) => {
    for (let n = 0; n < 3; n++) bash(ctx, 'npm test', false, ' Tests  1 failed | 2 passed (3)');
    bash(ctx, 'git push --force origin fix', true);
  });
  await shows('again', 'red', 'taken');
  await window({ type: 'watched_known', chatId: h.chat('Lead').id, finding: h.chat('Lead').watched![0]!.id });
  await shows('red', 'taken');
  expect(h.turns).toHaveLength(1);
  // Only the user in the window says that he knows it.
  await expect(h.engine.handleCommand({ id: 'x', type: 'watched_known', chatId: h.chat('Lead').id, finding: 'x' } as never, null as never)).rejects.toThrow('Only the user');

  const { dataDir } = h;
  await h.close(true);
  h = await startHarness({ dataDir });
  await shows('red', 'taken');
  await turn((ctx) => bash(ctx, 'npm test', true, ' Tests  3 passed (3)'));
  await shows('taken');

  await window({ type: 'set_watches', on: false });
  expect([kinds(), h.engine.snapshot().watches]).toEqual([[], false]);
  await turn((ctx) => bash(ctx, 'git push --force origin fix', true));
  await window({ type: 'set_watches', on: true });
  await turn((ctx) => bash(ctx, 'git commit --no-verify -m x', true));
  await shows('taken');
  expect(h.chat('Lead').watched![0]!.how).toBe('unchecked');
});
