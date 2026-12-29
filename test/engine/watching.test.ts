// What the app sees go wrong in the events of its chats, in the whole engine: on the chat, over a restart, and with the switch off.
import { afterEach, expect, it, vi } from 'vitest';
import type { Chat, EngineEvent, TranscriptItem, WindowCommandBody } from '../../src/shared/protocol.js';
import type { Store } from '../../src/engine/store.js';
import { Watching } from '../../src/engine/watching.js';
import { startHarness, type Harness, type TurnContext } from './harness.js';

let h: Harness;
let opened = false;
afterEach(async () => {
  vi.useRealTimers();
  if (opened) await h.close();
  opened = false;
});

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
  opened = true;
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

// The database, a clock and some chats without an engine.
function alone(chats: number) {
  const rows = new Map<string, string>();
  const writes = { n: 0 };
  let now = Date.parse('2026-12-28T09:00:00.000Z');
  const list = new Map(Array.from({ length: chats }, (_, n) => [`c${n}`, { id: `c${n}`, cwd: '/repo', state: 'working', runs: true } as unknown as Chat]));
  const store = {
    setting: (key: string) => rows.get(key),
    putSetting: (key: string, value: string) => void (writes.n++, rows.set(key, value)),
    dropSetting: (key: string) => void rows.delete(key),
    settingsFrom: (from: string) => [...rows].filter(([key]) => key.startsWith(from)).map(([key, value]) => ({ key, value })),
    transcriptAfter: () => [],
    lastSeq: () => 0,
    atomic: (does: () => void) => does(),
  } as unknown as Store;
  const logged: string[] = [];
  const open = () => new Watching({ store, now: () => now, chat: (id) => list.get(id), emit: () => {}, log: (l) => void logged.push(l) });
  let seq = 0;
  const fails = (w: Watching, id: string, command: string) => {
    const at = new Date(now).toISOString();
    const callId = `call-${++seq}`;
    w.saw({ type: 'transcript', event: { chatId: id, seq, at, item: { type: 'tool_call', callId, name: 'Bash', input: { command }, subagentOf: null } } });
    w.saw({ type: 'transcript', event: { chatId: id, seq: ++seq, at, item: { type: 'tool_result', callId, ok: false, text: 'boom', exitCode: 2 } } } as EngineEvent);
  };
  return { rows, writes, list, logged, open, fails, later: (ms: number) => void ((now += ms), vi.advanceTimersByTime(ms)) };
}

it('writes nothing in a minute in which nothing happened, and drops what is a day old', () => {
  vi.useFakeTimers();
  const t = alone(300);
  const w = t.open();
  w.start();
  for (const id of t.list.keys()) for (let n = 0; n < 5; n++) t.fails(w, id, `make ${n}`);
  t.later(11_000);
  expect(t.writes.n).toBe(300);
  t.later(10 * 60_000);
  expect(t.writes.n).toBe(300);
  t.later(24 * 3_600_000);
  t.later(60_000);
  expect(t.writes.n).toBe(600); // once more, without it
  expect([...t.rows.values()].join()).not.toContain('make');
  w.shutdown();
});

it('starts with a row of another shape, and keeps what was found just before the app quit', () => {
  vi.useFakeTimers();
  const t = alone(2);
  t.rows.set('watched:c0', '{"seq":5,"fails":{}}');
  const w = t.open();
  w.start();
  expect([t.rows.has('watched:c0'), t.logged.length]).toEqual([false, 1]);
  for (let n = 0; n < 3; n++) t.fails(w, 'c1', 'make all');
  w.shutdown();
  t.list.get('c1')!.watched = undefined;
  const again = t.open();
  again.start();
  expect(t.list.get('c1')!.watched?.map((x) => x.kind)).toEqual(['again']);
  again.shutdown();
});
